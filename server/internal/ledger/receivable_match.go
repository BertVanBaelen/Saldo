package ledger

import (
	"cmp"
	"context"
	"database/sql"
	"log/slog"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
)

// Repayment matching (1.1-3; plan receivables-implementation-plan.md §3).
// Automatic links are written only when the match is unique and certain;
// everything else is at most a proposal, derived on read and never stored.
// Only links and rejections are stored, so re-running the matching or
// re-syncing the same bank rows can never allocate the same cents twice.

const (
	recvAutoWindowDays = 180 // older money is not a plausible repayment
	recvDupWindowDays  = 3   // a re-sent payment within this many days is a possible duplicate
	maxProposals       = 20
)

// recvIncomingCond is the account-level eligibility of an incoming row t (with
// a its account) as a repayment: booked, positive, not split, on a current
// account, not from an own Saldo account and not from a contribution sender of
// its account. A row without a counterparty IBAN passes; callers that need one
// (the automatic link) require it themselves. The one definition shared by
// MatchRepayments, Proposals and RepaymentCandidates.
const recvIncomingCond = `a.type = 'current' AND t.status = 'booked' AND t.amount > 0
	AND NOT EXISTS (SELECT 1 FROM transaction_splits sp WHERE sp.transaction_id = t.id)
	AND (COALESCE(t.counterparty_iban, '') = '' OR (
	     NOT EXISTS (SELECT 1 FROM accounts o WHERE o.iban = t.counterparty_iban)
	     AND NOT EXISTS (SELECT 1 FROM contribution_senders c WHERE c.account_id = t.account_id AND c.iban = t.counterparty_iban)
	     AND NOT EXISTS (SELECT 1 FROM contributors c WHERE c.account_id = t.account_id AND c.iban = t.counterparty_iban)))`

// recvOpenShares lists the open, unsettled shares whose anchor is on an
// account (?1), oldest anchor first: share, receivable, person, person name,
// anchor date (YYYY-MM-DD) and outstanding (> 0).
const recvOpenShares = `SELECT id, receivable_id, person_id, name, anchor_date, outstanding FROM (
	    SELECT s.id, s.receivable_id, s.person_id, p.name, COALESCE(date(at.booking_date), '') AS anchor_date, at.id AS anchor_id,
	           s.amount - COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.share_id = s.id), 0) AS outstanding
	    FROM receivable_shares s JOIN receivables r ON r.id = s.receivable_id
	    JOIN transactions at ON at.id = r.transaction_id
	    JOIN receivable_people p ON p.id = s.person_id
	    WHERE at.account_id = ?1 AND NOT EXISTS (SELECT 1 FROM receivable_settlements st WHERE st.share_id = s.id)
	) WHERE outstanding > 0 ORDER BY anchor_date, anchor_id, id`

// MatchRepayments writes the automatic links of one account and returns how
// many it added. It is account-level only (no viewer, no transfer_overrides)
// and runs inside the caller's write transaction. An incoming row t is linked
// automatically, for its whole amount, only when all of these hold:
//
//   - t is eligible (recvIncomingCond), has a counterparty IBAN, no link yet
//     and no rejection for any share (an unlinked or refused payment is never
//     linked automatically again; proposals only skip the rejected pair);
//   - its IBAN was confirmed for exactly one person of the account
//     (receivable_senders.person_id NOT NULL);
//   - that person has exactly one open, unsettled share anchored on the account
//     on or before t's date (counted before any other filter, so an amount or
//     a rejection can never make an ambiguous case look unique);
//   - t lies within 180 days after that share's anchor, t.amount does not
//     exceed the share's outstanding, and no other
//     row of the same IBAN and amount within 3 days is already linked to the
//     share (a bank re-sending one payment under a new id).
//
// It is idempotent: it re-reads links and rejections in tx, and a row that
// has any link is never considered again.
func MatchRepayments(ctx context.Context, tx *sql.Tx, account int64) (int, error) {
	var open bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (`+recvOpenShares+`)`, account).Scan(&open); err != nil {
		return 0, err
	}
	if !open {
		return 0, nil
	}
	type cand struct {
		id, amount, person int64
		date, iban         string
	}
	rows, err := tx.QueryContext(ctx, `SELECT t.id, t.amount, date(t.booking_date), t.counterparty_iban, rs.person_id
		FROM transactions t JOIN accounts a ON a.id = t.account_id
		JOIN receivable_senders rs ON rs.account_id = t.account_id AND rs.iban = t.counterparty_iban AND rs.person_id IS NOT NULL
		WHERE t.account_id = ? AND `+recvIncomingCond+`
		  AND COALESCE(t.counterparty_iban, '') <> '' AND date(t.booking_date) IS NOT NULL
		  AND NOT EXISTS (SELECT 1 FROM receivable_links l WHERE l.transaction_id = t.id)
		  AND NOT EXISTS (SELECT 1 FROM receivables r WHERE r.transaction_id = t.id)
		  AND NOT EXISTS (SELECT 1 FROM receivable_rejections rj WHERE rj.transaction_id = t.id)
		ORDER BY t.booking_date, t.id`, account)
	if err != nil {
		return 0, err
	}
	var cands []cand
	for rows.Next() {
		var c cand
		if err := rows.Scan(&c.id, &c.amount, &c.date, &c.iban, &c.person); err != nil {
			rows.Close()
			return 0, err
		}
		cands = append(cands, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}

	added := 0
	for _, c := range cands {
		// The person's open, unsettled shares on this account dated on or before
		// t, re-read per row: an earlier row of this run may have closed one.
		srows, err := tx.QueryContext(ctx, `SELECT id, anchor_date, outstanding FROM (`+recvOpenShares+`)
			WHERE person_id = ?2 AND anchor_date <= ?3`, account, c.person, c.date)
		if err != nil {
			return added, err
		}
		type sh struct {
			id, outstanding int64
			anchor          string
		}
		var shares []sh
		for srows.Next() {
			var s sh
			if err := srows.Scan(&s.id, &s.anchor, &s.outstanding); err != nil {
				srows.Close()
				return added, err
			}
			shares = append(shares, s)
		}
		srows.Close()
		if err := srows.Err(); err != nil {
			return added, err
		}
		if len(shares) != 1 {
			continue // none, or ambiguous: at most a proposal
		}
		s := shares[0]
		if c.amount > s.outstanding {
			continue // overpayment: a proposal
		}
		var blocked bool
		// An unknown date blocks (COALESCE): when in doubt, no automatic link.
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(
			    julianday(?1) - julianday(?2) > ?3
			    OR EXISTS (SELECT 1 FROM receivable_links l JOIN transactions o ON o.id = l.transaction_id
			               WHERE l.share_id = ?4 AND o.account_id = ?6 AND o.id <> ?5 AND o.counterparty_iban = ?7
			                 AND o.amount = ?8 AND abs(julianday(date(o.booking_date)) - julianday(?1)) <= ?9), 1)`,
			c.date, s.anchor, recvAutoWindowDays, s.id, c.id, account, c.iban, c.amount, recvDupWindowDays).Scan(&blocked); err != nil {
			return added, err
		}
		if blocked {
			continue
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO receivable_links (share_id, transaction_id, amount, source)
			VALUES (?, ?, ?, 'auto') ON CONFLICT (share_id, transaction_id) DO NOTHING`, s.id, c.id, c.amount)
		if err != nil {
			return added, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return added, err
		} else if n > 0 {
			added++
		}
	}
	return added, nil
}

// MatchRepaymentsLenient runs MatchRepayments for the bank sync and the
// import, where matching is a bonus on top of storing the rows: it runs under
// SAVEPOINT recv_match, and a failure rolls back only the links it wrote,
// logs a warning (account id and error only) and lets the caller's
// transaction go on. A cancelled context is returned, and so is a failure to
// roll back to the savepoint (the transaction state is then unknown, so the
// caller must not commit). log nil is slog.Default().
func MatchRepaymentsLenient(ctx context.Context, tx *sql.Tx, account int64, log *slog.Logger) error {
	if _, err := tx.ExecContext(ctx, `SAVEPOINT recv_match`); err != nil {
		return err
	}
	_, err := MatchRepayments(ctx, tx, account)
	if err == nil {
		_, err = tx.ExecContext(ctx, `RELEASE recv_match`)
		return err
	}
	if cerr := ctx.Err(); cerr != nil {
		return cerr
	}
	if _, rerr := tx.ExecContext(ctx, `ROLLBACK TO recv_match`); rerr != nil {
		return rerr
	}
	if _, rerr := tx.ExecContext(ctx, `RELEASE recv_match`); rerr != nil {
		return rerr
	}
	if log == nil {
		log = slog.Default()
	}
	log.Warn("repayment matching skipped", "account", account, "error", err)
	return nil
}

// learnSender records iban -> person for an account after a confirmed link (a
// manual pick or "Ja, koppelen"). A new IBAN gets the person; the same person
// is a no-op; another person makes the IBAN ambiguous (person_id NULL), and an
// ambiguous IBAN stays so, so it is never used automatically again. An empty
// IBAN learns nothing. Auto links never call this.
func learnSender(ctx context.Context, tx *sql.Tx, account int64, iban string, person int64) error {
	iban = NormalizeIBAN(iban)
	if iban == "" {
		return nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (?, ?, ?)
		ON CONFLICT (account_id, iban) DO UPDATE SET person_id =
		    CASE WHEN receivable_senders.person_id = excluded.person_id THEN receivable_senders.person_id ELSE NULL END`,
		account, iban, person)
	return err
}

// Proposal is a possible repayment the user confirms ("Ja, koppelen") or
// rejects ("Nee"): an incoming row with the links it would get. Remaining is
// what is not linked from the row yet; Rest what stays income after the
// proposed links. Evidence is sender, combined, amount or name.
type Proposal struct {
	TransactionID int64          `json:"transactionId"`
	AccountID     int64          `json:"accountId"`
	BookingDate   string         `json:"bookingDate"`
	Counterparty  string         `json:"counterparty"`
	Amount        int64          `json:"amount"`
	Remaining     int64          `json:"remaining"`
	Evidence      string         `json:"evidence"`
	Links         []ProposalLink `json:"links"`
	Rest          int64          `json:"rest"`
}

// ProposalLink is one proposed part: cents of the row for a share.
type ProposalLink struct {
	ShareID      int64     `json:"shareId"`
	ReceivableID int64     `json:"receivableId"`
	Person       PersonRef `json:"person"`
	Amount       int64     `json:"amount"`
}

// Evidence ranks, best first (plan §3: (a) > (c) > (b) > (d)).
var evidenceRank = map[string]int{"sender": 0, "combined": 1, "amount": 2, "name": 3}

// recvFoldAccents drops the accents Dutch names carry.
var recvFoldAccents = strings.NewReplacer(
	"à", "a", "á", "a", "â", "a", "ä", "a", "ç", "c", "è", "e", "é", "e", "ê", "e", "ë", "e",
	"ì", "i", "í", "i", "î", "i", "ï", "i", "ñ", "n", "ò", "o", "ó", "o", "ô", "o", "ö", "o",
	"ù", "u", "ú", "u", "û", "u", "ü", "u", "ÿ", "y",
)

// recvWords lower-cases s, drops accents and splits it into words of letters
// and digits.
func recvWords(s string) []string {
	s = recvFoldAccents.Replace(strings.ToLower(s))
	return strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// Proposals lists possible repayments on the accounts the viewer edits, in a
// scope ("", alles, persoonlijk, gedeeld) or one account (it wins). A visible
// account the viewer only reads gives none; a hidden one is
// apperr.ErrNotFound. Per incoming row at most one proposal (its best target
// set), at most 20 in all, best evidence first and then the oldest anchor.
// Rows are eligible as for MatchRepayments, but a row without an IBAN or with
// partial links may be proposed; a rejected pair never is. Each proposal's
// links are valid input for Link as they stand.
func (s *Store) Proposals(ctx context.Context, viewer int64, scope string, account int64) ([]Proposal, error) {
	var accounts []int64
	if account != 0 {
		a, err := accessOf(ctx, s.db, viewer, account)
		if err != nil {
			return nil, err
		}
		if a.edit() != nil || a.typ != "current" {
			return []Proposal{}, nil
		}
		accounts = []int64{account}
	} else {
		where := "1 = 1"
		shared := `(a.shared = 1 OR (SELECT COUNT(*) FROM account_access m WHERE m.account_id = a.id) > 1)`
		switch scope {
		case "", "alles":
		case "persoonlijk":
			where = "NOT " + shared
		case "gedeeld":
			where = shared
		default:
			return nil, apperr.Invalid("Kies alles, persoonlijk of gedeeld.")
		}
		rows, err := s.db.QueryContext(ctx, `SELECT a.id FROM accounts a
			JOIN account_access me ON me.account_id = a.id AND me.user_id = ?
			WHERE me.permission = 'edit' AND a.type = 'current' AND `+where+` ORDER BY a.id`, viewer)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			accounts = append(accounts, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}

	type ranked struct {
		p      Proposal
		rank   int
		anchor string
		share  int64
	}
	var all []ranked
	for _, acct := range accounts {
		found, err := s.accountProposals(ctx, acct)
		if err != nil {
			return nil, err
		}
		for _, f := range found {
			all = append(all, ranked{f.p, evidenceRank[f.p.Evidence], f.anchor, f.p.Links[0].ShareID})
		}
	}
	slices.SortStableFunc(all, func(x, y ranked) int {
		return cmp.Or(cmp.Compare(x.rank, y.rank), cmp.Compare(x.anchor, y.anchor),
			cmp.Compare(x.p.BookingDate, y.p.BookingDate), cmp.Compare(x.p.TransactionID, y.p.TransactionID))
	})
	out := make([]Proposal, 0, min(len(all), maxProposals))
	for _, r := range all[:min(len(all), maxProposals)] {
		out = append(out, r.p)
	}
	return out, nil
}

// proposalFound is one row's best proposal with the anchor date of its first
// target, for ranking.
type proposalFound struct {
	p      Proposal
	anchor string
}

// accountProposals derives the proposals of one account (plan §3).
func (s *Store) accountProposals(ctx context.Context, account int64) ([]proposalFound, error) {
	type openShare struct {
		id, receivable, person int64
		name, anchor           string
		outstanding            int64
	}
	srows, err := s.db.QueryContext(ctx, recvOpenShares, account)
	if err != nil {
		return nil, err
	}
	var shares []openShare
	for srows.Next() {
		var sh openShare
		if err := srows.Scan(&sh.id, &sh.receivable, &sh.person, &sh.name, &sh.anchor, &sh.outstanding); err != nil {
			srows.Close()
			return nil, err
		}
		shares = append(shares, sh)
	}
	srows.Close()
	if err := srows.Err(); err != nil {
		return nil, err
	}
	if len(shares) == 0 {
		return nil, nil
	}
	first := shares[0].anchor
	last := first
	ids := make([]any, len(shares))
	names := map[int64]map[string]bool{} // person -> name words of at least 3 letters
	for i, sh := range shares {
		last = max(last, sh.anchor)
		ids[i] = sh.id
		if names[sh.person] == nil {
			names[sh.person] = map[string]bool{}
			for _, w := range recvWords(sh.name) {
				if utf8.RuneCountInString(w) >= 3 {
					names[sh.person][w] = true
				}
			}
		}
	}

	type rejection struct{ share, tx int64 }
	rejected := map[rejection]bool{}
	rrows, err := s.db.QueryContext(ctx, `SELECT share_id, transaction_id FROM receivable_rejections WHERE share_id IN `+recvIn(len(ids)), ids...)
	if err != nil {
		return nil, err
	}
	for rrows.Next() {
		var r rejection
		if err := rrows.Scan(&r.share, &r.tx); err != nil {
			rrows.Close()
			return nil, err
		}
		rejected[r] = true
	}
	rrows.Close()
	if err := rrows.Err(); err != nil {
		return nil, err
	}

	trows, err := s.db.QueryContext(ctx, `SELECT id, tdate, cname, amount, remaining, person FROM (
		    SELECT t.id, date(t.booking_date) AS tdate, COALESCE(t.counterparty_name, '') AS cname, t.amount,
		           t.amount - COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.transaction_id = t.id), 0) AS remaining,
		           COALESCE((SELECT rs.person_id FROM receivable_senders rs
		                     WHERE rs.account_id = t.account_id AND rs.iban = t.counterparty_iban), 0) AS person
		    FROM transactions t JOIN accounts a ON a.id = t.account_id
		    WHERE t.account_id = ?1 AND `+recvIncomingCond+`
		      AND NOT EXISTS (SELECT 1 FROM receivables r WHERE r.transaction_id = t.id)
		      AND date(t.booking_date) >= ?2 AND julianday(date(t.booking_date)) - julianday(?3) <= ?4
		) WHERE remaining > 0 ORDER BY tdate, id`, account, first, last, recvAutoWindowDays)
	if err != nil {
		return nil, err
	}
	defer trows.Close()
	var out []proposalFound
	for trows.Next() {
		var t struct {
			id, amount, remaining, sender int64
			date, name                    string
		}
		if err := trows.Scan(&t.id, &t.date, &t.name, &t.amount, &t.remaining, &t.sender); err != nil {
			return nil, err
		}
		words := map[string]bool{}
		for _, w := range recvWords(t.name) {
			words[w] = true
		}
		// The shares this row can repay, grouped per person, oldest anchor first.
		var order []int64
		byPerson := map[int64][]openShare{}
		for _, sh := range shares {
			if sh.anchor > t.date || daysBetween(sh.anchor, t.date) > recvAutoWindowDays || rejected[rejection{sh.id, t.id}] {
				continue
			}
			if byPerson[sh.person] == nil {
				order = append(order, sh.person)
			}
			byPerson[sh.person] = append(byPerson[sh.person], sh)
		}
		link := func(sh openShare, amount int64) ProposalLink {
			return ProposalLink{ShareID: sh.id, ReceivableID: sh.receivable, Person: PersonRef{ID: sh.person, Name: sh.name}, Amount: amount}
		}
		// spread allocates the row oldest-first over shares, up to each outstanding.
		spread := func(list []openShare) []ProposalLink {
			var links []ProposalLink
			left := t.remaining
			for _, sh := range list {
				if left <= 0 || len(links) == maxLinkParts {
					break
				}
				a := min(left, sh.outstanding)
				links = append(links, link(sh, a))
				left -= a
			}
			return links
		}
		var best *proposalFound
		consider := func(evidence string, links []ProposalLink, anchor string) {
			if len(links) == 0 {
				return
			}
			if best != nil {
				if c := cmp.Or(cmp.Compare(evidenceRank[evidence], evidenceRank[best.p.Evidence]),
					cmp.Compare(anchor, best.anchor), cmp.Compare(links[0].ShareID, best.p.Links[0].ShareID)); c >= 0 {
					return
				}
			}
			var sum int64
			for _, l := range links {
				sum += l.Amount
			}
			best = &proposalFound{p: Proposal{TransactionID: t.id, AccountID: account, BookingDate: t.date, Counterparty: t.name,
				Amount: t.amount, Remaining: t.remaining, Evidence: evidence, Links: links, Rest: t.remaining - sum}, anchor: anchor}
		}
		for _, person := range order {
			list := byPerson[person]
			var sum int64
			for _, sh := range list {
				sum += sh.outstanding
			}
			oldest := list[0]
			switch {
			case t.sender == person: // (a) the sender is learned for this person, yet no automatic link
				consider("sender", spread(list), oldest.anchor)
			case len(list) >= 2 && t.remaining == sum: // (c) one payment for all the person's shares
				consider("combined", spread(list), oldest.anchor)
			}
			for _, sh := range list { // (b) the amount equals one share's outstanding
				if t.remaining == sh.outstanding {
					consider("amount", []ProposalLink{link(sh, sh.outstanding)}, sh.anchor)
					break
				}
			}
			for w := range names[person] { // (d) a word of the person's name in the counterparty
				if words[w] {
					consider("name", []ProposalLink{link(oldest, min(t.remaining, oldest.outstanding))}, oldest.anchor)
					break
				}
			}
		}
		if best != nil {
			out = append(out, *best)
		}
	}
	return out, trows.Err()
}

// daysBetween is the number of days from a to b (YYYY-MM-DD); a parse error
// counts as far apart.
func daysBetween(a, b string) int {
	d, err := clock.DaysBetween(a, b)
	if err != nil {
		return 1 << 30
	}
	return d
}

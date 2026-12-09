package ledger

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
)

// Receivables (Vorderingen, 1.1 CLAIM-1 to CLAIM-4; plan
// receivables-implementation-plan.md §1-§2). Money advanced for other people on
// a booked outgoing transaction (the anchor) is split into shares per person;
// booked incoming rows of the same account are linked to shares as repayments,
// and a share's remainder can be settled as paid (cash) or forgiven. Bank rows
// are never rewritten. Every remaining amount is derived here, in integer
// cents, from shares, links and settlements: nothing is stored as a balance.
// Members of the anchor's account read; editors write.

const (
	maxReceivableShares = 20
	maxLinkParts        = 20
	maxCandidates       = 30

	msgRecvLinked   = "Dit bedrag is al gekoppeld."
	msgRecvSettled  = "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan."
	msgRecvNoSplit  = "Een voorschot of terugbetaling kan je niet splitsen."
	msgRecvPeople   = "Kies personen van deze rekening."
	msgRecvTooMuch  = "De delen zijn samen meer dan het bedrag."
	msgRecvSameAcct = "Kies een betaling op dezelfde rekening als de uitgave."
	msgRecvTransfer = "Een overschrijving tussen eigen rekeningen is geen voorschot."
	msgRecvMinShare = "Elk deel moet minstens € 0,01 zijn."
)

// Person is someone money can be advanced for, per account (CLAIM-2).
type Person struct {
	ID        int64          `json:"id"`
	AccountID int64          `json:"accountId"`
	Name      string         `json:"name"`
	Phone     *string        `json:"phone"`
	Email     *string        `json:"email"`
	Senders   []PersonSender `json:"senders"`
	Shares    int            `json:"shares"` // the number of shares the person has, open or not
}

// PersonSender is a sender IBAN learned for a person, always masked.
type PersonSender struct {
	ID   int64  `json:"id"`
	IBAN string `json:"iban"`
}

// PersonInput is the body that adds or replaces a person: a full replace, so
// nil (or blank) phone or e-mail clears it.
type PersonInput struct {
	Name  string  `json:"name"`
	Phone *string `json:"phone"`
	Email *string `json:"email"`
}

// PersonRef names a person on a share.
type PersonRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// ShareInput is one person's share in a ReceivableInput, in cents (> 0).
type ShareInput struct {
	PersonID int64 `json:"personId"`
	Amount   int64 `json:"amount"`
}

// ReceivableInput is the body of PUT /api/transactions/{id}/receivable.
// Shares are in the order the user listed the people.
type ReceivableInput struct {
	Mode          string       `json:"mode"` // equal | custom
	PayerIncluded bool         `json:"payerIncluded"`
	Shares        []ShareInput `json:"shares"`
}

// Receivable is one anchor with its derived figures (plan §1). Amount is the
// anchor as booked, so negative; every derived figure is positive cents.
type Receivable struct {
	ID            int64   `json:"id"`
	TransactionID int64   `json:"transactionId"`
	AccountID     int64   `json:"accountId"`
	BookingDate   string  `json:"bookingDate"`
	Counterparty  string  `json:"counterparty"`
	Amount        int64   `json:"amount"`
	Mode          string  `json:"mode"`
	PayerIncluded bool    `json:"payerIncluded"`
	Owed          int64   `json:"owed"`       // Σ share amounts
	OwnShare      int64   `json:"ownShare"`   // |Amount| - Owed
	OwnExpense    int64   `json:"ownExpense"` // OwnShare + Forgiven
	Linked        int64   `json:"linked"`
	Paid          int64   `json:"paid"`
	Forgiven      int64   `json:"forgiven"`
	Outstanding   int64   `json:"outstanding"`
	Shares        []Share `json:"shares"`
	CanEdit       bool    `json:"canEdit"`
}

// Share is what one person owes on one receivable, with its derived figures.
// State is open, repaid, paid or forgiven.
type Share struct {
	ID          int64       `json:"id"`
	Person      PersonRef   `json:"person"`
	Amount      int64       `json:"amount"`
	Linked      int64       `json:"linked"`
	Paid        int64       `json:"paid"`
	Forgiven    int64       `json:"forgiven"`
	Outstanding int64       `json:"outstanding"`
	State       string      `json:"state"`
	Settlement  *Settlement `json:"settlement"`
	Links       []Link      `json:"links"`
}

// Settlement closes a share's remainder without a bank row.
type Settlement struct {
	Kind      string `json:"kind"` // paid | forgiven
	Amount    int64  `json:"amount"`
	CreatedAt string `json:"createdAt"`
}

// Link is cents of a booked incoming transaction allocated to a share.
type Link struct {
	ID            int64  `json:"id"`
	TransactionID int64  `json:"transactionId"`
	BookingDate   string `json:"bookingDate"`
	Counterparty  string `json:"counterparty"`
	Amount        int64  `json:"amount"`
	Source        string `json:"source"` // auto | manual
}

// LinkInput is one part of a Link request: cents of the incoming row for a share.
type LinkInput struct {
	ShareID int64 `json:"shareId"`
	Amount  int64 `json:"amount"`
}

// ReceivableQuery filters Receivables: Scope as TxQuery ("", alles,
// persoonlijk, gedeeld), an optional account (it wins over the scope), and
// Open for receivables with money still outstanding only.
type ReceivableQuery struct {
	Scope     string
	AccountID int64
	Open      bool
}

// Candidate is an incoming row a share's repayment can be linked to.
// Remaining is its amount minus what is already linked from it.
type Candidate struct {
	TransactionID int64  `json:"transactionId"`
	AccountID     int64  `json:"accountId"`
	BookingDate   string `json:"bookingDate"`
	Counterparty  string `json:"counterparty"`
	Amount        int64  `json:"amount"`
	Remaining     int64  `json:"remaining"`
}

// TxReceivable is the anchor note on a transaction (GET /api/transactions).
type TxReceivable struct {
	Owed        int64 `json:"owed"`
	OwnExpense  int64 `json:"ownExpense"`
	Outstanding int64 `json:"outstanding"`
}

// TxRepayment is the repayment note on an incoming transaction.
type TxRepayment struct {
	Linked int64    `json:"linked"`
	People []string `json:"people"`
}

// EqualShares divides total cents over n positions: base = total / n, and
// positions 1..total%n get one cent more (plan §1). With the payer included the
// caller passes n = people + 1 and drops the last position, the payer, who
// therefore never receives a remainder cent. A position can be 0 (1 cent over
// 2); SetReceivable refuses such a share. n <= 0 or total < 0 gives nil.
func EqualShares(total int64, n int) []int64 {
	if n <= 0 || total < 0 {
		return nil
	}
	base, rem := total/int64(n), total%int64(n)
	out := make([]int64, n)
	for i := range out {
		out[i] = base
		if int64(i) < rem {
			out[i]++
		}
	}
	return out
}

// recvEuro is "€ 1.033,47" for a Dutch error text.
func recvEuro(cents int64) string {
	sign := ""
	if cents < 0 {
		sign, cents = "−", -cents
	}
	whole := strconv.FormatInt(cents/100, 10)
	var b strings.Builder
	for i, r := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteRune(r)
	}
	return fmt.Sprintf("%s€ %s,%02d", sign, b.String(), cents%100)
}

// --- people ---------------------------------------------------------------

// cleanPersonInput trims and checks a person's fields as the migration's
// CHECKs do, with a Dutch text instead of a database error.
func cleanPersonInput(in PersonInput) (name string, phone, email any, err error) {
	name = strings.Join(strings.Fields(in.Name), " ")
	if n := utf8.RuneCountInString(name); n < 1 || n > 60 {
		return "", nil, nil, apperr.Invalid("Geef een naam van 1 tot 60 tekens.")
	}
	if strings.ContainsFunc(name, unicode.IsControl) {
		return "", nil, nil, apperr.Invalid("De naam mag geen regeleinden of tabs bevatten.")
	}
	if in.Phone != nil {
		if p := strings.TrimSpace(*in.Phone); p != "" {
			n := utf8.RuneCountInString(p)
			ok := n >= 6 && n <= 20 && !strings.ContainsFunc(p, func(r rune) bool {
				return !(r >= '0' && r <= '9') && !strings.ContainsRune("+ ()-./", r)
			})
			if !ok {
				return "", nil, nil, apperr.Invalid("Dit telefoonnummer klopt niet.")
			}
			phone = p
		}
	}
	if in.Email != nil {
		if e := strings.TrimSpace(*in.Email); e != "" {
			n := utf8.RuneCountInString(e)
			at := strings.Index(e, "@")
			if n < 3 || n > 254 || at < 1 || at == len(e)-1 || strings.ContainsFunc(e, func(r rune) bool {
				return unicode.IsSpace(r) || unicode.IsControl(r)
			}) {
				return "", nil, nil, apperr.Invalid("Dit e-mailadres klopt niet.")
			}
			email = e
		}
	}
	return name, phone, email, nil
}

// People lists an account's people by name, with their masked senders and
// share count. Any member reads; a hidden account is apperr.ErrNotFound.
func (s *Store) People(ctx context.Context, viewer, account int64) ([]Person, error) {
	if _, err := accessOf(ctx, s.db, viewer, account); err != nil {
		return nil, err
	}
	return s.people(ctx, s.db, account, 0)
}

// people reads the people of account (one person when only is not 0).
func (s *Store) people(ctx context.Context, q categorise.DB, account, only int64) ([]Person, error) {
	rows, err := q.QueryContext(ctx, `SELECT p.id, p.account_id, p.name, p.phone, p.email,
		    (SELECT COUNT(*) FROM receivable_shares s WHERE s.person_id = p.id)
		FROM receivable_people p WHERE p.account_id = ? AND (? = 0 OR p.id = ?)
		ORDER BY p.name COLLATE NOCASE, p.id`, account, only, only)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Person{}
	at := map[int64]int{}
	for rows.Next() {
		p := Person{Senders: []PersonSender{}}
		if err := rows.Scan(&p.ID, &p.AccountID, &p.Name, &p.Phone, &p.Email, &p.Shares); err != nil {
			return nil, err
		}
		at[p.ID] = len(list)
		list = append(list, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	senders, err := q.QueryContext(ctx, `SELECT id, person_id, iban FROM receivable_senders
		WHERE account_id = ? AND person_id IS NOT NULL ORDER BY id`, account)
	if err != nil {
		return nil, err
	}
	defer senders.Close()
	for senders.Next() {
		var id, person int64
		var iban string
		if err := senders.Scan(&id, &person, &iban); err != nil {
			return nil, err
		}
		if i, ok := at[person]; ok {
			list[i].Senders = append(list[i].Senders, PersonSender{ID: id, IBAN: MaskIBAN(iban)})
		}
	}
	return list, senders.Err()
}

// editAccount checks that the viewer edits account: hidden is
// apperr.ErrNotFound, read rights only apperr.ErrForbidden.
func editAccount(ctx context.Context, q categorise.DB, viewer, account int64) error {
	a, err := accessOf(ctx, q, viewer, account)
	if err != nil {
		return err
	}
	return a.edit()
}

// PaymentIBAN is the full IBAN of an account the viewer edits, formatted in
// groups of four (FormatIBAN), or nil when the account has none: the one full
// IBAN that leaves the server, for the repayment message (docs/api.md
// "Receivables (1.1)"). Only the account's own IBAN, never a counterparty's.
// Hidden is apperr.ErrNotFound, read rights only apperr.ErrForbidden. Never
// put the IBAN in an error or a log line.
func (s *Store) PaymentIBAN(ctx context.Context, viewer, account int64) (*string, error) {
	if err := editAccount(ctx, s.db, viewer, account); err != nil {
		return nil, err
	}
	var iban string
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(iban, '') FROM accounts WHERE id = ?`, account).Scan(&iban); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.ErrNotFound
		}
		return nil, err
	}
	if f := FormatIBAN(iban); f != "" {
		return &f, nil
	}
	return nil, nil
}

// AddPerson adds a person to an account the viewer edits.
func (s *Store) AddPerson(ctx context.Context, viewer, account int64, in PersonInput) (Person, error) {
	if err := editAccount(ctx, s.db, viewer, account); err != nil {
		return Person{}, err
	}
	name, phone, email, err := cleanPersonInput(in)
	if err != nil {
		return Person{}, err
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO receivable_people (account_id, name, phone, email, created_by)
		VALUES (?, ?, ?, ?, ?)`, account, name, phone, email, viewer)
	if err != nil {
		return Person{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Person{}, err
	}
	return s.person(ctx, s.db, account, id)
}

func (s *Store) person(ctx context.Context, q categorise.DB, account, id int64) (Person, error) {
	list, err := s.people(ctx, q, account, id)
	if err != nil {
		return Person{}, err
	}
	if len(list) == 0 {
		return Person{}, apperr.ErrNotFound
	}
	return list[0], nil
}

// UpdatePerson replaces a person's name, phone and e-mail (a full replace).
func (s *Store) UpdatePerson(ctx context.Context, viewer, account, person int64, in PersonInput) (Person, error) {
	if err := editAccount(ctx, s.db, viewer, account); err != nil {
		return Person{}, err
	}
	name, phone, email, err := cleanPersonInput(in)
	if err != nil {
		return Person{}, err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE receivable_people SET name = ?, phone = ?, email = ?
		WHERE id = ? AND account_id = ?`, name, phone, email, person, account)
	if err != nil {
		return Person{}, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return Person{}, err
	} else if n == 0 {
		return Person{}, apperr.ErrNotFound
	}
	return s.person(ctx, s.db, account, person)
}

// RemovePerson deletes a person without shares; their learned senders go with
// them. A person who still has a share is a conflict.
func (s *Store) RemovePerson(ctx context.Context, viewer, account, person int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := editAccount(ctx, tx, viewer, account); err != nil {
		return err
	}
	var name string
	var shares int
	err = tx.QueryRowContext(ctx, `SELECT name, (SELECT COUNT(*) FROM receivable_shares s WHERE s.person_id = p.id)
		FROM receivable_people p WHERE p.id = ? AND p.account_id = ?`, person, account).Scan(&name, &shares)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.ErrNotFound
	}
	if err != nil {
		return err
	}
	if shares > 0 {
		return apperr.Conflict(name + " heeft nog een voorschot.")
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM receivable_people WHERE id = ?`, person); err != nil {
		return err
	}
	return tx.Commit()
}

// ForgetSender drops a learned sender IBAN of an account the viewer edits.
func (s *Store) ForgetSender(ctx context.Context, viewer, account, sender int64) error {
	if err := editAccount(ctx, s.db, viewer, account); err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM receivable_senders WHERE id = ? AND account_id = ?`, sender, account)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return apperr.ErrNotFound
	}
	return nil
}

// --- derivation ----------------------------------------------------------

// recvShareFigures derives a share's linked, paid, forgiven, outstanding and
// state from its amount, its links and its settlement (plan §1).
func recvShareFigures(sh *Share) {
	sh.Linked, sh.Paid, sh.Forgiven = 0, 0, 0
	for _, l := range sh.Links {
		sh.Linked += l.Amount
	}
	if sh.Settlement != nil {
		if sh.Settlement.Kind == "paid" {
			sh.Paid = sh.Settlement.Amount
		} else {
			sh.Forgiven = sh.Settlement.Amount
		}
	}
	sh.Outstanding = sh.Amount - sh.Linked - sh.Paid - sh.Forgiven
	switch {
	case sh.Outstanding > 0:
		sh.State = "open"
	case sh.Settlement != nil:
		sh.State = sh.Settlement.Kind
	default:
		sh.State = "repaid"
	}
}

// recvFigures derives a receivable's totals from its shares (plan §1). Its
// report delta is Owed - Forgiven, so the anchor's own expense is OwnExpense.
func recvFigures(r *Receivable) {
	r.Owed, r.Linked, r.Paid, r.Forgiven, r.Outstanding = 0, 0, 0, 0, 0
	for i := range r.Shares {
		sh := &r.Shares[i]
		recvShareFigures(sh)
		r.Owed += sh.Amount
		r.Linked += sh.Linked
		r.Paid += sh.Paid
		r.Forgiven += sh.Forgiven
		r.Outstanding += sh.Outstanding
	}
	r.OwnShare = abs(r.Amount) - r.Owed
	r.OwnExpense = r.OwnShare + r.Forgiven
}

func recvIn(n int) string { return "(?" + strings.Repeat(", ?", n-1) + ")" }

// loadReceivables reads the receivables of the anchors the viewer can see that
// match where (a condition on t, the anchor transaction; r the receivable; me
// the viewer's access), newest anchor first, and derives their figures. This is
// the one derivation: every read and every write's answer goes through it.
func loadReceivables(ctx context.Context, q categorise.DB, viewer int64, where string, args ...any) ([]Receivable, error) {
	rows, err := q.QueryContext(ctx, `SELECT r.id, r.transaction_id, t.account_id, t.booking_date, t.counterparty_name, t.amount,
		    r.split_mode, r.payer_included, me.permission = 'edit'
		FROM receivables r JOIN transactions t ON t.id = r.transaction_id
		JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?
		JOIN accounts a ON a.id = t.account_id
		WHERE `+where+` ORDER BY t.booking_date DESC, t.id DESC`, append([]any{viewer}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Receivable{}
	at := map[int64]int{}
	for rows.Next() {
		r := Receivable{Shares: []Share{}}
		if err := rows.Scan(&r.ID, &r.TransactionID, &r.AccountID, &r.BookingDate, &r.Counterparty, &r.Amount,
			&r.Mode, &r.PayerIncluded, &r.CanEdit); err != nil {
			return nil, err
		}
		at[r.ID] = len(list)
		list = append(list, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if len(list) == 0 {
		return list, nil
	}
	ids := make([]any, len(list))
	for i, r := range list {
		ids[i] = r.ID
	}

	shareAt := map[int64][2]int{} // share id -> receivable index, share index
	srows, err := q.QueryContext(ctx, `SELECT s.id, s.receivable_id, s.amount, p.id, p.name, st.kind, st.amount, st.created_at
		FROM receivable_shares s JOIN receivable_people p ON p.id = s.person_id
		LEFT JOIN receivable_settlements st ON st.share_id = s.id
		WHERE s.receivable_id IN `+recvIn(len(ids))+` ORDER BY s.id`, ids...)
	if err != nil {
		return nil, err
	}
	defer srows.Close()
	for srows.Next() {
		var sh Share
		var recv int64
		var kind, created sql.NullString
		var settled sql.NullInt64
		if err := srows.Scan(&sh.ID, &recv, &sh.Amount, &sh.Person.ID, &sh.Person.Name, &kind, &settled, &created); err != nil {
			return nil, err
		}
		if kind.Valid {
			sh.Settlement = &Settlement{Kind: kind.String, Amount: settled.Int64, CreatedAt: created.String}
		}
		sh.Links = []Link{}
		i := at[recv]
		shareAt[sh.ID] = [2]int{i, len(list[i].Shares)}
		list[i].Shares = append(list[i].Shares, sh)
	}
	if err := srows.Err(); err != nil {
		return nil, err
	}
	srows.Close()

	lrows, err := q.QueryContext(ctx, `SELECT l.id, l.share_id, l.transaction_id, t.booking_date, t.counterparty_name, l.amount, l.source
		FROM receivable_links l JOIN receivable_shares s ON s.id = l.share_id JOIN transactions t ON t.id = l.transaction_id
		WHERE s.receivable_id IN `+recvIn(len(ids))+` ORDER BY l.id`, ids...)
	if err != nil {
		return nil, err
	}
	defer lrows.Close()
	for lrows.Next() {
		var l Link
		var share int64
		if err := lrows.Scan(&l.ID, &share, &l.TransactionID, &l.BookingDate, &l.Counterparty, &l.Amount, &l.Source); err != nil {
			return nil, err
		}
		p := shareAt[share]
		list[p[0]].Shares[p[1]].Links = append(list[p[0]].Shares[p[1]].Links, l)
	}
	if err := lrows.Err(); err != nil {
		return nil, err
	}
	for i := range list {
		recvFigures(&list[i])
	}
	return list, nil
}

// Receivables lists the receivables on the viewer's accounts in the query's
// scope or account, newest anchor first. A hidden account is
// apperr.ErrNotFound.
func (s *Store) Receivables(ctx context.Context, viewer int64, q ReceivableQuery) ([]Receivable, error) {
	where, args := "1 = 1", []any{}
	if q.AccountID != 0 {
		if _, err := accessOf(ctx, s.db, viewer, q.AccountID); err != nil {
			return nil, err
		}
		where, args = "t.account_id = ?", []any{q.AccountID}
	} else {
		shared := `(a.shared = 1 OR (SELECT COUNT(*) FROM account_access m WHERE m.account_id = a.id) > 1)`
		switch q.Scope {
		case "", "alles":
		case "persoonlijk":
			where = "NOT " + shared
		case "gedeeld":
			where = shared
		default:
			return nil, apperr.Invalid("Kies alles, persoonlijk of gedeeld.")
		}
	}
	list, err := loadReceivables(ctx, s.db, viewer, where, args...)
	if err != nil || !q.Open {
		return list, err
	}
	return slices.DeleteFunc(list, func(r Receivable) bool { return r.Outstanding <= 0 }), nil
}

// ReceivableOf is the receivable on a transaction the viewer can see;
// apperr.ErrNotFound when the row is hidden or carries none.
func (s *Store) ReceivableOf(ctx context.Context, viewer, txID int64) (Receivable, error) {
	return receivableOf(ctx, s.db, viewer, txID)
}

func receivableOf(ctx context.Context, q categorise.DB, viewer, txID int64) (Receivable, error) {
	list, err := loadReceivables(ctx, q, viewer, "t.id = ?", txID)
	if err != nil {
		return Receivable{}, err
	}
	if len(list) == 0 {
		return Receivable{}, apperr.ErrNotFound
	}
	return list[0], nil
}

// OpenReceivablesFor is Receivables restricted to the accounts user edits,
// with money outstanding, and only their open shares (the weekly reminder,
// CLAIM-4). Read-only members get nothing.
func (s *Store) OpenReceivablesFor(ctx context.Context, user int64) ([]Receivable, error) {
	list, err := loadReceivables(ctx, s.db, user, "me.permission = 'edit'")
	if err != nil {
		return nil, err
	}
	list = slices.DeleteFunc(list, func(r Receivable) bool { return r.Outstanding <= 0 })
	for i := range list {
		list[i].Shares = slices.DeleteFunc(list[i].Shares, func(sh Share) bool { return sh.State != "open" })
	}
	return list, nil
}

// --- anchors -------------------------------------------------------------

// recvTx is what the write paths read of an anchor or incoming transaction.
type recvTx struct {
	id, account, amount   int64
	status, date, iban    string
	accountType           string
	split, anchor, linked bool // has split parts; carries a receivable; has links as a repayment
}

// readRecvTx reads a transaction the viewer may change, with what the
// receivable checks need: hidden is apperr.ErrNotFound, read rights only
// apperr.ErrForbidden (the variant of editable that also returns the type).
func readRecvTx(ctx context.Context, q categorise.DB, viewer, id int64) (recvTx, error) {
	t := recvTx{id: id}
	var permission string
	err := q.QueryRowContext(ctx, `SELECT t.account_id, t.amount, t.status, t.booking_date, COALESCE(t.counterparty_iban, ''), a.type,
		    EXISTS (SELECT 1 FROM transaction_splits sp WHERE sp.transaction_id = t.id),
		    EXISTS (SELECT 1 FROM receivables r WHERE r.transaction_id = t.id),
		    EXISTS (SELECT 1 FROM receivable_links l WHERE l.transaction_id = t.id),
		    me.permission
		FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?
		JOIN accounts a ON a.id = t.account_id WHERE t.id = ?`, viewer, id).Scan(&t.account, &t.amount, &t.status, &t.date,
		&t.iban, &t.accountType, &t.split, &t.anchor, &t.linked, &permission)
	if errors.Is(err, sql.ErrNoRows) {
		return t, apperr.ErrNotFound
	}
	if err != nil {
		return t, err
	}
	return t, access{permission: permission}.edit()
}

// recvShareState is one stored share with what is committed on it.
type recvShareState struct {
	id, person, amount, linked, settled int64
	settlement                          bool
	name                                string
}

// shareStates reads the shares of a receivable with their links and settlement, by person.
func shareStates(ctx context.Context, q categorise.DB, receivable int64) (map[int64]recvShareState, error) {
	rows, err := q.QueryContext(ctx, `SELECT s.id, s.person_id, p.name, s.amount,
		    COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.share_id = s.id), 0),
		    st.share_id IS NOT NULL, COALESCE(st.amount, 0)
		FROM receivable_shares s JOIN receivable_people p ON p.id = s.person_id
		LEFT JOIN receivable_settlements st ON st.share_id = s.id
		WHERE s.receivable_id = ?`, receivable)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]recvShareState{}
	for rows.Next() {
		var st recvShareState
		if err := rows.Scan(&st.id, &st.person, &st.name, &st.amount, &st.linked, &st.settlement, &st.settled); err != nil {
			return nil, err
		}
		out[st.person] = st
	}
	return out, rows.Err()
}

// SetReceivable creates or replaces the receivable on a booked outgoing
// transaction of a current account the viewer edits (plan §2). On a replace,
// shares that stay keep their id (and links); a share with links or a
// settlement cannot be removed or drop below what is already settled on it,
// and a settled share keeps its amount (msgRecvSettled).
func (s *Store) SetReceivable(ctx context.Context, viewer, txID int64, in ReceivableInput) (Receivable, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Receivable{}, err
	}
	defer tx.Rollback()
	t, err := readRecvTx(ctx, tx, viewer, txID)
	if err != nil {
		return Receivable{}, err
	}
	switch {
	case t.status != "booked":
		return Receivable{}, apperr.Invalid("Een voorschot kan pas als de bank de transactie boekt.")
	case t.amount >= 0:
		return Receivable{}, apperr.Invalid("Alleen een uitgave kan een voorschot zijn.")
	case t.accountType != "current":
		return Receivable{}, apperr.Invalid("Kies een uitgave op een betaalrekening.")
	case t.split:
		return Receivable{}, apperr.Invalid("Maak eerst de splitsing ongedaan.")
	case t.linked:
		return Receivable{}, apperr.Invalid("Deze transactie is al een terugbetaling.")
	case in.Mode != "equal" && in.Mode != "custom":
		return Receivable{}, apperr.Invalid("Kies gelijk verdelen of zelf verdelen.")
	case len(in.Shares) < 1 || len(in.Shares) > maxReceivableShares:
		return Receivable{}, apperr.Invalid("Kies 1 tot 20 personen.")
	}
	// Not a transfer between own accounts: to an own Saldo IBAN (as
	// checkRepaymentRow), or marked a transfer by the viewer.
	var transfer bool
	if err := tx.QueryRowContext(ctx, `SELECT (?1 <> '' AND EXISTS (SELECT 1 FROM accounts WHERE iban = ?1))
		    OR EXISTS (SELECT 1 FROM transfer_overrides WHERE user_id = ?2 AND transaction_id = ?3 AND is_transfer = 1)`,
		t.iban, viewer, txID).Scan(&transfer); err != nil {
		return Receivable{}, err
	}
	if transfer {
		return Receivable{}, apperr.Invalid(msgRecvTransfer)
	}
	total := abs(t.amount)

	// People: distinct, of this account.
	seen := map[int64]bool{}
	persons := make([]any, 0, len(in.Shares))
	for _, sh := range in.Shares {
		if seen[sh.PersonID] {
			return Receivable{}, apperr.Invalid(msgRecvPeople)
		}
		seen[sh.PersonID] = true
		persons = append(persons, sh.PersonID)
	}
	var found int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM receivable_people WHERE account_id = ? AND id IN `+recvIn(len(persons)),
		append([]any{t.account}, persons...)...).Scan(&found); err != nil {
		return Receivable{}, err
	}
	if found != len(persons) {
		return Receivable{}, apperr.Invalid(msgRecvPeople)
	}

	// Amounts: each > 0, together at most the anchor (each bounded first, so the sum cannot overflow).
	var sum int64
	for _, sh := range in.Shares {
		if sh.Amount <= 0 { // also an equal division of too few cents (1 cent over 2)
			return Receivable{}, apperr.Invalid(msgRecvMinShare)
		}
		if sh.Amount > total {
			return Receivable{}, apperr.Invalid(msgRecvTooMuch)
		}
		sum += sh.Amount
	}
	if sum > total {
		return Receivable{}, apperr.Invalid(msgRecvTooMuch)
	}
	if in.Mode == "equal" {
		var want []int64
		if in.PayerIncluded {
			want = EqualShares(total, len(in.Shares)+1)[:len(in.Shares)]
		} else {
			want = EqualShares(sum, len(in.Shares))
		}
		for i, sh := range in.Shares {
			if sh.Amount != want[i] {
				return Receivable{}, apperr.Invalid("De verdeling klopt niet. Laad opnieuw.")
			}
		}
	}

	var recv int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM receivables WHERE transaction_id = ?`, txID).Scan(&recv)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		res, err := tx.ExecContext(ctx, `INSERT INTO receivables (transaction_id, split_mode, payer_included, created_by)
			VALUES (?, ?, ?, ?)`, txID, in.Mode, in.PayerIncluded, viewer)
		if err != nil {
			return Receivable{}, err
		}
		if recv, err = res.LastInsertId(); err != nil {
			return Receivable{}, err
		}
	case err != nil:
		return Receivable{}, err
	default:
		stored, err := shareStates(ctx, tx, recv)
		if err != nil {
			return Receivable{}, err
		}
		for person, st := range stored {
			committed := st.linked + st.settled
			if !seen[person] {
				if st.linked > 0 || st.settlement {
					return Receivable{}, apperr.Conflict("Ontkoppel eerst de terugbetaling van " + st.name + ".")
				}
				if _, err := tx.ExecContext(ctx, `DELETE FROM receivable_shares WHERE id = ?`, st.id); err != nil {
					return Receivable{}, err
				}
				continue
			}
			for _, sh := range in.Shares {
				// A settlement closed the remainder at the old amount: another
				// amount would leave money open next to it, so undo it first.
				if sh.PersonID == person && st.settlement && sh.Amount != st.amount {
					return Receivable{}, apperr.Conflict(msgRecvSettled)
				}
				if sh.PersonID == person && sh.Amount < committed {
					return Receivable{}, apperr.Conflict(st.name + " betaalde al " + recvEuro(committed) + " terug.")
				}
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE receivables SET split_mode = ?, payer_included = ? WHERE id = ?`,
			in.Mode, in.PayerIncluded, recv); err != nil {
			return Receivable{}, err
		}
	}
	for _, sh := range in.Shares {
		if _, err := tx.ExecContext(ctx, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (?, ?, ?)
			ON CONFLICT (receivable_id, person_id) DO UPDATE SET amount = excluded.amount`, recv, sh.PersonID, sh.Amount); err != nil {
			return Receivable{}, err
		}
	}
	// New or larger shares can make a waiting repayment certain (plan §3).
	if _, err := MatchRepayments(ctx, tx, t.account); err != nil {
		return Receivable{}, err
	}
	out, err := receivableOf(ctx, tx, viewer, txID)
	if err != nil {
		return Receivable{}, err
	}
	if err := tx.Commit(); err != nil {
		return Receivable{}, err
	}
	return out, nil
}

// RemoveReceivable deletes the receivable on a transaction the viewer edits;
// its settlements and rejections go with it. Links must be undone first.
func (s *Store) RemoveReceivable(ctx context.Context, viewer, txID int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := readRecvTx(ctx, tx, viewer, txID); err != nil {
		return err
	}
	var recv int64
	var links bool
	err = tx.QueryRowContext(ctx, `SELECT r.id, EXISTS (SELECT 1 FROM receivable_links l
		    JOIN receivable_shares s ON s.id = l.share_id WHERE s.receivable_id = r.id)
		FROM receivables r WHERE r.transaction_id = ?`, txID).Scan(&recv, &links)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.ErrNotFound
	}
	if err != nil {
		return err
	}
	if links {
		return apperr.Conflict("Ontkoppel eerst de terugbetalingen.")
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM receivables WHERE id = ?`, recv); err != nil {
		return err
	}
	return tx.Commit()
}

// --- shares --------------------------------------------------------------

// recvShare is a share as the write paths read it, with its anchor.
type recvShare struct {
	id, person, amount, linked, settled int64
	settlement                          bool
	anchorTx, account                   int64
	anchorDate                          string
}

func (sh recvShare) outstanding() int64 { return sh.amount - sh.linked - sh.settled }

// readShare reads a share on an account the viewer can see (else
// apperr.ErrNotFound); with edit, read rights only are apperr.ErrForbidden.
func readShare(ctx context.Context, q categorise.DB, viewer, shareID int64, edit bool) (recvShare, error) {
	sh := recvShare{id: shareID}
	var permission string
	err := q.QueryRowContext(ctx, `SELECT s.person_id, s.amount,
		    COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.share_id = s.id), 0),
		    st.share_id IS NOT NULL, COALESCE(st.amount, 0), t.id, t.account_id, t.booking_date, me.permission
		FROM receivable_shares s JOIN receivables r ON r.id = s.receivable_id JOIN transactions t ON t.id = r.transaction_id
		JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?
		LEFT JOIN receivable_settlements st ON st.share_id = s.id
		WHERE s.id = ?`, viewer, shareID).Scan(&sh.person, &sh.amount, &sh.linked, &sh.settlement, &sh.settled,
		&sh.anchorTx, &sh.account, &sh.anchorDate, &permission)
	if errors.Is(err, sql.ErrNoRows) {
		return sh, apperr.ErrNotFound
	}
	if err != nil {
		return sh, err
	}
	if edit {
		err = access{permission: permission}.edit()
	}
	return sh, err
}

// Settle closes a share's whole remainder as paid (cash, no bank row; not
// expense, not income) or forgiven (own expense on the anchor's date).
func (s *Store) Settle(ctx context.Context, viewer, shareID int64, kind string) (Receivable, error) {
	if kind != "paid" && kind != "forgiven" {
		return Receivable{}, apperr.Invalid("Kies betaald of kwijtgescholden.")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Receivable{}, err
	}
	defer tx.Rollback()
	sh, err := readShare(ctx, tx, viewer, shareID, true)
	if err != nil {
		return Receivable{}, err
	}
	if sh.settlement {
		return Receivable{}, apperr.Conflict(msgRecvSettled)
	}
	open := sh.outstanding()
	if open <= 0 {
		return Receivable{}, apperr.Conflict("Er staat niets meer open.")
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO receivable_settlements (share_id, kind, amount, created_by) VALUES (?, ?, ?, ?)`,
		shareID, kind, open, viewer); err != nil {
		return Receivable{}, err
	}
	out, err := receivableOf(ctx, tx, viewer, sh.anchorTx)
	if err != nil {
		return Receivable{}, err
	}
	return out, tx.Commit()
}

// Unsettle undoes a share's settlement: its remainder reopens. A share
// without one is left as it is.
func (s *Store) Unsettle(ctx context.Context, viewer, shareID int64) (Receivable, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Receivable{}, err
	}
	defer tx.Rollback()
	sh, err := readShare(ctx, tx, viewer, shareID, true)
	if err != nil {
		return Receivable{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM receivable_settlements WHERE share_id = ?`, shareID); err != nil {
		return Receivable{}, err
	}
	// The reopened remainder can make a waiting repayment certain (plan §3).
	if _, err := MatchRepayments(ctx, tx, sh.account); err != nil {
		return Receivable{}, err
	}
	out, err := receivableOf(ctx, tx, viewer, sh.anchorTx)
	if err != nil {
		return Receivable{}, err
	}
	return out, tx.Commit()
}

// --- repayments ----------------------------------------------------------

// checkRepaymentRow refuses an incoming row that cannot be a repayment
// (account-level facts: booked, positive, not split, a current account, not
// from an own Saldo account, not a contribution).
func checkRepaymentRow(ctx context.Context, q categorise.DB, t recvTx) error {
	switch {
	case t.status != "booked":
		return apperr.Invalid("Een terugbetaling kan pas als de bank de transactie boekt.")
	case t.amount <= 0:
		return apperr.Invalid("Alleen een ontvangst kan een terugbetaling zijn.")
	case t.accountType != "current":
		return apperr.Invalid("Kies een betaling op een betaalrekening.")
	case t.split:
		return apperr.Invalid("Maak eerst de splitsing ongedaan.")
	}
	if t.iban == "" {
		return nil
	}
	var own, contribution bool
	if err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM accounts WHERE iban = ?),
		    EXISTS (SELECT 1 FROM contribution_senders WHERE account_id = ? AND iban = ?)
		    OR EXISTS (SELECT 1 FROM contributors WHERE account_id = ? AND iban = ?)`,
		t.iban, t.account, t.iban, t.account, t.iban).Scan(&own, &contribution); err != nil {
		return err
	}
	if own {
		return apperr.Invalid("Een overschrijving tussen eigen rekeningen is geen terugbetaling.")
	}
	if contribution {
		return apperr.Invalid("Deze betaling telt als bijdrage.")
	}
	return nil
}

// Link allocates cents of a booked incoming transaction to open, unsettled
// shares whose anchors are on the same account (a manual link). All reads the
// checks depend on happen in the one database transaction: the row's existing
// links plus the parts may not exceed its amount, and no part its share's
// outstanding, else "Dit bedrag is al gekoppeld." (the double-allocation
// guard). A second link of the same pair adds to the first. It answers the
// touched receivables in part order.
func (s *Store) Link(ctx context.Context, viewer, incomingTx int64, parts []LinkInput) ([]Receivable, error) {
	if len(parts) < 1 || len(parts) > maxLinkParts {
		return nil, apperr.Invalid("Kies 1 tot 20 delen.")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	t, err := readRecvTx(ctx, tx, viewer, incomingTx)
	if err != nil {
		return nil, err
	}
	if err := checkRepaymentRow(ctx, tx, t); err != nil {
		return nil, err
	}
	seen := map[int64]bool{}
	var sum int64
	shares := make([]recvShare, len(parts))
	for i, p := range parts {
		if seen[p.ShareID] {
			return nil, apperr.Invalid("Kies elke persoon één keer.")
		}
		seen[p.ShareID] = true
		if p.Amount <= 0 {
			return nil, apperr.Invalid("Elk bedrag is meer dan 0.")
		}
		if p.Amount > t.amount { // bounded before summing
			return nil, apperr.Conflict(msgRecvLinked)
		}
		sum += p.Amount
		sh, err := readShare(ctx, tx, viewer, p.ShareID, true)
		if err != nil {
			return nil, err
		}
		switch {
		case sh.account != t.account:
			return nil, apperr.Invalid(msgRecvSameAcct)
		case sh.settlement:
			return nil, apperr.Invalid(msgRecvSettled)
		case t.date < sh.anchorDate:
			return nil, apperr.Invalid("De terugbetaling ligt voor de uitgave.")
		case p.Amount > sh.outstanding():
			return nil, apperr.Conflict(msgRecvLinked)
		}
		shares[i] = sh
	}
	var already int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(amount), 0) FROM receivable_links WHERE transaction_id = ?`,
		incomingTx).Scan(&already); err != nil {
		return nil, err
	}
	if already+sum > t.amount {
		return nil, apperr.Conflict(msgRecvLinked)
	}
	for _, p := range parts {
		if _, err := tx.ExecContext(ctx, `INSERT INTO receivable_links (share_id, transaction_id, amount, source, created_by)
			VALUES (?, ?, ?, 'manual', ?)
			ON CONFLICT (share_id, transaction_id) DO UPDATE SET amount = amount + excluded.amount`,
			p.ShareID, incomingTx, p.Amount, viewer); err != nil {
			return nil, err
		}
	}
	// A confirmed link teaches the sender (plan §3); with a learned sender a
	// later payment of the same person may now be certain.
	if t.iban != "" {
		for i := range parts {
			if err := learnSender(ctx, tx, t.account, t.iban, shares[i].person); err != nil {
				return nil, err
			}
		}
	}
	if _, err := MatchRepayments(ctx, tx, t.account); err != nil {
		return nil, err
	}
	out := []Receivable{}
	done := map[int64]bool{}
	for _, sh := range shares {
		if done[sh.anchorTx] {
			continue
		}
		done[sh.anchorTx] = true
		r, err := receivableOf(ctx, tx, viewer, sh.anchorTx)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, tx.Commit()
}

// Unlink removes a link and stores a rejection for its pair, so the row is
// never auto-linked again (to any share) nor proposed for that share. The
// learned sender stays.
func (s *Store) Unlink(ctx context.Context, viewer, linkID int64) (Receivable, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Receivable{}, err
	}
	defer tx.Rollback()
	var share, incoming int64
	err = tx.QueryRowContext(ctx, `SELECT share_id, transaction_id FROM receivable_links WHERE id = ?`, linkID).Scan(&share, &incoming)
	if errors.Is(err, sql.ErrNoRows) {
		return Receivable{}, apperr.ErrNotFound
	}
	if err != nil {
		return Receivable{}, err
	}
	sh, err := readShare(ctx, tx, viewer, share, true)
	if err != nil {
		return Receivable{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM receivable_links WHERE id = ?`, linkID); err != nil {
		return Receivable{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO receivable_rejections (share_id, transaction_id) VALUES (?, ?)`,
		share, incoming); err != nil {
		return Receivable{}, err
	}
	out, err := receivableOf(ctx, tx, viewer, sh.anchorTx)
	if err != nil {
		return Receivable{}, err
	}
	return out, tx.Commit()
}

// Reject ("Nee") stores that an incoming row is not a repayment of a share.
func (s *Store) Reject(ctx context.Context, viewer, shareID, incomingTx int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	sh, err := readShare(ctx, tx, viewer, shareID, true)
	if err != nil {
		return err
	}
	var account int64
	err = tx.QueryRowContext(ctx, `SELECT account_id FROM transactions WHERE id = ?`, incomingTx).Scan(&account)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && account != sh.account) {
		return apperr.ErrNotFound // a row of another account is not this share's to reject
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO receivable_rejections (share_id, transaction_id) VALUES (?, ?)`,
		shareID, incomingTx); err != nil {
		return err
	}
	return tx.Commit()
}

// RepaymentCandidates lists the 30 newest incoming rows a share can be linked
// to by hand: booked, positive and not split, on the anchor's account, dated
// on or after the anchor, not from an own Saldo account or a contribution
// sender, with cents left to link. A rejection does not hide a row here: a
// manual pick stays possible. Any member reads.
func (s *Store) RepaymentCandidates(ctx context.Context, viewer, shareID int64) ([]Candidate, error) {
	sh, err := readShare(ctx, s.db, viewer, shareID, false)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, account_id, booking_date, counterparty_name, amount, remaining FROM (
		    SELECT t.id, t.account_id, t.booking_date, t.counterparty_name, t.amount,
		           t.amount - COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.transaction_id = t.id), 0) AS remaining
		    FROM transactions t JOIN accounts a ON a.id = t.account_id
		    WHERE t.account_id = ? AND t.booking_date >= ? AND `+recvIncomingCond+`
		) WHERE remaining > 0 ORDER BY booking_date DESC, id DESC LIMIT ?`, sh.account, sh.anchorDate, maxCandidates)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Candidate{}
	for rows.Next() {
		var c Candidate
		if err := rows.Scan(&c.TransactionID, &c.AccountID, &c.BookingDate, &c.Counterparty, &c.Amount, &c.Remaining); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// --- transaction notes -----------------------------------------------------

// recvBusy is true for a transaction that carries a receivable or has links
// as a repayment: such a row cannot be split.
func recvBusy(ctx context.Context, q categorise.DB, id int64) (bool, error) {
	var busy bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM receivables WHERE transaction_id = ?)
		OR EXISTS (SELECT 1 FROM receivable_links WHERE transaction_id = ?)`, id, id).Scan(&busy)
	return busy, err
}

// receivableNotes fills Receivable on the page's anchors and Repayment on its
// linked incoming rows, in two queries for the whole page (like splits).
func (s *Store) receivableNotes(ctx context.Context, items []Transaction) error {
	if len(items) == 0 {
		return nil
	}
	at := map[int64]int{}
	ids := make([]any, len(items))
	for i, t := range items {
		at[t.ID] = i
		ids[i] = t.ID
	}
	rows, err := s.db.QueryContext(ctx, `SELECT r.transaction_id, s.amount,
		    COALESCE((SELECT SUM(l.amount) FROM receivable_links l WHERE l.share_id = s.id), 0),
		    COALESCE(st.kind, ''), COALESCE(st.amount, 0)
		FROM receivables r JOIN receivable_shares s ON s.receivable_id = r.id
		LEFT JOIN receivable_settlements st ON st.share_id = s.id
		WHERE r.transaction_id IN `+recvIn(len(ids))+` ORDER BY s.id`, ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	recv := map[int64]*Receivable{}
	for rows.Next() {
		var id, linked, settled int64
		var kind string
		sh := Share{}
		if err := rows.Scan(&id, &sh.Amount, &linked, &kind, &settled); err != nil {
			return err
		}
		if linked > 0 {
			sh.Links = []Link{{Amount: linked}}
		}
		if kind != "" {
			sh.Settlement = &Settlement{Kind: kind, Amount: settled}
		}
		r := recv[id]
		if r == nil {
			r = &Receivable{Amount: items[at[id]].Amount}
			recv[id] = r
		}
		r.Shares = append(r.Shares, sh)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for id, r := range recv {
		recvFigures(r)
		items[at[id]].Receivable = &TxReceivable{Owed: r.Owed, OwnExpense: r.OwnExpense, Outstanding: r.Outstanding}
	}

	lrows, err := s.db.QueryContext(ctx, `SELECT l.transaction_id, l.amount, p.name
		FROM receivable_links l JOIN receivable_shares s ON s.id = l.share_id JOIN receivable_people p ON p.id = s.person_id
		WHERE l.transaction_id IN `+recvIn(len(ids))+` ORDER BY l.id`, ids...)
	if err != nil {
		return err
	}
	defer lrows.Close()
	for lrows.Next() {
		var id, amount int64
		var name string
		if err := lrows.Scan(&id, &amount, &name); err != nil {
			return err
		}
		t := &items[at[id]]
		if t.Repayment == nil {
			t.Repayment = &TxRepayment{People: []string{}}
		}
		t.Repayment.Linked += amount
		if !slices.Contains(t.Repayment.People, name) {
			t.Repayment.People = append(t.Repayment.People, name)
		}
	}
	return lrows.Err()
}

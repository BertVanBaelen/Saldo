package ledger

import (
	"context"
	"database/sql"
	"encoding/base64"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// Transaction is a transaction as the viewer sees it (docs/api.md).
type Transaction struct {
	ID            int64     `json:"id"`
	AccountID     int64     `json:"accountId"`
	BookingDate   string    `json:"bookingDate"`
	Amount        int64     `json:"amount"`
	Counterparty  string    `json:"counterparty"`
	Communication string    `json:"communication"`
	Status        string    `json:"status"`
	Category      *Category `json:"category"`
	// CategoryOrigin is manual, rule, suggestion or import; nil without a
	// category. RuleID is the rule that set it, only when the viewer can see
	// that rule. A split row shows neither, nor its own category: Splits.
	CategoryOrigin *string `json:"categoryOrigin"`
	RuleID         *int64  `json:"ruleId"`
	Note           *string `json:"note"`
	Splits         []Split `json:"splits"`
	Transfer       bool    `json:"transfer"`
	// TransferKind is saved, shared or internal; nil when Transfer is false.
	// TransferOverride is the viewer's own "is / is geen overschrijving".
	TransferKind     *string `json:"transferKind"`
	TransferOverride *bool   `json:"transferOverride"`
	// Contribution names the member whose claimed sender paid this incoming
	// booked row of a shared account (0.6-5); nil elsewhere.
	Contribution *ContributionLabel `json:"contribution"`
	// Receivable is set on an anchor (a booked expense with a receivable),
	// Repayment on an incoming row with repayment links (1.1); nil elsewhere.
	Receivable *TxReceivable `json:"receivable"`
	Repayment  *TxRepayment  `json:"repayment"`
	// HasReceipt: a till receipt (1.2) hangs on this transaction.
	HasReceipt bool `json:"hasReceipt"`
}

// Split is one part of a split transaction, signed like its amount.
type Split struct {
	Category Category `json:"category"`
	Amount   int64    `json:"amount"`
}

// Category is the short category reference on a transaction.
type Category struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Colour string `json:"colour"`
}

// Page is one page of transactions; Next is the cursor of the next page and
// Total the number of rows that match the filters, on every page.
type Page struct {
	Items []Transaction `json:"items"`
	Next  *string       `json:"next"`
	Total int           `json:"total"`
}

// Paging limits for GET /api/transactions.
const (
	DefaultLimit = 50
	MaxLimit     = 200
	maxQuery     = 100
)

// TxQuery filters the viewer's transactions.
type TxQuery struct {
	AccountID     int64  // 0 = every visible account
	Scope         string // "", "alles", "persoonlijk" or "gedeeld"
	Q             string // search in counterparty, communication and amount
	Uncategorised bool
	Category      string // a report key: top category id, "none", "toShared", "toOwn" or "saved" (0.8-0a); "" = all (0.7-2)
	From, To      string // booking dates YYYY-MM-DD, inclusive; "" = open
	Before        string // cursor from Page.Next
	Limit         int    // 0 = DefaultLimit
}

// cursor is the position after which the next page starts (newest first).
type cursor struct {
	date string
	id   int64
}

func (c cursor) encode() string {
	return base64.RawURLEncoding.EncodeToString([]byte(c.date + "|" + strconv.FormatInt(c.id, 10)))
}

func decodeCursor(s string) (cursor, error) {
	bad := apperr.Invalid("Deze lijst is verouderd. Laad de transacties opnieuw.")
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return cursor{}, bad
	}
	date, idText, ok := strings.Cut(string(b), "|")
	if !ok {
		return cursor{}, bad
	}
	if _, err := time.Parse(time.DateOnly, date); err != nil {
		return cursor{}, bad
	}
	id, err := strconv.ParseInt(idText, 10, 64)
	if err != nil || id <= 0 {
		return cursor{}, bad
	}
	return cursor{date: date, id: id}, nil
}

// visibleTx is the viewer's transactions with the per-viewer transfer flag
// (analysis 5.2, plan 0.6-3). other_id is the other side among the accounts
// the viewer can see: (a) the account whose IBAN is the counterparty IBAN,
// else (b) the account of a booked row with the opposite amount, same
// currency, within 3 days, whose IBANs do not contradict the pair (a row
// from IBAN X does not pair with an account whose IBAN is Y). A transaction
// is a transfer when it has an other side, unless the viewer marked it
// otherwise (override). Both only ever look in vis, so another user's personal accounts never match. booked is the
// viewer's booked rows, materialised once per query: SQLite gives it an
// automatic index for the per-row lookup (a scan of the 7-day window per
// visible account instead took seconds on 20 000 rows). The first two
// parameters are the viewer's id.
const visibleTx = `
WITH vis AS (
    SELECT x.account_id, a.type, COALESCE(a.iban, '') AS iban,
           (SELECT COUNT(*) FROM account_access m WHERE m.account_id = x.account_id) AS members,
           (a.shared = 1 OR (SELECT COUNT(*) FROM account_access m WHERE m.account_id = x.account_id) > 1) AS shared
    FROM account_access x JOIN accounts a ON a.id = x.account_id WHERE x.user_id = ?
), viban AS (
    SELECT account_id AS id, iban FROM vis WHERE iban <> ''
), booked AS MATERIALIZED (
    SELECT p.id, p.account_id, p.amount, p.currency, p.booking_date,
           COALESCE(p.counterparty_iban, '') AS counterparty_iban, vis.iban
    FROM vis JOIN transactions p ON p.account_id = vis.account_id
    WHERE p.status = 'booked' AND p.amount <> 0
), tx0 AS (
    SELECT t.*, vis.members, vis.shared, vis.type AS account_type,
           (SELECT o.is_transfer FROM transfer_overrides o WHERE o.user_id = ? AND o.transaction_id = t.id) AS override,
           COALESCE(
               (SELECT MIN(viban.id) FROM viban WHERE viban.iban = t.counterparty_iban AND viban.id <> t.account_id),
               (SELECT p.account_id FROM booked p
                WHERE t.amount <> 0 AND p.amount = -t.amount AND p.account_id <> t.account_id
                  AND p.booking_date BETWEEN date(t.booking_date, '-3 days') AND date(t.booking_date, '+3 days')
                  AND p.currency = t.currency
                  AND (COALESCE(t.counterparty_iban, '') = '' OR p.iban = '' OR p.iban = t.counterparty_iban)
                  AND (p.counterparty_iban = '' OR vis.iban = '' OR vis.iban = p.counterparty_iban)
                ORDER BY abs(julianday(p.booking_date) - julianday(t.booking_date)), p.id LIMIT 1)
           ) AS other_id
    FROM transactions t JOIN vis ON vis.account_id = t.account_id
), tx AS (
    SELECT tx0.*, COALESCE(override, other_id IS NOT NULL) AS is_transfer FROM tx0
)`

// transferKind is the kind of a transfer (docs/api.md): saved when money
// leaves a current account for a savings or investment account, shared when it
// leaves a personal account for a shared one (IsShared: the flag or more than
// one member), else internal. The other side's type and shared come from vis,
// so only from an account the viewer can see.
const transferKind = `CASE WHEN tx.is_transfer = 0 THEN NULL
    WHEN tx.amount < 0 AND ov.type IN ('savings', 'investment') AND tx.account_type = 'current' THEN 'saved'
    WHEN tx.amount < 0 AND tx.shared = 0 AND ov.shared = 1 THEN 'shared'
    ELSE 'internal' END`

// uncategorisedCond: no category, no split, and not a transfer for the viewer.
// Nor (1.1) an incoming row whose repayment links cover its whole amount, or an
// anchor with no own expense (owed - forgiven equals the whole amount): neither
// leaves a cent to categorise. No parameters, so argument order is unchanged.
const uncategorisedCond = `tx.category_id IS NULL AND tx.is_transfer = 0
    AND NOT EXISTS (SELECT 1 FROM transaction_splits sp WHERE sp.transaction_id = tx.id)
    AND NOT (tx.amount > 0 AND COALESCE((SELECT SUM(rl.amount) FROM receivable_links rl WHERE rl.transaction_id = tx.id), 0) >= tx.amount)
    AND NOT EXISTS (SELECT 1 FROM receivables rr WHERE rr.transaction_id = tx.id
        AND (SELECT SUM(rs.amount) FROM receivable_shares rs WHERE rs.receivable_id = rr.id)
          - COALESCE((SELECT SUM(st.amount) FROM receivable_settlements st JOIN receivable_shares rs ON rs.id = st.share_id
                      WHERE rs.receivable_id = rr.id AND st.kind = 'forgiven'), 0) = -tx.amount)`

// Transactions returns one page of the viewer's transactions, newest first
// (booking date, then id). A hidden account answers apperr.ErrNotFound.
func (s *Store) Transactions(ctx context.Context, viewer int64, q TxQuery) (Page, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultLimit
	}
	limit = min(limit, MaxLimit)

	where, args, err := s.filters(ctx, viewer, q)
	if err != nil {
		return Page{}, err
	}
	prefix := visibleTx
	if q.Category != "" {
		prefix = reportBase // no parameters added, so the argument order is the same
	}
	page := Page{Items: []Transaction{}}
	if err := s.db.QueryRowContext(ctx, prefix+` SELECT COUNT(*) FROM tx WHERE `+strings.Join(where, " AND "),
		append([]any{viewer, viewer}, args...)...).Scan(&page.Total); err != nil {
		return Page{}, err
	}
	if q.Before != "" {
		c, err := decodeCursor(q.Before)
		if err != nil {
			return Page{}, err
		}
		where = append(where, `(tx.booking_date < ? OR (tx.booking_date = ? AND tx.id < ?))`)
		args = append(args, c.date, c.date, c.id)
	}
	items, err := s.items(ctx, viewer, prefix, where, args, limit+1)
	if err != nil {
		return Page{}, err
	}
	page.Items = items
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		last := page.Items[limit-1]
		next := cursor{date: last.BookingDate, id: last.ID}.encode()
		page.Next = &next
	}
	return page, nil
}

// visibleRule is the rule of tx when the viewer can see it (the viewer's own
// user rule, or a rule of an account the viewer holds), else NULL. Its two
// parameters are the viewer's id.
const visibleRule = `(SELECT r.id FROM rules r WHERE r.id = tx.rule_id
    AND (r.user_id = ? OR EXISTS (SELECT 1 FROM account_access a WHERE a.account_id = r.account_id AND a.user_id = ?)))`

// items reads at most limit of the viewer's transactions that match where,
// newest first, with their split parts (one query for the whole page). prefix
// is visibleTx, plus reportParts when where uses the drill-down fragment.
func (s *Store) items(ctx context.Context, viewer int64, prefix string, where []string, args []any, limit int) ([]Transaction, error) {
	query := prefix + `
		SELECT tx.id, tx.account_id, tx.booking_date, tx.amount, tx.counterparty_name, tx.communication,
		       tx.status, c.id, c.name, ` + effectiveColour("c") + `, tx.category_origin, ` + visibleRule + `, tx.note, tx.is_transfer,
		       ` + transferKind + `, tx.override, cs.user_id, cu.display_name, ct.id, ct.name
		FROM tx LEFT JOIN categories c ON c.id = tx.category_id LEFT JOIN vis ov ON ov.account_id = tx.other_id
		LEFT JOIN contribution_senders cs ON cs.account_id = tx.account_id AND cs.iban = tx.counterparty_iban
		     AND tx.shared = 1 AND tx.status = 'booked' AND tx.amount > 0
		LEFT JOIN users cu ON cu.id = cs.user_id
		LEFT JOIN contributors ct ON ct.account_id = tx.account_id AND ct.iban = tx.counterparty_iban
		     AND tx.shared = 1 AND tx.status = 'booked' AND tx.amount > 0
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY tx.booking_date DESC, tx.id DESC
		LIMIT ?`
	all := append([]any{viewer, viewer, viewer, viewer}, args...)
	rows, err := s.db.QueryContext(ctx, query, append(all, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Transaction{}
	for rows.Next() {
		var t Transaction
		var catID sql.NullInt64
		var catName, catColour, claimantName sql.NullString
		var claimant, contributor sql.NullInt64
		var contributorName sql.NullString
		if err := rows.Scan(&t.ID, &t.AccountID, &t.BookingDate, &t.Amount, &t.Counterparty, &t.Communication,
			&t.Status, &catID, &catName, &catColour, &t.CategoryOrigin, &t.RuleID, &t.Note, &t.Transfer,
			&t.TransferKind, &t.TransferOverride, &claimant, &claimantName, &contributor, &contributorName); err != nil {
			return nil, err
		}
		if claimant.Valid {
			t.Contribution = &ContributionLabel{Name: claimantName.String, Me: claimant.Int64 == viewer}
		} else if contributor.Valid { // a contributor without Saldo (0.8.1-7)
			t.Contribution = &ContributionLabel{Name: contributorName.String, ContributorID: &contributor.Int64}
		}
		if catID.Valid {
			t.Category = &Category{ID: catID.Int64, Name: catName.String, Colour: catColour.String}
		} else {
			t.CategoryOrigin, t.RuleID = nil, nil
		}
		items = append(items, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if err := s.splits(ctx, items); err != nil {
		return nil, err
	}
	if err := s.receiptFlags(ctx, items); err != nil {
		return nil, err
	}
	return items, s.receivableNotes(ctx, items)
}

// splits fills the split parts of items, in stored order, and hides the
// row's own category of a split row.
func (s *Store) splits(ctx context.Context, items []Transaction) error {
	if len(items) == 0 {
		return nil
	}
	at := map[int64]int{}
	ids := make([]any, len(items))
	for i, t := range items {
		at[t.ID] = i
		ids[i] = t.ID
	}
	rows, err := s.db.QueryContext(ctx, `SELECT s.transaction_id, c.id, c.name, `+effectiveColour("c")+`, s.amount
		FROM transaction_splits s JOIN categories c ON c.id = s.category_id
		WHERE s.transaction_id IN (?`+strings.Repeat(", ?", len(ids)-1)+`) ORDER BY s.id`, ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var p Split
		if err := rows.Scan(&id, &p.Category.ID, &p.Category.Name, &p.Category.Colour, &p.Amount); err != nil {
			return err
		}
		t := &items[at[id]]
		t.Splits = append(t.Splits, p)
		t.Category, t.CategoryOrigin, t.RuleID = nil, nil, nil
	}
	return rows.Err()
}

// transaction reads one of the viewer's transactions as GET
// /api/transactions shows it.
func (s *Store) transaction(ctx context.Context, viewer, id int64) (Transaction, error) {
	items, err := s.items(ctx, viewer, visibleTx, []string{"tx.id = ?"}, []any{id}, 1)
	if err != nil {
		return Transaction{}, err
	}
	if len(items) == 0 {
		return Transaction{}, apperr.ErrNotFound
	}
	return items[0], nil
}

// SetTransferOverride stores the viewer's own "is / is geen overschrijving"
// on a transaction the viewer can see (read-only members too: it is the
// viewer's data); nil removes it. A hidden or missing row answers
// apperr.ErrNotFound and writes nothing.
func (s *Store) SetTransferOverride(ctx context.Context, viewer, id int64, transfer *bool) (Transaction, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Transaction{}, err
	}
	defer tx.Rollback()
	var ok bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM transactions t
		JOIN account_access x ON x.account_id = t.account_id AND x.user_id = ? WHERE t.id = ?)`, viewer, id).Scan(&ok); err != nil {
		return Transaction{}, err
	}
	if !ok {
		return Transaction{}, apperr.ErrNotFound
	}
	if transfer == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM transfer_overrides WHERE user_id = ? AND transaction_id = ?`, viewer, id)
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO transfer_overrides (user_id, transaction_id, is_transfer) VALUES (?, ?, ?)
			ON CONFLICT (user_id, transaction_id) DO UPDATE SET is_transfer = excluded.is_transfer`, viewer, id, *transfer)
	}
	if err != nil {
		return Transaction{}, err
	}
	if err := tx.Commit(); err != nil {
		return Transaction{}, err
	}
	return s.transaction(ctx, viewer, id)
}

// IncomingTransfer is one row of GET /api/accounts/{id}/transfers.
type IncomingTransfer struct {
	ID           int64      `json:"id"`
	BookingDate  string     `json:"bookingDate"`
	Amount       int64      `json:"amount"`
	From         AccountRef `json:"from"`
	Counterparty string     `json:"counterparty"`
}

// AccountRef names an account the viewer can see.
type AccountRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// maxIncomingTransfers caps GET /api/accounts/{id}/transfers.
const maxIncomingTransfers = 50

// IncomingTransfers lists the transfers into an account the viewer can see:
// rows on the viewer's other accounts whose counterparty IBAN is this
// account's registered IBAN, newest first. Without an IBAN the list is empty.
func (s *Store) IncomingTransfers(ctx context.Context, viewer, id int64) ([]IncomingTransfer, error) {
	if _, err := accessOf(ctx, s.db, viewer, id); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT t.id, t.booking_date, t.amount, a.id, a.name, t.counterparty_name
		FROM accounts me
		JOIN transactions t ON t.counterparty_iban = me.iban AND t.account_id <> me.id
		JOIN account_access x ON x.account_id = t.account_id AND x.user_id = ?
		JOIN accounts a ON a.id = t.account_id
		WHERE me.id = ? AND me.iban IS NOT NULL AND me.iban <> ''
		ORDER BY t.booking_date DESC, t.id DESC LIMIT ?`, viewer, id, maxIncomingTransfers)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []IncomingTransfer{}
	for rows.Next() {
		var x IncomingTransfer
		if err := rows.Scan(&x.ID, &x.BookingDate, &x.Amount, &x.From.ID, &x.From.Name, &x.Counterparty); err != nil {
			return nil, err
		}
		list = append(list, x)
	}
	return list, rows.Err()
}

// UncategorisedCount counts the viewer's transactions that still need a
// category (no category, no split and not a transfer for the viewer) on the
// accounts in the scope: "", "alles", "persoonlijk" or "gedeeld", as in
// TxQuery.
func (s *Store) UncategorisedCount(ctx context.Context, viewer int64, scope string) (int, error) {
	inScope, err := scopeCond(scope)
	if err != nil {
		return 0, err
	}
	var n int
	err = s.db.QueryRowContext(ctx, visibleTx+` SELECT COUNT(*) FROM tx WHERE `+uncategorisedCond+` AND `+inScope,
		viewer, viewer).Scan(&n)
	return n, err
}

// UncategorisedSince is the "te categoriseren" digest's count (0.9-3b): the
// viewer's rows with an id above sinceID that are booked, came from the bank
// sync (a source connection and no import batch: manual rows, Bilance and CSV
// imports never count), whose booking date is at most a week older than the day
// the row arrived (a newly linked bank's backfilled history is not news, see
// fresh) and that still need a category by the condition of UncategorisedCount,
// on every account the viewer sees. last is the highest id counted, 0 when the
// count is 0.
func (s *Store) UncategorisedSince(ctx context.Context, viewer, sinceID int64) (n int, last int64, err error) {
	err = s.db.QueryRowContext(ctx, visibleTx+` SELECT COUNT(*), COALESCE(MAX(tx.id), 0) FROM tx WHERE `+uncategorisedCond+`
		AND tx.id > ? AND tx.status = 'booked' AND tx.source_connection_id IS NOT NULL AND tx.import_batch_id IS NULL
		AND tx.booking_date >= date((SELECT t.created_at FROM transactions t WHERE t.id = tx.id), ?)`,
		viewer, viewer, sinceID, fresh).Scan(&n, &last)
	return n, last, err
}

// fresh is how far before the day a bank row arrived its booking date may lie for the row
// to count as new: a sync brings yesterday's rows and what the bank posts a few days late,
// while linking a bank (or a joiner's fallback link) backfills weeks of history that is not
// news. Only the daily "te categoriseren" count uses it.
const fresh = "-7 days"

// scopeCond is the condition on the tx CTE for a scope: Gedeeld is the shared
// accounts (IsShared: the flag or more than one member), Persoonlijk the rest.
func scopeCond(scope string) (string, error) {
	switch scope {
	case "", "alles":
		return "1 = 1", nil
	case "persoonlijk":
		return "tx.shared = 0", nil
	case "gedeeld":
		return "tx.shared = 1", nil
	}
	return "", apperr.Invalid("Kies alles, persoonlijk of gedeeld.")
}

// filters turns a query into SQL conditions on the tx CTE.
func (s *Store) filters(ctx context.Context, viewer int64, q TxQuery) ([]string, []any, error) {
	where := []string{"1 = 1"}
	var args []any
	var kind string // the type of the account, with AccountID
	if q.AccountID != 0 {
		err := s.db.QueryRowContext(ctx,
			`SELECT a.type FROM account_access x JOIN accounts a ON a.id = x.account_id WHERE x.user_id = ? AND a.id = ?`,
			viewer, q.AccountID).Scan(&kind)
		if err == sql.ErrNoRows {
			return nil, nil, apperr.ErrNotFound
		}
		if err != nil {
			return nil, nil, err
		}
		where = append(where, "tx.account_id = ?")
		args = append(args, q.AccountID)
	}
	inScope, err := scopeCond(q.Scope)
	if err != nil {
		return nil, nil, err
	}
	// As in the report, an account wins over the scope: the drill-down is that account.
	if q.Category == "" || q.AccountID == 0 {
		where = append(where, inScope)
	}
	if text := strings.TrimSpace(q.Q); text != "" {
		if utf8.RuneCountInString(text) > maxQuery {
			return nil, nil, apperr.Invalid("De zoekterm is te lang.")
		}
		like := "%" + escapeLike(text) + "%"
		cond := `(tx.counterparty_name LIKE ? ESCAPE '\' OR tx.communication LIKE ? ESCAPE '\'`
		args = append(args, like, like)
		if amount, ok := amountQuery(text); ok {
			cond += ` OR printf('%d,%02d', abs(tx.amount) / 100, abs(tx.amount) % 100) LIKE ? ESCAPE '\'`
			args = append(args, escapeLike(amount)+"%")
		}
		where = append(where, cond+")")
	}
	if q.Uncategorised {
		where = append(where, uncategorisedCond)
	}
	for _, d := range []struct {
		value, cond string
	}{{q.From, "tx.booking_date >= ?"}, {q.To, "tx.booking_date <= ?"}} {
		if d.value == "" {
			continue
		}
		if _, err := time.Parse(time.DateOnly, d.value); err != nil {
			return nil, nil, apperr.Invalid("Kies een datum als 2026-11-18.")
		}
		where = append(where, d.cond)
		args = append(args, d.value)
	}
	if q.From != "" && q.To != "" && q.From > q.To {
		return nil, nil, apperr.Invalid("De begindatum ligt na de einddatum.")
	}
	if q.Category != "" {
		key, err := categoryKey(q.Category)
		if err != nil {
			return nil, nil, err
		}
		if q.AccountID != 0 && kind != "current" {
			// No report row sits behind a savings or investment account: an empty list, not the report's 400.
			where = append(where, "1 = 0")
			return where, args, nil
		}
		sel, err := s.reportSelection(ctx, viewer, q.Scope, q.AccountID)
		if err != nil {
			return nil, nil, err
		}
		cond, condArgs := reportDrillDown(sel, key)
		where = append(where, cond)
		args = append(args, condArgs...)
	}
	return where, args, nil
}

// categoryKey is the drill-down key of a category value (reportDrillDown):
// saved, none, toShared, toOwn, income-transfer and income-none as they are;
// else "<id>", "<id>-zelf", "income-<id>", "income-<id>-zelf" or
// "saved-account-<id>" with the id decimal, written like the report's CAST(… AS TEXT).
func categoryKey(v string) (string, error) {
	switch v {
	case "saved", "none", "toShared", "toOwn", "income-transfer", "income-none":
		return v, nil
	}
	prefix, rest := "", v
	for _, p := range []string{"income-", "saved-account-"} {
		if r, ok := strings.CutPrefix(v, p); ok {
			prefix, rest = p, r
			break
		}
	}
	suffix := ""
	if r, ok := strings.CutSuffix(rest, "-zelf"); ok && prefix != "saved-account-" {
		rest, suffix = r, "-zelf"
	}
	if id, err := strconv.ParseUint(rest, 10, 63); err == nil && id > 0 { // no sign, no spaces
		return prefix + strconv.FormatUint(id, 10) + suffix, nil
	}
	return "", apperr.Invalid("Kies een categorie.")
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

var (
	amountPattern    = regexp.MustCompile(`^\d+(,\d{0,2})?$`)
	thousandsPattern = regexp.MustCompile(`^\d{1,3}(\.\d{3})+(,\d{0,2})?$`)
)

// amountQuery turns a search like "24,99", "€ 24.99", "-1.005,00" or "1005"
// into the "1005,00" form used to match amounts by prefix: whole euros match
// every amount of that euro ("12" is 12,00 to 12,99, never 120), one decimal
// is tenths ("12,5" is 12,50). Text that is not one clear amount ("1.50.0",
// "12..5") is not guessed at: ok is false.
func amountQuery(q string) (string, bool) {
	s := strings.NewReplacer("€", "", " ", "", "\u00a0", "").Replace(q)
	for _, sign := range []string{"+", "-", "−"} {
		if strings.HasPrefix(s, sign) {
			s = s[len(sign):]
			break
		}
	}
	switch {
	case thousandsPattern.MatchString(s): // "1.005", "1.234,56": dots are consistent thousand separators
		s = strings.ReplaceAll(s, ".", "")
	case strings.Count(s, ".") == 1 && !strings.Contains(s, ","): // "12.50": a decimal point
		s = strings.Replace(s, ".", ",", 1)
	}
	if !amountPattern.MatchString(s) {
		return "", false
	}
	euros, cents, comma := strings.Cut(s, ",")
	switch {
	case !comma || cents == "":
		return euros + ",", true
	case len(cents) == 1:
		return s + "0", true
	}
	return s, true
}

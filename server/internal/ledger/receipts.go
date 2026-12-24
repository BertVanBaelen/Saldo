package ledger

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
	"github.com/BertVanBaelen/Saldo/server/internal/till"
)

// Till receipts (1.2): a shop's PDF receipt on one booked outgoing transaction.
// The lines are read by package till, each gets a category from the user's
// learned list when it knows the line, the user fixes the rest and applies: the
// grouped net amounts become the transaction's split (or its plain category when
// one group remains) and every categorised line is remembered. Design:
// docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md.
//
// Access is the transaction's: anyone who can see it reads its receipt, only an
// editor changes it, and a hidden transaction answers ErrNotFound like a missing
// receipt does.

const (
	fuzzyMin    = 0.8  // least trigram similarity for a "gelijkaardig" suggestion
	fuzzyMargin = 0.03 // a fuzzy suggestion needs this lead over the best other category
	msgApplied  = "Deze kassabon is al toegepast. Verwijder hem om opnieuw te beginnen."
)

// ReceiptItem is one product line as the viewer sees it. Cents is the printed
// amount, DiscountCents the promotions under it (zero or negative) and NetCents
// what was paid; the category covers the discount.
type ReceiptItem struct {
	ID            int64   `json:"id"`
	Position      int     `json:"position"`
	Text          string  `json:"text"`
	Quantity      int     `json:"quantity"` // identical lines merged into this one; cents and discountCents are their totals
	Cents         int64   `json:"cents"`
	DiscountCents int64   `json:"discountCents"`
	DiscountText  string  `json:"discountText"`
	NetCents      int64   `json:"netCents"`
	CategoryID    *int64  `json:"categoryId"`
	Source        *string `json:"source"` // geleerd, gelijkaardig or zelf; nil without a category
	// What Home AI said (1.4.4), a suggestion beside CategoryID: nil when it found none or the category is not live any more.
	AICategoryID *int64 `json:"aiCategoryId"`
	AIAsked      bool   `json:"aiAsked"`
}

// ReceiptGroup is one part of the split a receipt would make.
type ReceiptGroup struct {
	CategoryID int64 `json:"categoryId"`
	Cents      int64 `json:"cents"`
}

// ReceiptView is a receipt and the state of its review. Groups and ApplyBlocked
// are computed here so the web app holds no rules: Groups is the preview of the
// parts (net lines plus the rest, per category) and ApplyBlocked a Dutch sentence
// saying what is still missing, nil when the receipt can be applied.
type ReceiptView struct {
	TransactionID    int64          `json:"transactionId"`
	FileName         string         `json:"fileName"`
	State            string         `json:"state"` // review or applied
	Merchant         string         `json:"merchant"`
	Date             *string        `json:"date"`
	TotalCents       *int64         `json:"totalCents"`
	TransactionCents int64          `json:"transactionCents"`
	Warnings         []string       `json:"warnings"`
	Items            []ReceiptItem  `json:"items"`
	RestCents        int64          `json:"restCents"` // the transaction minus the net lines
	RestCategoryID   *int64         `json:"restCategoryId"`
	Groups           []ReceiptGroup `json:"groups"`
	CanEdit          bool           `json:"canEdit"`
	CanApply         bool           `json:"canApply"`
	ApplyBlocked     *string        `json:"applyBlocked"`
}

// NewReceipt is what the server made of an upload: where the PDF was stored and
// what package till read from it.
type NewReceipt struct {
	FileKey, FileName, SHA256 string
	Size                      int64
	Parsed                    till.Parsed
}

type receiptRow struct {
	id                                 int64
	fileKey, fileName, state, merchant string
	date                               sql.NullString
	total, rest                        sql.NullInt64
	warnings                           string
}

// receiptTx reads the transaction a receipt hangs on for a viewer who can see it
// and says whether they may edit; a hidden or missing one is ErrNotFound.
func receiptTx(ctx context.Context, q categorise.DB, viewer, id int64) (t txRow, canEdit bool, err error) {
	var permission string
	err = q.QueryRowContext(ctx, `SELECT t.account_id, t.amount, t.status, me.permission
		FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ? WHERE t.id = ?`,
		viewer, id).Scan(&t.account, &t.amount, &t.status, &permission)
	if errors.Is(err, sql.ErrNoRows) {
		return t, false, apperr.ErrNotFound
	}
	return t, permission == "edit", err
}

func loadReceipt(ctx context.Context, q categorise.DB, txID int64) (receiptRow, error) {
	var r receiptRow
	err := q.QueryRowContext(ctx, `SELECT id, file_key, file_name, state, merchant, receipt_date, total_cents, warnings, rest_category_id
		FROM receipts WHERE transaction_id = ?`, txID).Scan(&r.id, &r.fileKey, &r.fileName, &r.state, &r.merchant, &r.date, &r.total, &r.warnings, &r.rest)
	if errors.Is(err, sql.ErrNoRows) {
		return r, apperr.ErrNotFound
	}
	return r, err
}

func receiptItems(ctx context.Context, q categorise.DB, receiptID int64) ([]ReceiptItem, error) {
	rows, err := q.QueryContext(ctx, `SELECT id, position, text, quantity, cents, discount_cents, discount_text, category_id, source,
		    (SELECT c.id FROM categories c WHERE c.id = ai_category_id AND c.archived_at IS NULL AND c.type = 'expense'), ai_asked_at IS NOT NULL
		FROM receipt_items WHERE receipt_id = ? ORDER BY position`, receiptID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ReceiptItem{}
	for rows.Next() {
		var i ReceiptItem
		var cat sql.NullInt64
		var src sql.NullString
		if err := rows.Scan(&i.ID, &i.Position, &i.Text, &i.Quantity, &i.Cents, &i.DiscountCents, &i.DiscountText, &cat, &src, &i.AICategoryID, &i.AIAsked); err != nil {
			return nil, err
		}
		i.NetCents = i.Cents + i.DiscountCents
		if cat.Valid {
			i.CategoryID = &cat.Int64
			if src.Valid {
				i.Source = &src.String
			}
		}
		items = append(items, i)
	}
	return items, rows.Err()
}

func buildReceiptView(ctx context.Context, q categorise.DB, t txRow, canEdit bool, r receiptRow, txID int64) (ReceiptView, error) {
	items, err := receiptItems(ctx, q, r.id)
	if err != nil {
		return ReceiptView{}, err
	}
	v := ReceiptView{TransactionID: txID, FileName: r.fileName, State: r.state, Merchant: r.merchant,
		TransactionCents: abs(t.amount), Items: items, Warnings: []string{}, CanEdit: canEdit}
	if r.date.Valid {
		v.Date = &r.date.String
	}
	if r.total.Valid {
		v.TotalCents = &r.total.Int64
	}
	if r.rest.Valid {
		v.RestCategoryID = &r.rest.Int64
	}
	if err := json.Unmarshal([]byte(r.warnings), &v.Warnings); err != nil || v.Warnings == nil {
		v.Warnings = []string{}
	}
	v.settle()
	return v, nil
}

// settle fills the rest, the groups and what blocks an apply.
func (v *ReceiptView) settle() {
	var net int64
	var order []int64
	sums := map[int64]int64{}
	unresolved := 0
	for _, i := range v.Items {
		net += i.NetCents
		switch {
		case i.NetCents == 0:
		case i.CategoryID == nil:
			unresolved++
		default:
			if _, seen := sums[*i.CategoryID]; !seen {
				order = append(order, *i.CategoryID)
			}
			sums[*i.CategoryID] += i.NetCents
		}
	}
	v.RestCents = v.TransactionCents - net
	blocked := ""
	switch {
	case unresolved == 1:
		blocked = "Kies nog een categorie voor 1 regel."
	case unresolved > 1:
		blocked = fmt.Sprintf("Kies nog een categorie voor %d regels.", unresolved)
	case v.RestCents < 0:
		blocked = fmt.Sprintf("De regels tellen %s meer op dan de transactie. Verwijder een verkeerd gelezen regel.", eurText(-v.RestCents))
	case v.RestCents > 0 && v.RestCategoryID == nil:
		blocked = fmt.Sprintf("Kies een categorie voor het verschil van %s tussen de kassabon en de transactie.", eurText(v.RestCents))
	}
	if v.RestCents > 0 && v.RestCategoryID != nil {
		if _, seen := sums[*v.RestCategoryID]; !seen {
			order = append(order, *v.RestCategoryID)
		}
		sums[*v.RestCategoryID] += v.RestCents
	}
	v.Groups = []ReceiptGroup{}
	for _, c := range order {
		switch {
		case sums[c] < 0 && blocked == "":
			blocked = "Een categorie komt per saldo niet boven € 0 uit. Geef die regels een andere categorie."
		case sums[c] > 0:
			v.Groups = append(v.Groups, ReceiptGroup{CategoryID: c, Cents: sums[c]})
		}
	}
	if blocked == "" && len(v.Groups) == 0 {
		blocked = "Er is niets om toe te passen."
	}
	if blocked == "" && len(v.Groups) > maxParts {
		blocked = fmt.Sprintf("Er zijn te veel categorieën (hoogstens %d). Geef sommige regels dezelfde categorie.", maxParts)
	}
	if blocked != "" && v.State == "review" {
		v.ApplyBlocked = &blocked
	}
	v.CanApply = v.ApplyBlocked == nil && v.State == "review" && v.CanEdit
}

// eurText writes cents (not negative) as "€ 12,50".
func eurText(c int64) string { return fmt.Sprintf("€ %d,%02d", c/100, c%100) }

// Receipt is the receipt of a transaction the viewer can see, else ErrNotFound.
func (s *Store) Receipt(ctx context.Context, viewer, txID int64) (ReceiptView, error) {
	t, canEdit, err := receiptTx(ctx, s.db, viewer, txID)
	if err != nil {
		return ReceiptView{}, err
	}
	r, err := loadReceipt(ctx, s.db, txID)
	if err != nil {
		return ReceiptView{}, err
	}
	return buildReceiptView(ctx, s.db, t, canEdit, r, txID)
}

// ReceiptFile names the stored PDF of a receipt the viewer can see.
func (s *Store) ReceiptFile(ctx context.Context, viewer, txID int64) (key, name string, err error) {
	if _, _, err = receiptTx(ctx, s.db, viewer, txID); err != nil {
		return "", "", err
	}
	r, err := loadReceipt(ctx, s.db, txID)
	return r.fileKey, r.fileName, err
}

// ReceiptKeys lists every stored file key, for the sweep of orphaned files.
func (s *Store) ReceiptKeys(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT file_key FROM receipts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := map[string]bool{}
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		keys[k] = true
	}
	return keys, rows.Err()
}

// CreateReceipt stores the receipt of an upload on a booked outgoing transaction
// the viewer may edit and prefills a category per line from the viewer's learned
// list. One receipt per transaction (Conflict otherwise).
func (s *Store) CreateReceipt(ctx context.Context, viewer, txID int64, in NewReceipt) (ReceiptView, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReceiptView{}, err
	}
	defer tx.Rollback()
	if err := checkReceiptUpload(ctx, tx, viewer, txID); err != nil {
		return ReceiptView{}, err
	}
	warnings, _ := json.Marshal(append([]string{}, in.Parsed.Warnings...))
	var date, total any
	if in.Parsed.Date != "" {
		date = in.Parsed.Date
	}
	if in.Parsed.Total != nil {
		total = *in.Parsed.Total
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO receipts (transaction_id, uploaded_by, file_key, file_name, sha256, size_bytes, merchant, receipt_date, total_cents, warnings)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, txID, viewer, in.FileKey, in.FileName, in.SHA256, in.Size, in.Parsed.Merchant, date, total, string(warnings))
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") { // two uploads at once
			return ReceiptView{}, apperr.Conflict(msgHasReceipt)
		}
		return ReceiptView{}, err
	}
	rid, err := res.LastInsertId()
	if err != nil {
		return ReceiptView{}, err
	}
	hints, err := learned(ctx, tx, viewer, till.MerchantKey(in.Parsed.Merchant), in.Parsed.Items)
	if err != nil {
		return ReceiptView{}, err
	}
	for i, it := range in.Parsed.Items {
		text := it.Text
		if text == "" {
			text = "Onbekende regel"
		}
		var cat, src any
		if h := hints[i]; h.category != 0 {
			cat, src = h.category, h.source
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO receipt_items (receipt_id, position, text, norm, quantity, cents, discount_cents, discount_text, category_id, source)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, rid, i+1, text, till.Norm(text), max(it.Qty, 1), it.Cents, it.Discount, it.DiscountText, cat, src); err != nil {
			return ReceiptView{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return ReceiptView{}, err
	}
	return s.Receipt(ctx, viewer, txID)
}

const msgHasReceipt = "Er hangt al een kassabon aan deze transactie. Verwijder die eerst."

// ReceiptCandidate is a transaction an uploaded, not yet stored receipt could
// belong to (POST /api/receipts/match).
type ReceiptCandidate struct {
	TransactionID int64  `json:"transactionId"`
	AccountID     int64  `json:"accountId"`
	AccountName   string `json:"accountName"`
	BookingDate   string `json:"bookingDate"`
	Counterparty  string `json:"counterparty"`
	Amount        int64  `json:"amount"`
	CategoryID    *int64 `json:"categoryId"`
	DateFits      bool   `json:"dateFits"` // booked 0 to 5 days after the ticket date
}

// ReceiptCandidates lists, newest fit first, at most 20 booked expenses of the
// total's amount on accounts the viewer may edit (the rule of access.edit:
// permission 'edit') that have no receipt and no receivable. No date window: the
// exact amount is the filter, and a far date only sorts last (the web labels it
// "andere datum"). A row that already has a split is still offered: applying the
// receipt replaces it. Never a row of another account, so another user's data is
// not even counted.
func (s *Store) ReceiptCandidates(ctx context.Context, viewer int64, total *int64, date string) ([]ReceiptCandidate, error) {
	list := []ReceiptCandidate{}
	if total == nil || *total <= 0 {
		return list, nil
	}
	var day any
	if date != "" {
		day = date
	}
	rows, err := s.db.QueryContext(ctx, `SELECT t.id, a.id, a.name, t.booking_date, t.counterparty_name, t.amount, t.category_id,
		    COALESCE(julianday(t.booking_date) - julianday(?2) BETWEEN 0 AND 5, 0) AS fits
		FROM transactions t
		JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?1 AND me.permission = 'edit'
		JOIN accounts a ON a.id = t.account_id
		WHERE t.status = 'booked' AND t.amount = ?3
		  AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.transaction_id = t.id)
		  AND NOT EXISTS (SELECT 1 FROM receivables v WHERE v.transaction_id = t.id)
		ORDER BY fits DESC, abs(julianday(t.booking_date) - julianday(?2)), t.id DESC LIMIT 20`, viewer, day, -*total)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c ReceiptCandidate
		var cat sql.NullInt64
		if err := rows.Scan(&c.TransactionID, &c.AccountID, &c.AccountName, &c.BookingDate, &c.Counterparty, &c.Amount, &cat, &c.DateFits); err != nil {
			return nil, err
		}
		if cat.Valid {
			c.CategoryID = &cat.Int64
		}
		list = append(list, c)
	}
	return list, rows.Err()
}

// CheckReceiptUpload says whether the viewer may add a receipt to the
// transaction (an editor, booked, an expense, none yet), so the server can
// refuse before it reads an upload.
func (s *Store) CheckReceiptUpload(ctx context.Context, viewer, txID int64) error {
	return checkReceiptUpload(ctx, s.db, viewer, txID)
}

func checkReceiptUpload(ctx context.Context, q categorise.DB, viewer, txID int64) error {
	t, err := editable(ctx, q, viewer, txID)
	if err != nil {
		return err
	}
	if t.status != "booked" {
		return apperr.Invalid("Een kassabon kan pas als de bank de transactie boekt.")
	}
	if t.amount >= 0 {
		return apperr.Invalid("Een kassabon hoort bij een uitgave.")
	}
	var has bool
	if err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM receipts WHERE transaction_id = ?)`, txID).Scan(&has); err != nil {
		return err
	}
	if has {
		return apperr.Conflict(msgHasReceipt)
	}
	return nil
}

// hint is the learned list's answer for one line: category 0 means it knows nothing.
type hint struct {
	category int64
	source   string
}

// learned looks every line up in the viewer's own mappings: the same line
// (the same chain first) is "geleerd"; a line that is at least 80% alike in
// character trigrams is "gelijkaardig", unless a different category comes within
// 0.03 of it. Mappings of archived or non-expense categories do not count.
// shortcut: every mapping of the user is loaded and compared; fine for a few
// thousand lines, index by a trigram when a household outgrows that.
func learned(ctx context.Context, q categorise.DB, viewer int64, merchant string, items []till.Item) ([]hint, error) {
	rows, err := q.QueryContext(ctx, `SELECT m.merchant_key, m.pattern, m.category_id FROM receipt_mappings m
		JOIN categories c ON c.id = m.category_id
		WHERE m.user_id = ? AND c.archived_at IS NULL AND c.type = 'expense'
		ORDER BY m.last_used_at DESC, m.id DESC`, viewer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type mapping struct {
		merchant, pattern string
		category          int64
		grams             map[string]bool
	}
	var maps []mapping
	for rows.Next() {
		var m mapping
		if err := rows.Scan(&m.merchant, &m.pattern, &m.category); err != nil {
			return nil, err
		}
		m.grams = till.Grams(m.pattern)
		maps = append(maps, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]hint, len(items))
	for i, it := range items {
		norm := till.Norm(it.Text)
		if norm == "" {
			continue
		}
		g := till.Grams(norm)
		var best, other float64
		var cat int64
		exact := false
		for _, m := range maps {
			score := 0.0
			switch {
			case m.pattern == norm && m.merchant == merchant:
				score = 1.01
			case m.pattern == norm:
				score = 1
			default:
				if score = till.Dice(g, m.grams); score < fuzzyMin {
					continue
				}
			}
			switch {
			case score > best:
				if m.category != cat {
					other = best
				}
				best, cat, exact = score, m.category, score >= 1
			case m.category != cat && score > other:
				other = score
			}
		}
		switch {
		case cat == 0:
		case exact:
			out[i] = hint{cat, "geleerd"}
		case best-other >= fuzzyMargin:
			out[i] = hint{cat, "gelijkaardig"}
		}
	}
	return out, nil
}

// editReceipt runs a change of a receipt in review, by an editor, in one
// database transaction, and answers the receipt as it is afterwards.
func (s *Store) editReceipt(ctx context.Context, viewer, txID int64, change func(tx *sql.Tx, r receiptRow) error) (ReceiptView, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReceiptView{}, err
	}
	defer tx.Rollback()
	if _, err := editable(ctx, tx, viewer, txID); err != nil {
		return ReceiptView{}, err
	}
	r, err := loadReceipt(ctx, tx, txID)
	if err != nil {
		return ReceiptView{}, err
	}
	if r.state != "review" {
		return ReceiptView{}, apperr.Conflict(msgApplied)
	}
	if err := change(tx, r); err != nil {
		return ReceiptView{}, err
	}
	if err := tx.Commit(); err != nil {
		return ReceiptView{}, err
	}
	return s.Receipt(ctx, viewer, txID)
}

// expenseCategory accepts a live expense category.
func expenseCategory(ctx context.Context, q categorise.DB, id int64) error {
	var typ string
	var archived bool
	err := q.QueryRowContext(ctx, `SELECT type, archived_at IS NOT NULL FROM categories WHERE id = ?`, id).Scan(&typ, &archived)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return apperr.Invalid(msgNoCat)
	case err != nil:
		return err
	case archived:
		return apperr.Invalid(msgArchived)
	case typ != "expense":
		return apperr.Invalid("Kies een categorie voor uitgaven.")
	}
	return nil
}

func nullable(id *int64) any {
	if id == nil {
		return nil
	}
	return *id
}

// SetReceiptItemCategory sets (or with nil clears) the category of a line by hand.
func (s *Store) SetReceiptItemCategory(ctx context.Context, viewer, txID, itemID int64, category *int64) (ReceiptView, error) {
	return s.editReceipt(ctx, viewer, txID, func(tx *sql.Tx, r receiptRow) error {
		var src any
		if category != nil {
			if err := expenseCategory(ctx, tx, *category); err != nil {
				return err
			}
			src = "zelf"
		}
		res, err := tx.ExecContext(ctx, `UPDATE receipt_items SET category_id = ?, source = ? WHERE id = ? AND receipt_id = ?`, nullable(category), src, itemID, r.id)
		return oneRow(res, err)
	})
}

// ReceiptAIUnit is the question for Home AI about one line, for an editor of a
// receipt in review: the shop and the text of the line, never an amount. Of the shop
// only the words the bank's name for the payment has too: the PDF reader can take a
// customer's name for it. It has no Key: the answer belongs to the line
// (SaveReceiptItemAI), not to a counterparty.
func (s *Store) ReceiptAIUnit(ctx context.Context, viewer, txID, itemID int64) (AIUnit, error) {
	t, err := editable(ctx, s.db, viewer, txID)
	if err != nil {
		return AIUnit{}, err
	}
	r, err := loadReceipt(ctx, s.db, txID)
	if err != nil {
		return AIUnit{}, err
	}
	if r.state != "review" {
		return AIUnit{}, apperr.Conflict(msgApplied)
	}
	bank := strings.Fields(till.Norm(t.counterparty))
	shop := slices.DeleteFunc(strings.Fields(till.Norm(r.merchant)), func(w string) bool { return !slices.Contains(bank, w) })
	u := AIUnit{Direction: "out", Counterparty: strings.Join(shop, " ")}
	err = s.db.QueryRowContext(ctx, `SELECT text FROM receipt_items WHERE id = ? AND receipt_id = ?`, itemID, r.id).Scan(&u.Communication)
	if errors.Is(err, sql.ErrNoRows) {
		return AIUnit{}, apperr.ErrNotFound
	}
	if err != nil {
		return AIUnit{}, err
	}
	return u, nil
}

// SaveReceiptItemAI stores what Home AI said about a line (category 0, or one that
// is gone by now: no answer) and never touches the line's own category. text is what
// was asked: SQLite reuses the ids of a removed receipt, so an id alone can be
// another line by the time the answer comes.
func (s *Store) SaveReceiptItemAI(ctx context.Context, viewer, txID, itemID int64, text string, category int64) (ReceiptItem, error) {
	v, err := s.editReceipt(ctx, viewer, txID, func(tx *sql.Tx, r receiptRow) error {
		res, err := tx.ExecContext(ctx, `UPDATE receipt_items SET ai_category_id = (SELECT id FROM categories WHERE id = ?),
			ai_asked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND receipt_id = ? AND text = ?`, category, itemID, r.id, text)
		return oneRow(res, err)
	})
	if err != nil {
		return ReceiptItem{}, err
	}
	for _, i := range v.Items {
		if i.ID == itemID {
			return i, nil
		}
	}
	return ReceiptItem{}, apperr.ErrNotFound // removed right after the save
}

// DeleteReceiptItem removes a line that was read wrongly; the rest takes its amount.
func (s *Store) DeleteReceiptItem(ctx context.Context, viewer, txID, itemID int64) (ReceiptView, error) {
	return s.editReceipt(ctx, viewer, txID, func(tx *sql.Tx, r receiptRow) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM receipt_items WHERE id = ? AND receipt_id = ?`, itemID, r.id)
		return oneRow(res, err)
	})
}

// SetReceiptRest sets (or with nil clears) the category of the rest line.
func (s *Store) SetReceiptRest(ctx context.Context, viewer, txID int64, category *int64) (ReceiptView, error) {
	return s.editReceipt(ctx, viewer, txID, func(tx *sql.Tx, r receiptRow) error {
		if category != nil {
			if err := expenseCategory(ctx, tx, *category); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE receipts SET rest_category_id = ? WHERE id = ?`, nullable(category), r.id)
		return err
	})
}

func oneRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		if err == nil {
			err = apperr.ErrNotFound
		}
		return err
	}
	return nil
}

// DeleteReceipt removes a receipt and its lines and answers the key of its PDF,
// which the caller removes once this has committed. A split it made stays.
func (s *Store) DeleteReceipt(ctx context.Context, viewer, txID int64) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err := editable(ctx, tx, viewer, txID); err != nil {
		return "", err
	}
	r, err := loadReceipt(ctx, tx, txID)
	if err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM receipts WHERE id = ?`, r.id); err != nil {
		return "", err
	}
	return r.fileKey, tx.Commit()
}

// ApplyReceipt writes the grouped net amounts as the transaction's split (a plain
// category when one group remains), remembers every categorised line for the
// viewer and closes the review, all in one database transaction. It answers
// what Apply was blocked by (apperr.Invalid) when the receipt is not complete.
func (s *Store) ApplyReceipt(ctx context.Context, viewer, txID int64) (Transaction, ReceiptView, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	defer tx.Rollback()
	t, err := editable(ctx, tx, viewer, txID)
	if err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	r, err := loadReceipt(ctx, tx, txID)
	if err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	if r.state != "review" {
		return Transaction{}, ReceiptView{}, apperr.Conflict(msgApplied)
	}
	v, err := buildReceiptView(ctx, tx, t, true, r, txID)
	if err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	if v.ApplyBlocked != nil {
		return Transaction{}, ReceiptView{}, apperr.Invalid(*v.ApplyBlocked)
	}
	if len(v.Groups) == 1 {
		if t.status != "booked" {
			return Transaction{}, ReceiptView{}, apperr.Invalid("Toepassen kan pas als de bank de transactie boekt.")
		}
		if err := categoryLive(ctx, tx, v.Groups[0].CategoryID); err != nil {
			return Transaction{}, ReceiptView{}, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM transaction_splits WHERE transaction_id = ?`, txID); err != nil {
			return Transaction{}, ReceiptView{}, err
		}
		if _, err := categorise.SetManual(ctx, tx, txID, v.Groups[0].CategoryID); err != nil {
			return Transaction{}, ReceiptView{}, err
		}
	} else {
		parts := make([]SplitPart, len(v.Groups))
		for i, g := range v.Groups {
			parts[i] = SplitPart{CategoryID: g.CategoryID, Amount: -g.Cents}
		}
		if err := writeSplit(ctx, tx, txID, t, parts); err != nil {
			return Transaction{}, ReceiptView{}, err
		}
	}
	merchant := till.MerchantKey(r.merchant)
	for _, it := range v.Items {
		norm := till.Norm(it.Text)
		if it.CategoryID == nil || norm == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO receipt_mappings (user_id, merchant_key, pattern, category_id) VALUES (?1, ?2, ?3, ?4)
			ON CONFLICT (user_id, merchant_key, pattern) DO UPDATE SET
			    confirmations = CASE WHEN category_id = excluded.category_id THEN confirmations + 1 ELSE 1 END,
			    category_id = excluded.category_id, last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
			viewer, merchant, norm, *it.CategoryID); err != nil {
			return Transaction{}, ReceiptView{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE receipts SET state = 'applied', applied_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, r.id); err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	if err := tx.Commit(); err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	out, err := s.transaction(ctx, viewer, txID)
	if err != nil {
		return Transaction{}, ReceiptView{}, err
	}
	view, err := s.Receipt(ctx, viewer, txID)
	return out, view, err
}

// receiptFlags sets HasReceipt on the transactions of a page.
func (s *Store) receiptFlags(ctx context.Context, items []Transaction) error {
	if len(items) == 0 {
		return nil
	}
	at := map[int64]int{}
	ids := make([]any, len(items))
	for i, t := range items {
		at[t.ID] = i
		ids[i] = t.ID
	}
	rows, err := s.db.QueryContext(ctx, `SELECT transaction_id FROM receipts WHERE transaction_id IN (?`+strings.Repeat(", ?", len(ids)-1)+`)`, ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return err
		}
		items[at[id]].HasReceipt = true
	}
	return rows.Err()
}

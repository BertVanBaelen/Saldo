package server

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/till"
)

// fakePDF is the "PDF" of the tests: a PDF marker line and the text the reader
// would have extracted. fakeReadPDF reads it back through the real parser, so
// the tests need no pdftotext.
func fakePDF(text string) string { return "%PDF-1.4\n" + text }

func fakeReadPDF(_ context.Context, path string) (till.Parsed, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return till.Parsed{}, err
	}
	_, text, _ := strings.Cut(string(b), "\n")
	return till.Parse(text), nil
}

// receiptExpense is a booked expense on Bert's account.
func (w *world) receiptExpense(name string, cents int64) int64 {
	w.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (?, ?, '2026-12-15', ?, 'booked', ?)`, w.bertAcc, cents, name, "receipt-test:"+name)
	return w.int(`SELECT id FROM transactions WHERE dedupe_key = ?`, "receipt-test:"+name)
}

// uploadReceipt is Bert's upload of a receipt with this text.
func (w *world) uploadReceipt(tx int64, text string) ledger.ReceiptView {
	w.t.Helper()
	r := w.e.upload(w.bert, txPath(tx, "/receipt"), formPart{"file", "kassabon.pdf", fakePDF(text)})
	if r.status != http.StatusCreated {
		w.t.Fatalf("upload: %d %s", r.status, r.body)
	}
	return decode[ledger.ReceiptView](w.t, r.body)
}

type receiptApplied struct {
	Transaction ledger.Transaction `json:"transaction"`
	Receipt     ledger.ReceiptView `json:"receipt"`
}

// A receipt from upload to split: the lines are read with their discounts, the
// user categorises, the apply writes the split; a second receipt is prefilled
// from the learned list (the same line, then a similar one), a receipt with one
// category sets the plain category, and the rest line takes what the lines miss.
func TestReceiptFlow(t *testing.T) {
	w := newWorld(t)
	okay, err := os.ReadFile("../till/testdata/okay.txt")
	if err != nil {
		t.Fatal(err)
	}
	expense, upload := w.receiptExpense, w.uploadReceipt
	pick := func(tx int64, v ledger.ReceiptView, item int, category int64) ledger.ReceiptView {
		t.Helper()
		r := w.ok(w.bert, "PATCH", txPath(tx, "/receipt/items/"+id(v.Items[item].ID)), `{"categoryId":`+id(category)+`}`, 200)
		return decode[ledger.ReceiptView](t, r.body)
	}

	// 1. Nine lines, three with a discount that belongs to the line above it.
	tx1 := expense("Okay 1", -2971)
	v := upload(tx1, string(okay))
	if len(v.Items) != 9 || v.RestCents != 0 || len(v.Warnings) != 0 || v.ApplyBlocked == nil || *v.ApplyBlocked != "Kies nog een categorie voor 9 regels." {
		t.Fatalf("review: %d lines, rest %d, warnings %v, blocked %v", len(v.Items), v.RestCents, v.Warnings, v.ApplyBlocked)
	}
	if b := v.Items[2]; b.Cents != 570 || b.DiscountCents != -285 || b.NetCents != 285 {
		t.Errorf("bacon: %+v", b)
	}
	for i := range v.Items {
		category := int64(2)
		if i >= 7 {
			category = 6
		}
		v = pick(tx1, v, i, category)
	}
	if !v.CanApply || len(v.Groups) != 2 || v.Groups[0].Cents != 2388 || v.Groups[1].Cents != 583 {
		t.Fatalf("groups: %+v blocked %v", v.Groups, v.ApplyBlocked)
	}
	done := decode[receiptApplied](t, w.ok(w.bert, "POST", txPath(tx1, "/receipt/apply"), "", 200).body)
	if got := done.Transaction.Splits; len(got) != 2 || got[0].Amount != -2388 || got[1].Amount != -583 || done.Receipt.State != "applied" || !done.Transaction.HasReceipt {
		t.Fatalf("applied: %+v %s", got, done.Receipt.State)
	}
	w.ok(w.bert, "PATCH", txPath(tx1, "/receipt/items/"+id(v.Items[0].ID)), `{"categoryId":3}`, 409) // applied is read-only

	// 2. The same line is "geleerd", a similar one "gelijkaardig", a new one empty; one category sets the plain category.
	tx2 := expense("Okay 2", -525)
	v = upload(tx2, "OKAY ANDERDORP\nBenaming Bedrag\nA 10001 BONI volkorenbrood 800g 1 2,10 2,10\nA 10002 BONI volkorenbrood 800 g 1 2,15 2,15\nA 99999 Nieuwe onbekende zaak 1 1,00 1,00\nTotaal betaald € 5,25\n")
	src := func(i int) string {
		if v.Items[i].Source == nil {
			return ""
		}
		return *v.Items[i].Source
	}
	if len(v.Items) != 3 || src(0) != "geleerd" || src(1) != "gelijkaardig" || v.Items[2].CategoryID != nil || *v.Items[0].CategoryID != 2 {
		t.Fatalf("learned: %+v", v.Items)
	}
	v = pick(tx2, v, 2, 2)
	done = decode[receiptApplied](t, w.ok(w.bert, "POST", txPath(tx2, "/receipt/apply"), "", 200).body)
	if c := done.Transaction.Category; c == nil || c.ID != 2 || len(done.Transaction.Splits) != 0 {
		t.Fatalf("one group: %+v %+v", c, done.Transaction.Splits)
	}

	// 3. The receipt covers less than the bank took: the rest needs a category, then it is a part.
	tx3 := expense("Okay 3", -1000)
	v = upload(tx3, "WINKEL\nBenaming Bedrag\nA 10001 BONI volkorenbrood 800g 1 2,10 2,10\nA 10001 BONI volkorenbrood 800g 1 2,10 2,10\nTotaal betaald € 4,20\n")
	if len(v.Items) != 1 || v.Items[0].Quantity != 2 || v.Items[0].Cents != 420 { // the same product twice is one line
		t.Fatalf("grouped: %+v", v.Items)
	}
	if v.RestCents != 580 || v.ApplyBlocked == nil || !strings.Contains(*v.ApplyBlocked, "€ 5,80") || v.Items[0].Source == nil || *v.Items[0].Source != "geleerd" {
		t.Fatalf("rest: %d %v", v.RestCents, v.ApplyBlocked)
	}
	v = decode[ledger.ReceiptView](t, w.ok(w.bert, "PUT", txPath(tx3, "/receipt/rest"), `{"categoryId":3}`, 200).body)
	if !v.CanApply || len(v.Groups) != 2 || v.Groups[1].Cents != 580 {
		t.Fatalf("with rest: %+v %v", v.Groups, v.ApplyBlocked)
	}
	w.ok(w.bert, "DELETE", txPath(tx3, "/receipt"), "", 204)
	w.ok(w.bert, "GET", txPath(tx3, "/receipt"), "", 404)
	if n := w.int(`SELECT COUNT(*) FROM receipts WHERE transaction_id = ?`, tx3); n != 0 {
		t.Errorf("receipt rows left: %d", n)
	}
}

const twoLinesSoap = "Afwasmiddel proef"

const twoLines = "OKAY VOORBEELDDORP\nBenaming Bedrag\nA 10001 Volkorenbrood proef 1 2,10 2,10\nA 10002 Afwasmiddel proef 1 3,15 3,15\nTotaal betaald € 5,25\n"

// An AI answer is kept beside the category of a line (1.4.4): it survives, and it neither unblocks nor teaches anything.
func TestReceiptItemAI(t *testing.T) {
	w := newWorld(t)
	s, ctx := ledger.New(w.e.db), t.Context()
	tx := w.receiptExpense("Okay AI", -525)
	v := w.uploadReceipt(tx, twoLines)
	bread, soap := v.Items[0].ID, v.Items[1].ID
	text := map[int64]string{bread: v.Items[0].Text, soap: v.Items[1].Text}
	line := func(i int) ledger.ReceiptItem {
		t.Helper()
		v, err := s.Receipt(ctx, w.bert, tx)
		if err != nil {
			t.Fatal(err)
		}
		return v.Items[i]
	}
	save := func(item, category int64) ledger.ReceiptItem {
		t.Helper()
		i, err := s.SaveReceiptItemAI(ctx, w.bert, tx, item, text[item], category)
		if err != nil {
			t.Fatal(err)
		}
		return i
	}
	if i := line(0); i.AIAsked || i.AICategoryID != nil {
		t.Errorf("fresh line: %+v", i)
	}
	u, err := s.ReceiptAIUnit(ctx, w.bert, tx, bread)
	if want := (ledger.AIUnit{Direction: "out", Counterparty: "okay", Communication: v.Items[0].Text}); err != nil || u != want {
		t.Errorf("unit %+v %v, want %+v", u, err, want)
	}
	// The reader took the customer for the shop: only the words the bank also gives are sent, as whole words.
	for _, c := range []struct{ bank, customer, sent string }{
		{"Apotheek Voorbeeld", "PEETERS PROEF", ""},
		{"Apotheek Janssens", "JAN PROEFMANS", ""},
		{"Apotheek Van Hove", "VAN DEN BERGHE PROEF", "van"},
	} {
		person := w.receiptExpense(c.bank, -899)
		pv := w.uploadReceipt(person, c.bank+"\nKerkstraat 1\n"+c.customer+"\nBenaming Bedrag\nA 10001 Neusspray proef 1 8,99 8,99\nTotaal betaald € 8,99\n")
		if pv.Merchant != c.customer {
			t.Fatalf("merchant %q: the case needs another receipt", pv.Merchant)
		}
		u, err = s.ReceiptAIUnit(ctx, w.bert, person, pv.Items[0].ID)
		if want := (ledger.AIUnit{Direction: "out", Counterparty: c.sent, Communication: pv.Items[0].Text}); err != nil || u != want {
			t.Errorf("%s: unit %+v %v, want %+v", c.bank, u, err, want)
		}
	}

	// An answer is no choice: the line still waits.
	if i := save(bread, 2); i.ID != bread || i.AICategoryID == nil || *i.AICategoryID != 2 || !i.AIAsked || i.CategoryID != nil || i.Source != nil {
		t.Errorf("answered: %+v", i)
	}
	v, _ = s.Receipt(ctx, w.bert, tx)
	if v.ApplyBlocked == nil || *v.ApplyBlocked != "Kies nog een categorie voor 2 regels." {
		t.Errorf("blocked: %v", v.ApplyBlocked)
	}
	w.ok(w.bert, "POST", txPath(tx, "/receipt/apply"), "", 400)
	if i := save(bread, 0); i.AICategoryID != nil || !i.AIAsked {
		t.Errorf("none: %+v", i)
	}

	// The category goes away: archived, merged, deleted.
	w.exec(`INSERT INTO categories (id, name, type) VALUES (9201, 'Bakker Proef', 'expense'), (9202, 'Brood Proef', 'expense')`)
	save(bread, 9201)
	w.exec(`UPDATE categories SET archived_at = '2026-12-01T00:00:00Z' WHERE id = 9201`)
	if i := line(0); i.AICategoryID != nil || !i.AIAsked {
		t.Errorf("archived: %+v", i)
	}
	w.exec(`UPDATE categories SET archived_at = NULL WHERE id = 9201`)
	w.ok(w.bert, "POST", "/api/categories/9201/merge", `{"into":9202}`, 200)
	if i := line(0); i.AICategoryID == nil || *i.AICategoryID != 9202 {
		t.Errorf("merged: %+v", i)
	}
	w.exec(`INSERT INTO categories (id, name, type) VALUES (9203, 'Bakkerij Proef', 'expense')`)
	w.ok(w.bert, "DELETE", "/api/categories/9202?moveTo=9203", "", 204)
	if i := line(0); i.AICategoryID == nil || *i.AICategoryID != 9203 {
		t.Errorf("deleted with a target: %+v", i)
	}
	w.exec(`UPDATE categories SET type = 'income' WHERE id = 9203`)
	if i := line(0); i.AICategoryID != nil {
		t.Errorf("an income category: %+v", i)
	}
	w.exec(`DELETE FROM categories WHERE id = 9203`)
	if i := line(0); i.ID != bread || i.AICategoryID != nil {
		t.Errorf("deleted: %+v", i)
	}
	if i := save(bread, 9202); i.AICategoryID != nil || !i.AIAsked { // deleted while the question ran
		t.Errorf("answer of a deleted category: %+v", i)
	}

	// Who may not: nothing is read, nothing is stored.
	other := w.uploadReceipt(w.receiptExpense("Okay AI 2", -525), twoLines)
	refused := func(what string, viewer, item int64, want func(error) bool) {
		t.Helper()
		if u, err := s.ReceiptAIUnit(ctx, viewer, tx, item); !want(err) || u != (ledger.AIUnit{}) {
			t.Errorf("%s: unit %+v %v", what, u, err)
		}
		if _, err := s.SaveReceiptItemAI(ctx, viewer, tx, item, twoLinesSoap, 2); !want(err) {
			t.Errorf("%s: save %v", what, err)
		}
	}
	notFound := func(err error) bool { return errors.Is(err, apperr.ErrNotFound) }
	refused("Partner, hidden", w.partner, soap, notFound)
	refused("a line of another receipt", w.bert, other.Items[1].ID, notFound)
	if _, err := s.SaveReceiptItemAI(ctx, w.bert, tx, soap, "Schroevendraaier proef", 2); !notFound(err) { // a new receipt may reuse the id
		t.Errorf("an answer about another line: %v", err)
	}
	if i := line(1); i.AIAsked {
		t.Errorf("stored for a refused call: %+v", i)
	}

	// Applied: read-only, and only what the user chose is learned.
	save(soap, 6)
	for _, i := range []int64{bread, soap} {
		w.ok(w.bert, "PATCH", txPath(tx, "/receipt/items/"+id(i)), `{"categoryId":2}`, 200)
	}
	if i := save(soap, 6); i.CategoryID == nil || *i.CategoryID != 2 || i.Source == nil || *i.Source != "zelf" { // a late answer leaves the pick
		t.Errorf("answered after a pick: %+v", i)
	}
	w.ok(w.bert, "POST", txPath(tx, "/receipt/apply"), "", 200)
	refused("applied", w.bert, soap, func(err error) bool { return err != nil && strings.Contains(err.Error(), "al toegepast") })
	if n := w.int(`SELECT COUNT(*) FROM receipt_mappings WHERE category_id <> 2`); n != 0 {
		t.Errorf("%d learned lines with a category nobody chose", n)
	}
}

// POST …/receipt/items/{itemId}/ai (1.4.4) asks about one line. An upload asks nothing by itself, only the shop and the
// text of the line leave, and what goes wrong is one fixed sentence with nothing stored.
func TestAskReceiptItem(t *testing.T) {
	w := newWorld(t)
	log, fake := &bytes.Buffer{}, &ai.Fake{}
	on := ai.Status{Enabled: true, Provider: "fake", Model: "m", Ready: true}
	fake.SetStatus(on)
	w.e.s.opts.AI, w.e.s.log = fake, slog.New(slog.NewTextHandler(log, nil))
	okay, err := os.ReadFile("../till/testdata/okay.txt")
	if err != nil {
		t.Fatal(err)
	}
	tx := w.receiptExpense("Okay vraag", -2971)
	v := w.uploadReceipt(tx, string(okay))
	w.ok(w.bert, "GET", txPath(tx, "/receipt"), "", 200)
	if n := len(fake.Reqs()); n != 0 {
		t.Fatalf("an upload asked %d questions", n)
	}
	path := func(i int) string { return txPath(tx, "/receipt/items/"+id(v.Items[i].ID)+"/ai") }
	ask := func(i int, category int64) ledger.ReceiptItem {
		t.Helper()
		fake.Func = func(ai.Req) (ai.Answer, error) { return ai.Answer{CategoryID: category}, nil }
		return decode[ledger.ReceiptItem](t, w.ok(w.bert, "POST", path(i), "", 200).body)
	}
	if i := ask(2, 2); i.ID != v.Items[2].ID || i.AICategoryID == nil || *i.AICategoryID != 2 || !i.AIAsked || i.CategoryID != nil {
		t.Errorf("answered: %+v", i)
	}
	if i := ask(3, 0); i.AICategoryID != nil || !i.AIAsked {
		t.Errorf("none: %+v", i)
	}
	sent := fake.Reqs()[0]
	if sent.Counterparty != "okay" || sent.Communication != ai.Mask(v.Items[2].Text) || sent.Direction != "out" || len(sent.Candidates) == 0 {
		t.Errorf("sent %+v", sent)
	}
	for _, secret := range []string{"285", "570", "2,85", "5,70", "orting", "kassabon", "2026"} {
		if strings.Contains(sent.Counterparty+sent.Communication, secret) {
			t.Errorf("sent %q: %+v", secret, sent)
		}
	}

	line := func(i int) ledger.ReceiptItem {
		t.Helper()
		return decode[ledger.ReceiptView](t, w.ok(w.bert, "GET", txPath(tx, "/receipt"), "", 200).body).Items[i]
	}
	fails := func(err error, status int, code string) {
		t.Helper()
		log.Reset()
		fake.Func = func(ai.Req) (ai.Answer, error) { return ai.Answer{}, err }
		r := w.ok(w.bert, "POST", path(0), "", status)
		expectError(t, r, status, code)
		if s := strings.ToLower(r.body + log.String()); strings.Contains(s, "okay") || strings.Contains(s, "brood") {
			t.Errorf("names the shop or the line: %s", s)
		}
		if i := line(0); i.AIAsked {
			t.Errorf("stored after %s: %+v", code, i)
		}
	}
	fails(ai.ErrDailyLimit, http.StatusTooManyRequests, "ai_limit")
	fails(errors.New("ai: add-on returned status 502"), http.StatusBadGateway, "ai_unavailable")
	asked := len(fake.Reqs())
	fake.SetStatus(ai.Status{Provider: "fake", Model: "m", Ready: true})
	fails(nil, http.StatusConflict, "ai_off")
	fake.SetStatus(on)

	// The line comes first: refused before the add-on is asked.
	w.ok(w.partner, "POST", path(0), "", http.StatusNotFound)
	w.ok(w.bert, "POST", txPath(tx, "/receipt/items/999999/ai"), "", http.StatusNotFound)
	w.exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'member', 'read')`, w.bertAcc, w.partner)
	w.ok(w.partner, "POST", path(0), "", http.StatusForbidden)
	w.exec(`UPDATE receipts SET state = 'applied' WHERE transaction_id = ?`, tx)
	expectError(t, w.ok(w.bert, "POST", path(0), "", http.StatusConflict), http.StatusConflict, "conflict")
	if n := len(fake.Reqs()); n != asked {
		t.Errorf("the add-on was asked %d times for a refused line", n-asked)
	}

	// No add-on configured.
	w.exec(`UPDATE receipts SET state = 'review' WHERE transaction_id = ?`, tx)
	w.e.s.opts.AI = nil
	expectError(t, w.ok(w.bert, "POST", path(0), "", http.StatusConflict), http.StatusConflict, "ai_off")
}

// POST /api/receipts/match reads a PDF without keeping it and offers the booked
// expenses of exactly its total on accounts the viewer may edit, that have no
// receipt and no receivable; the ones booked 0 to 5 days after the ticket date
// come first.
func TestReceiptMatch(t *testing.T) {
	w := newWorld(t)
	row := func(account int64, key string, cents int64, date, status string) int64 {
		w.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key)
			VALUES (?, ?, ?, 'Winkel', ?, ?)`, account, cents, date, status, "match-test:"+key)
		return w.int(`SELECT id FROM transactions WHERE dedupe_key = ?`, "match-test:"+key)
	}
	fits := row(w.bertAcc, "fits", -1364, "2026-11-06", "booked")
	before := row(w.bertAcc, "before", -1364, "2026-11-04", "booked") // a day before the ticket: suspicious
	late := row(w.bertAcc, "late", -1364, "2026-11-20", "booked")     // 15 days after: listed, date does not fit
	far := row(w.bertAcc, "far", -1364, "2027-03-01", "booked")       // months away: listed, but last
	fits2 := row(w.bertAcc, "fits2", -1364, "2026-11-06", "booked")   // same distance as fits, newer
	w.exec(`UPDATE transactions SET category_id = 2 WHERE id = ?`, fits2)
	row(w.bertAcc, "pending", -1364, "2026-11-06", "pending")
	row(w.bertAcc, "income", 1364, "2026-11-06", "booked")
	row(w.bertAcc, "other", -1365, "2026-11-06", "booked")
	withReceivable := row(w.bertAcc, "receivable", -1364, "2026-11-06", "booked")
	w.exec(`INSERT INTO receivables (transaction_id, split_mode) VALUES (?, 'equal')`, withReceivable)
	withReceipt := row(w.bertAcc, "receipt", -1364, "2026-11-06", "booked")
	const ticket = "WINKEL\n05/11/2026\nBenaming Bedrag\nA 10001 Brood 1 13,64\nTotaal betaald € 13,64\n"
	if r := w.e.upload(w.bert, txPath(withReceipt, "/receipt"), formPart{"file", "kassabon.pdf", fakePDF(ticket)}); r.status != http.StatusCreated {
		t.Fatalf("receipt: %d %s", r.status, r.body)
	}

	files := func() int {
		t.Helper()
		entries, err := os.ReadDir(w.e.s.opts.ReceiptDir)
		if err != nil {
			t.Fatal(err)
		}
		return len(entries)
	}
	stored := files() // the receipt just made; a match must add nothing
	type answer struct {
		FileName, Merchant string
		Date               *string
		TotalCents         *int64
		Candidates         []ledger.ReceiptCandidate
	}
	match := func(user int64, text string) (answer, string) {
		t.Helper()
		r := w.e.upload(user, "/api/receipts/match", formPart{"file", "kassabon.pdf", fakePDF(text)})
		if r.status != http.StatusOK {
			t.Fatalf("match: %d %s", r.status, r.body)
		}
		if n := files(); n != stored {
			t.Errorf("the receipt folder holds %d files, want %d: the match kept the PDF", n, stored)
		}
		return decode[answer](t, r.body), r.body
	}
	ids := func(a answer) []int64 {
		out := []int64{}
		for _, c := range a.Candidates {
			out = append(out, c.TransactionID)
		}
		return out
	}

	// With a ticket date: the fitting rows first (newest id first), then by distance, so the far one is last.
	a, _ := match(w.bert, ticket)
	if a.FileName != "kassabon.pdf" || a.Merchant != "WINKEL" || a.Date == nil || *a.Date != "2026-11-05" || a.TotalCents == nil || *a.TotalCents != 1364 {
		t.Errorf("read: %+v", a)
	}
	if got, want := ids(a), []int64{fits2, fits, before, late, far}; !slices.Equal(got, want) {
		t.Fatalf("candidates %v, want %v", got, want)
	}
	if c := a.Candidates[0]; !c.DateFits || c.AccountID != w.bertAcc || c.AccountName != "Zichtrekening" || c.BookingDate != "2026-11-06" ||
		c.Counterparty != "Winkel" || c.Amount != -1364 || c.CategoryID == nil || *c.CategoryID != 2 {
		t.Errorf("first candidate: %+v", c)
	}
	if c := a.Candidates[2]; c.DateFits || c.CategoryID != nil || a.Candidates[3].DateFits {
		t.Errorf("date does not fit: %+v %+v", c, a.Candidates[3])
	}

	// Without a date nothing fits: newest id first.
	a, _ = match(w.bert, "WINKEL\nBenaming Bedrag\nA 10001 Brood 1 13,64\nTotaal betaald € 13,64\n")
	if got, want := ids(a), []int64{fits2, far, late, before, fits}; !slices.Equal(got, want) || a.Date != nil {
		t.Errorf("without a date: %v (date %v), want %v", got, a.Date, want)
	}
	for _, c := range a.Candidates {
		if c.DateFits {
			t.Errorf("fits without a ticket date: %+v", c)
		}
	}

	// Without a total there is nothing to match: null, and an empty list (not null).
	a, body := match(w.bert, "WINKEL\n05/11/2026\nBenaming Bedrag\nA 10001 Brood 1 13,64\n")
	if a.TotalCents != nil || !strings.Contains(body, `"totalCents":null`) || !strings.Contains(body, `"candidates":[]`) {
		t.Errorf("no total: %s", body)
	}

	// A member who may only read an account is offered nothing of it; an editor is.
	shared := row(w.shared, "shared", -1364, "2026-11-06", "booked")
	if a, _ = match(w.partner, ticket); !slices.Equal(ids(a), []int64{shared}) {
		t.Errorf("Partner edits the family account: %v, want [%d]", ids(a), shared)
	}
	w.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = ? AND user_id = ?`, w.shared, w.partner)
	if a, body = match(w.partner, ticket); len(a.Candidates) != 0 || !strings.Contains(body, `"candidates":[]`) {
		t.Errorf("Partner reads the family account: %s", body)
	}
	if a, _ = match(w.bert, ticket); !slices.Contains(ids(a), shared) {
		t.Errorf("Bert, its manager, lost the family row: %v", ids(a))
	}

	// Not a PDF: refused, nothing kept.
	r := w.e.upload(w.bert, "/api/receipts/match", formPart{"file", "kassabon.pdf", "dit is geen pdf"})
	if expectError(t, r, http.StatusBadRequest, "invalid"); files() != stored {
		t.Errorf("a refused upload left a file: %d", files())
	}
}

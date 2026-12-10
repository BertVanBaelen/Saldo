package server

import (
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// The receivables routes (1.1-5, docs/api.md "Receivables (1.1)") over HTTP: one test per route group. The rules and
// the figures are proven in ledger/receivables_test.go; here: the shapes, the Dutch texts of 400 and 409, 403 for a
// read-only member and 404 for another user's account. The privacy rows of the routes are in privacy_test.go.

func recvPeoplePath(account, rest string) string {
	return "/api/accounts/" + account + "/receivable-people" + rest
}

func recvSharePath(share, rest string) string { return "/api/receivable-shares/" + share + rest }

// recvShareBody saves one person's share of a booked expense, divided by hand.
func recvShareBody(person string, amount int) string {
	return `{"mode":"custom","payerIncluded":false,"shares":[{"personId":` + person + `,"amount":` + strconv.Itoa(amount) + `}]}`
}

func recvLinkBody(tx, share string) string {
	return `{"transactionId":` + tx + `,"links":[{"shareId":` + share + `,"amount":100}]}`
}

func recvRejectBody(tx, share string) string {
	return `{"transactionId":` + tx + `,"shareId":` + share + `}`
}

// bertReadsShared makes Bert a read-only member of the shared account 4 (Partner manages it).
func bertReadsShared(p *pair) {
	p.exec(`UPDATE account_access SET role = CASE user_id WHEN 1 THEN 'member' ELSE 'manager' END,
		permission = CASE user_id WHEN 1 THEN 'read' ELSE 'edit' END WHERE account_id = 4`)
}

func (p *pair) person(h func(string, string, string) response, account int64, name string) ledger.Person {
	p.t.Helper()
	r := h("POST", recvPeoplePath(id(account), ""), `{"name":"`+name+`"}`)
	if r.status != http.StatusCreated {
		p.t.Fatalf("person %s: %d %s", name, r.status, r.body)
	}
	return decode[ledger.Person](p.t, r.body)
}

// advance saves a receivable on tx with the shares in order: person ids, then cents.
func (p *pair) advance(h func(string, string, string) response, tx int64, shares ...int64) ledger.Receivable {
	p.t.Helper()
	parts := make([]string, 0, len(shares)/2)
	for i := 0; i < len(shares); i += 2 {
		parts = append(parts, `{"personId":`+id(shares[i])+`,"amount":`+id(shares[i+1])+`}`)
	}
	r := h("PUT", txPath(tx, "/receivable"), `{"mode":"custom","payerIncluded":false,"shares":[`+strings.Join(parts, ",")+`]}`)
	if r.status != http.StatusOK {
		p.t.Fatalf("receivable on %d: %d %s", tx, r.status, r.body)
	}
	return decode[ledger.Receivable](p.t, r.body)
}

func TestReceivablePeopleRoutes(t *testing.T) {
	p := newPair(t)
	anna := p.person(p.bert, 1, "Anna")
	if anna.AccountID != 1 || anna.Name != "Anna" || anna.Phone != nil || anna.Email != nil || anna.Shares != 0 || anna.Senders == nil {
		t.Errorf("new person: %+v", anna)
	}
	if r := p.bert("POST", recvPeoplePath("1", ""), `{"name":"Bram","phone":"+32 000 00 00 00","email":"bram@example.com"}`); r.status != 201 ||
		!strings.Contains(r.body, `"phone":"+32 000 00 00 00"`) || !strings.Contains(r.body, `"email":"bram@example.com"`) {
		t.Errorf("person with contact data: %d %s", r.status, r.body)
	}
	list := decode[struct {
		People []ledger.Person `json:"people"`
	}](t, p.bert("GET", recvPeoplePath("1", ""), "").body)
	if len(list.People) != 2 || list.People[0].Name != "Anna" || list.People[1].Name != "Bram" {
		t.Errorf("people: %+v", list.People)
	}
	if r := p.bert("GET", recvPeoplePath("2", ""), ""); r.status != 200 || !strings.Contains(r.body, `{"people":[]}`) {
		t.Errorf("an account without people: %d %s", r.status, r.body)
	}

	// 400 with a Dutch text, before anything is stored.
	for _, c := range []struct{ body, text string }{
		{`{"name":""}`, "Geef een naam van 1 tot 60 tekens."},
		{`{"name":"Anna","phone":"abc"}`, "Dit telefoonnummer klopt niet."},
		{`{"name":"Anna","email":"geen-adres"}`, "Dit e-mailadres klopt niet."},
		{`{"name":"Anna","kleur":"rood"}`, "De gegevens kloppen niet."},
	} {
		if msg := expectError(t, p.bert("POST", recvPeoplePath("1", ""), c.body), 400, "invalid"); msg != c.text {
			t.Errorf("%s: %q, want %q", c.body, msg, c.text)
		}
	}
	if n := p.count(`SELECT COUNT(*) FROM receivable_people`); n != 2 {
		t.Errorf("%d people stored", n)
	}

	// PATCH merges what is sent onto the stored person; null clears a phone or an e-mail.
	path := recvPeoplePath("1", "/"+id(anna.ID))
	if r := p.bert("PATCH", path, `{"phone":"+32 000 00 00 01","email":"anna@example.com"}`); r.status != 200 {
		t.Fatalf("patch: %d %s", r.status, r.body)
	}
	got := decode[ledger.Person](t, p.bert("PATCH", path, `{"name":"Anna B"}`).body)
	if got.Name != "Anna B" || got.Phone == nil || *got.Phone != "+32 000 00 00 01" || got.Email == nil || *got.Email != "anna@example.com" {
		t.Errorf("a name alone keeps the contact data: %+v", got)
	}
	got = decode[ledger.Person](t, p.bert("PATCH", path, `{"phone":null}`).body)
	if got.Name != "Anna B" || got.Phone != nil || got.Email == nil {
		t.Errorf("null clears the phone only: %+v", got)
	}
	if got = decode[ledger.Person](t, p.bert("PATCH", path, `{}`).body); got.Name != "Anna B" || got.Email == nil {
		t.Errorf("an empty patch changes nothing: %+v", got)
	}
	if msg := expectError(t, p.bert("PATCH", path, `{"name":null}`), 400, "invalid"); msg != "Geef een naam van 1 tot 60 tekens." {
		t.Errorf("a null name: %q", msg)
	}
	if msg := expectError(t, p.bert("PATCH", path, `{"naam":"x"}`), 400, "invalid"); msg != "De gegevens kloppen niet." {
		t.Errorf("an unknown field: %q", msg)
	}
	if msg := expectError(t, p.bert("PATCH", recvPeoplePath("1", "/999999"), `{"name":"x"}`), 404, "not_found"); msg != msgPersonNotFound {
		t.Errorf("a missing person: %q", msg)
	}

	// A person with a share cannot go; one without can.
	tx := p.addRow(1, "Voorschot Proef", -5000, "booked", nil, nil)
	p.advance(p.bert, tx, anna.ID, 1000)
	if msg := expectError(t, p.bert("DELETE", path, ""), 409, "conflict"); msg != "Anna B heeft nog een voorschot." {
		t.Errorf("delete with a share: %q", msg)
	}
	bram := decode[struct {
		People []ledger.Person `json:"people"`
	}](t, p.bert("GET", recvPeoplePath("1", ""), "").body).People[1]
	if r := p.bert("DELETE", recvPeoplePath("1", "/"+id(bram.ID)), ""); r.status != 204 || r.body != "" {
		t.Errorf("delete: %d %q", r.status, r.body)
	}
	expectError(t, p.bert("DELETE", recvPeoplePath("1", "/"+id(bram.ID)), ""), 404, "not_found")

	// Learned senders come masked, and only the person's own can be forgotten.
	sender := p.count(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, 'BE12000000007215', ?) RETURNING id`, anna.ID)
	r := p.bert("GET", recvPeoplePath("1", ""), "")
	if !strings.Contains(r.body, `"iban":"BE12 •••• •••• 7215"`) || strings.Contains(r.body, "BE12000000007215") {
		t.Errorf("the sender is masked: %s", r.body)
	}
	other := p.person(p.bert, 1, "Chris")
	expectError(t, p.bert("DELETE", recvPeoplePath("1", "/"+id(other.ID)+"/senders/"+id(int64(sender))), ""), 404, "not_found")
	if r := p.bert("DELETE", recvPeoplePath("1", "/"+id(anna.ID)+"/senders/"+id(int64(sender))), ""); r.status != 204 {
		t.Errorf("forget: %d %s", r.status, r.body)
	}
	if msg := expectError(t, p.bert("DELETE", recvPeoplePath("1", "/"+id(anna.ID)+"/senders/"+id(int64(sender))), ""), 404, "not_found"); msg != msgSenderNotFound {
		t.Errorf("forget twice: %q", msg)
	}

	// Another user's account: the 404 of a missing one, for every route.
	for _, c := range []struct{ method, path, body string }{
		{"GET", recvPeoplePath("1", ""), ""},
		{"POST", recvPeoplePath("1", ""), `{"name":"Dirk"}`},
		{"PATCH", path, `{"name":"Dirk"}`},
		{"DELETE", path, ""},
		{"DELETE", recvPeoplePath("1", "/"+id(anna.ID)+"/senders/1"), ""},
	} {
		r := p.partner(c.method, c.path, c.body)
		m := p.partner(c.method, strings.Replace(c.path, "/accounts/1/", "/accounts/999999/", 1), c.body)
		if r.status != 404 || r.body != m.body {
			t.Errorf("Partner %s %s: %d %s, as a missing account %d %s", c.method, c.path, r.status, r.body, m.status, m.body)
		}
	}

	// A read-only member reads the people but changes nothing (403).
	bertReadsShared(p)
	chris := p.person(p.partner, 4, "Chris")
	if r := p.bert("GET", recvPeoplePath("4", ""), ""); r.status != 200 || !strings.Contains(r.body, `"name":"Chris"`) {
		t.Errorf("a read-only member reads: %d %s", r.status, r.body)
	}
	for _, c := range []struct{ method, path, body string }{
		{"POST", recvPeoplePath("4", ""), `{"name":"Dirk"}`},
		{"PATCH", recvPeoplePath("4", "/"+id(chris.ID)), `{"name":"Dirk"}`},
		{"DELETE", recvPeoplePath("4", "/"+id(chris.ID)), ""},
	} {
		expectError(t, p.bert(c.method, c.path, c.body), http.StatusForbidden, "forbidden")
	}
	if n := p.count(`SELECT COUNT(*) FROM receivable_people WHERE account_id = 4`); n != 1 {
		t.Errorf("%d people on the shared account", n)
	}
}

func TestReceivableRoutes(t *testing.T) {
	p := newPair(t)
	anna, bram := p.person(p.bert, 1, "Anna"), p.person(p.bert, 1, "Bram")
	tx := p.addRow(1, "Voorschot Proef", -5000, "booked", nil, nil)

	// PUT: the whole receivable as the server derives it; the anchor amount stays as booked.
	r := p.bert("PUT", txPath(tx, "/receivable"), recvShareBody(id(anna.ID), 1000))
	if r.status != 200 || !strings.Contains(r.body, `"settlement":null`) || !strings.Contains(r.body, `"links":[]`) {
		t.Fatalf("put: %d %s", r.status, r.body)
	}
	rc := decode[ledger.Receivable](t, r.body)
	if rc.TransactionID != tx || rc.AccountID != 1 || rc.Amount != -5000 || rc.Mode != "custom" || rc.Owed != 1000 || rc.OwnShare != 4000 ||
		rc.OwnExpense != 4000 || rc.Outstanding != 1000 || !rc.CanEdit || len(rc.Shares) != 1 || rc.Shares[0].State != "open" || rc.Shares[0].Person.Name != "Anna" {
		t.Errorf("receivable: %+v", rc)
	}
	// Replaced: Bram joins, Anna keeps her share id; equal division with the payer included (5000 over 3).
	if r := p.bert("PUT", txPath(tx, "/receivable"), `{"mode":"equal","payerIncluded":true,"shares":[{"personId":`+id(anna.ID)+`,"amount":1667},{"personId":`+id(bram.ID)+`,"amount":1667}]}`); r.status != 200 {
		t.Fatalf("equal: %d %s", r.status, r.body)
	} else if two := decode[ledger.Receivable](t, r.body); two.Shares[0].ID != rc.Shares[0].ID || two.Owed != 3334 || two.OwnShare != 1666 || !two.PayerIncluded || two.Mode != "equal" {
		t.Errorf("replaced: %+v", two)
	}
	if msg := expectError(t, p.bert("PUT", txPath(tx, "/receivable"), `{"mode":"equal","payerIncluded":true,"shares":[{"personId":`+id(anna.ID)+`,"amount":1700},{"personId":`+id(bram.ID)+`,"amount":1633}]}`), 400, "invalid"); msg != "De verdeling klopt niet. Laad opnieuw." {
		t.Errorf("an equal division that is not equal: %q", msg)
	}

	// 400 with a Dutch text.
	pending := p.addRow(1, "Nog onderweg", -2000, "pending", nil, nil)
	incoming := p.addRow(1, "Anna Proef", 2000, "booked", nil, nil)
	for _, c := range []struct {
		tx         int64
		body, text string
	}{
		{pending, recvShareBody(id(anna.ID), 500), "Een voorschot kan pas als de bank de transactie boekt."},
		{incoming, recvShareBody(id(anna.ID), 500), "Alleen een uitgave kan een voorschot zijn."},
		{tx, recvShareBody(id(anna.ID), 6000), "De delen zijn samen meer dan het bedrag."},
		{tx, `{"mode":"custom","payerIncluded":false,"shares":[]}`, "Kies 1 tot 20 personen."},
		{tx, recvShareBody("999999", 500), "Kies personen van deze rekening."},
		{tx, `{"mode":"custom","payerIncluded":false,"shares":[],"repayable":4000}`, "De gegevens kloppen niet."},
	} {
		if msg := expectError(t, p.bert("PUT", txPath(c.tx, "/receivable"), c.body), 400, "invalid"); msg != c.text {
			t.Errorf("%s: %q, want %q", c.body, msg, c.text)
		}
	}

	// GET one: a row without a receivable is a missing one.
	if r := p.bert("GET", txPath(tx, "/receivable"), ""); r.status != 200 || decode[ledger.Receivable](t, r.body).ID != rc.ID {
		t.Errorf("get: %d %s", r.status, r.body)
	}
	if msg := expectError(t, p.bert("GET", txPath(incoming, "/receivable"), ""), 404, "not_found"); msg != msgReceivableNotFound {
		t.Errorf("get without a receivable: %q", msg)
	}

	// The list: open by default, all with state=all, the totals sum the answered receivables, proposals is an array.
	type list struct {
		Receivables []ledger.Receivable `json:"receivables"`
		Proposals   []ledger.Proposal   `json:"proposals"`
		Totals      map[string]int64    `json:"totals"`
	}
	got := decode[list](t, p.bert("GET", "/api/receivables", "").body)
	if len(got.Receivables) != 1 || got.Receivables[0].ID != rc.ID || got.Proposals == nil ||
		got.Totals["owed"] != 3334 || got.Totals["outstanding"] != 3334 || got.Totals["linked"] != 0 || got.Totals["paid"] != 0 || got.Totals["forgiven"] != 0 {
		t.Errorf("list: %+v", got)
	}
	if r := p.bert("GET", "/api/receivables?account=2", ""); r.status != 200 || !strings.Contains(r.body, `"receivables":[]`) || !strings.Contains(r.body, `"proposals":[]`) {
		t.Errorf("an account without receivables: %d %s", r.status, r.body)
	}
	for _, shares := range got.Receivables[0].Shares { // settle both in cash: closed, so only state=all lists it
		if r := p.bert("PUT", recvSharePath(id(shares.ID), "/settlement"), `{"kind":"paid"}`); r.status != 200 {
			t.Fatalf("settle: %d %s", r.status, r.body)
		}
	}
	if got = decode[list](t, p.bert("GET", "/api/receivables", "").body); len(got.Receivables) != 0 || got.Totals["outstanding"] != 0 {
		t.Errorf("a settled receivable is not open: %+v", got)
	}
	if got = decode[list](t, p.bert("GET", "/api/receivables?state=all&scope=persoonlijk", "").body); len(got.Receivables) != 1 ||
		got.Totals["paid"] != 3334 || got.Totals["owed"] != 3334 || got.Totals["outstanding"] != 0 {
		t.Errorf("state=all: %+v", got)
	}
	if msg := expectError(t, p.bert("GET", "/api/receivables?state=gesloten", ""), 400, "invalid"); msg != "Kies open of alles." {
		t.Errorf("state: %q", msg)
	}
	if msg := expectError(t, p.bert("GET", "/api/receivables?scope=iedereen", ""), 400, "invalid"); msg != "Kies alles, persoonlijk of gedeeld." {
		t.Errorf("scope: %q", msg)
	}
	for _, q := range []string{"?account=5", "?account=abc", "?account=0"} {
		if msg := expectError(t, p.bert("GET", "/api/receivables"+q, ""), 404, "not_found"); msg != msgAccountNotFound {
			t.Errorf("%s: %q", q, msg)
		}
	}

	// The transaction list carries the note of the anchor.
	if r := p.bert("GET", "/api/transactions?account=1&q=Voorschot%20Proef", ""); !strings.Contains(r.body, `"receivable":{"owed":3334,"ownExpense":1666,"outstanding":0}`) {
		t.Errorf("the anchor note: %s", r.body)
	}

	// DELETE: a receivable with links stays until they are undone.
	if r := p.bert("DELETE", txPath(tx, "/receivable"), ""); r.status != 204 || r.body != "" {
		t.Errorf("delete: %d %q", r.status, r.body)
	}
	expectError(t, p.bert("DELETE", txPath(tx, "/receivable"), ""), 404, "not_found")
	p.advance(p.bert, tx, anna.ID, 1000)
	share := decode[ledger.Receivable](t, p.bert("GET", txPath(tx, "/receivable"), "").body).Shares[0].ID
	if r := p.bert("POST", "/api/receivable-links", recvLinkBody(id(incoming), id(share))); r.status != 200 {
		t.Fatalf("link: %d %s", r.status, r.body)
	}
	if msg := expectError(t, p.bert("DELETE", txPath(tx, "/receivable"), ""), 409, "conflict"); msg != "Ontkoppel eerst de terugbetalingen." {
		t.Errorf("delete with links: %q", msg)
	}

	// Another user's account is a missing one; a read-only member gets 403 and writes nothing.
	for _, c := range []struct{ method, body string }{{"GET", ""}, {"PUT", recvShareBody(id(anna.ID), 500)}, {"DELETE", ""}} {
		r := p.partner(c.method, txPath(tx, "/receivable"), c.body)
		m := p.partner(c.method, txPath(999999, "/receivable"), c.body)
		if r.status != 404 || r.body != m.body {
			t.Errorf("Partner %s: %d %s, as a missing row %d %s", c.method, r.status, r.body, m.status, m.body)
		}
	}
	bertReadsShared(p)
	chris := p.person(p.partner, 4, "Chris")
	shared := p.addRow(4, "Gedeeld voorschot", -3000, "booked", nil, nil)
	p.advance(p.partner, shared, chris.ID, 500)
	if r := p.bert("GET", txPath(shared, "/receivable"), ""); r.status != 200 || decode[ledger.Receivable](t, r.body).CanEdit {
		t.Errorf("a read-only member reads the receivable without actions: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("PUT", txPath(shared, "/receivable"), recvShareBody(id(chris.ID), 400)), http.StatusForbidden, "forbidden")
	expectError(t, p.bert("DELETE", txPath(shared, "/receivable"), ""), http.StatusForbidden, "forbidden")
	if got := decode[list](t, p.bert("GET", "/api/receivables?scope=gedeeld", "").body); len(got.Receivables) != 1 || got.Receivables[0].CanEdit || len(got.Proposals) != 0 {
		t.Errorf("a read-only member lists the shared receivable, with no proposals: %+v", got)
	}
}

func TestReceivableSettlementRoutes(t *testing.T) {
	p := newPair(t)
	anna, bram := p.person(p.bert, 1, "Anna"), p.person(p.bert, 1, "Bram")
	tx := p.addRow(1, "Voorschot Proef", -5000, "booked", nil, nil)
	rc := p.advance(p.bert, tx, anna.ID, 1000, bram.ID, 1500)
	annaShare, bramShare := rc.Shares[0].ID, rc.Shares[1].ID
	path := func(share int64) string { return recvSharePath(id(share), "/settlement") }

	// Paid in cash: the remainder closes and the own expense stays; forgiven becomes the payer's own expense.
	paid := decode[ledger.Receivable](t, p.bert("PUT", path(annaShare), `{"kind":"paid"}`).body)
	if s := paid.Shares[0]; s.State != "paid" || s.Paid != 1000 || s.Outstanding != 0 || s.Settlement == nil || s.Settlement.Kind != "paid" || s.Settlement.CreatedAt == "" ||
		paid.OwnExpense != 2500 || paid.Outstanding != 1500 {
		t.Errorf("paid: %+v", paid)
	}
	forgiven := decode[ledger.Receivable](t, p.bert("PUT", path(bramShare), `{"kind":"forgiven"}`).body)
	if s := forgiven.Shares[1]; s.State != "forgiven" || s.Forgiven != 1500 || forgiven.OwnExpense != 4000 || forgiven.Forgiven != 1500 || forgiven.Outstanding != 0 {
		t.Errorf("forgiven: %+v", forgiven)
	}

	// 400 and 409 with a Dutch text.
	if msg := expectError(t, p.bert("PUT", path(annaShare), `{"kind":"anders"}`), 400, "invalid"); msg != "Kies betaald of kwijtgescholden." {
		t.Errorf("kind: %q", msg)
	}
	if msg := expectError(t, p.bert("PUT", path(annaShare), `{"kind":"paid","amount":5}`), 400, "invalid"); msg != "De gegevens kloppen niet." {
		t.Errorf("unknown field: %q", msg)
	}
	if msg := expectError(t, p.bert("PUT", path(annaShare), `{"kind":"forgiven"}`), 409, "conflict"); msg != "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan." {
		t.Errorf("settled twice: %q", msg)
	}

	// Undo reopens the remainder; undoing nothing answers the receivable as it is.
	reopened := decode[ledger.Receivable](t, p.bert("DELETE", path(bramShare), "").body)
	if s := reopened.Shares[1]; s.State != "open" || s.Outstanding != 1500 || s.Settlement != nil || reopened.OwnExpense != 2500 {
		t.Errorf("reopened: %+v", reopened)
	}
	if r := p.bert("DELETE", path(bramShare), ""); r.status != 200 || decode[ledger.Receivable](t, r.body).Shares[1].State != "open" {
		t.Errorf("undo of nothing: %d %s", r.status, r.body)
	}

	// Another user's share is a missing one; a read-only member gets 403.
	for _, c := range []struct{ method, body string }{{"PUT", `{"kind":"paid"}`}, {"DELETE", ""}} {
		r := p.partner(c.method, path(bramShare), c.body)
		m := p.partner(c.method, path(999999), c.body)
		if r.status != 404 || r.body != m.body {
			t.Errorf("Partner %s: %d %s, as a missing share %d %s", c.method, r.status, r.body, m.status, m.body)
		}
	}
	if msg := expectError(t, p.partner("PUT", path(bramShare), `{"kind":"paid"}`), 404, "not_found"); msg != msgReceivableNotFound {
		t.Errorf("not found: %q", msg)
	}
	bertReadsShared(p)
	chris := p.person(p.partner, 4, "Chris")
	shared := p.advance(p.partner, p.addRow(4, "Gedeeld voorschot", -3000, "booked", nil, nil), chris.ID, 500)
	expectError(t, p.bert("PUT", path(shared.Shares[0].ID), `{"kind":"paid"}`), http.StatusForbidden, "forbidden")
	expectError(t, p.bert("DELETE", path(shared.Shares[0].ID), ""), http.StatusForbidden, "forbidden")
	if n := p.count(`SELECT COUNT(*) FROM receivable_settlements WHERE share_id = ?`, shared.Shares[0].ID); n != 0 {
		t.Errorf("a read-only member settled a share")
	}
}

func TestReceivableLinkRoutes(t *testing.T) {
	p := newPair(t)
	anna := p.person(p.bert, 1, "Anna")
	tx := p.addRow(1, "Voorschot Proef", -5000, "booked", nil, nil)
	share := p.advance(p.bert, tx, anna.ID, 1000).Shares[0].ID
	incoming := p.addRow(1, "Anna Proef", 2000, "booked", nil, nil)
	type proposals struct {
		Proposals []ledger.Proposal `json:"proposals"`
	}
	find := func(r response) *ledger.Proposal {
		for _, pr := range decode[proposals](t, r.body).Proposals {
			if pr.TransactionID == incoming {
				return &pr
			}
		}
		return nil
	}

	// The row is a candidate with all its cents, and a proposal on the name; its links are valid input as they stand.
	candidate := func() ledger.Candidate {
		for _, c := range decode[struct {
			Items []ledger.Candidate `json:"items"`
		}](t, p.bert("GET", recvSharePath(id(share), "/candidates"), "").body).Items {
			if c.TransactionID == incoming {
				return c
			}
		}
		return ledger.Candidate{}
	}
	if c := candidate(); c.Amount != 2000 || c.Remaining != 2000 || c.AccountID != 1 || c.Counterparty != "Anna Proef" || c.BookingDate != "2026-11-16" {
		t.Errorf("candidate: %+v", c)
	}
	pr := find(p.bert("GET", "/api/receivables", ""))
	if pr == nil || pr.Evidence != "name" || pr.Rest != 1000 || len(pr.Links) != 1 || pr.Links[0].ShareID != share || pr.Links[0].Amount != 1000 || pr.Links[0].Person.Name != "Anna" {
		t.Fatalf("proposal: %+v", pr)
	}

	// "Ja, koppelen" with part of it: the answer is every receivable touched, and the sum is guarded.
	r := p.bert("POST", "/api/receivable-links", `{"transactionId":`+id(incoming)+`,"links":[{"shareId":`+id(share)+`,"amount":600}]}`)
	got := decode[struct {
		Receivables []ledger.Receivable `json:"receivables"`
	}](t, r.body).Receivables
	if r.status != 200 || len(got) != 1 || got[0].Linked != 600 || got[0].Outstanding != 400 || len(got[0].Shares[0].Links) != 1 ||
		got[0].Shares[0].Links[0].Source != "manual" || got[0].Shares[0].Links[0].TransactionID != incoming {
		t.Fatalf("link: %d %s", r.status, r.body)
	}
	link := got[0].Shares[0].Links[0].ID
	if msg := expectError(t, p.bert("POST", "/api/receivable-links", `{"transactionId":`+id(incoming)+`,"links":[{"shareId":`+id(share)+`,"amount":500}]}`), 409, "conflict"); msg != "Dit bedrag is al gekoppeld." {
		t.Errorf("double allocation: %q", msg)
	}
	if c := candidate(); c.Remaining != 1400 {
		t.Errorf("candidate after a link: %+v", c)
	}
	if r := p.bert("GET", "/api/transactions?account=1&q=Anna%20Proef", ""); !strings.Contains(r.body, `"repayment":{"linked":600,"people":["Anna"]}`) {
		t.Errorf("the repayment note: %s", r.body)
	}

	// 400 with a Dutch text.
	for _, c := range []struct{ body, text string }{
		{`{"transactionId":` + id(incoming) + `,"links":[]}`, "Kies 1 tot 20 delen."},
		{`{"transactionId":` + id(incoming) + `,"links":[{"shareId":` + id(share) + `,"amount":0}]}`, "Elk bedrag is meer dan 0."},
		{`{"transactionId":` + id(tx) + `,"links":[{"shareId":` + id(share) + `,"amount":100}]}`, "Alleen een ontvangst kan een terugbetaling zijn."},
		{`{"transactionId":` + id(incoming) + `,"links":[{"shareId":` + id(share) + `,"amount":100}],"auto":true}`, "De gegevens kloppen niet."},
	} {
		if msg := expectError(t, p.bert("POST", "/api/receivable-links", c.body), 400, "invalid"); msg != c.text {
			t.Errorf("%s: %q, want %q", c.body, msg, c.text)
		}
	}

	// "Nee" (a rejection, 204) hides the pair; a missing share or row is a 404.
	other := p.addRow(1, "Anna nog eens", 800, "booked", nil, nil)
	if r := p.bert("POST", "/api/receivable-rejections", recvRejectBody(id(other), id(share))); r.status != 204 || r.body != "" {
		t.Errorf("reject: %d %q", r.status, r.body)
	}
	if n := p.count(`SELECT COUNT(*) FROM receivable_rejections WHERE share_id = ? AND transaction_id = ?`, share, other); n != 1 {
		t.Errorf("%d rejections stored", n)
	}
	if msg := expectError(t, p.bert("POST", "/api/receivable-rejections", recvRejectBody(id(other), "999999")), 404, "not_found"); msg != msgRepaymentNotFound {
		t.Errorf("reject a missing share: %q", msg)
	}
	if msg := expectError(t, p.bert("POST", "/api/receivable-rejections", `{"transactionId":1}`), 404, "not_found"); msg != msgRepaymentNotFound {
		t.Errorf("reject without a share: %q", msg)
	}
	if msg := expectError(t, p.bert("POST", "/api/receivable-rejections", `{"transactionId":1,"shareId":1,"x":1}`), 400, "invalid"); msg != "De gegevens kloppen niet." {
		t.Errorf("reject, unknown field: %q", msg)
	}

	// Unlink: the answer is the receivable, the pair is rejected for good, a second try is a missing link.
	un := decode[ledger.Receivable](t, p.bert("DELETE", "/api/receivable-links/"+id(link), "").body)
	if un.Linked != 0 || un.Outstanding != 1000 || len(un.Shares[0].Links) != 0 {
		t.Errorf("unlinked: %+v", un)
	}
	if n := p.count(`SELECT COUNT(*) FROM receivable_rejections WHERE share_id = ? AND transaction_id = ?`, share, incoming); n != 1 {
		t.Errorf("unlinking stores a rejection: %d", n)
	}
	if pr := find(p.bert("GET", "/api/receivables", "")); pr != nil {
		t.Errorf("a rejected pair is proposed again: %+v", pr)
	}
	if msg := expectError(t, p.bert("DELETE", "/api/receivable-links/"+id(link), ""), 404, "not_found"); msg != msgReceivableLinkMissing {
		t.Errorf("unlink twice: %q", msg)
	}

	// Another user's rows and shares are missing ones (404, the same body); a read-only member gets 403.
	link = decode[struct {
		Receivables []ledger.Receivable `json:"receivables"`
	}](t, p.bert("POST", "/api/receivable-links", recvLinkBody(id(incoming), id(share))).body).Receivables[0].Shares[0].Links[0].ID
	for _, c := range []struct{ method, path, body, missingPath, missingBody string }{
		{"GET", recvSharePath(id(share), "/candidates"), "", recvSharePath("999999", "/candidates"), ""},
		{"POST", "/api/receivable-links", recvLinkBody(id(incoming), id(share)), "/api/receivable-links", recvLinkBody("999999", "999999")},
		{"POST", "/api/receivable-rejections", recvRejectBody(id(incoming), id(share)), "/api/receivable-rejections", recvRejectBody("999999", "999999")},
		{"DELETE", "/api/receivable-links/" + id(link), "", "/api/receivable-links/999999", ""},
	} {
		r := p.partner(c.method, c.path, c.body)
		m := p.partner(c.method, c.missingPath, c.missingBody)
		if r.status != 404 || r.body != m.body {
			t.Errorf("Partner %s %s: %d %s, as missing ids %d %s", c.method, c.path, r.status, r.body, m.status, m.body)
		}
	}
	bertReadsShared(p)
	chris := p.person(p.partner, 4, "Chris")
	sharedShare := p.advance(p.partner, p.addRow(4, "Gedeeld voorschot", -3000, "booked", nil, nil), chris.ID, 500).Shares[0].ID
	sharedIn := p.addRow(4, "Chris Proef", 700, "booked", nil, nil)
	if r := p.bert("GET", recvSharePath(id(sharedShare), "/candidates"), ""); r.status != 200 || !strings.Contains(r.body, `"Chris Proef"`) {
		t.Errorf("a read-only member reads the candidates: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("POST", "/api/receivable-links", recvLinkBody(id(sharedIn), id(sharedShare))), http.StatusForbidden, "forbidden")
	expectError(t, p.bert("POST", "/api/receivable-rejections", recvRejectBody(id(sharedIn), id(sharedShare))), http.StatusForbidden, "forbidden")
	if r := p.partner("POST", "/api/receivable-links", recvLinkBody(id(sharedIn), id(sharedShare))); r.status != 200 {
		t.Fatalf("Partner links: %d %s", r.status, r.body)
	}
	chrisLink := p.count(`SELECT id FROM receivable_links WHERE share_id = ?`, sharedShare)
	expectError(t, p.bert("DELETE", "/api/receivable-links/"+id(int64(chrisLink)), ""), http.StatusForbidden, "forbidden")
	if n := p.count(`SELECT COUNT(*) FROM receivable_links WHERE share_id = ?`, sharedShare); n != 1 {
		t.Errorf("a read-only member changed the links: %d", n)
	}
}

// The export part receivables (docs/api.md "Export"): people, receivables with their shares, and the links flat; sender
// IBANs masked in both formats; nothing of another user.
func TestReceivableExport(t *testing.T) {
	p := newPair(t)
	anna := p.person(p.bert, 1, "Anna")
	tx := p.addRow(1, "Voorschot Proef", -5000, "booked", nil, nil)
	share := p.advance(p.bert, tx, anna.ID, 1000).Shares[0].ID
	incoming := p.addRow(1, "Anna Proef", 400, "booked", nil, nil)
	if r := p.bert("POST", "/api/receivable-links", `{"transactionId":`+id(incoming)+`,"links":[{"shareId":`+id(share)+`,"amount":400}]}`); r.status != 200 {
		t.Fatalf("link: %d %s", r.status, r.body)
	}
	p.exec(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, 'BE12000000007215', ?)`, anna.ID)
	bram := p.person(p.partner, 5, "Partnervriend")
	p.advance(p.partner, p.addRow(5, "Partnervoorschot", -900, "booked", nil, nil), bram.ID, 300)

	js := p.bert("GET", "/api/export?format=json&parts=receivables", "")
	if js.status != 200 {
		t.Fatalf("export: %d %s", js.status, js.body)
	}
	out := decode[map[string]any](t, js.body)
	if len(out) != 4 || out["exportedAt"] == nil { // the three arrays and the time
		t.Errorf("keys of the receivables part: %v", out)
	}
	people := decode[[]map[string]any](t, jsonBody(out["receivablePeople"]))
	if len(people) != 1 || people[0]["name"] != "Anna" || !strings.Contains(jsonBody(people[0]["senders"]), "BE12 •••• •••• 7215") {
		t.Errorf("receivablePeople: %v", people)
	}
	recv := decode[[]map[string]any](t, jsonBody(out["receivables"]))
	if len(recv) != 1 || recv[0]["owed"] != float64(1000) || recv[0]["linked"] != float64(400) || recv[0]["outstanding"] != float64(600) || recv[0]["shares"] == nil {
		t.Errorf("receivables: %v", recv)
	}
	links := decode[[]map[string]any](t, jsonBody(out["receivableLinks"]))
	if len(links) != 1 || links[0]["person"] != "Anna" || links[0]["amount"] != float64(400) || links[0]["source"] != "manual" ||
		links[0]["transactionId"] != float64(incoming) || links[0]["anchorTransactionId"] != float64(tx) || links[0]["shareId"] != float64(share) || links[0]["bookingDate"] != "2026-11-16" {
		t.Errorf("receivableLinks: %v", links)
	}
	if strings.Contains(js.body, "BE12000000007215") || strings.Contains(js.body, "Partnervriend") || strings.Contains(js.body, "Partnervoorschot") {
		t.Errorf("a full IBAN, or another user's data, in the export: %s", js.body)
	}

	files := unzip(t, p.bert("GET", "/api/export?format=csv&parts=receivables", "").body)
	if len(files) != 3 {
		t.Fatalf("csv files: %v", files)
	}
	if f := files["receivablePeople.csv"]; !strings.Contains(f, "BE12 •••• •••• 7215") || strings.Contains(f, "BE12000000007215") || !strings.Contains(f, "id;accountId;name;phone;email;senders;shares") {
		t.Errorf("receivablePeople.csv: %s", f)
	}
	if f := files["receivables.csv"]; !strings.Contains(f, ";Voorschot Proef;-5000;custom;") || !strings.Contains(f, "Anna") {
		t.Errorf("receivables.csv: %s", f)
	}
	if f := files["receivableLinks.csv"]; !strings.Contains(f, ";Anna;") || !strings.Contains(f, ";400;manual") || !strings.HasPrefix(f, "\xEF\xBB\xBFid;receivableId;anchorTransactionId;") {
		t.Errorf("receivableLinks.csv: %s", f)
	}
	for name, f := range files {
		if strings.Contains(f, "Partnervriend") || strings.Contains(f, "Partnervoorschot") {
			t.Errorf("%s holds Partner's data", name)
		}
	}
	// The part is in the default export, and the transactions file carries the new columns.
	all := unzip(t, p.bert("GET", "/api/export?format=csv", "").body)
	if _, ok := all["receivableLinks.csv"]; !ok || len(all) != 12 {
		t.Errorf("the default export has %d files", len(all))
	}
	if head := strings.SplitN(all["transactions.csv"], "\r\n", 2)[0]; !strings.HasSuffix(head, ";contribution;receivable;repayment;hasReceipt") {
		t.Errorf("transactions.csv header: %s", head)
	}
	if f := all["transactions.csv"]; !strings.Contains(f, `"{""owed"":1000,""ownExpense"":4000,""outstanding"":600}"`) || !strings.Contains(f, `"{""linked"":400,""people"":[""Anna""]}"`) {
		t.Errorf("transactions.csv lacks the receivable and repayment cells: %s", all["transactions.csv"])
	}

	// Another user's export lists none of it; a user without receivables gets header-only files.
	if r := p.partner("GET", "/api/export?format=json&parts=receivables", ""); strings.Contains(r.body, "Anna") || !strings.Contains(r.body, "Partnervriend") {
		t.Errorf("Partner's export: %s", r.body)
	}
}

// The payment IBAN (the repayment message): the one route with a full IBAN, for an editor of the account only.
func TestPaymentIBANRoute(t *testing.T) {
	p := newPair(t)
	p.exec(`UPDATE accounts SET iban = 'be68 5390 0754 7034' WHERE id = 1`)
	p.exec(`UPDATE accounts SET iban = 'BE71096123456769' WHERE id = 4`)
	path := func(account string) string { return "/api/accounts/" + account + "/payment-iban" }

	r := p.bert("GET", path("1"), "")
	if r.status != 200 || r.body != `{"iban":"BE68 5390 0754 7034"}`+"\n" || r.header.Get("Cache-Control") != "no-store" {
		t.Errorf("editor: %d %q, Cache-Control %q", r.status, r.body, r.header.Get("Cache-Control"))
	}
	bertReadsShared(p)
	if msg := expectError(t, p.bert("GET", path("4"), ""), 403, "forbidden"); msg != "Je mag deze rekening alleen bekijken." {
		t.Errorf("read-only member: %q", msg)
	}
	if r := p.partner("GET", path("4"), ""); r.status != 200 || !strings.Contains(r.body, `"BE71 0961 2345 6769"`) {
		t.Errorf("the manager: %d %s", r.status, r.body)
	}
	// Another user's account answers byte for byte as a missing one, without the IBAN.
	hidden, missing := p.partner("GET", path("1"), ""), p.partner("GET", path("999"), "")
	if hidden.status != 404 || hidden.body != missing.body || strings.Contains(hidden.body, "7034") {
		t.Errorf("another user's account: %d %s; missing: %d %s", hidden.status, hidden.body, missing.status, missing.body)
	}
	// Reserve (3) is Bert's manual account without an IBAN.
	if r := p.bert("GET", path("3"), ""); r.status != 200 || r.body != `{"iban":null}`+"\n" {
		t.Errorf("manual account without IBAN: %d %q", r.status, r.body)
	}
}

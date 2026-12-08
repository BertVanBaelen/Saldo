package server

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

func TestBudgetExtrasPreserveSchedules(t *testing.T) {
	p := newPair(t)
	put := func(path, body string) response {
		t.Helper()
		r := p.bert("PUT", path, body)
		if r.status != http.StatusOK {
			t.Fatalf("%s: %d %s", path, r.status, r.body)
		}
		return r
	}
	extra := func(month string, amount int64) response {
		t.Helper()
		return put("/api/planning/budget-extras", fmt.Sprintf(`{"accountId":1,"categoryId":2,"month":%q,"amount":%d}`, month, amount))
	}
	put("/api/planning/budgets", `{"accountId":1,"categoryId":2,"fromMonth":"2026-11","amount":30000}`)
	put("/api/planning/budgets", `{"accountId":1,"categoryId":2,"fromMonth":"2027-01","amount":35000}`)
	before := p.bert("GET", "/api/planning/budgets", "")
	extra("2026-12", 20000)
	extra("2027-01", 1000)
	extra("2026-12", 15000)
	equalJSON(t, extra("2026-12", 20000).body, `{"extras":[
		{"accountId":1,"categoryId":2,"month":"2026-12","amount":20000},
		{"accountId":1,"categoryId":2,"month":"2027-01","amount":1000}]}`)
	after := decode[map[string]json.RawMessage](t, p.bert("GET", "/api/planning/budgets", "").body)
	equalJSON(t, string(after["budgets"]), string(decode[map[string]json.RawMessage](t, before.body)["budgets"]))
	partner := decode[map[string]json.RawMessage](t, p.partner("GET", "/api/planning/budgets", "").body)
	equalJSON(t, string(partner["extras"]), `[]`)
	put("/api/planning/budgets", `{"accountId":1,"categoryId":2,"fromMonth":"2026-11","amount":40000}`)
	if got := p.count(`SELECT COUNT(*) FROM budget_extras WHERE account_id = 1 AND category_id = 2`); got != 2 {
		t.Fatalf("permanent edit removed extras: %d", got)
	}
	equalJSON(t, extra("2026-12", 0).body, `{"extras":[{"accountId":1,"categoryId":2,"month":"2027-01","amount":1000}]}`)
	extra("2026-12", 0)
}

func TestBudgetExtrasValidation(t *testing.T) {
	p := newPair(t)
	const path = "/api/planning/budget-extras"
	for _, body := range []string{
		`{"accountId":1,"categoryId":2,"month":"2026-12"}`,
		`{"accountId":1,"categoryId":2,"month":"2026-12","amount":null}`,
		`{"accountId":1,"categoryId":2,"month":"2026-12","amount":-1}`,
		`{"accountId":1,"categoryId":2,"month":"2026-12","amount":1.5}`,
		`{"accountId":1,"categoryId":2,"month":"2026-12","amount":100000001}`,
		`{"accountId":1,"categoryId":2,"month":"2026-10","amount":1}`,
		`{"accountId":1,"categoryId":2,"month":"2028-12","amount":1}`,
		`{"accountId":1,"categoryId":2,"month":"2026-13","amount":1}`,
		`{"accountId":1,"categoryId":11,"month":"2026-12","amount":1}`,
		`{"accountId":1,"categoryId":26,"month":"2026-12","amount":1}`,
		`{"accountId":2,"categoryId":2,"month":"2026-12","amount":1}`,
	} {
		expectError(t, p.bert("PUT", path, body), http.StatusBadRequest, "invalid")
	}
	const body = `{"accountId":1,"categoryId":2,"month":"2026-12","amount":20000}`
	expectError(t, p.partner("PUT", path, body), http.StatusNotFound, "not_found")
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	expectError(t, p.partner("PUT", path, strings.Replace(body, `"accountId":1`, `"accountId":4`, 1)), http.StatusForbidden, "forbidden")
	p.exec(`INSERT INTO budgets (account_id, category_id, from_month, monthly_amount) VALUES (1, 2, '2026-12', 99990000)`)
	expectError(t, p.bert("PUT", path, body), http.StatusBadRequest, "invalid")
	if r := p.bert("PUT", path, strings.Replace(body, "20000", "10000", 1)); r.status != 200 {
		t.Fatalf("at maximum: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("PUT", "/api/planning/budgets", `{"accountId":1,"categoryId":2,"fromMonth":"2026-11","amount":100000000}`), http.StatusBadRequest, "invalid")
	if p.count(`SELECT COUNT(*) FROM budgets WHERE account_id = 1 AND category_id = 2 AND from_month = '2026-12' AND monthly_amount = 99990000`) != 1 {
		t.Error("rejected permanent edit changed future base")
	}
	if r := p.bert("PUT", path, `{"accountId":1,"categoryId":2,"month":"2028-11","amount":10000}`); r.status != 200 {
		t.Fatalf("24 month boundary: %d %s", r.status, r.body)
	}
}

func TestBudgetExtrasCategoryLifecycle(t *testing.T) {
	p := newPair(t)
	for _, cat := range []int{5, 6} {
		r := p.bert("PUT", "/api/planning/budget-extras", fmt.Sprintf(`{"accountId":1,"categoryId":%d,"month":"2026-12","amount":1000}`, cat))
		if r.status != 200 {
			t.Fatalf("extra: %d %s", r.status, r.body)
		}
	}
	if r := p.bert("PATCH", "/api/categories/6", `{"archived":true}`); r.status != 200 {
		t.Fatalf("archive: %d %s", r.status, r.body)
	}
	if r := p.bert("PUT", "/api/planning/budget-extras", `{"accountId":1,"categoryId":6,"month":"2026-12","amount":2000}`); r.status != 400 {
		t.Errorf("archived category accepted extra: %d", r.status)
	}
	if p.count(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 6`) != 1 {
		t.Error("archive deleted the extra")
	}
	if r := p.bert("PATCH", "/api/categories/6", `{"archived":false}`); r.status != 200 {
		t.Fatalf("restore: %d %s", r.status, r.body)
	}
	if r := p.bert("POST", "/api/categories/6/merge", `{"into":5}`); r.status != 200 {
		t.Fatalf("merge: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 5 AND amount = 2000`) != 1 ||
		p.count(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 6`) != 0 {
		t.Error("merge did not sum extras into target")
	}
	if r := p.bert("PATCH", "/api/categories/5", `{"saving":true}`); r.status != 200 {
		t.Fatalf("saving: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 5`) != 0 {
		t.Error("saving category kept monthly extras")
	}
}

func TestBudgetExtrasCategoryMoveAndDelete(t *testing.T) {
	for _, c := range []struct {
		name, method, path, body string
		archive                  bool
		want                     int
	}{
		{"top becomes sub", "PATCH", "/api/categories/6", `{"parentId":5}`, false, 2000},
		{"archived source discarded", "POST", "/api/categories/6/merge", `{"into":5}`, true, 1000},
		{"delete with target", "DELETE", "/api/categories/6?moveTo=5", "", false, 1000},
		{"becomes income", "PATCH", "/api/categories/6", `{"type":"income"}`, false, 1000},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := newPair(t)
			p.exec(`INSERT INTO budget_extras (account_id, category_id, month, amount) VALUES (1, 5, '2026-12', 1000), (1, 6, '2026-12', 1000)`)
			if c.archive {
				p.exec(`UPDATE categories SET archived_at = '2026-11-18T00:00:00Z' WHERE id = 6`)
			}
			r := p.bert(c.method, c.path, c.body)
			if r.status != 200 && r.status != 204 {
				t.Fatalf("category change: %d %s", r.status, r.body)
			}
			if p.count(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 6`) != 0 ||
				p.count(fmt.Sprintf(`SELECT COUNT(*) FROM budget_extras WHERE category_id = 5 AND amount = %d`, c.want)) != 1 {
				t.Error("category change lost, retained or revived the wrong extra")
			}
		})
	}
}

// Planned items without a day (0.8.1-9) on the demo seed, today 2026-11-18: a
// POST or PATCH carries a date or a month, never both; a dayless item answers
// date null, month and wholeMonth true; wholeMonth itself is never a request
// field. The demo holds 4 planned items, so the first new one has id 5.
func TestPlannedWithoutDayRoutes(t *testing.T) {
	p := newPair(t)
	const (
		path  = "/api/planning/planned"
		item  = `{"accountId":1,"amount":-150000,"description":"Dakwerken"` // the body continues with a date or a month
		month = "Kies een maand vanaf deze maand."
	)
	wire := func(id int64, date, month string, whole bool) string {
		return fmt.Sprintf(`{"id":%d,"accountId":1,"date":%s,"month":%q,"wholeMonth":%t,"amount":-150000,"description":"Dakwerken"}`, id, date, month, whole)
	}
	for _, c := range []struct{ name, body, message string }{
		{"month in the past", item + `,"month":"2026-10"}`, month},
		{"month too far ahead", item + `,"month":"2028-12"}`, "Kies een maand binnen 24 maanden."},
		{"month that is no month", item + `,"month":"juli"}`, "Kies een maand als JJJJ-MM."},
		{"date and month", item + `,"date":"2026-12-24","month":"2026-12"}`, "Kies een dag of alleen een maand."},
		{"neither", item + `}`, "Kies een datum vanaf vandaag."},
		{"wholeMonth is output only", item + `,"month":"2026-12","wholeMonth":true}`, "De gegevens kloppen niet."},
	} {
		if msg := expectError(t, p.bert("POST", path, c.body), http.StatusBadRequest, "invalid"); msg != c.message {
			t.Errorf("%s: %q, want %q", c.name, msg, c.message)
		}
	}

	// A dayless item: date null, month set, wholeMonth true; the running month is allowed.
	r := p.bert("POST", path, item+`,"month":"2027-07"}`)
	if r.status != http.StatusCreated {
		t.Fatalf("create dayless: %d %s", r.status, r.body)
	}
	equalJSON(t, r.body, wire(5, "null", "2027-07", true))
	if n := p.count(`SELECT COUNT(*) FROM planned_items WHERE id = 5 AND date = '2027-07-01' AND whole_month = 1`); n != 1 {
		t.Error("a dayless item is not stored as the month's 1st with whole_month = 1")
	}
	if r := p.bert("POST", path, `{"accountId":1,"month":"2026-11","amount":-1,"description":"deze maand"}`); r.status != http.StatusCreated {
		t.Errorf("running month: %d %s", r.status, r.body)
	}
	found := false
	for _, it := range decode[map[string][]map[string]any](t, p.bert("GET", path, "").body)["planned"] {
		if it["description"] == "Dakwerken" {
			found = true
			if date, ok := it["date"]; !ok || date != nil || it["month"] != "2027-07" || it["wholeMonth"] != true {
				t.Errorf("listed dayless item: %v", it)
			}
		} else if it["month"] == nil || (it["date"] == nil) != (it["wholeMonth"] == true) { // a date exactly when not wholeMonth
			t.Errorf("listed item: %v", it)
		}
	}
	if !found {
		t.Error("the dayless item is not listed")
	}

	// A dated item switches to a month and back; the answers follow.
	r = p.bert("POST", path, `{"accountId":1,"date":"2026-12-24","amount":-150000,"description":"Dakwerken"}`)
	if r.status != http.StatusCreated {
		t.Fatalf("create dated: %d %s", r.status, r.body)
	}
	id := decode[ledger.Planned](t, r.body).ID
	equalJSON(t, r.body, wire(id, `"2026-12-24"`, "2026-12", false))
	one := fmt.Sprintf("%s/%d", path, id)
	r = p.bert("PATCH", one, `{"month":"2026-12"}`)
	if r.status != http.StatusOK {
		t.Fatalf("patch date to month: %d %s", r.status, r.body)
	}
	equalJSON(t, r.body, wire(id, "null", "2026-12", true))
	r = p.bert("PATCH", one, `{"date":"2026-12-25"}`)
	if r.status != http.StatusOK {
		t.Fatalf("patch month to date: %d %s", r.status, r.body)
	}
	equalJSON(t, r.body, wire(id, `"2026-12-25"`, "2026-12", false))
	if msg := expectError(t, p.bert("PATCH", one, `{"date":"2026-12-25","month":"2026-12"}`), http.StatusBadRequest, "invalid"); msg != "Kies een dag of alleen een maand." {
		t.Errorf("patch both: %q", msg)
	}
	if msg := expectError(t, p.bert("PATCH", one, `{"month":"2026-10"}`), http.StatusBadRequest, "invalid"); msg != month {
		t.Errorf("patch to a past month: %q", msg)
	}
	expectError(t, p.partner("PATCH", one, `{"month":"2026-12"}`), http.StatusNotFound, "not_found")
}

// The category of a recurring item on the wire (0.9.1-3) on the demo seed, today 2026-11-18: the list also answers
// suggestedCategoryId (output only, account-level, from the item's matched payments, null for everything else); POST and
// PATCH answer the bare item and refuse the field. Demo category ids: Wonen 1, Abonnementen 5, Overig 6, Huur 11, Sparen 26.
// The rules and the lifecycle themselves are tested in ledger.
func TestPlanningItemCategoryRoutes(t *testing.T) {
	p := newPair(t)
	suggestions := func(r response) map[string]string { // description -> the raw suggestedCategoryId ("" when the key is missing)
		t.Helper()
		if r.status != http.StatusOK {
			t.Fatalf("list: %d %s", r.status, r.body)
		}
		out := map[string]string{}
		for _, it := range decode[map[string][]struct {
			Description         string
			SuggestedCategoryID json.RawMessage `json:"suggestedCategoryId"`
		}](t, r.body)["items"] {
			out[it.Description] = string(it.SuggestedCategoryID)
		}
		return out
	}
	const list = "/api/planning/items"

	// The demo's suggestions: every item carries the key; Familiale verzekering has no counterparty and no payment of
	// exactly its amount, the saving order's rows are uncategorised transfers.
	want := map[string]string{"Huur": "1", "Netflix": "5", "Spotify": "5", "Energie": "1", "Internet en tv": "5",
		"Familiale verzekering": "null", "Salaris": "null", "Naar gedeelde rekening": "null", "Naar spaarrekening": "null",
		"Bijdrage Bert": "null", "Bijdrage Partner": "null"}
	if got := suggestions(p.bert("GET", list+"?scope=alles", "")); !maps.Equal(got, want) {
		t.Errorf("Bert's suggestions: %v, want %v", got, want)
	}
	// Account-level: the shared account's items are byte-identical for both members.
	if bert, partner := p.bert("GET", list+"?scope=gedeeld", ""), p.partner("GET", list, ""); bert.body != partner.body {
		t.Errorf("shared items differ between members: %s | %s", bert.body, partner.body)
	}

	// POST and PATCH answer the bare item with its own category; the suggestion stays what the payments say.
	r := p.bert("PATCH", list+"/2", `{"categoryId":11}`)
	if r.status != http.StatusOK || !strings.Contains(r.body, `"categoryId":11`) || strings.Contains(r.body, "suggestedCategoryId") {
		t.Errorf("patch categoryId: %d %s", r.status, r.body)
	}
	r = p.bert("POST", list, `{"accountId":1,"description":"Gas","counterparty":"Eneco","amount":-5000,"frequency":"monthly","day":5,"kind":"expense","categoryId":6}`)
	if r.status != http.StatusCreated || !strings.Contains(r.body, `"categoryId":6`) || strings.Contains(r.body, "suggestedCategoryId") {
		t.Errorf("post categoryId: %d %s", r.status, r.body)
	}
	if got := suggestions(p.bert("GET", list, "")); got["Huur"] != "1" || got["Gas"] != "null" {
		t.Errorf("after the writes: Huur %s, Gas %s", got["Huur"], got["Gas"])
	}
	for _, it := range decode[map[string][]ledger.Item](t, p.bert("GET", list, "").body)["items"] {
		if it.ID == 2 && (it.CategoryID == nil || *it.CategoryID != 11) {
			t.Errorf("the list shows Huur's category %v, want 11", it.CategoryID)
		}
	}
	if msg := expectError(t, p.bert("PATCH", list+"/2", `{"categoryId":26}`), http.StatusBadRequest, "invalid"); msg != "Kies een uitgavencategorie die niet als gespaard telt." {
		t.Errorf("saving category on an expense item: %q", msg)
	}

	// suggestedCategoryId is output only: a request carrying it is refused like any unknown field.
	for _, c := range []struct{ method, path, body string }{
		{"PATCH", list + "/2", `{"suggestedCategoryId":1}`},
		{"POST", list, `{"accountId":1,"description":"x","amount":-1,"frequency":"monthly","day":1,"kind":"expense","suggestedCategoryId":1}`},
	} {
		if msg := expectError(t, p.bert(c.method, c.path, c.body), http.StatusBadRequest, "invalid"); msg != "De gegevens kloppen niet." {
			t.Errorf("%s with suggestedCategoryId: %q", c.method, msg)
		}
	}

	// An account without a balance has no forecast facts: the list still answers, every suggestion null.
	p.exec(`DELETE FROM balance_snapshots WHERE account_id = 4`)
	for _, k := range []string{"Energie", "Internet en tv"} {
		if got := suggestions(p.partner("GET", list, "")); got[k] != "null" {
			t.Errorf("%s without a balance: %q, want null", k, got[k])
		}
	}
}

// The planning routes (0.8-1) on the demo seed: Bert holds 7 items on the
// Zichtrekening (1) and manages the Gedeelde rekening (4) with its 4 items;
// the budgets are 3 + 1 and the planned items 4 (all on 1); Partner holds 4
// and her own account 5, which has none. The rules themselves are tested in
// ledger (TestRecurringItemCRUD, TestBudgets, TestPlannedItems).
func TestPlanningRoutes(t *testing.T) {
	p := newPair(t)
	const (
		gas    = `{"accountId":1,"description":"Gas","counterparty":"Eneco","amount":-5000,"frequency":"monthly","day":5,"kind":"expense"}`
		budget = `{"accountId":4,"categoryId":6,"fromMonth":"2026-12","amount":20000}`
		diner  = `{"accountId":4,"date":"2026-12-24","amount":-4000,"description":"Kerstdiner"}`
	)
	listed := func(r response, key string) int {
		t.Helper()
		if r.status != http.StatusOK {
			t.Fatalf("list: %d %s", r.status, r.body)
		}
		return len(decode[map[string][]map[string]any](t, r.body)[key])
	}

	// Lists: per scope and viewer; an unknown scope is 400.
	for _, c := range []struct {
		path        string
		key         string
		bert, other int
	}{
		{"/api/planning/items", "items", 11, 4}, {"/api/planning/items?scope=persoonlijk", "items", 7, 0}, {"/api/planning/items?scope=gedeeld", "items", 4, 4},
		{"/api/planning/budgets", "budgets", 4, 1}, {"/api/planning/budgets?scope=gedeeld", "budgets", 1, 1},
		{"/api/planning/planned", "planned", 4, 0}, {"/api/planning/planned?scope=persoonlijk", "planned", 4, 0},
	} {
		if n := listed(p.bert("GET", c.path, ""), c.key); n != c.bert {
			t.Errorf("Bert %s: %d, want %d", c.path, n, c.bert)
		}
		if n := listed(p.partner("GET", c.path, ""), c.key); n != c.other {
			t.Errorf("Partner %s: %d, want %d", c.path, n, c.other)
		}
	}
	if msg := expectError(t, p.bert("GET", "/api/planning/items?scope=iedereen", ""), http.StatusBadRequest, "invalid"); msg != "Kies alles, persoonlijk of gedeeld." {
		t.Errorf("scope: %q", msg)
	}
	equalJSON(t, p.bert("GET", "/api/planning/items?scope=gedeeld", "").body, `{"items": [
		{"id": 8, "accountId": 4, "description": "Bijdrage Bert", "counterparty": "Bert", "amount": 45000, "amountRule": "fixed", "frequency": "monthly", "day": 1, "month": null, "endDate": null, "kind": "contribution", "state": "confirmed", "categoryId": null, "suggestedCategoryId": null},
		{"id": 9, "accountId": 4, "description": "Bijdrage Partner", "counterparty": "Partner", "amount": 45000, "amountRule": "fixed", "frequency": "monthly", "day": 1, "month": null, "endDate": null, "kind": "contribution", "state": "confirmed", "categoryId": null, "suggestedCategoryId": null},
		{"id": 10, "accountId": 4, "description": "Energie", "counterparty": "Luminus", "amount": -14500, "amountRule": "fixed", "frequency": "monthly", "day": 3, "month": null, "endDate": null, "kind": "expense", "state": "confirmed", "categoryId": null, "suggestedCategoryId": 1},
		{"id": 11, "accountId": 4, "description": "Internet en tv", "counterparty": "Proximus", "amount": -4298, "amountRule": "fixed", "frequency": "monthly", "day": 9, "month": null, "endDate": null, "kind": "expense", "state": "confirmed", "categoryId": null, "suggestedCategoryId": 5}]}`)
	if b := p.bert("GET", "/api/planning/budgets?scope=gedeeld", "").body; !strings.Contains(b, `"amount":55000`) || !strings.Contains(b, `"fromMonth":"2026-11"`) {
		t.Errorf("shared budget: %s", b)
	}

	// Writes: 201 and 204, the answers, the not-found of a hidden account or item, 403 on Lezen.
	r := p.bert("POST", "/api/planning/items", gas)
	if r.status != http.StatusCreated || strings.Contains(strings.ToLower(r.body), "iban") {
		t.Fatalf("create item: %d %s", r.status, r.body)
	}
	if item := decode[ledger.Item](t, r.body); item.ID != 12 || item.AccountID != 1 || item.State != "confirmed" || item.AmountRule != "fixed" {
		t.Errorf("created item: %+v", item)
	}
	const path = "/api/planning/items/12"
	if r := p.bert("PATCH", path, `{"amount":-5500,"endDate":"2027-06-30"}`); r.status != http.StatusOK || !strings.Contains(r.body, `"amount":-5500`) || !strings.Contains(r.body, `"endDate":"2027-06-30"`) {
		t.Errorf("patch item: %d %s", r.status, r.body)
	}
	expectError(t, p.partner("PATCH", path, `{"amount":-1}`), http.StatusNotFound, "not_found")
	expectError(t, p.partner("DELETE", path, ""), http.StatusNotFound, "not_found")
	expectError(t, p.partner("POST", "/api/planning/items", gas), http.StatusNotFound, "not_found")
	if msg := expectError(t, p.bert("PATCH", path, `{"accountId":4}`), http.StatusBadRequest, "invalid"); msg != "De gegevens kloppen niet." {
		t.Errorf("patch with accountId: %q", msg)
	}
	if msg := expectError(t, p.bert("PATCH", path, `{"kind":"contribution"}`), http.StatusBadRequest, "invalid"); msg != "Een bijdrage hoort bij een gedeelde rekening." {
		t.Errorf("contribution on a personal account: %q", msg)
	}
	expectError(t, p.bert("POST", "/api/planning/items", ""), http.StatusUnsupportedMediaType, "unsupported_media_type")
	if r := p.bert("DELETE", path, ""); r.status != http.StatusNoContent || r.body != "" {
		t.Errorf("delete item: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("DELETE", path, ""), http.StatusNotFound, "not_found")
	expectError(t, p.bert("DELETE", "/api/planning/items/abc", ""), http.StatusNotFound, "not_found")

	if r := p.partner("PUT", "/api/planning/budgets", budget); r.status != http.StatusOK || !strings.Contains(r.body, `{"budgets":[{"id":`) || !strings.Contains(r.body, `"fromMonth":"2026-12","amount":20000`) {
		t.Errorf("put budget: %d %s", r.status, r.body)
	}
	if msg := expectError(t, p.bert("PUT", "/api/planning/budgets", `{"accountId":1,"categoryId":26,"fromMonth":"2026-12","amount":1}`), http.StatusBadRequest, "invalid"); msg != "Voor een spaarcategorie stel je geen budget in." {
		t.Errorf("saving category: %q", msg)
	}
	expectError(t, p.bert("PUT", "/api/planning/budgets", `{"accountId":5,"categoryId":6,"fromMonth":"2026-12","amount":1}`), http.StatusNotFound, "not_found")

	r = p.partner("POST", "/api/planning/planned", diner)
	if planned := decode[ledger.Planned](t, r.body); r.status != http.StatusCreated || planned.ID != 5 || planned.Description != "Kerstdiner" {
		t.Fatalf("create planned: %d %s", r.status, r.body)
	}
	if n := p.count(`SELECT COUNT(*) FROM planned_items WHERE id = 5 AND created_by = 2`); n != 1 {
		t.Error("created_by is not Partner")
	}
	if r := p.bert("PATCH", "/api/planning/planned/5", `{"date":"2026-12-25"}`); r.status != http.StatusOK || !strings.Contains(r.body, `"date":"2026-12-25"`) {
		t.Errorf("patch planned: %d %s", r.status, r.body)
	}
	if msg := expectError(t, p.bert("POST", "/api/planning/planned", `{"accountId":1,"date":"2026-11-17","amount":-1,"description":"x"}`), http.StatusBadRequest, "invalid"); msg != "Kies een datum vanaf vandaag." {
		t.Errorf("past date: %q", msg)
	}
	expectError(t, p.partner("PATCH", "/api/planning/planned/1", `{"amount":-1}`), http.StatusNotFound, "not_found")
	if r := p.bert("DELETE", "/api/planning/planned/5", ""); r.status != http.StatusNoContent {
		t.Errorf("delete planned: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("DELETE", "/api/planning/planned/5", ""), http.StatusNotFound, "not_found")

	// Lezen: reads stay open, every write is 403.
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	if n := listed(p.partner("GET", "/api/planning/items", ""), "items"); n != 4 {
		t.Errorf("Partner on Lezen reads %d items", n)
	}
	for _, c := range []struct{ method, path, body string }{
		{"POST", "/api/planning/items", `{"accountId":4,"description":"x","amount":-1,"frequency":"monthly","day":1,"kind":"expense"}`},
		{"PATCH", "/api/planning/items/10", `{"amount":-1}`}, {"DELETE", "/api/planning/items/10", ""},
		{"PUT", "/api/planning/budgets", budget}, {"POST", "/api/planning/planned", diner},
	} {
		expectError(t, p.partner(c.method, c.path, c.body), http.StatusForbidden, "forbidden")
	}
}

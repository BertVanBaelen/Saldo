package server

import (
	"context"
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/bank"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
	"github.com/BertVanBaelen/Saldo/server/internal/demo"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// pair is the demo database seen by Bert and by Partner.
type pair struct {
	t               *testing.T
	db              *sql.DB
	bertH, partnerH http.Handler
}

func newPair(t *testing.T) *pair {
	t.Helper()
	h, d := demoServer(t)
	return &pair{t: t, db: d, bertH: h, partnerH: New(Options{DB: d, Version: "test", Demo: true, Clock: demoClock,
		Viewer: func(*http.Request) (int64, bool) { return demo.Partner, true }})}
}

func (p *pair) bert(method, path, body string) response {
	p.t.Helper()
	return do(p.t, p.bertH, method, path, body)
}

func (p *pair) partner(method, path, body string) response {
	p.t.Helper()
	return do(p.t, p.partnerH, method, path, body)
}

func (p *pair) count(q string, args ...any) int {
	p.t.Helper()
	var n int
	if err := p.db.QueryRow(q, args...).Scan(&n); err != nil {
		p.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (p *pair) exec(q string, args ...any) {
	p.t.Helper()
	if _, err := p.db.Exec(q, args...); err != nil {
		p.t.Fatalf("%s: %v", q, err)
	}
}

func (p *pair) created(r response) ledger.TreeCategory {
	p.t.Helper()
	if r.status != http.StatusCreated {
		p.t.Fatalf("create: %d %s", r.status, r.body)
	}
	return decode[ledger.TreeCategory](p.t, r.body)
}

func TestCategoriesList(t *testing.T) {
	p := newPair(t)
	list := decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body)
	var order []string
	for _, c := range list {
		order = append(order, strconv.FormatInt(c.ID, 10))
	}
	want := "1 11 12 13 14 2 15 16 3 17 18 19 20 4 21 22 23 5 24 25 6 26 7 8 9 10" // 26: the demo's Sparen (0.8-0a)
	if got := strings.Join(order, " "); got != want {
		t.Fatalf("tree order %s, want %s", got, want)
	}
	if c := list[1]; c.Name != "Huur" || c.Type != "expense" || c.Colour != "c1" || c.ParentID == nil || *c.ParentID != 1 || c.Saving {
		t.Errorf("Huur: %+v", c)
	}
	if c := list[21]; c.Name != "Sparen" || c.Colour != "c9" || !c.Saving {
		t.Errorf("Sparen: %+v", c)
	}
	if c := list[22]; c.Name != "Salaris" || c.Type != "income" || c.Colour != "soft" || c.ParentID != nil || c.Saving {
		t.Errorf("Salaris: %+v", c)
	}
	// count: the viewer's own transactions only; a split row counts under
	// its parts' categories (0.4-3), not its own.
	shared := p.count(`SELECT MIN(id) FROM transactions WHERE account_id = 4 AND status = 'booked' AND category_id = 2`)
	amount := p.count(`SELECT amount FROM transactions WHERE id = ?`, shared)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 5, ?), (?, 5, ?), (?, 6, ?)`,
		shared, amount/2, shared, amount/4, shared, amount-amount/2-amount/4)
	for _, who := range []struct {
		h    func(string, string, string) response
		user int64
	}{{p.bert, demo.Bert}, {p.partner, demo.Partner}} {
		for _, c := range decode[[]ledger.TreeCategory](t, who.h("GET", "/api/categories", "").body) {
			want := p.count(`SELECT COUNT(*) FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?1
				WHERE t.category_id = ?2 AND t.id <> ?3`, who.user, c.ID, shared)
			if c.ID == 5 || c.ID == 6 {
				want++
			}
			if c.Count != want {
				t.Errorf("user %d, %s: count %d, want %d", who.user, c.Name, c.Count, want)
			}
		}
	}
	// Bert's personal salary (category 7) is not in Partner's count.
	bertSalary := p.count(`SELECT COUNT(*) FROM transactions WHERE account_id = 1 AND category_id = 7`)
	all := p.count(`SELECT COUNT(*) FROM transactions WHERE category_id = 7`)
	for _, c := range decode[[]ledger.TreeCategory](t, p.partner("GET", "/api/categories", "").body) {
		if c.ID == 7 && (bertSalary == 0 || c.Count != all-bertSalary) {
			t.Errorf("Partner's Salaris count %d, all %d, Bert's %d", c.Count, all, bertSalary)
		}
	}
}

func TestCategoryCreateAndUpdate(t *testing.T) {
	p := newPair(t)
	top := p.created(p.bert("POST", "/api/categories", `{"name":"  Eten   &  Drinken ","type":"expense"}`))
	if top.Name != "Eten & Drinken" || top.Colour != "c6" || top.ParentID != nil || top.Count != 0 {
		t.Errorf("top: %+v", top)
	}
	sub := p.created(p.partner("POST", "/api/categories", `{"name":"Energie, nutsvoorzieningen","parentId":1}`))
	if sub.Name != "Energie, nutsvoorzieningen" || sub.Type != "expense" || sub.Colour != "c1" || *sub.ParentID != 1 {
		t.Errorf("sub: %+v", sub)
	}
	if p.count(`SELECT sort_order FROM categories WHERE id = ?`, sub.ID) != 5 {
		t.Error("a new subcategory goes last under its parent")
	}
	inc := p.created(p.bert("POST", "/api/categories", `{"name":"Huurinkomsten","type":"income"}`))
	if inc.Colour != "soft" || inc.Type != "income" {
		t.Errorf("income: %+v", inc)
	}
	// The same name under another parent is fine; a name with "/" and quotes is data.
	p.created(p.bert("POST", "/api/categories", `{"name":"Huur","parentId":4}`))
	p.created(p.bert("POST", "/api/categories", `{"name":"Kleding / \"schoenen\"","parentId":2}`))

	id := func(c ledger.TreeCategory) string { return strconv.FormatInt(c.ID, 10) }
	bad := []struct{ method, path, body string }{
		{"POST", "/api/categories", `{"name":"huur","parentId":1}`},                  // duplicate, case-insensitive
		{"POST", "/api/categories", `{"name":"eten & drinken","type":"expense"}`},    // duplicate top
		{"POST", "/api/categories", `{"name":"x","parentId":11}`},                    // under a subcategory
		{"POST", "/api/categories", `{"name":"x","parentId":999}`},                   // unknown parent
		{"POST", "/api/categories", `{"name":"x","parentId":1,"colour":"c2"}`},       // colour on a sub
		{"POST", "/api/categories", `{"name":"x","parentId":1,"type":"income"}`},     // type on a sub
		{"POST", "/api/categories", `{"name":"x","type":"income","colour":"red"}`},   // not a colour
		{"POST", "/api/categories", `{"name":"x","type":"expense","colour":"soft"}`}, // not an expense colour
		{"POST", "/api/categories", `{"name":"x","type":"savings"}`},                 // no such type
		{"POST", "/api/categories", `{"name":"x"}`},                                  // no type
		{"POST", "/api/categories", `{"name":"   ","type":"expense"}`},               // empty
		{"POST", "/api/categories", `{"name":"` + strings.Repeat("é", 61) + `","type":"expense"}`},
		{"POST", "/api/categories", `{"name":"a\u0007b","type":"expense"}`},
		{"POST", "/api/categories", `{"name":"x","type":"expense","extra":1}`},
		{"PATCH", "/api/categories/1", `{"parentId":2}`},            // Wonen has subcategories
		{"PATCH", "/api/categories/1", `{"type":"income"}`},         // a type change with subcategories
		{"PATCH", "/api/categories/11", `{"type":"income"}`},        // a sub cannot change type alone
		{"PATCH", "/api/categories/11", `{"colour":"c3"}`},          // a sub takes its parent's colour
		{"PATCH", "/api/categories/11", `{"parentId":11}`},          // under itself
		{"PATCH", "/api/categories/11", `{"parentId":12}`},          // under a sub
		{"PATCH", "/api/categories/11", `{"name":"Energie"}`},       // a sibling's name
		{"PATCH", "/api/categories/7", `{"colour":"red"}`},          // not a colour
		{"PATCH", "/api/categories/" + id(top), `{"name":"Wonen"}`}, // a top's name
	}
	for _, c := range bad {
		expectError(t, p.bert(c.method, c.path, c.body), http.StatusBadRequest, "invalid")
	}
	for _, path := range []string{"/api/categories/999", "/api/categories/abc", "/api/categories/0"} {
		expectError(t, p.bert("PATCH", path, `{"name":"x"}`), http.StatusNotFound, "not_found")
	}

	patch := func(path, body string) ledger.TreeCategory {
		t.Helper()
		r := p.bert("PATCH", path, body)
		if r.status != http.StatusOK {
			t.Fatalf("PATCH %s %s: %d %s", path, body, r.status, r.body)
		}
		return decode[ledger.TreeCategory](t, r.body)
	}
	if c := patch("/api/categories/11", `{"name":"Huur, hypotheek"}`); c.Name != "Huur, hypotheek" || *c.ParentID != 1 {
		t.Errorf("rename: %+v", c)
	}
	// Recolouring a top recolours its subcategories.
	patch("/api/categories/1", `{"colour":"c3"}`)
	if p.count(`SELECT COUNT(*) FROM categories WHERE (id = 1 OR parent_id = 1) AND colour <> 'c3'`) != 0 {
		t.Error("the subcategories of Wonen kept their old colour")
	}
	// Moving a sub adopts the new parent's type and colour.
	if c := patch("/api/categories/12", `{"parentId":4}`); c.Colour != "c4" || *c.ParentID != 4 {
		t.Errorf("moved: %+v", c)
	}
	// A sub becomes an income top: green.
	if c := patch("/api/categories/13", `{"parentId":null,"type":"income"}`); c.ParentID != nil || c.Type != "income" || c.Colour != "soft" {
		t.Errorf("to an income top: %+v", c)
	}
	// An income top without subcategories becomes an expense one.
	if c := patch("/api/categories/"+id(inc), `{"type":"expense","colour":"c5"}`); c.Type != "expense" || c.Colour != "c5" {
		t.Errorf("retyped: %+v", c)
	}
	// Moving an income top under an expense top adopts expense.
	if c := patch("/api/categories/10", `{"parentId":6}`); c.Type != "expense" || c.Colour != "c6" {
		t.Errorf("income top moved under Overig: %+v", c)
	}
	// Everything still two levels, subs like their parents.
	if n := p.count(`SELECT COUNT(*) FROM categories c JOIN categories p ON p.id = c.parent_id
		WHERE p.parent_id IS NOT NULL OR c.type <> p.type OR c.colour <> p.colour`); n != 0 {
		t.Errorf("%d categories break the tree rules", n)
	}
}

// "Telt als gespaard" (0.8-0a) on the wire: a top expense category takes it,
// a subcategory shows its parent's, a sub or an income category refuses true.
func TestCategorySavingAPI(t *testing.T) {
	p := newPair(t)
	if c := p.created(p.partner("POST", "/api/categories", `{"name":"Pensioen","type":"expense","saving":true}`)); !c.Saving {
		t.Errorf("created saving: %+v", c)
	}
	r := p.bert("PATCH", "/api/categories/3", `{"saving":true}`)
	if c := decode[ledger.TreeCategory](t, r.body); r.status != http.StatusOK || !c.Saving {
		t.Fatalf("PATCH saving: %d %s", r.status, r.body)
	}
	for _, c := range decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body) {
		if want := c.ID == 3 || c.ID == 26 || c.Name == "Pensioen" || c.ParentID != nil && *c.ParentID == 3; c.Saving != want {
			t.Errorf("%s: saving %v, want %v", c.Name, c.Saving, want)
		}
	}
	if r := p.bert("PATCH", "/api/categories/17", `{"saving":false}`); r.status != http.StatusOK { // false is always fine
		t.Errorf("saving false on a sub: %d %s", r.status, r.body)
	}
	for _, c := range []struct{ method, path, body, message string }{
		{"POST", "/api/categories", `{"name":"x","parentId":3,"saving":true}`, "Een subcategorie telt mee via haar hoofdcategorie."},
		{"PATCH", "/api/categories/17", `{"saving":true}`, "Een subcategorie telt mee via haar hoofdcategorie."},
		{"POST", "/api/categories", `{"name":"x","type":"income","saving":true}`, "Een inkomstencategorie kan niet als gespaard tellen."},
		{"PATCH", "/api/categories/7", `{"saving":true}`, "Een inkomstencategorie kan niet als gespaard tellen."},
	} {
		if got := expectError(t, p.bert(c.method, c.path, c.body), http.StatusBadRequest, "invalid"); got != c.message {
			t.Errorf("%s %s %s: %q, want %q", c.method, c.path, c.body, got, c.message)
		}
	}
}

// Delete (0.9.2-7): a target takes the transactions, split parts, mappings and
// recurring items; the rules, budgets and suggestions go. The merge is TestMergeCategory.
func TestRemoveCategory(t *testing.T) {
	p := newPair(t)
	from := p.created(p.bert("POST", "/api/categories", `{"name":"Weg","parentId":3}`))
	to := p.created(p.bert("POST", "/api/categories", `{"name":"Hier","type":"expense"}`))
	f, g := from.ID, to.ID
	// Bert's manual row, Partner's rule row, a split part, rules, budgets, a mapping, a suggestion.
	p.exec(`INSERT INTO rules (id, user_id, counterparty_match, category_id) VALUES (900, 2, 'Lidl', ?)`, f)
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'manual' WHERE account_id = 1 AND counterparty_name = 'Kinepolis'`, f)
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'rule', rule_id = 900 WHERE account_id = 5 AND counterparty_name = 'Lidl'`, f)
	split := p.count(`SELECT MIN(id) FROM transactions WHERE account_id = 1 AND counterparty_name = 'Decathlon'`)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, ?, -2000), (?, 6, -2290)`, split, f, split)
	p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?, 1000, '2026-01'), (1, ?, 2000, '2026-02'), (1, ?, 3000, '2026-02')`, f, f, g)
	p.exec(`INSERT INTO category_mappings (user_id, source, source_category, source_subcategory, category_id) VALUES (1, 'bilance', 'Vrije tijd & entertainment', 'Weg', ?)`, f)
	p.exec(`INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence) VALUES (1, 'kinepolis', ?, 80)`, f)
	kine := p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis'`)
	lidl := p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Lidl'`)

	path := "/api/categories/" + strconv.FormatInt(f, 10)
	for _, q := range []string{"", "?moveTo=", "?moveTo=abc", "?moveTo=0", "?moveTo=-3",
		"?moveTo=" + strconv.FormatInt(f, 10), "?moveTo=7", "?moveTo=999", "?moveTo=none"} {
		expectError(t, p.bert("DELETE", path+q, ""), http.StatusBadRequest, "invalid")
	}
	if got := expectError(t, p.bert("DELETE", "/api/categories/3?moveTo=17", ""), http.StatusBadRequest, "invalid"); got != "Kies een categorie buiten deze hoofdcategorie." {
		t.Errorf("a target inside the branch: %q", got)
	}
	expectError(t, p.bert("DELETE", "/api/categories/999?moveTo=none", ""), http.StatusNotFound, "not_found")
	p.exec(`INSERT INTO recurring_items (account_id, counterparty, description, amount, amount_rule, frequency, expected_day, kind, state, category_id)
		VALUES (1, 'Weg bv', 'Weg item', -1000, 'fixed', 'monthly', 5, 'expense', 'confirmed', ?)`, f)

	// Atomic: a failure on the last step leaves everything as it was.
	p.exec(`CREATE TRIGGER fail BEFORE DELETE ON categories BEGIN SELECT RAISE(ABORT, 'boom'); END`)
	if r := p.bert("DELETE", path+"?moveTo="+strconv.FormatInt(g, 10), ""); r.status != http.StatusInternalServerError {
		t.Fatalf("with the trigger: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE category_id = ?`, f) != kine+lidl || p.count(`SELECT COUNT(*) FROM rules WHERE category_id = ?`, f) != 1 ||
		p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = ?`, f) != 2 || p.count(`SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?`, f) != 1 ||
		p.count(`SELECT COUNT(*) FROM category_notices`) != 0 {
		t.Fatal("a failed removal changed data or told someone")
	}
	p.exec(`DROP TRIGGER fail`)

	// Partner removes it for everyone; Bert's rows follow.
	if r := p.partner("DELETE", path+"?moveTo="+strconv.FormatInt(g, 10), ""); r.status != http.StatusNoContent || r.body != "" {
		t.Fatalf("remove: %d %s", r.status, r.body)
	}
	checks := []struct {
		name string
		q    string
		want int
	}{
		{"category gone", `SELECT COUNT(*) FROM categories WHERE id = ?1`, 0},
		{"Bert's rows moved, still manual", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis' AND category_id = ?2 AND category_origin = 'manual'`, kine},
		{"Partner's rows moved, origin kept, the deleted rule let go", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Lidl' AND category_id = ?2 AND category_origin = 'rule' AND rule_id IS NULL`, lidl},
		{"split part moved", `SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?2`, 1},
		{"Partner's private rule deleted", `SELECT COUNT(*) FROM rules WHERE id = 900`, 0},
		{"its budgets deleted", `SELECT COUNT(*) FROM budgets WHERE category_id = ?1`, 0},
		{"the target's budget untouched", `SELECT COUNT(*) FROM budgets WHERE category_id = ?2 AND from_month = '2026-02' AND monthly_amount = 3000`, 1},
		{"the target has no other budget", `SELECT COUNT(*) FROM budgets WHERE category_id = ?2`, 1},
		{"mapping moved", `SELECT COUNT(*) FROM category_mappings WHERE category_id = ?2`, 1},
		{"suggestion deleted", `SELECT COUNT(*) FROM category_suggestions`, 0},
		{"recurring item followed", `SELECT COUNT(*) FROM recurring_items WHERE description = 'Weg item' AND category_id = ?2`, 1},
		{"audit, ids only", `SELECT COUNT(*) FROM audit_log WHERE event = 'category_removed' AND user_id = 2 AND detail = 'category=' || ?1 || ' moveTo=' || ?2`, 1},
	}
	for _, c := range checks {
		if got := p.count(c.q, f, g); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}

	// To "none": refused while a split part uses it, then everything lets go.
	gp := "/api/categories/" + strconv.FormatInt(g, 10)
	expectError(t, p.bert("DELETE", gp+"?moveTo=none", ""), http.StatusBadRequest, "invalid")
	p.exec(`DELETE FROM transaction_splits`)
	if r := p.bert("DELETE", gp+"?moveTo=none", ""); r.status != http.StatusNoContent {
		t.Fatalf("remove to none: %d %s", r.status, r.body)
	}
	for _, c := range []struct {
		name string
		q    string
		want int
	}{
		{"rows uncategorised, origin and rule cleared", `SELECT COUNT(*) FROM transactions WHERE counterparty_name IN ('Kinepolis', 'Lidl')
			AND category_id IS NULL AND category_origin IS NULL AND rule_id IS NULL`, kine + lidl},
		{"its rules deleted", `SELECT COUNT(*) FROM rules WHERE id = 900`, 0},
		{"its budgets deleted", `SELECT COUNT(*) FROM budgets WHERE category_id = ` + strconv.FormatInt(g, 10), 0},
		{"its mapping left uncategorised", `SELECT COUNT(*) FROM category_mappings WHERE category_id IS NULL`, 1},
		{"its suggestions dropped", `SELECT COUNT(*) FROM category_suggestions`, 0},
		{"its recurring item without category", `SELECT COUNT(*) FROM recurring_items WHERE description = 'Weg item' AND category_id IS NULL`, 1},
	} {
		if got := p.count(c.q); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}

	// A whole branch: a top with its subs goes with one target outside it; "none" is refused by a sub's split part.
	tak := p.created(p.bert("POST", "/api/categories", `{"name":"Tak","type":"expense"}`))
	een := p.created(p.bert("POST", "/api/categories", `{"name":"Een","parentId":`+strconv.FormatInt(tak.ID, 10)+`}`))
	twee := p.created(p.bert("POST", "/api/categories", `{"name":"Twee","parentId":`+strconv.FormatInt(tak.ID, 10)+`}`))
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'manual' WHERE counterparty_name = 'Kinepolis'`, een.ID)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, ?, -2000), (?, 6, -2290)`, split, twee.ID, split)
	p.exec(`INSERT INTO rules (id, user_id, counterparty_match, category_id) VALUES (901, 1, 'Kinepolis', ?)`, twee.ID)
	p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?, 5000, '2026-11')`, tak.ID)
	tp := "/api/categories/" + strconv.FormatInt(tak.ID, 10)
	if got := expectError(t, p.bert("DELETE", tp+"?moveTo=none", ""), http.StatusBadRequest, "invalid"); got != "Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie." {
		t.Errorf("none with a split part in a sub: %q", got)
	}
	expectError(t, p.bert("DELETE", tp+"?moveTo="+strconv.FormatInt(een.ID, 10), ""), http.StatusBadRequest, "invalid")
	if r := p.bert("DELETE", tp+"?moveTo=4", ""); r.status != http.StatusNoContent {
		t.Fatalf("branch to Vervoer: %d %s", r.status, r.body)
	}
	for _, c := range []struct {
		name string
		q    string
		want int
	}{
		{"the branch is gone", `SELECT COUNT(*) FROM categories WHERE id IN (?1, ?2, ?3)`, 0},
		{"its rows in Vervoer", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis' AND category_id = 4 AND category_origin = 'manual'`, kine},
		{"the split part in Vervoer", `SELECT COUNT(*) FROM transaction_splits WHERE category_id = 4`, 1},
		{"the sub's rule deleted", `SELECT COUNT(*) FROM rules WHERE id = 901`, 0},
		{"the top's budget deleted, Vervoer's own kept", `SELECT COUNT(*) FROM budgets WHERE category_id IN (?1, 4)`, 1},
	} {
		if got := p.count(c.q, tak.ID, een.ID, twee.ID); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}
	tak2 := p.created(p.bert("POST", "/api/categories", `{"name":"Tak2","type":"expense"}`))
	drie := p.created(p.bert("POST", "/api/categories", `{"name":"Drie","parentId":`+strconv.FormatInt(tak2.ID, 10)+`}`))
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'manual' WHERE counterparty_name = 'Lidl'`, drie.ID)
	if r := p.partner("DELETE", "/api/categories/"+strconv.FormatInt(tak2.ID, 10)+"?moveTo=none", ""); r.status != http.StatusNoContent {
		t.Fatalf("branch to none: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM categories WHERE id IN (?, ?)`, tak2.ID, drie.ID) != 0 ||
		p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Lidl' AND category_id IS NULL AND category_origin IS NULL`) != lidl {
		t.Error("the branch to none left rows or categories")
	}
}

// Merge (0.9.2-7): everything of every user moves, the budgets add up, a top
// with subs merges its subs by name or re-parents them; the refusals; atomic.
func TestMergeCategory(t *testing.T) {
	p := newPair(t)
	from := p.created(p.bert("POST", "/api/categories", `{"name":"Weg","parentId":3}`))
	to := p.created(p.bert("POST", "/api/categories", `{"name":"Hier","type":"expense"}`))
	f, g := from.ID, to.ID
	// Bert's manual row, Partner's rule row and private user rule, a split part, an item, a mapping, two suggestions (one clashes).
	p.exec(`INSERT INTO rules (id, user_id, counterparty_match, category_id) VALUES (900, 2, 'Lidl', ?)`, f)
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'manual' WHERE account_id = 1 AND counterparty_name = 'Kinepolis'`, f)
	p.exec(`UPDATE transactions SET category_id = ?, category_origin = 'rule', rule_id = 900 WHERE account_id = 5 AND counterparty_name = 'Lidl'`, f)
	split := p.count(`SELECT MIN(id) FROM transactions WHERE account_id = 1 AND counterparty_name = 'Decathlon'`)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, ?, -2000), (?, 6, -2290)`, split, f, split)
	p.exec(`INSERT INTO recurring_items (account_id, counterparty, description, amount, amount_rule, frequency, expected_day, kind, state, category_id)
		VALUES (1, 'Weg bv', 'Weg item', -1000, 'fixed', 'monthly', 5, 'expense', 'confirmed', ?)`, f)
	p.exec(`INSERT INTO category_mappings (user_id, source, source_category, source_subcategory, category_id) VALUES (1, 'bilance', 'Vrije tijd & entertainment', 'Weg', ?)`, f)
	p.exec(`INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence) VALUES (1, 'kinepolis', ?, 80), (1, 'kinepolis', ?, 90), (2, 'lidl', ?, 70)`, f, g, f)
	kine := p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis'`)
	lidl := p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Lidl'`)
	merge := func(as func(string, string, string) response, id, into int64) response {
		return as("POST", "/api/categories/"+strconv.FormatInt(id, 10)+"/merge", `{"into":`+strconv.FormatInt(into, 10)+`}`)
	}

	// Refusals.
	gone := p.created(p.bert("POST", "/api/categories", `{"name":"Oud","type":"expense"}`))
	p.bert("PATCH", "/api/categories/"+strconv.FormatInt(gone.ID, 10), `{"archived":true}`)
	for _, c := range []struct {
		id, into int64
		message  string
	}{
		{f, f, "Kies een andere categorie dan deze."},
		{f, 7, "Kies een categorie van hetzelfde type."},
		{3, 17, "Kies een categorie buiten deze hoofdcategorie."},
		{f, gone.ID, "Die categorie is gearchiveerd."},
		{3, 21, "Voeg een hoofdcategorie met subcategorieën samen met een andere hoofdcategorie."},
		{f, 999, "Die categorie bestaat niet."},
	} {
		if got := expectError(t, merge(p.bert, c.id, c.into), http.StatusBadRequest, "invalid"); got != c.message {
			t.Errorf("merge %d into %d: %q, want %q", c.id, c.into, got, c.message)
		}
	}
	expectError(t, merge(p.bert, 999, g), http.StatusNotFound, "not_found")

	// Atomic: a failure on the last step leaves everything as it was.
	p.exec(`CREATE TRIGGER fail BEFORE DELETE ON categories BEGIN SELECT RAISE(ABORT, 'boom'); END`)
	if r := merge(p.bert, f, g); r.status != http.StatusInternalServerError {
		t.Fatalf("with the trigger: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE category_id = ?`, f) != kine+lidl || p.count(`SELECT COUNT(*) FROM rules WHERE category_id = ?`, f) != 1 ||
		p.count(`SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?`, f) != 1 || p.count(`SELECT COUNT(*) FROM category_suggestions WHERE category_id = ?`, f) != 2 ||
		p.count(`SELECT COUNT(*) FROM category_notices`) != 0 {
		t.Fatal("a failed or refused merge changed data or told someone")
	}
	p.exec(`DROP TRIGGER fail`)

	// Partner merges for everyone; the answer is the target with Partner's own count.
	r := merge(p.partner, f, g)
	if r.status != http.StatusOK {
		t.Fatalf("merge: %d %s", r.status, r.body)
	}
	got := decode[ledger.TreeCategory](t, r.body)
	own := p.count(`SELECT COUNT(*) FROM transactions t JOIN account_access a ON a.account_id = t.account_id AND a.user_id = 2
		WHERE t.category_id = ? AND NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = t.id)`, g) +
		p.count(`SELECT COUNT(DISTINCT s.transaction_id) FROM transaction_splits s JOIN transactions t ON t.id = s.transaction_id
		JOIN account_access a ON a.account_id = t.account_id AND a.user_id = 2 WHERE s.category_id = ?`, g)
	if got.ID != g || got.Count != own {
		t.Errorf("answer %+v, want id %d with Partner's count %d", got, g, own)
	}
	for _, c := range []struct {
		name string
		q    string
		want int
	}{
		{"source gone", `SELECT COUNT(*) FROM categories WHERE id = ?1`, 0},
		{"Bert's rows moved, still manual", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis' AND category_id = ?2 AND category_origin = 'manual'`, kine},
		{"Partner's rows moved, rule kept", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Lidl' AND category_id = ?2 AND category_origin = 'rule' AND rule_id = 900`, lidl},
		{"Partner's private rule moved", `SELECT COUNT(*) FROM rules WHERE id = 900 AND category_id = ?2`, 1},
		{"split part moved", `SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?2`, 1},
		{"item moved", `SELECT COUNT(*) FROM recurring_items WHERE description = 'Weg item' AND category_id = ?2`, 1},
		{"mapping moved", `SELECT COUNT(*) FROM category_mappings WHERE category_id = ?2`, 1},
		{"suggestion clash keeps the target's", `SELECT COUNT(*) FROM category_suggestions WHERE user_id = 1 AND category_id = ?2 AND confidence = 90`, 1},
		{"other suggestion moved", `SELECT COUNT(*) FROM category_suggestions WHERE user_id = 2 AND category_id = ?2`, 1},
		{"no suggestion left behind", `SELECT COUNT(*) FROM category_suggestions WHERE category_id = ?1`, 0},
	} {
		if got := p.count(c.q, f, g); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}

	// A top with three subs (one archived) into a top with one same-named live sub: the pair merges, the others
	// move under the target with its colour and type, the archived one stays archived.
	hobby := p.created(p.bert("POST", "/api/categories", `{"name":"Hobby","type":"expense","colour":"c2"}`))
	vrij := p.created(p.bert("POST", "/api/categories", `{"name":"Vrij","type":"expense","colour":"c9"}`))
	sub := func(parent int64, name string) int64 {
		return p.created(p.bert("POST", "/api/categories", `{"name":"`+name+`","parentId":`+strconv.FormatInt(parent, 10)+`}`)).ID
	}
	muziek, lezen, tuin, vmuziek := sub(hobby.ID, "Muziek"), sub(hobby.ID, "Lezen"), sub(hobby.ID, "Tuin"), sub(vrij.ID, "muziek")
	p.bert("PATCH", "/api/categories/"+strconv.FormatInt(tuin, 10), `{"archived":true}`)
	p.exec(`UPDATE transactions SET category_id = ? WHERE counterparty_name = 'Kinepolis'`, muziek)
	if r := merge(p.bert, hobby.ID, vrij.ID); r.status != http.StatusOK {
		t.Fatalf("merge Hobby into Vrij: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM categories WHERE id IN (?, ?)`, hobby.ID, muziek) != 0 ||
		p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Kinepolis' AND category_id = ?`, vmuziek) != kine {
		t.Error("Hobby or its Muziek is left, or Muziek's rows did not go to Vrij › muziek")
	}
	for _, c := range []struct {
		id       int64
		archived bool
	}{{lezen, false}, {tuin, true}} {
		if p.count(`SELECT COUNT(*) FROM categories WHERE id = ? AND parent_id = ? AND type = 'expense' AND COALESCE(tint, colour) = 'c9' AND (archived_at IS NOT NULL) = ?`,
			c.id, vrij.ID, c.archived) != 1 {
			t.Errorf("sub %d was not re-parented under Vrij with its colour (archived %v)", c.id, c.archived)
		}
	}

	// The budget sum, on every account: Huisdier has 4000 on account 1 and 5000 on account 4 from 2026-11, Boodschappen (2)
	// only the demo's 55000 on account 4. Account 4 adds up to 60000; on account 1 Boodschappen runs on its average, so
	// the merged category does too: no row. An archived source's paused budget is not brought back: Vervoer keeps 30000.
	dier := p.created(p.bert("POST", "/api/categories", `{"name":"Huisdier","type":"expense"}`))
	p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?1, 4000, '2026-11'), (4, ?1, 5000, '2026-11')`, dier.ID)
	if r := merge(p.bert, dier.ID, 2); r.status != http.StatusOK {
		t.Fatalf("merge Huisdier into Boodschappen: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = 2`) != 1 || p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = 2 AND account_id = 4 AND from_month = '2026-11' AND monthly_amount = 60000`) != 1 {
		t.Error("Boodschappen's budget is not the sum")
	}
	p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?, 1000, '2026-11')`, gone.ID)
	if r := merge(p.bert, gone.ID, 4); r.status != http.StatusOK {
		t.Fatalf("merge archived Oud into Vervoer: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = 4`) != 1 || p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = 4 AND monthly_amount = 30000`) != 1 {
		t.Error("an archived source's budget came back")
	}
}

// A top that becomes a sub adds its budget to the new top's (0.9.2-7, example F); a saving or income top, or a
// move under a saving top, still deletes it (example G).
func TestMoveTopAddsItsBudget(t *testing.T) {
	p := newPair(t)
	vervoer := func() int {
		return p.count(`SELECT COALESCE(SUM(monthly_amount), 0) FROM budgets WHERE category_id = 4`)
	}
	dier := p.created(p.bert("POST", "/api/categories", `{"name":"Huisdieren","type":"expense"}`))
	p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?, 4000, '2026-11')`, dier.ID)
	if r := p.bert("PATCH", "/api/categories/"+strconv.FormatInt(dier.ID, 10), `{"parentId":4}`); r.status != http.StatusOK {
		t.Fatalf("move: %d %s", r.status, r.body)
	}
	if p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = 4 AND account_id = 1 AND from_month = '2026-11' AND monthly_amount = 34000`) != 1 ||
		p.count(`SELECT COUNT(*) FROM budgets WHERE category_id = ?`, dier.ID) != 0 {
		t.Errorf("F: Vervoer's budgets sum to %d, want 34000", vervoer())
	}
	pot := p.created(p.bert("POST", "/api/categories", `{"name":"Pot","type":"expense","saving":true}`))
	inc := p.created(p.bert("POST", "/api/categories", `{"name":"Bonus","type":"income"}`))
	top := p.created(p.bert("POST", "/api/categories", `{"name":"Kado","type":"expense"}`))
	for _, c := range []struct {
		id     int64
		parent string
	}{{pot.ID, "4"}, {inc.ID, "4"}, {top.ID, "26"}} {
		p.exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, ?, 999, '2026-11')`, c.id)
		if r := p.bert("PATCH", "/api/categories/"+strconv.FormatInt(c.id, 10), `{"parentId":`+c.parent+`}`); r.status != http.StatusOK {
			t.Fatalf("move %d: %d %s", c.id, r.status, r.body)
		}
		if p.count(`SELECT COUNT(*) FROM budgets WHERE category_id IN (?, 26)`, c.id) != 0 || vervoer() != 34000 {
			t.Errorf("G: %d moved under %s left a budget, Vervoer %d", c.id, c.parent, vervoer())
		}
	}
}

func TestRulesAPI(t *testing.T) {
	p := newPair(t)
	r := p.bert("POST", "/api/rules", `{"counterparty":"  Winkel   Voorbeeld ","counterpartyIban":"be11 0000 0000 0071","categoryId":2}`)
	if r.status != http.StatusCreated {
		t.Fatalf("user rule: %d %s", r.status, r.body)
	}
	equalJSON(t, r.body, `{"id":1,"accountId":null,"priority":0,"counterparty":"Winkel Voorbeeld","counterpartyExact":false,
		"counterpartyIban":"BE11 •••• •••• 0071","communication":null,"communicationRegex":false,"amountMin":null,"amountMax":null,
		"categoryId":2,"permission":"edit"}`)
	r = p.bert("POST", "/api/rules", `{"accountId":4,"priority":7,"communication":"netflix|spotify","communicationRegex":true,"amountMin":100,"amountMax":2000,"categoryId":24}`)
	if r.status != http.StatusCreated {
		t.Fatalf("account rule: %d %s", r.status, r.body)
	}
	shared := decode[ledger.RuleView](t, r.body)
	if p.count(`SELECT COUNT(*) FROM rules WHERE id = ? AND communication_regex = 'netflix|spotify' AND communication_contains IS NULL AND account_id = 4 AND user_id IS NULL`, shared.ID) != 1 {
		t.Error("the account rule is not stored as sent")
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE rule_id IS NOT NULL`) != 0 {
		t.Error("creating a rule applied it")
	}

	// Lists: Bert sees both, priority first; Partner only the shared account's.
	list := decode[[]ledger.RuleView](t, p.bert("GET", "/api/rules", "").body)
	if len(list) != 2 || list[0].ID != shared.ID || list[1].ID != 1 {
		t.Errorf("Bert's rules: %+v", list)
	}
	pr := p.partner("GET", "/api/rules", "")
	if pl := decode[[]ledger.RuleView](t, pr.body); len(pl) != 1 || pl[0].ID != shared.ID || pl[0].Permission != "edit" {
		t.Errorf("Partner's rules: %s", pr.body)
	}
	if strings.Contains(pr.body, "Winkel") {
		t.Error("Partner sees Bert's user rule")
	}

	// PATCH: left out keeps, "" and null clear.
	r = p.bert("PATCH", "/api/rules/1", `{"counterparty":null,"priority":3}`)
	if v := decode[ledger.RuleView](t, r.body); r.status != 200 || v.Counterparty != nil || v.CounterpartyIBAN == nil || v.Priority != 3 {
		t.Errorf("patch: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("PATCH", "/api/rules/1", `{"counterpartyIban":""}`), http.StatusBadRequest, "invalid") // no condition left
	expectError(t, p.bert("PATCH", "/api/rules/1", `{"accountId":1}`), http.StatusBadRequest, "invalid")
	r = p.bert("PATCH", "/api/rules/1", `{"communication":"Café  Centrum","counterpartyIban":""}`)
	if v := decode[ledger.RuleView](t, r.body); r.status != 200 || v.CounterpartyIBAN != nil || *v.Communication != "Café Centrum" {
		t.Errorf("patch to a communication: %d %s", r.status, r.body)
	}
	r = p.bert("PATCH", "/api/rules/1", `{"communicationRegex":true}`)
	if r.status != 200 || p.count(`SELECT COUNT(*) FROM rules WHERE id = 1 AND communication_regex = 'Café Centrum' AND communication_contains IS NULL`) != 1 {
		t.Errorf("switch to a pattern: %d %s", r.status, r.body)
	}

	// Validation.
	for _, body := range []string{
		`{"categoryId":2}`,
		`{"counterparty":"   ","categoryId":2}`,
		`{"counterparty":"x"}`,
		`{"counterparty":"x","categoryId":999}`,
		`{"counterparty":"x","categoryId":null}`,
		`{"counterparty":"` + strings.Repeat("a", 141) + `","categoryId":2}`,
		`{"communication":"` + strings.Repeat("a", 201) + `","categoryId":2}`,
		`{"communication":"` + strings.Repeat("a", 201) + `","communicationRegex":true,"categoryId":2}`,
		`{"communication":"(unclosed","communicationRegex":true,"categoryId":2}`,
		`{"communication":"a(?<=b)","communicationRegex":true,"categoryId":2}`,
		`{"amountMin":500,"amountMax":100,"categoryId":2}`,
		`{"amountMin":-1,"categoryId":2}`,
		`{"counterparty":"x","priority":1001,"categoryId":2}`,
		`{"counterparty":"x","priority":-1,"categoryId":2}`,
		`{"counterpartyIban":"12345678","categoryId":2}`,
		`{"counterpartyIban":"BE1","categoryId":2}`,
		`{"counterpartyIban":"BE` + strings.Repeat("1", 33) + `","categoryId":2}`,
		`{"counterparty":"a\u0000b","categoryId":2}`,
		`{"counterparty":"x","categoryId":2,"name":"x"}`,
		`{"counterparty":"x","categoryId":"2"}`,
	} {
		expectError(t, p.bert("POST", "/api/rules", body), http.StatusBadRequest, "invalid")
	}
	// An IBAN of 8 characters is a condition (no check digits are checked).
	if r := p.bert("POST", "/api/rules", `{"counterpartyIban":"BE123456","categoryId":2}`); r.status != 201 || !strings.Contains(r.body, `"••••"`) {
		t.Errorf("short IBAN: %d %s", r.status, r.body)
	}

	// Owners: someone else's account is hidden, a read-only one forbidden.
	expectError(t, p.bert("POST", "/api/rules", `{"accountId":5,"counterparty":"x","categoryId":2}`), http.StatusNotFound, "not_found")
	expectError(t, p.bert("POST", "/api/rules", `{"accountId":999,"counterparty":"x","categoryId":2}`), http.StatusNotFound, "not_found")
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	p.assertInvariant()
	if pl := decode[[]ledger.RuleView](t, p.partner("GET", "/api/rules", "").body); len(pl) != 1 || pl[0].Permission != "read" {
		t.Errorf("read-only member: %+v", pl)
	}
	sid := "/api/rules/" + strconv.FormatInt(shared.ID, 10)
	expectError(t, p.partner("PATCH", sid, `{"priority":1}`), http.StatusForbidden, "forbidden")
	expectError(t, p.partner("DELETE", sid, ""), http.StatusForbidden, "forbidden")
	expectError(t, p.partner("POST", "/api/rules", `{"accountId":4,"counterparty":"x","categoryId":2}`), http.StatusForbidden, "forbidden")
	expectError(t, p.partner("PATCH", "/api/rules/1", `{"priority":1}`), http.StatusNotFound, "not_found")
	expectError(t, p.partner("DELETE", "/api/rules/1", ""), http.StatusNotFound, "not_found")
	expectError(t, p.bert("DELETE", "/api/rules/999", ""), http.StatusNotFound, "not_found")

	// At most 200 rules per owner.
	for range 200 - p.count(`SELECT COUNT(*) FROM rules WHERE user_id = 1`) {
		p.exec(`INSERT INTO rules (user_id, counterparty_match, category_id) VALUES (1, 'x', 2)`)
	}
	expectError(t, p.bert("POST", "/api/rules", `{"counterparty":"x","categoryId":2}`), http.StatusBadRequest, "invalid")
	if r := p.bert("POST", "/api/rules", `{"accountId":1,"counterparty":"x","categoryId":2}`); r.status != 201 {
		t.Errorf("another owner is not capped: %d %s", r.status, r.body)
	}

	if r := p.bert("DELETE", sid, ""); r.status != http.StatusNoContent {
		t.Errorf("delete: %d %s", r.status, r.body)
	}
	// The full IBAN never appears.
	if b := p.bert("GET", "/api/rules", "").body; strings.Contains(b, "BE11000000000071") || strings.Contains(b, "0000 0000") {
		t.Error("a rule's IBAN is shown in full")
	}
}

func TestRulesApply(t *testing.T) {
	p := newPair(t)
	apply := func(h func(string, string, string) response) int {
		t.Helper()
		r := h("POST", "/api/rules/apply", "")
		if r.status != http.StatusOK {
			t.Fatalf("apply: %d %s", r.status, r.body)
		}
		return decode[map[string]int](t, r.body)["updated"]
	}
	post := func(h func(string, string, string) response, body string) int64 {
		t.Helper()
		r := h("POST", "/api/rules", body)
		if r.status != http.StatusCreated {
			t.Fatalf("rule %s: %d %s", body, r.status, r.body)
		}
		return decode[ledger.RuleView](t, r.body).ID
	}
	state := func() string {
		t.Helper()
		var s string
		if err := p.db.QueryRow(`SELECT group_concat(id || ':' || COALESCE(category_id, '-') || ':' || COALESCE(category_origin, '-') || ':' || COALESCE(rule_id, '-'), ',')
			FROM (SELECT * FROM transactions ORDER BY id)`).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	imported := p.count(`SELECT COUNT(*) FROM transactions WHERE category_origin = 'import'`)
	// An open row on the shared account.
	p.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (4, -1234, '2026-11-17', 'Colruyt Laagste Prijzen', 'booked', 'test-open')`)

	bakker := post(p.bert, `{"counterparty":"bakkerij de graankorrel","categoryId":16}`)
	post(p.bert, `{"accountId":1,"counterparty":"Bol.com","counterpartyExact":true,"priority":5,"categoryId":6}`)
	post(p.bert, `{"counterparty":"colruyt","categoryId":15}`)    // a user rule: never on the shared account
	post(p.partner, `{"counterparty":"apotheek","categoryId":6}`) // Partner's: never on Bert's account
	post(p.partner, `{"counterparty":"Frituur","categoryId":6}`)  // likewise
	if n := apply(p.partner); n != 0 {
		t.Errorf("Partner's apply changed %d rows", n)
	}
	if n := apply(p.bert); n != 2 { // Bakkerij and the pending Bol.com
		t.Errorf("Bert's apply changed %d rows, want 2", n)
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Bakkerij De Graankorrel' AND category_id = 16 AND category_origin = 'rule' AND rule_id = ?`, bakker) != 1 ||
		p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Bol.com' AND status = 'pending' AND category_id = 6 AND category_origin = 'rule'`) != 1 {
		t.Error("the rules did not categorise Bert's open rows")
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE category_origin = 'import'`) != imported {
		t.Error("an imported category changed")
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name IN ('Apotheek Van Damme', 'Frituur ''t Pleintje') AND category_id IS NULL`) != 2 ||
		p.count(`SELECT COUNT(*) FROM transactions WHERE dedupe_key = 'test-open' AND category_id IS NULL`) != 1 {
		t.Error("a user rule reached another user's or a shared account")
	}
	before := state()
	if n := apply(p.bert); n != 0 || state() != before {
		t.Errorf("the second apply changed %d rows", n)
	}

	// A manual choice survives a higher priority, another rule for the same
	// counterparty, and the rule's removal.
	p.exec(`UPDATE transactions SET category_id = 3, category_origin = 'manual', rule_id = NULL WHERE counterparty_name = 'Bakkerij De Graankorrel'`)
	if r := p.bert("PATCH", "/api/rules/"+strconv.FormatInt(bakker, 10), `{"priority":1000,"categoryId":15}`); r.status != 200 {
		t.Fatalf("patch: %d %s", r.status, r.body)
	}
	post(p.bert, `{"accountId":1,"counterparty":"Bakkerij","priority":999,"categoryId":2}`)
	apply(p.bert)
	if p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Bakkerij De Graankorrel' AND category_id = 3 AND category_origin = 'manual'`) != 1 {
		t.Error("a manual choice was overwritten")
	}
	// Deleting a rule keeps what it set.
	bol := decode[[]ledger.RuleView](t, p.bert("GET", "/api/rules", "").body)
	for _, v := range bol {
		if v.Counterparty != nil && *v.Counterparty == "Bol.com" {
			if r := p.bert("DELETE", "/api/rules/"+strconv.FormatInt(v.ID, 10), ""); r.status != 204 {
				t.Fatalf("delete: %d", r.status)
			}
		}
	}
	if p.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Bol.com' AND status = 'pending' AND category_id = 6 AND category_origin = 'rule' AND rule_id IS NULL`) != 1 {
		t.Error("deleting the rule changed the category it set")
	}
	// A read-only member's apply leaves the account alone; an account rule
	// applies for its members.
	post(p.partner, `{"accountId":4,"counterparty":"Colruyt","categoryId":15}`)
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	p.assertInvariant()
	if apply(p.partner) != 0 {
		t.Error("a read-only member applied rules")
	}
	if apply(p.bert) != 1 || p.count(`SELECT COUNT(*) FROM transactions WHERE dedupe_key = 'test-open' AND category_id = 15`) != 1 {
		t.Error("the shared account's rule did not apply")
	}
}

// The sync and the CSV import tag new rows with the first matching rule;
// stored rows are never re-evaluated by them.
func TestRulesOnSyncAndImport(t *testing.T) {
	e := newBankEnv(t)
	if err := categorise.SeedDefaults(context.Background(), e.db); err != nil {
		t.Fatal(err)
	}
	e.saveCredentials(e.bert)
	e.link(e.bert, "")
	personal := e.count(`SELECT id FROM accounts WHERE iban = ?`, ibanPersonal)
	rule := func(user int64, body string) {
		t.Helper()
		if r := e.as(user, "POST", "/api/rules", body); r.status != http.StatusCreated {
			t.Fatalf("rule %s: %d %s", body, r.status, r.body)
		}
	}
	rule(e.bert, `{"accountId":`+strconv.Itoa(personal)+`,"counterparty":"koffie","categoryId":17}`)
	rule(e.bert, `{"counterparty":"Supermarkt","counterpartyExact":true,"categoryId":15}`) // the shared account has one member here
	rule(e.partner, `{"counterparty":"bakkerij","categoryId":16}`)
	state := func() string {
		return e.query(`SELECT counterparty_name, status, COALESCE(category_id, '-'), COALESCE(category_origin, '-') FROM transactions ORDER BY id`)
	}
	sync := func() {
		t.Helper()
		e.now = e.now.Add(16 * time.Minute)
		if r := e.as(e.bert, "POST", "/api/sync", ""); r.status != http.StatusAccepted {
			t.Fatalf("sync: %d %s", r.status, r.body)
		}
	}
	if e.count(`SELECT COUNT(*) FROM transactions WHERE category_id IS NOT NULL`) != 0 {
		t.Fatal("rows were categorised before any rule existed")
	}
	e.bank.set(func(b *testBank) {
		b.txs[ibanPersonal] = append(b.txs[ibanPersonal],
			bank.Transaction{EntryReference: "ref-3", BookingDate: "2026-11-16", Amount: -380, CounterpartyName: "Koffiebar", Status: bank.StatusBooked},
			bank.Transaction{EntryReference: "ref-4", BookingDate: "2026-11-16", Amount: -990, CounterpartyName: "Bakkerij Voorbeeld", Status: bank.StatusBooked})
		b.txs[ibanShared] = append(b.txs[ibanShared],
			bank.Transaction{EntryReference: "ref-10", BookingDate: "2026-11-16", Amount: -4321, CounterpartyName: "Supermarkt", Status: bank.StatusBooked})
	})
	sync()
	for _, c := range []struct {
		name string
		q    string
		want int
	}{
		{"new coffee by the account rule", `SELECT COUNT(*) FROM transactions WHERE external_id = 'ref-3' AND category_id = 17 AND category_origin = 'rule' AND rule_id = 1`, 1},
		{"stored pending coffee not re-evaluated", `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Koffiebar' AND status = 'pending' AND category_id IS NULL`, 1},
		{"stored supermarket not re-evaluated", `SELECT COUNT(*) FROM transactions WHERE external_id = 'ref-9' AND category_id IS NULL`, 1},
		{"new supermarket by Bert's user rule", `SELECT COUNT(*) FROM transactions WHERE external_id = 'ref-10' AND category_id = 15`, 1},
		{"Partner's rule never on Bert's rows", `SELECT COUNT(*) FROM transactions WHERE counterparty_name LIKE 'Bakkerij%' AND category_id IS NOT NULL`, 0},
	} {
		if got := e.count(c.q); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}
	before := state()
	rule(e.bert, `{"counterparty":"werkgever","categoryId":7}`)
	sync()
	if got := state(); got != before {
		t.Errorf("a repeated sync, after a new rule, changed stored rows:\n%s\nwant\n%s", got, before)
	}

	// The import: new rows tagged, a preview stores nothing.
	rule(e.bert, `{"counterparty":"Koffiehuis","categoryId":17}`)
	e.importOK(e.bert, int64(personal), csvHeader+csvCoffee)
	if e.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Koffiehuis Test' AND category_id = 17 AND category_origin = 'rule' AND import_batch_id IS NOT NULL`) != 1 {
		t.Error("the import did not tag the new row")
	}
	if r := e.upload(e.bert, "/api/imports/preview", importForm(csvHeader+"10/11/2026;10/11/2026;-4,50;Koffiehuis Ander;;x\n", int64(personal), csvMapping)...); r.status != 200 {
		t.Fatalf("preview: %d %s", r.status, r.body)
	}
	if e.count(`SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Koffiehuis Ander'`) != 0 {
		t.Error("the preview stored a row")
	}
}

// The new writes are guarded like every other unsafe request.
func TestCategoryAndRuleWritesRefuseCrossOrigin(t *testing.T) {
	e := newBankEnv(t)
	if err := categorise.SeedDefaults(context.Background(), e.db); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ method, path, body string }{
		{"POST", "/api/categories", `{"name":"x","type":"expense"}`},
		{"PATCH", "/api/categories/1", `{"name":"x"}`},
		{"DELETE", "/api/categories/11?moveTo=none", ""},
		{"POST", "/api/categories/11/merge", `{"into":12}`},
		{"PUT", "/api/categories/order", `{"parentId":1,"ids":[11,12,13,14]}`},
		{"POST", "/api/rules", `{"counterparty":"x","categoryId":1}`},
		{"POST", "/api/rules/apply", ""},
		{"POST", "/api/rules/preview", `{"counterparty":"x"}`},
		{"POST", "/api/rules/1/apply", ""},
		{"PUT", "/api/rules/order", `{"ids":[]}`},
		{"POST", "/api/suggestions/confirm", `{"counterpartyKey":"x","categoryId":1}`},
		{"POST", "/api/suggestions/dismiss", `{"counterpartyKey":"x","categoryId":1}`},
		{"POST", "/api/suggestions/backfill", `{"items":[{"counterpartyKey":"x","categoryId":1}]}`},
	} {
		r := e.do(call{method: c.method, path: c.path, body: c.body, header: map[string]string{
			"X-Test-User": strconv.FormatInt(e.bert, 10), "Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example.org"}})
		expectError(t, r, http.StatusForbidden, "forbidden")
	}
	if e.count(`SELECT COUNT(*) FROM categories`) != 25 || e.count(`SELECT COUNT(*) FROM rules`) != 0 ||
		e.count(`SELECT COUNT(*) FROM categories WHERE name = 'x'`) != 0 {
		t.Error("a cross-origin request changed data")
	}
}

// CAT-6, 0.5.1-2: the icon is one emoji; null or "" clears it, leaving
// it out of a change keeps it, and a sub category may carry one.
func TestCategoryIcons(t *testing.T) {
	p := newPair(t)
	list := decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body)
	if list[0].Icon == nil || *list[0].Icon != "🏠" || list[1].Icon == nil || *list[1].Icon != "🏠" {
		t.Errorf("seeded icons: %v, %v", list[0].Icon, list[1].Icon)
	}
	top := p.created(p.bert("POST", "/api/categories", `{"name":"Huisdieren","type":"expense","icon":"🐾"}`))
	if top.Icon == nil || *top.Icon != "🐾" {
		t.Fatalf("created: %+v", top)
	}
	sub := p.created(p.bert("POST", "/api/categories", `{"name":"Voeding","parentId":`+strconv.FormatInt(top.ID, 10)+`}`))
	if sub.Icon != nil {
		t.Errorf("no icon sent: %v", *sub.Icon)
	}
	path := "/api/categories/" + strconv.FormatInt(top.ID, 10)
	expectError(t, p.bert("PATCH", path, `{"icon":"unicorn"}`), http.StatusBadRequest, "invalid")
	expectError(t, p.bert("PATCH", path, `{"icon":"home"}`), http.StatusBadRequest, "invalid")
	expectError(t, p.bert("PATCH", path, `{"icon":"🐾 🐾"}`), http.StatusBadRequest, "invalid")
	expectError(t, p.bert("PATCH", path, `{"icon":"7"}`), http.StatusBadRequest, "invalid")
	expectError(t, p.bert("POST", "/api/categories", `{"name":"x","type":"expense","icon":"Paw"}`), http.StatusBadRequest, "invalid")
	if c := decode[ledger.TreeCategory](t, p.bert("PATCH", path, `{"name":"Dieren"}`).body); c.Icon == nil || *c.Icon != "🐾" {
		t.Errorf("icon left out of a change must stay: %+v", c)
	}
	if c := decode[ledger.TreeCategory](t, p.bert("PATCH", path, `{"icon":"👜"}`).body); c.Icon == nil || *c.Icon != "👜" {
		t.Errorf("changed: %+v", c)
	}
	for _, body := range []string{`{"icon":null}`, `{"icon":""}`} {
		p.bert("PATCH", path, `{"icon":"👜"}`)
		if c := decode[ledger.TreeCategory](t, p.bert("PATCH", path, body).body); c.Icon != nil {
			t.Errorf("%s did not clear: %v", body, *c.Icon)
		}
	}
}

// storedColour is the colour and tint columns of a category as stored ("-" for
// a NULL tint).
func (p *pair) storedColour(id int64) string {
	p.t.Helper()
	var s string
	if err := p.db.QueryRow(`SELECT colour || '|' || COALESCE(tint, '-') FROM categories WHERE id = ?`, id).Scan(&s); err != nil {
		p.t.Fatal(err)
	}
	return s
}

// The colour of a category is c1..c16, soft (income) or a custom #rrggbb that
// the server lowercases; anything else is a 400. c7..c16 and a hex are stored
// as tint with colour c6 as placeholder, a legacy key as colour with no tint.
func TestCategoryColourValidation(t *testing.T) {
	p := newPair(t)
	n := 0
	create := func(typ, colour string) response {
		n++
		return p.bert("POST", "/api/categories", `{"name":"Kleurproef `+strconv.Itoa(n)+`","type":"`+typ+`","colour":`+colour+`}`)
	}
	ok := []struct{ typ, in, want, stored string }{
		{"expense", `"c1"`, "c1", "c1|-"},
		{"expense", `"c6"`, "c6", "c6|-"},
		{"expense", `"c7"`, "c7", "c6|c7"},
		{"expense", `"c16"`, "c16", "c6|c16"},
		{"expense", `"#a1b2c3"`, "#a1b2c3", "c6|#a1b2c3"},
		{"expense", `"#A1B2C3"`, "#a1b2c3", "c6|#a1b2c3"},
		{"expense", `"#AbCdEf"`, "#abcdef", "c6|#abcdef"},
		{"expense", `""`, "c6", "c6|-"},
		{"expense", `null`, "c6", "c6|-"},
		{"income", `"soft"`, "soft", "soft|-"},
		{"income", `""`, "soft", "soft|-"},
		{"income", `"c3"`, "c3", "c3|-"},
		{"income", `"c9"`, "c9", "c6|c9"},
		{"income", `"#00FF88"`, "#00ff88", "c6|#00ff88"},
	}
	for _, c := range ok {
		got := p.created(create(c.typ, c.in))
		if got.Colour != c.want || got.Type != c.typ {
			t.Errorf("%s %s: %+v, want colour %s", c.typ, c.in, got, c.want)
		}
		if s := p.storedColour(got.ID); s != c.stored {
			t.Errorf("%s %s stored as %s, want %s", c.typ, c.in, s, c.stored)
		}
	}
	for _, in := range []string{
		`"c0"`, `"c17"`, `"C1"`, `"#fff"`, `"#ffff"`, `"red"`, `"#aabbccdd"`, `"#ggg000"`, `"a1b2c3"`, `"#a1b2c3 "`, `" #a1b2c3"`, `"#a1b2c"`, `7`,
	} {
		for _, typ := range []string{"expense", "income"} {
			if r := create(typ, in); r.status == http.StatusBadRequest {
				expectError(t, r, http.StatusBadRequest, "invalid")
			} else {
				t.Errorf("%s colour %s: status %d %s, want 400", typ, in, r.status, r.body)
			}
		}
	}
	// soft is the income green: an expense top refuses it.
	expectError(t, create("expense", `"soft"`), http.StatusBadRequest, "invalid")
	// A change validates the same way and stores the same columns; a refused one changes nothing.
	for _, bad := range []string{`"#fff"`, `"red"`, `"#aabbccdd"`, `"c17"`} {
		expectError(t, p.bert("PATCH", "/api/categories/2", `{"colour":`+bad+`}`), http.StatusBadRequest, "invalid")
	}
	if s := p.storedColour(2); s != "c2|-" {
		t.Errorf("category 2 stored as %s after refused changes", s)
	}
	r := p.bert("PATCH", "/api/categories/2", `{"colour":"#ABCDEF"}`)
	if c := decode[ledger.TreeCategory](t, r.body); r.status != http.StatusOK || c.Colour != "#abcdef" || p.storedColour(2) != "c6|#abcdef" {
		t.Errorf("PATCH hex: %d %s, stored %s", r.status, r.body, p.storedColour(2))
	}
	// A subcategory still cannot be given a colour, whatever it is.
	expectError(t, p.bert("PATCH", "/api/categories/11", `{"colour":"#abcdef"}`), http.StatusBadRequest, "invalid")
	expectError(t, p.bert("POST", "/api/categories", `{"name":"x","parentId":1,"colour":"c7"}`), http.StatusBadRequest, "invalid")
}

// An income top category takes the palette and a hex too, and its colour can be
// changed later.
func TestIncomeCategoryColours(t *testing.T) {
	p := newPair(t)
	patch := func(id, colour string) ledger.TreeCategory {
		t.Helper()
		r := p.bert("PATCH", "/api/categories/"+id, `{"colour":"`+colour+`"}`)
		if r.status != http.StatusOK {
			t.Fatalf("PATCH %s %s: %d %s", id, colour, r.status, r.body)
		}
		return decode[ledger.TreeCategory](t, r.body)
	}
	for _, c := range []struct{ in, want, stored string }{
		{"c2", "c2", "c2|-"}, {"c12", "c12", "c6|c12"}, {"#FFAA00", "#ffaa00", "c6|#ffaa00"}, {"soft", "soft", "soft|-"},
	} {
		if got := patch("7", c.in); got.Colour != c.want || got.Type != "income" || p.storedColour(7) != c.stored {
			t.Errorf("income top %s: %+v, stored %s, want %s %s", c.in, got, p.storedColour(7), c.want, c.stored)
		}
	}
}

// Recolouring a top category recolours its subcategories, tint and colour
// together: palette to hex and back to a legacy key clears the tint.
func TestCategoryColourCascade(t *testing.T) {
	p := newPair(t)
	list := func() map[int64]string {
		t.Helper()
		out := map[int64]string{}
		for _, c := range decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body) {
			out[c.ID] = c.Colour
		}
		return out
	}
	subs := []int64{11, 12, 13, 14}
	step := func(colour, stored string) {
		t.Helper()
		r := p.bert("PATCH", "/api/categories/1", `{"colour":"`+colour+`"}`)
		if r.status != http.StatusOK {
			t.Fatalf("PATCH %s: %d %s", colour, r.status, r.body)
		}
		want := strings.ToLower(colour)
		l := list()
		for _, id := range append([]int64{1}, subs...) {
			if l[id] != want || p.storedColour(id) != stored {
				t.Errorf("after %s: category %d is %s (stored %s), want %s (%s)", colour, id, l[id], p.storedColour(id), want, stored)
			}
		}
		if l[2] != "c2" || p.storedColour(2) != "c2|-" {
			t.Errorf("after %s: another top changed to %s", colour, l[2])
		}
	}
	step("c8", "c6|c8")
	step("#112233", "c6|#112233")
	step("#ABCDEF", "c6|#abcdef")
	step("c2", "c2|-")
	step("c6", "c6|-")
	if n := p.count(`SELECT COUNT(*) FROM categories WHERE tint IS NOT NULL AND name <> 'Sparen'`); n != 0 { // the demo's Sparen is c9
		t.Errorf("%d categories keep a tint after recolouring back to a legacy key", n)
	}
}

// A subcategory made under a tinted parent, and a category moved under one,
// take the parent's effective colour (tint included); a type change resets to
// the default colour of the new type and clears the tint.
func TestCategoryColourFollowsParentAndType(t *testing.T) {
	p := newPair(t)
	patch := func(path, body string) ledger.TreeCategory {
		t.Helper()
		r := p.bert("PATCH", path, body)
		if r.status != http.StatusOK {
			t.Fatalf("PATCH %s %s: %d %s", path, body, r.status, r.body)
		}
		return decode[ledger.TreeCategory](t, r.body)
	}
	patch("/api/categories/4", `{"colour":"#10a0f0"}`)
	sub := p.created(p.bert("POST", "/api/categories", `{"name":"Onder tint","parentId":4}`))
	if sub.Colour != "#10a0f0" || p.storedColour(sub.ID) != "c6|#10a0f0" {
		t.Errorf("sub under a tinted parent: %+v, stored %s", sub, p.storedColour(sub.ID))
	}
	// Move: a sub of a legacy-coloured parent under the tinted one, then under a palette c9 parent.
	if c := patch("/api/categories/12", `{"parentId":4}`); c.Colour != "#10a0f0" || p.storedColour(12) != "c6|#10a0f0" {
		t.Errorf("moved under a hex parent: %+v, stored %s", c, p.storedColour(12))
	}
	patch("/api/categories/5", `{"colour":"c9"}`)
	if c := patch("/api/categories/12", `{"parentId":5}`); c.Colour != "c9" || p.storedColour(12) != "c6|c9" {
		t.Errorf("moved under a c9 parent: %+v, stored %s", c, p.storedColour(12))
	}
	// And under a legacy-coloured parent again: the tint is gone.
	if c := patch("/api/categories/12", `{"parentId":3}`); c.Colour != "c3" || p.storedColour(12) != "c3|-" {
		t.Errorf("moved under a c3 parent: %+v, stored %s", c, p.storedColour(12))
	}
	// A sub moved to the top keeps its colour (tint included).
	id := strconv.FormatInt(sub.ID, 10)
	if c := patch("/api/categories/"+id, `{"parentId":null}`); c.ParentID != nil || c.Colour != "#10a0f0" || p.storedColour(sub.ID) != "c6|#10a0f0" {
		t.Errorf("moved to the top: %+v, stored %s", c, p.storedColour(sub.ID))
	}
	// A type change resets the colour to the default of the new type and clears the tint.
	if c := patch("/api/categories/"+id, `{"type":"income"}`); c.Type != "income" || c.Colour != "soft" || p.storedColour(sub.ID) != "soft|-" {
		t.Errorf("to income: %+v, stored %s", c, p.storedColour(sub.ID))
	}
	patch("/api/categories/"+id, `{"colour":"#abcdef"}`)
	if c := patch("/api/categories/"+id, `{"type":"expense"}`); c.Type != "expense" || c.Colour != "c6" || p.storedColour(sub.ID) != "c6|-" {
		t.Errorf("to expense: %+v, stored %s", c, p.storedColour(sub.ID))
	}
	// Changing the type and sending a hex in the same body keeps the hex.
	if c := patch("/api/categories/"+id, `{"type":"income","colour":"#ABCDEF"}`); c.Colour != "#abcdef" || p.storedColour(sub.ID) != "c6|#abcdef" {
		t.Errorf("type and hex together: %+v, stored %s", c, p.storedColour(sub.ID))
	}
	// Renaming leaves a tinted colour alone.
	if c := patch("/api/categories/"+id, `{"name":"Nieuwe naam"}`); c.Colour != "#abcdef" || p.storedColour(sub.ID) != "c6|#abcdef" {
		t.Errorf("rename: %+v, stored %s", c, p.storedColour(sub.ID))
	}
	// Every sub still has its parent's type and effective colour.
	if n := p.count(`SELECT COUNT(*) FROM categories c JOIN categories p ON p.id = c.parent_id
		WHERE c.type <> p.type OR COALESCE(c.tint, c.colour) <> COALESCE(p.tint, p.colour)`); n != 0 {
		t.Errorf("%d subcategories differ from their parent", n)
	}
}

// A custom colour reaches every place a category colour is shown: the tree,
// the transaction list, the parts of a split and the backfill preview.
func TestCategoryHexColourShowsEverywhere(t *testing.T) {
	p := newPair(t)
	const hex = "#a1b2c3"
	if r := p.bert("PATCH", "/api/categories/1", `{"colour":"`+hex+`"}`); r.status != http.StatusOK {
		t.Fatalf("recolour: %d %s", r.status, r.body)
	}
	// A row in subcategory 11, a split row with parts in 11 and 12, and a
	// learned counterparty (16 rows in 11) with one row that still waits.
	single := p.addRow(1, "Hexproef Enkel", -500, "booked", 11, "manual")
	split := p.addRow(1, "Hexproef Split", -900, "booked", nil, nil)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 11, -400), (?, 12, -500)`, split, split)
	for range 16 {
		p.addRow(1, "Hexproef Leer", -350, "booked", 11, "manual")
	}
	p.addRow(1, "Hexproef Leer", -360, "booked", nil, nil)

	for _, c := range decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body) {
		if (c.ID == 1 || c.ParentID != nil && *c.ParentID == 1) && c.Colour != hex {
			t.Errorf("GET /api/categories: category %d is %s, want %s", c.ID, c.Colour, hex)
		}
	}
	items := decode[ledger.Page](t, p.bert("GET", "/api/transactions?q=Hexproef", "").body).Items
	var sawSingle, sawSplit bool
	for _, it := range items {
		switch it.ID {
		case single:
			sawSingle = true
			if it.Category == nil || it.Category.Colour != hex {
				t.Errorf("transaction list: category %+v, want colour %s", it.Category, hex)
			}
		case split:
			sawSplit = true
			if len(it.Splits) != 2 || it.Splits[0].Category.Colour != hex || it.Splits[1].Category.Colour != hex {
				t.Errorf("split parts: %+v, want colour %s", it.Splits, hex)
			}
		}
	}
	if !sawSingle || !sawSplit {
		t.Fatalf("the rows are missing from the list: single %v, split %v", sawSingle, sawSplit)
	}
	// The answers of a change and of a split carry the colour as well.
	open := p.addRow(1, "Hexproef Open", -100, "booked", nil, nil)
	if got := p.tx(p.bert, "PATCH", txPath(open, ""), `{"categoryId":11}`); got.Category == nil || got.Category.Colour != hex {
		t.Errorf("PATCH answer: %+v", got.Category)
	}
	if got := p.tx(p.bert, "PUT", txPath(open, "/split"), `{"parts":[{"categoryId":11,"amount":-60},{"categoryId":12,"amount":-40}]}`); len(got.Splits) != 2 || got.Splits[0].Category.Colour != hex || got.Splits[1].Category.Colour != hex {
		t.Errorf("PUT split answer: %+v", got.Splits)
	}
	g := p.backfillGroup(p.backfill(p.bert), "hexproef leer")
	if g == nil || g.Category.ID != 11 || g.Category.Colour != hex {
		t.Errorf("backfill group category: %+v", g)
	}
}

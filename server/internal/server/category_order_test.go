package server

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Order, "applied" count and audit events (plan 0.9.2-8) over HTTP, on the demo.

// siblings are the ids of the tops of a type (parent 0) or the subs of a top, in list order.
func siblings(list []ledger.TreeCategory, parent int64, typ string) []int64 {
	var out []int64
	for _, c := range list {
		if parent == 0 && c.ParentID == nil && c.Type == typ || parent != 0 && c.ParentID != nil && *c.ParentID == parent {
			out = append(out, c.ID)
		}
	}
	return out
}

func TestReorderCategories(t *testing.T) {
	p := newPair(t)
	tree := func(r response) []ledger.TreeCategory { return decode[[]ledger.TreeCategory](t, r.body) }
	put := func(as func(string, string, string) response, body string) response {
		return as("PUT", "/api/categories/order", body)
	}
	dump := func() string { return p.query(`SELECT id, sort_order FROM categories ORDER BY id`) }
	want := func(list []ledger.TreeCategory, parent int64, typ string, ids ...int64) {
		t.Helper()
		if got := siblings(list, parent, typ); !slices.Equal(got, ids) {
			t.Errorf("parent %d %s: %v, want %v", parent, typ, got, ids)
		}
	}

	// Partner reorders the expense tops (the demo ends with Sparen, 26) for everyone; the answer is her tree.
	r := put(p.partner, `{"parentId":null,"type":"expense","ids":[26,6,5,4,3,2,1]}`)
	if r.status != http.StatusOK || r.body != p.partner("GET", "/api/categories", "").body {
		t.Fatalf("order the tops: %d %s", r.status, r.body)
	}
	answer, bert := tree(r), tree(p.bert("GET", "/api/categories", ""))
	want(answer, 0, "expense", 26, 6, 5, 4, 3, 2, 1)
	want(bert, 0, "expense", 26, 6, 5, 4, 3, 2, 1)
	want(bert, 0, "income", 7, 8, 9, 10) // the other type stays
	want(bert, 3, "", 17, 18, 19, 20)    // so do the subs
	// The answer is the viewer's own tree, counts included: the byte comparison above with Partner's GET proves it.

	// Subs of one parent, and the income tops.
	want(tree(put(p.bert, `{"parentId":3,"ids":[20,19,18,17]}`)), 3, "", 20, 19, 18, 17)
	list := tree(put(p.bert, `{"parentId":null,"type":"income","ids":[10,9,8,7]}`))
	want(list, 0, "income", 10, 9, 8, 7)
	want(list, 0, "expense", 26, 6, 5, 4, 3, 2, 1)
	before := dump()
	if put(p.bert, `{"parentId":3,"ids":[20,19,18,17]}`); dump() != before {
		t.Error("the same order changed the stored order")
	}

	// An archived sibling keeps its place after the live ones, and is back there after a restore.
	if r := p.bert("PATCH", "/api/categories/4", `{"archived":true}`); r.status != http.StatusOK {
		t.Fatalf("archive: %d %s", r.status, r.body)
	}
	expectError(t, put(p.bert, `{"parentId":null,"type":"expense","ids":[26,6,5,4,3,2,1]}`), http.StatusBadRequest, "invalid") // 4 is not live
	want(tree(put(p.bert, `{"parentId":null,"type":"expense","ids":[1,2,3,5,6,26]}`)), 0, "expense", 1, 2, 3, 5, 6, 26, 4)
	if r := p.bert("PATCH", "/api/categories/4", `{"archived":false}`); r.status != http.StatusOK {
		t.Fatalf("restore: %d %s", r.status, r.body)
	}
	want(tree(p.bert("GET", "/api/categories", "")), 0, "expense", 1, 2, 3, 5, 6, 26, 4)
	if r := p.bert("PATCH", "/api/categories/18", `{"archived":true}`); r.status != http.StatusOK { // a sub on its own
		t.Fatalf("archive a sub: %d %s", r.status, r.body)
	}
	want(tree(put(p.bert, `{"parentId":3,"ids":[17,19,20]}`)), 3, "", 17, 19, 20, 18)

	// Stale or wrong lists answer 400 and change nothing.
	if r := p.bert("PATCH", "/api/categories/18", `{"archived":false}`); r.status != http.StatusOK {
		t.Fatalf("restore a sub: %d %s", r.status, r.body)
	}
	before = dump()
	for _, c := range []struct{ body, msg string }{
		{`{"parentId":null,"type":"expense","ids":[1,2,3,5,6,26]}`, "veranderd"},       // 4 is missing
		{`{"parentId":null,"type":"expense","ids":[1,2,3,4,5,6,26,7]}`, "veranderd"},   // an income top
		{`{"parentId":null,"type":"expense","ids":[1,2,3,4,5,6,26,26]}`, "veranderd"},  // a duplicate
		{`{"parentId":null,"type":"expense","ids":[1,2,3,4,5,6,6]}`, "veranderd"},      // a duplicate for 26
		{`{"parentId":null,"type":"income","ids":[7,8,9]}`, "veranderd"},               // 10 is missing
		{`{"parentId":3,"ids":[17,19,20]}`, "veranderd"},                               // 18 is missing
		{`{"parentId":3,"ids":[17,18,19,20,21]}`, "veranderd"},                         // a sub of another parent
		{`{"parentId":3,"ids":[15,16,17,18]}`, "veranderd"},                            // the subs of another parent
		{`{"parentId":3,"ids":[17,18,19,999999]}`, "veranderd"},                        // no such category
		{`{"parentId":3,"ids":[]}`, "veranderd"},                                       // an empty list for a full set
		{`{"parentId":3,"type":"expense","ids":[17,18,19,20]}`, "De gegevens kloppen"}, // a type with a parent
		{`{"parentId":null,"ids":[1,2,3,4,5,6,26]}`, "De gegevens kloppen"},            // tops need a type
		{`{"parentId":null,"type":"other","ids":[1,2,3,4,5,6,26]}`, "De gegevens kloppen"},
		{`{"parentId":3,"ids":[17,18,19,20],"x":1}`, "De gegevens kloppen"},
		{`{"parentId":11,"ids":[]}`, "twee niveaus"}, // a sub is not a parent
		{`{"parentId":999999,"ids":[]}`, "bestaat niet"},
		{`{"parentId":null,"type":"expense","ids":[` + strings.Repeat("1,", 500) + `1]}`, "te veel"},
	} {
		if msg := expectError(t, put(p.bert, c.body), http.StatusBadRequest, "invalid"); !strings.Contains(msg, c.msg) {
			t.Errorf("%.60s: %q, want %q", c.body, msg, c.msg)
		}
	}
	if dump() != before {
		t.Error("a refused order changed the stored order")
	}
}

// ?applied=1 counts, per rule the viewer sees, the viewer's own transactions that rule categorised.
func TestRulesApplied(t *testing.T) {
	p := newPair(t)
	mine := p.newRule(p.bert, `{"counterparty":"Lidl","categoryId":2}`)
	account := p.newRule(p.bert, `{"accountId":4,"counterparty":"Delhaize","categoryId":2}`)
	idle := p.newRule(p.bert, `{"counterparty":"Nooit gezien","categoryId":2}`)
	hers := p.newRule(p.partner, `{"counterparty":"Colruyt","categoryId":2}`)
	use := func(rule int64, acc, n int) {
		p.exec(`UPDATE transactions SET rule_id = ?1 WHERE id IN (SELECT id FROM transactions WHERE account_id = ?2 AND rule_id IS NULL ORDER BY id LIMIT ?3)`, rule, acc, n)
	}
	use(mine, 1, 2)    // two of Bert's rows
	use(mine, 5, 1)    // one of Partner's personal rows: the app never does this, and it must not count
	use(account, 4, 2) // two rows of the shared account
	use(hers, 5, 3)
	read := func(as func(string, string, string) response) map[int64]int {
		t.Helper()
		r := as("GET", "/api/rules?applied=1", "")
		if r.status != http.StatusOK {
			t.Fatalf("applied: %d %s", r.status, r.body)
		}
		list := decode[[]ledger.RuleView](t, r.body)
		if strings.Count(r.body, `"applied":`) != len(list) {
			t.Errorf("not every rule has its count: %s", r.body)
		}
		got := map[int64]int{}
		for _, v := range list {
			got[v.ID] = *v.Applied
		}
		return got
	}
	if got := read(p.bert); len(got) != 3 || got[mine] != 2 || got[account] != 2 || got[idle] != 0 {
		t.Errorf("Bert's counts: %v", got)
	}
	if got := read(p.partner); len(got) != 2 || got[hers] != 3 || got[account] != 2 {
		t.Errorf("Partner's counts: %v", got)
	}

	// Without the flag, or with any other value, the answer has no count at all and is the same as before.
	plain := p.bert("GET", "/api/rules", "").body
	if strings.Contains(plain, "applied") {
		t.Errorf("a count without the flag: %s", plain)
	}
	for _, q := range []string{"?applied=0", "?applied=true", "?applied=", "?applied=2"} {
		if b := p.bert("GET", "/api/rules"+q, "").body; b != plain {
			t.Errorf("%s changed the answer: %s", q, b)
		}
	}

	// A manual pick takes the row from the rule.
	row := p.count(`SELECT MIN(id) FROM transactions WHERE rule_id = ? AND account_id = 1`, mine)
	if r := p.bert("PATCH", "/api/transactions/"+id(int64(row)), `{"categoryId":3}`); r.status != http.StatusOK {
		t.Fatalf("manual pick: %d %s", r.status, r.body)
	}
	if got := read(p.bert); got[mine] != 1 {
		t.Errorf("after a manual pick: %v", got)
	}
}

// Archive, restore, merge and move leave one audit line each, with ids only; a rename, a recolour, an order
// and a refused request leave none.
func TestCategoryAudit(t *testing.T) {
	p := newPair(t)
	lines := func() string {
		return p.text(`SELECT group_concat(event || ' ' || user_id || ' ' || detail, '; ') FROM (SELECT * FROM audit_log WHERE event LIKE 'category%' ORDER BY id)`)
	}
	call := func(as func(string, string, string) response, method, path, body string, status int) {
		t.Helper()
		if r := as(method, path, body); r.status != status {
			t.Fatalf("%s %s: %d %s, want %d", method, path, r.status, r.body, status)
		}
	}
	call(p.bert, "PATCH", "/api/categories/2", `{"name":"Boodschappen en zo"}`, 200)
	call(p.bert, "PATCH", "/api/categories/2", `{"colour":"c9"}`, 200)
	call(p.bert, "PUT", "/api/categories/order", `{"parentId":2,"ids":[16,15]}`, 200)
	if got := lines(); got != "" {
		t.Errorf("a rename, a recolour or an order was logged: %s", got)
	}
	call(p.partner, "PATCH", "/api/categories/4", `{"archived":true}`, 200)
	call(p.bert, "PATCH", "/api/categories/4", `{"archived":false}`, 200)
	call(p.bert, "PATCH", "/api/categories/15", `{"parentId":1}`, 200)
	call(p.bert, "PATCH", "/api/categories/15", `{"parentId":null}`, 200)
	call(p.partner, "POST", "/api/categories/19/merge", `{"into":18}`, 200)
	want := "category_archived 2 category=4; category_unarchived 1 category=4; category_moved 1 category=15 parent=1; " +
		"category_moved 1 category=15 parent=none; category_merged 2 category=19 into=18"
	if got := lines(); got != want {
		t.Errorf("audit:\n got %s\nwant %s", got, want)
	}
	// Refused requests write nothing.
	call(p.bert, "POST", "/api/categories/18/merge", `{"into":18}`, 400)
	call(p.bert, "PATCH", "/api/categories/4", `{"archived":true,"colour":"c2"}`, 400)
	call(p.bert, "PATCH", "/api/categories/999999", `{"archived":true}`, 404)
	call(p.bert, "PATCH", "/api/categories/16", `{"parentId":11}`, 400)
	if got := lines(); got != want {
		t.Errorf("a refused request was logged: %s", got)
	}
}

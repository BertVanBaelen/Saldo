package server

import (
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// categoryAlerts are a user's alerts of type category (0.9.2-9).
func categoryAlerts(t *testing.T, h http.Handler) []ledger.Alert {
	t.Helper()
	var out []ledger.Alert
	for _, a := range decode[[]ledger.Alert](t, do(t, h, "GET", "/api/alerts", "").body) {
		if a.Type == "category" {
			out = append(out, a)
		}
	}
	return out
}

// The category notice (0.9.2-9): a merge or a delete tells every other user,
// names only; the actor's name only to someone who shares an account with them,
// else "Iemand"; read per user; kept 60 days.
func TestCategoryNotice(t *testing.T) {
	p := newPair(t)
	p.exec(`INSERT INTO users (id, email, display_name) VALUES (3, 'derde@example.com', 'Derde')`) // shares no account
	derde := p.as(3)
	bertName, partnerName := p.text(`SELECT display_name FROM users WHERE id = 1`), p.text(`SELECT display_name FROM users WHERE id = 2`)
	top := func(name string) int64 {
		return p.created(p.bert("POST", "/api/categories", `{"name":"`+name+`","type":"expense"}`)).ID
	}
	merge := func(h http.Handler, id, into int64) {
		t.Helper()
		if r := do(t, h, "POST", "/api/categories/"+strconv.FormatInt(id, 10)+"/merge", `{"into":`+strconv.FormatInt(into, 10)+`}`); r.status != http.StatusOK {
			t.Fatalf("merge %d into %d: %d %s", id, into, r.status, r.body)
		}
	}
	readAll := func() { p.exec(`UPDATE category_notices SET read_at = '2026-11-18T19:00:00Z'`) }
	one := func(who string, h http.Handler, kind, title, note string) ledger.Alert {
		t.Helper()
		got := categoryAlerts(t, h)
		if len(got) != 1 || got[0].Kind != kind || got[0].Title != title || got[0].Note != note || got[0].Href != "/categorieen" || got[0].NoticeID == 0 {
			t.Fatalf("%s: %+v, want one %s %q / %q", who, got, kind, title, note)
		}
		if strings.ContainsAny(got[0].Title+got[0].Note, "0123456789") {
			t.Errorf("%s: a number in %q / %q", who, got[0].Title, got[0].Note)
		}
		return got[0]
	}
	none := func(who string, h http.Handler) {
		t.Helper()
		if got := categoryAlerts(t, h); len(got) != 0 {
			t.Errorf("%s: %+v, want none", who, got)
		}
	}

	// Nothing stored, nothing shown.
	none("bert", p.bertH)

	// Partner merges Poes into Huisdieren, after Partner's 40 rows moved: Bert (shares an account with Partner) sees the
	// name, Derde (shares none) sees "Iemand", Partner nothing; no count anywhere.
	poes, dier := top("Poes"), top("Huisdieren")
	p.exec(`UPDATE transactions SET category_id = ? WHERE id IN (SELECT t.id FROM transactions t JOIN account_access a ON a.account_id = t.account_id AND a.user_id = 2 LIMIT 40)`, poes)
	merge(p.partnerH, poes, dier)
	bertAlert := one("bert", p.bertH, "ok", partnerName+" heeft Poes samengevoegd met Huisdieren", "Wat bij Poes stond, staat nu bij Huisdieren")
	one("derde", derde, "ok", "Iemand heeft Poes samengevoegd met Huisdieren", "Wat bij Poes stond, staat nu bij Huisdieren")
	none("partner", p.partnerH)
	if p.count(`SELECT COUNT(*) FROM category_notices`) != 2 {
		t.Errorf("rows: %d, want 2 (Bert, Derde)", p.count(`SELECT COUNT(*) FROM category_notices`))
	}

	// Read: only the viewer's own row; again is fine; someone else's or an unknown id is 404.
	nid := strconv.FormatInt(bertAlert.NoticeID, 10)
	expectError(t, p.partner("POST", "/api/category-notices/"+nid+"/read", ""), http.StatusNotFound, "not_found")
	expectError(t, p.bert("POST", "/api/category-notices/99999/read", ""), http.StatusNotFound, "not_found")
	for range 2 {
		if r := p.bert("POST", "/api/category-notices/"+nid+"/read", ""); r.status != http.StatusNoContent {
			t.Fatalf("read: %d %s", r.status, r.body)
		}
	}
	none("bert after reading", p.bertH)
	one("derde, still unread", derde, "ok", "Iemand heeft Poes samengevoegd met Huisdieren", "Wat bij Poes stond, staat nu bij Huisdieren")
	readAll()

	// Derde, who shares no account with Bert, merges: Bert's notice says "Iemand" (review finding 6).
	kat, dieren := top("Kat"), top("Dieren")
	merge(derde, kat, dieren)
	one("bert", p.bertH, "ok", "Iemand heeft Kat samengevoegd met Dieren", "Wat bij Kat stond, staat nu bij Dieren")
	one("partner", p.partnerH, "ok", "Iemand heeft Kat samengevoegd met Dieren", "Wat bij Kat stond, staat nu bij Dieren")
	none("derde", derde)
	readAll()

	// Bert deletes with a target, and a branch to nothing (one notice, the top's name).
	weg := top("Weg")
	if r := p.bert("DELETE", "/api/categories/"+strconv.FormatInt(weg, 10)+"?moveTo=4", ""); r.status != http.StatusNoContent {
		t.Fatalf("delete to Vervoer: %d %s", r.status, r.body)
	}
	one("partner", p.partnerH, "warn", bertName+" heeft Weg verwijderd", "Transacties staan nu bij Vervoer · regels en budget van Weg zijn weg")
	one("derde", derde, "warn", "Iemand heeft Weg verwijderd", "Transacties staan nu bij Vervoer · regels en budget van Weg zijn weg")
	readAll()
	tak := top("Tak")
	p.created(p.bert("POST", "/api/categories", `{"name":"Twijg","parentId":`+strconv.FormatInt(tak, 10)+`}`))
	// Retention (today 18 Nov): a notice of 18 Sep (over 60 days) goes at the next insert, one of 20 Sep stays.
	p.exec(`INSERT INTO category_notices (user_id, actor_id, actor_name, action, name, created_at, read_at) VALUES
		(2, 1, 'x', 'deleted', 'Oud', '2026-09-18T00:00:00Z', NULL), (2, 1, 'x', 'deleted', 'Recent', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z')`)
	if r := p.bert("DELETE", "/api/categories/"+strconv.FormatInt(tak, 10)+"?moveTo=none", ""); r.status != http.StatusNoContent {
		t.Fatalf("delete branch to none: %d %s", r.status, r.body)
	}
	one("partner", p.partnerH, "warn", bertName+" heeft Tak verwijderd", "Transacties staan bij Te categoriseren · regels en budget van Tak zijn weg")
	if p.count(`SELECT COUNT(*) FROM category_notices WHERE name = 'Oud'`) != 0 || p.count(`SELECT COUNT(*) FROM category_notices WHERE name = 'Recent'`) != 1 {
		t.Error("retention: the notice of 18 Sep stayed or the one of 20 Sep went")
	}

	// Archive, restore, rename and move send nothing.
	before := p.count(`SELECT COUNT(*) FROM category_notices`)
	los := top("Los")
	lp := "/api/categories/" + strconv.FormatInt(los, 10)
	p.bert("PATCH", lp, `{"archived":true}`)
	p.bert("PATCH", lp, `{"archived":false}`)
	p.bert("PATCH", lp, `{"name":"Los2"}`)
	p.bert("PATCH", lp, `{"parentId":3}`)
	if got := p.count(`SELECT COUNT(*) FROM category_notices`); got != before {
		t.Errorf("archive, restore, rename or move wrote %d notices", got-before)
	}
}

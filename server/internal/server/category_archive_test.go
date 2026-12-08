package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Archive (plan 0.9.2-6) over HTTP: Partner archives Vrije tijd (3) with its
// subs; Bert's tree still lists them, archived, with his own counts; any other
// field next to archived is a 400, and Partner restores it.
func TestCategoryArchiveHandler(t *testing.T) {
	p := newPair(t)
	counts := map[int64]int{}
	for _, c := range decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body) {
		counts[c.ID] = c.Count
	}
	r := p.partner("PATCH", "/api/categories/3", `{"archived":true}`)
	if r.status != http.StatusOK || !decode[ledger.TreeCategory](t, r.body).Archived {
		t.Fatalf("archive: %d %s", r.status, r.body)
	}
	for _, c := range decode[[]ledger.TreeCategory](t, p.bert("GET", "/api/categories", "").body) {
		inBranch := c.ID == 3 || c.ParentID != nil && *c.ParentID == 3
		if c.Archived != inBranch {
			t.Errorf("%s: archived %v", c.Name, c.Archived)
		}
		if c.Count != counts[c.ID] {
			t.Errorf("%s: count %d, want Bert's %d as before", c.Name, c.Count, counts[c.ID])
		}
	}
	if !strings.Contains(p.bert("GET", "/api/categories", "").body, `"archived":false`) {
		t.Error("a live category has no archived field")
	}
	if r := p.bert("PATCH", "/api/categories/3", `{"archived":false,"colour":"c2"}`); r.status != http.StatusBadRequest ||
		!strings.Contains(r.body, "Archiveren kan niet samen met een andere wijziging.") {
		t.Errorf("archived with a colour: %d %s", r.status, r.body)
	}
	if r := p.bert("PATCH", "/api/categories/3", `{"colour":"c2"}`); r.status != http.StatusBadRequest || !strings.Contains(r.body, "Zet de categorie eerst terug.") {
		t.Errorf("a change of an archived category: %d %s", r.status, r.body)
	}
	if r := p.partner("PATCH", "/api/categories/3", `{"archived":false}`); r.status != http.StatusOK || decode[ledger.TreeCategory](t, r.body).Archived {
		t.Errorf("restore: %d %s", r.status, r.body)
	}
	if n := p.count(`SELECT COUNT(*) FROM categories WHERE archived_at IS NOT NULL`); n != 0 {
		t.Errorf("%d categories still archived", n)
	}
}

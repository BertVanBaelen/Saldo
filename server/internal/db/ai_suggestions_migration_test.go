package db

import (
	"context"
	"path/filepath"
	"testing"
)

// 0030 (saldo-ai) adds the empty table ai_suggestions: deleting a category
// deletes its answers, a "no answer" (NULL category) survives, the direction
// CHECK and the (key, direction) key hold.
func TestMigration0030AddsAISuggestions(t *testing.T) {
	ctx := context.Background()
	d, err := Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err := Migrate(ctx, d, Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	exec := func(q string) error {
		_, err := d.Exec(q)
		return err
	}
	count := func(q string) int {
		t.Helper()
		var n int
		if err := d.QueryRow(q).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}
	if n := count(`SELECT COUNT(*) FROM ai_suggestions`); n != 0 {
		t.Fatalf("%d rows, want an empty table", n)
	}
	// Deleting a category cascades into ai_suggestions: without this index that is a table scan.
	if n := count(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'ai_suggestions_category' AND tbl_name = 'ai_suggestions'`); n != 1 {
		t.Error("index ai_suggestions_category is missing")
	}
	for _, q := range []string{
		`INSERT INTO categories (id, name, type) VALUES (9001, 'Proefwinkel', 'expense')`,
		`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model) VALUES ('winkel proef', 'out', 9001, 'fake/proef')`,
		`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model) VALUES ('winkel proef', 'in', NULL, 'fake/proef')`,
	} {
		if err := exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	for _, q := range []string{
		`INSERT INTO ai_suggestions (counterparty_key, direction, model) VALUES ('winkel proef', 'out', 'fake/proef')`,
		`INSERT INTO ai_suggestions (counterparty_key, direction, model) VALUES ('andere proef', 'both', 'fake/proef')`,
		`INSERT INTO ai_suggestions (counterparty_key, direction) VALUES ('andere proef', 'in')`,
	} {
		if exec(q) == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	if n := count(`SELECT COUNT(*) FROM ai_suggestions WHERE created_at LIKE '____-__-__T__:__:__Z'`); n != 2 {
		t.Errorf("created_at default on %d rows, want 2", n)
	}
	if err := exec(`DELETE FROM categories WHERE id = 9001`); err != nil {
		t.Fatal(err)
	}
	if n := count(`SELECT COUNT(*) FROM ai_suggestions WHERE direction = 'out'`); n != 0 {
		t.Error("the answer of a deleted category survived")
	}
	if n := count(`SELECT COUNT(*) FROM ai_suggestions WHERE direction = 'in' AND category_id IS NULL`); n != 1 {
		t.Error("the no-answer row is gone")
	}
}

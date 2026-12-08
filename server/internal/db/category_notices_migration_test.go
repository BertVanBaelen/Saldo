package db

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

// 0024 (0.9.2-9) adds the empty table category_notices: a database with every
// migration but 0024 migrates after a backup with its rows untouched; the action
// CHECK holds, deleting the recipient removes their notices and deleting the
// actor keeps the stored name. Every file except the one under test, so a later
// migration does not break it.
func TestMigration0024AddsCategoryNotices(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	full := Migrations()
	old := fstest.MapFS{}
	entries, err := fs.ReadDir(full, ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() == "0024_category_notices.sql" {
			continue
		}
		b, err := fs.ReadFile(full, e.Name())
		if err != nil {
			t.Fatal(err)
		}
		old[e.Name()] = &fstest.MapFile{Data: b}
	}
	backups := filepath.Join(t.TempDir(), "backups")
	if _, err := Migrate(ctx, db, old, backups, nil); err != nil {
		t.Fatal(err)
	}
	exec := func(q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B'), (3, 'c@example.com', 'C')`)
	exec(`INSERT INTO categories (id, name, type, parent_id) VALUES (1, 'Vrije tijd', 'expense', NULL), (2, 'Sport', 'expense', 1)`)
	dump := func() string {
		t.Helper()
		var s string
		if err := db.QueryRow(`SELECT (SELECT group_concat(id || ':' || display_name, ' ') FROM users) || '|' ||
			(SELECT group_concat(id || ':' || name || ':' || COALESCE(parent_id, '-'), ' ') FROM categories)`).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	before := dump()

	applied, err := Migrate(ctx, db, full, backups, nil)
	if err != nil || !slices.Equal(applied, []int{24}) {
		t.Fatalf("applied %v, %v; want [24]", applied, err)
	}
	if files, err := os.ReadDir(backups); err != nil || len(files) != 1 || !strings.Contains(files[0].Name(), "before-0024") {
		t.Errorf("backup before 0024: %v, %v", files, err)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM category_notices`).Scan(&n); err != nil || n != 0 || dump() != before {
		t.Errorf("after 0024: %d notices (%v); rows %s, was %s", n, err, dump(), before)
	}

	exec(`INSERT INTO category_notices (user_id, actor_id, actor_name, action, name, into_name, created_at) VALUES
		(2, 1, 'A', 'merged', 'Poes', 'Huisdieren', '2026-11-18T10:00:00Z'),
		(3, 1, 'A', 'deleted', 'Poes', NULL, '2026-11-18T10:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO category_notices (user_id, actor_id, actor_name, action, name, created_at) VALUES (2, 1, 'A', 'archived', 'Poes', '2026-11-18T10:00:00Z')`); err == nil {
		t.Error("action archived was accepted")
	}
	exec(`DELETE FROM users WHERE id = 3`) // the recipient: their notice goes
	exec(`DELETE FROM users WHERE id = 1`) // the actor: the others' notices stay, with the stored name
	var got string
	if err := db.QueryRow(`SELECT group_concat(user_id || ':' || COALESCE(actor_id, '-') || ':' || actor_name || ':' || action, ' ') FROM category_notices`).Scan(&got); err != nil || got != "2:-:A:merged" {
		t.Errorf("after deleting users 3 and 1: %q, %v", got, err)
	}
	if again, err := Migrate(ctx, db, full, backups, nil); err != nil || len(again) != 0 {
		t.Errorf("second run applied %v, %v", again, err)
	}
}

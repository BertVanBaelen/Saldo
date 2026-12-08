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

// 0023 (0.9.2-6) adds categories.archived_at and makes the name index partial: a
// database with every migration but 0023 that holds categories, rules, budgets,
// items and a transaction migrates after a backup with every row kept and live;
// from then on a live category may take the name of an archived sibling, two live
// ones still may not. Every file except the one under test, so a later
// migration does not break it.
func TestMigration0023AddsTheCategoryArchive(t *testing.T) {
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
		if e.Name() == "0023_category_archive.sql" {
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
	exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A')`)
	exec(`INSERT INTO accounts (id, type, source, name) VALUES (1, 'current', 'manual', 'Zicht')`)
	exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (1, 1, 'manager', 'edit')`)
	exec(`INSERT INTO categories (id, name, type, parent_id) VALUES (1, 'Vrije tijd', 'expense', NULL), (2, 'Sport', 'expense', 1), (3, 'Wonen', 'expense', NULL)`)
	exec(`INSERT INTO rules (id, user_id, priority, counterparty_match, category_id) VALUES (1, 1, 3, 'Fitness', 2)`)
	exec(`INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, 1, 4000, '2026-11')`)
	exec(`INSERT INTO recurring_items (id, account_id, counterparty, description, amount, frequency, expected_day, kind, state, category_id)
		VALUES (1, 1, 'Immo', 'Huur', -100500, 'monthly', 1, 'expense', 'confirmed', 3)`)
	exec(`INSERT INTO transactions (id, account_id, amount, booking_date, counterparty_name, status, dedupe_key, category_id, category_origin)
		VALUES (1, 1, -2500, '2026-11-02', 'Fitness', 'booked', 'x1', 2, 'rule')`)
	dump := func() string {
		t.Helper()
		var s string
		if err := db.QueryRow(`SELECT (SELECT group_concat(id || ':' || name || ':' || COALESCE(parent_id, '-'), ' ') FROM categories) || '|' ||
			(SELECT group_concat(id || ':' || category_id, ' ') FROM rules) || '|' ||
			(SELECT group_concat(category_id || ':' || monthly_amount, ' ') FROM budgets) || '|' ||
			(SELECT group_concat(id || ':' || category_id, ' ') FROM recurring_items) || '|' ||
			(SELECT group_concat(id || ':' || category_id, ' ') FROM transactions)`).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	before := dump()

	applied, err := Migrate(ctx, db, full, backups, nil)
	if err != nil || !slices.Equal(applied, []int{23}) {
		t.Fatalf("applied %v, %v; want [23]", applied, err)
	}
	if files, err := os.ReadDir(backups); err != nil || len(files) != 1 || !strings.Contains(files[0].Name(), "before-0023") {
		t.Errorf("backup before 0023: %v, %v", files, err)
	}
	var archived int
	if err := db.QueryRow(`SELECT COUNT(*) FROM categories WHERE archived_at IS NOT NULL`).Scan(&archived); err != nil || archived != 0 || dump() != before {
		t.Errorf("after 0023: %d archived (%v); rows %s, was %s", archived, err, dump(), before)
	}

	// Two live siblings of one name are refused (case-insensitive), as before.
	if _, err := db.Exec(`INSERT INTO categories (name, type, parent_id) VALUES ('sport', 'expense', 1)`); err == nil {
		t.Error("a second live Sport under Vrije tijd was accepted")
	}
	if _, err := db.Exec(`INSERT INTO categories (name, type) VALUES ('WONEN', 'expense')`); err == nil {
		t.Error("a second live top Wonen was accepted")
	}
	// Once Sport is archived its name is free for a live sibling, but not for a second live one.
	exec(`UPDATE categories SET archived_at = '2026-11-18T10:00:00.000000000Z' WHERE id = 2`)
	exec(`INSERT INTO categories (id, name, type, parent_id) VALUES (4, 'Sport', 'expense', 1)`)
	if _, err := db.Exec(`INSERT INTO categories (name, type, parent_id) VALUES ('Sport', 'expense', 1)`); err == nil {
		t.Error("two live Sport under Vrije tijd were accepted")
	}
	// Restoring the archived one while a live one holds the name is refused by the index too.
	if _, err := db.Exec(`UPDATE categories SET archived_at = NULL WHERE id = 2`); err == nil {
		t.Error("restoring Sport next to a live Sport was accepted")
	}
	var idx string
	if err := db.QueryRow(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'categories_name'`).Scan(&idx); err != nil || !strings.Contains(idx, "WHERE archived_at IS NULL") {
		t.Errorf("categories_name: %q, %v", idx, err)
	}
	if again, err := Migrate(ctx, db, full, backups, nil); err != nil || len(again) != 0 {
		t.Errorf("second run applied %v, %v", again, err)
	}
}

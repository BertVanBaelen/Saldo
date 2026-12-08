package db

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"testing/fstest"
)

func TestMigration0025PreservesBudgets(t *testing.T) {
	ctx := context.Background()
	d, err := Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	full, old := Migrations(), fstest.MapFS{}
	entries, err := fs.ReadDir(full, ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.Name() == "0025_budget_extras.sql" {
			continue
		}
		b, err := fs.ReadFile(full, entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		old[entry.Name()] = &fstest.MapFile{Data: b}
	}
	backups := filepath.Join(t.TempDir(), "backups")
	if _, err := Migrate(ctx, d, old, backups, nil); err != nil {
		t.Fatal(err)
	}
	exec := func(q string) {
		t.Helper()
		if _, err := d.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO accounts (id, type, source, name) VALUES (1, 'current', 'manual', 'Zicht')`)
	exec(`INSERT INTO categories (id, name, type) VALUES (1, 'Eten', 'expense')`)
	exec(`INSERT INTO budgets (id, account_id, category_id, from_month, monthly_amount) VALUES (4, 1, 1, '2026-11', 30000), (5, 1, 1, '2027-01', 35000)`)
	applied, err := Migrate(ctx, d, full, backups, nil)
	if err != nil || !slices.Equal(applied, []int{25}) {
		t.Fatalf("migration: %v %v, want [25]", applied, err)
	}
	var count int
	if err := d.QueryRow(`SELECT COUNT(*) FROM budgets WHERE (id = 4 AND monthly_amount = 30000) OR (id = 5 AND monthly_amount = 35000)`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("base budgets changed: %d %v", count, err)
	}
	if files, err := os.ReadDir(backups); err != nil || len(files) != 1 {
		t.Fatalf("backup: %v %v", files, err)
	}
	exec(`INSERT INTO budget_extras (account_id, category_id, month, amount) VALUES (1, 1, '2026-12', 20000)`)
	if _, err := d.Exec(`INSERT INTO budget_extras (account_id, category_id, month, amount) VALUES (1, 1, '2026-12', 1)`); err == nil {
		t.Error("duplicate monthly extra accepted")
	}
	exec(`DELETE FROM accounts WHERE id = 1`)
	if err := d.QueryRow(`SELECT COUNT(*) FROM budget_extras`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("account deletion left extras: %d %v", count, err)
	}
	if applied, err := Migrate(ctx, d, full, backups, nil); err != nil || len(applied) != 0 {
		t.Fatalf("second migration: %v %v", applied, err)
	}
}

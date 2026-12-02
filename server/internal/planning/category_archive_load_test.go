package planning_test

import (
	"context"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/planning"
)

// The loaders pause an archived top (plan 0.9.2-6): its budget rows leave
// LoadBudgets and the forecast (the category falls back to its average, its
// spending still counts), and an item assigned to it counts in no budget while
// it keeps its category_id. Restoring brings both back. On the demo, account 1,
// Vrije tijd (3).
func TestForecastLoadersPauseAnArchivedTop(t *testing.T) {
	ctx := context.Background()
	d := fcDemo(t)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`INSERT OR REPLACE INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (1, 3, 12345, '2026-11')`)
	exec(`INSERT INTO recurring_items (id, account_id, counterparty, description, amount, frequency, expected_day, kind, state, category_id)
		VALUES (900, 1, 'Archieftest', 'Abonnement', -1500, 'monthly', 25, 'expense', 'confirmed', 3)`)

	type seen struct {
		budget       bool   // LoadBudgets has a row of 3
		source       string // the running month's budget entry of 3 ("" without one)
		spent        int64
		itemCategory int64
	}
	look := func() seen {
		t.Helper()
		var s seen
		budgets, err := planning.LoadBudgets(ctx, d, 1)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range budgets {
			s.budget = s.budget || b.Category == 3
		}
		f, err := planning.Forecast(ctx, d, 1, fcToday, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range f.Months[0].Budgets {
			if b.CategoryID == 3 {
				s.source, s.spent = b.Source, b.Spent
			}
		}
		facts, err := planning.LoadFacts(ctx, d, 1, fcToday)
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range facts.Items {
			if it.ID == 900 {
				s.itemCategory = it.Category
			}
		}
		return s
	}
	live := look()
	if !live.budget || live.source != "budget" || live.itemCategory != 3 {
		t.Fatalf("live: %+v", live)
	}
	exec(`UPDATE categories SET archived_at = '2026-11-18T10:00:00.000000000Z' WHERE id = 3 OR parent_id = 3`)
	archived := look()
	if archived.budget || archived.source == "budget" || archived.itemCategory != 0 || archived.spent != live.spent {
		t.Errorf("archived: %+v, live was %+v", archived, live)
	}
	if archived.spent != 0 && archived.source != "average" {
		t.Errorf("archived with spending: source %q, want average", archived.source)
	}
	var stored, rows int
	if err := d.QueryRow(`SELECT (SELECT category_id FROM recurring_items WHERE id = 900), (SELECT COUNT(*) FROM budgets WHERE category_id = 3)`).Scan(&stored, &rows); err != nil ||
		stored != 3 || rows == 0 {
		t.Errorf("stored item category %d, budget rows %d, %v", stored, rows, err)
	}
	exec(`UPDATE categories SET archived_at = NULL WHERE id = 3 OR parent_id = 3`)
	if again := look(); again != live {
		t.Errorf("restored: %+v, want %+v", again, live)
	}
}

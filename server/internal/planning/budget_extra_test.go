package planning_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/planning"
)

func TestBudgetExtrasForecast(t *testing.T) {
	base, january := int64(30000), int64(35000)
	f := planning.Facts{AccountID: 1, Balance: 200000, BalanceDate: "2026-11-18",
		Budgets: []planning.FactBudget{{Category: 1, From: "2026-11", Amount: &base}, {Category: 1, From: "2027-01", Amount: &january}}}
	before := planning.Project(f, "2026-11-18", 2)
	f.BudgetExtras = []planning.FactBudgetExtra{{Category: 1, Month: "2026-12", Amount: 20000}}
	after := planning.Project(f, "2026-11-18", 2)
	for i, want := range []struct{ total, extra, cashDiff int64 }{{30000, 0, 0}, {50000, 20000, -20000}, {35000, 0, -20000}} {
		b := after.Months[i].Budgets[0]
		if b.Total != want.total || b.Plan != want.total || b.MonthExtra != want.extra || after.Months[i].End-before.Months[i].End != want.cashDiff {
			t.Errorf("%s: budget %+v, cash difference %d; want %+v", after.Months[i].Month, b, after.Months[i].End-before.Months[i].End, want)
		}
	}
}

func TestBudgetExtrasSubtractRecurringAfterAddingToTotal(t *testing.T) {
	base := int64(30000)
	f := planning.Facts{Balance: 200000, BalanceDate: "2026-11-18",
		Budgets:      []planning.FactBudget{{Category: 1, From: "2026-11", Amount: &base}},
		BudgetExtras: []planning.FactBudgetExtra{{Category: 1, Month: "2026-12", Amount: 20000}},
		Items:        []planning.FactItem{{ID: 1, Description: "Vaste kosten", Amount: -40000, Frequency: "monthly", Day: 20, Kind: "expense", Category: 1}}}
	b := planning.Project(f, "2026-11-18", 1).Months[1].Budgets[0]
	if b.Total != 50000 || b.Recurring != 40000 || b.Plan != 10000 {
		t.Fatalf("monthly extra counted outside fixed budget: %+v", b)
	}
}

func TestBudgetExtrasAverageAndSpent(t *testing.T) {
	f := planning.Facts{Balance: 200000, BalanceDate: "2026-11-18", FirstBooked: "2026-10-01",
		Rows: []planning.FactRow{
			{ID: 1, Date: "2026-10-01", Amount: -10000, Parts: []planning.FactPart{{Category: 1, Amount: -10000, Variable: true}}},
			{ID: 2, Date: "2026-11-05", Amount: -12000, Parts: []planning.FactPart{{Category: 1, Amount: -12000, Variable: true}}},
		}}
	before := planning.Project(f, "2026-11-18", 1)
	f.BudgetExtras = []planning.FactBudgetExtra{{Category: 1, Month: "2026-11", Amount: 5000}}
	after := planning.Project(f, "2026-11-18", 1)
	b := after.Months[0].Budgets[0]
	if b.Source != "average" || b.Average != 10000 || b.Plan != 15000 || b.Rest != 3000 || b.Total != 0 ||
		after.Months[0].End-before.Months[0].End != -3000 || after.Months[1].Budgets[0].Plan != 10000 {
		t.Fatalf("average/partial spent: %+v, months %+v", b, after.Months)
	}
	with := planning.Project(f, "2026-11-30", 1)
	f.BudgetExtras = nil
	without := planning.Project(f, "2026-11-30", 1)
	if with.Months[0].End != without.Months[0].End || with.Months[1].End != without.Months[1].End {
		t.Error("last-day extra reserved spending after the month ended")
	}
}

func TestBudgetExtraWithoutHistory(t *testing.T) {
	f := planning.Facts{Balance: 100000, BalanceDate: "2026-11-18",
		BudgetExtras: []planning.FactBudgetExtra{{Category: 3, Month: "2026-12", Amount: 20000}}}
	out := planning.Project(f, "2026-11-18", 2)
	if len(out.Months[0].Budgets) != 0 || len(out.Months[2].Budgets) != 0 || len(out.Months[1].Budgets) != 1 {
		t.Fatalf("extra-only category: %+v", out.Months)
	}
	if b := out.Months[1].Budgets[0]; b.CategoryID != 3 || b.Plan != 20000 || b.Average != 0 {
		t.Fatalf("extra without a base: %+v", b)
	}
}

func TestBudgetExtraForExactMonth(t *testing.T) {
	rows := []planning.FactBudgetExtra{{Category: 1, Month: "2026-12", Amount: 20000}}
	for _, c := range []struct {
		category int64
		month    string
		want     int64
	}{{1, "2026-11", 0}, {1, "2026-12", 20000}, {1, "2027-01", 0}, {2, "2026-12", 0}} {
		if got := planning.BudgetExtraFor(rows, c.category, c.month); got != c.want {
			t.Errorf("%d %s: %d, want %d", c.category, c.month, got, c.want)
		}
	}
}

func TestBudgetExtraLoaderAndReference(t *testing.T) {
	w := totalWorld(t, true)
	if _, err := w.db.Exec(`INSERT INTO budget_extras (account_id, category_id, month, amount) VALUES (?, ?, '2026-12', 20000)`, w.W1, w.cat["Boodschappen"]); err != nil {
		t.Fatal(err)
	}
	before := fcForecast(t, w.db, w.W1, fcToday, 2)
	i := slices.IndexFunc(before.Months[1].Budgets, func(b planning.Budget) bool { return b.CategoryID == w.cat["Boodschappen"] })
	if i < 0 || before.Months[1].Budgets[i].Total != 30000 || before.Months[1].Budgets[i].Plan != 24500 {
		t.Fatalf("loader did not apply December extra: %+v", before.Months[1].Budgets)
	}
	now, _ := time.Parse(time.DateOnly, fcToday)
	ref, err := planning.LoadBudgetReference(context.Background(), w.db, ledger.New(w.db), 1, w.W1, fcToday, now)
	if err != nil {
		t.Fatal(err)
	}
	categories := ref.In("2026-12")
	i = slices.IndexFunc(categories, func(c planning.RefCategory) bool { return c.CategoryID == w.cat["Boodschappen"] })
	if i < 0 || categories[i].Reference != 30000 || categories[i].MonthExtra != 20000 {
		t.Fatalf("reference differs from effective fixed total: %+v", categories)
	}
	if _, err := w.db.Exec(`UPDATE categories SET archived_at = '2026-11-18T00:00:00Z' WHERE id = ?`, w.cat["Boodschappen"]); err != nil {
		t.Fatal(err)
	}
	paused := fcForecast(t, w.db, w.W1, fcToday, 2)
	for _, b := range paused.Months[1].Budgets {
		if b.CategoryID == w.cat["Boodschappen"] && (b.MonthExtra != 0 || b.Total != 0) {
			t.Fatalf("archived budget extra still active: %+v", b)
		}
	}
}

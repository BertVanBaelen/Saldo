package ledger_test

import (
	"context"
	"database/sql"
	"maps"
	"slices"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// rrWorld adds receivable rows (1.1, plan §4a) to reportWorld in months its
// oracle leaves empty (August and September 2026), all on rwZicht. The
// receivable tables are filled with direct SQL, as plan 1.1-4 asks, so the
// test does not depend on the ledger writes of 1.1-2. Names are invented.
//
//	a1 2026-08-10 -5000 cat 3: Anna owes 2500, Bram 1500 (owed 4000, own share 1000)
//	a2 2026-08-15 -2000 cat 3: Chris owes 2000 (own share 0)
//	a4 2026-08-20 -3000 uncategorised: Dirk owes 1000 (own share 2000)
//	p1 2026-09-05 +1500 uncategorised: 1500 linked to Bram (fully linked)
//	p2 2026-09-20 +3000 uncategorised: 1000 linked to Anna (2000 stays income)
//	c1 2026-09-25 +700 cat 7: an ordinary income row
func rrWorld(t *testing.T) (*sql.DB, *ledger.Store, map[string]int64) {
	t.Helper()
	d, s, ids := reportWorld(t)
	exec := func(q string, args ...any) int64 {
		t.Helper()
		res, err := d.Exec(q, args...)
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		id, _ := res.LastInsertId()
		return id
	}
	for _, r := range []struct {
		name, date string
		amount     int64
		category   any
	}{
		{"a1", "2026-08-10", -5000, 3},
		{"a2", "2026-08-15", -2000, 3},
		{"a4", "2026-08-20", -3000, nil},
		{"p1", "2026-09-05", 1500, nil},
		{"p2", "2026-09-20", 3000, nil},
		{"c1", "2026-09-25", 700, 7},
	} {
		ids[r.name] = exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key, category_id)
			VALUES (?, ?, ?, ?, 'booked', ?, ?)`, rwZicht, r.amount, r.date, r.name, "rr-"+r.name, r.category)
	}
	person := map[string]int64{}
	for _, n := range []string{"Anna", "Bram", "Chris", "Dirk"} {
		person[n] = exec(`INSERT INTO receivable_people (account_id, name) VALUES (?, ?)`, rwZicht, n)
	}
	share := func(anchor, who string, amount int64) int64 {
		var r int64
		if err := d.QueryRow(`SELECT id FROM receivables WHERE transaction_id = ?`, ids[anchor]).Scan(&r); err == sql.ErrNoRows {
			r = exec(`INSERT INTO receivables (transaction_id, split_mode) VALUES (?, 'custom')`, ids[anchor])
		} else if err != nil {
			t.Fatal(err)
		}
		return exec(`INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (?, ?, ?)`, r, person[who], amount)
	}
	ids["share-anna"] = share("a1", "Anna", 2500)
	ids["share-bram"] = share("a1", "Bram", 1500)
	ids["share-chris"] = share("a2", "Chris", 2000)
	ids["share-dirk"] = share("a4", "Dirk", 1000)
	ids["link-p1"] = exec(`INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (?, ?, 1500, 'manual')`, ids["share-bram"], ids["p1"])
	exec(`INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (?, ?, 1000, 'auto')`, ids["share-anna"], ids["p2"])
	return d, s, ids
}

// rrMonths is ReportMonths for August and September 2026 on rwZicht.
func rrMonths(t *testing.T, s *ledger.Store, detail bool) map[string]ledger.ReportTotals {
	t.Helper()
	r, err := s.ReportMonths(context.Background(), bert, ledger.ReportQuery{AccountID: rwZicht, From: "2026-08", To: "2026-09", Now: reportNow, Detail: detail})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]ledger.ReportTotals{}
	for _, m := range r.Months {
		out[m.Month] = m.ReportTotals
	}
	return out
}

// rrCheck compares the two months with the expected income and expenses, and
// proves ReportRange equals ReportMonths: each month as a range, and the two
// months as one range against their sum, with and without detail.
func rrCheck(t *testing.T, label string, s *ledger.Store, want map[string]ledger.ReportTotals) {
	t.Helper()
	ctx := context.Background()
	months := rrMonths(t, s, false)
	for m, w := range want {
		got := months[m]
		if got.Income != w.Income || got.Saved != 0 || !maps.Equal(got.Expenses, w.Expenses) {
			t.Errorf("%s %s: income %d expenses %v, want income %d expenses %v", label, m, got.Income, got.Expenses, w.Income, w.Expenses)
		}
	}
	for _, detail := range []bool{false, true} {
		months := rrMonths(t, s, detail)
		for m, bounds := range map[string][2]string{"2026-08": {"2026-08-01", "2026-08-31"}, "2026-09": {"2026-09-01", "2026-09-30"}} {
			r, err := s.ReportRange(ctx, bert, "", rwZicht, bounds[0], bounds[1], detail)
			if err != nil {
				t.Fatal(err)
			}
			if !equalTotals(r.ReportTotals, months[m]) {
				t.Errorf("%s %s detail=%v: ReportRange %+v != ReportMonths %+v", label, m, detail, r.ReportTotals, months[m])
			}
		}
		r, err := s.ReportRange(ctx, bert, "", rwZicht, "2026-08-01", "2026-09-30", detail)
		if err != nil {
			t.Fatal(err)
		}
		if sum := sumRanges([]ledger.ReportTotals{months["2026-08"], months["2026-09"]}, detail); !equalTotals(r.ReportTotals, sum) {
			t.Errorf("%s two months detail=%v: ReportRange %+v != sum of months %+v", label, detail, r.ReportTotals, sum)
		}
	}
}

// rrDrill checks the drill-down rows behind a key, both through the test
// helper and through the real Transactions page (0.7-2).
func rrDrill(t *testing.T, label string, s *ledger.Store, ids map[string]int64, key, from, to string, want ...string) {
	t.Helper()
	wantIDs := []int64{}
	for _, n := range want {
		wantIDs = append(wantIDs, ids[n])
	}
	got, err := s.DrillDown(context.Background(), bert, "", rwZicht, from, to, key)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, wantIDs) {
		t.Errorf("%s drill-down %s: %v, want %v", label, key, got, wantIDs)
	}
	page := rrIDs(allTransactions(t, s, bert, ledger.TxQuery{AccountID: rwZicht, Category: key, From: from, To: to}))
	slices.Sort(page)
	if !slices.Equal(page, wantIDs) {
		t.Errorf("%s Transacties ?categorie=%s: %v, want %v", label, key, page, wantIDs)
	}
}

func rrIDs(list []ledger.Transaction) []int64 {
	return ids(list, func(t ledger.Transaction) int64 { return t.ID })
}

func rrTotals(income int64, expenses map[string]int64) ledger.ReportTotals {
	return ledger.ReportTotals{Income: income, Expenses: expenses}
}

// TestReportReceivables is plan 1.1-4's report table: an anchor counts only
// the own expense (own share + forgiven) on its own date, a linked repayment
// is no income, the unlinked rest is, a paid settlement changes nothing,
// forgiving restates the anchor's month, and a row that the delta brings to
// 0 is in no total and no drill-down.
func TestReportReceivables(t *testing.T) {
	d, s, ids := rrWorld(t)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	const aug, sep = "2026-08", "2026-09"
	augFrom, augTo, sepFrom, sepTo := "2026-08-01", "2026-08-31", "2026-09-01", "2026-09-30"

	// Paid 50, owed 40: expense 10, not 50; a2 is fully advanced (0); a4 keeps 20 in none.
	// September: p1 fully linked (not 15), p2's rest 20 plus c1's 7.
	rrCheck(t, "open", s, map[string]ledger.ReportTotals{
		aug: rrTotals(0, map[string]int64{"3": 1000, "none": 2000}),
		sep: rrTotals(2700, map[string]int64{}),
	})
	rrDrill(t, "open", s, ids, "3", augFrom, augTo, "a1")
	rrDrill(t, "open", s, ids, "none", augFrom, augTo, "a4")
	rrDrill(t, "open", s, ids, "income-none", sepFrom, sepTo, "p2")
	rrDrill(t, "open", s, ids, "income-7", sepFrom, sepTo, "c1")

	// The detail splits the same parts (0.8.1-1).
	if m := rrMonths(t, s, true); m[aug].Detail.Expenses["3"]["3"] != 1000 || m[sep].Detail.Income["none"] != 2000 || m[sep].Detail.Income["7"] != 700 {
		t.Errorf("detail: august %v, september %v", m[aug].Detail.Expenses, m[sep].Detail.Income)
	}

	// Forgive Anna's remainder (15 of 25, 10 linked): a1's own expense becomes 25, in August.
	// Chris pays cash: nothing changes, a2 stays out of every total and drill-down.
	exec(`INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (?, 'forgiven', 1500)`, ids["share-anna"])
	exec(`INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (?, 'paid', 2000)`, ids["share-chris"])
	rrCheck(t, "forgiven+paid", s, map[string]ledger.ReportTotals{
		aug: rrTotals(0, map[string]int64{"3": 2500, "none": 2000}),
		sep: rrTotals(2700, map[string]int64{}),
	})
	rrDrill(t, "forgiven+paid", s, ids, "3", augFrom, augTo, "a1")

	// Forgive Chris instead: a2 now has own expense 20 and is listed.
	exec(`UPDATE receivable_settlements SET kind = 'forgiven' WHERE share_id = ?`, ids["share-chris"])
	rrCheck(t, "forgiven twice", s, map[string]ledger.ReportTotals{
		aug: rrTotals(0, map[string]int64{"3": 4500, "none": 2000}),
		sep: rrTotals(2700, map[string]int64{}),
	})
	rrDrill(t, "forgiven twice", s, ids, "3", augFrom, augTo, "a1", "a2")

	// Undo p1's link: p1 is ordinary income again; August does not move.
	exec(`DELETE FROM receivable_links WHERE id = ?`, ids["link-p1"])
	rrCheck(t, "unlinked", s, map[string]ledger.ReportTotals{
		aug: rrTotals(0, map[string]int64{"3": 4500, "none": 2000}),
		sep: rrTotals(4200, map[string]int64{}),
	})
	rrDrill(t, "unlinked", s, ids, "income-none", sepFrom, sepTo, "p1", "p2")

	// Removing every receivable restores the bank amounts exactly.
	exec(`DELETE FROM receivables`)
	rrCheck(t, "removed", s, map[string]ledger.ReportTotals{
		aug: rrTotals(0, map[string]int64{"3": 7000, "none": 3000}),
		sep: rrTotals(5200, map[string]int64{}),
	})
}

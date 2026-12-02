package planning_test

import (
	"fmt"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/planning"
)

// TestMonthHigh is Month.High of plan 0.9.2-2: the highest end-of-day balance, the earliest day on a tie.
func TestMonthHigh(t *testing.T) {
	// December: the rent on the 1st is the low, the salary on the 25th the peak; the 26th to the 31st tie with it.
	salary := planning.Project(fcFacts(fcToday, []planning.FactItem{fcI(1, "Huur", "Huurbaas", -100000, 1), fcI(2, "Salaris", "Werkgever", 250000, 25)}), fcToday, 3)
	fcIdentities(t, salary)
	dec := salary.Months[1]
	fcCompare(t, "salary peak", fmt.Sprint(dec.Low.Date, " ", dec.High.Date, " ", dec.High.Balance == dec.End, " ", dec.High.Balance-dec.Low.Balance),
		"2026-12-01 2026-12-25 true 250000")
	// A flat month: every day ties, so the high is the low, day 1.
	flat := planning.Project(fcFacts(fcToday, nil), fcToday, 3)
	m := flat.Months[1]
	fcCompare(t, "flat month", fmt.Sprint(m.Low.Date, " ", m.High.Date, " ", m.High.Balance, " ", m.High.State), "2026-12-01 2026-12-01 100000 ok")
}

// spikeRows are booked rows of name on the 15th from May to October 2026, in category cat (0: uncategorised).
func spikeRows(name string, cat int64, amounts ...int64) []planning.FactRow {
	months := []string{"05", "06", "07", "08", "09", "10"}[6-len(amounts):]
	var rs []planning.FactRow
	for i, a := range amounts {
		rs = append(rs, fcR(int64(i+1), "2026-"+months[i]+"-15", a, name, cat))
	}
	return rs
}

// TestSpikeForecastAverage is hook 1 of plan 0.9.2-3: a budget-less category with one spike month in six plans the
// capped average and says so; with a budget row the plan is the budget, the average (capped) is still reported.
func TestSpikeForecastAverage(t *testing.T) {
	facts := fcFacts(fcToday, nil, spikeRows("Shop", 2, -10000, -10000, -10000, -10000, -10000, -90000)...)
	budget := func(f planning.AccountForecast) string {
		b := f.Months[1].Budgets
		if len(b) != 1 {
			return fmt.Sprintf("%+v", b)
		}
		return fmt.Sprint(b[0].Plan, " ", b[0].Source, " ", b[0].Average, " ", b[0].Capped)
	}
	f := planning.Project(facts, fcToday, 3)
	fcIdentities(t, f)
	fcCompare(t, "average", budget(f), "10000 average 10000 1") // uncapped 23333
	amount := int64(20000)
	facts.Budgets = []planning.FactBudget{{Category: 2, From: "2026-11", Amount: &amount}}
	fcCompare(t, "budget", budget(planning.Project(facts, fcToday, 3)), "20000 budget 10000 1")
	// Without the spike nothing is capped.
	flat := planning.Project(fcFacts(fcToday, nil, spikeRows("Shop", 2, -10000, -10000, -10000, -10000, -10000, -12000)...), fcToday, 3)
	fcCompare(t, "no spike", budget(flat), "10333 average 10333 0")
}

// TestSpikeItemAverage is hook 2 of plan 0.9.2-3: an item with the amount rule "gemiddelde" caps a spike row on its
// magnitude and keeps the sign; with fewer than 5 rows it is the plain mean.
func TestSpikeItemAverage(t *testing.T) {
	gym := func(amounts ...int64) int64 {
		it := fcI(1, "Gym", "Gym", -10000, 15)
		it.Average = true
		f := planning.Project(fcFacts(fcToday, []planning.FactItem{it}, spikeRows("Gym", 0, amounts...)...), fcToday, 3)
		fcIdentities(t, f)
		return fcLine(f.Months[1], "recurringOut")
	}
	if got := gym(-10000, -10000, -10000, -90000, -10000, -10000); got != -10000 { // uncapped -23333
		t.Errorf("six rows with a spike: %d, want -10000", got)
	}
	if got := gym(-10000, -10000, -90000, -10000); got != -30000 {
		t.Errorf("four rows: %d, want the plain mean -30000", got)
	}
	if got := gym(-10000, -10000, -10000, -12000, -10000, -10000); got != -10333 {
		t.Errorf("six rows without a spike: %d, want the plain mean -10333", got)
	}
}

package wealth

import (
	"reflect"
	"testing"
)

func c(n int64) *int64 { return &n }

func typed() Typed {
	return Typed{
		Points:    []TypedPoint{{"2026-01-10", 100000, nil}, {"2026-07-10", 163600, c(60000)}},
		Transfers: []Transfer{{"2026-03-01", 60000, 1}, {"2026-08-01", 5000, 1}},
	}
}

func checkAt(t *testing.T, l Line, want map[string][2]int64) {
	t.Helper()
	for day, w := range want {
		if v, o := l.At(day); v != w[0] || o != w[1] {
			t.Errorf("%s: %d, %d, want %v", day, v, o, w)
		}
	}
}

func checkGrowth(t *testing.T, lines []Line, from, to string, want int64) {
	t.Helper()
	if got := Growth(lines, from, to); got != want {
		t.Errorf("Growth(%q, %q) = %d, want %d", from, to, got, want)
	}
}

func checkOpening(t *testing.T, l Line, want map[[2]string]int64) {
	t.Helper()
	for days, want := range want {
		if got := l.Opening(days[0], days[1]); got != want {
			t.Errorf("Opening(%q, %q) = %d, want %d", days[0], days[1], got, want)
		}
	}
}

func checkPercent(t *testing.T, lines []Line, to string, want int64) {
	t.Helper()
	if got := Percent(lines, to); got == nil {
		t.Errorf("Percent(%q) = nil, want %d", to, want)
	} else if *got != want {
		t.Errorf("Percent(%q) = %d, want %d", to, *got, want)
	}
}

func TestTyped(t *testing.T) {
	l := typed()
	checkAt(t, l, map[string][2]int64{
		"2026-01-09": {0, 0}, "2026-01-10": {100000, 100000}, "2026-03-01": {160000, 160000},
		"2026-07-10": {163600, 160000}, "2026-08-01": {168600, 165000},
	})
	lines := []Line{l}
	checkGrowth(t, lines, "", "2026-08-01", 3600)
	checkGrowth(t, lines, "2026-03-01", "2026-08-01", 3600)
	checkGrowth(t, lines, "2026-07-10", "2026-08-01", 0)
	want := []string{"2026-01-10", "2026-03-01", "2026-08-01"}
	if got := l.OwnDays(); !reflect.DeepEqual(got, want) {
		t.Errorf("OwnDays = %v, want %v", got, want)
	}
}

// A transfer dated on or before the first point is already in its balance.
func TestTypedEarlyTransfers(t *testing.T) {
	l := Typed{
		Points:    []TypedPoint{{"2026-01-10", 100000, nil}},
		Transfers: []Transfer{{"2026-01-01", 700, 1}, {"2026-01-10", 800, 1}, {"2026-02-01", -30000, 1}},
	}
	checkAt(t, l, map[string][2]int64{"2026-01-10": {100000, 100000}, "2026-02-01": {70000, 70000}})
}

// Own money that a later point takes back was still in on the day of the transfer.
func TestPercentCountsTransferDays(t *testing.T) {
	l := Typed{
		Points:    []TypedPoint{{"2026-01-10", 1000, nil}, {"2026-07-10", 1100, c(0)}},
		Transfers: []Transfer{{"2026-03-01", 1000, 1}},
	}
	checkPercent(t, []Line{l}, "2026-07-10", 50)
}

func TestPercentRounding(t *testing.T) {
	for balance, want := range map[int64]int64{2001: 1, 1999: -1} {
		l := Typed{Points: []TypedPoint{{"2026-01-10", balance, c(2000)}}}
		checkPercent(t, []Line{l}, "2026-01-10", want)
	}
}

func TestTypedUnknown(t *testing.T) {
	l := Typed{Points: []TypedPoint{{"2026-01-10", 1000, nil}, {"2026-02-10", 2000, nil}}}
	checkAt(t, l, map[string][2]int64{"2026-02-10": {2000, 2000}})
	checkGrowth(t, []Line{l}, "", "2026-02-10", 0)
}

// What a period earned is unknown when an amount inside it, after its first day, has no own money filled in.
func TestUnknown(t *testing.T) {
	june, october, november := TypedPoint{"2026-06-03", 1200000, nil}, TypedPoint{"2026-10-02", 1250000, nil}, TypedPoint{"2026-11-18", 1293600, c(40000)}
	pot := Typed{Points: []TypedPoint{june, october, november}}
	checkGrowth(t, []Line{pot}, "", "2026-11-18", 3600)
	old := Typed{Points: []TypedPoint{{"2024-01-01", 1000, nil}, {"2024-06-01", 2000, nil}, {"2026-10-01", 2100, c(0)}}}
	first := []TypedPoint{june, {"2026-10-02", 1210000, c(0)}}
	for name, tc := range map[string]struct {
		line Typed
		from string
		want bool
	}{
		"nothing yet":                       {Typed{}, "", false},
		"savings, since the beginning":      {pot, "", true},
		"savings, 6 months":                 {pot, "2026-05-18", true},
		"savings, from that day itself":     {pot, "2026-10-02", false},
		"an old one, since the beginning":   {old, "", true},
		"an old one, 6 months":              {old, "2026-05-18", false},
		"first of savings":                  {Typed{Points: first}, "", false},
		"first of a fund, all":              {Typed{Points: first, Investment: true}, "", true},
		"first of a fund, 6 months":         {Typed{Points: first, Investment: true}, "2026-05-18", false},
		"first of a fund, filled in":        {Typed{Points: []TypedPoint{{"2026-06-03", 1000, c(800)}}, Investment: true}, "", false},
		"a later one of a fund, 6 months":   {Typed{Points: pot.Points, Investment: true}, "2026-05-18", true},
		"a fund that began before 6 months": {Typed{Points: old.Points[:1], Investment: true}, "2026-05-18", false},
	} {
		if got := Unknown([]Line{Typed{}, tc.line}, tc.from); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestTypedFund(t *testing.T) {
	l := Typed{Points: []TypedPoint{{"2026-01-10", 1200, c(1000)}, {"2026-02-10", 1300, c(0)}}}
	checkOpening(t, l, map[[2]string]int64{{"2026-01-09", "2026-01-10"}: 200, {"2026-01-10", "2026-02-10"}: 0, {"2025-01-01", "2026-01-09"}: 0})
	lines := []Line{l}
	checkGrowth(t, lines, "", "2026-02-10", 300)
	checkGrowth(t, lines, "2026-01-01", "2026-02-10", 100)
	// from the first day itself the line is already there
	checkGrowth(t, lines, "2026-01-10", "2026-02-10", 100)
	// not there yet at the end of the period: its opening is not a loss
	checkGrowth(t, lines, "2025-01-01", "2025-12-31", 0)
	checkPercent(t, lines, "2026-02-10", 300)
}

func TestTypedHistoryRemoved(t *testing.T) {
	l := typed()
	l.Transfers = nil
	checkGrowth(t, []Line{l}, "", "2026-08-01", 3600)
}

func TestPercentSameDay(t *testing.T) {
	lines := []Line{
		Typed{Points: []TypedPoint{{"2026-01-10", 1000, nil}, {"2026-02-10", 0, c(-1100)}}},
		Typed{Points: []TypedPoint{{"2026-02-10", 1100, nil}}},
	}
	checkGrowth(t, lines, "", "2026-02-10", 100)
	checkPercent(t, lines, "2026-02-10", 100)
}

func TestNothingYet(t *testing.T) {
	for _, lines := range [][]Line{nil, {Typed{}}} {
		if v, o := At(lines, "2026-01-01"); v != 0 || o != 0 {
			t.Errorf("At = %d, %d", v, o)
		}
		checkGrowth(t, lines, "", "2026-01-01", 0)
		checkGrowth(t, lines, "2025-01-01", "2026-01-01", 0)
		if p := Percent(lines, "2026-01-01"); p != nil {
			t.Errorf("Percent = %d, want nil", *p)
		}
		for _, from := range []string{"", "2025-12-01"} {
			if got := Chart(lines, from, "2026-01-01"); got == nil || len(got) != 0 {
				t.Errorf("Chart(%q) = %#v, want empty, not nil", from, got)
			}
		}
	}
}

func TestChart(t *testing.T) {
	lines := []Line{Typed{Points: []TypedPoint{{"2026-12-01", 1000, c(900)}}}}
	var want []Point
	for _, d := range []string{"2026-12-01", "2026-12-04", "2026-12-11", "2026-12-18", "2026-12-25"} {
		want = append(want, Point{d, 1000, 900})
	}
	for _, from := range []string{"2026-12-01", ""} {
		if got := Chart(lines, from, "2026-12-25"); !reflect.DeepEqual(got, want) {
			t.Errorf("Chart(%q) = %v, want %v", from, got, want)
		}
	}
}

func TestPeriodStart(t *testing.T) {
	for _, tc := range []struct {
		period, today, want string
		ok                  bool
	}{
		{"6m", "2026-08-31", "2026-02-28", true},
		{"6m", "2026-01-15", "2025-07-15", true},
		{"1y", "2028-02-29", "2027-02-28", true},
		{"all", "2026-08-31", "", true},
		{"x", "2026-08-31", "", false},
	} {
		if got, ok := PeriodStart(tc.period, tc.today); got != tc.want || ok != tc.ok {
			t.Errorf("PeriodStart(%q, %q) = %q, %v", tc.period, tc.today, got, ok)
		}
	}
}

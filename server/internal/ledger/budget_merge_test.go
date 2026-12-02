package ledger

import (
	"fmt"
	"strings"
	"testing"
)

// The budget sum of a merge or move (plan 0.9.2-7, README decision 18 as
// amended): two amounts add up, an "average" (no row or a NULL row) on either
// side makes the result the average. Examples A-H of the phase file, derived by
// hand under that rule; G (no receiver) is a database case in categories_test.go.
func TestBudgetSum(t *testing.T) {
	steps := func(s string) (out []budgetStep) { // "2026-01:4000 2026-07:-" (- is NULL)
		for _, f := range strings.Fields(s) {
			m, a, _ := strings.Cut(f, ":")
			st := budgetStep{month: m}
			if a != "-" {
				var v int64
				fmt.Sscan(a, &v)
				st.amount = &v
			}
			out = append(out, st)
		}
		return out
	}
	show := func(list []budgetStep) string {
		var out []string
		for _, s := range list {
			a := "-"
			if s.amount != nil {
				a = fmt.Sprint(*s.amount)
			}
			out = append(out, s.month+":"+a)
		}
		return strings.Join(out, " ")
	}
	for _, c := range []struct{ name, target, source, want string }{
		{"A interleaved: before 03 the target runs on its average", "2026-03:30000 2026-09:32000", "2026-01:4000 2026-07:5000",
			"2026-03:34000 2026-07:35000 2026-09:37000"},
		{"B a NULL on one side", "2026-05:20000", "2026-02:6000 2026-08:-", "2026-05:26000 2026-08:-"},
		{"C both end in NULL", "2026-02:10000 2026-06:-", "2026-01:3000 2026-06:-", "2026-02:13000 2026-06:-"},
		{"D redundant breakpoint", "2026-01:5000 2026-04:5000", "2026-01:5000", "2026-01:10000"},
		{"E an account with source rows only", "", "2026-01:4000 2026-07:5000", ""},
		{"E an account with target rows only", "2026-01:30000", "", ""},
		{"F a top becomes a sub", "2026-01:30000", "2026-01:4000", "2026-01:34000"},
		{"H zero next to an average", "", "2026-01:0", ""},
		{"H zero is an amount", "2026-01:0", "2026-01:0", "2026-01:0"},
		{"an amount again after the average", "2026-01:1000 2026-03:- 2026-05:2000", "2026-01:100", "2026-01:1100 2026-03:- 2026-05:2100"},
	} {
		if got := show(sumBudgets(steps(c.target), steps(c.source))); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// Package wealth says what an account was worth on a day and how much of that
// was the owner's own money. A day is YYYY-MM-DD, an amount is cents.
package wealth

import (
	"slices"
	"time"
)

// Line is one account over time.
type Line interface {
	Start() string                    // the first day, "" while there is nothing
	At(day string) (value, own int64) // at the end of the day; 0, 0 before Start
	Opening() int64                   // the gain it already had when it was added
	OwnDays() []string                // the days its own money changed, oldest first
	Unknown(from string) bool         // whether growth since the end of from ("" is all) misses a part it does not know
}

// Point is one day of a chart.
type Point struct {
	Date  string `json:"date"`
	Value int64  `json:"value"`
	Own   int64  `json:"own"`
}

// Start is the first day of any line, "" while there is nothing.
func Start(lines []Line) string {
	first := ""
	for _, l := range lines {
		if s := l.Start(); s != "" && (first == "" || s < first) {
			first = s
		}
	}
	return first
}

// At is the value and own money of all lines together at the end of a day.
func At(lines []Line, day string) (value, own int64) {
	for _, l := range lines {
		v, o := l.At(day)
		value, own = value+v, own+o
	}
	return value, own
}

// Growth is what the lines earned between the end of from and the end of to.
// An empty from is since the beginning, the openings included.
func Growth(lines []Line, from, to string) int64 {
	var total int64
	for _, l := range lines {
		start := l.Start()
		if start == "" || start > to {
			continue
		}
		value, own := l.At(to)
		total += value - own
		switch {
		case from == "":
		case start > from:
			// added inside the period: what it had already earned is not this period's
			total -= l.Opening()
		default:
			v, o := l.At(from)
			total -= v - o
		}
	}
	return total
}

// Unknown says whether the Growth from from on is not fully known for any of the lines.
func Unknown(lines []Line, from string) bool {
	return slices.ContainsFunc(lines, func(l Line) bool { return l.Unknown(from) })
}

// Percent is the growth since the beginning against the most own money that was
// in at the end of any day, in tenths of a percent; nil while none ever was.
func Percent(lines []Line, to string) *int64 {
	var days []string
	for _, l := range lines {
		days = append(days, l.OwnDays()...)
	}
	var most int64
	// shortcut: walks every trade again for every trade day, 0.1 s for 1500 trades on 1500 days; add up own money in one pass when that shows
	for _, day := range days {
		if day <= to {
			_, own := At(lines, day)
			most = max(most, own)
		}
	}
	if most == 0 {
		return nil
	}
	n, half := Growth(lines, "", to)*1000, most/2
	if n < 0 {
		half = -half
	}
	p := (n + half) / most
	return &p
}

// Chart gives from and then a point every 7 days, counted back from to. An empty
// from is the first day of any line.
func Chart(lines []Line, from, to string) []Point {
	first := Start(lines)
	if from == "" {
		from = first
	}
	points := []Point{}
	if first == "" || first > to || from > to {
		return points
	}
	add := func(day string) {
		value, own := At(lines, day)
		points = append(points, Point{day, value, own})
	}
	end, _ := time.Parse(time.DateOnly, to)
	for d := end; d.Format(time.DateOnly) > from; d = d.AddDate(0, 0, -7) {
		add(d.Format(time.DateOnly))
	}
	add(from)
	slices.Reverse(points)
	return points
}

// PeriodStart is the day a period of "6m", "1y" or "all" (which is "") starts;
// false for anything else.
func PeriodStart(period, today string) (string, bool) {
	months := map[string]int{"6m": 6, "1y": 12}[period]
	if months == 0 {
		return "", period == "all"
	}
	t, err := time.Parse(time.DateOnly, today)
	if err != nil {
		return "", false
	}
	// AddDate would run 31 August minus 6 months over into March
	month := time.Date(t.Year(), t.Month()-time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	last := month.AddDate(0, 1, -1).Day()
	return month.AddDate(0, 0, min(t.Day(), last)-1).Format(time.DateOnly), true
}

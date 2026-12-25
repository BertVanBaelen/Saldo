package wealth

import "slices"

// Typed is an account whose balance the owner types, with the transfers to it
// that Saldo recognised. Both are oldest first.
type Typed struct {
	Points    []TypedPoint
	Transfers []Transfer
}

// TypedPoint is one typed balance.
type TypedPoint struct {
	Date    string
	Balance int64
	// OwnIn is the own money put in since the previous point (on the first: up to
	// and including its day). nil is unknown, which counts as own money, never
	// as growth.
	OwnIn *int64
}

// Transfer is the net of one day; positive is into the account.
type Transfer struct {
	Date   string `json:"date"`
	Amount int64  `json:"amount"`
	Count  int    `json:"count"`
}

func (t Typed) Start() string {
	if len(t.Points) == 0 {
		return ""
	}
	return t.Points[0].Date
}

func (t Typed) At(day string) (value, own int64) {
	last := ""
	for _, p := range t.Points {
		if p.Date > day {
			break
		}
		in := p.Balance - value
		if p.OwnIn != nil {
			in = *p.OwnIn
		}
		value, own, last = p.Balance, own+in, p.Date
	}
	if last == "" {
		return 0, 0
	}
	// a transfer up to the last typed day is already in that balance
	for _, tr := range t.Transfers {
		if tr.Date > last && tr.Date <= day {
			value, own = value+tr.Amount, own+tr.Amount
		}
	}
	return value, own
}

func (t Typed) Opening() int64 {
	value, own := t.At(t.Start())
	return value - own
}

// Unknown: the first amount does not count, there was nothing before it to grow.
func (t Typed) Unknown() bool {
	return len(t.Points) > 0 && slices.ContainsFunc(t.Points[1:], func(p TypedPoint) bool { return p.OwnIn == nil })
}

func (t Typed) OwnDays() []string {
	var days []string
	for _, p := range t.Points {
		days = append(days, p.Date)
	}
	for _, tr := range t.Transfers {
		days = append(days, tr.Date)
	}
	slices.Sort(days)
	var changed []string
	var before int64
	for _, day := range slices.Compact(days) {
		if _, own := t.At(day); own != before {
			changed, before = append(changed, day), own
		}
	}
	return changed
}

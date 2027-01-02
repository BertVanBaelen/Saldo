package wealth

import (
	"maps"
	"math"
	"math/bits"
	"slices"
	"sort"
	"time"
)

// Trade is one purchase or sale. A quantity is in millionths of a piece, a price
// per piece in hundredths of a cent.
type Trade struct {
	ID   int64
	Date string
	Sell bool
	// Opening: pieces that were already the owner's before this day, on which Saldo
	// first knows of them. Its price is what they were worth then, 0 when that is not
	// known, its amount what was paid for them.
	Opening         bool
	Quantity, Price int64
	Amount, Costs   int64 // cents; the amount is without the costs
}

// Close is the closing price of one day, never 0.
type Close struct {
	Date  string
	Price int64
}

// Holding is one share or ETF: its trades in any order, its closes oldest first.
type Holding struct {
	Trades []Trade
	Closes []Close
	// Unpriced: no price is linked yet, so its value is its own money.
	Unpriced bool
	// Short is the first day more was sold than held, as Oversold says, "" for none.
	// It is worked out once, for a chart asks the value of many days.
	Short string
}

// Holdings is an account whose value follows from its pieces.
type Holdings []Holding

// amountUnit is how many times a millionth of a piece at a hundredth of a cent
// goes into one cent.
const amountUnit = 1_000_000 * 100

// Amount is what a quantity costs at a price, in cents, half a cent up. Nothing
// or less is 0; more than fits is the largest amount there is.
func Amount(quantity, price int64) int64 {
	if quantity <= 0 || price <= 0 {
		return 0
	}
	hi, lo := bits.Mul64(uint64(quantity), uint64(price))
	lo, carry := bits.Add64(lo, amountUnit/2, 0)
	hi += carry
	// from here on the outcome is 2^63 or more
	if hi >= amountUnit/2 {
		return math.MaxInt64
	}
	cents, _ := bits.Div64(hi, lo, amountUnit)
	return int64(cents)
}

// PriceOf is Amount the other way round: the price per piece of what a quantity
// cost, half up. Nothing or less is 0; more than fits is the largest price there is.
func PriceOf(quantity, amount int64) int64 {
	if quantity <= 0 || amount <= 0 {
		return 0
	}
	hi, lo := bits.Mul64(uint64(amount), amountUnit)
	lo, carry := bits.Add64(lo, uint64(quantity)/2, 0)
	hi += carry
	if hi >= uint64(quantity) { // the outcome is 2^64 or more
		return math.MaxInt64
	}
	price, _ := bits.Div64(hi, lo, uint64(quantity))
	return int64(min(price, math.MaxInt64))
}

// own is what the trade adds to the own money.
func (t Trade) own() int64 {
	if t.Sell {
		return t.Costs - t.Amount
	}
	return t.Amount + t.Costs
}

// Quantity is what is held at the end of a day.
func (h Holding) Quantity(day string) int64 { return h.pieces(day, day) }

// pieces is what is held at the end of a day, with the trades at 0 up to the end
// of another day.
func (h Holding) pieces(day, free string) int64 {
	var held int64
	for _, t := range h.Trades {
		until := day
		if t.Price == 0 && t.Amount == 0 {
			until = free
		}
		switch {
		case t.Date > until:
		case t.Sell:
			held -= t.Quantity
		default:
			held += t.Quantity
		}
	}
	return held
}

// PriceOn is the price that counts on a day and the day it is from: the last
// known one, of a close or of a trade. When that is more than 10 days old and a
// close follows within 10 days, it is that close: else a year could start from a
// purchase price of long ago.
func (h Holding) PriceOn(day string) (price int64, date string, ok bool) {
	var last Trade
	for _, t := range h.Trades {
		if t.Price > 0 && t.Date <= day && (t.Date > last.Date || t.Date == last.Date && t.ID > last.ID) {
			last = t
		}
	}
	price, date = last.Price, last.Date
	next := sort.Search(len(h.Closes), func(i int) bool { return h.Closes[i].Date > day })
	if next > 0 && h.Closes[next-1].Date >= date {
		price, date = h.Closes[next-1].Price, h.Closes[next-1].Date
	}
	if next < len(h.Closes) {
		d, _ := time.Parse(time.DateOnly, day)
		if date < d.AddDate(0, 0, -10).Format(time.DateOnly) && h.Closes[next].Date <= d.AddDate(0, 0, 10).Format(time.DateOnly) {
			price, date = h.Closes[next].Price, h.Closes[next].Date
		}
	}
	return price, date, date != ""
}

// Oversold is the first day more is sold than held, with what was held before
// the sales of that day. Purchases come before sales on one day.
func (h Holding) Oversold() (day string, held int64, bad bool) {
	sold := map[string]int64{}
	for _, t := range h.Trades {
		if t.Sell {
			sold[t.Date] += t.Quantity
		}
	}
	for _, day := range slices.Sorted(maps.Keys(sold)) {
		if left := h.Quantity(day); left < 0 {
			return day, left + sold[day], true
		}
	}
	return "", 0, false
}

func (hs Holdings) Start() string {
	first := ""
	for _, h := range hs {
		for _, t := range h.Trades {
			if first == "" || t.Date < first {
				first = t.Date
			}
		}
	}
	return first
}

func (hs Holdings) At(day string) (value, own int64) {
	for _, h := range hs {
		v, o := h.at(day)
		value, own = value+v, own+o
	}
	return value, own
}

func (h Holding) at(day string) (value, own int64) {
	value, own = h.known(day)
	if h.Short == "" || day < h.Short {
		return value, own
	}
	// What the pieces cost that Saldo never saw bought is not known, so what was earned
	// stays that of the day before.
	d, _ := time.Parse(time.DateOnly, h.Short)
	v, o := h.known(d.AddDate(0, 0, -1).Format(time.DateOnly))
	return value, value - (v - o)
}

// known is the value and own money by the trades alone.
func (h Holding) known(day string) (value, own int64) {
	for _, t := range h.Trades {
		if t.Date <= day {
			own += t.own()
		}
	}
	if h.Quantity(day) <= 0 {
		return 0, own
	}
	price, from, ok := h.PriceOn(day)
	if h.Unpriced || !ok {
		// own money, never growth; below 0 it is a gain that is already cashed in
		return max(own, 0), own
	}
	// a split changes the pieces and the price together, so its line counts from
	// the first price that knows of it: else its pieces are growth until then
	// shortcut: a split together with another trade in the 10 days before the first
	// close puts the starting value of a period off (today's value and "Alles" are
	// right), weigh each trade by its own price if somebody ever has that.
	return Amount(h.pieces(day, from), price), own
}

func (hs Holdings) Opening(from, to string) int64 {
	var gain int64
	for _, h := range hs {
		if h.Unpriced {
			continue // worth its own money, also on that day
		}
		for _, t := range h.Trades {
			if h.Short != "" && t.Date >= h.Short {
				continue // the growth does not move any more
			}
			// without a price what was paid would be a loss from before
			if t.Opening && t.Price > 0 && t.Date > from && t.Date <= to {
				gain += Amount(t.Quantity, t.Price) - t.Amount
			}
		}
	}
	return gain
}

func (hs Holdings) OwnDays() []string {
	change := map[string]int64{}
	for _, h := range hs {
		for _, t := range h.Trades {
			change[t.Date] += t.own()
		}
	}
	maps.DeleteFunc(change, func(_ string, own int64) bool { return own == 0 })
	return slices.Sorted(maps.Keys(change))
}

// Unknown: what an unpriced holding earned is not known for any period, nor what one
// did of which more was sold than Saldo saw bought.
func (hs Holdings) Unknown(string) bool {
	return slices.ContainsFunc(hs, func(h Holding) bool { return h.Short != "" || h.Unpriced && len(h.Trades) > 0 })
}

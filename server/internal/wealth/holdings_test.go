package wealth

import (
	"math"
	"reflect"
	"testing"
)

// One piece in millionths, and one euro as a price in hundredths of a cent.
const piece, euro = 1_000_000, 10_000

func buy(day string, pieces, price int64) Trade {
	return Trade{Date: day, Quantity: pieces * piece, Price: price * euro, Amount: pieces * price * 100}
}

func sell(day string, pieces, price int64) Trade {
	t := buy(day, pieces, price)
	t.Sell = true
	return t
}

func TestAmount(t *testing.T) {
	for _, tc := range []struct{ quantity, price, want int64 }{
		{2_500_000, 1_184_000, 29600},
		{333_333, 1_005_000, 3350}, // 3349,99665 cents
		{1, 50_000_000, 1},         // exactly half a cent goes up
		{1, 49_999_999, 0},
		{0, 1_184_000, 0},
		{piece, 0, 0},
		{-piece, 1_184_000, 0},
		// a thousand million pieces at € 10.000.000, the most a purchase may be
		{1e15, 1e11, 1e18},
		// more than an amount can hold: the largest one, no panic and no minus
		{1e15, 1e12, math.MaxInt64},
		{math.MaxInt64, math.MaxInt64, math.MaxInt64},
	} {
		if got := Amount(tc.quantity, tc.price); got != tc.want {
			t.Errorf("Amount(%d, %d) = %d, want %d", tc.quantity, tc.price, got, tc.want)
		}
	}
}

func TestPriceOf(t *testing.T) {
	for _, tc := range []struct{ quantity, amount, want int64 }{
		{10 * piece, 91837, 918370},
		{333_333, 3350, 1_005_001}, // 1005001,005
		{2 * piece, 1, 50},
		{3 * piece, 5, 167}, // 166,67
		{0, 100, 0},
		{piece, 0, 0},
		{1, 1e12, math.MaxInt64}, // more than a price can hold
		{1e15, 1e12, 100_000},
	} {
		if got := PriceOf(tc.quantity, tc.amount); got != tc.want {
			t.Errorf("PriceOf(%d, %d) = %d, want %d", tc.quantity, tc.amount, got, tc.want)
		}
	}
}

func TestPriceOn(t *testing.T) {
	first, second := buy("2026-03-02", 1, 51), buy("2026-03-02", 1, 52)
	first.ID, second.ID = 1, 2
	h := Holding{
		Trades: []Trade{sell("2026-05-06", 1, 64), sell("2026-05-04", 1, 63), buy("2026-03-03", 1, 0), second, first},
		Closes: []Close{{"2026-03-22", 60 * euro}, {"2026-04-12", 61 * euro}, {"2026-05-04", 62 * euro}},
	}
	for _, tc := range []struct {
		day   string
		price int64
		date  string
	}{
		{"2026-03-01", 0, ""},
		{"2026-03-02", 52, "2026-03-02"}, // the last one entered that day
		{"2026-03-03", 52, "2026-03-02"}, // a price of 0 is not a known one
		{"2026-03-12", 52, "2026-03-02"}, // 10 days old
		{"2026-03-13", 60, "2026-03-22"}, // 11 days old
		{"2026-04-01", 60, "2026-03-22"},
		{"2026-04-02", 61, "2026-04-12"}, // follows after 10 days
		{"2026-04-23", 61, "2026-04-12"}, // follows after 11 days
		{"2026-04-24", 62, "2026-05-04"},
		{"2026-05-04", 62, "2026-05-04"}, // a closing price beats the sale of that day
		{"2026-05-06", 64, "2026-05-06"},
	} {
		price, date, ok := h.PriceOn(tc.day)
		if price != tc.price*euro || date != tc.date || ok != (tc.date != "") {
			t.Errorf("%s: %d, %q, %v, want %d, %q", tc.day, price, date, ok, tc.price*euro, tc.date)
		}
	}
}

// Every amount here is a whole number of cents, so nothing is rounded:
//
//	2 February  10 × € 100,00 = 100000, own 100000 + 250 costs = 100250
//	1 June      5 × € 140,00 = 70000, after 250 costs 69750 comes back
//	            own 100250 − 69750 = 30500, and 5 × € 140,00 = 70000 is left
//	growth      70000 − 30500 = 39500: 10 × € 40,00 = 40000, minus twice 250
//	percent     39500 × 1000 ÷ 100250 = 394,01
func TestHalfSold(t *testing.T) {
	bought, sold := buy("2026-02-02", 10, 100), sell("2026-06-01", 5, 140)
	bought.Costs, sold.Costs = 250, 250
	l := Holdings{{
		Trades: []Trade{sold, bought},
		Closes: []Close{{"2026-02-02", 100 * euro}, {"2026-06-01", 140 * euro}, {"2026-12-24", 140 * euro}},
	}}
	checkAt(t, l, map[string][2]int64{
		"2026-02-01": {0, 0}, "2026-02-02": {100000, 100250},
		"2026-06-01": {70000, 30500}, "2026-12-25": {70000, 30500},
	})
	checkGrowth(t, []Line{l}, "", "2026-12-25", 39500)
	checkPercent(t, []Line{l}, "2026-12-25", 394)
}

// Whole cents again, only the price of the day decides:
//
//	10 December 2025  the purchase is years old, 29 December is 19 days off: 10 × € 50 = 50000
//	25 December 2025  29 December follows within 10 days: 10 × € 100 = 100000
//	25 December 2026  the close of the day before: 10 × € 110 = 110000
//	the year          (110000 − 50000) − (100000 − 50000) = 10000
//	all               110000 − 50000 = 60000
func TestOldPurchase(t *testing.T) {
	l := Holdings{{
		Trades: []Trade{buy("2020-05-04", 10, 50)},
		Closes: []Close{{"2025-12-29", 100 * euro}, {"2026-12-24", 110 * euro}},
	}}
	checkAt(t, l, map[string][2]int64{"2025-12-10": {50000, 50000}, "2025-12-25": {100000, 50000}})
	checkGrowth(t, []Line{l}, "2025-12-25", "2026-12-25", 10000)
	checkGrowth(t, []Line{l}, "", "2026-12-25", 60000)
}

// Half a piece at € 100,01 is 5000,5 cents, so 5001 was paid, three times: 15003.
// The value is rounded once: 1,5 × € 100,01 = 15001,5 is 15002, not 15003.
func TestValueIsRoundedOnce(t *testing.T) {
	half := Trade{Date: "2026-01-05", Quantity: piece / 2, Price: 1_000_100, Amount: 5001}
	checkAt(t, Holdings{{Trades: []Trade{half, half, half}}}, map[string][2]int64{"2026-01-05": {15002, 15003}})
}

// A line at € 0 changes the pieces and with them the price, so its pieces count
// from the first price of that day or later. 29 May 2026 is a Friday.
func TestSplit(t *testing.T) {
	first, more := buy("2026-01-05", 60, 100), buy("2026-05-30", 60, 0)
	friday, monday := Close{"2026-05-29", 100 * euro}, Close{"2026-06-01", 50 * euro}
	same := [2]int64{600000, 600000}
	for name, tc := range map[string]struct {
		trades []Trade
		closes []Close
		want   map[string][2]int64
	}{
		"on a Saturday": {
			[]Trade{first, more}, []Close{friday, monday, {"2026-06-02", 55 * euro}},
			map[string][2]int64{"2026-05-29": same, "2026-05-30": same, "2026-05-31": same, "2026-06-01": same, "2026-06-02": {660000, 600000}},
		},
		"on a Monday, before its close is there": {
			[]Trade{first, buy("2026-06-01", 60, 0)}, []Close{friday}, map[string][2]int64{"2026-06-01": same},
		},
		"on a Monday, after its close": {
			[]Trade{first, buy("2026-06-01", 60, 0)}, []Close{friday, monday}, map[string][2]int64{"2026-06-01": same},
		},
		// the sale is a price itself: 90 × € 50, and 30 × € 50 came back
		"a sale before the next close": {
			[]Trade{first, more, sell("2026-06-01", 30, 50)}, []Close{friday}, map[string][2]int64{"2026-06-01": {450000, 450000}},
		},
		"a second one, after the first has its price": {
			[]Trade{first, more, buy("2026-06-02", 120, 0)}, []Close{friday, monday, {"2026-06-03", 25 * euro}},
			map[string][2]int64{"2026-06-01": same, "2026-06-02": same, "2026-06-03": same},
		},
		"two before a price": {
			[]Trade{first, more, buy("2026-05-31", 120, 0)}, []Close{friday, {"2026-06-01", 25 * euro}},
			map[string][2]int64{"2026-05-30": same, "2026-05-31": same, "2026-06-01": same},
		},
		"long before the first close": {
			[]Trade{buy("2020-05-04", 60, 100), buy("2022-05-04", 60, 0)}, []Close{monday},
			map[string][2]int64{"2022-05-03": same, "2022-05-04": same, "2026-05-10": same, "2026-05-25": same, "2026-06-01": same},
		},
		// on 25 May the price of 1 June counts, and that is one of 120 pieces
		"between a day and the close that counts for it": {
			[]Trade{buy("2020-05-04", 60, 100), more}, []Close{monday}, map[string][2]int64{"2026-05-10": same, "2026-05-25": same, "2026-05-30": same},
		},
		"fewer pieces: 60 at € 100 become 30 at € 200": {
			[]Trade{first, sell("2026-05-30", 30, 0)}, []Close{friday, {"2026-06-01", 200 * euro}},
			map[string][2]int64{"2026-05-30": same, "2026-06-01": same},
		},
		"only free pieces": {
			[]Trade{more}, []Close{friday, monday}, map[string][2]int64{"2026-05-30": {0, 0}, "2026-06-01": {300000, 0}},
		},
		"all of it given away": {
			[]Trade{first, sell("2026-05-30", 60, 0)}, []Close{friday}, map[string][2]int64{"2026-05-30": {0, 600000}},
		},
		// not free, only its price is unknown: waiting would show what was paid as a loss
		"paid for, without a price": {
			[]Trade{first, {Date: "2026-05-30", Quantity: 10 * piece, Amount: 80000}}, []Close{friday}, map[string][2]int64{"2026-05-30": {700000, 680000}},
		},
	} {
		t.Run(name, func(t *testing.T) {
			checkAt(t, Holdings{{Trades: tc.trades, Closes: tc.closes}}, tc.want)
		})
	}
	// held, and for sale, from the day itself
	h := Holding{Trades: []Trade{first, more, sell("2026-05-30", 120, 50)}}
	if day, held, bad := h.Oversold(); bad {
		t.Errorf("Oversold = %q, %d", day, held)
	}
}

func TestReinvested(t *testing.T) {
	l := Holdings{
		{Trades: []Trade{buy("2026-01-05", 10, 100), sell("2026-06-01", 10, 110)}},
		{Trades: []Trade{buy("2026-06-01", 11, 100)}},
	}
	checkAt(t, l, map[string][2]int64{"2026-06-01": {110000, 100000}})
	checkPercent(t, []Line{l}, "2026-06-01", 100)
	if got, want := l.OwnDays(), []string{"2026-01-05"}; !reflect.DeepEqual(got, want) {
		t.Errorf("OwnDays = %v, want %v", got, want)
	}
}

func TestSoldOut(t *testing.T) {
	l := Holdings{{
		Trades: []Trade{buy("2026-01-05", 10, 100), sell("2026-06-01", 10, 120)},
		Closes: []Close{{"2026-12-24", 200 * euro}},
	}}
	checkAt(t, l, map[string][2]int64{"2026-12-25": {0, -20000}})
	checkGrowth(t, []Line{l}, "", "2026-12-25", 20000)
}

func TestSameDay(t *testing.T) {
	in, out := buy("2026-03-03", 5, 100), sell("2026-03-03", 5, 100)
	for _, trades := range [][]Trade{{in, out}, {out, in}} {
		if day, held, bad := (Holding{Trades: trades}).Oversold(); bad {
			t.Errorf("Oversold = %q, %d", day, held)
		}
	}
}

func TestOversold(t *testing.T) {
	for name, trades := range map[string][]Trade{
		"one sale":            {sell("2026-03-03", 6, 100), buy("2026-02-02", 5, 100)},
		"two sales":           {buy("2026-02-02", 5, 100), sell("2026-03-03", 3, 100), sell("2026-03-03", 3, 100)},
		"bought in two steps": {buy("2026-02-02", 3, 100), sell("2026-03-03", 6, 100), buy("2026-03-03", 2, 100)},
		"covered too late":    {buy("2026-02-02", 5, 100), sell("2026-03-03", 6, 100), buy("2026-03-04", 9, 100)},
	} {
		if day, held, bad := (Holding{Trades: trades}).Oversold(); day != "2026-03-03" || held != 5*piece || !bad {
			t.Errorf("%s: %q, %d, %v", name, day, held, bad)
		}
	}
}

// More pieces sold than Saldo ever saw bought, because they came from another broker, say.
// What those cost is not known here, so from that day on the growth stands still.
func TestSoldUnseen(t *testing.T) {
	const before, after = "2025-12-31", "2026-06-10"
	first, all := buy("2026-01-05", 10, 100), sell("2026-06-01", 25, 120)
	worth := func(price int64) []Close { return []Close{{"2026-05-29", price * euro}} }
	opening := buy("2026-01-05", 10, 120)
	opening.Opening, opening.Amount = true, 100000
	late := buy("2026-07-01", 15, 130)
	late.Opening, late.Amount = true, 150000
	moved := Trade{Date: "2026-03-02", Quantity: 15 * piece, Amount: 150000}
	for name, c := range map[string]struct {
		h                  Holding
		total, year, since int64 // since the beginning, a day before the first purchase, and after the sale
		unknown            bool
	}{
		"a gain":                {Holding{Trades: []Trade{first, all}, Closes: worth(120)}, 20000, 20000, 0, true},
		"a loss":                {Holding{Trades: []Trade{first, sell("2026-06-01", 25, 20)}, Closes: worth(20)}, -80000, -80000, 0, true},
		"one piece too many":    {Holding{Trades: []Trade{first, sell("2026-06-01", 11, 500)}, Closes: worth(500)}, 400000, 400000, 0, true},
		"sold on day one":       {Holding{Trades: []Trade{all}}, 0, 0, 0, true},
		"bought back":           {Holding{Trades: []Trade{first, all, buy("2026-07-01", 15, 50)}, Closes: worth(120)}, 20000, 20000, 0, true},
		"bought more":           {Holding{Trades: []Trade{first, all, buy("2026-07-01", 20, 50)}, Closes: worth(120)}, 20000, 20000, 0, true},
		"a Beginstand":          {Holding{Trades: []Trade{opening, all}, Closes: worth(120)}, 20000, 0, 0, true},
		"filled in too late":    {Holding{Trades: []Trade{first, all, late}, Closes: worth(120)}, 20000, 20000, 0, true},
		"without a price":       {Holding{Trades: []Trade{first, all}, Unpriced: true}, 0, 0, 0, true},
		"filled in, € 100 each": {Holding{Trades: []Trade{first, moved, all}, Closes: worth(120)}, 50000, 50000, 0, false},
	} {
		c.h.Short, _, _ = c.h.Oversold()
		lines := []Line{Holdings{c.h}}
		for from, want := range map[string]int64{"": c.total, before: c.year, after: c.since} {
			if got := Growth(lines, from, "2026-12-25"); got != want {
				t.Errorf("%s: growth from %q = %d, want %d", name, from, got, want)
			}
		}
		if Unknown(lines, "") != c.unknown {
			t.Errorf("%s: unknown = %v", name, !c.unknown)
		}
	}
	// the value stays what Saldo knows of: 5 pieces, own money without the 200 earned before
	again := Holding{Trades: []Trade{first, all, buy("2026-07-01", 20, 50)}, Closes: worth(120), Short: "2026-06-01"}
	checkAt(t, Holdings{again}, map[string][2]int64{"2026-05-31": {120000, 100000}, "2026-06-01": {0, -20000}, "2026-07-01": {25000, 5000}})
}

func TestUnpriced(t *testing.T) {
	first, second := buy("2026-01-05", 10, 100), buy("2026-02-02", 10, 200)
	second.Costs = 250
	l := Holdings{{Trades: []Trade{first, second}, Unpriced: true}}
	checkAt(t, l, map[string][2]int64{"2026-01-05": {100000, 100000}, "2026-02-02": {300250, 300250}})
	checkGrowth(t, []Line{l}, "", "2026-12-25", 0)

	// more came back than ever went in: that much is certainly earned
	half := Holdings{{Trades: []Trade{first, sell("2026-06-01", 5, 250)}, Unpriced: true}}
	checkAt(t, half, map[string][2]int64{"2026-06-01": {0, -25000}})
	// nothing left: what did not come back is lost, not still there
	gone := Holdings{{Trades: []Trade{first, sell("2026-06-01", 10, 80)}, Unpriced: true}}
	checkAt(t, gone, map[string][2]int64{"2026-06-01": {0, 20000}})

	for _, from := range []string{"", "2025-12-25", "2026-06-25"} {
		if !l.Unknown(from) {
			t.Errorf("Unknown(%q) = false", from)
		}
		for name, known := range map[string]Holdings{"priced": {{Trades: []Trade{first}}}, "no trades": {{Unpriced: true}}} {
			if known.Unknown(from) {
				t.Errorf("%s: Unknown(%q) = true", name, from)
			}
		}
	}
}

// Pieces without any known price count for their own money, not as a loss.
func TestNoPriceKnown(t *testing.T) {
	moved := Trade{Date: "2026-01-05", Quantity: 10 * piece, Amount: 40000}
	l := Holdings{{Trades: []Trade{moved}, Closes: []Close{{"2026-06-01", 60 * euro}}}}
	checkAt(t, l, map[string][2]int64{"2026-01-05": {40000, 40000}, "2026-06-01": {60000, 40000}})
}

func TestOpening(t *testing.T) {
	line := buy("2026-01-05", 100, 60)
	line.Opening = true
	// a later purchase, booked 100 below pieces × price: no opening gain
	later := buy("2026-02-02", 1, 60)
	later.Amount = 5900
	h := Holding{Trades: []Trade{line, later}, Closes: []Close{{"2026-12-24", 70 * euro}}}
	checkOpening(t, Holdings{h}, map[[2]string]int64{{"", "2026-12-25"}: 0})
	line.Amount = 400000
	h.Trades = []Trade{line, later}
	checkOpening(t, Holdings{h}, map[[2]string]int64{{"", "2026-12-25"}: 200000, {"2026-01-04", "2026-01-05"}: 200000, {"2026-01-05", "2026-12-25"}: 0, {"", "2026-01-04"}: 0})
	// 101 × € 70 = 707000, own 400000 + 5900; the 200000 from before is in "all" only
	checkGrowth(t, []Line{Holdings{h}}, "", "2026-12-25", 301100)
	checkGrowth(t, []Line{Holdings{h}}, "2025-12-25", "2026-12-25", 101100)
	// without a price its value is its own money, so there is no opening to take off
	h.Unpriced = true
	checkGrowth(t, []Line{Holdings{h}}, "2025-12-25", "2026-12-25", 0)
}

// Pieces that came from elsewhere long after the first purchase: what they had gained
// before that day is in "all" only.
func TestMovedIn(t *testing.T) {
	// 100 at € 120, and on 14 November 50 more that are worth € 6.000 and were bought for € 2.500
	moved := Trade{Date: "2026-11-14", Opening: true, Quantity: 50 * piece, Price: 120 * euro, Amount: 250000}
	h := Holding{Trades: []Trade{buy("2025-03-02", 100, 120), moved}, Closes: []Close{{"2026-11-13", 120 * euro}, {"2026-11-20", 130 * euro}}}
	l := Holdings{h}
	checkAt(t, l, map[string][2]int64{"2026-11-13": {1200000, 1200000}, "2026-11-14": {1800000, 1450000}, "2026-11-20": {1950000, 1450000}})
	checkGrowth(t, []Line{l}, "", "2026-11-14", 350000)
	checkGrowth(t, []Line{l}, "2026-05-14", "2026-11-14", 0)
	checkGrowth(t, []Line{l}, "2025-01-01", "2026-11-14", 0) // the account began inside the period too
	checkGrowth(t, []Line{l}, "2026-05-20", "2026-11-13", 0) // it is still to come
	checkGrowth(t, []Line{l}, "2026-05-20", "2026-11-20", 150000)
	checkGrowth(t, []Line{l}, "2026-11-14", "2026-11-20", 150000) // it was there already

	// No price known on that day: the € 2.500 is no loss from before it.
	moved.Price = 0
	l = Holdings{{Trades: []Trade{h.Trades[0], moved}, Closes: h.Closes}}
	checkOpening(t, l, map[[2]string]int64{{"2026-05-20", "2026-11-20"}: 0})
}

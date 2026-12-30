package ledger

import (
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// What a "Beginstand" of 10 January is priced at.
func TestOpeningPrice(t *testing.T) {
	const day = "2026-01-10"
	c := func(date string) wealth.Close { return wealth.Close{Date: date, Price: 7} }
	trade := func(date string, price int64) Trade { return Trade{Date: date, Price: price, Origin: "saxo"} }
	for what, tc := range map[string]struct {
		closes []wealth.Close
		trades []Trade
		want   int64
	}{
		"nothing known":            {nil, nil, 0},
		"the last one before":      {[]wealth.Close{c("2025-12-01"), {Date: "2025-12-31", Price: 5}}, []Trade{trade(day, 9)}, 5},
		"too old":                  {[]wealth.Close{{Date: "2025-12-30", Price: 5}}, []Trade{trade("2026-03-01", 9)}, 9},
		"of that day":              {[]wealth.Close{{Date: "2026-01-09", Price: 5}, c(day)}, nil, 7},
		"a trade first":            {[]wealth.Close{c("2026-02-02")}, []Trade{trade("2026-03-01", 8), trade("2026-02-01", 9)}, 9},
		"a trade of that day":      {[]wealth.Close{c("2026-01-11")}, []Trade{trade(day, 9)}, 9},
		"a close first":            {[]wealth.Close{c("2026-01-31"), {Date: "2026-02-03", Price: 5}}, []Trade{trade("2026-02-01", 9)}, 7},
		"on one day":               {[]wealth.Close{c("2026-02-01")}, []Trade{trade("2026-02-01", 9)}, 7},
		"free pieces are no price": {nil, []Trade{trade("2026-02-01", 0), trade("2026-03-01", 9)}, 9},
		"its own is none either":   {nil, []Trade{{Date: day, Price: 3, Origin: "opening"}}, 0},
		"the old price of a split": {nil, []Trade{{ID: 2, Date: "2026-02-01", Price: 50, Origin: "saxo"}, {ID: 1, Date: "2026-02-01", Price: 100, Origin: "saxo"}}, 100},
		"a typed one counts":       {nil, []Trade{{Date: "2026-02-01", Price: 9, Origin: "typed"}}, 9},
		"what moved in does not":   {nil, []Trade{{Date: "2026-02-01", Price: 3, Origin: "difference"}, trade("2026-03-01", 9)}, 9},
	} {
		if got := openingPrice(day, tc.closes, tc.trades); got != tc.want {
			t.Errorf("%s: %d, want %d", what, got, tc.want)
		}
	}
}

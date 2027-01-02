package saxo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

const clientKey = marker + "|client-9_x+/=="

// reads is Saxo's API on this machine. Every call has a session of its own, and
// answer gets the address as it was asked, without that of the host.
type reads struct {
	t      *testing.T
	api    OpenAPI
	asked  []string
	given  int // sessions
	answer func(n int, address string) (status int, body string)
}

func newReads(t *testing.T, answer func(n int, address string) (int, string)) *reads {
	r := &reads{t: t, answer: answer}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if want := fmt.Sprintf("Bearer %s-access-%d", marker, r.given); q.Method != http.MethodGet || q.Header.Get("Authorization") != want {
			t.Errorf("%s %s with %q, want %q", q.Method, q.RequestURI, q.Header.Get("Authorization"), want)
		}
		r.asked = append(r.asked, strings.TrimPrefix(q.RequestURI, "/openapi/"))
		status, body := r.answer(len(r.asked), r.asked[len(r.asked)-1])
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
	t.Cleanup(s.Close)
	r.api = OpenAPI{API: s.URL + "/openapi"}
	return r
}

func (r *reads) session(context.Context) (Session, error) {
	r.given++
	return Session{Access: fmt.Sprintf("%s-access-%d", marker, r.given)}, nil
}

func body(rows ...string) string { return `{"Data":[` + strings.Join(rows, ",") + `]}` }

func TestClientKey(t *testing.T) {
	var says string
	r := newReads(t, func(int, string) (int, string) { return 200, says })
	says = `{"ClientId":"9","ClientKey":"` + clientKey + `","Name":"x"}`
	if key, err := r.api.ClientKey(ctx, r.session); err != nil || key != clientKey {
		t.Errorf("%q, %v", key, err)
	}
	if !slices.Equal(r.asked, []string{"port/v1/clients/me"}) {
		t.Errorf("asked %q", r.asked)
	}
	for _, bad := range []string{`""`, `null`, `9`, `"../geheim"`, `"a b"`, `"a?b"`, `"a%2Fb"`, `"` + strings.Repeat("x", 101) + `"`} {
		says = `{"ClientKey":` + bad + `}`
		key, err := r.api.ClientKey(ctx, r.session)
		if key != "" || !errors.Is(err, ErrOffline) {
			t.Errorf("%s was taken: %v", bad, err)
		}
		noLeak(t, err)
	}
}

func TestReadPages(t *testing.T) {
	trade := func(n int) string {
		return fmt.Sprintf(`{"TradeId":"%d","Uic":11,"AssetType":"Etf","TradeEventType":"Bought","TradeDate":"2026-03-02","Amount":1,"AccountCurrency":"EUR","BookedAmountAccountCurrency":-1}`, n)
	}
	full := make([]string, pageSize)
	for i := range full {
		full[i] = trade(i)
	}
	next := `,"__next":"https://geheim.example.com/openapi/x?$skip=9"}`
	with := func(b string) string { return strings.TrimSuffix(b, "}") + next }
	three := func(n int, _ string) (int, string) {
		switch n {
		case 1:
			return 200, body(full...) // as many as asked, and no word of more
		case 2:
			return 200, with(body(trade(100), trade(101))) // fewer, and more to come
		}
		return 200, with(body())
	}
	r := newReads(t, three)
	list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18")
	if err != nil || len(list) != 102 || list[101].ID != "101" {
		t.Errorf("%d rows, %v", len(list), err)
	}
	const path = "cs/v1/reports/trades/geheim%7Cclient-9_x%2B%2F%3D%3D?FromDate=2025-11-19&ToDate=2026-11-18&$top=100&$skip="
	if !slices.Equal(r.asked, []string{path + "0", path + "100", path + "102"}) {
		t.Errorf("asked %q", r.asked)
	}

	// Fewer than asked and nothing to come: one page.
	r = newReads(t, func(int, string) (int, string) { return 200, body(trade(1)) })
	if list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18"); err != nil || len(list) != 1 || len(r.asked) != 1 {
		t.Errorf("one page: %d rows in %d, %v", len(list), len(r.asked), err)
	}

	// One page that fails, whichever it is, and there is no list at all.
	for name, bad := range map[string]struct {
		status int
		body   string
	}{
		"a server down": {500, "geheim"}, "too many": {429, body()}, "a session that is refused": {401, body()}, "forbidden": {403, body()}, "not found": {404, body()},
		"elsewhere": {302, body()}, "no content": {204, ""}, "another good status": {201, body()}, "no JSON": {200, "<p>geheim</p>"}, "nothing": {200, ""},
		"something else": {200, `{"Data":{}}`}, "null": {200, "null"}, "a bare list": {200, `[]`}, "text": {200, `"geheim"`},
		"a message": {200, `{"Message":"geheim"}`}, "a message with an empty list": {200, `{"Data":null,"ErrorCode":"geheim"}`}, "a message and no list": {200, `{"__count":0,"ErrorCode":"geheim"}`},
		"rows it does not give": {200, `{"__count":3}`}, "rows, and an empty list": {200, `{"Data":null,"__next":null,"__count":3,"MaxRows":100}`},
		"more to come": {200, `{"__next":"https://geheim.example.com/x"}`}, "more to come, and an empty list": {200, `{"Data":null,"__count":0,"__next":"https://geheim.example.com/x"}`},
		"cut off": {200, `{"Data":[` + trade(1)}, "too large": {200, body(`"` + strings.Repeat("x", 1<<20) + `"`)},
	} {
		for page := 1; page <= 2; page++ {
			answer := func(n int, address string) (int, string) {
				if n == page {
					return bad.status, bad.body
				}
				return three(n, address)
			}
			r := newReads(t, answer)
			list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18")
			if list != nil || !errors.Is(err, ErrOffline) || len(r.asked) != page {
				t.Errorf("%s on page %d: %d rows, %v, asked %d", name, page, len(list), err, len(r.asked))
			}
			noLeak(t, err)
			r = newReads(t, answer)
			held, err := r.api.Positions(ctx, r.session)
			if held != nil || !errors.Is(err, ErrOffline) || len(r.asked) != page {
				t.Errorf("positions, %s on page %d: %d rows, %v, asked %d", name, page, len(held), err, len(r.asked))
			}
			noLeak(t, err)
		}
	}

	// Without anything to tell, Saxo may leave the list out: no rows, on any page of both lists.
	for _, none := range []string{`{}`, `{"Data":null}`, `{"Data":[]}`, `{"__count":0,"MaxRows":100}`, `{"Data":null,"__next":null,"__count":0}`, `{"__next":"","__count":null}`, ` {"MaxRows": 100}`} {
		for page := 1; page <= 2; page++ {
			answer := func(n int, address string) (int, string) {
				if n == page {
					return 200, none
				}
				return three(n, address)
			}
			r := newReads(t, answer)
			if list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18"); err != nil || len(list) != (page-1)*pageSize || len(r.asked) != page {
				t.Errorf("trades, %s on page %d: %d rows, %v, asked %d", none, page, len(list), err, len(r.asked))
			}
			r = newReads(t, answer)
			if list, err := r.api.Positions(ctx, r.session); err != nil || len(list) != (page-1)*pageSize || len(r.asked) != page {
				t.Errorf("positions, %s on page %d: %d rows, %v, asked %d", none, page, len(list), err, len(r.asked))
			}
		}
	}

	// The user unlinked between two pages.
	r = newReads(t, three)
	if list, err := r.api.Trades(ctx, func(ctx context.Context) (Session, error) {
		if r.given == 1 {
			return Session{}, ErrNoSession
		}
		return r.session(ctx)
	}, clientKey, "2025-11-19", "2026-11-18"); list != nil || !errors.Is(err, ErrNoSession) || len(r.asked) != 1 {
		t.Errorf("unlinked: %d rows, %v", len(list), err)
	}

	// A host that gives the same page for ever.
	r = newReads(t, func(int, string) (int, string) { return 200, with(body(trade(1))) })
	if list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18"); list != nil || !errors.Is(err, ErrOffline) || len(r.asked) != maxPages {
		t.Errorf("no end: %d rows, %v, %d pages", len(list), err, len(r.asked))
	}
}

// Every name, symbol, number and amount here is invented.
func TestReadTrades(t *testing.T) {
	const good = `{"TradeId":"5001","Uic":11,"AssetType":"Etf","TradeEventType":"Bought","TradeDate":"2026-03-02T00:00:00.000000Z","Amount":10.0,
		"Price":104.5,"AccountCurrency":"EUR","BookedAmountAccountCurrency":-918.37,"ClientCurrency":"EUR","BookedAmountClientCurrency":-918.37,
		"InstrumentSymbol":"ABCD:xams","InstrumentDescription":"Fonds Wereld"}`
	want := ledger.BrokerTrade{ID: "5001", Ref: "11/Etf", Name: "Fonds Wereld", Symbol: "ABCD:xams", Kind: "buy", Date: "2026-03-02", Quantity: 10_000_000, Amount: 91837}
	change := func(set string) string { // some fields of the good row, others
		var row, other map[string]json.RawMessage
		if json.Unmarshal([]byte(good), &row) != nil || json.Unmarshal([]byte(`{`+set+`}`), &other) != nil {
			t.Fatalf("no JSON: %s", set)
		}
		for k, v := range other {
			row[k] = v
		}
		raw, _ := json.Marshal(row)
		return string(raw)
	}
	bad := func(t ledger.BrokerTrade) ledger.BrokerTrade { t.Unusable = true; return t }
	with := func(f func(*ledger.BrokerTrade)) ledger.BrokerTrade { w := want; f(&w); return w }
	type trade = ledger.BrokerTrade
	for name, c := range map[string]struct {
		row  string
		want ledger.BrokerTrade
	}{
		"bought":              {good, want},
		"sold, amounts minus": {change(`"TradeEventType":"Sold","Amount":-10,"BookedAmountAccountCurrency":918.37`), with(func(w *trade) { w.Kind = "sell" })},
		"in dollars":          {change(`"Price":61.2,"AccountCurrency":"USD","BookedAmountAccountCurrency":-1002.5`), want},
		"an account in dollars for a client in dollars": {change(`"AccountCurrency":"USD","ClientCurrency":"USD"`), bad(with(func(w *trade) { w.Amount = 0 }))},
		"the account before the client":                 {change(`"BookedAmountClientCurrency":-1`), want},
		"not booked yet":                                {change(`"BookedAmountAccountCurrency":null`), bad(with(func(w *trade) { w.Amount = 0 }))},
		"for nothing":                                   {change(`"BookedAmountAccountCurrency":0.0`), with(func(w *trade) { w.Amount = 0 })},
		"a corporate action":                            {change(`"TradeType":"CorporateAction","CaEventTypeName":"Split"`), want},
		"moved in":                                      {change(`"TradeEventType":"TransferIn"`), bad(with(func(w *trade) { w.Kind = "TransferIn" }))},
		"no kind":                                       {change(`"TradeEventType":null`), bad(with(func(w *trade) { w.Kind = "" }))},
		"Saxo's own notation": {change(`"TradeId":5001,"Uic":"11","Amount":1E-05,"BookedAmountAccountCurrency":-239.49000000000001`),
			with(func(w *trade) { w.Quantity, w.Amount = 10, 23949 })},
		"an amount that is none": {change(`"Amount":"NaN"`), bad(with(func(w *trade) { w.Quantity = 0 }))},
		"no day":                 {change(`"TradeDate":"02/03/2026"`), bad(with(func(w *trade) { w.Date = "" }))},
		"Saxo's empty day":       {change(`"TradeDate":"0001-01-01T00:00:00Z"`), bad(with(func(w *trade) { w.Date = "" }))},
		"no number":              {change(`"TradeId":null`), bad(with(func(w *trade) { w.ID = "" }))},
		"no ETF":                 {change(`"Uic":null`), bad(with(func(w *trade) { w.Ref = "" }))},
		"an option":              {change(`"AssetType":"StockOption"`), bad(with(func(w *trade) { w.Ref = "" }))},
		"a share":                {change(`"AssetType":"Stock"`), with(func(w *trade) { w.Ref = "11/Stock" })},
		"fields of another kind": {change(`"InstrumentDescription":{"x":1},"InstrumentSymbol":null`), with(func(w *trade) { w.Name, w.Symbol = "", "" })},
		"no row at all":          {`"geheim"`, ledger.BrokerTrade{Unusable: true}},
	} {
		r := newReads(t, func(int, string) (int, string) { return 200, body(c.row, good) })
		list, err := r.api.Trades(ctx, r.session, clientKey, "2025-11-19", "2026-11-18")
		if err != nil || len(list) != 2 || list[0] != c.want || list[1] != want {
			t.Errorf("%s: %+v, %v\nwant %+v", name, list, err, c.want)
		}
	}
}

func TestReadPositions(t *testing.T) {
	row := func(base string) string {
		return `{"PositionId":"7","PositionBase":` + base + `,"DisplayAndFormat":{"Symbol":"ABCD:xams","Description":"Fonds Wereld"},"Exchange":{"ExchangeId":"X"}}`
	}
	r := newReads(t, func(int, string) (int, string) {
		return 200, body(
			row(`{"Uic":11,"AssetType":"Etf","Amount":10.5,"ExecutionTimeOpen":"2026-03-02T08:15:30.123456Z","Status":"Open"}`),
			row(`{"Uic":11,"AssetType":"Etf","Amount":-2,"ExecutionTimeOpen":"2026-11-17T08:15:30Z"}`),
			row(`{"Uic":12,"AssetType":"CfdOnStock","Amount":3,"ExecutionTimeOpen":"2026-11-17T08:15:30Z"}`),
			row(`{"Uic":13,"AssetType":"Fund","Amount":null,"ExecutionTimeOpen":"2026-11-17T08:15:30Z"}`),
			row(`{"Uic":13,"AssetType":"Fund","Amount":1}`),
			row(`"geheim"`), `7`)
	})
	list, err := r.api.Positions(ctx, r.session)
	p := func(ref, opened string, quantity int64, unusable bool) ledger.BrokerPosition {
		return ledger.BrokerPosition{Ref: ref, Name: "Fonds Wereld", Symbol: "ABCD:xams", Opened: opened, Quantity: quantity, Unusable: unusable}
	}
	want := []ledger.BrokerPosition{p("11/Etf", "2026-03-02", 10_500_000, false), p("11/Etf", "2026-11-17", -2_000_000, false), p("", "2026-11-17", 3_000_000, true),
		p("13/Fund", "2026-11-17", 0, true), p("13/Fund", "", 1_000_000, true), p("", "", 0, true), {Unusable: true}}
	if err != nil || !slices.Equal(list, want) {
		t.Errorf("%v\n got %+v\nwant %+v", err, list, want)
	}
	if !slices.Equal(r.asked, []string{"port/v1/positions/me?FieldGroups=PositionBase,DisplayAndFormat,ExchangeInfo&$top=100&$skip=0"}) {
		t.Errorf("asked %q", r.asked)
	}
}

func TestNumber(t *testing.T) {
	for s, want := range map[text]int64{
		"10": 10_000_000, "10.0": 10_000_000, "-2.5": -2_500_000, "0": 0, "0.333333": 333_333, "1E-05": 10, "1.5e+3": 1_500_000_000, "2E3": 2_000_000_000,
		"0.0000005": 1, "0.00000049999999999999999": 0, "-0.0000005": -1, "239.49000000000001": 239_490_000, "0.1234565": 123_457,
	} {
		if got, ok := number(s, 6); !ok || got != want {
			t.Errorf("%s: %d %t, want %d", s, got, ok, want)
		}
	}
	for _, s := range []text{"", " 1", "1 ", "+1", ".5", "1.", "1,5", "0x10", "1/3", "1_000", "Infinity", "NaN", "null", "1e999", "1e999999999", "1e-100", "1E99", "9223372036855", "-9223372036855",
		text(strings.Repeat("9", 21)), text("0." + strings.Repeat("1", 31))} {
		if got, ok := number(s, 6); ok || got != 0 {
			t.Errorf("%q is read as %d", s, got)
		}
	}
}

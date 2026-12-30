package server

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const (
	msgSaxoOnly   = "Aankopen op deze rekening komen van Saxo."
	msgOther      = "De gegevens kloppen niet."
	msgNoETF      = "ETF of aandeel niet gevonden."
	msgProposal   = "Saldo vond zelf geen koers voor deze ETF of dit aandeel. Vul de ISIN in."
	msgNoListing  = "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde."
	secondISIN    = "XS0000000017" // invented
	pricePosition = "/api/prices/lookup?position="
)

// saxoEnv is a tradeEnv in which Bert is signed in at Saxo too: of one invented ETF 16
// pieces were there on 2 March, and 4 were sold that day for € 500.
func saxoEnv(t *testing.T) (e *bankEnv, account int64, p ledger.Position) {
	t.Helper()
	e, _ = tradeEnv(t)
	e.prices.Prices = map[string][]wealth.Close{
		"ABCD.AS": {{Date: "2025-11-17", Price: 1}, {Date: "2026-02-27", Price: 1200000}, {Date: "2026-11-17", Price: 1184000}},
		"EFGH.PA": {{Date: "2026-02-27", Price: 1000000}, {Date: "2026-11-17", Price: 1300000}},
	}
	e.prices.Listings["ABCD"] = e.prices.Listings[priceISIN]
	e.prices.Listings[secondISIN] = []prices.Listing{{ISIN: secondISIN, Code: "EFGH.PA", Name: "Fonds Tweede", Currency: "EUR", Price: 1300000, Date: "2026-11-17"}}
	e.saxo.Held = []ledger.BrokerPosition{{Ref: "11/Etf", Name: "Fonds van Saxo", Symbol: "ABCD:xams", Opened: "2025-02-03", Quantity: 12_000_000}}
	e.saxo.Report = []ledger.BrokerTrade{{ID: "5001", Ref: "11/Etf", Name: "Fonds van Saxo", Symbol: "ABCD:xams", Kind: "sell", Date: "2026-03-02", Quantity: 4_000_000, Amount: 50000}}
	e.saveSaxo(e.bert)
	e.signInSaxo()
	account = int64(e.count(`SELECT account_id FROM broker_links`))
	return e, account, e.positionsOf(account)[0]
}

func (e *bankEnv) signInSaxo() {
	e.t.Helper()
	if r := e.as(e.bert, "POST", "/api/broker/saxo/callback", saxoReturn(e.loginSaxo(e.bert))); r.status != http.StatusOK {
		e.t.Fatalf("sign in at Saxo: %d %s", r.status, r.body)
	}
}

func (e *bankEnv) positionsOf(account int64) []ledger.Position {
	e.t.Helper()
	return decode[positionsBody](e.t, e.getOK("/api/accounts/"+id(account)+"/positions")).Positions
}

// refused fails unless the request is answered so, without a call to the price service.
func (e *bankEnv) refused(what string, user int64, method, path, body string, status int, code, message string) {
	e.t.Helper()
	calls := e.newCalls(func() {
		if got := expectError(e.t, e.as(user, method, path, body), status, code); got != message {
			e.t.Errorf("%s: %q, want %q", what, got, message)
		}
	})
	if len(calls) != 0 {
		e.t.Errorf("%s asked %q", what, calls)
	}
}

// invested is everything a request here can write.
func (e *bankEnv) invested() string {
	e.t.Helper()
	var s string
	if err := e.db.QueryRow(`SELECT GROUP_CONCAT(x, '; ') FROM (
		SELECT CONCAT_WS(' ', 'p', id, account_id, name, isin, code, answered_at) x FROM positions UNION ALL
		SELECT CONCAT_WS(' ', 't', id, position_id, kind, date, quantity, price, amount, costs, origin, amount_typed) FROM trades UNION ALL
		SELECT CONCAT_WS(' ', 'c', position_id, date, price) FROM prices)`).Scan(&s); err != nil {
		e.t.Fatal(err)
	}
	return s
}

func TestPositionPrice(t *testing.T) {
	e, account, p := saxoEnv(t)
	lookup, link := pricePosition+id(p.ID), "/api/positions/"+id(p.ID)+"/price"
	put := func(body string) (got response, calls []string) {
		calls = e.newCalls(func() { got = e.as(e.bert, "PUT", link, body) })
		return got, calls
	}

	calls := e.newCalls(func() {
		for range 2 {
			equalJSON(t, e.getOK(lookup), `{"isin": "XS0000000009", "name": "Fonds Wereld", "exchange": "Euronext Amsterdam", "price": 1184000, "date": "2026-11-17"}`)
		}
	})
	if !slices.Equal(calls, []string{"search ABCD"}) { // nothing of the owner: the ticker only
		t.Errorf("the proposal asked %q", calls)
	}

	// Accepted: the answer of the last hour is used. 16 pieces at the € 120 of 27 February are € 1.920; 12 are worth
	// 12 x € 118,40 = € 1.420,80, in 1.920 - 500.
	r, calls := put(`{}`)
	if r.status != http.StatusOK || !slices.Equal(calls, []string{"closes ABCD.AS 2025-11-18"}) {
		t.Fatalf("%d %s, asked %q", r.status, r.body, calls)
	}
	position := func(isin, exchange string, close, amount, price, value, own, growth, percent int64) string {
		return fmt.Sprintf(`{"id": %d, "isin": %q, "name": "Fonds van Saxo", "exchange": %q, "quantity": 12000000, "price": %d, "priceDate": "2026-11-17", "closeDate": "2026-11-17",
			"value": %d, "own": %d, "growth": %d, "percentTenths": %d, "priced": true, "brokerQuantity": 12000000, "oversold": null, "trades": [
			{"id": %d, "kind": "buy", "date": "2026-03-02", "quantity": 16000000, "price": %d, "amount": %d, "costs": 0, "origin": "opening"},
			{"id": %d, "kind": "sell", "date": "2026-03-02", "quantity": 4000000, "price": 1250000, "amount": 50000, "costs": 0, "origin": "saxo"}]}`,
			p.ID, isin, exchange, close, value, own, growth, percent, p.Trades[0].ID, price, amount, p.Trades[1].ID)
	}
	equalJSON(t, r.body, position(priceISIN, "Euronext Amsterdam", 1184000, 192000, 1200000, 142080, 142000, 80, 1))

	// The wrong choice put right, by typing the ISIN: two calls. 16 x € 100 = € 1.600; 12 x € 130 = € 1.560, in 1.600 - 500.
	r, calls = put(`{"isin":"` + secondISIN + `"}`)
	if r.status != http.StatusOK || !slices.Equal(calls, []string{"search " + secondISIN, "closes EFGH.PA 2025-11-18"}) {
		t.Fatalf("%d %s, asked %q", r.status, r.body, calls)
	}
	want := position(secondISIN, "Euronext Parijs", 1300000, 160000, 1000000, 156000, 110000, 46000, 418)
	equalJSON(t, r.body, want)
	equalJSON(t, jsonBody(e.positionsOf(account)[0]), want)

	// From then on the round of the night follows it, as any other.
	nightly := func() []string {
		return e.newCalls(func() {
			if err := e.s.opts.Prices.Nightly(context.Background(), e.now); err != nil {
				t.Fatal(err)
			}
		})
	}
	if calls := nightly(); len(calls) != 0 {
		t.Errorf("the same day: asked %q", calls)
	}
	e.now = e.now.AddDate(0, 0, 1)
	e.prices.Prices["EFGH.PA"] = append(e.prices.Prices["EFGH.PA"], wealth.Close{Date: "2026-11-18", Price: 1400000})
	if calls := nightly(); !slices.Equal(calls, []string{"closes EFGH.PA 2026-11-12"}) {
		t.Errorf("the next day: asked %q", calls)
	}
	if got := e.positionsOf(account)[0]; got.Value != 168000 || *got.CloseDate != "2026-11-18" {
		t.Errorf("after the round: %+v", got)
	}
}

// Nothing is stored without a full answer, and what cannot be linked costs no call.
func TestPositionPriceRefused(t *testing.T) {
	e, account, p := saxoEnv(t)
	etfs := e.addWealth(etfAccount)
	typed := e.trade(etfs, `{"isin":"`+secondISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`)
	lookup, link := pricePosition+id(p.ID), "/api/positions/"+id(p.ID)+"/price"
	before := e.invested()
	unchanged := func(what string) {
		t.Helper()
		if after := e.invested(); after != before {
			t.Errorf("%s changed\n%s\nto\n%s", what, before, after)
		}
	}
	again := func() { e.now = e.now.Add(time.Hour) } // nothing is remembered, and the limit starts again

	e.priceFailures("GET", lookup, "")
	again()
	e.priceFailures("PUT", link, `{}`)
	again()
	e.priceFailures("PUT", link, `{"isin":"`+secondISIN+`"}`)
	unchanged("the first call")
	again()
	for _, f := range priceFailures {
		if f.err == prices.ErrRefused { // of the year it is this ETF that is refused
			f.status, f.code, f.message = http.StatusBadRequest, "invalid", msgNoListing
		}
		for _, body := range []string{`{}`, `{"isin":"` + priceISIN + `"}`} {
			e.prices.Errs = map[string]error{"ABCD.AS": f.err}
			if got := expectError(t, e.as(e.bert, "PUT", link, body), f.status, f.code); got != f.message {
				t.Errorf("the second call with %v: %q", f.err, got)
			}
		}
	}
	e.prices.Errs = nil
	closes := e.prices.Prices["ABCD.AS"]
	e.prices.Prices["ABCD.AS"] = closes[:1] // from before the year: an answer without any price
	if got := expectError(t, e.as(e.bert, "PUT", link, `{}`), http.StatusServiceUnavailable, "unavailable"); got != "De koersdienst is nu niet bereikbaar. Probeer het later opnieuw." {
		t.Errorf("no prices at all: %q", got)
	}
	e.prices.Prices["ABCD.AS"] = closes
	unchanged("the second call")
	again()

	const typedISIN = "De ISIN van deze ETF of dit aandeel typte je zelf. Verwijder de aankoop en typ ze opnieuw."
	e.savePriceKey(e.partner)
	for _, x := range []struct {
		what, method, path, body string
		user                     int64
		status                   int
		code, message            string
	}{
		{"both", "GET", lookup + "&isin=" + priceISIN, "", e.bert, 400, "invalid", msgOther},
		{"both, one empty", "GET", lookup + "&isin=", "", e.bert, 400, "invalid", msgOther},
		{"no number", "GET", pricePosition + "x", "", e.bert, 404, "not_found", msgNoETF},
		{"empty", "GET", pricePosition, "", e.bert, 404, "not_found", msgNoETF},
		{"none", "GET", pricePosition + none, "", e.bert, 404, "not_found", msgNoETF},
		{"none to link", "PUT", "/api/positions/" + none + "/price", `{}`, e.bert, 404, "not_found", msgNoETF},
		{"typed", "GET", pricePosition + id(typed.ID), "", e.bert, 400, "invalid", typedISIN},
		{"typed, to link", "PUT", "/api/positions/" + id(typed.ID) + "/price", `{"isin":"` + priceISIN + `"}`, e.bert, 400, "invalid", typedISIN},
		{"someone else's", "GET", lookup, "", e.partner, 404, "not_found", msgNoETF},
		{"someone else's, to link", "PUT", link, `{"isin":"` + priceISIN + `"}`, e.partner, 404, "not_found", msgNoETF},
		{"a wrong ISIN", "PUT", link, `{"isin":"XS0000000008"}`, e.bert, 400, "invalid", "Dit is geen geldige ISIN. Kijk ze na op je overzicht."},
		{"no ISIN", "PUT", link, `{"isin":""}`, e.bert, 400, "invalid", "Dit is geen geldige ISIN. Kijk ze na op je overzicht."},
		{"something else", "PUT", link, `{"code":"ABCD.AS"}`, e.bert, 400, "invalid", msgOther},
	} {
		e.refused(x.what, x.user, x.method, x.path, x.body, x.status, x.code, x.message)
	}
	e.exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'member', 'read')`, account, e.partner)
	const reader = "Je mag deze rekening alleen bekijken."
	e.refused("to look at", e.partner, "GET", lookup, "", 403, "forbidden", reader)
	e.refused("to look at, to link", e.partner, "PUT", link, `{}`, 403, "forbidden", reader)

	// No proposal: the owner types the ISIN.
	for _, symbol := range []any{"ABCD:xlon", "ABCD", nil} {
		e.exec(`UPDATE positions SET broker_symbol = ? WHERE id = ?`, symbol, p.ID)
		e.refused(fmt.Sprint(symbol), e.bert, "GET", lookup, "", 404, "not_found", msgProposal)
		e.refused(fmt.Sprint(symbol), e.bert, "PUT", link, `{}`, 404, "not_found", msgProposal)
	}
	e.exec(`UPDATE positions SET broker_symbol = 'EFGH:xams' WHERE id = ?`, p.ID)
	for _, x := range [][2]string{{"GET", lookup}, {"PUT", link}} {
		if got := expectError(t, e.as(e.bert, x[0], x[1], `{}`), http.StatusNotFound, "not_found"); got != msgProposal {
			t.Errorf("nothing of that name: %q", got)
		}
	}
	if got := expectError(t, e.as(e.bert, "PUT", link, `{"isin":"IE00B4L5Y983"}`), http.StatusBadRequest, "invalid"); got != msgNoListing {
		t.Errorf("no listing in euro: %q", got)
	}
	unchanged("a refusal")

	// 20 requests per hour, those of the lookup of an ISIN included.
	again()
	for range 10 {
		e.getOK("/api/prices/lookup?isin=" + priceISIN)
		e.as(e.bert, "GET", lookup, "")
	}
	for _, x := range [][2]string{{"GET", lookup}, {"PUT", link}} {
		expectError(t, e.as(e.bert, x[0], x[1], `{}`), http.StatusTooManyRequests, "rate_limited")
	}
	again()
	e.as(e.bert, "DELETE", "/api/prices/key", "")
	const noKey = "Vul eerst je sleutel voor koersen in bij Instellingen."
	e.refused("without a key", e.bert, "GET", lookup, "", 409, "no_price_key", noKey)
	e.refused("without a key, to link", e.bert, "PUT", link, `{"isin":"`+priceISIN+`"}`, 409, "no_price_key", noKey)
	unchanged("all of it")
	e.noLeaks("the log", e.logs.String())
	if strings.Contains(e.logs.String(), priceISIN) || strings.Contains(e.logs.String(), "ABCD") {
		t.Error("the log names an ETF")
	}
}

// Deleted while the price service is asked.
func TestPositionPriceOfWhatIsGone(t *testing.T) {
	e, account, p := saxoEnv(t)
	service := &meanwhile{Client: e.prices, do: func() { e.as(e.bert, "DELETE", "/api/accounts/"+id(account), "") }}
	e.s.opts.Prices = prices.New(e.db, e.box, service, func() time.Time { return e.now }, e.s.log)
	if got := expectError(t, e.as(e.bert, "PUT", "/api/positions/"+id(p.ID)+"/price", `{}`), http.StatusNotFound, "not_found"); got != msgNoETF {
		t.Errorf("%q", got)
	}
	if n := e.count(`SELECT COUNT(*) FROM prices`); n != 0 {
		t.Errorf("%d prices of nothing", n)
	}
}

func TestDifferenceRoutes(t *testing.T) {
	e, account, p := saxoEnv(t)
	etfs := e.addWealth(etfAccount)
	typed := e.trade(etfs, `{"isin":"`+secondISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`)
	path := tradesPath(account)
	e.exec(`UPDATE positions SET broker_quantity = 24000000 WHERE id = ?`, p.ID) // a split since
	before := e.invested()

	// While Saxo is linked it takes the difference and nothing else, and says so before anything is asked.
	split := `"positionId":` + id(p.ID) + `,"quantity":12000000,"date":"2026-11-16","amount":0`
	for _, body := range []string{
		`{"isin":"` + priceISIN + `","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`,
		`{"positionId":` + id(p.ID) + `,"kind":"buy","date":"2026-02-02","quantity":12000000,"price":0,"costs":0}`,
		`{` + split + `,"kind":"buy"}`, `{` + split + `,"price":0}`, `{` + split + `,"costs":0}`, `{` + split + `,"isin":"` + priceISIN + `"}`,
		`{"positionId":` + id(p.ID) + `,"date":"2026-11-16","amount":0}`,
		`{"positionId":` + id(p.ID) + `,"quantity":12000000,"date":"2026-11-16"}`,
		`{"positionId":` + id(p.ID) + `,"quantity":12000000,"amount":0}`,
		`{"quantity":12000000,"date":"2026-11-16","amount":0}`,
		`{}`,
	} {
		for _, state := range []string{"new", "ended", "on"} {
			e.exec(`UPDATE broker_links SET state = ?`, state)
			e.refused(state+" "+body, e.bert, "POST", path, body, 400, "invalid", msgSaxoOnly)
		}
	}
	e.refused("a word", e.bert, "POST", path, `{`+split+`,"extra":1}`, 400, "invalid", msgOther)
	const moved = "Het verschil met Saxo is intussen veranderd. Kijk het opnieuw na."
	e.refused("another number", e.bert, "POST", path, `{"positionId":`+id(p.ID)+`,"quantity":-12000000,"date":"2026-11-16","amount":0}`, 409, "conflict", moved)
	e.refused("no position", e.bert, "POST", path, `{"positionId":`+none+`,"quantity":12000000,"date":"2026-11-16","amount":0}`, 404, "not_found", msgNoETF)
	e.refused("of another account", e.bert, "POST", path, `{"positionId":`+id(typed.ID)+`,"quantity":12000000,"date":"2026-11-16","amount":0}`, 404, "not_found", msgNoETF)
	e.refused("a typed account", e.bert, "POST", tradesPath(etfs), `{"positionId":`+id(typed.ID)+`,"quantity":12000000,"date":"2026-11-16","amount":0}`, 400, "invalid", "Er is nu geen verschil met Saxo om toe te voegen.")
	e.refused("an amount with a typed one", e.bert, "POST", tradesPath(etfs), `{"positionId":`+id(typed.ID)+`,"kind":"buy","date":"2026-02-02","quantity":1000000,"price":1,"costs":0,"amount":1}`, 400, "invalid", msgOther)
	for _, state := range []string{"off", "on"} { // someone else's, with and without a link
		e.exec(`UPDATE broker_links SET state = ?`, state)
		e.refused("someone else's account", e.partner, "POST", path, `{`+split+`}`, 404, "not_found", "Rekening niet gevonden.")
		e.refused("someone else's account, typed", e.partner, "POST", path, `{}`, 404, "not_found", "Rekening niet gevonden.")
		for _, tr := range p.Trades {
			for _, body := range []string{`{"costs":1}`, `{"amount":1}`, `{"kind":"buy","date":"2026-02-02","quantity":1000000,"price":1,"costs":0}`} {
				e.refused("someone else's trade", e.partner, "PATCH", "/api/trades/"+id(tr.ID), body, 404, "not_found", "Aankoop of verkoop niet gevonden.")
			}
			e.refused("someone else's trade", e.partner, "DELETE", "/api/trades/"+id(tr.ID), "", 404, "not_found", "Aankoop of verkoop niet gevonden.")
		}
	}
	if after := e.invested(); after != before {
		t.Errorf("a refusal changed\n%s\nto\n%s", before, after)
	}

	r := e.as(e.bert, "POST", path, `{`+split+`}`)
	got := decode[ledger.Position](t, r.body)
	if r.status != http.StatusCreated || got.Quantity != 24_000_000 || len(got.Trades) != 3 {
		t.Fatalf("%d %s", r.status, r.body)
	}
	equalJSON(t, jsonBody(got.Trades[2]), `{"id": `+id(got.Trades[2].ID)+`, "kind": "buy", "date": "2026-11-16", "quantity": 12000000, "price": 0, "amount": 0, "costs": 0, "origin": "difference"}`)
	e.refused("a double tap", e.bert, "POST", path, `{`+split+`}`, 409, "conflict", moved)

	// What can be typed of each, and nothing beside it.
	opening, sold, settled := got.Trades[0], got.Trades[1], got.Trades[2]
	all := `"kind":"buy","date":"2026-11-16","quantity":1000000,"price":1000000,"costs":0`
	before = e.invested()
	for _, x := range []struct {
		trade         ledger.Trade
		body, message string
	}{
		{opening, `{"costs":1}`, msgSaxoOnly}, {settled, `{"costs":1}`, msgSaxoOnly}, {sold, `{"amount":1}`, msgSaxoOnly},
		{opening, `{` + all + `}`, msgSaxoOnly}, {settled, `{` + all + `}`, msgSaxoOnly}, {sold, `{` + all + `}`, msgSaxoOnly},
		{opening, `{"amount":1,"costs":0}`, msgOther}, {settled, `{"amount":1,"quantity":0}`, msgOther}, {sold, `{"costs":1,"date":""}`, "Kies aankoop of verkoop."},
		{sold, `{"costs":-1}`, "De prijs en de kosten kunnen niet negatief zijn."}, {opening, `{"amount":-1}`, "Het bedrag kan niet negatief zijn."},
		{typed.Trades[0], `{"costs":1}`, msgOther}, {typed.Trades[0], `{"amount":1}`, msgOther}, {typed.Trades[0], `{` + all + `,"amount":1}`, msgOther},
		{sold, `{}`, "Kies aankoop of verkoop."},
	} {
		e.refused(x.trade.Origin+" "+x.body, e.bert, "PATCH", "/api/trades/"+id(x.trade.ID), x.body, 400, "invalid", x.message)
	}
	e.refused("delete one of Saxo", e.bert, "DELETE", "/api/trades/"+id(sold.ID), "", 400, "invalid", msgSaxoOnly)
	if after := e.invested(); after != before {
		t.Errorf("a refusal changed\n%s\nto\n%s", before, after)
	}
	for _, x := range []struct {
		trade        ledger.Trade
		body         string
		price        int64
		amount, cost int64
	}{
		{sold, `{"costs":295}`, 1250000, 50000, 295},
		{opening, `{"amount":160000}`, 1250000, 160000, 0},
		{settled, `{"amount":120000}`, 0, 120000, 0}, // € 1.200 is no price
	} {
		r := e.as(e.bert, "PATCH", "/api/trades/"+id(x.trade.ID), x.body)
		list := decode[ledger.Position](t, r.body).Trades
		i := slices.IndexFunc(list, func(tr ledger.Trade) bool { return tr.ID == x.trade.ID })
		if r.status != http.StatusOK || i < 0 || list[i].Price != x.price || list[i].Amount != x.amount || list[i].Costs != x.cost || list[i].Quantity != x.trade.Quantity {
			t.Errorf("%s: %d %s", x.body, r.status, r.body)
		}
	}
	if r := e.as(e.bert, "DELETE", "/api/trades/"+id(settled.ID), ""); r.status != http.StatusNoContent {
		t.Errorf("delete the difference: %d %s", r.status, r.body)
	}
	if got := e.positionsOf(account)[0]; got.Quantity != 12_000_000 || *got.BrokerQuantity != 24_000_000 {
		t.Errorf("the difference is not shown again: %+v", got)
	}
}

// Unlinked, typed on, and linked again: Saxo replaces what was typed, after a yes and not
// before it gave something.
func TestBrokerLinkedAgain(t *testing.T) {
	e, account, p := saxoEnv(t)
	etfs := e.addWealth(etfAccount)
	e.trade(etfs, `{"isin":"`+secondISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`) // on another account: stays
	login := func(body string) response { return e.as(e.bert, "POST", "/api/broker/saxo/login", body) }
	unlink := func() {
		t.Helper()
		if r := e.as(e.bert, "DELETE", "/api/broker/saxo", ""); r.status != http.StatusNoContent {
			t.Fatalf("unlink: %d %s", r.status, r.body)
		}
	}
	type_ := func(kind, date string) {
		t.Helper()
		e.trade(account, `{"positionId":`+id(p.ID)+`,"kind":"`+kind+`","date":"`+date+`","quantity":1000000,"price":1200000,"costs":0}`)
	}
	typed := func() int {
		return e.count(`SELECT COUNT(*) FROM trades t JOIN positions p ON p.id = t.position_id WHERE t.origin = 'typed' AND p.account_id = ?`, account)
	}
	asked := func(what, body, message string) {
		t.Helper()
		n := typed()
		if got := expectError(t, login(body), http.StatusConflict, "typed_trades"); got != message {
			t.Errorf("%s: %q", what, got)
		}
		if typed() != n {
			t.Errorf("%s: something is gone already", what)
		}
	}

	// On, or ended: nothing is typed on it, so nothing is asked.
	for _, state := range []string{"on", "ended"} {
		e.exec(`UPDATE broker_links SET state = ?`, state)
		e.loginSaxo(e.bert)
	}
	old := e.loginSaxo(e.bert)
	unlink()
	type_("buy", "2026-11-16")
	e.saveSaxo(e.bert)
	asked("one", "", "Op deze rekening staat 1 aankoop die je zelf intikte. Saxo vervangt ze.")

	// A sign-in begun before the unlinking does not get round the question.
	if got := expectError(t, e.as(e.bert, "POST", "/api/broker/saxo/callback", saxoReturn(old)), http.StatusBadRequest, "invalid"); got != "Deze aanmelding is verlopen of ongeldig. Begin opnieuw." || typed() != 1 {
		t.Errorf("an old sign-in: %q, %d typed", got, typed())
	}

	unlink()
	type_("buy", "2026-11-17")
	type_("sell", "2026-11-17")
	e.saveSaxo(e.bert)
	const three = "Op deze rekening staan 3 aankopen die je zelf intikte. Saxo vervangt ze."
	asked("three", `{}`, three)
	asked("no", `{"replaceTyped":false}`, three)
	expectError(t, login(`{"replace":true}`), http.StatusBadRequest, "invalid")
	r := login(`{"replaceTyped":true}`)
	if r.status != http.StatusOK || typed() != 3 {
		t.Fatalf("yes: %d %s, %d typed", r.status, r.body, typed())
	}
	_, state, _ := strings.Cut(decode[struct{ URL string }](t, r.body).URL, "state=")

	// Saxo is away: nothing is removed, and the next good fetch replaces them.
	e.saxo.Asked = func() error { return saxo.ErrOffline }
	if r := e.as(e.bert, "POST", "/api/broker/saxo/callback", saxoReturn(state)); r.status != http.StatusOK || typed() != 3 {
		t.Errorf("without a fetch: %d %s, %d typed", r.status, r.body, typed())
	}
	e.saxo.Asked = nil
	e.saxo.Held[0].Quantity = 13_000_000
	e.saxo.Report = append(e.saxo.Report, ledger.BrokerTrade{ID: "5002", Ref: "11/Etf", Name: "Fonds van Saxo", Symbol: "ABCD:xams", Kind: "buy", Date: "2026-11-16", Quantity: 1_000_000, Amount: 11900})
	if err := e.s.opts.Broker.Fetch(context.Background(), e.bert, e.now); err != nil {
		t.Fatal(err)
	}
	got := e.positionsOf(account)
	if typed() != 0 || len(got) != 1 || got[0].ID != p.ID || got[0].Quantity != 13_000_000 || len(got[0].Trades) != 3 || got[0].Trades[2].Amount != 11900 {
		t.Errorf("replaced: %d typed, %+v", typed(), got)
	}
	if n := e.count(`SELECT COUNT(*) FROM trades WHERE origin = 'typed'`); n != 1 {
		t.Errorf("%d typed on the other account", n)
	}
	e.loginSaxo(e.bert)
}

// Linked again while the price service is asked about a purchase that is being typed.
func TestTypedWhileLinking(t *testing.T) {
	e, account, _ := saxoEnv(t)
	e.as(e.bert, "DELETE", "/api/broker/saxo", "")
	service := &meanwhile{Client: e.prices, do: func() { e.saveSaxo(e.bert) }}
	e.s.opts.Prices = prices.New(e.db, e.box, service, func() time.Time { return e.now }, e.s.log)
	r := e.as(e.bert, "POST", tradesPath(account), `{"isin":"`+secondISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`)
	if got := expectError(t, r, http.StatusBadRequest, "invalid"); got != msgSaxoOnly {
		t.Errorf("%q", got)
	}
	e.loginSaxo(e.bert) // nothing to ask
}

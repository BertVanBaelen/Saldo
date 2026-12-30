package server

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const etfAccount = `{"name":"Effecten","type":"investment","tracking":"positions"}`

// tradeEnv is a priceEnv in which Bert has a key and an account for ETFs.
func tradeEnv(t *testing.T) (e *bankEnv, etfs int64) {
	t.Helper()
	e = priceEnv(t)
	e.prices.Prices = map[string][]wealth.Close{"ABCD.AS": {{Date: "2025-11-17", Price: 1}, {Date: "2025-12-01", Price: 1000000}, {Date: "2026-11-17", Price: 1184000}}}
	e.savePriceKey(e.bert)
	return e, e.addWealth(etfAccount)
}

func tradesPath(account int64) string { return "/api/accounts/" + id(account) + "/trades" }

// newCalls are the calls to the price service since the last time.
func (e *bankEnv) newCalls(f func()) []string {
	before := len(e.prices.Calls())
	f()
	return e.prices.Calls()[before:]
}

func (e *bankEnv) trade(account int64, body string) ledger.Position {
	e.t.Helper()
	r := e.as(e.bert, "POST", tradesPath(account), body)
	if r.status != http.StatusCreated {
		e.t.Fatalf("trade %s: %d %s", body, r.status, r.body)
	}
	return decode[ledger.Position](e.t, r.body)
}

func TestTradeRoutes(t *testing.T) {
	e, etfs := tradeEnv(t)
	path := "/api/accounts/" + id(etfs) + "/positions"
	equalJSON(t, e.getOK(path), `{"prices":{"configured":true,"outcome":null,"newest":null,"since":null},"positions":[]}`)

	var p ledger.Position
	calls := e.newCalls(func() {
		p = e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2025-06-02","quantity":2500000,"price":1000000,"costs":295}`)
	})
	if !slices.Equal(calls, []string{"search " + priceISIN, "closes ABCD.AS 2025-11-18"}) { // no quantity, amount or date of purchase
		t.Errorf("a new ISIN asked %q", calls)
	}
	calls = e.newCalls(func() {
		e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1100000,"costs":0}`)
		e.now = e.now.Add(2 * time.Hour) // what was looked up is forgotten by now
		e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-03","quantity":1000000,"price":0,"costs":0}`)
		p = e.trade(etfs, `{"positionId":`+id(p.ID)+`,"kind":"sell","date":"2026-03-03","quantity":500000,"price":1200000,"costs":100}`)
	})
	if len(calls) != 0 {
		t.Errorf("a known ISIN asked %q", calls)
	}
	if len(p.Trades) != 4 {
		t.Fatalf("trades: %+v", p.Trades)
	}
	// 4 pieces at € 118,40; in 25000 + 295 + 11000 - (6000 - 100)
	position := `{"id":` + id(p.ID) + `,"isin":"XS0000000009","name":"Fonds Wereld","exchange":"Euronext Amsterdam","quantity":4000000,"price":1184000,"priceDate":"2026-11-17","closeDate":"2026-11-17",
		"value":47360,"own":30395,"growth":16965,"percentTenths":467,"priced":true,"brokerQuantity":null,"oversold":null,"trades":[
		{"id":` + id(p.Trades[0].ID) + `,"kind":"buy","date":"2025-06-02","quantity":2500000,"price":1000000,"amount":25000,"costs":295,"origin":"typed"},
		{"id":` + id(p.Trades[1].ID) + `,"kind":"buy","date":"2026-02-02","quantity":1000000,"price":1100000,"amount":11000,"costs":0,"origin":"typed"},
		{"id":` + id(p.Trades[2].ID) + `,"kind":"buy","date":"2026-02-03","quantity":1000000,"price":0,"amount":0,"costs":0,"origin":"typed"},
		{"id":` + id(p.Trades[3].ID) + `,"kind":"sell","date":"2026-03-03","quantity":500000,"price":1200000,"amount":6000,"costs":100,"origin":"typed"}]}`
	equalJSON(t, jsonBody(p), position)
	if _, err := e.db.Exec(`UPDATE users SET price_day = '2026-11-18', price_outcome = 'limit' WHERE id = ?`, e.bert); err != nil {
		t.Fatal(err)
	}
	equalJSON(t, e.getOK(path), `{"prices":{"configured":true,"outcome":"limit","newest":"2026-11-17","since":"2025-12-01"},"positions":[`+position+`]}`)

	// Every screen has this account's one figure.
	growth := decode[growthBody](t, e.getOK("/api/accounts/"+id(etfs)+"/growth?period=all"))
	if growth.Value != 47360 || growth.Own != 30395 || growth.Total != 16965 || growth.PricesFrom == nil || *growth.PricesFrom != "2025-12-01" ||
		growth.PercentTenths == nil || *growth.PercentTenths != 467 || growth.Unknown || len(growth.Transfers) != 0 {
		t.Errorf("growth: %+v", growth)
	}
	if w := decode[wealthBody](t, e.getOK("/api/wealth?period=all")); w.Value != 47360 || w.Investments.Total != 16965 || w.Accounts[0].Value != 47360 {
		t.Errorf("wealth: %+v", w)
	}
	for _, a := range decode[[]ledger.Account](t, e.getOK("/api/accounts")) {
		if a.ID == etfs && (a.Balance != 47360 || a.BalanceDate == nil || *a.BalanceDate != "2026-11-17") {
			t.Errorf("account: %d on %v", a.Balance, a.BalanceDate)
		}
	}

	trade := func(i int) string { return "/api/trades/" + id(p.Trades[i].ID) }
	r := e.as(e.bert, "PATCH", trade(3), `{"kind":"sell","date":"2025-06-03","quantity":3000000,"price":1200000,"costs":100}`)
	if msg := expectError(t, r, http.StatusBadRequest, "invalid"); msg != "Op 3 juni 2025 had je er 2,5." {
		t.Errorf("oversold: %q", msg)
	}
	r = e.as(e.bert, "PATCH", trade(3), `{"kind":"sell","date":"2025-06-03","quantity":2500000,"price":1200000,"costs":100}`)
	if got := decode[ledger.Position](t, r.body); r.status != http.StatusOK || got.Quantity != 2000000 || got.Value != 23680 {
		t.Errorf("changed: %d %s", r.status, r.body)
	}
	for _, body := range []string{
		`{"quantity":1000000}`, // half a trade would make the rest 0
		`{"kind":"sell","date":"2025-06-03","quantity":1000000,"costs":0}`,
		`{"kind":"sell","date":"2025-06-03","quantity":1000000,"price":1}`,
		`{"kind":"gift","date":"2025-06-03","quantity":1000000,"price":1,"costs":0}`,
		`{"kind":"sell","date":"2025-06-03","quantity":1.5,"price":1,"costs":0}`,
		`{"isin":"XS0000000017","kind":"sell","date":"2025-06-03","quantity":1000000,"price":1,"costs":0}`, // the ISIN stays
		`{"positionId":1,"kind":"sell","date":"2025-06-03","quantity":1000000,"price":1,"costs":0}`,
	} {
		expectError(t, e.as(e.bert, "PATCH", trade(3), body), http.StatusBadRequest, "invalid")
	}
	if msg := expectError(t, e.as(e.bert, "DELETE", trade(0), ""), http.StatusBadRequest, "invalid"); msg != "Op 3 juni 2025 had je er geen." {
		t.Errorf("deleting what was sold: %q", msg)
	}
	for _, i := range []int{3, 0, 1, 2} {
		if r := e.as(e.bert, "DELETE", trade(i), ""); r.status != http.StatusNoContent || r.body != "" {
			t.Errorf("delete: %d %s", r.status, r.body)
		}
	}
	if msg := expectError(t, e.as(e.bert, "DELETE", trade(0), ""), http.StatusNotFound, "not_found"); msg != "Aankoop of verkoop niet gevonden." {
		t.Errorf("deleted twice: %q", msg)
	}
	if e.count(`SELECT COUNT(*) FROM positions`) != 0 || e.count(`SELECT COUNT(*) FROM prices`) != 0 {
		t.Error("the position outlived its last trade")
	}
}

// What cannot be saved costs no call of the owner's key, and nobody else's
// request does.
func TestTradeRefusedBeforeAnyCall(t *testing.T) {
	e, etfs := tradeEnv(t)
	fund := e.addWealth(`{"name":"Fonds","type":"investment","tracking":"total"}`)
	e.savePriceKey(e.partner)
	buy := func(isin, date string, quantity int64) string {
		return `{"isin":"` + isin + `","kind":"buy","date":"` + date + `","quantity":` + id(quantity) + `,"price":1000000,"costs":0}`
	}
	good := buy(priceISIN, "2026-02-02", 1000000)
	for _, tc := range []struct {
		what    string
		user    int64
		account int64
		body    string
		status  int
		code    string
		message string
	}{
		{"another user's account", e.partner, etfs, good, 404, "not_found", "Rekening niet gevonden."},
		{"no account", e.bert, 999999, good, 404, "not_found", "Rekening niet gevonden."},
		{"a fund", e.bert, fund, good, 400, "invalid", "Deze rekening houdt geen ETF's of aandelen bij."},
		{"tomorrow", e.bert, etfs, buy(priceISIN, "2026-11-19", 1000000), 400, "invalid", "Kies vandaag of een dag in het verleden."},
		{"no pieces", e.bert, etfs, buy(priceISIN, "2026-02-02", 0), 400, "invalid", "Vul in hoeveel stuks het zijn."},
		{"a wrong check digit", e.bert, etfs, buy("XS0000000008", "2026-02-02", 1000000), 400, "invalid", "Dit is geen geldige ISIN. Kijk ze na op je overzicht."},
		{"no ISIN", e.bert, etfs, buy("", "2026-02-02", 1000000), 400, "invalid", "Dit is geen geldige ISIN. Kijk ze na op je overzicht."},
		{"no price", e.bert, etfs, `{"isin":"XS0000000009","kind":"buy","date":"2026-02-02","quantity":1000000,"costs":0}`, 400, "invalid", "Vul de prijs en de kosten in, ook als ze € 0 zijn."},
		{"no kind", e.bert, etfs, `{"isin":"XS0000000009","date":"2026-02-02","quantity":1000000,"price":1,"costs":0}`, 400, "invalid", "Kies aankoop of verkoop."},
		{"selling what was never bought", e.bert, etfs, `{"isin":"XS0000000009","kind":"sell","date":"2026-02-02","quantity":1000000,"price":1,"costs":0}`, 400, "invalid", "Op 2 februari had je er geen."},
		{"an unknown position", e.bert, etfs, `{"positionId":999999,"kind":"buy","date":"2026-02-02","quantity":1000000,"price":1,"costs":0}`, 404, "not_found", "ETF of aandeel niet gevonden."},
		{"two answers to which one", e.bert, etfs, `{"positionId":1,"isin":"XS0000000009","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1,"costs":0}`, 400, "invalid", "De gegevens kloppen niet."},
	} {
		calls := e.newCalls(func() {
			if msg := expectError(t, e.as(tc.user, "POST", tradesPath(tc.account), tc.body), tc.status, tc.code); msg != tc.message {
				t.Errorf("%s: %q", tc.what, msg)
			}
		})
		if len(calls) != 0 {
			t.Errorf("%s asked %q", tc.what, calls)
		}
	}
	if _, err := e.db.Exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'member', 'read')`, etfs, e.partner); err != nil {
		t.Fatal(err)
	}
	calls := e.newCalls(func() {
		expectError(t, e.as(e.partner, "POST", tradesPath(etfs), good), http.StatusForbidden, "forbidden")
	})
	if len(calls) != 0 || e.count(`SELECT COUNT(*) FROM positions`) != 0 {
		t.Errorf("read-only: asked %q", calls)
	}
	expectError(t, e.as(e.bert, "GET", "/api/accounts/"+id(fund)+"/positions", ""), http.StatusBadRequest, "invalid")
}

// Without an answer of the service nothing is saved.
func TestTradeWithoutPrices(t *testing.T) {
	e, etfs := tradeEnv(t)
	good := `{"isin":"` + priceISIN + `","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`
	e.priceFailures("POST", tradesPath(etfs), good)
	known := e.prices.Prices
	const none = "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde."
	e.prices.Prices = nil // the search answers, the call for the year does not
	if msg := expectError(t, e.as(e.bert, "POST", tradesPath(etfs), good), http.StatusBadRequest, "invalid"); msg != none {
		t.Errorf("an unknown code: %q", msg)
	}
	e.prices.Prices = known
	e.prices.Errs = map[string]error{"ABCD.AS": prices.ErrRefused}
	if msg := expectError(t, e.as(e.bert, "POST", tradesPath(etfs), good), http.StatusBadRequest, "invalid"); msg != none {
		t.Errorf("an ETF outside the plan: %q", msg)
	}
	e.prices.Errs = nil
	if r := e.as(e.bert, "DELETE", "/api/prices/key", ""); r.status != http.StatusNoContent {
		t.Fatal(r.status)
	}
	expectError(t, e.as(e.bert, "POST", tradesPath(etfs), good), http.StatusConflict, "no_price_key")
	for _, table := range []string{"positions", "trades", "prices"} {
		if n := e.count(`SELECT COUNT(*) FROM ` + table); n != 0 {
			t.Errorf("%d rows in %s", n, table)
		}
	}
	// What is on the account needs no key.
	e.savePriceKey(e.bert)
	p := e.trade(etfs, good)
	e.as(e.bert, "DELETE", "/api/prices/key", "")
	e.trade(etfs, good)
	if r := e.as(e.bert, "PATCH", "/api/trades/"+id(p.Trades[0].ID), `{"kind":"buy","date":"2026-02-02","quantity":2000000,"price":1000000,"costs":0}`); r.status != http.StatusOK {
		t.Errorf("change: %d %s", r.status, r.body)
	}
	got := decode[positionsBody](t, e.getOK("/api/accounts/"+id(etfs)+"/positions"))
	if got.Prices.Configured || got.Prices.Newest == nil || *got.Prices.Newest != "2026-11-17" || len(got.Positions) != 1 || got.Positions[0].Quantity != 3000000 {
		t.Errorf("without a key: %+v", got)
	}
}

// Purchases that ask the service share the limit of the lookups; one of an ETF
// on the account asks nothing and is never held back.
func TestTradeLimitPerHour(t *testing.T) {
	e, etfs := tradeEnv(t) // saving the key is the first
	good := `{"isin":"` + priceISIN + `","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`
	e.trade(etfs, good)
	for range 18 {
		e.trade(etfs, good)
		e.getOK("/api/prices/lookup?isin=" + priceISIN)
	}
	other := e.addWealth(etfAccount)
	calls := e.newCalls(func() {
		expectError(t, e.as(e.bert, "POST", tradesPath(other), good), http.StatusTooManyRequests, "rate_limited")
		e.trade(etfs, good)
	})
	if len(calls) != 0 || e.count(`SELECT COUNT(*) FROM positions`) != 1 {
		t.Errorf("past the limit: asked %q", calls)
	}
}

// meanwhile is a price service that lets something else happen first, once,
// while Saldo waits for the year.
type meanwhile struct {
	prices.Client
	do func()
}

func (m *meanwhile) Closes(ctx context.Context, key, code, from string) ([]wealth.Close, error) {
	if do := m.do; do != nil {
		m.do = nil
		do()
	}
	return m.Client.Closes(ctx, key, code, from)
}

// Another save finishes while the first waits for the service. It could not if
// that wait held the database.
func TestTradeSavedWhileAsking(t *testing.T) {
	e, etfs := tradeEnv(t)
	service := &meanwhile{Client: e.prices}
	e.s.opts.Prices = prices.New(e.db, e.box, service, func() time.Time { return e.now }, e.s.log)
	good := `{"isin":"` + priceISIN + `","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`
	service.do = func() { e.trade(etfs, good) }
	if p := e.trade(etfs, good); len(p.Trades) != 2 || p.Quantity != 2000000 {
		t.Errorf("the second first purchase: %+v", p)
	}
	if n := e.count(`SELECT COUNT(*) FROM positions`); n != 1 {
		t.Errorf("%d positions of one ISIN", n)
	}

	gone := e.addWealth(etfAccount)
	service.do = func() { e.as(e.bert, "DELETE", "/api/accounts/"+id(gone), "") }
	expectError(t, e.as(e.bert, "POST", tradesPath(gone), good), http.StatusNotFound, "not_found")
	if n := e.count(`SELECT COUNT(*) FROM positions`); n != 1 {
		t.Errorf("%d positions after the account went", n)
	}
}

// Sold completely: not waiting for a new price any more.
func TestPositionsNewestPrice(t *testing.T) {
	e, etfs := tradeEnv(t)
	p := e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`)
	e.trade(etfs, `{"positionId":`+id(p.ID)+`,"kind":"sell","date":"2026-03-02","quantity":1000000,"price":1000000,"costs":0}`)
	got := decode[positionsBody](t, e.getOK("/api/accounts/"+id(etfs)+"/positions"))
	if got.Prices.Newest != nil || got.Prices.Since == nil || *got.Prices.Since != "2025-12-01" {
		t.Errorf("prices: %+v", got.Prices)
	}
}

func TestPositionsWithoutPriceService(t *testing.T) {
	h, _ := demoServer(t)
	r := do(t, h, "POST", "/api/accounts", etfAccount)
	if r.status != http.StatusCreated {
		t.Fatalf("%d %s", r.status, r.body)
	}
	etfs := decode[ledger.Account](t, r.body).ID
	equalJSON(t, do(t, h, "GET", "/api/accounts/"+id(etfs)+"/positions", "").body,
		`{"prices":{"configured":false,"outcome":null,"newest":null,"since":null},"positions":[]}`)
	expectError(t, do(t, h, "POST", tradesPath(etfs), `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`),
		http.StatusServiceUnavailable, "unavailable")
}

// A new ETF has just brought its year of prices: the round of tonight, which can
// still come during the day, does not spend a third call on it.
func TestNewETFWaitsForTheNextNight(t *testing.T) {
	e, etfs := tradeEnv(t)
	e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-02","quantity":1000000,"price":1000000,"costs":0}`)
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
	if calls := nightly(); !slices.Equal(calls, []string{"closes ABCD.AS 2026-11-12"}) {
		t.Errorf("the next day: asked %q", calls)
	}
}

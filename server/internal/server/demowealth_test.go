package server

import (
	"net/http"
	"path/filepath"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/demo"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

// The wealth of demo mode through the routes: one amount per account on every screen, a key that works and can not be
// replaced, and nothing of it for Partner.
func TestDemoWealthRoutes(t *testing.T) {
	box, err := secrets.Load(filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	h, d := demoServer(t, func(o *Options) {
		o.Prices = prices.New(o.DB, box, demo.Prices(), demoClock.Now, nil)
		if _, err := demo.SeedInvestments(t.Context(), o.DB, o.Prices, nil); err != nil {
			t.Fatal(err)
		}
	})
	get := func(path string) string {
		t.Helper()
		r := do(t, h, "GET", path, "")
		if r.status != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, r.status, r.body)
		}
		return r.body
	}
	balances := map[int64]int64{}
	names := map[string]int64{}
	for _, a := range decode[[]ledger.Account](t, get("/api/accounts")) {
		if a.Type != "current" {
			balances[a.ID], names[a.Name] = a.Balance, a.ID
		}
	}
	w := decode[wealthBody](t, get("/api/wealth?period=all"))
	if w.Value != 2961873 || w.Own != 2823261 || w.Total != 138612 || w.Growth != 138612 || w.TotalUnknown ||
		w.Investments.Value != 1251873 || w.Investments.Total != 122142 || *w.Investments.PercentTenths != 108 ||
		w.Savings.Value != 1710000 || w.Savings.Total != 16470 || len(w.Accounts) != 4 {
		t.Errorf("wealth: %+v", w)
	}
	for _, a := range w.Accounts {
		g := decode[growthBody](t, get("/api/accounts/"+id(a.ID)+"/growth?period=all"))
		if a.Value != balances[a.ID] || g.Value != a.Value || g.Total != a.Total || g.PricesFrom != nil {
			t.Errorf("account %d: balance %d, wealth %d + %d, growth %d + %d", a.ID, balances[a.ID], a.Value, a.Total, g.Value, g.Total)
		}
	}
	etfs := id(names["Beleggingen"])
	p := decode[positionsBody](t, get("/api/accounts/"+etfs+"/positions"))
	if !p.Prices.Configured || p.Prices.Outcome != nil || p.Prices.Newest == nil || *p.Prices.Newest != "2026-11-17" || len(p.Positions) != 3 {
		t.Errorf("positions: %+v", p)
	}
	expectError(t, do(t, h, "PUT", "/api/prices/key", `{"key":"x"}`), http.StatusBadRequest, "invalid")
	expectError(t, do(t, h, "DELETE", "/api/prices/key", ""), http.StatusBadRequest, "invalid")
	equalJSON(t, get("/api/prices/key"), `{"configured":true,"outcome":null,"day":null}`)
	equalJSON(t, get("/api/prices/lookup?isin=XS0000000405"),
		`{"isin":"XS0000000405","name":"Voorbeeld Vastgoed ETF","exchange":"Euronext Parijs","price":256000,"date":"2026-11-17"}`)
	r := do(t, h, "POST", "/api/accounts/"+etfs+"/trades", `{"isin":"XS0000000405","kind":"buy","date":"2026-11-18","quantity":4000000,"price":256000,"costs":300}`)
	if r.status != http.StatusCreated {
		t.Errorf("a purchase: %d %s", r.status, r.body)
	}

	partner := New(Options{DB: d, Demo: true, Clock: demoClock, Viewer: func(*http.Request) (int64, bool) { return demo.Partner, true }})
	if got := decode[wealthBody](t, do(t, partner, "GET", "/api/wealth?period=all", "").body); len(got.Accounts) != 0 || got.Value != 0 {
		t.Errorf("Partner's wealth: %+v", got)
	}
	expectError(t, do(t, partner, "GET", "/api/accounts/"+etfs+"/positions", ""), http.StatusNotFound, "not_found")
}

package server

import (
	"net/http"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// wealthFixture is a savings account with € 36 interest (opened 1 January) and
// a fund that already had € 200 gain when it was added (1 August).
func wealthFixture(t *testing.T) (e *bankEnv, pot, fund int64) {
	t.Helper()
	e = newBankEnv(t)
	pot = e.addWealth(`{"name":"Potje","type":"savings","iban":"BE83363012345615"}`,
		`{"balance":100000,"ownIn":100000,"date":"2026-01-01"}`, `{"balance":103600,"ownIn":0,"date":"2026-10-01"}`)
	fund = e.addWealth(`{"name":"Fonds","type":"investment","tracking":"total"}`, `{"balance":120000,"ownIn":100000,"date":"2026-08-01"}`)
	return e, pot, fund
}

// addWealth makes an account of Bert with these balances.
func (e *bankEnv) addWealth(body string, balances ...string) int64 {
	e.t.Helper()
	r := e.as(e.bert, "POST", "/api/accounts", body)
	if r.status != http.StatusCreated {
		e.t.Fatalf("create: %d %s", r.status, r.body)
	}
	a := decode[ledger.Account](e.t, r.body).ID
	for _, b := range balances {
		if r := e.as(e.bert, "PUT", "/api/accounts/"+id(a)+"/balance", b); r.status != http.StatusOK {
			e.t.Fatalf("balance: %d %s", r.status, r.body)
		}
	}
	return a
}

func (e *bankEnv) getOK(path string) string {
	e.t.Helper()
	r := e.as(e.bert, "GET", path, "")
	if r.status != http.StatusOK {
		e.t.Fatalf("GET %s: %d %s", path, r.status, r.body)
	}
	return r.body
}

// transferToPot books € 50 from account from to the pot, after its last typed balance.
func (e *bankEnv) transferToPot(from int64) {
	e.t.Helper()
	if _, err := e.db.Exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_iban, status, dedupe_key)
		VALUES (?, -5000, '2026-11-02', 'BE83363012345615', 'booked', 'w-1')`, from); err != nil {
		e.t.Fatal(err)
	}
}

func TestWealthRoute(t *testing.T) {
	e, pot, fund := wealthFixture(t)
	r := e.as(e.bert, "POST", "/api/accounts", `{"name":"Contant","type":"current","balance":500}`)
	if r.status != http.StatusCreated {
		t.Fatalf("create: %d %s", r.status, r.body)
	}
	// € 50 to the pot after its last typed balance: value and own money, no growth
	e.transferToPot(decode[ledger.Account](t, r.body).ID)
	var balances int64
	for _, a := range decode[[]ledger.Account](t, e.getOK("/api/accounts")) {
		if a.Type != "current" {
			balances += a.Balance
		}
	}
	if balances != 228600 { // 103600 + 5000 + 120000
		t.Fatalf("balances %d", balances)
	}
	for period, want := range map[string]struct {
		from   string
		growth int64
	}{"all": {"2026-01-01", 23600}, "1y": {"2026-01-01", 3600}, "6m": {"2026-05-18", 3600}} {
		got := decode[wealthBody](t, e.getOK("/api/wealth?period="+period))
		if got.Period != period || got.From == nil || *got.From != want.from || got.Growth != want.growth || got.Total != 23600 {
			t.Errorf("%s: %+v", period, got)
		}
		if got.Value != balances || got.Value-got.Own != 23600 {
			t.Errorf("%s: value %d own %d, balances %d", period, got.Value, got.Own, balances)
		}
		if got.Investments.Total+got.Savings.Total != 23600 || got.Investments.Value+got.Savings.Value != balances ||
			got.Investments.Growth+got.Savings.Growth != want.growth {
			t.Errorf("%s groups: %+v %+v", period, got.Investments, got.Savings)
		}
		if p := got.Investments.PercentTenths; p == nil || *p != 200 {
			t.Errorf("%s: percent %v", period, p)
		}
		if len(got.Accounts) != 2 || got.Accounts[0].Total+got.Accounts[1].Total != 23600 ||
			got.Accounts[0].ID != pot || got.Accounts[0].PercentTenths != nil || got.Accounts[1].ID != fund || got.Accounts[1].PercentTenths == nil {
			t.Errorf("%s accounts: %+v", period, got.Accounts)
		}
		if n := len(got.Points); n == 0 || got.Points[0].Date != want.from || got.Points[n-1].Value != balances {
			t.Errorf("%s points: %+v", period, got.Points)
		}
	}
	equalJSON(t, e.getOK("/api/wealth?scope=gedeeld&period=6m"), `{"period":"6m","from":null,"value":0,"own":0,"growth":0,"total":0,"unknown":false,"totalUnknown":false,"points":[],
		"investments":{"value":0,"growth":0,"total":0,"unknown":false,"totalUnknown":false,"percentTenths":null},
		"savings":{"value":0,"growth":0,"total":0,"unknown":false,"totalUnknown":false},"accounts":[]}`)
	if got := decode[wealthBody](t, e.getOK("/api/wealth?scope=persoonlijk&period=all")); got.Value != balances {
		t.Errorf("persoonlijk: %+v", got)
	}
	r = e.as(e.bert, "POST", "/api/accounts", `{"name":"Samen","type":"savings","balance":4000}`)
	shared := decode[ledger.Account](t, r.body).ID
	if r := e.as(e.bert, "PATCH", "/api/accounts/"+id(shared), `{"shared":true}`); r.status != http.StatusOK {
		t.Fatalf("share: %d %s", r.status, r.body)
	}
	if got := decode[wealthBody](t, e.getOK("/api/wealth?scope=gedeeld&period=all")); got.Value != 4000 || got.Total != 0 ||
		len(got.Accounts) != 1 || got.Accounts[0].ID != shared {
		t.Errorf("gedeeld with a shared pot: %+v", got)
	}
	if got := decode[wealthBody](t, e.getOK("/api/wealth?scope=persoonlijk&period=all")); got.Value != balances ||
		len(got.Accounts) != 2 || got.Accounts[0].ID != pot || got.Accounts[1].ID != fund {
		t.Errorf("persoonlijk without it: %+v", got)
	}
	expectError(t, e.as(e.bert, "GET", "/api/wealth?period=2y", ""), http.StatusBadRequest, "invalid")
	expectError(t, e.as(e.bert, "GET", "/api/wealth?period=all&scope=x", ""), http.StatusBadRequest, "invalid")
}

func TestGrowthRoute(t *testing.T) {
	e, pot, fund := wealthFixture(t)
	cur := decode[ledger.Account](t, e.as(e.bert, "POST", "/api/accounts", `{"name":"Contant","type":"current"}`).body).ID
	e.transferToPot(cur)
	path := func(a int64, period string) string { return "/api/accounts/" + id(a) + "/growth?period=" + period }

	got := decode[growthBody](t, e.getOK(path(pot, "6m")))
	if got.From == nil || *got.From != "2026-05-18" || got.Value != 108600 || got.Own != 105000 || got.Growth != 3600 || got.Total != 3600 ||
		got.PercentTenths != nil || got.PricesFrom != nil {
		t.Errorf("pot: %+v", got)
	}
	if len(got.Transfers) != 1 || got.Transfers[0].Date != "2026-11-02" || got.Transfers[0].Amount != 5000 || got.Transfers[0].Count != 1 {
		t.Errorf("transfers: %+v", got.Transfers)
	}
	equalJSON(t, e.getOK(path(fund, "6m")), `{"period":"6m","from":"2026-08-01","value":120000,"own":100000,"growth":0,"total":20000,
		"today":"2026-11-18","unknown":false,"totalUnknown":false,"percentTenths":200,"transfers":[],"pricesFrom":null,"points":`+jsonBody(decode[growthBody](t, e.getOK(path(fund, "6m"))).Points)+`}`)
	if got := decode[growthBody](t, e.getOK(path(fund, "all"))); got.Growth != 20000 || len(got.Points) == 0 || got.Points[0].Date != "2026-08-01" {
		t.Errorf("fund since the beginning: %+v", got)
	}

	r := e.as(e.bert, "GET", path(cur, "all"), "")
	expectError(t, r, http.StatusBadRequest, "invalid")
	equalJSON(t, r.body, `{"error":{"code":"invalid","message":"Groei bestaat alleen voor sparen en beleggen."}}`)
	r = e.as(e.bert, "GET", path(pot, ""), "")
	equalJSON(t, r.body, `{"error":{"code":"invalid","message":"Kies 6 maanden, 1 jaar of alles."}}`)
	expectError(t, e.as(e.partner, "GET", path(pot, "all"), ""), http.StatusNotFound, "not_found")
}

// Growth that is not or only partly known, over the period and since the beginning.
func TestWealthUnknown(t *testing.T) {
	e := newBankEnv(t)
	pot := e.addWealth(`{"name":"Potje","type":"savings"}`,
		`{"balance":1200000,"date":"2026-06-03"}`, `{"balance":1250000,"date":"2026-10-02"}`, `{"balance":1293600,"ownIn":40000,"date":"2026-11-18"}`)
	old := e.addWealth(`{"name":"Oud","type":"savings"}`,
		`{"balance":1000,"date":"2024-01-01"}`, `{"balance":2000,"date":"2024-06-01"}`, `{"balance":2100,"ownIn":0,"date":"2026-10-01"}`)
	fund := e.addWealth(`{"name":"Fonds","type":"investment","tracking":"total"}`, `{"balance":120000,"date":"2026-09-02"}`)
	for _, tc := range []struct {
		account        int64
		period         string
		growth, total  int64
		unknown, since bool
	}{
		{pot, "6m", 3600, 3600, true, true},
		{old, "6m", 100, 100, false, true},
		{old, "all", 100, 100, true, true},
		{fund, "6m", 0, 0, false, true},
		{fund, "all", 0, 0, true, true},
	} {
		got := decode[growthBody](t, e.getOK("/api/accounts/"+id(tc.account)+"/growth?period="+tc.period))
		if got.Growth != tc.growth || got.Total != tc.total || got.Unknown != tc.unknown || got.TotalUnknown != tc.since || got.Today != "2026-11-18" {
			t.Errorf("%d over %s: %+v", tc.account, tc.period, got)
		}
	}
	got := decode[wealthBody](t, e.getOK("/api/wealth?period=6m"))
	if !got.Unknown || !got.TotalUnknown || !got.Savings.Unknown || !got.Savings.TotalUnknown || got.Investments.Unknown || !got.Investments.TotalUnknown {
		t.Errorf("wealth: %+v", got)
	}
	for _, a := range got.Accounts {
		if !a.TotalUnknown {
			t.Errorf("account: %+v", a)
		}
	}
}

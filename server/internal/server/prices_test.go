package server

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

const (
	priceKey  = "secret-marker-koersen" // noLeaks looks for the first part
	priceISIN = "XS0000000009"          // invented
)

// priceEnv is a bankEnv whose price service knows one ETF.
func priceEnv(t *testing.T) *bankEnv {
	t.Helper()
	e := newBankEnv(t)
	e.prices.Listings[priceISIN] = []prices.Listing{
		{ISIN: priceISIN, Code: "ABCD.PA", Name: "Fonds Parijs", Currency: "EUR", Price: 1183000, Date: "2026-11-17"},
		{ISIN: priceISIN, Code: "ABCD.AS", Name: "Fonds Wereld", Currency: "EUR", Price: 1184000, Date: "2026-11-17"},
	}
	return e
}

// keyCheck is what the check of a key searches for; it has no listing in euro.
func keyCheck() map[string][]prices.Listing {
	const isin = "IE00B4L5Y983"
	return map[string][]prices.Listing{isin: {{ISIN: isin, Code: "WRLD.LSE", Name: "Wereld", Currency: "USD", Price: 1000000, Date: "2026-11-17"}}}
}

func (e *bankEnv) savePriceKey(user int64) {
	e.t.Helper()
	if r := e.as(user, "PUT", "/api/prices/key", `{"key":"`+priceKey+`"}`); r.status != http.StatusOK {
		e.t.Fatalf("save the price key: %d %s", r.status, r.body)
	}
}

// priceFailures are the ways the service does not answer, with what Saldo says.
var priceFailures = []struct {
	err     error
	status  int
	code    string
	message string
}{
	{prices.ErrKey, http.StatusConflict, "price_key_refused", "De koersdienst weigert je sleutel."},
	{prices.ErrRefused, http.StatusConflict, "price_key_refused", "De koersdienst weigert je sleutel."},
	{prices.ErrLimit, http.StatusConflict, "price_limit", "Daglimiet van de koersdienst bereikt. Probeer het morgen opnieuw."},
	{prices.ErrOffline, http.StatusServiceUnavailable, "unavailable", "De koersdienst is nu niet bereikbaar. Probeer het later opnieuw."},
	{fmt.Errorf("%w: %w", prices.ErrOffline, context.DeadlineExceeded), http.StatusServiceUnavailable, "unavailable", "De koersdienst is nu niet bereikbaar. Probeer het later opnieuw."},
}

func (e *bankEnv) priceFailures(method, path, body string) {
	e.t.Helper()
	for _, f := range priceFailures {
		e.prices.Err = f.err
		r := e.as(e.bert, method, path, body)
		if msg := expectError(e.t, r, f.status, f.code); msg != f.message {
			e.t.Errorf("%s %s with %v: %q", method, path, f.err, msg)
		}
		e.noLeaks(path, r.body)
	}
	e.prices.Err = nil
}

func TestPriceKey(t *testing.T) {
	const none = `{"configured": false, "outcome": null, "day": null}`
	const fresh = `{"configured": true, "outcome": null, "day": null}`
	e := priceEnv(t)
	get := func(user int64, want string) {
		t.Helper()
		r := e.as(user, "GET", "/api/prices/key", "")
		if r.status != http.StatusOK {
			t.Fatalf("%d %s", r.status, r.body)
		}
		equalJSON(t, r.body, want)
	}
	get(e.bert, none)
	for _, body := range []string{`{}`, `{"key":"  "}`, `{"key":"` + strings.Repeat("a", 101) + `"}`, `{"key":"x","extra":1}`} {
		expectError(t, e.as(e.bert, "PUT", "/api/prices/key", body), http.StatusBadRequest, "invalid")
	}
	if calls := e.prices.Calls(); len(calls) != 0 {
		t.Errorf("asked for no key: %q", calls)
	}
	body := `{"key":" ` + priceKey + `\r\n"}`
	e.priceFailures("PUT", "/api/prices/key", body)
	get(e.bert, none)

	r := e.as(e.bert, "PUT", "/api/prices/key", body)
	if r.status != http.StatusOK {
		t.Fatalf("save: %d %s", r.status, r.body)
	}
	equalJSON(t, r.body, fresh)
	if _, err := e.db.Exec(`UPDATE users SET price_day = '2026-11-18', price_outcome = 'ok' WHERE id = ?`, e.bert); err != nil {
		t.Fatal(err)
	}
	get(e.bert, `{"configured": true, "outcome": "ok", "day": "2026-11-18"}`)
	get(e.partner, none)

	// Partner's own actions leave Bert's key alone.
	if r := e.as(e.partner, "DELETE", "/api/prices/key", ""); r.status != http.StatusNoContent || r.body != "" {
		t.Errorf("remove without a key: %d %s", r.status, r.body)
	}
	get(e.bert, `{"configured": true, "outcome": "ok", "day": "2026-11-18"}`)
	if r := e.as(e.bert, "DELETE", "/api/prices/key", ""); r.status != http.StatusNoContent {
		t.Errorf("remove: %d %s", r.status, r.body)
	}
	get(e.bert, none)
	e.noLeaks("the log", e.logs.String())
}

func TestPriceLookup(t *testing.T) {
	e := priceEnv(t)
	path := "/api/prices/lookup?isin=" + priceISIN
	if msg := expectError(t, e.as(e.bert, "GET", path, ""), http.StatusConflict, "no_price_key"); msg != "Vul eerst je sleutel voor koersen in bij Instellingen." {
		t.Errorf("without a key: %q", msg)
	}
	e.savePriceKey(e.bert)
	e.priceFailures("GET", path, "")
	want := `{"isin": "XS0000000009", "name": "Fonds Wereld", "exchange": "Euronext Amsterdam", "price": 1184000, "date": "2026-11-17"}`
	equalJSON(t, e.as(e.bert, "GET", path, "").body, want)

	// Partner has no key: what Bert looked up shows in nothing.
	other := e.as(e.partner, "GET", path, "")
	unknown := e.as(e.partner, "GET", "/api/prices/lookup?isin=IE00B4L5Y983", "")
	expectError(t, other, http.StatusConflict, "no_price_key")
	if other.body != unknown.body {
		t.Errorf("an ISIN Bert asked %s, another %s", other.body, unknown.body)
	}

	if msg := expectError(t, e.as(e.bert, "GET", "/api/prices/lookup?isin=IE00B4L5Y983", ""), http.StatusBadRequest, "invalid"); msg != "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde." {
		t.Errorf("no listing: %q", msg)
	}
	asked := len(e.prices.Calls())
	for _, isin := range []string{"", "XS0000000008"} {
		if msg := expectError(t, e.as(e.bert, "GET", "/api/prices/lookup?isin="+isin, ""), http.StatusBadRequest, "invalid"); msg != "Dit is geen geldige ISIN. Kijk ze na op je overzicht." {
			t.Errorf("ISIN %q: %q", isin, msg)
		}
	}

	// 20 per hour per user, saving the key included; 11 so far.
	for range 9 {
		equalJSON(t, e.as(e.bert, "GET", path, "").body, want)
	}
	r := e.as(e.bert, "GET", path, "")
	expectError(t, r, http.StatusTooManyRequests, "rate_limited")
	if r.header.Get("Retry-After") == "" {
		t.Error("no Retry-After")
	}
	if n := len(e.prices.Calls()); n != asked {
		t.Errorf("%d calls for what was known or is no ISIN", n-asked)
	}
	expectError(t, e.as(e.partner, "GET", path, ""), http.StatusConflict, "no_price_key") // a limit of their own
	expectError(t, e.as(e.bert, "PUT", "/api/prices/key", `{"key":"`+priceKey+`"}`), http.StatusTooManyRequests, "rate_limited")
	if n := len(e.prices.Calls()); n != asked {
		t.Errorf("%d calls past the limit", n-asked)
	}
	e.noLeaks("the log", e.logs.String())
	if strings.Contains(e.logs.String(), priceISIN) {
		t.Error("the log names an ISIN")
	}
}

// The real client behind the routes: the address holds the key, the log does not.
func TestPriceKeyInTheAddressIsNotLogged(t *testing.T) {
	e := priceEnv(t)
	e.s.opts.Prices = prices.New(e.db, e.box, prices.EODHD{Base: "http://127.0.0.1:1"}, nil, e.s.log)
	r := e.as(e.bert, "PUT", "/api/prices/key", `{"key":"`+priceKey+`"}`)
	expectError(t, r, http.StatusServiceUnavailable, "unavailable")
	e.noLeaks("the answer", r.body)
	e.noLeaks("the log", e.logs.String())
	if !strings.Contains(e.logs.String(), "prices: call failed") {
		t.Error("an outage is not logged")
	}
}

func TestPricesOffAndDemo(t *testing.T) {
	routes := [][3]string{
		{"GET", "/api/prices/key"},
		{"PUT", "/api/prices/key", `{"key":"x"}`},
		{"DELETE", "/api/prices/key"},
		{"GET", "/api/prices/lookup?isin=" + priceISIN},
	}
	h, _ := demoServer(t)
	for _, c := range routes {
		expectError(t, do(t, h, c[0], c[1], c[2]), http.StatusServiceUnavailable, "unavailable")
	}

	box, err := secrets.Load(filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	fake := &prices.Fake{}
	h, _ = demoServer(t, func(o *Options) { o.Prices = prices.New(o.DB, box, fake, nil, nil) })
	for _, c := range routes[1:3] { // a key that is removed could not be saved again
		if msg := expectError(t, do(t, h, c[0], c[1], c[2]), http.StatusBadRequest, "invalid"); msg != "Niet beschikbaar in de demo." {
			t.Errorf("%s in demo: %q", c[0], msg)
		}
	}
	if calls := fake.Calls(); !slices.Equal(calls, nil) {
		t.Errorf("the demo asked %q", calls)
	}
}

// Deleting a user takes their key, and their accounts with every position, trade and price.
func TestPriceDataGoesWithTheUser(t *testing.T) {
	e := priceEnv(t)
	e.savePriceKey(e.partner)
	for i, user := range []int64{e.bert, e.partner} {
		for _, q := range []string{
			`INSERT INTO accounts (id, type, source, name, tracking) VALUES (?1, 'investment', 'manual', 'ETF', 'positions')`,
			`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?1, ?2, 'manager', 'edit')`,
			`INSERT INTO positions (id, account_id, isin, code, name) VALUES (?1, ?1, 'XS0000000009', 'ABCD.AS', 'Fonds')`,
			`INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (?1, 'buy', '2026-01-02', 1000000, 1184000, 11840)`,
			`INSERT INTO prices (position_id, date, price) VALUES (?1, '2026-01-02', 1184000)`,
		} {
			if _, err := e.db.Exec(q, 50+i, user); err != nil {
				t.Fatalf("%s: %v", q, err)
			}
		}
	}
	if r := e.as(e.bert, "DELETE", "/api/users/"+id(e.partner), ""); r.status != http.StatusNoContent {
		t.Fatalf("delete the user: %d %s", r.status, r.body)
	}
	for _, table := range []string{"positions", "trades", "prices"} {
		if n := e.count(`SELECT COUNT(*) FROM ` + table); n != 1 {
			t.Errorf("%s: %d rows, want only Bert's", table, n)
		}
	}
	if n := e.count(`SELECT COUNT(*) FROM users WHERE price_key_enc IS NOT NULL`); n != 0 {
		t.Error("the key outlived its user")
	}
}

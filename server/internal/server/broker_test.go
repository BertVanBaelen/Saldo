package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/banklink"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

const (
	saxoApp  = `{"key":"secret-marker-saxo-key","secret":"secret-marker-saxo-secret"}` // noLeaks looks for the first part
	saxoBack = "https://saldo.example.com/instellingen/saxo/terug"
)

// saxoIs is the answer of GET with these fields, and the others as without a link.
func saxoIs(fields string) string {
	all := map[string]any{"state": nil, "accountId": nil, "sessionUntil": nil, "lastFetch": nil, "fetching": false, "fetchError": nil, "skipped": []string{}, "redirectUrl": saxoBack}
	if err := json.Unmarshal([]byte("{"+fields+"}"), &all); err != nil {
		panic(err)
	}
	return jsonBody(all)
}

func (e *bankEnv) saveSaxo(user int64) {
	e.t.Helper()
	if r := e.as(user, "PUT", "/api/broker/saxo", saxoApp); r.status != http.StatusOK {
		e.t.Fatalf("save the Saxo app: %d %s", r.status, r.body)
	}
}

// loginSaxo starts a sign-in and returns its state.
func (e *bankEnv) loginSaxo(user int64) string {
	e.t.Helper()
	r := e.as(user, "POST", "/api/broker/saxo/login", "")
	if r.status != http.StatusOK {
		e.t.Fatalf("sign in at Saxo: %d %s", r.status, r.body)
	}
	u, err := url.Parse(decode[struct{ URL string }](e.t, r.body).URL)
	if err != nil || u.Query().Get("state") == "" {
		e.t.Fatalf("no sign-in page: %s, %v", r.body, err)
	}
	return u.Query().Get("state")
}

func saxoReturn(state string) string {
	return jsonBody(map[string]string{"code": "secret-marker-code", "state": state})
}

func TestBroker(t *testing.T) {
	e := newBankEnv(t)
	is := func(what string, r response, want string) {
		t.Helper()
		if r.status != http.StatusOK {
			t.Fatalf("%s: %d %s", what, r.status, r.body)
		}
		equalJSON(t, r.body, want)
	}
	get := func(user int64) response { return e.as(user, "GET", "/api/broker/saxo", "") }
	put := func(body string) response { return e.as(e.bert, "PUT", "/api/broker/saxo", body) }
	callback := func(user int64, state string) response {
		return e.as(user, "POST", "/api/broker/saxo/callback", saxoReturn(state))
	}
	refused := func(what string, r response, status int, code, message string) {
		t.Helper()
		if got := expectError(t, r, status, code); got != message {
			t.Errorf("%s: %q", what, got)
		}
		e.noLeaks(what, r.body)
	}
	is("nothing yet", get(e.bert), saxoIs(``))
	for _, body := range []string{`{}`, `{"key":"x"}`, `{"key":"x","secret":"y","extra":1}`} {
		expectError(t, put(body), http.StatusBadRequest, "invalid")
	}
	const away = "Saxo is nu niet bereikbaar. Probeer het later opnieuw."
	for _, x := range []struct {
		err     error
		status  int
		code    string
		message string
	}{
		{saxo.ErrTestKey, http.StatusBadRequest, "invalid", "Dit is de sleutel van je testapp. Neem de App Key en het App Secret van je Live-app."},
		{saxo.ErrUnknownKey, http.StatusBadRequest, "invalid", "Saxo kent deze sleutel niet. Kopieer de App Key van je Live-app opnieuw."},
		{saxo.ErrAddress, http.StatusBadRequest, "invalid", "Bij je app staat een ander terugkeeradres. Zet daar precies dit adres: " + saxoBack},
		{saxo.ErrOffline, http.StatusServiceUnavailable, "unavailable", away},
	} {
		e.saxo.Err = x.err
		refused("a key not taken", put(saxoApp), x.status, x.code, x.message)
	}
	e.saxo.Err = nil
	refused("signing in without a key", e.as(e.bert, "POST", "/api/broker/saxo/login", ""), http.StatusBadRequest, "invalid",
		"Vul eerst de App Key en het App Secret van je Saxo-app in bij Instellingen.")
	is("a key not taken", get(e.bert), saxoIs(``))
	is("saved", put(saxoApp), saxoIs(`"state": "new"`))

	const expired = "Deze aanmelding is verlopen of ongeldig. Begin opnieuw."
	refused("a wrong state", callback(e.bert, "wrong"), http.StatusBadRequest, "invalid", expired)
	e.saxo.Err = saxo.ErrOffline
	refused("Saxo away", callback(e.bert, e.loginSaxo(e.bert)), http.StatusServiceUnavailable, "unavailable", away)
	e.saxo.Err = saxo.ErrRefused
	refused("a wrong secret", callback(e.bert, e.loginSaxo(e.bert)), http.StatusBadRequest, "invalid",
		"Saxo aanvaardt deze aanmelding niet. Kijk het App Secret van je app na en begin opnieuw.")
	e.saxo.Err = nil
	foreign := e.loginSaxo(e.bert)
	refused("someone else's state", callback(e.partner, foreign), http.StatusBadRequest, "invalid", expired)
	state := e.loginSaxo(e.bert)
	const on = `"state": "on", "sessionUntil": "2026-11-18T21:00:00+01:00"`
	gate := make(chan struct{})
	e.saxo.Asked = func() error { <-gate; return nil }
	is("signed in", e.request(e.bert, "POST", "/api/broker/saxo/callback", saxoReturn(state)), saxoIs(on+`, "fetching": true`))
	is("while Saldo fetches", get(e.bert), saxoIs(on+`, "fetching": true`))
	is("Partner meanwhile", get(e.partner), saxoIs(``))
	close(gate)
	e.saxoIdle(e.bert)
	account := `"accountId": ` + strconv.Itoa(e.count(`SELECT id FROM accounts WHERE name = 'Saxo'`))
	fetched := account + `, "lastFetch": "2026-11-18T20:00:00+01:00"`
	saxoOn := saxoIs(on + `, ` + fetched)
	refused("posted twice", callback(e.bert, state), http.StatusBadRequest, "invalid", expired)
	is("fetched", get(e.bert), saxoOn)

	// Partner's own actions leave Bert's link alone.
	is("Partner", get(e.partner), saxoIs(``))
	if r := e.as(e.partner, "DELETE", "/api/broker/saxo", ""); r.status != http.StatusNoContent || r.body != "" {
		t.Errorf("nothing to remove: %d %s", r.status, r.body)
	}
	is("after Partner", get(e.bert), saxoOn)

	// The next one fails, and the one after that finds something Saldo does not keep.
	e.saxo.Asked = func() error { return saxo.ErrOffline }
	callback(e.bert, e.loginSaxo(e.bert))
	is("a fetch that failed", get(e.bert), saxoIs(on+`, `+fetched+`, "fetchError": "offline"`))
	e.saxo.Asked = nil
	e.saxo.Report = []ledger.BrokerTrade{{ID: "1", Name: "Optie", Kind: "buy", Date: "2026-11-17", Unusable: true}}
	callback(e.bert, e.loginSaxo(e.bert))
	is("something left out", get(e.bert), saxoIs(on+`, `+fetched+`, "skipped": ["Optie"]`))
	for range 2 {
		if r := e.as(e.bert, "DELETE", "/api/broker/saxo", ""); r.status != http.StatusNoContent {
			t.Errorf("remove: %d %s", r.status, r.body)
		}
	}
	is("removed", get(e.bert), saxoIs(fetched+`, "skipped": ["Optie"]`))
	if n := e.count(`SELECT COUNT(*) FROM audit_log WHERE event LIKE 'broker%'`); n != 1 {
		t.Errorf("%d audit lines, want only that of the link removed", n)
	}
	if n := e.count(`SELECT COUNT(*) FROM audit_log a JOIN broker_links l ON a.detail = 'link=' || l.id WHERE a.user_id = ? AND a.event = 'broker_link_removed'`, e.bert); n != 1 {
		t.Error("the link removed is not in the audit log")
	}
	e.noLeaks("the log", e.logs.String())
	if strings.Contains(e.logs.String(), state) {
		t.Error("the log holds a state")
	}
}

// Unlinking is done and in the audit log, also when the browser did not wait for it.
func TestBrokerUnlinkedByABrowserThatLeft(t *testing.T) {
	e := newBankEnv(t)
	e.saveSaxo(e.bert)
	gone, leave := context.WithCancel(context.Background())
	leave()
	r := httptest.NewRequestWithContext(gone, "DELETE", "/api/broker/saxo", nil)
	r.Header.Set("X-Test-User", id(e.bert))
	e.h.ServeHTTP(httptest.NewRecorder(), r)
	if n := e.count(`SELECT COUNT(*) FROM broker_links WHERE state = 'off' AND app_key_enc IS NULL AND app_secret_enc IS NULL`); n != 1 {
		t.Error("the link is still there")
	}
	if n := e.count(`SELECT COUNT(*) FROM audit_log WHERE event = 'broker_link_removed' AND user_id = ?`, e.bert); n != 1 {
		t.Errorf("%d audit lines, want 1", n)
	}
}

// The page Saxo sends the browser to has the code and the state in its address:
// not in the log, and in no Referer to another site. As for the bank.
func TestBrokerReturnPageIsNotLogged(t *testing.T) {
	e := newBankEnv(t)
	for _, page := range []string{"/instellingen/saxo/terug", "/bankkoppelingen/terug"} {
		e.logs.Reset()
		r := e.as(e.bert, "GET", page+"?code=secret-marker-code&state=secret-marker-state", "")
		if got := r.header.Get("Referrer-Policy"); r.status != http.StatusOK || got != "same-origin" {
			t.Errorf("%s: %d, Referrer-Policy %q", page, r.status, got)
		}
		e.noLeaks("the log", e.logs.String())
		if !strings.Contains(e.logs.String(), page) {
			t.Errorf("%s is not in the log at all", page)
		}
	}
}

// The real client behind the routes: the address holds the key, the log does not.
func TestBrokerKeyInTheAddressIsNotLogged(t *testing.T) {
	e := newBankEnv(t)
	e.s.opts.Broker = saxo.New(e.db, e.box, saxo.OpenAPI{SignIn: "http://127.0.0.1:1", TestSignIn: "http://127.0.0.1:1"}, nil, e.s.log)
	r := e.as(e.bert, "PUT", "/api/broker/saxo", saxoApp)
	expectError(t, r, http.StatusServiceUnavailable, "unavailable")
	e.noLeaks("the answer", r.body)
	e.noLeaks("the log", e.logs.String())
	if !strings.Contains(e.logs.String(), "saxo: app not accepted") {
		t.Error("an outage is not logged")
	}
}

// Ten sign-ins and ten keys per user per hour, each with a count of its own.
func TestBrokerLimits(t *testing.T) {
	e := newBankEnv(t)
	for range 10 {
		e.saveSaxo(e.bert)
		e.loginSaxo(e.bert)
	}
	for _, r := range []response{e.as(e.bert, "PUT", "/api/broker/saxo", saxoApp), e.as(e.bert, "POST", "/api/broker/saxo/login", "")} {
		expectError(t, r, http.StatusTooManyRequests, "rate_limited")
		if r.header.Get("Retry-After") == "" {
			t.Error("no Retry-After")
		}
	}
	e.saveSaxo(e.partner)
	e.loginSaxo(e.partner)
}

func TestBrokerWithoutPublicURL(t *testing.T) {
	e := newBankEnv(t)
	e.saveSaxo(e.bert)
	e.s.opts.PublicURL = ""
	equalJSON(t, e.as(e.bert, "GET", "/api/broker/saxo", "").body, saxoIs(`"state": "new", "redirectUrl": null`))
	bank := New(Options{DB: e.db, Version: "test", Clock: demoClock, Bank: banklink.New(e.db, e.box, e.bank.open, nil, nil), Viewer: func(*http.Request) (int64, bool) { return e.bert, true }})
	e.saveCredentials(e.bert)
	want := expectError(t, do(t, bank, "POST", "/api/bank/link", ""), http.StatusServiceUnavailable, "unavailable")
	for _, r := range []response{e.as(e.bert, "PUT", "/api/broker/saxo", saxoApp), e.as(e.bert, "POST", "/api/broker/saxo/login", "")} {
		if got := expectError(t, r, http.StatusServiceUnavailable, "unavailable"); got != want {
			t.Errorf("%q, the bank says %q", got, want)
		}
	}
}

func TestBrokerOffAndDemo(t *testing.T) {
	routes := [][3]string{
		{"PUT", "/api/broker/saxo", saxoApp},
		{"DELETE", "/api/broker/saxo"},
		{"POST", "/api/broker/saxo/login"},
		{"GET", "/api/broker/saxo"},
		{"POST", "/api/broker/saxo/callback", `{"code":"x","state":"y"}`},
	}
	h, _ := demoServer(t)
	for _, c := range routes {
		expectError(t, do(t, h, c[0], c[1], c[2]), http.StatusServiceUnavailable, "unavailable")
	}

	box, err := secrets.Load(filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	h, d := demoServer(t, func(o *Options) { o.Broker = saxo.New(o.DB, box, &saxo.Fake{}, nil, nil) })
	for _, c := range routes[:2] { // the key; signing in with the one of the demo is TestDemoSaxoRoutes
		if msg := expectError(t, do(t, h, c[0], c[1], c[2]), http.StatusBadRequest, "invalid"); msg != "Niet beschikbaar in de demo." {
			t.Errorf("%s in demo: %q", c[0], msg)
		}
	}
	equalJSON(t, do(t, h, "GET", "/api/broker/saxo", "").body, saxoIs(`"redirectUrl": "http://example.com/instellingen/saxo/terug"`))
	expectError(t, do(t, h, "POST", "/api/broker/saxo/callback", routes[4][2]), http.StatusBadRequest, "invalid")
	var links int
	if err := d.QueryRow(`SELECT COUNT(*) FROM broker_links`).Scan(&links); err != nil || links != 0 {
		t.Errorf("%d links in the demo, %v", links, err)
	}
}

// Deleting a user takes their link with everything sealed in it; so does deleting
// the account it belongs to.
func TestBrokerGoesWithUserAndAccount(t *testing.T) {
	e := newBankEnv(t)
	for _, user := range []int64{e.bert, e.partner} {
		e.saveSaxo(user)
		if r := e.as(user, "POST", "/api/broker/saxo/callback", saxoReturn(e.loginSaxo(user))); r.status != http.StatusOK {
			t.Fatalf("%d %s", r.status, r.body)
		}
	}
	st := decode[saxo.State](t, e.as(e.bert, "GET", "/api/broker/saxo", "").body)
	if st.AccountID == nil {
		t.Fatalf("no account: %+v", st)
	}
	if r := e.as(e.bert, "DELETE", "/api/users/"+id(e.partner), ""); r.status != http.StatusNoContent {
		t.Fatalf("delete the user: %d %s", r.status, r.body)
	}
	if n := e.count(`SELECT COUNT(*) FROM broker_links`); n != 1 {
		t.Errorf("%d links after the user went, want Bert's", n)
	}
	if r := e.as(e.bert, "DELETE", "/api/accounts/"+id(*st.AccountID), ""); r.status != http.StatusNoContent {
		t.Fatalf("delete the account: %d %s", r.status, r.body)
	}
	if n := e.count(`SELECT COUNT(*) FROM broker_links`); n != 0 {
		t.Errorf("%d links after the account went", n)
	}
	equalJSON(t, e.as(e.bert, "GET", "/api/broker/saxo", "").body, saxoIs(``))
}

// What a fetch brought is shown as any other ETF or share; after unlinking it stays.
func TestBrokerPositions(t *testing.T) {
	e := newBankEnv(t)
	const million = 1_000_000 // all invented
	e.saxo.Held = []ledger.BrokerPosition{{Ref: "11/Etf", Name: "Fonds Wereld", Symbol: "ABCD:xams", Opened: "2025-02-03", Quantity: 12 * million}}
	e.saxo.Report = []ledger.BrokerTrade{{ID: "5001", Ref: "11/Etf", Name: "Fonds Wereld", Symbol: "ABCD:xams", Kind: "sell", Date: "2026-03-02", Quantity: 4 * million, Amount: 50000}}
	e.saveSaxo(e.bert)
	e.as(e.bert, "POST", "/api/broker/saxo/callback", saxoReturn(e.loginSaxo(e.bert)))
	path := "/api/accounts/" + strconv.Itoa(e.count(`SELECT account_id FROM broker_links`)) + "/positions"
	for _, count := range []string{"12000000", "null"} {
		equalJSON(t, e.as(e.bert, "GET", path, "").body, `{"prices": {"configured": false, "outcome": null, "newest": null, "since": null}, "positions": [
			{"id": 1, "isin": null, "name": "Fonds Wereld", "exchange": "", "quantity": 12000000, "price": null, "priceDate": null, "closeDate": null,
			"value": 150000, "own": 150000, "growth": 0, "percentTenths": 0, "priced": false, "brokerQuantity": `+count+`, "oversold": null, "trades": [
			{"id": 2, "kind": "buy", "date": "2026-03-02", "quantity": 16000000, "price": 1250000, "amount": 200000, "costs": 0, "origin": "opening"},
			{"id": 1, "kind": "sell", "date": "2026-03-02", "quantity": 4000000, "price": 1250000, "amount": 50000, "costs": 0, "origin": "saxo"}]}]}`)
		expectError(t, e.as(e.partner, "GET", path, ""), http.StatusNotFound, "not_found")
		e.as(e.bert, "DELETE", "/api/broker/saxo", "")
	}
}

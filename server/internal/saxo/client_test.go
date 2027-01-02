package saxo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// Everything secret in these tests holds this word, so one look at a text tells
// whether it leaks.
const marker = "geheim"

const (
	back    = "https://saldo.example.com/instellingen/saxo/terug"
	code    = marker + "-code"
	liveKey = marker + "-key-live"
)

var app = App{Key: liveKey, Secret: marker + "-secret"}

// host is a sign-in host of Saxo on this machine: it knows apps, and per app one
// renewal token that still works. Set during and answer while nothing asks it.
type host struct {
	*httptest.Server
	t *testing.T

	during func(grant, key string)                               // runs before /token looks at the request
	answer func(w http.ResponseWriter, grant string) (done bool) // answers /token instead

	mu      sync.Mutex
	address map[string]string // by app key: the address to return to
	valid   map[string]string // by app key: the renewal token that works
	n       int               // sessions given
	life    [2]int            // seconds of access and of renewing
	calls   []string          // "check", "authorization_code" or "refresh_token"
}

func newHost(t *testing.T, keys ...string) *host {
	h := &host{t: t, address: map[string]string{}, valid: map[string]string{}, life: [2]int{1200, 3600}}
	for _, k := range keys {
		h.address[k] = back
	}
	h.Server = httptest.NewServer(h)
	t.Cleanup(h.Close)
	return h
}

func (h *host) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	refuse := func(status int, code, text string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		fmt.Fprintf(w, `{"error":%q,"error_description":%q}`, code, text)
	}
	switch r.Method + " " + r.URL.Path {
	case "GET /authorize":
		q := r.URL.Query()
		h.mu.Lock()
		h.calls = append(h.calls, "check")
		address, ok := h.address[q.Get("client_id")]
		h.mu.Unlock()
		switch {
		case q.Get("response_type") != "code" || q.Get("state") == "":
			h.t.Errorf("a sign-in page without what Saxo asks for: %s", r.URL)
		case !ok:
			refuse(400, "invalid_request", "Invalid or unknown client_id")
		case address != q.Get("redirect_uri"):
			refuse(400, "invalid_request", "Value of redirect_uri parameter is not registered")
		default:
			http.Redirect(w, r, "/login", http.StatusFound)
		}
	case "POST /token":
		key, secret, _ := r.BasicAuth()
		grant := r.PostFormValue("grant_type")
		h.mu.Lock()
		h.calls = append(h.calls, grant)
		h.mu.Unlock()
		if h.during != nil {
			h.during(grant, key)
		}
		if h.answer != nil && h.answer(w, grant) {
			return
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		switch {
		case r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" || len(r.URL.RawQuery) > 0:
			h.t.Errorf("not a form: %s %s", r.Header.Get("Content-Type"), r.URL)
		case h.address[key] == "" || secret != app.Secret:
			refuse(401, "invalid_client", "Invalid client "+secret)
		case r.PostFormValue("redirect_uri") != h.address[key],
			grant == "authorization_code" && r.PostFormValue("code") != code,
			grant == "refresh_token" && r.PostFormValue("refresh_token") != h.valid[key]:
			refuse(400, "invalid_grant", "Invalid "+r.PostFormValue("refresh_token"))
		default:
			w.WriteHeader(http.StatusCreated) // as Saxo does
			io.WriteString(w, h.session(key))
		}
	default:
		h.t.Errorf("unexpected %s %s", r.Method, r.URL)
	}
}

// session gives the app a new session, after which the one before is worth
// nothing. The caller holds mu.
func (h *host) session(key string) string {
	h.n++
	h.valid[key] = fmt.Sprintf("%s-refresh-%d", marker, h.n)
	return fmt.Sprintf(`{"access_token":"%s-access-%d","token_type":"Bearer","expires_in":%d,"refresh_token":%q,"refresh_token_expires_in":%d,"base_uri":null}`,
		marker, h.n, h.life[0], h.valid[key], h.life[1])
}

// asked returns what was asked since the last time.
func (h *host) asked() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := strings.Join(h.calls, " ")
	h.calls = nil
	return s
}

// works is the renewal token of the app that still works: the one given last.
func (h *host) works(key string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.valid[key]
}

// says makes /token answer this.
func (h *host) says(status int, body string) {
	h.answer = func(w http.ResponseWriter, _ string) bool {
		w.WriteHeader(status)
		io.WriteString(w, body)
		return true
	}
}

var t0 = time.Date(2026, 12, 27, 9, 0, 0, 0, time.UTC)

// noLeak fails when an error names a secret, or the address that was asked.
func noLeak(t *testing.T, err error) {
	t.Helper()
	if s := fmt.Sprint(err); strings.Contains(s, marker) || strings.Contains(s, "127.0.0.1") || strings.Contains(s, "http") {
		t.Errorf("an error that says too much: %s", s)
	}
}

func TestCheck(t *testing.T) {
	live, test := newHost(t, liveKey), newHost(t, marker+"-key-test")
	c := OpenAPI{SignIn: live.URL, TestSignIn: test.URL}
	check := func(what, key, address string, want error) {
		t.Helper()
		err := c.Check(context.Background(), App{Key: key, Secret: "x"}, address)
		if !errors.Is(err, want) || want == nil && err != nil {
			t.Errorf("%s: %v, want %v", what, err, want)
		}
		noLeak(t, err)
	}
	check("the live app", liveKey, back, nil)
	if test.asked() != "" {
		t.Error("the test host was asked about a key the live one knows")
	}
	check("another address", liveKey, back+"/", ErrAddress)
	check("the test app", marker+"-key-test", back, ErrTestKey)
	check("the test app with another address", marker+"-key-test", back+"/", ErrTestKey)
	check("an unknown key", marker+"-key-none", back, ErrUnknownKey)
	test.Close()
	check("an unknown key while the test host is away", marker+"-key-none", back, ErrUnknownKey)

	for name, answer := range map[string]func(w http.ResponseWriter){
		"another text": func(w http.ResponseWriter) {
			w.WriteHeader(400)
			io.WriteString(w, `{"error_description":"Try later"}`)
		},
		"no JSON":       func(w http.ResponseWriter) { w.WriteHeader(400); io.WriteString(w, "<p>client_id</p>") },
		"a page":        func(w http.ResponseWriter) { io.WriteString(w, "<p>Hello</p>") },
		"a server down": func(w http.ResponseWriter) { w.WriteHeader(503) },
		"too many":      func(w http.ResponseWriter) { w.WriteHeader(429) },
		"text at a 500": func(w http.ResponseWriter) {
			w.WriteHeader(500)
			io.WriteString(w, `{"error_description":"Invalid or unknown client_id"}`)
		},
	} {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { answer(w) }))
		c.SignIn = s.URL
		check(name, liveKey, back, ErrOffline)
		s.Close()
	}
	check("no connection", liveKey, back, ErrOffline)
}

func TestToken(t *testing.T) {
	ctx := context.Background()
	h := newHost(t, liveKey)
	c := OpenAPI{SignIn: h.URL, Now: func() time.Time { return t0 }}
	first, err := c.Exchange(ctx, app, code, back)
	if err != nil {
		t.Fatal(err)
	}
	want := Session{Access: marker + "-access-1", Refresh: marker + "-refresh-1", AccessUntil: t0.Add(20 * time.Minute), RefreshUntil: t0.Add(time.Hour), Redirect: back}
	if first != want {
		t.Error("the first session is not what Saxo gave")
	}
	next, err := c.Renew(ctx, app, first)
	want.Access, want.Refresh = marker+"-access-2", marker+"-refresh-2"
	if err != nil || next != want {
		t.Errorf("the renewed session is not what Saxo gave: %v", err)
	}
	if got := h.asked(); got != "authorization_code refresh_token" {
		t.Errorf("asked %q", got)
	}

	const tokens = `"access_token":"a","refresh_token":"b"`
	for _, x := range []struct {
		status int
		body   string
		want   error
	}{
		{400, `{"error":"invalid_grant"}`, ErrRefused},
		{401, `{"error":"invalid_client","error_description":"geheim-secret"}`, ErrRefused},
		{403, `{"error_description":"not allowed"}`, ErrRefused},
		{401, ``, ErrOffline},
		{403, `<p>blocked</p>`, ErrOffline},
		{400, `{}`, ErrOffline},
		{404, `{"error":"not_found"}`, ErrOffline},
		{429, `{"error":"too_many"}`, ErrOffline},
		{500, `{"error":"server_error"}`, ErrOffline},
		{302, `{"error":"moved"}`, ErrOffline},
		{200, `<p>Hello</p>`, ErrOffline},
		{200, `null`, ErrOffline},
		{200, `{"access_token":"a","expires_in":1200,"refresh_token_expires_in":3600}`, ErrOffline},
		{200, `{"refresh_token":"b","expires_in":1200,"refresh_token_expires_in":3600}`, ErrOffline},
		{200, `{` + tokens + `,"expires_in":1200}`, ErrOffline},
		{200, `{` + tokens + `,"expires_in":0,"refresh_token_expires_in":3600}`, ErrOffline},
		{200, `{` + tokens + `,"expires_in":1200,"refresh_token_expires_in":-1}`, ErrOffline},
		{200, `{` + tokens + `,"expires_in":1200,"refresh_token_expires_in":3600,"x":"` + strings.Repeat("x", 1<<20) + `"}`, ErrOffline},
	} {
		h.says(x.status, x.body)
		s, err := c.Renew(ctx, app, first)
		if !errors.Is(err, x.want) || s != (Session{}) {
			t.Errorf("%d %.60s: %v, want %v and no session", x.status, x.body, err, x.want)
		}
		noLeak(t, err)
	}
	h.says(200, `{`+tokens+`,"expires_in":9000000000000000000,"refresh_token_expires_in":9000000000000000000}`)
	if s, err := c.Renew(ctx, app, first); err != nil || !s.AccessUntil.Equal(t0.Add(24*time.Hour)) || !s.RefreshUntil.Equal(t0.Add(24*time.Hour)) {
		t.Errorf("absurd times: until %v and %v, %v; want a day", s.AccessUntil, s.RefreshUntil, err)
	}
	h.Close()
	_, err = c.Exchange(ctx, app, code, back)
	if !errors.Is(err, ErrOffline) {
		t.Errorf("no connection: %v", err)
	}
	noLeak(t, err)
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// What no setting changes: the hosts and how long an answer may take. And the secret
// goes along for a session only, never with the question whether a host knows a key.
func TestDefaults(t *testing.T) {
	var asked []string
	client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		asked = append(asked, r.Method+" "+r.URL.Scheme+"://"+r.URL.Host+r.URL.Path)
		_, secret, _ := r.BasicAuth()
		if sent := secret == app.Secret; sent != strings.HasSuffix(r.URL.Path, "/token") || strings.Contains(fmt.Sprint(r.URL, r.Header), app.Secret) {
			t.Errorf("%s: the secret went along: %t", r.URL.Path, sent)
		}
		return &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error_description":"Invalid or unknown client_id"}`))}, nil
	})
	t.Cleanup(func() { client.Transport = nil })
	ctx := context.Background()
	var c OpenAPI
	c.Check(ctx, app, back)
	c.Exchange(ctx, app, code, back)
	c.Renew(ctx, app, Session{Refresh: "x", Redirect: back})
	c.ClientKey(ctx, func(context.Context) (Session, error) { return Session{Access: "x"}, nil })
	want := []string{"GET https://live.logonvalidation.net/authorize", "GET https://sim.logonvalidation.net/authorize",
		"POST https://live.logonvalidation.net/token", "POST https://live.logonvalidation.net/token", "GET https://gateway.saxobank.com/openapi/port/v1/clients/me"}
	if !slices.Equal(asked, want) {
		t.Errorf("asked\n%s\nwant\n%s", strings.Join(asked, "\n"), strings.Join(want, "\n"))
	}
	if client.Timeout != 15*time.Second {
		t.Errorf("timeout = %v", client.Timeout)
	}
}

// A key, a secret and a session print as ***, whatever holds them.
func TestSecretsDoNotPrint(t *testing.T) {
	s := Session{Access: marker + "-access", Refresh: marker + "-refresh", AccessUntil: t0, RefreshUntil: t0, Redirect: back}
	wrapped := struct {
		App     App
		Session *Session
	}{app, &s}
	for _, v := range []any{app, &app, s, &s, []App{app}, map[string]Session{"x": s}, wrapped, &wrapped, link{App: app, Session: s}, &link{App: app, Session: s}, []link{{App: app}}} {
		var text bytes.Buffer
		for _, verb := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%d"} {
			fmt.Fprintf(&text, verb+"\n", v)
		}
		fmt.Fprintln(&text, v)
		slog.New(slog.NewTextHandler(&text, nil)).Info("x", "v", v)
		slog.New(slog.NewJSONHandler(&text, nil)).Info("x", "v", v)
		raw, err := json.Marshal(v)
		if err != nil {
			t.Errorf("%T: %v", v, err)
		}
		text.Write(raw)
		if hex := fmt.Sprintf("%x", marker); strings.Contains(text.String(), marker) || strings.Contains(text.String(), hex) {
			t.Errorf("%T prints its secret: %s", v, text.String())
		}
	}
	if got := fmt.Sprintf("%v %+v %#v", app, s, &app); got != "*** *** ***" {
		t.Errorf("prints as %q", got)
	}
}

// Saldo reads at Saxo and never orders: nothing here knows the path of its order
// service, and the only thing that is posted goes to the sign-in host.
func TestReadOnly(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatal(files, err)
	}
	writes := regexp.MustCompile(`http\.Method[A-Z]\w+|"(?:POST|PUT|PATCH|DELETE)"|\.Post\w*\(`)
	var found []string
	for _, f := range files {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(strings.ToLower(string(src)), "/tra"+"de/") {
			t.Errorf("%s names Saxo's order service", f)
		}
		if !strings.HasSuffix(f, "_test.go") {
			found = append(found, writes.FindAllString(string(src), -1)...)
		}
	}
	found = slices.DeleteFunc(found, func(s string) bool { return s == "http.MethodGet" })
	if !slices.Equal(found, []string{"http.MethodPost"}) {
		t.Errorf("besides GET the client sends %q; want the one POST to the sign-in host", found)
	}
}

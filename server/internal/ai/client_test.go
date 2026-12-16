package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/aigateway"
)

const (
	testSecret = "s3cret-shared-value-1234"
	testHost   = "a1b2c3d4-saldo-ai.example.org"
)

var testReq = Req{
	Counterparty:  "Bakkerij Jansen",
	Communication: "brood en gebak",
	Direction:     "out",
	Candidates:    []Candidate{{ID: 3, Path: "Eten > Bakker"}, {ID: 7, Path: "Wonen > Energie"}},
}

// to sends every request, whatever its URL says, to the test server, so the
// URL that HTTP builds (http://<host>:8099) can be checked on the server side.
func to(srv *httptest.Server) *http.Client {
	addr := srv.Listener.Addr().String()
	return &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, addr)
		},
	}}
}

func newHTTP(t *testing.T, h http.HandlerFunc) HTTP {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return HTTP{Host: testHost, Secret: testSecret, Client: to(srv)}
}

func reply(code int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(code)
		io.WriteString(w, body)
	}
}

func TestHTTPClassifySendsTheRequest(t *testing.T) {
	var got struct {
		method, path, host, auth, ctype string
		body                            map[string]any
	}
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		got.method, got.path, got.host = r.Method, r.URL.Path, r.Host
		got.auth, got.ctype = r.Header.Get("Authorization"), r.Header.Get("Content-Type")
		json.NewDecoder(r.Body).Decode(&got.body)
		io.WriteString(w, `{"categoryId":7,"extra":"ignored"}`)
	})
	ans, err := c.Classify(context.Background(), testReq)
	if err != nil || ans.CategoryID != 7 {
		t.Fatalf("Classify = %+v, %v", ans, err)
	}
	if got.method != http.MethodPost || got.path != "/v1/classify" || got.host != testHost+":8099" {
		t.Errorf("sent %s %s to %s", got.method, got.path, got.host)
	}
	if got.auth != "Bearer "+testSecret || got.ctype != "application/json" {
		t.Errorf("headers: Authorization %q, Content-Type %q", got.auth, got.ctype)
	}
	// The wire shape of aigateway.Request, field for field.
	want := map[string]any{
		"counterparty": "Bakkerij Jansen", "communication": "brood en gebak", "direction": "out",
		"candidates": []any{map[string]any{"id": 3.0, "path": "Eten > Bakker"}, map[string]any{"id": 7.0, "path": "Wonen > Energie"}},
	}
	a, _ := json.Marshal(got.body)
	b, _ := json.Marshal(want)
	if !bytes.Equal(a, b) {
		t.Errorf("body\n got %s\nwant %s", a, b)
	}
}

func TestHTTPClassifyAnswers(t *testing.T) {
	cases := []struct {
		name, body string
		want       int64
	}{
		{"a category", `{"categoryId":3}`, 3},
		{"null is none", `{"categoryId":null}`, 0},
		{"null with whitespace", " {\"categoryId\" : null}\n", 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ans, err := newHTTP(t, reply(200, c.body)).Classify(context.Background(), testReq)
			if err != nil || ans.CategoryID != c.want {
				t.Fatalf("Classify = %+v, %v; want %d", ans, err, c.want)
			}
		})
	}
}

func TestHTTPClassifyDailyLimit(t *testing.T) {
	c := newHTTP(t, reply(429, `{"error":"daily_limit"}`))
	if _, err := c.Classify(context.Background(), testReq); !errors.Is(err, ErrDailyLimit) {
		t.Fatalf("err = %v, want ErrDailyLimit", err)
	}
	// A 429 that is not the cap (a proxy, say) is an ordinary failure.
	for _, body := range []string{``, `{"error":"slow_down"}`, `<html>`} {
		_, err := newHTTP(t, reply(429, body)).Classify(context.Background(), testReq)
		if err == nil || errors.Is(err, ErrDailyLimit) {
			t.Errorf("429 %q: err = %v", body, err)
		}
	}
}

// Whatever the add-on or something in front of it says, the error is a fixed
// phrase: no secret, no body text, no row text, no address.
func TestHTTPErrorsLeakNothing(t *testing.T) {
	leaks := []string{testSecret, "Bakkerij", "brood en gebak", "Eten", "hunter2", "stack trace", "a1b2c3d4", "127.0.0.1"}
	body := "hunter2 stack trace " + testSecret + " Bakkerij Jansen"
	cases := map[string]http.HandlerFunc{
		"401":                 reply(401, body),
		"403":                 reply(403, `{"error":"`+body+`"}`),
		"400":                 reply(400, `{"error":"bad_request"}`),
		"500":                 reply(500, body),
		"502":                 reply(502, `{"error":"provider"}`),
		"503 off":             reply(503, `{"error":"off"}`),
		"200 not json":        reply(200, "<html>"+body+"</html>"),
		"200 empty":           reply(200, ``),
		"200 no field":        reply(200, `{"error":"`+body+`"}`),
		"200 array":           reply(200, `[]`),
		"200 string id":       reply(200, `{"categoryId":"3"}`),
		"200 float id":        reply(200, `{"categoryId":3.5}`),
		"200 not a candidate": reply(200, `{"categoryId":99}`),
		"200 zero":            reply(200, `{"categoryId":0}`),
		"200 negative":        reply(200, `{"categoryId":-3}`),
		"200 huge":            reply(200, `{"categoryId":3,"pad":"`+strings.Repeat("x", 64<<10)+`"}`),
		"500 huge":            reply(500, strings.Repeat(body, 10000)),
		"redirect": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/elsewhere?secret="+testSecret, http.StatusFound)
		},
		"hangs up": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100")
			io.WriteString(w, "short")
		},
	}
	for name, h := range cases {
		t.Run(name, func(t *testing.T) {
			ans, err := newHTTP(t, h).Classify(context.Background(), testReq)
			if err == nil {
				t.Fatalf("Classify = %+v, want an error", ans)
			}
			if ans.CategoryID != 0 {
				t.Errorf("an error came with answer %+v", ans)
			}
			for _, leak := range leaks {
				if strings.Contains(err.Error(), leak) {
					t.Errorf("error %q holds %q", err, leak)
				}
			}
		})
	}
}

func TestHTTPFollowsNoRedirects(t *testing.T) {
	var elsewhere atomic.Int32
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			elsewhere.Add(1)
			io.WriteString(w, `{"categoryId":3}`)
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
	})
	for name, call := range map[string]func() error{
		"classify": func() error { _, err := c.Classify(context.Background(), testReq); return err },
		"status":   func() error { _, err := c.Status(context.Background()); return err },
	} {
		if err := call(); err == nil || !strings.Contains(err.Error(), "307") {
			t.Errorf("%s: err = %v, want a status 307 error", name, err)
		}
	}
	if n := elsewhere.Load(); n != 0 {
		t.Errorf("the redirect was followed %d times", n)
	}
	// Also when the caller hands in a client that would follow them.
	c.Client.CheckRedirect = nil
	if _, err := c.Classify(context.Background(), testReq); err == nil || elsewhere.Load() != 0 {
		t.Errorf("a caller's client made HTTP follow a redirect: err = %v", err)
	}
}

func TestHTTPCancelAndTimeout(t *testing.T) {
	block := make(chan struct{})
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-block:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(block) })

	// Shutdown stays recognisable, so the job can tell it from an outage.
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	_, err := c.Classify(ctx, testReq)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("cancel: err = %v, want context.Canceled", err)
	}
	if err != nil && (strings.Contains(err.Error(), testSecret) || strings.Contains(err.Error(), testHost)) {
		t.Errorf("cancel: error %q holds the secret or the host", err)
	}
	if _, err := c.Status(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("status on a cancelled context: err = %v", err)
	}

	// A slow add-on ends in a timeout, not in an outage or a hang.
	c.Client.Timeout = 50 * time.Millisecond
	_, err = c.Classify(context.Background(), testReq)
	if !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		t.Errorf("timeout: err = %v, want context.DeadlineExceeded", err)
	}
	// And a deadline of the caller's own too.
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer stop()
	c.Client.Timeout = time.Minute
	if _, err := c.Classify(ctx, testReq); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("deadline: err = %v", err)
	}
}

func TestHTTPDefaults(t *testing.T) {
	cl := HTTP{}.client()
	if cl.Timeout != 70*time.Second {
		t.Errorf("default timeout = %v, want 70s", cl.Timeout)
	}
	// A client that sets no timeout still gets one.
	if got := (HTTP{Client: &http.Client{}}).client().Timeout; got != 70*time.Second {
		t.Errorf("timeout of a bare client = %v", got)
	}
	if got := (HTTP{Client: &http.Client{Timeout: time.Second}}).client().Timeout; got != time.Second {
		t.Errorf("a client's own timeout became %v", got)
	}
	if cl.CheckRedirect == nil || cl.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Error("the default client follows redirects")
	}
}

// The shared secret shows in no printed or logged form of the client.
func TestHTTPHidesTheSecret(t *testing.T) {
	h := HTTP{Host: testHost, Secret: testSecret}
	var jl, tl strings.Builder
	slog.New(slog.NewJSONHandler(&jl, nil)).Info("client", "http", h, "ptr", &h)
	slog.New(slog.NewTextHandler(&tl, nil)).Info("client", "http", h, "ptr", &h)
	forms := []string{
		fmt.Sprintf("%v", h), fmt.Sprintf("%+v", h), fmt.Sprintf("%#v", h), fmt.Sprintf("%s", h),
		fmt.Sprintf("%v", &h), fmt.Sprintf("%+v", &h), fmt.Sprintf("%#v", &h), h.String(), jl.String(), tl.String(),
	}
	for _, f := range forms {
		if strings.Contains(f, testSecret) {
			t.Errorf("a printed form shows the secret: %s", f)
		}
	}
	if !strings.Contains(forms[1], "***") {
		t.Errorf("the form does not show that a secret is set: %s", forms[1])
	}
	if got := (HTTP{Host: testHost}).String(); strings.Contains(got, "***") {
		t.Errorf("no secret set, yet: %s", got)
	}
}

func TestHTTPNeedsAHost(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
	defer srv.Close()
	c := HTTP{Secret: testSecret, Client: to(srv)}
	if _, err := c.Classify(context.Background(), testReq); err == nil {
		t.Error("Classify without a host succeeded")
	}
	if _, err := c.Status(context.Background()); err == nil {
		t.Error("Status without a host succeeded")
	}
	if hits.Load() != 0 {
		t.Error("a call without a host went out")
	}
}

func TestHTTPStatus(t *testing.T) {
	var auth, method, path string
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		method, path, auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
		io.WriteString(w, `{"enabled":true,"provider":"gemini","model":"m1","leavesNetwork":true,"ready":true,"more":1}`)
	})
	st, err := c.Status(context.Background())
	want := Status{Enabled: true, Provider: "gemini", Model: "m1", LeavesNetwork: true, Ready: true}
	if err != nil || st != want {
		t.Fatalf("Status = %+v, %v; want %+v", st, err, want)
	}
	if method != http.MethodGet || path != "/v1/status" || auth != "Bearer "+testSecret {
		t.Errorf("sent %s %s with %q", method, path, auth)
	}

	// Off is an answer, not an error.
	st, err = newHTTP(t, reply(200, `{"enabled":false,"provider":"","model":"","leavesNetwork":false,"ready":false}`)).Status(context.Background())
	if err != nil || st != (Status{}) {
		t.Errorf("off: %+v, %v", st, err)
	}

	for name, h := range map[string]http.HandlerFunc{
		"401":      reply(401, `{"error":"unauthorized"}`),
		"500":      reply(500, testSecret),
		"not json": reply(200, "<html>"+testSecret+"</html>"),
		"array":    reply(200, `[]`),
	} {
		_, err := newHTTP(t, h).Status(context.Background())
		if err == nil {
			t.Errorf("%s: no error", name)
		} else if strings.Contains(err.Error(), testSecret) {
			t.Errorf("%s: error %q holds the secret", name, err)
		}
	}
}

// The wire shapes of ai and aigateway agree: the real handler, behind a stub
// provider, answers the real client.
func TestHTTPAgainstTheGateway(t *testing.T) {
	var asked atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		content, _ := json.Marshal(map[string]string{"categoryId": "7"})
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": string(content)}}}})
	}))
	defer provider.Close()
	prov, err := aigateway.Preset("custom", "", "test-model", provider.URL)
	if err != nil {
		t.Fatal(err)
	}
	now := func() time.Time { return time.Date(2026, 12, 15, 9, 0, 0, 0, time.UTC) }
	lim := aigateway.NewLimiter(filepath.Join(t.TempDir(), "limit.json"), 1, now)
	var logs bytes.Buffer
	gw := httptest.NewServer(aigateway.NewHandler(testSecret, &prov, lim, slog.New(slog.NewTextHandler(&logs, nil)), nil))
	defer gw.Close()
	c := HTTP{Host: testHost, Secret: testSecret, Client: to(gw)}

	st, err := c.Status(context.Background())
	if err != nil || !st.Enabled || !st.Ready || st.Model != "test-model" {
		t.Fatalf("Status = %+v, %v", st, err)
	}
	req := testReq
	req.Counterparty = Mask("Bakkerij Jansen BE68 5390 0754 7034 > <&> \"quoted\"\n")
	ans, err := c.Classify(context.Background(), req)
	if err != nil || ans.CategoryID != 7 {
		t.Fatalf("Classify = %+v, %v", ans, err)
	}
	// The cap of one call is spent: the gateway's 429 becomes ErrDailyLimit.
	if _, err := c.Classify(context.Background(), req); !errors.Is(err, ErrDailyLimit) {
		t.Errorf("second call: err = %v, want ErrDailyLimit", err)
	}
	if asked.Load() != 1 {
		t.Errorf("provider asked %d times", asked.Load())
	}
	// A wrong secret is an error and never a "no answer".
	bad := HTTP{Host: testHost, Secret: "wrong", Client: to(gw)}
	if _, err := bad.Status(context.Background()); err == nil || strings.Contains(err.Error(), "wrong") {
		t.Errorf("wrong secret: err = %v", err)
	}
}

func TestDeriveHost(t *testing.T) {
	for in, want := range map[string]string{
		"a1b2c3d4-saldo":       "a1b2c3d4-saldo-ai",
		"a1b2c3d4-saldo\n":     "a1b2c3d4-saldo-ai",
		"0f0f0f0f-saldo":       "0f0f0f0f-saldo-ai",
		"a1b2c3d4-saldo-ai":    "", // already the add-on's own name
		"a1b2c3d4-saldo.local": "",
		"homeassistant":        "",
		"saldo":                "",
		"-saldo":               "",
		"":                     "",
		"a1b2c3d4_saldo":       "",
	} {
		if got := DeriveHost(in); got != want {
			t.Errorf("DeriveHost(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFake(t *testing.T) {
	ctx := context.Background()
	f := &Fake{Answers: map[string]int64{"bakkerij jansen": 3, "elektriciteit": 7}}

	// Scripted by lower-cased counterparty; anything else is "none".
	for _, c := range []struct {
		cp   string
		want int64
	}{{"Bakkerij Jansen", 3}, {"BAKKERIJ JANSEN", 3}, {"Elektriciteit", 7}, {"Onbekend", 0}, {"", 0}} {
		r := testReq
		r.Counterparty = c.cp
		if ans, err := f.Classify(ctx, r); err != nil || ans.CategoryID != c.want {
			t.Errorf("Classify(%q) = %+v, %v; want %d", c.cp, ans, err, c.want)
		}
	}

	// Every request is recorded, in order, as a copy.
	reqs := f.Reqs()
	if len(reqs) != 5 || reqs[0].Counterparty != "Bakkerij Jansen" || reqs[4].Counterparty != "" || reqs[0].Direction != "out" {
		t.Fatalf("recorded %+v", reqs)
	}
	reqs[0].Counterparty = "changed"
	reqs[0].Candidates[0].Path = "changed"
	if got := f.Reqs()[0]; got.Counterparty != "Bakkerij Jansen" || got.Candidates[0].Path != "Eten > Bakker" {
		t.Errorf("Reqs hands out the fake's own records: %+v", got)
	}
	sent := testReq
	sent.Candidates = slices.Clone(testReq.Candidates)
	f.Classify(ctx, sent)
	sent.Candidates[0].ID = 99
	if got := f.Reqs()[5].Candidates[0].ID; got != 3 {
		t.Errorf("the record follows the caller's slice: candidate id %d", got)
	}

	// Err fails every call, and a failed call is still recorded.
	boom := errors.New("boom")
	f.Err = boom
	n := len(f.Reqs())
	if ans, err := f.Classify(ctx, testReq); err != boom || ans.CategoryID != 0 {
		t.Errorf("with Err: %+v, %v", ans, err)
	}
	if len(f.Reqs()) != n+1 {
		t.Error("a failed call was not recorded")
	}

	// Func decides per call and wins over Err and Answers.
	calls := 0
	f.Func = func(r Req) (Answer, error) {
		calls++
		if calls == 2 {
			return Answer{}, ErrDailyLimit
		}
		return Answer{CategoryID: int64(calls)}, nil
	}
	for i, wantErr := range []error{nil, ErrDailyLimit, nil} {
		ans, err := f.Classify(ctx, testReq)
		if err != wantErr || (err == nil && ans.CategoryID != int64(i+1)) {
			t.Errorf("Func call %d: %+v, %v", i+1, ans, err)
		}
	}

	// A cancelled context fails like the real client and records nothing.
	n = len(f.Reqs())
	dead, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := f.Classify(dead, testReq); !errors.Is(err, context.Canceled) || len(f.Reqs()) != n {
		t.Errorf("cancelled: %v, %d recorded", err, len(f.Reqs())-n)
	}

	// Status is settable and the zero value is "off".
	if st, err := f.Status(ctx); err != nil || st != (Status{}) {
		t.Errorf("zero status = %+v, %v", st, err)
	}
	want := Status{Enabled: true, Provider: "demo", Model: "demo", Ready: true}
	f.SetStatus(want)
	if st, err := f.Status(ctx); err != nil || st != want {
		t.Errorf("status = %+v, %v", st, err)
	}

	// StatusErr fails Status, and then there is no status.
	f.StatusErr = boom
	if st, err := f.Status(ctx); err != boom || st != (Status{}) {
		t.Errorf("with StatusErr: %+v, %v", st, err)
	}

	var _ Classifier = f
	var _ Classifier = HTTP{}
}

func TestFakeConcurrent(t *testing.T) {
	f := &Fake{Answers: map[string]int64{"a": 1}}
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			f.Classify(context.Background(), Req{Counterparty: "A"})
			f.Status(context.Background())
			f.SetStatus(Status{Enabled: true})
			f.Reqs()
		}()
	}
	wg.Wait()
	if n := len(f.Reqs()); n != 20 {
		t.Errorf("recorded %d requests, want 20", n)
	}
}

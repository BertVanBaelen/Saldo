package aigateway

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testSecret = "shared-secret-abc"

// rig is a handler on top of a counting fake provider and a captured log.
type rig struct {
	h     http.Handler
	p     *Provider // nil: the add-on is off
	log   *bytes.Buffer
	calls *atomic.Int32 // requests that reached the provider
}

// newRig builds a handler with a daily cap; a nil prov means the add-on is off.
func newRig(t *testing.T, cap int, prov http.HandlerFunc) *rig {
	t.Helper()
	g := &rig{log: &bytes.Buffer{}, calls: &atomic.Int32{}}
	if prov != nil {
		pr := testProvider(t, func(w http.ResponseWriter, r *http.Request) {
			g.calls.Add(1)
			prov(w, r)
		})
		g.p = &pr
	}
	now := func() time.Time { return time.Date(2026, 12, 15, 9, 0, 0, 0, time.UTC) }
	g.withLimiter(NewLimiter(filepath.Join(t.TempDir(), "limit.json"), cap, now))
	return g
}

func (g *rig) withLimiter(l *Limiter) {
	g.h = NewHandler(testSecret, g.p, l, slog.New(slog.NewTextHandler(g.log, nil)))
}

// do sends one request; an empty token sends no Authorization header.
func (g *rig) do(method, path, token, body string) (int, string) {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	g.h.ServeHTTP(rec, req)
	return rec.Code, strings.TrimSpace(rec.Body.String())
}

func (g *rig) classify(body string) (int, string) {
	return g.do(http.MethodPost, "/v1/classify", testSecret, body)
}

// classifyJSON marshals testRequest after mut has changed it.
func classifyJSON(t *testing.T, mut func(*Request)) string {
	t.Helper()
	r := testRequest()
	if mut != nil {
		mut(&r)
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestHandlerAuth(t *testing.T) {
	g := newRig(t, 10, reply(completion(`{"categoryId":"1"}`)))
	body := classifyJSON(t, nil)
	routes := []struct{ method, path string }{
		{http.MethodGet, "/v1/status"},
		{http.MethodPost, "/v1/classify"},
	}
	tokens := map[string]string{
		"no token":         "",
		"wrong token":      "not-the-secret",
		"same length":      strings.Repeat("x", len(testSecret)),
		"prefix of secret": testSecret[:len(testSecret)-1],
		"secret plus more": testSecret + "x",
	}
	for _, rt := range routes {
		for name, tok := range tokens {
			code, got := g.do(rt.method, rt.path, tok, body)
			if code != http.StatusUnauthorized || got != `{"error":"unauthorized"}` {
				t.Errorf("%s %s with %s: got %d %s", rt.method, rt.path, name, code, got)
			}
		}
		// Another scheme with the right secret in it is still no bearer token.
		req := httptest.NewRequest(rt.method, rt.path, strings.NewReader(body))
		req.Header.Set("Authorization", "Basic "+testSecret)
		rec := httptest.NewRecorder()
		g.h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s with Basic: got %d", rt.method, rt.path, rec.Code)
		}
		if code, _ := g.do(rt.method, rt.path, testSecret, body); code != http.StatusOK {
			t.Errorf("%s %s with the secret: got %d", rt.method, rt.path, code)
		}
	}
	if n := g.calls.Load(); n != 1 {
		t.Errorf("provider calls = %d, want 1 (only the one authorised classify)", n)
	}

	t.Run("healthz needs no token", func(t *testing.T) {
		code, got := g.do(http.MethodGet, "/healthz", "", "")
		if code != http.StatusOK {
			t.Fatalf("got %d %s", code, got)
		}
		if strings.Contains(got, "provider") || strings.Contains(got, "model") {
			t.Errorf("healthz shows data: %s", got)
		}
	})

	t.Run("an empty configured secret accepts nobody", func(t *testing.T) {
		h := NewHandler("", nil, NewLimiter(filepath.Join(t.TempDir(), "l.json"), 1, time.Now), slog.New(slog.NewTextHandler(io.Discard, nil)))
		for _, auth := range []string{"Bearer ", "Bearer", ""} {
			req := httptest.NewRequest(http.MethodGet, "/v1/status", nil)
			if auth != "" {
				req.Header.Set("Authorization", auth)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("Authorization %q: got %d", auth, rec.Code)
			}
		}
	})
}

func TestClassifyValidation(t *testing.T) {
	g := newRig(t, 1, reply(completion(`{"categoryId":"1"}`)))

	many := func(n int) []Candidate {
		c := make([]Candidate, n)
		for i := range c {
			c[i] = Candidate{ID: int64(i + 1), Path: "Wonen > Energie"}
		}
		return c
	}
	cases := map[string]string{
		"direction uppercase":   classifyJSON(t, func(r *Request) { r.Direction = "IN" }),
		"direction empty":       classifyJSON(t, func(r *Request) { r.Direction = "" }),
		"direction other":       classifyJSON(t, func(r *Request) { r.Direction = "sideways" }),
		"501 candidates":        classifyJSON(t, func(r *Request) { r.Candidates = many(501) }),
		"empty candidate list":  classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{} }),
		"null candidate list":   classifyJSON(t, func(r *Request) { r.Candidates = nil }),
		"duplicate id":          classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{{1, "A"}, {2, "B"}, {1, "C"}} }),
		"id zero":               classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{{0, "A"}} }),
		"id negative":           classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{{-4, "A"}} }),
		"path over 200":         classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{{1, strings.Repeat("a", 201)}} }),
		"path over 200 runes":   classifyJSON(t, func(r *Request) { r.Candidates = []Candidate{{1, strings.Repeat("é", 201)}} }),
		"body over 64 KiB":      classifyJSON(t, func(r *Request) { r.Communication = strings.Repeat("a", 70<<10) }),
		"padded over 64 KiB":    classifyJSON(t, nil) + strings.Repeat(" ", 65<<10),
		"unknown field":         `{"counterparty":"x","communication":"y","direction":"in","candidates":[{"id":1,"path":"A"}],"amount":12.5}`,
		"unknown candidate key": `{"counterparty":"x","communication":"y","direction":"in","candidates":[{"id":1,"path":"A","iban":"BE00"}]}`,
		"id not an integer":     `{"counterparty":"x","communication":"y","direction":"in","candidates":[{"id":1.5,"path":"A"}]}`,
		"not json":              `counterparty=x`,
		"empty body":            ``,
		"two objects":           classifyJSON(t, nil) + classifyJSON(t, nil),
	}
	for name, body := range cases {
		if code, got := g.classify(body); code != http.StatusBadRequest || got != `{"error":"bad_request"}` {
			t.Errorf("%s: got %d %s", name, code, got)
		}
	}
	if n := g.calls.Load(); n != 0 {
		t.Fatalf("provider calls = %d, want 0 for invalid requests", n)
	}
	// The cap is 1: if an invalid request had used a call, this one would be 429.
	if code, got := g.classify(classifyJSON(t, nil)); code != http.StatusOK {
		t.Fatalf("valid request after the invalid ones: got %d %s", code, got)
	}

	t.Run("the limits themselves are accepted", func(t *testing.T) {
		g := newRig(t, 10, reply(completion(`{"categoryId":"1"}`)))
		for name, mut := range map[string]func(*Request){
			"500 candidates": func(r *Request) { r.Candidates = many(500) },
			"path of 200":    func(r *Request) { r.Candidates = []Candidate{{1, strings.Repeat("é", 200)}} },
			"direction in":   func(r *Request) { r.Direction = "in" },
		} {
			if code, got := g.classify(classifyJSON(t, mut)); code != http.StatusOK {
				t.Errorf("%s: got %d %s", name, code, got)
			}
		}
	})
}

func TestClassifyHappyPath(t *testing.T) {
	answer := `{"categoryId":"2"}`
	g := newRig(t, 10, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, completion(answer)) })

	code, got := g.classify(classifyJSON(t, nil))
	if code != http.StatusOK || got != `{"categoryId":2}` {
		t.Fatalf("pick: got %d %s", code, got)
	}

	answer = `{"categoryId":"none"}`
	if code, got = g.classify(classifyJSON(t, nil)); code != http.StatusOK || got != `{"categoryId":null}` {
		t.Fatalf("none: got %d %s", code, got)
	}

	answer = `{"categoryId":"99"}` // not a candidate: dropped by the adapter
	if code, got = g.classify(classifyJSON(t, nil)); code != http.StatusOK || got != `{"categoryId":null}` {
		t.Fatalf("not a candidate: got %d %s", code, got)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/classify", strings.NewReader(classifyJSON(t, nil)))
	req.Header.Set("Authorization", "Bearer "+testSecret)
	rec := httptest.NewRecorder()
	g.h.ServeHTTP(rec, req)
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestClassifyDailyLimit(t *testing.T) {
	g := newRig(t, 1, reply(completion(`{"categoryId":"1"}`)))
	if code, got := g.classify(classifyJSON(t, nil)); code != http.StatusOK || got != `{"categoryId":1}` {
		t.Fatalf("first: got %d %s", code, got)
	}
	code, got := g.classify(classifyJSON(t, nil))
	if code != http.StatusTooManyRequests || got != `{"error":"daily_limit"}` {
		t.Fatalf("second: got %d %s", code, got)
	}
	if n := g.calls.Load(); n != 1 {
		t.Errorf("provider calls = %d, want 1", n)
	}
}

func TestClassifyLimiterFails(t *testing.T) {
	g := newRig(t, 10, reply(completion(`{"categoryId":"1"}`)))
	// A counter file in a folder that does not exist cannot be saved.
	g.withLimiter(NewLimiter(filepath.Join(t.TempDir(), "missing", "limit.json"), 10, time.Now))
	code, got := g.classify(classifyJSON(t, nil))
	if code != http.StatusInternalServerError || got != `{"error":"internal"}` {
		t.Fatalf("got %d %s", code, got)
	}
	if n := g.calls.Load(); n != 0 {
		t.Errorf("provider calls = %d, want 0 when the cap cannot be counted", n)
	}
}

func TestClassifyProviderDown(t *testing.T) {
	cases := map[string]http.HandlerFunc{
		"status 500": func(w http.ResponseWriter, r *http.Request) { http.Error(w, "boom", http.StatusInternalServerError) },
		"status 401": func(w http.ResponseWriter, r *http.Request) { http.Error(w, "bad key", http.StatusUnauthorized) },
		"not a chat": reply("<html>login</html>"),
		"cut off body": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100")
			io.WriteString(w, "{")
		},
	}
	for name, prov := range cases {
		g := newRig(t, 10, prov)
		code, got := g.classify(classifyJSON(t, nil))
		if code != http.StatusBadGateway || got != `{"error":"provider"}` {
			t.Errorf("%s: got %d %s", name, code, got)
		}
	}

	t.Run("unreachable", func(t *testing.T) {
		srv := httptest.NewServer(http.NotFoundHandler())
		p, err := Preset("custom", testKey, "m", srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		srv.Close()
		h := NewHandler(testSecret, &p, NewLimiter(filepath.Join(t.TempDir(), "l.json"), 5, time.Now), slog.New(slog.NewTextHandler(io.Discard, nil)))
		req := httptest.NewRequest(http.MethodPost, "/v1/classify", strings.NewReader(classifyJSON(t, nil)))
		req.Header.Set("Authorization", "Bearer "+testSecret)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadGateway || strings.TrimSpace(rec.Body.String()) != `{"error":"provider"}` {
			t.Fatalf("got %d %s", rec.Code, rec.Body)
		}
	})
}

func TestClassifyClientGone(t *testing.T) {
	g := newRig(t, 10, reply(completion(`{"categoryId":"1"}`)))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodPost, "/v1/classify", strings.NewReader(classifyJSON(t, nil))).WithContext(ctx)
	req.Header.Set("Authorization", "Bearer "+testSecret)
	rec := httptest.NewRecorder()
	g.h.ServeHTTP(rec, req)

	// Nobody is listening: no outage answer, no outage in the log.
	if rec.Code == http.StatusBadGateway || strings.Contains(rec.Body.String(), "provider") {
		t.Errorf("answered a gone client with %d %s", rec.Code, rec.Body)
	}
	if out := g.log.String(); strings.Contains(out, "provider") || strings.Contains(out, "502") {
		t.Errorf("a client that went away was logged as an outage: %s", out)
	}
}

func TestOff(t *testing.T) {
	g := newRig(t, 10, nil)
	code, got := g.classify(classifyJSON(t, nil))
	if code != http.StatusServiceUnavailable || got != `{"error":"off"}` {
		t.Fatalf("classify: got %d %s", code, got)
	}
	code, got = g.do(http.MethodGet, "/v1/status", testSecret, "")
	var st struct {
		Enabled, Ready bool
	}
	if code != http.StatusOK || json.Unmarshal([]byte(got), &st) != nil || st.Enabled || st.Ready {
		t.Fatalf("status: got %d %s", code, got)
	}
	if code, _ = g.do(http.MethodGet, "/v1/status", "", ""); code != http.StatusUnauthorized {
		t.Errorf("status without a token: got %d", code)
	}
	if code, _ = g.do(http.MethodGet, "/healthz", "", ""); code != http.StatusOK {
		t.Errorf("healthz while off: got %d", code)
	}
}

func TestStatus(t *testing.T) {
	g := newRig(t, 10, reply(completion(`{"categoryId":"1"}`)))
	code, got := g.do(http.MethodGet, "/v1/status", testSecret, "")
	if code != http.StatusOK {
		t.Fatalf("got %d %s", code, got)
	}
	var st map[string]any
	if err := json.Unmarshal([]byte(got), &st); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"enabled": true, "provider": "custom", "model": "test-model", "leavesNetwork": false, "ready": true}
	if len(st) != len(want) {
		t.Errorf("status = %s, want exactly %v", got, want)
	}
	for k, v := range want {
		if st[k] != v {
			t.Errorf("status[%s] = %v, want %v", k, st[k], v)
		}
	}
}

func TestNothingLeaks(t *testing.T) {
	const (
		comm  = "Leaktest-mededeling-9917"
		cpty  = "Leaktest Tegenpartij BV"
		wrong = "wrong-token-4471"
	)
	// The fake provider echoes everything it knows into its error pages.
	echo := func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		http.Error(w, "denied for "+r.Header.Get("Authorization")+" "+string(b), http.StatusUnauthorized)
	}
	secrets := []string{testKey, testSecret, comm, cpty, wrong}

	var seen []string
	run := func(g *rig, steps func()) {
		steps()
		seen = append(seen, g.log.String())
	}
	body := classifyJSON(t, func(r *Request) { r.Communication, r.Counterparty = comm, cpty })
	record := func(code int, got string) { seen = append(seen, got) }

	down := newRig(t, 2, echo)
	run(down, func() {
		record(down.classify(body))
		record(down.classify(body))
		record(down.classify(body)) // third call is over the cap
		record(down.do(http.MethodPost, "/v1/classify", wrong, body))
		record(down.do(http.MethodGet, "/v1/status", wrong, ""))
		record(down.classify(strings.Repeat("{", 100)))
	})
	up := newRig(t, 2, reply(completion(`{"categoryId":"none"}`)))
	run(up, func() {
		record(up.classify(body))
		record(up.do(http.MethodGet, "/v1/status", testSecret, ""))
	})
	off := newRig(t, 2, nil)
	run(off, func() { record(off.classify(body)) })

	for i, s := range seen {
		for _, secret := range secrets {
			if strings.Contains(s, secret) {
				t.Errorf("output %d contains %q: %s", i, secret, s)
			}
		}
	}
	if !strings.Contains(down.log.String(), "502") {
		t.Errorf("expected the status code in the log, got: %s", down.log)
	}
}

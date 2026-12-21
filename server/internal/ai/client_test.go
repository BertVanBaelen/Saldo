package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const (
	testSecret = "s3cret-shared-value-1234"
	testHost   = "a1b2c3d4-home-ai.example.org"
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
	var got struct{ method, path, host, auth, ctype, body string }
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		got.method, got.path, got.host = r.Method, r.URL.Path, r.Host
		got.auth, got.ctype = r.Header.Get("Authorization"), r.Header.Get("Content-Type")
		b, _ := io.ReadAll(r.Body)
		got.body = string(b)
		io.WriteString(w, `{"choice":"7","extra":"ignored"}`)
	})
	ans, err := c.Classify(context.Background(), testReq)
	if err != nil || ans.CategoryID != 7 {
		t.Fatalf("Classify = %+v, %v", ans, err)
	}
	if got.method != http.MethodPost || got.path != "/v1/choose" || got.host != testHost+":8099" {
		t.Errorf("sent %s %s to %s", got.method, got.path, got.host)
	}
	if got.auth != "Bearer "+testSecret || got.ctype != "application/json" {
		t.Errorf("headers: Authorization %q, Content-Type %q", got.auth, got.ctype)
	}
	// Contract v1, byte for byte: the names and their order, the ids as decimal strings.
	const want = `{"fields":{"counterparty":"Bakkerij Jansen","communication":"brood en gebak","direction":"out"},` +
		`"options":[{"id":"3","label":"Eten > Bakker"},{"id":"7","label":"Wonen > Energie"}]}`
	if got.body != want {
		t.Errorf("body\n got %s\nwant %s", got.body, want)
	}
}

func TestEncodeChoose(t *testing.T) {
	// Ids are the decimal form of the category id, whatever its size or sign.
	got, err := encodeChoose(Req{Direction: "in", Candidates: []Candidate{{0, "a"}, {-3, "b"}, {math.MaxInt64, "c"}}})
	const want = `{"fields":{"counterparty":"","communication":"","direction":"in"},` +
		`"options":[{"id":"0","label":"a"},{"id":"-3","label":"b"},{"id":"9223372036854775807","label":"c"}]}`
	if err != nil || string(got) != want {
		t.Errorf("encodeChoose = %s, %v\nwant %s", got, err, want)
	}
	// No candidates is an empty list, not null: the gateway answers it with a 400 it can name.
	got, _ = encodeChoose(Req{Direction: "out"})
	if !strings.HasSuffix(string(got), `"options":[]}`) {
		t.Errorf("no candidates: %s", got)
	}
	// Text is data: quotes, new lines, markup and a long text stay text, and are not clipped here.
	long := strings.Repeat("é", 300)
	got, _ = encodeChoose(Req{Counterparty: "\"quoted\" <b>&</b>\nline", Communication: long, Direction: "out"})
	var back struct {
		Fields map[string]string `json:"fields"`
	}
	if err := json.Unmarshal(got, &back); err != nil || back.Fields["counterparty"] != "\"quoted\" <b>&</b>\nline" || back.Fields["communication"] != long {
		t.Errorf("text does not round trip: %v %s", err, got)
	}
}

func TestHTTPClassifyAnswers(t *testing.T) {
	cases := []struct {
		name, body string
		want       int64
	}{
		{"a category", `{"choice":"3"}`, 3},
		{"the other category", `{"choice":"7"}`, 7},
		{"null is none", `{"choice":null}`, 0},
		{"null with whitespace", " {\"choice\" : null}\n", 0},
		{"null and unknown fields", `{"choice":null,"later":{"a":1}}`, 0},
		{"unknown fields are ignored", `{"future":[1,2],"choice":"3"}`, 3},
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

// An answer is accepted only when it is, as text, the decimal form of an id that
// was offered. Anything else is an error: it is asked again later and is never
// stored, not even as "no answer".
func TestHTTPClassifyIDRoundTrip(t *testing.T) {
	// What was offered round trips, whatever its size or sign.
	big := Req{Direction: "out", Candidates: []Candidate{{-3, "neg"}, {7, "seven"}, {math.MaxInt64, "max"}}}
	for _, id := range []int64{-3, 7, math.MaxInt64} {
		body := `{"choice":"` + strconv.FormatInt(id, 10) + `"}`
		if ans, err := newHTTP(t, reply(200, body)).Classify(context.Background(), big); err != nil || ans.CategoryID != id {
			t.Errorf("%s: Classify = %+v, %v; want %d", body, ans, err, id)
		}
	}

	// Offered: 3 and 7.
	for name, body := range map[string]string{
		"zero":                `{"choice":"0"}`,
		"negative":            `{"choice":"-3"}`,
		"max int64":           `{"choice":"9223372036854775807"}`,
		"over int64":          `{"choice":"9223372036854775808"}`,
		"not offered":         `{"choice":"99"}`,
		"digits then letters": `{"choice":"7x"}`,
		"leading zero":        `{"choice":"07"}`,
		"leading plus":        `{"choice":"+7"}`,
		"decimal point":       `{"choice":"7.0"}`,
		"leading space":       `{"choice":" 7"}`,
		"trailing space":      `{"choice":"7 "}`,
		"empty string":        `{"choice":""}`,
		"none":                `{"choice":"none"}`,
		"the word null":       `{"choice":"null"}`,
		"a number":            `{"choice":7}`,
		"a float":             `{"choice":7.0}`,
		"a list":              `{"choice":["7"]}`,
		"an object":           `{"choice":{"id":"7"}}`,
		"true":                `{"choice":true}`,
		"missing":             `{}`,
		"other name":          `{"categoryId":7}`,
		"not an object":       `"7"`,
		"empty body":          ``,
		"two objects":         `{"choice":"7"}{"choice":"7"}`,
		"trailing text":       `{"choice":"7"} x`,
	} {
		t.Run(name, func(t *testing.T) {
			ans, err := newHTTP(t, reply(200, body)).Classify(context.Background(), testReq)
			if !errors.Is(err, errUnreadable) || ans != (Answer{}) {
				t.Errorf("Classify = %+v, %v; want errUnreadable", ans, err)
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

// Every status of /v1/choose that is not 200 is the same error: the status number
// in a fixed phrase, and nothing of the body, the host, the secret or the request.
// Even a body that looks like an answer is no answer when the status says error.
// (Contract v1 section 5: none of these stores anything; the next sync asks again.)
func TestHTTPChooseStatusesAreErrors(t *testing.T) {
	bodies := map[string]string{
		"error code":       `{"error":"bad_request"}`,
		"text":             "hunter2 stack trace " + testSecret + " Bakkerij Jansen " + testHost,
		"looks like an ok": `{"choice":"3"}`,
		"none":             `{"choice":null}`,
		"empty":            ``,
	}
	for _, code := range []int{400, 401, 403, 404, 405, 429, 500, 502, 503} {
		for name, body := range bodies {
			t.Run(strconv.Itoa(code)+" "+name, func(t *testing.T) {
				ans, err := newHTTP(t, reply(code, body)).Classify(context.Background(), testReq)
				if want := "ai: add-on returned status " + strconv.Itoa(code); err == nil || err.Error() != want {
					t.Errorf("err = %v, want %q", err, want)
				}
				if ans != (Answer{}) || errors.Is(err, ErrDailyLimit) {
					t.Errorf("Classify = %+v, %v", ans, err)
				}
			})
		}
	}
	// Only the cap of the day is its own error, and only as a 429.
	for _, code := range []int{400, 403, 500, 503} {
		if _, err := newHTTP(t, reply(code, `{"error":"daily_limit"}`)).Classify(context.Background(), testReq); err == nil || errors.Is(err, ErrDailyLimit) {
			t.Errorf("%d daily_limit: err = %v", code, err)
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
		"200 number id":       reply(200, `{"choice":3}`),
		"200 other text":      reply(200, `{"choice":"`+body+`"}`),
		"200 not a candidate": reply(200, `{"choice":"99"}`),
		"200 zero":            reply(200, `{"choice":"0"}`),
		"200 negative":        reply(200, `{"choice":"-3"}`),
		"200 huge":            reply(200, `{"choice":"3","pad":"`+strings.Repeat("x", 64<<10)+`"}`),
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
			io.WriteString(w, `{"choice":"3"}`)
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
	// No host, or one that is not a bare host name (a port, a scheme, user info:
	// the secret would go somewhere else): nothing goes out.
	for _, host := range []string{"", "x:8099", "http://x", "user@x", "x/y", "x_y", "[::1]"} {
		c := HTTP{Host: host, Secret: testSecret, Client: to(srv)}
		if _, err := c.Classify(context.Background(), testReq); !errors.Is(err, errNoHost) {
			t.Errorf("Classify with host %q: %v", host, err)
		}
		if _, err := c.Status(context.Background()); !errors.Is(err, errNoHost) {
			t.Errorf("Status with host %q: %v", host, err)
		}
	}
	if hits.Load() != 0 {
		t.Error("a call without a host went out")
	}
}

func TestHTTPStatus(t *testing.T) {
	var auth, method, path string
	c := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		method, path, auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
		// The status of contract v1, with what a later v1 may add.
		io.WriteString(w, `{"contract":1,"enabled":true,"ready":true,"provider":"gemini","model":"m1","leavesNetwork":true,`+
			`"client":"saldo","profile":"saldo-categorise","kind":"choose","limit":{"perDay":300,"usedToday":12},"later":[1]}`)
	})
	st, err := c.Status(context.Background())
	want := Status{Contract: 1, Enabled: true, Provider: "gemini", Model: "m1", LeavesNetwork: true, Ready: true}
	if err != nil || st != want {
		t.Fatalf("Status = %+v, %v; want %+v", st, err, want)
	}
	if method != http.MethodGet || path != "/v1/status" || auth != "Bearer "+testSecret {
		t.Errorf("sent %s %s with %q", method, path, auth)
	}

	// Off is an answer, not an error.
	st, err = newHTTP(t, reply(200, `{"contract":1,"enabled":false,"ready":false,"provider":"","model":"","leavesNetwork":false}`)).Status(context.Background())
	if err != nil || st != (Status{Contract: 1}) {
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

// A gateway of another contract version, or the gateway's old 0.1.0-dev (whose
// status has no "contract"), is an error and never "ready", whatever else it says.
func TestHTTPStatusOfAnotherContract(t *testing.T) {
	const rest = `"enabled":true,"ready":true,"provider":"gemini","model":"m1","leavesNetwork":true`
	for name, body := range map[string]string{
		"no contract (0.1.0-dev)": `{` + rest + `}`,
		"contract 2":              `{"contract":2,` + rest + `}`,
		"contract 0":              `{"contract":0,` + rest + `}`,
		"contract negative":       `{"contract":-1,` + rest + `}`,
		"contract null":           `{"contract":null,` + rest + `}`,
		"contract 10":             `{"contract":10,` + rest + `}`,
	} {
		t.Run(name, func(t *testing.T) {
			st, err := newHTTP(t, reply(200, body)).Status(context.Background())
			if !errors.Is(err, errIncompatible) || st != (Status{}) {
				t.Errorf("Status = %+v, %v; want errIncompatible and no status", st, err)
			}
			for _, leak := range []string{testSecret, testHost, "gemini", "127.0.0.1"} {
				if err != nil && strings.Contains(err.Error(), leak) {
					t.Errorf("error %q holds %q", err, leak)
				}
			}
		})
	}
	// A contract that is not the number 1 is an error too (which one hardly matters).
	for name, body := range map[string]string{
		"contract as text": `{"contract":"1",` + rest + `}`,
		"contract as list": `{"contract":[1],` + rest + `}`,
		"contract 1.5":     `{"contract":1.5,` + rest + `}`,
	} {
		t.Run(name, func(t *testing.T) {
			if st, err := newHTTP(t, reply(200, body)).Status(context.Background()); err == nil || st.Ready {
				t.Errorf("Status = %+v, %v; want an error", st, err)
			}
		})
	}
}

// What the add-on reports about its contract is not part of Saldo's own
// GET /api/ai/status: Status marshals as it did before contract v1.
func TestStatusJSONHasNoContract(t *testing.T) {
	raw, err := json.Marshal(Status{Contract: 1, Enabled: true, Provider: "gemini", Model: "m1", LeavesNetwork: true, Ready: true})
	const want = `{"enabled":true,"provider":"gemini","model":"m1","leavesNetwork":true,"ready":true}`
	if err != nil || string(raw) != want {
		t.Errorf("Status JSON = %s, %v; want %s", raw, err, want)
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

package prices

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// Easy to search for, and with signs that an address writes differently.
const testKey = "SLEUTEL-zoekmij+&1234"

const (
	isinA = "IE00B4L5Y983"
	isinB = "XS0000000009" // invented
)

func client(t *testing.T, h http.HandlerFunc) EODHD {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return EODHD{Base: srv.URL}
}

func reply(code int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		io.WriteString(w, body)
	}
}

func TestClosesOfAYear(t *testing.T) {
	var path, query string
	var rows []string
	var want []wealth.Close
	first := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range 255 {
		day := first.AddDate(0, 0, i).Format(time.DateOnly)
		rows = append(rows, fmt.Sprintf(`{"date":%q,"open":1,"high":2,"low":1,"close":%d.5,"adjusted_close":7,"volume":3}`, day, 100+i))
		want = append(want, wealth.Close{Date: day, Price: int64(100+i)*10000 + 5000})
	}
	slices.Reverse(rows) // the result is oldest first, whatever the service does
	c := client(t, func(w http.ResponseWriter, r *http.Request) {
		path, query = r.URL.Path, r.URL.RawQuery
		if r.URL.Query().Get("api_token") != testKey {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, "["+strings.Join(rows, ",")+"]")
	})
	got, err := c.Closes(context.Background(), testKey, "ABCD.AS", "2025-01-01")
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("Closes: %d closes, %v", len(got), err)
	}
	if path != "/api/eod/ABCD.AS" || !strings.Contains(query, "fmt=json") || !strings.Contains(query, "from=2025-01-01") {
		t.Errorf("asked %s?%s", path, query)
	}
}

func TestClosesSkipsWhatIsNoPrice(t *testing.T) {
	c := client(t, reply(200, `[
		{"date":"2025-03-03","close":118.4},
		{"date":"2025-03-04","close":null},
		{"date":"2025-03-05","close":0},
		{"date":"2025-03-06","close":"NA"},
		{"date":"2025-03-07","close":-3},
		{"date":"2025-03-10"},
		{"date":"2025-02-30","close":5},
		{"date":"12/03/2025","close":5},
		{"date":null,"close":5},
		{"date":"2999-01-01","close":5},
		{"date":"2025-03-11","close":5},
		{"date":"2025-03-11","close":6},
		{"date":"2025-03-12","close":"119.1"}
	]`))
	got, err := c.Closes(context.Background(), testKey, "ABCD.AS", "2025-01-01")
	want := []wealth.Close{{Date: "2025-03-03", Price: 1184000}, {Date: "2025-03-12", Price: 1191000}}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("Closes = %v, %v; want %v", got, err, want)
	}
}

func TestSearch(t *testing.T) {
	var path, limit string
	long := strings.Repeat("é", 300)
	row := func(code, exchange, name, date string, price string) string {
		return fmt.Sprintf(`{"Code":%q,"Exchange":%q,"Name":%q,"Type":"ETF","Country":"X","Currency":"EUR","ISIN":%q,"isPrimary":false,"previousClose":%s,"previousCloseDate":%q}`,
			code, exchange, name, isinA, price, date)
	}
	c := client(t, func(w http.ResponseWriter, r *http.Request) {
		path, limit = r.URL.EscapedPath(), r.URL.Query().Get("limit")
		io.WriteString(w, "["+strings.Join([]string{
			row("ABCD", "AS", long, "2025-03-03", "118.4"),
			row("ab/..", "AS", "bad code", "2025-03-03", "1"),
			row("ABCD", "A S", "bad exchange", "2025-03-03", "1"),
			row("EFGH", "PA", "Fonds\u200b B", "2999-01-01", "9"),
			row("IJKL", "BR", "no price", "2025-03-03", "null"),
		}, ",")+"]")
	})
	got, err := c.Search(context.Background(), testKey, isinA)
	want := []Listing{
		{ISIN: isinA, Code: "ABCD.AS", Name: strings.Repeat("é", 100), Currency: "EUR", Price: 1184000, Date: "2025-03-03"},
		{ISIN: isinA, Code: "EFGH.PA", Name: "Fonds B", Currency: "EUR"},
		{ISIN: isinA, Code: "IJKL.BR", Name: "no price", Currency: "EUR", Date: "2025-03-03"},
	}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("Search = %+v, %v", got, err)
	}
	// Without a limit the service answers 15 listings and Amsterdam can be missing.
	if path != "/api/search/"+isinA || limit != "50" {
		t.Errorf("asked %s with limit %q", path, limit)
	}
	// Typed text stays one part of the path.
	c.Search(context.Background(), testKey, "a/b?c")
	if path != "/api/search/a%2Fb%3Fc" {
		t.Errorf("asked %s", path)
	}
	path = ""
	for _, text := range []string{"", ".", ".."} {
		if got, err := c.Search(context.Background(), testKey, text); err != nil || len(got) != 0 || path != "" {
			t.Errorf("%q: %v, %v, asked %q", text, got, err, path)
		}
	}
}

func TestBadCodeIsNeverAsked(t *testing.T) {
	var hits atomic.Int32
	c := client(t, func(http.ResponseWriter, *http.Request) { hits.Add(1) })
	for _, code := range []string{"", "ABCD", "abcd.AS", "../user.AS", "A.AS?x=1", "A.B.C", strings.Repeat("A", 21) + ".AS"} {
		if _, err := c.Closes(context.Background(), testKey, code, "2025-01-01"); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %v", code, err)
		}
	}
	if hits.Load() != 0 {
		t.Error("a bad code was requested")
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestKeyStaysSecret(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { elsewhere.Add(1) }))
	t.Cleanup(other.Close)
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	release := make(chan struct{})
	slow := client(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(release) }) // runs before the server closes
	slow.HTTP = &http.Client{Timeout: 50 * time.Millisecond}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()

	type c struct {
		client EODHD
		ctx    context.Context
		want   error
	}
	status := func(code int, want error) c {
		return c{client: client(t, reply(code, testKey+" api_token")), want: want}
	}
	cases := map[string]c{
		"401": status(401, ErrKey), "403": status(403, ErrRefused),
		"402": status(402, ErrLimit), "429": status(429, ErrLimit),
		"404": status(404, ErrNotFound), "500": status(500, ErrOffline),
		"no JSON":    status(200, ErrOffline),
		"not a list": {client: client(t, reply(200, `{"error":"`+testKey+`"}`)), want: ErrOffline},
		"null":       {client: client(t, reply(200, `null`)), want: ErrOffline},
		"trailing":   {client: client(t, reply(200, `[] api_token`)), want: ErrOffline},
		"over 1 MB":  {client: client(t, reply(200, "["+strings.Repeat(" ", 1<<20)+"]")), want: ErrOffline},
		"cut off": {client: client(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Length", "100")
			io.WriteString(w, "[")
		}), want: ErrOffline},
		"redirect": {client: client(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, strings.Replace(other.URL, "127.0.0.1", "localhost", 1)+"/?"+r.URL.RawQuery, http.StatusFound)
		}), want: ErrOffline},
		"refused": {client: EODHD{Base: gone.URL}, want: ErrOffline},
		"proxy text": {client: EODHD{HTTP: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			return nil, fmt.Errorf("proxy refused %s", r.URL)
		})}}, want: ErrOffline},
		"timeout":   {client: slow, want: context.DeadlineExceeded},
		"cancelled": {client: slow, ctx: cancelled, want: context.Canceled},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			ctx := tc.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			list, err := tc.client.Search(ctx, testKey, isinA)
			closes, err2 := tc.client.Closes(ctx, testKey, "ABCD.AS", "2025-01-01")
			if list != nil || closes != nil {
				t.Errorf("a result with an error: %v %v", list, closes)
			}
			for _, err := range []error{err, err2} {
				if !errors.Is(err, tc.want) {
					t.Fatalf("err = %v, want %v", err, tc.want)
				}
				if name == "timeout" && !errors.Is(err, ErrOffline) {
					t.Errorf("a timeout is no usable answer: %v", err)
				}
				var log strings.Builder
				slog.New(slog.NewTextHandler(&log, nil)).Info("x", "err", err)
				slog.New(slog.NewJSONHandler(&log, nil)).Info("x", "err", err)
				for _, s := range []string{err.Error(), fmt.Sprintf("%+v", err), fmt.Sprintf("%#v", err), log.String()} {
					if strings.Contains(s, "SLEUTEL") || strings.Contains(s, "api_token") {
						t.Errorf("shows the key: %s", s)
					}
				}
			}
		})
	}
	if elsewhere.Load() != 0 {
		t.Error("the redirect was followed")
	}
}

func TestDefaults(t *testing.T) {
	var asked string
	e := EODHD{HTTP: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		asked = r.URL.Scheme + "://" + r.URL.Host
		return nil, errors.New("no")
	})}}
	e.Search(context.Background(), testKey, isinA)
	if asked != "https://eodhd.com" {
		t.Errorf("asked %q", asked)
	}
	if got := (EODHD{}).client().Timeout; got != 15*time.Second {
		t.Errorf("timeout = %v", got)
	}
}

func TestPick(t *testing.T) {
	l := func(code string) Listing {
		return Listing{ISIN: isinA, Code: code, Currency: "EUR", Price: 1, Date: "2025-03-10"}
	}
	pick := func(list ...Listing) string {
		got, _ := Pick(list, isinA, "2025-03-20")
		return got.Code
	}
	usd, other, old, ahead, free := l("A.AS"), l("B.AS"), l("C.AS"), l("D.AS"), l("E.AS")
	usd.Currency, other.ISIN, old.Date, ahead.Date, free.Price = "USD", isinB, "2025-03-09", "2025-03-21", 0
	if got := pick(l("X.LSE"), l("X.MI"), l("X.XETRA"), l("X.AS"), l("Y.AS")); got != "X.AS" {
		t.Errorf("order: %q", got)
	}
	for _, c := range [][2]string{{"XETRA", "PA"}, {"PA", "BR"}, {"BR", "MI"}, {"MI", "LSE"}} {
		if got := pick(l("X."+c[1]), l("X."+c[0])); got != "X."+c[0] {
			t.Errorf("%s over %s: got %q", c[0], c[1], got)
		}
	}
	if got := pick(usd, other, old, ahead, free, l("X.LSE")); got != "X.LSE" {
		t.Errorf("refusals: %q", got)
	}
	if got, ok := Pick([]Listing{usd, other, old, ahead, free}, isinA, "2025-03-20"); ok {
		t.Errorf("picked %+v", got)
	}
}

func TestValidISIN(t *testing.T) {
	for s, want := range map[string]bool{
		isinA: true, isinB: true, "IE00B4L5Y984": false, "ie00b4l5y983": false,
		"IE00B4L5Y98": false, "IE00B4L5Y9833": false, "1E00B4L5Y983": false, "": false,
	} {
		if ValidISIN(s) != want {
			t.Errorf("ValidISIN(%q) = %v", s, !want)
		}
	}
}

func TestParsePrice(t *testing.T) {
	for s, want := range map[string]int64{
		"118.4": 1184000, "118": 1180000, "0.00005": 1, "1.23454": 12345, "1.23455": 12346, "9.99999": 100000,
		"": 0, "NA": 0, "null": 0, "0": 0, "0.00": 0, "0.00004": 0, "-1": 0, "1,5": 0, "1e3": 0, ".5": 0,
		"12345678.9": 123456789000, "123456789": 0, "9999999999999": 0,
	} {
		got, ok := parsePrice(s)
		if got != want || ok != (want != 0) {
			t.Errorf("parsePrice(%q) = %d, %v; want %d", s, got, ok, want)
		}
	}
}

func TestFake(t *testing.T) {
	ctx := context.Background()
	f := &Fake{
		Listings: map[string][]Listing{isinA: {{ISIN: isinA, Code: "ABCD.AS"}}},
		Prices:   map[string][]wealth.Close{"ABCD.AS": {{Date: "2025-01-01", Price: 1}, {Date: "2025-02-01", Price: 2}}},
	}
	var _ Client = f
	var _ Client = EODHD{}
	list, err := f.Search(ctx, testKey, isinA)
	closes, err2 := f.Closes(ctx, testKey, "ABCD.AS", "2025-01-15")
	if err != nil || err2 != nil || len(list) != 1 || !slices.Equal(closes, []wealth.Close{{Date: "2025-02-01", Price: 2}}) {
		t.Errorf("Fake: %v %v %v %v", list, closes, err, err2)
	}
	if _, err := f.Closes(ctx, testKey, "NONE.AS", ""); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown code: %v", err)
	}
	f.Err = ErrLimit
	if _, err := f.Search(ctx, testKey, isinA); err != ErrLimit {
		t.Errorf("Err: %v", err)
	}
	want := []string{"search " + isinA, "closes ABCD.AS 2025-01-15", "closes NONE.AS ", "search " + isinA}
	if got := f.Calls(); !slices.Equal(got, want) {
		t.Errorf("Calls = %q", got)
	}
}

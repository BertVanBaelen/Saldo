package saxo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Every ETF, number and amount here is invented, and holds the word that must not
// come in the log.
const million = 1_000_000

func traded(kind, id, date string, pieces, cents int64) ledger.BrokerTrade {
	return ledger.BrokerTrade{ID: marker + id, Ref: "11/Etf", Name: marker + " Fonds", Symbol: marker + ":xams", Kind: kind, Date: date, Quantity: pieces * million, Amount: cents}
}

func held(opened string, pieces int64) ledger.BrokerPosition {
	return ledger.BrokerPosition{Ref: "11/Etf", Name: marker + " Fonds", Symbol: marker + ":xams", Opened: opened, Quantity: pieces * million}
}

// fetches is a fixture that asks a Fake, and keeps which days the report was asked for.
type fetches struct {
	*fixture
	fake   *Fake
	calls  atomic.Int64
	noting sync.Mutex // covers days
	days   []string
}

// newFetches has a purchase of 10 pieces on 2 March and one of 5 pieces on 18 December
// at Saxo, and two users with an app. It is Sunday 27 December, ten o'clock.
func newFetches(t *testing.T) *fetches {
	f := &fetches{fixture: newFixture(t)}
	f.states = append(f.states, "fake-client", "123457", "Fonds", "xams")
	f.fake = &Fake{Now: f.Service.now, Held: []ledger.BrokerPosition{held("2026-03-02", 10), held("2026-12-18", 5)},
		Report: []ledger.BrokerTrade{traded("buy", "1", "2026-03-02", 10, 123457), traded("buy", "2", "2026-12-18", 5, 60000)}}
	f.fake.Asked = func() error { f.calls.Add(1); return nil }
	f.c = f
	f.save(bert)
	f.save(partner)
	return f
}

// fetches is itself the Client: the Fake, with a note of the days, and with sessions
// that live on over the days a test skips.
func (f *fetches) Check(context.Context, App, string) error { return nil }

func (f *fetches) AuthURL(app App, r, state string) string { return f.fake.AuthURL(app, r, state) }

func (f *fetches) Exchange(c context.Context, a App, code, r string) (Session, error) {
	s, err := f.fake.Exchange(c, a, code, r)
	s.RefreshUntil = s.RefreshUntil.AddDate(5, 0, 0)
	return s, err
}

func (f *fetches) Renew(c context.Context, a App, s Session) (Session, error) {
	return f.Exchange(c, a, "", s.Redirect)
}

func (f *fetches) ClientKey(c context.Context, s Sessions) (string, error) {
	return f.fake.ClientKey(c, s)
}

func (f *fetches) Positions(c context.Context, s Sessions) ([]ledger.BrokerPosition, error) {
	return f.fake.Positions(c, s)
}

func (f *fetches) Trades(c context.Context, s Sessions, key, from, to string) ([]ledger.BrokerTrade, error) {
	f.noting.Lock()
	f.days = append(f.days, from+" "+to)
	f.noting.Unlock()
	return f.fake.Trades(c, s, key, from, to)
}

// signIn signs the user in; the fetch that starts goes on.
func (f *fetches) signIn(user int64) {
	f.t.Helper()
	page, err := f.Login(ctx, user, back, false)
	if err != nil {
		f.t.Fatal(err)
	}
	u, _ := url.Parse(page)
	if err := f.Service.Complete(ctx, user, code, u.Query().Get("state"), back); err != nil {
		f.t.Fatal(err)
	}
}

// signedIn waits for that fetch as well.
func (f *fetches) signedIn(users ...int64) {
	f.t.Helper()
	for _, u := range users {
		f.signIn(u)
		f.idle()
	}
}

func (f *fetches) state(user int64) State {
	f.t.Helper()
	st, err := f.State(ctx, user)
	if err != nil {
		f.t.Fatal(err)
	}
	return st
}

func (f *fetches) text(q string, args ...any) string {
	f.t.Helper()
	var s *string
	if err := f.d.QueryRow(q, args...).Scan(&s); err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
	if s == nil {
		return ""
	}
	return *s
}

// stored is all a fetch can change, but for the tries.
func (f *fetches) stored() string {
	f.t.Helper()
	return f.text(`SELECT GROUP_CONCAT(x, '; ') FROM (
		SELECT CONCAT_WS(' ', 'account', id, name) x FROM accounts UNION ALL
		SELECT CONCAT_WS(' ', 'position', id, account_id, broker_ref, broker_quantity) FROM positions UNION ALL
		SELECT CONCAT_WS(' ', 'trade', id, position_id, kind, date, quantity, amount, origin) FROM trades UNION ALL
		SELECT CONCAT_WS(' ', 'link', user_id, account_id, history_from, last_fetch, skipped) FROM broker_links)`)
}

// asked fails unless this many calls were made since the last time.
func (f *fetches) asked(what string, want int64) {
	f.t.Helper()
	if got := f.calls.Swap(0); got != want {
		f.t.Errorf("%s: %d calls, want %d", what, got, want)
	}
}

const (
	firstCalls = 5 // the number at Saxo, the positions, this year, and two empty ones before it
	weekCalls  = 3 // and only one period
)

func TestFetchAfterSigningIn(t *testing.T) {
	f := newFetches(t)
	f.fake.Report = append(f.fake.Report, ledger.BrokerTrade{ID: "9", Name: "Optie", Kind: "buy", Date: "2026-05-01", Unusable: true})
	entered, gate := make(chan struct{}), make(chan struct{})
	f.fake.Asked = func() error { entered <- struct{}{}; <-gate; return nil }
	f.signIn(bert)
	<-entered
	if st := f.state(bert); *st.State != "on" || !st.Fetching || st.LastFetch != nil || st.AccountID != nil || st.FetchError != nil || len(st.Skipped) != 0 {
		t.Errorf("while it goes on: %+v", st)
	}
	if f.state(partner).Fetching {
		t.Error("it is not the partner's")
	}
	f.fake.Asked = nil
	close(gate)
	f.idle()
	st := f.state(bert)
	if st.Fetching || st.LastFetch == nil || *st.LastFetch != "2026-12-27T10:00:00+01:00" || st.AccountID == nil || st.FetchError != nil || !slices.Equal(st.Skipped, []string{"Optie"}) {
		t.Errorf("after it: %+v", st)
	}
	if got := f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', t.kind, t.date, t.quantity, t.amount), ', ') FROM trades t JOIN positions p ON p.id = t.position_id
		JOIN account_access x ON x.account_id = p.account_id WHERE x.user_id = 1 AND p.account_id = ?`, *st.AccountID); got != "buy 2026-03-02 10000000 123457, buy 2026-12-18 5000000 60000" {
		t.Errorf("stored %s", got)
	}
	if text := f.log.String(); !strings.Contains(text, "saxo: fetch") || !strings.Contains(text, "outcome=ok") || !strings.Contains(text, "trades=3") {
		t.Errorf("the log: %s", text)
	}

	// The browser is gone before it is done: it goes on.
	page, _ := f.Login(ctx, partner, back, false)
	u, _ := url.Parse(page)
	run, leave := context.WithCancel(ctx)
	f.fake.Asked = func() error { leave(); return nil }
	if err := f.Service.Complete(run, partner, code, u.Query().Get("state"), back); err != nil {
		t.Fatal(err)
	}
	f.idle()
	if st := f.state(partner); st.LastFetch == nil || st.AccountID == nil || *st.AccountID == *f.state(bert).AccountID {
		t.Errorf("the browser left: %+v", st)
	}
}

// The days that are asked: a year at a time, without a hole.
func TestFetchHowFarBack(t *testing.T) {
	f := newFetches(t)
	f.fake.Held, f.fake.Report = nil, nil
	f.signedIn(bert)
	if want := []string{"2025-12-28 2026-12-27", "2024-12-28 2025-12-27"}; !slices.Equal(f.days, want) {
		t.Errorf("nothing at Saxo: asked %q, want %q", f.days, want)
	}

	// Three years without a trade, and an ETF bought before that: the purchase is found,
	// so there is no "Beginstand".
	f = newFetches(t)
	f.fake.Held, f.fake.Report = []ledger.BrokerPosition{held("2023-06-01", 10)}, []ledger.BrokerTrade{traded("buy", "1", "2023-06-01", 10, 123457)}
	f.signedIn(bert)
	if want := []string{"2025-12-28 2026-12-27", "2024-12-28 2025-12-27", "2023-12-28 2024-12-27", "2022-12-28 2023-12-27", "2021-12-28 2022-12-27", "2020-12-28 2021-12-27"}; !slices.Equal(f.days, want) {
		t.Errorf("a purchase of years ago: asked %q, want %q", f.days, want)
	}
	if got := f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', origin, date, quantity), ', ') FROM trades`); got != "saxo 2023-06-01 10000000" {
		t.Errorf("a purchase of years ago: %s", got)
	}
	if got := f.text(`SELECT history_from FROM broker_links WHERE user_id = 1`); got != "2023-06-01" {
		t.Errorf("the history begins on %s", got)
	}

	// One that Saxo has nothing of any more: thirty years, and no further.
	f = newFetches(t)
	f.fake.Held = append(f.fake.Held, ledger.BrokerPosition{Ref: "12/Stock", Name: "x", Opened: "1990-01-01", Quantity: million})
	f.signedIn(bert)
	if len(f.days) != 30 || f.days[29] != "1996-12-28 1997-12-27" {
		t.Errorf("a share of long ago: %d years, the last %s", len(f.days), f.days[len(f.days)-1])
	}

	// Later from the last good one, a week earlier; after a long time also in years.
	for minutes, want := range map[int64][]string{
		24 * 60:       {"2026-12-20 2026-12-28"},
		45 * 24 * 60:  {"2026-12-20 2027-02-10"},
		430 * 24 * 60: {"2027-03-02 2028-03-01", "2026-12-20 2027-03-01"}, // over a 29 February
	} {
		f = newFetches(t)
		f.signedIn(bert)
		f.exec(`UPDATE broker_links SET state = 'ended'`) // signed out all that time
		f.at(minutes)
		f.days = nil
		f.signedIn(bert)
		if !slices.Equal(f.days, want) {
			t.Errorf("%d days later: asked %q, want %q", minutes/24/60, f.days, want)
		}
	}
}

// A fetch that fails at any call leaves everything as it was, but says so.
func TestFetchThatFails(t *testing.T) {
	f := newFetches(t)
	f.signedIn(bert)
	f.asked("the first one", firstCalls)
	before := f.stored()
	f.at(24 * 60 * 400) // two years to ask
	f.fake.Report = append(f.fake.Report, traded("buy", "3", "2027-06-01", 1, 100))
	for call := int64(1); call <= 4; call++ {
		f.fake.Asked = func() error {
			if f.calls.Add(1) == call {
				return fmt.Errorf("%w (status 500)", ErrOffline)
			}
			return nil
		}
		if err := f.Fetch(ctx, bert, f.Service.now()); !errors.Is(err, ErrOffline) {
			t.Errorf("call %d fails: %v", call, err)
		}
		f.asked("nothing after it", call)
		if after := f.stored(); after != before {
			t.Errorf("call %d fails:\nbefore %s\nafter  %s", call, before, after)
		}
		if st := f.state(bert); st.FetchError == nil || *st.FetchError != "offline" || st.Fetching {
			t.Errorf("call %d fails: %+v", call, st)
		}
	}
	if n := strings.Count(f.log.String(), `outcome=offline try=1 trades=0 positions=0 err="saxo: no usable answer (status 500)"`); n != 2 { // of the first two calls
		t.Errorf("the log says why %d times: %s", n, f.log)
	}
	f.fake.Asked = nil
	if err := f.Fetch(ctx, bert, f.Service.now()); err != nil {
		t.Fatal(err)
	}
	if st := f.state(bert); st.FetchError != nil || *st.LastFetch != "2028-01-31T10:00:00+01:00" {
		t.Errorf("a good one: %+v", st)
	}
	if got := f.text(`SELECT COUNT(*) FROM trades`); got != "3" {
		t.Errorf("a good one: %s trades", got)
	}
}

// The log says why, and nothing of what Saxo answered.
func TestFetchSaysWhy(t *testing.T) {
	for what, c := range map[string]struct {
		status    int
		says, why string
	}{
		"a server down":         {503, marker, "(status 503)"},
		"no list":               {200, `{"Message":"` + marker + `"}`, "(status 200)"},
		"no number of the user": {200, `{"ClientKey":"../` + marker + `"}`, "(status 200)"},
	} {
		f := newFixture(t)
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/clients/me") && what == "no list" {
				fmt.Fprintf(w, `{"ClientKey":%q}`, clientKey)
				return
			}
			w.WriteHeader(c.status)
			fmt.Fprint(w, c.says)
		}))
		defer s.Close()
		f.c = OpenAPI{SignIn: f.saxo.URL, TestSignIn: f.saxo.URL, API: s.URL, Now: f.Service.now}
		f.signedIn(bert)
		if text := f.log.String(); !strings.Contains(text, `outcome=offline`) || !strings.Contains(text, `err="saxo: no usable answer `+c.why+`"`) { // newFixture looks for the rest
			t.Errorf("%s: %s", what, text)
		}
	}

	// One that went well has nothing to explain, nor has one that was cut off.
	f := newFetches(t)
	f.signedIn(bert)
	if text := f.log.String(); !strings.Contains(text, "outcome=ok") || strings.Contains(text, "err=") {
		t.Errorf("a good one: %s", text)
	}
	f.fake.Asked = func() error { f.exec(`UPDATE broker_links SET state = 'ended'`); return ErrNoSession }
	if err := f.Fetch(ctx, bert, f.Service.now()); !errors.Is(err, ErrNoSession) || !strings.Contains(f.log.String(), `outcome=ended`) || !strings.Contains(f.log.String(), `err="saxo: no session"`) {
		t.Errorf("a session that ended: %v, %s", err, f.log)
	}
}

// The link is another one, or gone, by the time the last answer comes.
func TestFetchAndMeanwhile(t *testing.T) {
	do := func(f *fetches, err error) error {
		if err != nil {
			f.t.Error(err)
		}
		return nil
	}
	for what, meanwhile := range map[string]func(f *fetches) error{
		"unlinked":      func(f *fetches) error { _, err := f.Remove(ctx, bert); return do(f, err) },
		"another key":   func(f *fetches) error { return do(f, f.SaveApp(ctx, bert, App{"other", "x"}, back)) },
		"the same key":  func(f *fetches) error { return do(f, f.SaveApp(ctx, bert, app, back)) },
		"the user gone": func(f *fetches) error { f.exec(`DELETE FROM users WHERE id = 1`); return nil },
		"the link gone": func(f *fetches) error { f.exec(`DELETE FROM broker_links WHERE user_id = 1`); return nil },
		"another link":  func(f *fetches) error { f.exec(`DELETE FROM broker_links WHERE user_id = 1`); f.save(bert); return nil },
		"and signed in": func(f *fetches) error {
			do(f, f.SaveApp(ctx, bert, App{"other", "x"}, back))
			f.fake.Held, f.fake.Report = nil, nil
			f.signIn(bert)
			return nil
		},
		"the account gone": func(f *fetches) error { f.exec(`DELETE FROM accounts WHERE name = 'Saxo'`); return nil },
	} {
		f := newFetches(t)
		if what == "the account gone" {
			f.signedIn(bert)
			f.asked(what, firstCalls)
			f.days = nil
		}
		last := int64(firstCalls)
		if f.state(bert).AccountID != nil {
			last = weekCalls
		}
		f.fake.Asked = func() error {
			if f.calls.Add(1) == last {
				f.fake.Asked = nil
				return meanwhile(f)
			}
			return nil
		}
		if what == "the account gone" {
			if err := f.Fetch(ctx, bert, f.Service.now()); err != nil {
				t.Errorf("%s: %v", what, err)
			}
		} else {
			f.signIn(bert)
		}
		f.idle()
		if got := f.text(`SELECT COUNT(*) FROM trades`); got != "0" {
			t.Errorf("%s: %s trades of a link that is no more", what, got)
		}
		if got := f.text(`SELECT COUNT(*) FROM broker_links WHERE last_fetch IS NOT NULL`); (got == "1") != (what == "and signed in") {
			t.Errorf("%s: %s links with a fetch", what, got)
		}
		if strings.Contains(f.log.String(), "level=ERROR") {
			t.Errorf("%s: %s", what, f.log)
		}
	}
}

// One at a time per user, and nobody waits for another user's.
func TestFetchOneAtATime(t *testing.T) {
	f := newFetches(t)
	var going, most atomic.Int64
	entered, gate := make(chan struct{}, 99), make(chan struct{})
	f.fake.Asked = func() error {
		n := going.Add(1)
		defer going.Add(-1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		entered <- struct{}{}
		<-gate
		return nil
	}
	f.signIn(bert)
	<-entered
	second := f.beside(func() { // returns when that waits for its turn
		if err := f.Fetch(ctx, bert, f.Service.now()); err != nil {
			t.Error(err)
		}
	})
	nightly := f.beside(func() {
		if err := f.Nightly(ctx, f.Service.now()); err != nil {
			t.Error(err)
		}
	})
	select {
	case <-nightly:
	case <-time.After(20 * time.Second):
		t.Fatal("the job waits for the fetch of a sign-in")
	}
	close(gate)
	<-second
	f.idle()
	if most.Load() != 1 {
		t.Errorf("%d at once", most.Load())
	}
	if got := f.text(`SELECT COUNT(*) || ' ' || (SELECT COUNT(*) FROM accounts WHERE name = 'Saxo' AND id <> 7) FROM trades`); got != "2 1" {
		t.Errorf("trades and accounts: %s", got)
	}

	// Two users, at the same moment.
	entered, gate = make(chan struct{}), make(chan struct{})
	f.fake.Asked = func() error { entered <- struct{}{}; <-gate; return nil }
	f.signIn(bert)
	f.signIn(partner)
	for range 2 {
		select {
		case <-entered:
		case <-time.After(20 * time.Second):
			t.Fatal("one user waits for the other")
		}
	}
	go func() {
		for range entered {
		}
	}()
	close(gate)
	f.idle()
	close(entered)
	if a, b := f.state(bert).AccountID, f.state(partner).AccountID; a == nil || b == nil || *a == *b {
		t.Errorf("accounts %v and %v", a, b)
	}
}

// stuck is a Client that never answers: only the end of the context ends its call.
type stuck struct {
	Client
	entered chan struct{}
}

func (c stuck) Positions(ctx context.Context, _ Sessions) ([]ledger.BrokerPosition, error) {
	c.entered <- struct{}{}
	<-ctx.Done()
	return nil, ErrOffline
}

// Stopping cuts a fetch off, one that waits for its turn too, and it is not taken for
// an outage; a try it was.
func TestStopCutsFetch(t *testing.T) {
	f := newFetches(t)
	f.signedIn(bert)
	before := f.stored()
	c := stuck{f.c, make(chan struct{}, 9)}
	f.c = c
	f.at(24 * 60)
	f.signIn(bert)
	<-c.entered
	f.signIn(bert)
	waited := make(chan struct{})
	go func() { f.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(20 * time.Second):
		t.Fatal("stopping waits for a call to Saxo")
	}
	if f.busy() {
		t.Error("Wait does not wait for the fetch")
	}
	if after := f.stored(); after != before {
		t.Errorf("before %s\nafter  %s", before, after)
	}
	if st := f.state(bert); st.FetchError != nil {
		t.Errorf("stopping is no outage: %s", *st.FetchError)
	}
	if text := f.log.String(); !strings.Contains(text, "outcome=stopped") || strings.Contains(text, "outcome=offline") || strings.Contains(text, "level=ERROR") || strings.Contains(text, "err=") {
		t.Errorf("the log: %s", text)
	}
	if got := f.text(`SELECT fetch_tries || ' ' || fetch_tried_at FROM broker_links WHERE user_id = 1`); got != "1 2026-12-28T09:00:00Z" {
		t.Errorf("tries: %s", got)
	}
	if err := f.Fetch(ctx, bert, f.Service.now()); !errors.Is(err, ErrOffline) || len(c.entered) != 0 {
		t.Errorf("a fetch after the stop: %v", err)
	}

	// The jobs stop on a context of their own.
	f = newFetches(t)
	f.signedIn(bert)
	c = stuck{f.c, make(chan struct{}, 9)}
	f.c = c
	f.at(24 * 60)
	run, stop := context.WithCancel(ctx)
	go func() { <-c.entered; stop() }()
	if err := f.Nightly(run, f.Service.now()); !errors.Is(err, context.Canceled) {
		t.Errorf("the job was stopped: %v", err)
	}
	if st := f.state(bert); st.FetchError != nil || st.Fetching {
		t.Errorf("the job was stopped: %+v", st)
	}
}

// Its text stays out of the log, Saldo runs on and so does the user's link.
func TestFetchPanics(t *testing.T) {
	f := newFetches(t)
	f.fake.Asked = func() error { panic("cannot read " + marker) }
	f.signedIn(bert)
	if !strings.Contains(f.log.String(), "panicked") {
		t.Error("the panic is not in the log")
	}
	f.fake.Asked = nil
	f.signedIn(bert)
	if f.state(bert).LastFetch == nil {
		t.Error("no fetch after it")
	}
}

// night is a moment in Brussels as minutes after t0; the 27th is the day of t0.
func night(day, hour, minute int) int64 {
	return int64(time.Date(2026, 12, day, hour, minute, 0, 0, clock.Brussels).Sub(t0) / time.Minute)
}

func TestFetchNightly(t *testing.T) {
	f := newFetches(t)
	job := func(day, hour, minute int, calls int64) {
		t.Helper()
		f.at(night(day, hour, minute))
		if err := f.Nightly(ctx, f.Service.now()); err != nil {
			t.Error(err)
		}
		f.asked(fmt.Sprintf("the %d, %d:%02d", day, hour, minute), calls)
	}
	job(27, 9, 0, 0) // a key, but not signed in
	f.signedIn(bert)
	f.asked("signed in", firstCalls)
	job(27, 23, 50, 0) // that was the one of tonight
	job(28, 3, 59, 0)
	job(28, 4, 0, weekCalls)
	job(28, 4, 10, 0)
	f.restarted()
	job(28, 12, 0, 0)
	job(29, 0, 30, 0)
	job(29, 13, 0, weekCalls) // Saldo was off at four

	// Without an answer: again after 30 minutes and after an hour, then not until tomorrow.
	away := func() error { f.calls.Add(1); return ErrOffline }
	f.fake.Asked = away
	job(30, 4, 0, 1)
	job(30, 4, 20, 0)
	f.restarted()
	job(30, 4, 29, 0)
	job(30, 4, 30, 1)
	job(30, 5, 29, 0)
	job(30, 5, 30, 1)
	job(30, 23, 0, 0)
	if st := f.state(bert); *st.FetchError != "offline" || *st.LastFetch != "2026-12-29T13:00:00+01:00" {
		t.Errorf("after three tries: %+v", st)
	}
	job(31, 4, 0, 1) // the count starts again
	f.fake.Asked = func() error { f.calls.Add(1); return nil }
	job(31, 4, 30, weekCalls)
	if st := f.state(bert); st.FetchError != nil {
		t.Errorf("a good one: %+v", st)
	}
	job(31, 6, 0, 0)

	// A sign-in at which Saxo gave no answer is the first try of that night.
	f.fake.Asked = away
	f.at(night(31, 10, 0))
	f.signedIn(bert)
	f.asked("signed in without an answer", 1)
	job(31, 10, 20, 0)
	job(31, 10, 30, 1)
	job(31, 11, 30, 1)
	job(31, 13, 30, 0)
}

// restarted is a new process on the same database, with the same Saxo.
func (f *fetches) restarted() {
	c := f.c
	f.restart()
	f.c, f.fake.Now = c, f.Service.now
}

// A session that ends is no outage, one user's outage is not another's, and what
// Saldo itself cannot do stops nobody.
func TestFetchNightlyPerUser(t *testing.T) {
	f := newFetches(t)
	f.signedIn(bert, partner)
	f.fake.Err = ErrRefused // the renewal: a session of yesterday
	f.at(night(28, 4, 0))
	if err := f.Nightly(ctx, f.Service.now()); err != nil {
		t.Error(err)
	}
	for _, user := range []int64{bert, partner} {
		if st := f.state(user); *st.State != "ended" || st.FetchError != nil || st.Fetching {
			t.Errorf("a session that ended: %+v", st)
		}
	}
	if got := f.text(`SELECT COUNT(*) FROM broker_links WHERE fetch_error IS NOT NULL`); got != "0" {
		t.Error("a session that ended is no failed fetch")
	}

	f = newFetches(t)
	f.signedIn(bert, partner)
	f.exec(`CREATE TRIGGER fails BEFORE UPDATE OF last_fetch ON broker_links WHEN NEW.user_id = 1 BEGIN SELECT RAISE(ABORT, 'no'); END`)
	f.at(night(28, 4, 0))
	if err := f.Nightly(ctx, f.Service.now()); err == nil {
		t.Error("an error of the database is not told")
	}
	if b, p := *f.state(bert).LastFetch, *f.state(partner).LastFetch; b != "2026-12-27T10:00:00+01:00" || p != "2026-12-28T04:00:00+01:00" {
		t.Errorf("fetched at %s and %s", b, p)
	}
}

// Unlinking forgets what Saxo counts; linking again goes on where it was, on the same
// account.
func TestFetchAfterLinkingAgain(t *testing.T) {
	f := newFetches(t)
	f.signedIn(bert, partner)
	trades := func() string {
		return f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', id, position_id, date, quantity, amount), ', ') FROM trades`)
	}
	account, before := *f.state(bert).AccountID, trades()
	if _, err := f.Remove(ctx, bert); err != nil {
		t.Fatal(err)
	}
	if got := f.text(`SELECT GROUP_CONCAT(COALESCE(p.broker_quantity, 'none')) FROM positions p ORDER BY id`); got != "none,15000000" {
		t.Errorf("what Saxo counts of both users after one unlinked: %s", got)
	}
	st := f.state(bert)
	if st.State != nil || *st.AccountID != account || st.LastFetch == nil || st.Fetching {
		t.Errorf("unlinked: %+v", st)
	}
	f.at(night(29, 10, 0))
	f.days = nil
	f.save(bert)
	f.signedIn(bert)
	if *f.state(bert).AccountID != account || trades() != before || !slices.Equal(f.days, []string{"2026-12-20 2026-12-29"}) {
		t.Errorf("linked again: account %d, trades %s, asked %q", *f.state(bert).AccountID, trades(), f.days)
	}
	if got := f.text(`SELECT GROUP_CONCAT(broker_quantity) FROM positions`); got != "15000000,15000000" {
		t.Errorf("counted again: %s", got)
	}
}

// All of it through the real client: a sign-in, a renewal between two pages, a purchase
// in dollars and what is not kept.
func TestFetchFromSaxo(t *testing.T) {
	f := newFixture(t)
	var tokens []string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokens = append(tokens, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "+marker+"-access-"))
		switch {
		case strings.HasSuffix(r.URL.Path, "/clients/me"):
			fmt.Fprintf(w, `{"ClientKey":%q}`, clientKey)
		case strings.HasSuffix(r.URL.Path, "/positions/me"):
			f.at(16) // four minutes left of the session
			fmt.Fprint(w, body(`{"PositionBase":{"Uic":11,"AssetType":"Etf","Amount":10,"ExecutionTimeOpen":"2026-03-02T08:00:00Z"},"DisplayAndFormat":{"Symbol":"geheim:xams","Description":"geheim Fonds"}}`,
				`{"PositionBase":{"Uic":12,"AssetType":"FxSpot","Amount":10,"ExecutionTimeOpen":"2026-03-02T08:00:00Z"},"DisplayAndFormat":{"Symbol":"geheim","Description":"geheim Munt"}}`))
		case r.URL.Query().Get("ToDate") == "2026-12-27":
			fmt.Fprint(w, body(`{"TradeId":"geheim1","Uic":11,"AssetType":"Etf","TradeEventType":"Bought","TradeDate":"2026-03-02","Amount":10,"Price":100.2,
				"AccountCurrency":"USD","BookedAmountAccountCurrency":-1002.5,"ClientCurrency":"EUR","BookedAmountClientCurrency":-918.37,"InstrumentSymbol":"geheim:xams","InstrumentDescription":"geheim Fonds"}`))
		default:
			fmt.Fprint(w, body())
		}
	}))
	defer s.Close()
	f.c = OpenAPI{SignIn: f.saxo.URL, TestSignIn: f.saxo.URL, API: s.URL, Now: f.Service.now}
	f.signedIn(bert)
	if got := strings.Join(tokens, " "); got != "1 1 2 2 2" {
		t.Errorf("sessions %s, want the new one after the renewal", got)
	}
	var got string
	if err := f.d.QueryRow(`SELECT CONCAT_WS(' ', p.broker_ref, p.broker_quantity, t.quantity, t.price, t.amount, t.costs, l.skipped) FROM trades t
		JOIN positions p ON p.id = t.position_id JOIN broker_links l ON l.account_id = p.account_id`).Scan(&got); err != nil || got != `11/Etf 10000000 10000000 918370 91837 0 ["geheim Munt"]` {
		t.Errorf("stored %s, %v", got, err)
	}
}

// What is left when the last lock is let go: a sign-in, an unlinking, a new key and the
// job, all at once and in any order, end in one account without anything twice.
func TestFetchAndEverythingElse(t *testing.T) {
	f := newFetches(t)
	f.signedIn(bert)
	f.at(night(28, 4, 0))
	var all sync.WaitGroup
	for _, do := range []func() error{
		func() error { return f.Nightly(ctx, f.Service.now()) },
		func() error { return f.Fetch(ctx, bert, f.Service.now()) },
		func() error { _, err := f.Remove(ctx, bert); return err },
		func() error { _, err := f.State(ctx, bert); return err },
	} {
		all.Go(func() {
			if err := do(); err != nil && !errors.Is(err, ErrNoSession) {
				t.Error(err)
			}
		})
	}
	all.Wait()
	if got := f.text(`SELECT GROUP_CONCAT(COALESCE(broker_quantity, 'none')) || (SELECT COUNT(*) FROM trades) FROM positions`); got != "none2" {
		t.Errorf("unlinked in the middle of it: %s", got)
	}
}

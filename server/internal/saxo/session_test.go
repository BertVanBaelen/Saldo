package saxo

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/db"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

const (
	bert    int64 = 1
	partner int64 = 2

	partnerKey = marker + "-key-partner"
	msgState   = "Deze aanmelding is verlopen of ongeldig. Begin opnieuw."
)

var ctx = context.Background()

// fixture is a service for two users, each with an app of their own, against a
// sign-in host on this machine. At the end nothing in the log holds a secret, a
// state or an address.
type fixture struct {
	*Service
	t      *testing.T
	d      *sql.DB
	box    *secrets.Box
	saxo   *host
	log    *bytes.Buffer // read it when nothing runs
	now    atomic.Int64  // seconds since t0
	states []string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{t: t, saxo: newHost(t, liveKey, partnerKey), log: &bytes.Buffer{}}
	var err error
	if f.d, err = db.Open(filepath.Join(t.TempDir(), "saldo.db")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.d.Close() })
	if _, err := db.Migrate(ctx, f.d, db.Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	f.exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B')`)
	f.exec(`INSERT INTO accounts (id, type, source, name, tracking) VALUES (7, 'investment', 'manual', 'Saxo', 'positions')`)
	if f.box, err = secrets.Load(filepath.Join(t.TempDir(), "secret.key")); err != nil {
		t.Fatal(err)
	}
	f.restart()
	t.Cleanup(func() {
		f.Wait()
		text := f.log.String()
		for _, s := range append(f.states, marker, "127.0.0.1", "http") {
			if strings.Contains(text, s) {
				t.Errorf("the log holds %q: %s", s, text)
			}
		}
	})
	return f
}

// restart is a new process on the same database.
func (f *fixture) restart() {
	if f.Service != nil {
		f.Wait()
	}
	clock := func() time.Time { return t0.Add(time.Duration(f.now.Load()) * time.Second) }
	test := newHost(f.t)
	f.Service = New(f.d, f.box, noFetch{OpenAPI{SignIn: f.saxo.URL, TestSignIn: test.URL, API: f.saxo.URL, Now: clock}}, clock, slog.New(slog.NewTextHandler(f.log, nil)))
}

// noFetch is a Client that signs in and finds nothing after that: the fetch of a
// sign-in is over at its first call.
type noFetch struct{ OpenAPI }

func (noFetch) ClientKey(context.Context, Sessions) (string, error) { return "", ErrOffline }

// Complete waits for the fetch that a sign-in starts.
func (f *fixture) Complete(ctx context.Context, viewer int64, code, state, redirect string) error {
	defer f.idle()
	return f.Service.Complete(ctx, viewer, code, state, redirect)
}

// idle returns when no fetch is under way.
func (f *fixture) idle() {
	for f.busy() {
		runtime.Gosched()
	}
}

func (f *fixture) busy() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, n := range f.fetching {
		if n > 0 {
			return true
		}
	}
	return false
}

func (f *fixture) exec(q string, args ...any) {
	f.t.Helper()
	if _, err := f.d.Exec(q, args...); err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
}

// at moves the clock to so many minutes after t0.
func (f *fixture) at(minutes int64) { f.now.Store(minutes * 60) }

func (f *fixture) save(user int64) {
	f.t.Helper()
	a := app
	if user == partner {
		a.Key = partnerKey
	}
	if err := f.SaveApp(ctx, user, a, back); err != nil {
		f.t.Fatal(err)
	}
}

// login starts a sign-in and returns its state.
func (f *fixture) login(user int64) string {
	f.t.Helper()
	page, err := f.Login(ctx, user, back, false)
	if err != nil {
		f.t.Fatal(err)
	}
	u, err := url.Parse(page)
	if err != nil {
		f.t.Fatal(err)
	}
	q := u.Query()
	if !strings.HasPrefix(page, f.saxo.URL+"/authorize?") || q.Get("client_id") == "" || q.Get("redirect_uri") != back || len(q.Get("state")) < 40 {
		f.t.Errorf("not the sign-in page: %s", page)
	}
	f.states = append(f.states, q.Get("state"))
	return q.Get("state")
}

// signedIn gives the user an app and a session, and forgets what was asked for it.
func (f *fixture) signedIn(users ...int64) {
	f.t.Helper()
	for _, u := range users {
		f.save(u)
		if err := f.Complete(ctx, u, code, f.login(u), back); err != nil {
			f.t.Fatal(err)
		}
	}
	f.saxo.asked()
}

// wants fails unless the user's row has this state, and the session with this
// renewal token ("" is none). What is stored is sealed.
func (f *fixture) wants(what string, user int64, state, refresh string) {
	f.t.Helper()
	var got string
	var key, secret, session []byte
	var until, renewed *string
	if err := f.d.QueryRow(`SELECT state, app_key_enc, app_secret_enc, session_enc, session_until, renewed_at FROM broker_links WHERE user_id = ?`, user).
		Scan(&got, &key, &secret, &session, &until, &renewed); err != nil {
		f.t.Fatalf("%s: %v", what, err)
	}
	if got != state {
		f.t.Errorf("%s: state %q, want %q", what, got, state)
	}
	if (key == nil) != (state == "off") || (secret == nil) != (state == "off") {
		f.t.Errorf("%s: in state %s there is a key %t and a secret %t", what, state, key != nil, secret != nil)
	}
	if (session != nil) != (refresh != "") || (until != nil) != (refresh != "") || (renewed != nil) != (refresh != "") {
		f.t.Errorf("%s: session %t, until %v, renewed %v; want one: %t", what, session != nil, until, renewed, refresh != "")
	}
	if bytes.Contains(bytes.Join([][]byte{key, secret, session}, nil), []byte(marker)) {
		f.t.Errorf("%s: not sealed", what)
	}
	if session != nil {
		if plain, err := f.box.Open(session); err != nil || !strings.Contains(string(plain), `"`+refresh+`"`) {
			f.t.Errorf("%s: another session is stored than %q (%v)", what, refresh, err)
		}
	}
}

// asks fails unless this was asked of Saxo since the last time.
func (f *fixture) asks(what, want string) {
	f.t.Helper()
	if got := f.saxo.asked(); got != want {
		f.t.Errorf("%s: asked %q, want %q", what, got, want)
	}
}

// beside runs do next to the test and returns when it is done, or cannot go on: it
// waits for the turn of its user, or for what is under way. The channel closes when
// it is done. Only the stacks tell that a goroutine waits for a lock.
func (f *fixture) beside(do func()) <-chan struct{} {
	done, id := make(chan struct{}), make(chan string, 1)
	go func() {
		defer close(done)
		own := make([]byte, 64) // "goroutine 12 [running]: ..."
		id <- strings.Fields(string(own[:runtime.Stack(own, false)]))[1]
		do()
	}()
	own, buf := "goroutine "+<-id+" [sync.", make([]byte, 1<<20)
	for limit := time.Now().Add(20 * time.Second); ; runtime.Gosched() {
		select {
		case <-done:
			return done
		default:
		}
		for g := range strings.SplitSeq(string(buf[:runtime.Stack(buf, true)]), "\n\n") {
			if strings.HasPrefix(g, own+"Mutex.Lock") && (strings.Contains(g, "saxo.(*Service).lock(") || strings.Contains(g, "saxo.(*Service).fetchNext(")) ||
				strings.HasPrefix(g, own+"WaitGroup.Wait") && strings.Contains(g, "saxo.(*Service).Wait(") {
				return done
			}
		}
		if time.Now().After(limit) {
			f.t.Error("it neither ends nor waits")
			return done
		}
	}
}

func (f *fixture) refused(what string, err error, message string) {
	f.t.Helper()
	var invalid *apperr.InvalidError
	if !errors.As(err, &invalid) || invalid.Message != message {
		f.t.Errorf("%s: %v, want %q", what, err, message)
	}
}

// started is long before t0: no renewal here is due because of a start.
var started = t0.Add(-24 * time.Hour)

func TestSaveApp(t *testing.T) {
	f := newFixture(t)
	const missing = "Vul de App Key en het App Secret van je Saxo-app in."
	for _, a := range []App{{}, {Key: liveKey}, {Secret: "x"}, {Key: "a b", Secret: "x"}, {Key: "x", Secret: "a\nb"}, {Key: strings.Repeat("x", 101), Secret: "x"}} {
		f.refused("a key that cannot be one", f.SaveApp(ctx, bert, a, back), missing)
	}
	if err := f.SaveApp(ctx, bert, app, ""); !errors.Is(err, ErrNoRedirectURL) {
		t.Errorf("without an address to return to: %v", err)
	}
	f.asks("nothing to ask", "")
	refuse := func() {
		t.Helper()
		f.refused("unknown", f.SaveApp(ctx, bert, App{marker + "-x", "x"}, back), "Saxo kent deze sleutel niet. Kopieer de App Key van je Live-app opnieuw.")
		f.refused("address", f.SaveApp(ctx, bert, app, back+"/x"), "Bij je app staat een ander terugkeeradres. Zet daar precies dit adres: "+back+"/x")
	}
	refuse()
	if st, err := f.State(ctx, bert); err != nil || !reflect.DeepEqual(st, State{Skipped: []string{}}) {
		t.Errorf("a refused key was stored: %+v, %v", st, err)
	}

	if err := f.SaveApp(ctx, bert, App{" " + app.Key + "\r\n", app.Secret + " "}, back); err != nil {
		t.Fatal(err)
	}
	f.wants("saved", bert, "new", "")
	f.exec(`UPDATE broker_links SET account_id = 7`)
	f.signedIn(bert)
	pending := f.login(bert)
	refuse()
	real := f.c
	f.c = &Fake{Err: ErrTestKey}
	f.refused("test app", f.SaveApp(ctx, bert, app, back), "Dit is de sleutel van je testapp. Neem de App Key en het App Secret van je Live-app.")
	f.c = &Fake{Err: ErrOffline}
	if err := f.SaveApp(ctx, bert, app, back); !errors.Is(err, ErrOffline) {
		t.Errorf("Saxo away: %v", err)
	}
	f.c = real
	f.wants("after refusals", bert, "on", f.saxo.works(liveKey))
	if err := f.Complete(ctx, bert, code, pending, back); err != nil {
		t.Errorf("a refused key broke the sign-in under way: %v", err)
	}

	f.save(bert)
	f.wants("a new key", bert, "new", "")
	if st, err := f.State(ctx, bert); err != nil || st.State == nil || *st.State != "new" || st.AccountID == nil || *st.AccountID != 7 || st.SessionUntil != nil {
		t.Errorf("a new key: %+v, %v", st, err)
	}
}

func TestRenew(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	if st, err := f.State(ctx, bert); err != nil || *st.State != "on" || *st.SessionUntil != "2026-12-27T11:00:00+01:00" {
		t.Errorf("signed in: %+v, %v", st, err)
	}
	f.at(9)
	f.round(ctx, started)
	f.asks("after 9 minutes", "")
	f.at(10)
	f.round(ctx, started)
	f.asks("after 10 minutes", "refresh_token")
	f.wants("renewed", bert, "on", f.saxo.works(liveKey))
	if st, _ := f.State(ctx, bert); *st.SessionUntil != "2026-12-27T11:10:00+01:00" {
		t.Errorf("until %s", *st.SessionUntil)
	}

	// A session that is asked for: the one there is while it is good, else a new
	// one, which is stored before it is given.
	f.at(18)
	if s, err := f.Session(ctx, bert); err != nil || s.Refresh != f.saxo.works(liveKey) {
		t.Errorf("a good session: %v", err)
	}
	f.asks("a good session", "")
	f.at(29)
	s, err := f.Session(ctx, bert)
	if err != nil || s.Refresh != f.saxo.works(liveKey) || !s.AccessUntil.Equal(t0.Add(49*time.Minute)) {
		t.Errorf("a session that runs out: until %v, %v", s.AccessUntil, err)
	}
	f.asks("a session that runs out", "refresh_token")
	f.wants("a session that runs out", bert, "on", s.Refresh)

	// A clock that was set back does not make the wait longer.
	f.at(5)
	f.round(ctx, started)
	f.asks("the clock set back", "refresh_token")

	// Saxo's times are what counts: half of a short life, not ten minutes.
	f.saxo.life = [2]int{120, 360}
	f.at(20)
	f.round(ctx, started)
	f.asks("on time", "refresh_token")
	f.at(23)
	f.round(ctx, started)
	f.asks("a short life", "refresh_token")
}

// After a start the session is renewed at once, by Keep itself.
func TestRenewAtStart(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	f.at(1)
	f.restart()
	run, stop := context.WithTimeout(ctx, 20*time.Second)
	f.saxo.during = func(string, string) { stop() }
	f.Keep(run) // ends after the round in which it is told to
	f.Wait()
	f.asks("a start", "refresh_token")
	f.wants("a start", bert, "on", f.saxo.works(liveKey))
}

func TestRenewOneAtATime(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	f.at(19)
	state := f.login(bert)
	entered, gate := make(chan struct{}, 9), make(chan struct{})
	f.saxo.during = func(grant, _ string) {
		if grant == "refresh_token" {
			entered <- struct{}{}
			<-gate
		}
	}
	var all sync.WaitGroup
	all.Go(func() { f.round(ctx, started) })
	<-entered // the renewal is at Saxo: the others come in the meantime
	fetched := f.beside(func() {
		if s, err := f.Session(ctx, bert); err != nil || !s.AccessUntil.After(t0.Add(30*time.Minute)) {
			t.Errorf("a fetch got a session until %v, %v", s.AccessUntil, err)
		}
	})
	all.Go(func() { f.round(ctx, started) })
	all.Go(func() {
		if err := f.Complete(ctx, bert, code, state, back); err != nil {
			t.Error(err)
		}
	})
	close(gate)
	<-fetched
	all.Wait()
	f.asks("all at once", "refresh_token authorization_code")
	f.wants("all at once", bert, "on", f.saxo.works(liveKey))

	// The same in any order.
	f.at(38)
	state = f.login(bert)
	all.Go(func() { f.round(ctx, started) })
	all.Go(func() {
		if _, err := f.Session(ctx, bert); err != nil {
			t.Error(err)
		}
	})
	all.Go(func() {
		if err := f.Complete(ctx, bert, code, state, back); err != nil {
			t.Error(err)
		}
	})
	all.Wait()
	if got := f.saxo.asked(); strings.Count(got, "refresh_token") > 1 || strings.Count(got, "authorization_code") != 1 {
		t.Errorf("in any order: asked %q", got)
	}
	f.wants("in any order", bert, "on", f.saxo.works(liveKey))
}

// A renewal that comes back to another link than it left changes nothing.
func TestLateRenewal(t *testing.T) {
	f := newFixture(t)
	late := func(what string, meanwhile func()) {
		t.Helper()
		f.signedIn(bert)
		f.at(10)
		l, err := f.link(ctx, bert)
		if err != nil {
			t.Fatal(err)
		}
		f.saxo.during = func(grant, _ string) {
			if grant == "refresh_token" { // the clock stands still: the same moment is not the same session
				f.saxo.during = nil
				meanwhile()
			}
		}
		if s, err := f.renew(ctx, l); !errors.Is(err, ErrNoSession) || s != (Session{}) {
			t.Errorf("%s: gives a session, %v", what, err)
		}
	}
	late("removed", func() {
		f.exec(`UPDATE broker_links SET state = 'off', app_key_enc = NULL, app_secret_enc = NULL, session_enc = NULL, session_until = NULL, renewed_at = NULL`)
	})
	f.wants("removed", bert, "off", "")
	other := f.box.Seal([]byte(`"another"`))
	late("signed in again", func() { f.exec(`UPDATE broker_links SET session_enc = ?`, other) })
	f.wants("signed in again", bert, "on", "another")

	// A first sign-in has no session to compare with: the key tells.
	for what, meanwhile := range map[string]struct{ state, do string }{
		"another key, late": {"new", `UPDATE broker_links SET app_key_enc = x'01'`},
		"unlinked, late":    {"off", `UPDATE broker_links SET state = 'off', app_key_enc = NULL, app_secret_enc = NULL`},
	} {
		f.save(bert)
		state := f.login(bert)
		f.saxo.during = func(string, string) { f.saxo.during = nil; f.exec(meanwhile.do) }
		f.refused(what, f.Complete(ctx, bert, code, state, back), msgState)
		f.wants(what, bert, meanwhile.state, "")
	}
	f.exec(`UPDATE broker_links SET account_id = 7`)
	late("the account deleted", func() { f.exec(`DELETE FROM accounts`) })
	late("the user deleted", func() { f.exec(`DELETE FROM users WHERE id = 1`) })
	var links int
	if err := f.d.QueryRow(`SELECT COUNT(*) FROM broker_links`).Scan(&links); err != nil || links != 0 {
		t.Errorf("%d links left of a deleted user, %v", links, err)
	}
}

// Stopping cuts no renewal, waits for all of them, and starts none. All of them
// are under way together: a dead call for one user holds up no other.
func TestStopWaits(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert, partner)
	f.restart()
	f.at(1)
	run, stop := context.WithCancel(ctx)
	entered, gate := make(chan struct{}), make(chan struct{})
	f.saxo.during = func(string, string) { entered <- struct{}{}; <-gate }
	kept := make(chan struct{})
	go func() { f.Keep(run); close(kept) }()
	for range 2 {
		select {
		case <-entered:
		case <-time.After(20 * time.Second):
			t.Fatal("one renewal waits for the other")
		}
	}
	stop()
	waited := f.beside(f.Wait)
	select {
	case <-waited:
		t.Error("Wait does not wait")
	default:
	}
	close(gate)
	<-waited
	for _, user := range []int64{bert, partner} {
		l, err := f.link(ctx, user)
		if err != nil || l.Session.Refresh == "" || !l.Session.AccessUntil.Equal(t0.Add(21*time.Minute)) {
			t.Errorf("user %d: the renewal under way is not stored: until %v, %v", user, l.Session.AccessUntil, err)
		}
	}
	<-kept
	f.asks("stopping", "refresh_token refresh_token")
	f.at(25)
	if _, err := f.Session(ctx, bert); !errors.Is(err, ErrOffline) {
		t.Errorf("a renewal after the stop: %v", err)
	}
	if err := f.Complete(ctx, bert, code, f.login(bert), back); !errors.Is(err, ErrOffline) {
		t.Errorf("a sign-in after the stop: %v", err)
	}
	f.asks("after the stop", "")
	if _, err := f.Remove(ctx, bert); !errors.Is(err, ErrOffline) {
		t.Errorf("unlinking after the stop: %v", err)
	}
}

// Unlinking that waits for its turn is work under way as well.
func TestStopWaitsForUnlinking(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	unlock := f.lock(bert)
	removed := f.beside(func() {
		if _, err := f.Remove(ctx, bert); err != nil {
			t.Error(err)
		}
	})
	waited := f.beside(f.Wait)
	select {
	case <-waited:
		t.Error("Wait does not wait for it")
	default:
	}
	unlock()
	<-waited
	f.wants("stopped", bert, "off", "")
	<-removed
}

// A panic in the turn of one user stops neither the others nor Saldo, leaves no lock
// behind, and its text stays out of the log.
func TestPanic(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert, partner)
	before := f.saxo.works(partnerKey)
	real := f.c
	f.c = panics{real}
	f.at(10)
	f.round(ctx, started)
	if now := f.saxo.works(partnerKey); now == before {
		t.Error("the other user is not renewed")
	} else {
		f.wants("the other user", partner, "on", now)
	}
	if !strings.Contains(f.log.String(), "panicked") {
		t.Error("the panic is not in the log")
	}
	f.c = real
	f.asks("a panic", "refresh_token")
	f.round(ctx, started)
	f.asks("after a panic", "refresh_token")
	f.wants("after a panic", bert, "on", f.saxo.works(liveKey))
}

// panics is a Client that fails badly on one app.
type panics struct{ Client }

func (c panics) Renew(ctx context.Context, app App, s Session) (Session, error) {
	if app.Key == liveKey {
		panic("cannot read " + s.Refresh)
	}
	return c.Client.Renew(ctx, app, s)
}

func TestSessionEnds(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)

	// 429 waits for the next round.
	f.saxo.says(429, `{"error":"too_many"}`)
	f.at(10)
	f.round(ctx, started)
	f.wants("too many", bert, "on", f.saxo.works(liveKey))
	f.saxo.answer = nil
	f.at(11)
	f.round(ctx, started)
	f.asks("too many", "refresh_token refresh_token")
	f.wants("too many, then not", bert, "on", f.saxo.works(liveKey))

	// A no is the end, without another try.
	f.saxo.says(401, `{"error":"invalid_grant"}`)
	f.at(21)
	f.round(ctx, started)
	f.wants("refused", bert, "ended", "")
	f.at(22)
	f.round(ctx, started)
	if _, err := f.Session(ctx, bert); !errors.Is(err, ErrNoSession) {
		t.Errorf("a session that ended: %v", err)
	}
	f.asks("refused", "refresh_token")
	f.saxo.answer = nil

	// Without an answer every minute, as long as the session can live.
	f.now.Store(0)
	f.signedIn(bert)
	f.saxo.says(502, "<p>Bad gateway</p>")
	for m := int64(1); m < 60; m++ {
		f.at(m)
		f.round(ctx, started)
	}
	f.wants("an outage", bert, "on", f.saxo.works(liveKey))
	f.asks("an outage", strings.TrimSpace(strings.Repeat("refresh_token ", 50)))
	for m := int64(60); m < 63; m++ {
		f.at(m)
		f.round(ctx, started)
	}
	f.asks("too long an outage", "")
	f.wants("too long an outage", bert, "ended", "")
	f.saxo.answer = nil

	// The answer got lost: Saxo has a new session, Saldo the old one.
	f.now.Store(0)
	f.signedIn(bert)
	f.saxo.answer = func(w http.ResponseWriter, _ string) bool {
		f.saxo.mu.Lock()
		f.saxo.session(liveKey)
		f.saxo.mu.Unlock()
		conn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return true
		}
		conn.Close()
		return true
	}
	f.at(10)
	f.round(ctx, started)
	f.saxo.mu.Lock() // only an answer tells that Saxo is done, and this one never came
	f.saxo.answer = nil
	f.saxo.mu.Unlock()
	for m := int64(11); m < 15; m++ {
		f.at(m)
		f.round(ctx, started)
	}
	f.asks("a lost answer", "refresh_token refresh_token")
	f.wants("a lost answer", bert, "ended", "")

	// The key is still there: signing in is all it takes.
	if err := f.Complete(ctx, bert, code, f.login(bert), back); err != nil {
		t.Error(err)
	}
	f.wants("signed in again", bert, "on", f.saxo.works(liveKey))
}

func TestReturn(t *testing.T) {
	f := newFixture(t)
	f.save(bert)
	f.save(partner)
	f.saxo.asked()
	bad := func(what string, user int64, code, state string) {
		t.Helper()
		f.refused(what, f.Complete(ctx, user, code, state, back), msgState)
		f.asks(what, "")
	}
	bad("a wrong state", bert, code, "wrong")
	bad("no state", bert, code, "")
	bad("no code", bert, "", f.login(bert))
	foreign := f.login(bert)
	bad("someone else's state", partner, code, foreign)
	bad("a state shown by someone else", bert, code, foreign)
	expired := f.login(bert)
	f.at(15)
	bad("an expired state", bert, code, expired)
	f.wants("so far", bert, "new", "")

	state := f.login(bert)
	if err := f.Complete(ctx, bert, code, state, back); err != nil {
		t.Fatal(err)
	}
	f.saxo.asked()
	bad("the same code twice", bert, code, state)
	first := f.saxo.works(liveKey)
	f.wants("the same code twice", bert, "on", first)

	// A secret that is wrong shows here; an older session goes on.
	const wrongSecret = "Saxo aanvaardt deze aanmelding niet. Kijk het App Secret van je app na en begin opnieuw."
	f.saxo.says(401, `{"error":"invalid_client"}`)
	f.refused("refused", f.Complete(ctx, bert, code, f.login(bert), back), wrongSecret)
	f.refused("refused, first time", f.Complete(ctx, partner, code, f.login(partner), back), wrongSecret)
	f.saxo.says(500, "")
	if err := f.Complete(ctx, bert, code, f.login(bert), back); !errors.Is(err, ErrOffline) {
		t.Errorf("an outage: %v", err)
	}
	f.saxo.answer = nil
	f.wants("an older session", bert, "on", first)
	f.wants("without a session", partner, "new", "")

	// Two windows: both work, the last one stays.
	one, two := f.login(bert), f.login(bert)
	var both sync.WaitGroup
	for _, state := range []string{one, two} {
		both.Go(func() {
			if err := f.Complete(ctx, bert, code, state, back); err != nil {
				t.Error(err)
			}
		})
	}
	both.Wait()
	f.wants("two windows", bert, "on", f.saxo.works(liveKey))

	// Unlinked or another key in the meantime.
	f.saxo.asked()
	state = f.login(bert)
	if _, err := f.Remove(ctx, bert); err != nil {
		t.Fatal(err)
	}
	bad("after unlinking", bert, code, state)
	f.wants("after unlinking", bert, "off", "")
	f.save(bert)
	state = f.login(bert)
	f.exec(`DELETE FROM broker_links WHERE user_id = 1`)
	f.save(bert)
	f.saxo.asked()
	bad("another link than it began with", bert, code, state)
}

// Another key, or unlinking, while Saxo is asked for the first session: it waits for
// its turn, and what it leaves is what stays.
func TestFirstSignInAndMeanwhile(t *testing.T) {
	other := App{Key: partnerKey, Secret: "x"}
	for what, c := range map[string]struct {
		state string
		do    func(f *fixture) error
	}{
		"another key": {"new", func(f *fixture) error { return f.SaveApp(ctx, bert, other, back) }},
		"unlinking":   {"off", func(f *fixture) error { _, err := f.Remove(ctx, bert); return err }},
	} {
		f := newFixture(t)
		f.save(bert)
		state := f.login(bert)
		var done <-chan struct{}
		f.saxo.during = func(string, string) { // Saxo answers when the other one is done, or waits
			done = f.beside(func() {
				if err := c.do(f); err != nil {
					t.Errorf("%s: %v", what, err)
				}
			})
		}
		if err := f.Complete(ctx, bert, code, state, back); err != nil {
			t.Errorf("%s did not wait for the sign-in: %v", what, err)
		}
		<-done
		f.wants(what, bert, c.state, "")
		if l, err := f.link(ctx, bert); c.state == "new" && (err != nil || l.App != other) {
			t.Errorf("%s is not the one that stays: %v", what, err)
		}
	}
}

// The code works once: a browser that leaves while Saxo is asked cuts nothing off.
func TestBrowserLeavesSigningIn(t *testing.T) {
	f := newFixture(t)
	f.save(bert)
	state := f.login(bert)
	run, leave := context.WithCancel(ctx)
	f.c = leaves{f.c, leave}
	if err := f.Complete(run, bert, code, state, back); err != nil {
		t.Error(err)
	}
	f.wants("the browser left", bert, "on", f.saxo.works(liveKey))
}

// leaves is a Client whose user is gone as soon as it is asked for a session.
type leaves struct {
	Client
	leave func()
}

func (c leaves) Exchange(ctx context.Context, app App, code, redirect string) (Session, error) {
	c.leave()
	return c.Client.Exchange(ctx, app, code, redirect)
}

func TestRemove(t *testing.T) {
	f := newFixture(t)
	if id, err := f.Remove(ctx, bert); err != nil || id != 0 {
		t.Errorf("nothing to remove: %d, %v", id, err)
	}
	const noKey = "Vul eerst de App Key en het App Secret van je Saxo-app in bij Instellingen."
	_, err := f.Login(ctx, bert, back, false)
	f.refused("signing in without a key", err, noKey)

	f.signedIn(bert, partner)
	f.exec(`UPDATE broker_links SET account_id = 7 WHERE user_id = 1`)
	before, err := f.link(ctx, bert)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Login(ctx, bert, "", false); !errors.Is(err, ErrNoRedirectURL) {
		t.Errorf("without an address to return to: %v", err)
	}

	// While a renewal is under way: it is wiped after that, also when the browser
	// does not wait for it.
	f.at(10)
	entered, gate := make(chan struct{}), make(chan struct{})
	f.saxo.during = func(_, key string) {
		if key == liveKey {
			close(entered)
			<-gate
		}
	}
	var renewal sync.WaitGroup
	renewal.Go(func() { f.round(ctx, started) })
	<-entered
	run, leave := context.WithCancel(ctx)
	removed := f.beside(func() {
		if id, err := f.Remove(run, bert); err != nil || id != before.ID {
			t.Errorf("remove: %d, %v; want %d", id, err, before.ID)
		}
	})
	leave()
	close(gate)
	<-removed
	renewal.Wait()
	f.saxo.during = nil
	f.wants("removed", bert, "off", "")
	f.wants("someone else's", partner, "on", f.saxo.works(partnerKey))
	st, err := f.State(ctx, bert)
	if err != nil || st.State != nil || st.SessionUntil != nil || st.AccountID == nil || *st.AccountID != 7 {
		t.Errorf("removed: %+v, %v", st, err)
	}
	_, err = f.Login(ctx, bert, back, false)
	f.refused("signing in after it", err, noKey)
	if _, err := f.Session(ctx, bert); !errors.Is(err, ErrNoSession) {
		t.Errorf("a session after it: %v", err)
	}
	if id, err := f.Remove(ctx, bert); err != nil || id != 0 {
		t.Errorf("removed twice: %d, %v", id, err)
	}
	if err := f.keepOne(ctx, bert, started); err != nil {
		t.Errorf("a round that began before it: %v", err)
	}

	f.signedIn(bert)
	if after, err := f.link(ctx, bert); err != nil || after.ID != before.ID {
		t.Errorf("linked again as %d, %v; want %d, with its account", after.ID, err, before.ID)
	}
	if st, _ := f.State(ctx, bert); st.AccountID == nil || *st.AccountID != 7 {
		t.Error("linking again lost the account")
	}
}

// A sign-in that begins while the link is being removed waits for that: else it could
// read the link before and begin after, and go round the question about what was typed.
func TestLoginWaitsForUnlinking(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	unlock := f.lock(bert)
	var page string
	var err error
	login := f.beside(func() { page, err = f.Login(ctx, bert, back, false) })
	f.exec(`UPDATE broker_links SET app_key_enc = NULL, app_secret_enc = NULL, session_enc = NULL, session_until = NULL, renewed_at = NULL, state = 'off' WHERE user_id = 1`)
	unlock()
	<-login
	f.refused("signing in while it is removed", err, "Vul eerst de App Key en het App Secret van je Saxo-app in bij Instellingen.")
	if page != "" {
		t.Error("it gave a page to sign in on")
	}

	// Nobody waits for the lock of somebody else.
	f.save(bert)
	defer f.lock(partner)()
	f.login(bert)
}

// With another secret.key nothing can be opened: it counts as no key, and Keep
// does not come back to it every minute.
func TestOtherSecretKey(t *testing.T) {
	f := newFixture(t)
	f.signedIn(bert)
	var err error
	if f.box, err = secrets.Load(filepath.Join(t.TempDir(), "secret.key")); err != nil {
		t.Fatal(err)
	}
	f.restart()
	if st, err := f.State(ctx, bert); err != nil || st.State != nil {
		t.Errorf("a key that cannot be opened: %+v, %v", st, err)
	}
	f.log.Reset()
	for m := int64(10); m < 13; m++ {
		f.at(m)
		f.round(ctx, started)
	}
	f.asks("nothing to ask with", "")
	f.wants("nothing to ask with", bert, "ended", "")
	if n := strings.Count(f.log.String(), "\n"); n > 2 {
		t.Errorf("%d lines in the log: %s", n, f.log)
	}
	f.signedIn(bert)
	f.wants("a key typed again", bert, "on", f.saxo.works(liveKey))
}

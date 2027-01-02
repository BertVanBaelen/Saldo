package prices

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/db"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const (
	bert    int64 = 1
	partner int64 = 2
)

// spy is the Fake that also notes the key of every call. With gate set, a search
// for isinB says so on entered and waits. during runs while closes are asked; its
// error is the answer.
type spy struct {
	*Fake
	mu            sync.Mutex
	keys          []string
	entered, gate chan struct{}
	during        func(ctx context.Context, code string) error
}

func (s *spy) Search(ctx context.Context, key, text string) ([]Listing, error) {
	s.mu.Lock()
	s.keys = append(s.keys, key)
	gate := s.gate
	s.mu.Unlock()
	if gate != nil && text == isinB {
		s.entered <- struct{}{}
		<-gate
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return s.Fake.Search(ctx, key, text)
}

func (s *spy) Closes(ctx context.Context, key, code, from string) ([]wealth.Close, error) {
	s.mu.Lock()
	s.keys = append(s.keys, key)
	s.mu.Unlock()
	closes, err := s.Fake.Closes(ctx, key, code, from)
	if s.during != nil {
		err = errors.Join(err, s.during(ctx, code))
	}
	return closes, err
}

type fixture struct {
	*Service
	t   *testing.T
	c   *spy
	d   *sql.DB
	log *bytes.Buffer
	now time.Time
}

var fund = Listing{ISIN: isinB, Code: "ABCD.AS", Name: "Fonds B", Currency: "EUR", Price: 1184000, Date: "2026-11-17"}

// dollar is what the check of a key finds; there is no listing of it in euro.
var dollar = Listing{ISIN: isinA, Code: "WRLD.LSE", Currency: "USD", Price: 1000000, Date: "2026-11-17"}

// newFixture is a service for two users without a key; at the end nothing in the
// log holds one.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if _, err := db.Migrate(context.Background(), d, db.Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B')`); err != nil {
		t.Fatal(err)
	}
	box, err := secrets.Load(filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	log := &bytes.Buffer{}
	t.Cleanup(func() {
		if strings.Contains(log.String(), "SLEUTEL") || strings.Contains(log.String(), isinB) || strings.Contains(log.String(), ".AS") {
			t.Errorf("the log holds a key, an ISIN or a code: %s", log)
		}
	})
	f := &fixture{t: t, d: d, log: log, now: time.Date(2026, 11, 18, 19, 0, 0, 0, time.UTC),
		c: &spy{Fake: &Fake{Listings: map[string][]Listing{isinA: {dollar}, isinB: {fund}}}, entered: make(chan struct{}, 9)}}
	f.Service = New(d, box, f.c, func() time.Time { return f.now }, slog.New(slog.NewTextHandler(log, nil)))
	return f
}

func (f *fixture) save(user int64, key string) {
	f.t.Helper()
	if err := f.SaveKey(context.Background(), user, key); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) lookup(user int64, isin string, want error) {
	f.t.Helper()
	l, err := f.Lookup(context.Background(), user, isin)
	if !errors.Is(err, want) || err == nil && l != fund {
		f.t.Errorf("Lookup(%d, %s) = %+v, %v; want %v", user, isin, l, err, want)
	}
}

// asked fails unless the service was called n times since the last time.
func (f *fixture) asked(what string, n int) {
	f.t.Helper()
	if got := f.c.Calls(); len(got) != n {
		f.t.Errorf("%s: calls %q, want %d", what, got, n)
	}
	f.c.Fake.mu.Lock()
	f.c.Fake.calls = nil
	f.c.Fake.mu.Unlock()
}

func (f *fixture) state(user int64) string {
	f.t.Helper()
	st, err := f.Key(context.Background(), user)
	if err != nil {
		f.t.Fatal(err)
	}
	text := func(s *string) string {
		if s == nil {
			return "-"
		}
		return *s
	}
	return fmt.Sprint(st.Configured, " ", text(st.Outcome), " ", text(st.Day))
}

func (f *fixture) exec(q string, args ...any) {
	f.t.Helper()
	if _, err := f.d.Exec(q, args...); err != nil {
		f.t.Fatal(err)
	}
}

func TestSaveKey(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	if got := f.state(bert); got != "false - -" {
		t.Errorf("before: %s", got)
	}
	for _, bad := range []string{"", " \r\n\t", strings.Repeat("a", 101)} {
		var invalid *apperr.InvalidError
		if err := f.SaveKey(ctx, bert, bad); !errors.As(err, &invalid) {
			t.Errorf("a key of %d characters: %v", len(bad), err)
		}
	}
	f.asked("no key at all", 0)
	// a check that finds nothing says nothing about the key
	for answer, want := range map[error]error{ErrKey: ErrKey, ErrRefused: ErrKey, ErrLimit: ErrLimit, ErrOffline: ErrOffline, ErrNotFound: ErrOffline} {
		f.c.Err = answer
		if err := f.SaveKey(ctx, bert, testKey); !errors.Is(err, want) {
			t.Errorf("SaveKey = %v on %v, want %v", err, answer, want)
		}
		f.asked("a refused key", 1)
	}
	f.c.Err = nil
	found := f.c.Listings[isinA]
	for _, list := range [][]Listing{nil, {fund}} {
		f.c.Listings[isinA] = list
		if err := f.SaveKey(ctx, bert, testKey); !errors.Is(err, ErrOffline) {
			t.Errorf("SaveKey = %v on %v", err, list)
		}
		f.asked("a check without its ISIN", 1)
	}
	f.c.Listings[isinA] = found
	if got := f.state(bert); got != "false - -" {
		t.Errorf("a refused key was stored: %s", got)
	}

	f.c.Err = nil
	f.save(bert, "\r\n "+testKey+" \n")
	if got := f.c.Calls(); !slices.Equal(got, []string{"search IE00B4L5Y983"}) || f.c.keys[len(f.c.keys)-1] != testKey {
		t.Errorf("saving asked %q", got)
	}
	f.asked("saving", 1)
	if got := f.state(bert) + ", " + f.state(partner); got != "true - -, false - -" {
		t.Errorf("after saving: %s", got)
	}
	var sealed []byte
	var row string
	if err := f.d.QueryRow(`SELECT price_key_enc FROM users WHERE id = 1`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if plain, err := f.box.Open(sealed); err != nil || string(plain) != testKey {
		t.Errorf("sealed: %q, %v", plain, err)
	}
	rows, err := f.d.Query(`SELECT * FROM users`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	for rows.Next() {
		vals := make([]any, len(cols))
		for i := range vals {
			vals[i] = new(sql.RawBytes)
		}
		if err := rows.Scan(vals...); err != nil {
			t.Fatal(err)
		}
		for _, v := range vals {
			row += string(*v.(*sql.RawBytes)) + "|"
		}
	}
	if strings.Contains(row, "SLEUTEL") || !strings.Contains(row, "a@example.com") {
		t.Errorf("a column holds the key: %q", row)
	}

	// A refused replacement leaves the key that works.
	f.c.Err = ErrKey
	if err := f.SaveKey(ctx, bert, "SLEUTEL-fout"); !errors.Is(err, ErrKey) {
		t.Fatal(err)
	}
	f.c.Err = nil
	f.lookup(bert, isinB, nil)
	if got := f.c.keys[len(f.c.keys)-1]; got != testKey {
		t.Errorf("looked up with %q", got)
	}
}

// The state is that of the last nightly round, and a new key starts afresh.
func TestKeyStateAndRemoval(t *testing.T) {
	f := newFixture(t)
	round := func() {
		f.exec(`UPDATE users SET price_day = '2026-11-18', price_tries = 3, price_tried_at = '2026-11-18T03:00:00Z', price_outcome = 'key' WHERE id = 1`)
	}
	fresh := func(what string) {
		t.Helper()
		var tries int
		if err := f.d.QueryRow(`SELECT price_tries FROM users WHERE id = 1 AND price_day IS NULL AND price_tried_at IS NULL AND price_outcome IS NULL`).Scan(&tries); err != nil || tries != 0 {
			t.Errorf("%s: %d tries, %v", what, tries, err)
		}
	}
	f.save(bert, testKey)
	round()
	if got := f.state(bert); got != "true key 2026-11-18" {
		t.Errorf("after a round: %s", got)
	}
	f.save(bert, "SLEUTEL-nieuw")
	fresh("a new key")

	f.exec(`INSERT INTO accounts (id, type, source, name, tracking) VALUES (1, 'investment', 'manual', 'X', 'positions')`)
	f.exec(`INSERT INTO positions (id, account_id, isin, code, name) VALUES (1, 1, 'XS0000000009', 'ABCD.AS', 'Fonds')`)
	f.exec(`INSERT INTO prices (position_id, date, price) VALUES (1, '2026-11-17', 1184000)`)
	f.save(partner, testKey)
	round()
	f.lookup(bert, isinB, nil)
	f.asked("so far", 4)
	if err := f.RemoveKey(context.Background(), bert); err != nil {
		t.Fatal(err)
	}
	fresh("no key")
	if got := f.state(bert) + ", " + f.state(partner); got != "false - -, true - -" {
		t.Errorf("after removing: %s", got)
	}
	f.lookup(bert, isinB, ErrNoKey) // also what was asked a moment ago
	if _, err := f.Year(context.Background(), bert, "ABCD.AS"); !errors.Is(err, ErrNoKey) {
		t.Errorf("Year without a key: %v", err)
	}
	f.asked("without a key", 0)
	var keyless, kept int
	if err := f.d.QueryRow(`SELECT (SELECT price_key_enc IS NULL FROM users WHERE id = 1), (SELECT COUNT(*) FROM prices)`).Scan(&keyless, &kept); err != nil || keyless != 1 || kept != 1 {
		t.Errorf("key gone: %d, prices kept: %d, %v", keyless, kept, err)
	}

	// A lost secret.key: only filling in the key again helps.
	other, err := secrets.Load(filepath.Join(t.TempDir(), "other.key"))
	if err != nil {
		t.Fatal(err)
	}
	f.box = other
	if got := f.state(partner); got != "false - -" {
		t.Errorf("a key that cannot be opened: %s", got)
	}
	f.lookup(partner, isinB, ErrNoKey)
}

func TestLookup(t *testing.T) {
	f := newFixture(t)
	f.lookup(bert, isinB, ErrNoKey)
	f.save(bert, testKey)
	f.asked("before", 1)

	var invalid *apperr.InvalidError
	if _, err := f.Lookup(context.Background(), bert, "XS0000000008"); !errors.As(err, &invalid) || invalid.Message != "Dit is geen geldige ISIN. Kijk ze na op je overzicht." {
		t.Errorf("a wrong check digit: %v", err)
	}
	f.asked("a wrong check digit", 0)

	f.lookup(bert, isinB, nil)
	f.now = f.now.Add(59 * time.Minute)
	f.lookup(bert, isinB, nil)
	f.asked("twice within the hour", 1)
	f.now = f.now.Add(time.Minute)
	f.lookup(bert, isinB, nil)
	f.asked("after the hour", 1)

	f.save(partner, "SLEUTEL-partner")
	f.lookup(partner, isinB, nil)
	f.asked("another user", 2)
	if got := f.c.keys[len(f.c.keys)-1]; got != "SLEUTEL-partner" {
		t.Errorf("another user looked up with %q", got)
	}

	// Only this user's answers go with their key.
	f.save(bert, "SLEUTEL-nieuw")
	f.asked("a new key", 1)
	f.lookup(partner, isinB, nil)
	f.asked("the other user", 0)
	f.lookup(bert, isinB, nil)
	f.asked("with the new key", 1)

	// No listing in euro is an answer too; a failure is not.
	f.lookup(bert, isinA, ErrNotFound)
	f.lookup(bert, isinA, ErrNotFound)
	f.asked("no listing", 1)
	f.now = f.now.Add(time.Hour)
	for _, failure := range []error{ErrOffline, ErrKey, ErrLimit} {
		f.c.Err = failure
		f.lookup(bert, isinB, failure)
	}
	f.c.Err = ErrRefused // a search is about no ETF in particular
	f.lookup(bert, isinB, ErrKey)
	f.c.Err = nil
	f.lookup(bert, isinB, nil)
	f.asked("failures", 5)
}

// What a broker calls ABCD:xams is the listing of that ticker on that exchange, and no
// other: in euro, with a real ISIN and a price that is not old.
func TestProposal(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	if _, err := f.Proposal(ctx, bert, "ABCD:xams"); !errors.Is(err, ErrNoKey) {
		t.Errorf("without a key: %v", err)
	}
	f.save(bert, testKey)
	f.asked("saving", 1)
	on := func(code string) Listing {
		return Listing{ISIN: isinB, Code: code, Name: "Fonds " + code, Currency: "EUR", Price: 1184000, Date: "2026-11-08"} // 10 days old
	}
	f.c.Listings["ABCD"] = []Listing{on("ABCDE.AS"), on("ABCD.LSE"), on("ABCD.MI"), on("ABCD.BR"), on("ABCD.XETRA"), on("ABCD.PA"), on("ABCD.AS")}
	for symbol, code := range map[string]string{
		"ABCD:xams": "ABCD.AS", "ABCD:xpar": "ABCD.PA", "ABCD:xetr": "ABCD.XETRA", "ABCD:xbru": "ABCD.BR", "ABCD:xmil": "ABCD.MI",
	} {
		if l, err := f.Proposal(ctx, bert, symbol); err != nil || l != on(code) {
			t.Errorf("%s: %+v, %v", symbol, l, err)
		}
		if calls := f.c.Calls(); !slices.Equal(calls, []string{"search ABCD"}) {
			t.Errorf("%s asked %q", symbol, calls)
		}
		f.asked(symbol, 1)
	}
	f.now = f.now.Add(59 * time.Minute)
	if l, err := f.Proposal(ctx, bert, "ABCD:xams"); err != nil || l != on("ABCD.AS") {
		t.Errorf("again: %+v, %v", l, err)
	}
	f.asked("within the hour", 0)

	// No exchange Saldo knows, or no symbol at all: nothing to ask.
	for _, symbol := range []string{"", "ABCD", "ABCD:", ":xams", "ABCD:xlon", "ABCD:XAMS:x", "AB CD:xams", "AB/CD:xams", "../x:xams", "AB.CD:xams"} {
		if l, err := f.Proposal(ctx, bert, symbol); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %+v, %v", symbol, l, err)
		}
	}
	f.asked("no symbol", 0)

	bad := func(change func(*Listing)) Listing {
		l := on("ABCD.AS")
		change(&l)
		return l
	}
	for what, l := range map[string]Listing{
		"in dollars":      bad(func(l *Listing) { l.Currency = "USD" }),
		"no ISIN":         bad(func(l *Listing) { l.ISIN = "" }),
		"a wrong ISIN":    bad(func(l *Listing) { l.ISIN = "XS0000000008" }),
		"no price":        bad(func(l *Listing) { l.Price, l.Date = 0, "" }),
		"an old price":    bad(func(l *Listing) { l.Date = "2026-11-07" }),
		"elsewhere":       on("ABCD.PA"),
		"another ticker":  on("ABCDE.AS"),
		"not in the list": {},
	} {
		f.c.Listings["ABCD"] = []Listing{l}
		f.save(bert, testKey) // forgets what was looked up
		if got, err := f.Proposal(ctx, bert, "ABCD:xams"); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %+v, %v", what, got, err)
		}
	}
	f.asked("each once, and the key", 16)
	f.c.Err = ErrLimit
	if _, err := f.Proposal(ctx, bert, "ABCD:xpar"); !errors.Is(err, ErrLimit) {
		t.Errorf("past the limit: %v", err)
	}
}

// The form asks while the user types and again on saving.
func TestLookupsAtTheSameMoment(t *testing.T) {
	f := newFixture(t)
	f.save(bert, testKey)
	f.asked("saving", 1)
	f.c.gate = make(chan struct{})

	gone, leave := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() { f.Lookup(gone, bert, isinB) })
	<-f.c.entered
	for range 4 {
		wg.Go(func() { f.lookup(bert, isinB, nil) })
	}
	time.Sleep(20 * time.Millisecond) // the others wait by now; if not, they find the answer
	leave()                           // whoever asked first goes away; the others still get their answer
	close(f.c.gate)
	wg.Wait()
	f.asked("five at once", 1)
}

// An answer that was under way when the key was replaced is not kept.
func TestLookupDuringANewKey(t *testing.T) {
	f := newFixture(t)
	f.save(bert, testKey)
	f.c.gate = make(chan struct{})
	var wg sync.WaitGroup
	wg.Go(func() { f.lookup(bert, isinB, nil) })
	<-f.c.entered
	f.save(bert, "SLEUTEL-nieuw")
	close(f.c.gate)
	wg.Wait()
	f.asked("so far", 3)
	f.lookup(bert, isinB, nil)
	f.asked("with the new key", 1)
}

func TestLookupMemoryIsBounded(t *testing.T) {
	f := newFixture(t)
	f.save(bert, testKey)
	f.save(partner, testKey)
	f.lookup(partner, isinB, nil)
	n := 0
	for i := 0; n < 3*maxAnswers; i++ {
		if isin := fmt.Sprintf("BE%010d", i); ValidISIN(isin) {
			n++
			f.lookup(bert, isin, ErrNotFound)
		}
	}
	if len(f.answers) > maxAnswers+1 {
		t.Errorf("%d answers in memory", len(f.answers))
	}
	f.asked("so far", n+3)
	f.lookup(partner, isinB, nil)
	f.asked("another user's answer stays", 0)
	f.now = f.now.Add(time.Hour)
	f.lookup(bert, isinB, nil)
	if len(f.answers) != 1 {
		t.Errorf("%d answers after the hour, want 1", len(f.answers))
	}
}

// The close of today is no closing price yet.
func TestYear(t *testing.T) {
	f := newFixture(t)
	f.save(bert, testKey)
	f.asked("saving", 1)
	want := []wealth.Close{{Date: "2025-11-19", Price: 1}, {Date: "2026-11-17", Price: 2}}
	f.c.Prices = map[string][]wealth.Close{"ABCD.AS": append([]wealth.Close{{Date: "2025-11-17", Price: 3}}, append(want, wealth.Close{Date: "2026-11-19", Price: 4})...)}
	f.now = time.Date(2026, 11, 18, 23, 30, 0, 0, time.UTC) // already the 19th in Brussels
	got, err := f.Year(context.Background(), bert, "ABCD.AS")
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("Year = %v, %v", got, err)
	}
	if calls := f.c.Calls(); !slices.Equal(calls, []string{"closes ABCD.AS 2025-11-19"}) || f.c.keys[len(f.c.keys)-1] != testKey {
		t.Errorf("asked %q", calls)
	}
	f.c.Err = ErrLimit
	if _, err := f.Year(context.Background(), bert, "ABCD.AS"); !errors.Is(err, ErrLimit) {
		t.Errorf("Year = %v", err)
	}
	f.c.Err = ErrRefused // the key is good, this ETF is not in its plan
	if _, err := f.Year(context.Background(), bert, "ABCD.AS"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Year = %v", err)
	}
}

func TestExchange(t *testing.T) {
	for code, want := range map[string]string{
		"ABCD.AS": "Euronext Amsterdam", "ABCD.XETRA": "Xetra", "ABCD.PA": "Euronext Parijs",
		"ABCD.BR": "Euronext Brussel", "ABCD.MI": "Borsa Italiana", "ABCD.F": "F", "": "",
	} {
		if got := Exchange(code); got != want {
			t.Errorf("Exchange(%q) = %q, want %q", code, got, want)
		}
	}
}

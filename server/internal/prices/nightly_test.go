package prices

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// at is a moment in Brussels in November 2026; the 18th is a Wednesday.
func at(day, hour, minute int) time.Time {
	return time.Date(2026, 11, day, hour, minute, 0, 0, clock.Brussels)
}

// holds puts one piece of an ETF on an account of a user, with one closing price
// (none when newest is ""), and gives the service an answer for it.
func (f *fixture) holds(user, account int64, code, newest string) (position int64) {
	f.t.Helper()
	f.exec(`INSERT OR IGNORE INTO accounts (id, type, source, name, tracking) VALUES (?, 'investment', 'manual', 'X', 'positions')`, account)
	f.exec(`INSERT OR IGNORE INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'manager', 'edit')`, account, user)
	if err := f.d.QueryRow(`INSERT INTO positions (account_id, isin, code, name) VALUES (?1, ?2, ?2, 'Fonds') RETURNING id`, account, code).Scan(&position); err != nil {
		f.t.Fatal(err)
	}
	f.trade(position, "buy")
	if newest != "" {
		f.exec(`INSERT INTO prices (position_id, date, price) VALUES (?, ?, 1)`, position, newest)
	}
	if f.c.Prices == nil {
		f.c.Prices = map[string][]wealth.Close{}
	}
	if f.c.Prices[code] == nil {
		f.c.Prices[code] = []wealth.Close{{Date: "2026-11-17", Price: 2}}
	}
	return position
}

func (f *fixture) trade(position int64, kind string) {
	f.t.Helper()
	f.exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (?, ?, '2026-01-02', 1000000, 1, 0)`, position, kind)
}

// night runs the job and fails unless it asked exactly these codes, in order.
func (f *fixture) night(now time.Time, want ...string) {
	f.t.Helper()
	if err := f.Nightly(context.Background(), now); err != nil {
		f.t.Fatal(err)
	}
	f.askedFor(now.String(), want...)
}

func (f *fixture) askedFor(what string, want ...string) {
	f.t.Helper()
	got := []string{}
	for _, call := range f.c.Calls() {
		got = append(got, strings.Fields(call)[1])
	}
	if !slices.Equal(got, append([]string{}, want...)) {
		f.t.Errorf("%s: asked %q, want %q", what, got, want)
	}
	f.asked(what, len(want)) // forgets them
}

func (f *fixture) says(user int64, want string) {
	f.t.Helper()
	if got := f.state(user); got != want {
		f.t.Errorf("the key says %q, want %q", got, want)
	}
}

func (f *fixture) stored(position int64, want string) {
	f.t.Helper()
	var got sql.NullString
	if err := f.d.QueryRow(`SELECT GROUP_CONCAT(date || ' ' || price, ', ' ORDER BY date) FROM prices WHERE position_id = ?`, position).Scan(&got); err != nil {
		f.t.Fatal(err)
	}
	if got.String != want {
		f.t.Errorf("position %d has %q, want %q", position, got.String, want)
	}
}

// nightly is a service with a key for Bert, whose check is forgotten.
func nightly(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	f.save(bert, testKey)
	f.asked("saving", 1)
	return f
}

func TestNightlyOnceAfterFour(t *testing.T) {
	f := nightly(t)
	f.holds(bert, 1, "A.AS", "2026-11-16")
	f.night(at(18, 3, 59))
	f.says(bert, "true - -")
	f.night(at(18, 4, 0), "A.AS")
	f.says(bert, "true ok 2026-11-18")
	f.night(at(18, 4, 10))
	f.Service = New(f.d, f.box, f.c, func() time.Time { return f.now }, f.Service.log) // a restart
	f.night(at(18, 23, 50))
	f.night(at(19, 0, 30)) // still the night of the 18th
	f.says(bert, "true ok 2026-11-18")
	f.night(at(19, 12, 0), "A.AS") // Saldo was off at four
	f.night(at(21, 4, 0), "A.AS")
	f.night(at(22, 4, 0), "A.AS") // a Sunday: nothing new, and the round went well
	f.says(bert, "true ok 2026-11-22")
	if got := strings.Count(f.log.String(), "\n"); got != 4 {
		t.Errorf("%d lines in the log for 4 rounds: %s", got, f.log)
	}

	// Four o'clock in Brussels, on the nights that the clock changes.
	f.night(time.Date(2027, 3, 28, 1, 59, 0, 0, time.UTC))
	f.night(time.Date(2027, 3, 28, 2, 0, 0, 0, time.UTC), "A.AS")
	f.night(time.Date(2027, 10, 31, 2, 59, 0, 0, time.UTC))
	f.night(time.Date(2027, 10, 31, 3, 0, 0, 0, time.UTC), "A.AS")
}

func TestNightlyAsksEachETFOfAUserOnce(t *testing.T) {
	f := nightly(t)
	f.save(partner, "SLEUTEL-partner")
	f.asked("saving", 1)
	first, second := f.holds(bert, 1, "A.AS", "2026-11-16"), f.holds(bert, 2, "A.AS", "2026-11-13")
	sold := f.holds(bert, 1, "SOLD.AS", "2026-11-16")
	f.trade(sold, "sell")
	f.exec(`UPDATE positions SET code = NULL, isin = NULL WHERE id = ?`, f.holds(bert, 1, "NONE.AS", ""))
	other := f.holds(partner, 3, "A.AS", "2026-11-16")
	f.c.keys = nil
	f.night(at(18, 4, 0), "A.AS", "A.AS")
	if !slices.Equal(f.c.keys, []string{testKey, "SLEUTEL-partner"}) {
		t.Errorf("asked with %q", f.c.keys)
	}
	f.stored(first, "2026-11-16 1, 2026-11-17 2")
	f.stored(second, "2026-11-13 1, 2026-11-17 2")
	f.stored(other, "2026-11-16 1, 2026-11-17 2")
	f.stored(sold, "2026-11-16 1")

	// Without a key nothing is asked, and nothing holds up the other.
	if err := f.RemoveKey(context.Background(), bert); err != nil {
		t.Fatal(err)
	}
	f.night(at(19, 4, 0), "A.AS")
	f.says(bert, "false - -")
}

func TestNightlyTakesTurnsWithinTheLimit(t *testing.T) {
	f := nightly(t)
	var all []string
	for i := range 25 {
		all = append(all, fmt.Sprintf("E%02d.AS", i))
		f.holds(bert, 1, all[i], "2026-11-16")
	}
	f.c.Errs = map[string]error{all[20]: ErrLimit}
	f.night(at(18, 4, 0), all[:21]...)
	f.says(bert, "true limit 2026-11-18")
	f.night(at(18, 5, 0))
	f.c.Errs = nil
	f.night(at(19, 4, 0), append(slices.Clone(all[20:]), all[:20]...)...)
	f.says(bert, "true ok 2026-11-19")
}

func TestNightlyRefusedKeyAndUnknownETF(t *testing.T) {
	f := nightly(t)
	f.save(partner, "SLEUTEL-partner")
	f.asked("saving", 1)
	for _, code := range []string{"A.AS", "B.AS", "C.AS"} {
		f.holds(bert, 1, code, "2026-11-16")
	}
	last := f.holds(partner, 2, "D.AS", "2026-11-16")
	f.c.Errs = map[string]error{"A.AS": ErrNotFound, "B.AS": ErrKey}
	f.night(at(18, 4, 0), "A.AS", "B.AS", "D.AS")
	f.says(bert, "true key 2026-11-18")
	f.says(partner, "true ok 2026-11-18")
	f.stored(last, "2026-11-16 1, 2026-11-17 2")
	f.night(at(18, 5, 0))

	// A new key is used the same night, for what has no answer yet.
	f.c.Errs = map[string]error{"A.AS": ErrNotFound}
	f.save(bert, "SLEUTEL-nieuw")
	f.asked("saving", 1)
	f.night(at(18, 9, 0), "B.AS", "C.AS")
	f.says(bert, "true ok 2026-11-18")

	// Nothing was fetched: then the screen must not say so.
	f.exec(`DELETE FROM positions WHERE code IN ('B.AS', 'C.AS')`)
	f.night(at(19, 4, 0), "A.AS", "D.AS")
	f.says(bert, "true - -")
	f.night(at(19, 5, 0))
}

// An ETF outside the plan of the key: refused every night, it is always the
// oldest, and the others get their price all the same.
func TestNightlyOneETFRefused(t *testing.T) {
	f := nightly(t)
	all := []string{"A.AS", "B.AS", "C.AS", "D.AS"}
	var others []int64
	for _, code := range all {
		if id := f.holds(bert, 1, code, "2026-11-16"); code != "B.AS" {
			others = append(others, id)
		}
	}
	f.c.Errs = map[string]error{"B.AS": ErrRefused}
	f.night(at(18, 4, 0), all...)
	f.says(bert, "true ok 2026-11-18")
	for _, code := range all {
		f.c.Prices[code] = append(f.c.Prices[code], wealth.Close{Date: "2026-11-18", Price: 3})
	}
	f.night(at(19, 4, 0), "B.AS", "A.AS", "C.AS", "D.AS")
	f.says(bert, "true ok 2026-11-19")
	for _, id := range others {
		f.stored(id, "2026-11-16 1, 2026-11-17 2, 2026-11-18 3")
	}

	// The others are done and only the refused one is left: the key is still good.
	f.c.Errs["D.AS"] = ErrOffline
	f.night(at(20, 4, 0), "B.AS", "A.AS", "C.AS", "D.AS")
	f.says(bert, "true offline 2026-11-20")
	f.exec(`DELETE FROM positions WHERE code = 'D.AS'`)
	f.night(at(20, 4, 30), "B.AS")
	f.says(bert, "true ok 2026-11-20")

	// Refused for everything is a refused key. However many: it is an answer, no outage.
	f.holds(bert, 1, "E.AS", "2026-11-16")
	f.c.Err = ErrRefused
	f.night(at(21, 4, 0), "B.AS", "E.AS", "A.AS", "C.AS")
	f.says(bert, "true key 2026-11-21")
	f.night(at(21, 5, 0))
	f.c.Err = nil
	f.save(bert, "SLEUTEL-nieuw")
	f.asked("saving", 1)
	f.night(at(21, 9, 0), "B.AS", "E.AS", "A.AS", "C.AS") // all of them with the new key
}

func TestNightlyTriesAgainWithoutAConnection(t *testing.T) {
	f := nightly(t)
	fourth := f.holds(bert, 1, "D.AS", "2026-11-16")
	for _, code := range []string{"A.AS", "B.AS", "C.AS"} {
		f.holds(bert, 1, code, "2026-11-16")
	}
	f.c.Err = ErrOffline
	f.night(at(18, 4, 0), "A.AS", "B.AS", "C.AS") // three in a row: an outage does not use up the day
	f.says(bert, "true offline 2026-11-18")
	f.exec(`DELETE FROM positions WHERE id = ?`, fourth)
	f.night(at(18, 4, 29))
	f.c.Err, f.c.Errs = nil, map[string]error{"C.AS": ErrOffline} // it went away halfway
	f.night(at(18, 4, 30), "A.AS", "B.AS", "C.AS")
	f.says(bert, "true offline 2026-11-18")
	f.Service = New(f.d, f.box, f.c, func() time.Time { return f.now }, f.Service.log)
	f.night(at(18, 5, 29))
	f.night(at(18, 5, 30), "C.AS") // the others have their answer
	f.night(at(18, 7, 30))
	f.night(at(18, 23, 50))
	f.says(bert, "true offline 2026-11-18")

	// One ETF that never gives an answer is the oldest from now on: it holds up
	// nobody, and it waits for the next night.
	f.night(at(19, 4, 0), "C.AS", "A.AS", "B.AS")
	f.says(bert, "true ok 2026-11-19")
	f.night(at(19, 5, 0))

	f.c.Err = ErrOffline
	f.night(at(20, 4, 0), "C.AS", "A.AS", "B.AS")
	f.c.Err, f.c.Errs = nil, nil
	f.night(at(20, 4, 30), "C.AS", "A.AS", "B.AS")
	f.says(bert, "true ok 2026-11-20")
}

// What stopped an earlier round no longer matters when there is nothing to ask.
func TestNightlyWithNothingToAsk(t *testing.T) {
	f := nightly(t)
	f.night(at(18, 4, 0))
	f.says(bert, "true - -")
	etf := f.holds(bert, 1, "A.AS", "2026-11-16")
	f.c.Err = ErrLimit
	f.night(at(18, 4, 10), "A.AS") // the first purchase
	f.says(bert, "true limit 2026-11-18")
	f.trade(etf, "sell")
	f.night(at(19, 4, 0))
	f.says(bert, "true - -")

	f.c.Err = nil
	f.trade(etf, "buy")
	f.night(at(20, 4, 0), "A.AS")
	f.trade(etf, "sell")
	f.night(at(21, 4, 0))
	f.says(bert, "true ok 2026-11-20") // still true
}

func TestNightlyPrices(t *testing.T) {
	f := nightly(t)
	week := f.holds(bert, 1, "A.AS", "2026-11-17")
	f.exec(`INSERT INTO prices (position_id, date, price) VALUES (?1, '2026-11-12', 5), (?1, '2026-11-13', 6)`, week)
	f.c.Prices["A.AS"] = []wealth.Close{{Date: "2026-11-10", Price: 9}, {Date: "2026-11-12", Price: 7}, {Date: "2026-11-17", Price: 1}, {Date: "2026-11-18", Price: 8}}
	away := f.holds(bert, 1, "B.AS", "2026-10-28")
	f.c.Prices["B.AS"] = []wealth.Close{{Date: "2026-10-27", Price: 3}, {Date: "2026-10-28", Price: 1}, {Date: "2026-10-29", Price: 4}}
	none := f.holds(bert, 1, "C.AS", "")
	f.holds(bert, 1, "D.AS", "2024-01-05") // a free key gives a year
	if err := f.Nightly(context.Background(), at(18, 15, 0)); err != nil {
		t.Fatal(err)
	}
	if got := f.c.Calls(); !slices.Equal(got, []string{"closes C.AS 2025-11-18", "closes D.AS 2025-11-18", "closes B.AS 2026-10-28", "closes A.AS 2026-11-11"}) {
		t.Errorf("asked %q", got)
	}
	// Corrected on the 12th, left out on the 13th; the 18th is today, with the exchange still open.
	f.stored(week, "2026-11-12 7, 2026-11-13 6, 2026-11-17 1")
	f.stored(away, "2026-10-28 1, 2026-10-29 4")
	f.stored(none, "2026-11-17 2")
}

// Whatever the old key still brings, the state belongs to the new one.
func TestNightlyWhileTheKeyChanges(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*fixture) error
		answer error
		says   string
		next   []string
	}{
		"replaced": {func(f *fixture) error { return f.SaveKey(context.Background(), bert, "SLEUTEL-nieuw") }, nil, "true - -", []string{"B.AS"}},
		"refused":  {func(f *fixture) error { return f.SaveKey(context.Background(), bert, "SLEUTEL-nieuw") }, ErrKey, "true - -", []string{"A.AS", "B.AS"}},
		"removed":  {func(f *fixture) error { return f.RemoveKey(context.Background(), bert) }, nil, "false - -", nil},
	} {
		t.Run(name, func(t *testing.T) {
			f := nightly(t)
			etf := f.holds(bert, 1, "A.AS", "2026-11-16")
			f.holds(bert, 1, "B.AS", "2026-11-16")
			f.c.during = func(context.Context, string) error {
				f.c.during = nil
				// would wait for ever on a transaction that is open during the call
				if err := tc.change(f); err != nil {
					t.Error(err)
				}
				return tc.answer
			}
			if err := f.Nightly(context.Background(), at(18, 4, 0)); err != nil {
				t.Fatal(err)
			}
			if got := f.c.Calls(); got[0] != "closes A.AS 2026-11-11" || slices.ContainsFunc(got, func(c string) bool { return strings.Contains(c, "B.AS") }) {
				t.Errorf("asked %q", got)
			}
			f.asked("the round", len(f.c.Calls()))
			f.says(bert, tc.says)
			if tc.answer == nil {
				f.stored(etf, "2026-11-16 1, 2026-11-17 2")
			}
			f.night(at(18, 4, 10), tc.next...)
		})
	}
}

// The purchase is deleted while its price is asked.
func TestNightlyWhileAnETFGoes(t *testing.T) {
	f := nightly(t)
	gone := f.holds(bert, 1, "A.AS", "2026-11-16")
	stays := f.holds(bert, 2, "A.AS", "2026-11-16")
	f.c.during = func(context.Context, string) error {
		f.exec(`DELETE FROM positions WHERE id = ?`, gone)
		return nil
	}
	f.night(at(18, 4, 0), "A.AS")
	f.stored(stays, "2026-11-16 1, 2026-11-17 2")
	f.says(bert, "true ok 2026-11-18")
}

// Saldo stops halfway: what was fetched stays, and the rest comes later.
func TestNightlyStops(t *testing.T) {
	f := nightly(t)
	f.save(partner, "SLEUTEL-partner")
	f.asked("saving", 1)
	done := f.holds(bert, 1, "A.AS", "2026-11-16")
	f.holds(bert, 1, "B.AS", "2026-11-16")
	f.holds(partner, 2, "C.AS", "2026-11-16")
	ctx, stop := context.WithCancel(context.Background())
	f.c.during = func(context.Context, string) error { stop(); return nil }
	if err := f.Nightly(ctx, at(18, 4, 0)); !errors.Is(err, context.Canceled) {
		t.Errorf("Nightly = %v", err)
	}
	f.askedFor("until the stop", "A.AS")
	f.stored(done, "2026-11-16 1, 2026-11-17 2")
	f.says(bert, "true - -")
	f.c.during = nil
	f.night(at(18, 4, 10), "C.AS")
	f.night(at(18, 4, 30), "B.AS")
	f.says(bert, "true ok 2026-11-18")

	// Stopping during the last call says nothing about the connection.
	f.exec(`DELETE FROM positions WHERE code <> 'C.AS'`)
	ctx, stop = context.WithCancel(context.Background())
	f.c.during = func(context.Context, string) error { stop(); return context.Canceled }
	if err := f.Nightly(ctx, at(19, 4, 0)); !errors.Is(err, context.Canceled) {
		t.Errorf("Nightly = %v", err)
	}
	f.says(partner, "true ok 2026-11-18")
}

// Not even an error of the database for one user holds up the next.
func TestNightlyAfterAnError(t *testing.T) {
	f := nightly(t)
	f.save(partner, "SLEUTEL-partner")
	f.asked("saving", 1)
	f.holds(bert, 1, "A.AS", "2026-11-16")
	f.holds(partner, 2, "B.AS", "2026-11-16")
	f.exec(`CREATE TRIGGER broken BEFORE INSERT ON prices WHEN NEW.position_id = 1 BEGIN SELECT RAISE(ABORT, 'broken'); END`)
	if err := f.Nightly(context.Background(), at(18, 4, 0)); err == nil {
		t.Error("the error is gone")
	}
	f.says(bert, "true - -")
	f.says(partner, "true ok 2026-11-18")
}

// A service that is slow for one user costs the others two minutes, not the night.
func TestNightlySlowUser(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := nightly(t)
		f.save(partner, "SLEUTEL-partner")
		f.asked("saving", 1)
		for i := range 25 {
			f.holds(bert, 1, fmt.Sprintf("E%02d.AS", i), "2026-11-16")
		}
		last := f.holds(partner, 2, "A.AS", "2026-11-16")
		f.c.during = func(ctx context.Context, code string) error {
			if code == "A.AS" {
				return nil
			}
			select {
			case <-ctx.Done():
				return ErrOffline
			case <-time.After(callTimeout - time.Second):
				return nil
			}
		}
		start := time.Now()
		if err := f.Nightly(context.Background(), at(18, 4, 0)); err != nil {
			t.Fatal(err)
		}
		if took := time.Since(start); took > 2*time.Minute {
			t.Errorf("took %v", took)
		}
		f.says(bert, "true offline 2026-11-18")
		f.stored(last, "2026-11-16 1, 2026-11-17 2")
	})
}

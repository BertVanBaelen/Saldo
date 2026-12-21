package banklink

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/bank"
)

// recorder is a SyncObserver that counts rounds and checks, when a round
// ends, that no connection claim is held any more.
type recorder struct {
	svc *Service

	mu             sync.Mutex
	started, ended int
	claimed        int    // rounds that ended while a claim was still held
	onEnd          func() // runs at the end of a round, once
	fetchesAtStart []int  // the bank's fetch count when each round started
	bank           *scriptBank
}

func (r *recorder) SyncStarted(context.Context) func() {
	r.mu.Lock()
	r.started++
	r.fetchesAtStart = append(r.fetchesAtStart, r.bank.count())
	r.mu.Unlock()
	return func() {
		r.svc.mu.Lock()
		held := len(r.svc.syncing)
		r.svc.mu.Unlock()
		r.mu.Lock()
		r.ended++
		if held > 0 {
			r.claimed++
		}
		fn := r.onEnd
		r.onEnd = nil
		r.mu.Unlock()
		if fn != nil {
			fn()
		}
	}
}

func (r *recorder) counts() (started, ended, claimed int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.started, r.ended, r.claimed
}

func observed(t *testing.T) (*syncEnv, *recorder) {
	e := newSyncEnv(t)
	r := &recorder{svc: e.svc, bank: e.bank}
	e.svc.Observer = r
	return e, r
}

func TestObserverRounds(t *testing.T) {
	ctx := context.Background()
	check := func(t *testing.T, r *recorder, want int) {
		t.Helper()
		s, e, c := r.counts()
		if s != want || e != want || c != 0 {
			t.Errorf("started %d, ended %d, ended under a claim %d; want %d rounds, none under a claim", s, e, c, want)
		}
	}

	t.Run("nightly with nothing due", func(t *testing.T) {
		e, r := observed(t)
		e.nightly(at(18, 3, 0)) // before 04:00
		e.nightly(at(18, 4, 0))
		e.nightly(at(18, 4, 10)) // synced already: nothing due
		check(t, r, 1)
	})

	t.Run("nightly, one due", func(t *testing.T) {
		e, r := observed(t)
		if n := e.nightly(at(18, 4, 0)); n != 2 {
			t.Fatalf("%d fetches", n)
		}
		check(t, r, 1)
		if len(r.fetchesAtStart) > 0 && r.fetchesAtStart[0] != 0 {
			t.Errorf("the round started after %d fetches, want before the first", r.fetchesAtStart[0])
		}
	})

	t.Run("nightly, two due", func(t *testing.T) {
		e, r := observed(t)
		e.exec(`INSERT INTO provider_connections (id, user_id, provider, aspsp_name, application_id, session_id_enc, status)
			VALUES (2, 1, 'enablebanking', 'Argenta', 'app', ?, 'active')`, e.box.Seal([]byte("sess2")))
		e.nightly(at(18, 4, 0))
		check(t, r, 1)
		if got := e.query(`SELECT COUNT(*) FROM provider_connections WHERE background_attempts = 1`); got != "2" {
			t.Errorf("%s connections synced, want 2", got)
		}
	})

	t.Run("sync now, two connections", func(t *testing.T) {
		e, r := observed(t)
		e.exec(`INSERT INTO provider_connections (id, user_id, provider, aspsp_name, application_id, session_id_enc, status)
			VALUES (2, 1, 'enablebanking', 'Argenta', 'app', ?, 'active')`, e.box.Seal([]byte("sess2")))
		if err := e.svc.Sync(ctx, 1, at(18, 10, 0)); err != nil {
			t.Fatal(err)
		}
		check(t, r, 1)
	})

	t.Run("sync now, no active connection", func(t *testing.T) {
		e, r := observed(t)
		e.exec(`UPDATE provider_connections SET status = 'expired'`)
		if err := e.svc.Sync(ctx, 1, at(18, 10, 0)); err != nil {
			t.Fatal(err)
		}
		check(t, r, 0)
	})

	t.Run("sync connection", func(t *testing.T) {
		e, r := observed(t)
		if err := e.svc.SyncConnection(ctx, 1, at(18, 10, 0)); err != nil {
			t.Fatal(err)
		}
		check(t, r, 1)
	})

	t.Run("a sync that returns an error", func(t *testing.T) {
		for name, run := range map[string]func(e *syncEnv) error{
			"sync now":        func(e *syncEnv) error { return e.svc.Sync(ctx, 1, at(18, 10, 0)) },
			"sync connection": func(e *syncEnv) error { return e.svc.SyncConnection(ctx, 1, at(18, 10, 0)) },
			"nightly":         func(e *syncEnv) error { return e.svc.Nightly(ctx, at(18, 4, 0)) },
		} {
			e, r := observed(t)
			e.exec(`CREATE TRIGGER refuse BEFORE INSERT ON transactions BEGIN SELECT RAISE(ABORT, 'refused'); END`)
			e.bank.set(func(b *scriptBank) { b.txs["a1"] = []bank.Transaction{booked} })
			if err := run(e); err == nil {
				t.Fatalf("%s: the sync must fail", name)
			}
			s, en, c := r.counts()
			if s != 1 || en != 1 || c != 0 {
				t.Errorf("%s: started %d, ended %d, under a claim %d", name, s, en, c)
			}
		}
	})

	t.Run("a sync from inside ended does not deadlock", func(t *testing.T) {
		e, r := observed(t)
		inner := make(chan error, 1)
		r.onEnd = func() { inner <- e.svc.Sync(ctx, 1, at(18, 11, 0)) }
		done := make(chan error, 1)
		go func() { done <- e.svc.Sync(ctx, 1, at(18, 10, 0)) }()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("Sync from inside ended deadlocked")
		}
		if err := <-inner; err != nil {
			t.Fatal(err)
		}
		check(t, r, 2)
	})
}

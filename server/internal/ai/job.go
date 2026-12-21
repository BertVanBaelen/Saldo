package ai

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

const (
	defaultBatch = 20
	// maxFailures calls in a row that fail end a run, so a provider that is down
	// is asked three times (each may take 60 s) and not once per unit.
	maxFailures = 3
	// statusTimeout bounds the status call at the start of a round of syncing.
	statusTimeout = 10 * time.Second
)

// errStatus is all a caller learns of a failing status call: the error of the
// client is dropped, like every error text of the add-on (see client.go).
var errStatus = errors.New("ai: add-on status unavailable")

// Service is the AI step: it asks the add-on for a category per unit of open
// rows and stores the answers. It runs after each round of bank syncing
// (SyncStarted, banklink.SyncObserver), never inside one, and an add-on that
// is off, down or slow costs nothing but a log line.
type Service struct {
	Store *ledger.Store
	C     Classifier
	Log   *slog.Logger     // nil: no log
	Batch int              // most units per batch; 0 means 20
	Ctx   context.Context  // the process lifetime: the pass runs on it; nil: Background
	Now   func() time.Time // the clock of the pass; nil: time.Now

	mu      sync.Mutex
	idle    *sync.Cond // signalled when busy drops to 0
	busy    int        // goroutines that wait for a status or run the pass
	running bool       // a pass runs
	again   bool       // a round ended during the pass: go round once more
	next    Status     // the status of that round
}

// usable reports whether the add-on is on and names its model: the stored
// value is "provider/model", so an empty half is not ready either.
func usable(st Status) bool {
	return st.Enabled && st.Ready && st.Provider != "" && st.Model != ""
}

// Run asks about one batch of the newest units (Store.AIUnits), one at a time:
// the add-on has a daily cap and a 60 s timeout per call. It reads the status
// itself; the pass after a sync is a loop of the same batch.
//
//   - Not enabled or not ready: nothing is asked, nil is returned.
//   - ErrDailyLimit ends the run; the units not asked store nothing and come
//     back tomorrow. That alone is not an error (failures before it are).
//   - Any other failing call stores nothing for its unit (it is asked again at
//     the next run). The error returned holds a count and no text.
//   - The end of ctx (a shutdown) ends the run quietly. A timeout of the client
//     itself is an outage: ctx is still alive then.
//
// What is sent is masked here (Mask), whatever the unit holds. Logs and errors
// hold counts only: never a counterparty, a communication, a key or an error
// text of the add-on.
func (s *Service) Run(ctx context.Context, now time.Time) error {
	st, err := s.C.Status(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return errStatus
	}
	if !usable(st) {
		return nil
	}
	var streak int
	return s.runBatch(ctx, now, st, &streak).err()
}

// batch is the outcome of runBatch.
type batch struct {
	units, saved, failed int
	stopped              string // why the batch ended early: "shutdown", "daily limit", "failures"
	dbErr                error
}

func (b batch) err() error {
	switch {
	case b.stopped == "shutdown":
		return nil
	case b.dbErr != nil:
		return b.dbErr
	case b.failed > 0:
		return fmt.Errorf("ai: %d of %d units failed", b.failed, b.units)
	}
	return nil
}

func (s *Service) log() *slog.Logger {
	if s.Log == nil {
		return slog.New(slog.DiscardHandler)
	}
	return s.Log
}

// runBatch asks about at most Batch units. streak is the count of failed calls
// in a row, carried over from the batch before.
func (s *Service) runBatch(ctx context.Context, now time.Time, st Status, streak *int) (b batch) {
	model := st.Provider + "/" + st.Model
	size := s.Batch
	if size <= 0 {
		size = defaultBatch
	}
	units, err := s.Store.AIUnits(ctx, now, model, size)
	if err != nil {
		if ctx.Err() != nil {
			b.stopped = "shutdown"
		} else {
			b.dbErr = fmt.Errorf("ai: reading units: %w", err)
		}
		return b
	}
	b.units = len(units)
	if len(units) == 0 {
		return b
	}

	var (
		cands        = map[string][]Candidate{} // by direction
		stored, none int                        // answers stored with a category / as "no answer"
	)
	// dbFail ends the batch on a store error, quietly when ctx is what ended it.
	dbFail := func(err error) {
		if ctx.Err() != nil {
			b.stopped = "shutdown"
		} else {
			b.dbErr = fmt.Errorf("ai: saving suggestions: %w", err)
		}
	}
run:
	for _, u := range units {
		c, ok := cands[u.Direction]
		if !ok {
			list, err := s.Store.AICandidates(ctx, u.Direction)
			if err != nil {
				dbFail(err)
				break run
			}
			for _, x := range list {
				c = append(c, Candidate{ID: x.ID, Path: x.Path})
			}
			cands[u.Direction] = c
		}
		// No category of this type: there is nothing to pick, so "no answer"
		// without a call. (Not asking and storing nothing would keep the unit at
		// the head of every batch and starve the other direction.)
		var ans Answer
		if len(c) > 0 {
			ans, err = s.C.Classify(ctx, Req{Counterparty: Mask(u.Counterparty), Communication: Mask(u.Communication), Direction: u.Direction, Candidates: c})
			switch {
			case err == nil:
				*streak = 0
			case ctx.Err() != nil:
				b.stopped = "shutdown"
				break run
			case errors.Is(err, ErrDailyLimit):
				b.stopped = "daily limit"
				break run
			default:
				b.failed++
				if *streak++; *streak >= maxFailures {
					b.stopped = "failures"
					break run
				}
				continue
			}
		}
		// Our check, whatever the client did: an ID that is not a candidate of this unit is no answer.
		if !slices.ContainsFunc(c, func(x Candidate) bool { return x.ID == ans.CategoryID }) {
			ans = Answer{}
		}
		if err := s.Store.SaveAIAnswer(ctx, u, ans.CategoryID, model); err != nil {
			dbFail(err)
			break run
		}
		if ans.CategoryID == 0 {
			none++
		} else {
			stored++
		}
	}
	b.saved = stored + none
	s.log().Info("ai suggestions", "units", len(units), "stored", stored, "none", none, "failed", b.failed, "stopped", b.stopped)
	return b
}

// SyncStarted is the start of a round of bank syncing (banklink.SyncObserver).
// The status is asked at once, in parallel with the bank calls. The ended it
// returns never blocks the sync: it waits in the background for the status
// and, when the add-on is ready, starts a pass (or makes the running pass go
// round once more). Nothing starts once Ctx is done.
func (s *Service) SyncStarted(context.Context) (ended func()) {
	type answer struct {
		st  Status
		err error
	}
	got := make(chan answer, 1)
	s.add()
	go func() {
		defer s.done()
		ctx, cancel := context.WithTimeout(s.ctx(), statusTimeout)
		defer cancel()
		st, err := s.C.Status(ctx)
		if err != nil && s.ctx().Err() == nil {
			// The only trace of why Saldo shows no AI row. The client's errors are
			// fixed phrases ("unreachable", "returned status 401"): no host, secret or body.
			s.log().Warn("ai: add-on status unavailable", "err", err)
		}
		got <- answer{st, err}
	}()
	var once sync.Once
	return func() {
		once.Do(func() {
			s.add()
			go func() {
				defer s.done()
				a := <-got
				if a.err != nil || !usable(a.st) || s.ctx().Err() != nil {
					return
				}
				s.trigger(a.st)
			}()
		})
	}
}

// trigger starts a pass, or, when one runs, makes it go round once more.
func (s *Service) trigger(st Status) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running {
		s.again, s.next = true, st
		return
	}
	s.running = true
	s.busy++
	go s.pass(st)
}

// pass loops batches until nothing is left, then goes round again when a
// round ended meanwhile.
func (s *Service) pass(st Status) {
	for {
		s.drain(st)
		s.mu.Lock()
		if !s.again || s.ctx().Err() != nil {
			s.running, s.again = false, false
			s.mu.Unlock()
			s.done()
			return
		}
		s.again, st = false, s.next
		s.mu.Unlock()
	}
}

// drain runs batches until: no unit is left, the daily limit (quiet, even
// after failures: the limit is the add-on's normal stop and failed units come
// back next time), three failed calls in a row (across batches), a batch that
// stored nothing new, a store error, or the end of Ctx (quiet).
func (s *Service) drain(st Status) {
	ctx := s.ctx()
	var (
		streak, batches, failed int
		reason                  string
		dbErr                   error
	)
	for reason == "" {
		if ctx.Err() != nil {
			reason = "shutdown"
			break
		}
		b := s.runBatch(ctx, s.now(), st, &streak)
		batches++
		failed += b.failed
		switch {
		case b.stopped != "":
			reason = b.stopped
		case b.dbErr != nil:
			reason, dbErr = "store error", b.dbErr
		case b.units == 0:
			reason = "done"
		case b.saved == 0:
			reason = "nothing stored"
		}
	}
	log := s.log()
	switch {
	case reason == "shutdown" || reason == "daily limit":
		log.Info("ai pass", "batches", batches, "failed", failed, "stopped", reason)
	case dbErr != nil:
		log.Warn("ai pass", "batches", batches, "failed", failed, "stopped", reason, "error", dbErr)
	case failed > 0:
		log.Warn("ai pass", "batches", batches, "failed", failed, "stopped", reason)
	default:
		log.Info("ai pass", "batches", batches, "stopped", reason)
	}
}

// Wait blocks until no pass runs and no round waits for its status (tests,
// and the shutdown before the database closes: cancel Ctx first).
func (s *Service) Wait() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.busy > 0 {
		s.cond().Wait()
	}
}

func (s *Service) add() {
	s.mu.Lock()
	s.busy++
	s.mu.Unlock()
}

func (s *Service) done() {
	s.mu.Lock()
	if s.busy--; s.busy == 0 {
		s.cond().Broadcast()
	}
	s.mu.Unlock()
}

// cond is the idle condition; the caller holds mu.
func (s *Service) cond() *sync.Cond {
	if s.idle == nil {
		s.idle = sync.NewCond(&s.mu)
	}
	return s.idle
}

func (s *Service) ctx() context.Context {
	if s.Ctx == nil {
		return context.Background()
	}
	return s.Ctx
}

func (s *Service) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

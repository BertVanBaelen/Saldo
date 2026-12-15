package ai

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

const (
	defaultBatch = 20
	// maxFailures calls in a row that fail end a run, so a provider that is down
	// is asked three times (each may take 60 s) and not once per unit.
	maxFailures = 3
)

// errStatus is all a caller learns of a failing status call: the error of the
// client is dropped, like every error text of the add-on (see client.go).
var errStatus = errors.New("ai: add-on status unavailable")

// Service is the suggestion job: it asks the add-on for a category per unit
// of open rows and stores the answers. It never runs inside a sync, and an
// add-on that is off, down or slow costs nothing but a log line and an error
// that holds a count.
type Service struct {
	Store *ledger.Store
	C     Classifier
	Log   *slog.Logger // nil: no log
	Batch int          // most units per run; 0 means 20
}

// Run asks about the newest units (Store.AIUnits) one at a time: the add-on has
// a daily cap and a 60 s timeout per call. It matches jobs.Func.
//
//   - Not enabled or not ready: nothing is asked, nil is returned.
//   - ErrDailyLimit ends the run; the units not asked store nothing and come
//     back tomorrow. That is not an error.
//   - Any other failing call stores nothing for its unit (it is asked again at
//     the next run). The error returned holds a count and no text.
//   - The end of ctx (a shutdown or the job timeout) ends the run quietly. A
//     timeout of the client itself is an outage: ctx is still alive then.
//
// What is sent is masked here (Mask), whatever the unit holds. Logs and errors
// hold counts only: never a counterparty, a communication, a key or an error
// text of the add-on.
func (s *Service) Run(ctx context.Context, now time.Time) error {
	log := s.Log
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	st, err := s.C.Status(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return errStatus
	}
	if !st.Enabled || !st.Ready {
		return nil
	}
	model := st.Provider + "/" + st.Model
	batch := s.Batch
	if batch <= 0 {
		batch = defaultBatch
	}
	units, err := s.Store.AIUnits(ctx, now, model, batch)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return fmt.Errorf("ai: reading units: %w", err)
	}
	if len(units) == 0 {
		return nil
	}

	var (
		cands          = map[string][]Candidate{} // by direction
		stored, none   int                        // answers stored with a category / as "no answer"
		failed, streak int                        // failed calls, and the failed calls in a row
		stopped        string                     // why the run ended early
		dbErr          error
	)
	// dbFail ends the run on a store error, quietly when ctx is what ended it.
	dbFail := func(err error) {
		if ctx.Err() != nil {
			stopped = "shutdown"
		} else {
			dbErr = fmt.Errorf("ai: saving suggestions: %w", err)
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
				streak = 0
			case ctx.Err() != nil:
				stopped = "shutdown"
				break run
			case errors.Is(err, ErrDailyLimit):
				stopped = "daily limit"
				break run
			default:
				failed++
				if streak++; streak >= maxFailures {
					stopped = "failures"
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
	log.Info("ai suggestions", "units", len(units), "stored", stored, "none", none, "failed", failed, "stopped", stopped)
	switch {
	case stopped == "shutdown":
		return nil
	case dbErr != nil:
		return dbErr
	case failed > 0:
		return fmt.Errorf("ai: %d of %d units failed", failed, len(units))
	}
	return nil
}

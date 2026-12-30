package ai

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// ErrOff means the add-on cannot be asked now: it is off, not ready, or its
// status could not be read.
var ErrOff = errors.New("ai: add-on is off or not ready")

// Ask asks the add-on about one unit now and stores the answer, replacing the
// earlier one: the twin of runBatch for a user who presses the button. It sends
// the same masked text and candidates. ErrOff, ErrDailyLimit, the end of ctx
// during the question and any other error of the client are returned as they are
// and store nothing.
func (s *Service) Ask(ctx context.Context, u ledger.AIUnit) error {
	sctx, cancel := context.WithTimeout(ctx, statusTimeout)
	defer cancel()
	st, err := s.C.Status(sctx)
	if err != nil || !usable(st) {
		return ErrOff
	}
	list, err := s.Store.AICandidates(ctx, u.Direction)
	if err != nil {
		return fmt.Errorf("ai: reading categories: %w", err)
	}
	var ans Answer
	if len(list) > 0 { // nothing to pick from is "no answer" without a call
		cands := make([]Candidate, len(list))
		for i, c := range list {
			cands[i] = Candidate{ID: c.ID, Path: c.Path}
		}
		ans, err = s.C.Classify(ctx, Req{Counterparty: Mask(u.Counterparty), Communication: Mask(u.Communication), Direction: u.Direction, Candidates: cands})
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(cands, func(c Candidate) bool { return c.ID == ans.CategoryID }) {
			ans = Answer{}
		}
	}
	if err := s.Store.SaveAIAnswer(ctx, u, ans.CategoryID, st.Provider+"/"+st.Model); err != nil {
		return fmt.Errorf("ai: saving suggestion: %w", err)
	}
	return nil
}

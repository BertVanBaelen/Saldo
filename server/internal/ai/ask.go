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
// earlier one: the twin of runBatch for a user who presses the button. An error
// of Pick is returned as it is and stores nothing.
func (s *Service) Ask(ctx context.Context, u ledger.AIUnit) error {
	category, model, err := s.Pick(ctx, u)
	if err != nil {
		return err
	}
	if err := s.Store.SaveAIAnswer(ctx, u, category, model); err != nil {
		return fmt.Errorf("ai: saving suggestion: %w", err)
	}
	return nil
}

// Pick is the question of Ask without the store: the category the add-on picked
// (0: none) and the provider/model that did. It sends the same masked text and
// candidates as runBatch. ErrOff, ErrDailyLimit, the end of ctx during the
// question and any other error of the client are returned as they are.
func (s *Service) Pick(ctx context.Context, u ledger.AIUnit) (category int64, model string, err error) {
	sctx, cancel := context.WithTimeout(ctx, statusTimeout)
	defer cancel()
	st, err := s.C.Status(sctx)
	if err != nil || !usable(st) {
		return 0, "", ErrOff
	}
	list, err := s.Store.AICandidates(ctx, u.Direction)
	if err != nil {
		return 0, "", fmt.Errorf("ai: reading categories: %w", err)
	}
	var ans Answer
	if len(list) > 0 { // nothing to pick from is "no answer" without a call
		cands := make([]Candidate, len(list))
		for i, c := range list {
			cands[i] = Candidate{ID: c.ID, Path: c.Path}
		}
		ans, err = s.C.Classify(ctx, Req{Counterparty: Mask(u.Counterparty), Communication: Mask(u.Communication), Direction: u.Direction, Candidates: cands})
		if err != nil {
			return 0, "", err
		}
		if !slices.ContainsFunc(cands, func(c Candidate) bool { return c.ID == ans.CategoryID }) {
			ans = Answer{}
		}
	}
	return ans.CategoryID, st.Provider + "/" + st.Model, nil
}

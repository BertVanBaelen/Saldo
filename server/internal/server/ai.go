package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// aiStatusTimeout is how long GET /api/ai/status waits for the add-on.
const aiStatusTimeout = 3 * time.Second

// aiAskTimeout is how long a question of a user may take: under the 60 s
// WriteTimeout of cmd/saldo/main.go, so a slow provider still gets an answer
// written. A variable for the tests.
var aiAskTimeout = 45 * time.Second

// GET /api/ai/status (1.4, docs/api.md "AI status"): whether the home-ai
// add-on is on and which provider makes the suggestions. Every signed-in user
// may ask; nothing in it is personal. No add-on, a failing one and a slow one
// all answer {"enabled":false}: the status line is the only thing that notices.
func (s *Server) getAIStatus(w http.ResponseWriter, r *http.Request) {
	off := map[string]any{"enabled": false}
	if s.opts.AI == nil {
		writeJSON(w, http.StatusOK, off)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), aiStatusTimeout)
	defer cancel()
	st, err := s.opts.AI.Status(ctx)
	if err != nil || !st.Enabled {
		writeJSON(w, http.StatusOK, off)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// GET /api/transactions/{id}/ai (1.4.3, docs/api.md): what is stored for the
// question this row would ask. It asks nobody.
func (s *Server) getTransactionAI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgTxNotFound)
	if !ok {
		return
	}
	u, err := s.store.AIUnitOf(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	s.writeAIState(w, r, u)
}

// POST /api/transactions/{id}/ai (1.4.3): asks the add-on about the row now and
// answers the new state. It takes no body; an empty JSON object is allowed.
func (s *Server) postTransactionAI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgTxNotFound)
	if !ok {
		return
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &struct{}{}); err != nil {
			s.fail(w, r, err, msgTxNotFound)
			return
		}
	}
	u, err := s.store.AIUnitOf(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	if s.opts.AI == nil {
		s.aiAskFailed(w, r, ai.ErrOff)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), aiAskTimeout)
	defer cancel()
	if err := (&ai.Service{Store: s.store, C: s.opts.AI}).Ask(ctx, u); err != nil {
		s.aiAskFailed(w, r, err)
		return
	}
	s.writeAIState(w, r, u)
}

func (s *Server) writeAIState(w http.ResponseWriter, r *http.Request, u ledger.AIUnit) {
	st, err := s.store.AIStateOf(r.Context(), viewerOf(r), u)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// aiAskFailed answers a question that got no answer. The errors of the client
// are fixed phrases, so the one that is logged names nobody.
func (s *Server) aiAskFailed(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case r.Context().Err() != nil: // the user left: nobody reads an answer
	case errors.Is(err, ai.ErrOff):
		writeError(w, http.StatusConflict, "ai_off", "AI staat uit of is nu niet klaar.")
	case errors.Is(err, ai.ErrDailyLimit):
		writeError(w, http.StatusTooManyRequests, "ai_limit", "De daglimiet van AI is bereikt. Probeer het morgen opnieuw.")
	default:
		s.log.WarnContext(r.Context(), "ai: ask failed", "err", err)
		writeError(w, http.StatusBadGateway, "ai_unavailable", "AI antwoordt nu niet. Probeer het later opnieuw.")
	}
}

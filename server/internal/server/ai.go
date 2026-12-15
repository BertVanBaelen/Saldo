package server

import (
	"context"
	"net/http"
	"time"
)

// aiStatusTimeout is how long GET /api/ai/status waits for the add-on.
const aiStatusTimeout = 3 * time.Second

// GET /api/ai/status (1.4, docs/api.md "AI status"): whether the saldo-ai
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

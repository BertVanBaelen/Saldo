package server

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Manual accounts, their balances, and removing a bank link (phase 0.3-4).

// removeWait bounds how long removing a link waits for a running sync of it; a var for the tests.
var removeWait = 30 * time.Second

func (s *Server) postAccount(w http.ResponseWriter, r *http.Request) {
	var body ledger.NewAccount
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	a, err := s.store.CreateAccount(r.Context(), viewerOf(r), body, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) putBalance(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	var body struct {
		Balance *int64 `json:"balance"`
		OwnIn   *int64 `json:"ownIn"` // null or absent (an app of before 2.0) is unknown
		Date    string `json:"date"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if body.Balance == nil {
		writeError(w, http.StatusBadRequest, "invalid", "Vul het saldo in.")
		return
	}
	a, err := s.store.SetBalance(r.Context(), viewerOf(r), id, *body.Balance, body.OwnIn, body.Date, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusOK, a)
}

// patchMember sets a member's permission; only the account's manager may.
func (s *Server) patchMember(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	user, err := strconv.ParseInt(r.PathValue("userId"), 10, 64)
	if err != nil || user <= 0 {
		writeError(w, http.StatusNotFound, "not_found", msgMemberNotFound)
		return
	}
	var body struct {
		Permission string `json:"permission"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgMemberNotFound)
		return
	}
	viewer := viewerOf(r)
	a, err := s.store.SetPermission(r.Context(), viewer, id, user, body.Permission, s.now())
	if err != nil {
		s.fail(w, r, err, msgMemberNotFound)
		return
	}
	s.audit(r, auth.EventMemberPermission, viewer, fmt.Sprintf("account=%d user=%d permission=%s", id, user, body.Permission))
	writeJSON(w, http.StatusOK, a)
}

func (s *Server) listBalances(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	list, err := s.store.Balances(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) listIncomingTransfers(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	list, err := s.store.IncomingTransfers(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) deleteAccount(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	viewer := viewerOf(r)
	if err := s.store.DeleteAccount(r.Context(), viewer, id, r.URL.Query().Get("confirm"), s.now()); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	s.audit(r, auth.EventAccountDeleted, viewer, "account="+strconv.FormatInt(id, 10))
	w.WriteHeader(http.StatusNoContent)
}

// postLeave takes the viewer off a shared account (0.6-1c).
func (s *Server) postLeave(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	viewer := viewerOf(r)
	h, err := s.store.Leave(r.Context(), viewer, id, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	detail := "account=" + strconv.FormatInt(id, 10)
	if h != nil {
		detail += " manager=" + strconv.FormatInt(h.UserID, 10)
	}
	s.audit(r, auth.EventAccountLeft, viewer, detail)
	writeJSON(w, http.StatusOK, map[string]any{"handedOverTo": h})
}

// deleteConnection removes the viewer's bank link (analysis 4.8). history is
// required, so deleting is never a default.
func (s *Server) deleteConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgConnectionNotFound)
	if !ok {
		return
	}
	history := r.URL.Query().Get("history")
	if history != "keep" && history != "delete" {
		writeError(w, http.StatusBadRequest, "invalid", "Kies of je de geschiedenis bewaart of verwijdert.")
		return
	}
	viewer := viewerOf(r)
	// Another user's link is 404 at once: waiting for its sync would tell it exists.
	if err := s.store.OwnConnection(r.Context(), viewer, id); err != nil {
		s.fail(w, r, err, msgConnectionNotFound)
		return
	}
	var removed ledger.Removed
	ran := false
	remove := func() error {
		ran = true
		var err error
		removed, err = s.store.RemoveConnection(r.Context(), viewer, id, history == "delete")
		return err
	}
	var err error
	if s.opts.Bank != nil {
		// No sync of this link may write while its accounts go. The wait is bounded so the answer
		// arrives well before the write deadline and the proxy's timeout; remove keeps r.Context().
		wait, cancel := context.WithTimeout(r.Context(), removeWait)
		defer cancel()
		err = s.opts.Bank.Exclusive(wait, id, remove)
		if err != nil && !ran {
			writeError(w, http.StatusServiceUnavailable, "unavailable", "Er loopt nog een synchronisatie. Probeer het over een minuut opnieuw.")
			return
		}
	} else {
		err = remove()
	}
	if err != nil {
		s.fail(w, r, err, msgConnectionNotFound)
		return
	}
	s.audit(r, auth.EventBankLinkRemoved, viewer, fmt.Sprintf("connection=%d history=%s deleted=%d kept=%d",
		id, history, len(removed.Deleted), len(removed.Kept)))
	writeJSON(w, http.StatusOK, removed)
}

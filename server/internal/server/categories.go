package server

import (
	"net/http"
	"strconv"

	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// The category tree (phase 0.4-1) and rules (phase 0.4-2).

const (
	msgCategoryNotFound = "Categorie niet gevonden."
	msgRuleNotFound     = "Regel niet gevonden."
)

func (s *Server) listCategories(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.Categories(r.Context(), viewerOf(r))
	if err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) postCategory(w http.ResponseWriter, r *http.Request) {
	var body ledger.CategoryInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	c, err := s.store.CreateCategory(r.Context(), viewerOf(r), body)
	if err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	writeJSON(w, http.StatusCreated, c)
}

func (s *Server) patchCategory(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgCategoryNotFound)
	if !ok {
		return
	}
	var body ledger.CategoryInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	viewer := viewerOf(r)
	c, err := s.store.UpdateCategory(r.Context(), viewer, id, body)
	if err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	// Ids only (0.9.2-8); a rename, colour or icon is not an event.
	detail := "category=" + strconv.FormatInt(id, 10)
	switch {
	case body.Archived.Set && body.Archived.V:
		s.audit(r, auth.EventCategoryArchived, viewer, detail)
	case body.Archived.Set:
		s.audit(r, auth.EventCategoryUnarchived, viewer, detail)
	}
	if body.ParentID.Set {
		parent := "none"
		if !body.ParentID.Null {
			parent = strconv.FormatInt(body.ParentID.V, 10)
		}
		s.audit(r, auth.EventCategoryMoved, viewer, detail+" parent="+parent)
	}
	writeJSON(w, http.StatusOK, c)
}

// putCategoriesOrder saves the order of one set of siblings (0.9.2-8); not
// audit-logged, an order is not an event.
func (s *Server) putCategoriesOrder(w http.ResponseWriter, r *http.Request) {
	var body ledger.CategoryOrder
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	list, err := s.store.ReorderCategories(r.Context(), viewerOf(r), body)
	if err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// deleteCategory removes a category for everyone; moveTo is required, so
// where the transactions go is never a default.
func (s *Server) deleteCategory(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgCategoryNotFound)
	if !ok {
		return
	}
	moveTo := r.URL.Query().Get("moveTo")
	var target int64
	if moveTo != "none" {
		var err error
		if target, err = strconv.ParseInt(moveTo, 10, 64); err != nil || target <= 0 {
			writeError(w, http.StatusBadRequest, "invalid", "Kies waar de transacties naartoe gaan.")
			return
		}
	}
	viewer := viewerOf(r)
	if _, err := s.store.RemoveCategory(r.Context(), viewer, id, target, s.now()); err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	s.audit(r, auth.EventCategoryRemoved, viewer, "category="+strconv.FormatInt(id, 10)+" moveTo="+moveTo)
	w.WriteHeader(http.StatusNoContent)
}

// postCategoryMerge merges a category into another for everyone (0.9.2-7) and
// answers the target with the viewer's own count.
func (s *Server) postCategoryMerge(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgCategoryNotFound)
	if !ok {
		return
	}
	var body struct {
		Into int64 `json:"into"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	viewer := viewerOf(r)
	c, _, err := s.store.MergeCategory(r.Context(), viewer, id, body.Into, s.now())
	if err != nil {
		s.fail(w, r, err, msgCategoryNotFound)
		return
	}
	s.audit(r, auth.EventCategoryMerged, viewer, "category="+strconv.FormatInt(id, 10)+" into="+strconv.FormatInt(body.Into, 10))
	writeJSON(w, http.StatusOK, c)
}

// listRules lists the viewer's rules; ?applied=1 adds how often each applied.
func (s *Server) listRules(w http.ResponseWriter, r *http.Request) {
	rules := s.store.Rules
	if r.URL.Query().Get("applied") == "1" {
		rules = s.store.RulesApplied
	}
	list, err := rules(r.Context(), viewerOf(r))
	if err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) postRule(w http.ResponseWriter, r *http.Request) {
	var body ledger.RuleInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	v, err := s.store.CreateRule(r.Context(), viewerOf(r), body)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusCreated, v)
}

func (s *Server) patchRule(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgRuleNotFound)
	if !ok {
		return
	}
	var body ledger.RuleInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	v, err := s.store.UpdateRule(r.Context(), viewerOf(r), id, body)
	if err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func (s *Server) deleteRule(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgRuleNotFound)
	if !ok {
		return
	}
	if err := s.store.DeleteRule(r.Context(), viewerOf(r), id); err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) applyRules(w http.ResponseWriter, r *http.Request) {
	n, err := s.store.ApplyRules(r.Context(), viewerOf(r))
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"updated": n})
}

// postRulePreview is the live preview of a draft rule; it writes nothing.
func (s *Server) postRulePreview(w http.ResponseWriter, r *http.Request) {
	var body ledger.RulePreviewInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	v, err := s.store.PreviewRule(r.Context(), viewerOf(r), body)
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// postRuleApply runs one rule; like POST /api/rules/apply it takes no body.
func (s *Server) postRuleApply(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgRuleNotFound)
	if !ok {
		return
	}
	n, skipped, err := s.store.ApplyRule(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"updated": n, "skipped": skipped})
}

func (s *Server) putRulesOrder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	list, err := s.store.ReorderRules(r.Context(), viewerOf(r), body.IDs)
	if err != nil {
		s.fail(w, r, err, msgRuleNotFound)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// Suggestions (phase 0.4-4).

const msgSuggestionGone = "Deze suggestie bestaat niet meer."

func (s *Server) listSuggestions(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.Suggestions(r.Context(), viewerOf(r))
	if err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) postSuggestionConfirm(w http.ResponseWriter, r *http.Request) {
	if res, ok := s.decideSuggestion(w, r, "confirmed"); ok {
		writeJSON(w, http.StatusOK, res)
	}
}

func (s *Server) postSuggestionDismiss(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.decideSuggestion(w, r, "dismissed"); ok {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) getBackfill(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.BackfillPreview(r.Context(), viewerOf(r))
	if err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) postBackfill(w http.ResponseWriter, r *http.Request) {
	var body ledger.BackfillInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return
	}
	res, err := s.store.Backfill(r.Context(), viewerOf(r), body)
	if err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) decideSuggestion(w http.ResponseWriter, r *http.Request, state string) (ledger.SuggestionResult, bool) {
	var body ledger.SuggestionInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return ledger.SuggestionResult{}, false
	}
	res, err := s.store.DecideSuggestion(r.Context(), viewerOf(r), body, state)
	if err != nil {
		s.fail(w, r, err, msgSuggestionGone)
		return res, false
	}
	return res, true
}

package ledger

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
)

// Suggestions (phase 0.4-4, docs/api.md "Suggestions"): computed on read
// from the viewer's own rows by categorise.Suggest; the viewer's decisions
// are stored in category_suggestions (user_id = the viewer).

// SuggestionInput is the body of POST /api/suggestions/confirm and /dismiss.
// CreateRule (confirm only, default false) asks for the viewer's rule for the
// counterparty as well; dismiss and the backfill ignore it.
type SuggestionInput struct {
	CounterpartyKey string `json:"counterpartyKey"`
	CategoryID      int64  `json:"categoryId"`
	CreateRule      bool   `json:"createRule"`
}

const (
	noSplit = `NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = t.id)`
	// newest sorts a group's newest row (booking date, then id) last.
	newest = `MAX(t.booking_date || printf('%020d', t.id))`
)

// Suggestions are the suggestions offered to the viewer; nothing is written.
func (s *Store) Suggestions(ctx context.Context, viewer int64) ([]categorise.Suggestion, error) {
	return suggestions(ctx, s.db, viewer)
}

// suggestions are every suggestion offered to the viewer: the frequency ones,
// then the AI ones that offer another category than those do (aiSuggestions).
func suggestions(ctx context.Context, q categorise.DB, viewer int64) ([]categorise.Suggestion, error) {
	list, err := frequencySuggestions(ctx, q, viewer)
	if err != nil {
		return nil, err
	}
	ai, err := aiSuggestions(ctx, q, viewer, list)
	return append(list, ai...), err
}

// frequencySuggestions trains on the viewer's manual and imported choices on every
// account they hold, and offers them for the rows without a category on the
// accounts they may edit.
func frequencySuggestions(ctx context.Context, q categorise.DB, viewer int64) ([]categorise.Suggestion, error) {
	training, err := groups(ctx, q, `SELECT t.counterparty_name, t.category_id, COUNT(*), `+newest+`
		FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?
		JOIN categories c ON c.id = t.category_id
		WHERE t.category_origin IN ('manual', 'import') AND `+noSplit+`
		GROUP BY t.counterparty_name, t.category_id`, viewer)
	if err != nil {
		return nil, err
	}
	open, err := groups(ctx, q, `SELECT t.counterparty_name, 0, COUNT(*), `+newest+`
		FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ? AND me.permission = 'edit'
		WHERE t.category_id IS NULL AND `+noSplit+`
		GROUP BY t.counterparty_name`, viewer)
	if err != nil {
		return nil, err
	}
	rows, err := q.QueryContext(ctx, `SELECT counterparty_key, category_id FROM category_suggestions
		WHERE user_id = ? AND state IN ('confirmed', 'dismissed')`, viewer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type decision struct {
		key      string
		category int64
	}
	decided := map[decision]bool{}
	for rows.Next() {
		var d decision
		if err := rows.Scan(&d.key, &d.category); err != nil {
			return nil, err
		}
		decided[d] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	archived := map[int64]bool{}
	if err := eachID(ctx, q, `SELECT id FROM categories WHERE archived_at IS NOT NULL`, func(id int64) { archived[id] = true }); err != nil {
		return nil, err
	}
	// An archived category is never offered (0.9.2-6); its rows still train, so a counterparty it holds gets no other guess.
	list := slices.DeleteFunc(categorise.Suggest(training, open, func(k string, c int64) bool { return decided[decision{k, c}] }),
		func(sg categorise.Suggestion) bool { return archived[sg.CategoryID] })
	for i := range list {
		list[i].Source = "frequency"
	}
	return list, nil
}

func eachID(ctx context.Context, q categorise.DB, query string, f func(int64)) error {
	rows, err := q.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return err
		}
		f(id)
	}
	return rows.Err()
}

func groups(ctx context.Context, q categorise.DB, query string, viewer int64) ([]categorise.Group, error) {
	rows, err := q.QueryContext(ctx, query, viewer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []categorise.Group
	for rows.Next() {
		var g categorise.Group
		if err := rows.Scan(&g.Counterparty, &g.CategoryID, &g.Rows, &g.Newest); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// SuggestionResult is the answer of POST /api/suggestions/confirm: the rows
// categorised and the rule for the counterparty, nil when there is none to
// report: no rule was asked (SuggestionInput.CreateRule), a repeated request
// or a name that rule text cannot hold.
type SuggestionResult struct {
	Updated int             `json:"updated"`
	Rule    *SuggestionRule `json:"rule"`
}

// SuggestionRule is the viewer's user rule for a confirmed counterparty:
// created now, reused (neither flag), or Conflict: another category, left as it is.
type SuggestionRule struct {
	ID       int64 `json:"id"`
	Created  bool  `json:"created"`
	Conflict bool  `json:"conflict"`
}

// DecideSuggestion handles the viewer's decision on an offered suggestion,
// state "confirmed" or "dismissed", in one database transaction. Confirming
// first gives its open rows on the accounts the viewer may edit (of its
// direction only, for an AI item) the category
// (categorise.Confirm). Only with in.CreateRule it then makes sure the viewer
// has a user rule for the counterparty (confirmRule) and stores the decision
// "confirmed"; without a rule it stores nothing, so the counterparty is offered
// again for a later row (and a repeated confirm is apperr.ErrNotFound).
// Dismissing stores "dismissed". A suggestion that is not offered is
// apperr.ErrNotFound, unless the same decision is stored already (a repeated
// request changes nothing).
func (s *Store) DecideSuggestion(ctx context.Context, viewer int64, in SuggestionInput, state string) (SuggestionResult, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SuggestionResult{}, err
	}
	defer tx.Rollback()
	list, err := suggestions(ctx, tx, viewer)
	if err != nil {
		return SuggestionResult{}, err
	}
	var found *categorise.Suggestion
	for i := range list {
		if list[i].CounterpartyKey == in.CounterpartyKey && list[i].CategoryID == in.CategoryID {
			found = &list[i]
		}
	}
	if found == nil {
		var stored string
		err := tx.QueryRowContext(ctx, `SELECT state FROM category_suggestions WHERE user_id = ? AND counterparty_key = ? AND category_id = ?`,
			viewer, in.CounterpartyKey, in.CategoryID).Scan(&stored)
		switch {
		case err == nil && stored == state:
			return SuggestionResult{}, nil
		case err != nil && !errors.Is(err, sql.ErrNoRows):
			return SuggestionResult{}, err
		}
		return SuggestionResult{}, apperr.ErrNotFound
	}
	var out SuggestionResult
	if state == "confirmed" {
		accounts, err := editableAccounts(ctx, tx, viewer)
		if err != nil {
			return SuggestionResult{}, err
		}
		if out.Updated, err = categorise.Confirm(ctx, tx, accounts, found.CounterpartyKey, found.CategoryID, found.Direction); err != nil {
			return SuggestionResult{}, err
		}
		if !in.CreateRule {
			return out, tx.Commit() // no decision either: it would hide the counterparty from every later row
		}
		if out.Rule, err = confirmRule(ctx, tx, viewer, *found); err != nil {
			return SuggestionResult{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence, times_seen, state)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (user_id, counterparty_key, category_id) WHERE user_id IS NOT NULL DO UPDATE SET
		    confidence = excluded.confidence, times_seen = excluded.times_seen, state = excluded.state,
		    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
		viewer, found.CounterpartyKey, found.CategoryID, found.Confidence, found.Seen, state); err != nil {
		return SuggestionResult{}, err
	}
	return out, tx.Commit()
}

// confirmRule makes sure the viewer has a user rule "counterparty is equal
// to" for a confirmed suggestion: an equivalent one (the first user rule whose
// only condition is that counterparty) is reused, and when its category is
// another one it is left as it is and reported as a conflict. The rule is not
// run: the confirm categorised the rows that waited. nil: a name that rule
// text cannot hold, no rule.
func confirmRule(ctx context.Context, tx *sql.Tx, viewer int64, found categorise.Suggestion) (*SuggestionRule, error) {
	cp := ruleCounterparty(found.Counterparty)
	if categorise.Normalise(cp) != found.CounterpartyKey {
		return nil, nil
	}
	r, existing, err := counterpartyRule(ctx, tx, categorise.Rule{UserID: viewer, Counterparty: cp}, true)
	if err != nil {
		return nil, err
	}
	if !existing {
		if r, err = createRule(ctx, tx, viewer, RuleInput{Counterparty: Opt[string]{Set: true, V: cp},
			CounterpartyExact: Opt[bool]{Set: true, V: true}, CategoryID: Opt[int64]{Set: true, V: found.CategoryID}}); err != nil {
			return nil, err
		}
	}
	return &SuggestionRule{ID: r.ID, Created: !existing, Conflict: r.CategoryID != found.CategoryID}, nil
}

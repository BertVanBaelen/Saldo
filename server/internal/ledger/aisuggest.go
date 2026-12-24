package ledger

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
)

// AI suggestions (the home-ai add-on; the Saldo side is described in docs/architecture.md, the add-on's contract in docs/contract-v1.md of the home-ai repository):
// the job asks the add-on about units and stores one answer per unit in
// ai_suggestions, user- and account-free. Since 1.4.3 an editor may also have it
// asked about one row (AIUnitOf, ai.Service.Ask), and the detail of that row
// says what is stored (AIStateOf).

// AIUnit is what the add-on is asked about: a normalised counterparty key and
// a direction ("in" or "out", the sign of the amount), with the newest open
// row's counterparty name and communication as context.
type AIUnit struct{ Key, Direction, Counterparty, Communication string }

// AICandidate is a category the add-on may answer: Path is "Top > Sub" for a
// subcategory, the name for a top category.
type AICandidate struct {
	ID   int64
	Path string
}

const timeFormat = "2006-01-02T15:04:05Z"

// validAnswer is true for a stored answer whose category is live and of the type of its direction.
const validAnswer = `EXISTS (SELECT 1 FROM categories c WHERE c.id = a.category_id AND c.archived_at IS NULL
	AND c.type = CASE a.direction WHEN 'in' THEN 'income' ELSE 'expense' END)`

// AIUnits are the units to ask the add-on about, newest first, at most limit:
// open rows (no category, no split part) booked in the 90 days before now,
// except own-account transfers and rows without a counterparty name (a unit
// with key "" would be every nameless row).
// A unit is skipped when any account holder is offered a frequency suggestion
// for its key or anybody confirmed or dismissed one, and when it has an answer
// of this model, or a "no answer" of this model younger than 30 days. An answer
// whose category is archived or of the other type counts as "no answer".
func (s *Store) AIUnits(ctx context.Context, now time.Time, model string, limit int) ([]AIUnit, error) {
	own, err := ownIBANs(ctx, s.db)
	if err != nil {
		return nil, err
	}
	skip := map[string]bool{} // key, or key + "\x00" + direction
	if err := eachString(ctx, s.db, `SELECT counterparty_key FROM category_suggestions WHERE state IN ('confirmed', 'dismissed')`,
		func(v ...string) { skip[v[0]] = true }); err != nil {
		return nil, err
	}
	var holders []int64
	if err := eachID(ctx, s.db, `SELECT DISTINCT user_id FROM account_access`, func(id int64) { holders = append(holders, id) }); err != nil {
		return nil, err
	}
	for _, h := range holders {
		list, err := frequencySuggestions(ctx, s.db, h)
		if err != nil {
			return nil, err
		}
		for _, sg := range list {
			skip[sg.CounterpartyKey] = true
		}
	}
	if err := eachString(ctx, s.db, `SELECT counterparty_key, direction FROM ai_suggestions a
		WHERE model = ? AND (`+validAnswer+` OR created_at > ?)`, func(v ...string) { skip[v[0]+"\x00"+v[1]] = true },
		model, now.AddDate(0, 0, -30).UTC().Format(timeFormat)); err != nil {
		return nil, err
	}

	var out []AIUnit
	seen := map[string]bool{}
	err = eachString(ctx, s.db, `SELECT t.counterparty_name, t.communication, COALESCE(t.counterparty_iban, ''),
		    CASE WHEN t.amount < 0 THEN 'out' ELSE 'in' END
		FROM transactions t
		WHERE t.category_id IS NULL AND `+noSplit+` AND t.amount <> 0 AND t.booking_date >= ?
		  AND t.counterparty_name <> ''
		ORDER BY t.booking_date DESC, t.id DESC`, func(v ...string) {
		u := AIUnit{Key: categorise.Normalise(v[0]), Direction: v[3], Counterparty: v[0], Communication: v[1]}
		id := u.Key + "\x00" + u.Direction
		if len(out) >= limit || u.Key == "" || own[NormalizeIBAN(v[2])] || seen[id] || skip[u.Key] || skip[id] {
			return
		}
		seen[id] = true
		out = append(out, u)
	}, now.AddDate(0, 0, -90).Format("2006-01-02"))
	return out, err
}

// ownIBANs are the normalised IBANs of every account in Saldo: a row to or from
// one is a transfer, never a question for the add-on.
func ownIBANs(ctx context.Context, q categorise.DB) (map[string]bool, error) {
	own := map[string]bool{}
	err := eachString(ctx, q, `SELECT iban FROM accounts WHERE iban IS NOT NULL`, func(v ...string) { own[NormalizeIBAN(v[0])] = true })
	delete(own, "")
	return own, err
}

// AIUnitOf is the question about one row, for a viewer who may edit it
// (ErrNotFound for a hidden row, ErrForbidden for a read-only one). A row AIUnits
// would never ask about (categorised, split, amount 0, no counterparty name, an
// own-account transfer) is invalid; its age, a frequency suggestion and an
// earlier answer do not matter here, because the user asked.
func (s *Store) AIUnitOf(ctx context.Context, viewer, id int64) (AIUnit, error) {
	t, err := editable(ctx, s.db, viewer, id)
	if err != nil {
		return AIUnit{}, err
	}
	u := AIUnit{Key: categorise.Normalise(t.counterparty), Direction: "in", Counterparty: t.counterparty}
	if t.amount < 0 {
		u.Direction = "out"
	}
	var iban string
	if err := s.db.QueryRowContext(ctx, `SELECT communication, COALESCE(counterparty_iban, '') FROM transactions WHERE id = ?`, id).
		Scan(&u.Communication, &iban); err != nil {
		return AIUnit{}, err
	}
	own, err := ownIBANs(ctx, s.db)
	if err != nil {
		return AIUnit{}, err
	}
	if t.category.Valid || t.split || t.amount == 0 || u.Key == "" || own[NormalizeIBAN(iban)] {
		return AIUnit{}, apperr.Invalid("Voor deze transactie kan AI geen voorstel doen.")
	}
	return u, nil
}

// AIState is what is stored for a unit: "answer" (a category that may be
// offered), "none" (no answer, or one whose category is archived or of the other
// type) or "unasked". AskedAt is nil when unasked, CategoryID unless "answer".
type AIState struct {
	State      string  `json:"state"`
	AskedAt    *string `json:"askedAt"`
	CategoryID *int64  `json:"categoryId"`
}

// AIStateOf reads the state of a unit for a viewer who may ask it (AIUnitOf). The
// answer is stored for the household, so a question of before the viewer had a row
// of that counterparty and direction is "unasked" to them: its date would tell that
// somebody else had one.
func (s *Store) AIStateOf(ctx context.Context, viewer int64, u AIUnit) (AIState, error) {
	st := AIState{State: "none"}
	var valid, had bool
	err := s.db.QueryRowContext(ctx, `SELECT created_at, category_id, `+validAnswer+` FROM ai_suggestions a
		WHERE counterparty_key = ? AND direction = ?`, u.Key, u.Direction).Scan(&st.AskedAt, &st.CategoryID, &valid)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return AIState{State: "unasked"}, nil
	case err != nil:
		return AIState{}, err
	}
	if err := eachString(ctx, s.db, `SELECT DISTINCT t.counterparty_name FROM transactions t
		JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?
		WHERE t.created_at <= ? AND CASE WHEN t.amount < 0 THEN 'out' ELSE 'in' END = ?`, func(v ...string) {
		had = had || categorise.Normalise(v[0]) == u.Key
	}, viewer, *st.AskedAt, u.Direction); err != nil {
		return AIState{}, err
	}
	switch {
	case !had:
		return AIState{State: "unasked"}, nil
	case valid:
		st.State = "answer"
	default:
		st.CategoryID = nil
	}
	return st, nil
}

// AICandidates are the live categories of the type of direction ("income" for
// "in", "expense" for "out"), in tree order.
func (s *Store) AICandidates(ctx context.Context, direction string) ([]AICandidate, error) {
	typ := "expense"
	if direction == "in" {
		typ = "income"
	}
	rows, err := s.db.QueryContext(ctx, `SELECT c.id, COALESCE(p.name || ' > ', '') || c.name
		FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
		WHERE c.archived_at IS NULL AND c.type = ?
		ORDER BY COALESCE(p.sort_order, c.sort_order), COALESCE(p.id, c.id), c.parent_id IS NOT NULL, c.sort_order, c.id`, typ)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AICandidate
	for rows.Next() {
		var c AICandidate
		if err := rows.Scan(&c.ID, &c.Path); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// SaveAIAnswer stores the add-on's answer for a unit, replacing the previous
// one; categoryID 0 stores "no answer". An empty key is refused.
func (s *Store) SaveAIAnswer(ctx context.Context, u AIUnit, categoryID int64, model string) error {
	if u.Key == "" {
		return errors.New("ai answer without counterparty key")
	}
	var category any
	if categoryID != 0 {
		category = categoryID
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model) VALUES (?, ?, ?, ?)
		ON CONFLICT (counterparty_key, direction) DO UPDATE SET category_id = excluded.category_id, model = excluded.model,
		    created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`, u.Key, u.Direction, category, model)
	return err
}

// aiSuggestions are the AI items offered to the viewer, newest row first: one
// per (key, direction) of the open rows (no category, no split part, amount not
// 0) on the accounts the viewer may edit, with a stored answer whose category is
// live and of the direction's type, unless the frequency list freq offers the
// same category for the key or the viewer decided (key, category) before. The
// answer is stored viewer-free: only the viewer's own open rows reach it.
func aiSuggestions(ctx context.Context, q categorise.DB, viewer int64, freq []categorise.Suggestion) ([]categorise.Suggestion, error) {
	answers := map[string]int64{} // key + "\x00" + direction
	if err := eachString(ctx, q, `SELECT a.counterparty_key, a.direction, a.category_id FROM ai_suggestions a WHERE `+validAnswer,
		func(v ...string) {
			if id, err := strconv.ParseInt(v[2], 10, 64); err == nil {
				answers[v[0]+"\x00"+v[1]] = id
			}
		}); err != nil {
		return nil, err
	}
	if len(answers) == 0 {
		return nil, nil
	}
	skip := map[string]bool{} // key + "\x00" + category: offered by the frequency list, or decided
	for _, sg := range freq {
		skip[sg.CounterpartyKey+"\x00"+strconv.FormatInt(sg.CategoryID, 10)] = true
	}
	if err := eachString(ctx, q, `SELECT counterparty_key, category_id FROM category_suggestions
		WHERE user_id = ? AND state IN ('confirmed', 'dismissed')`, func(v ...string) { skip[v[0]+"\x00"+v[1]] = true }, viewer); err != nil {
		return nil, err
	}
	var out []categorise.Suggestion
	at := map[string]int{}
	err := eachString(ctx, q, `SELECT t.counterparty_name, CASE WHEN t.amount < 0 THEN 'out' ELSE 'in' END
		FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ? AND me.permission = 'edit'
		WHERE t.category_id IS NULL AND `+noSplit+` AND t.amount <> 0
		ORDER BY t.booking_date DESC, t.id DESC`, func(v ...string) {
		key := categorise.Normalise(v[0])
		id := key + "\x00" + v[1]
		if i, ok := at[id]; ok {
			out[i].Open++
			return
		}
		category, ok := answers[id]
		if key == "" || !ok || skip[key+"\x00"+strconv.FormatInt(category, 10)] {
			return
		}
		at[id] = len(out)
		out = append(out, categorise.Suggestion{CounterpartyKey: key, Counterparty: v[0], CategoryID: category,
			Level: categorise.LevelLow, Open: 1, Source: "ai", Direction: v[1]})
	}, viewer)
	return out, err
}

// eachString calls f with the text columns of every row of query.
func eachString(ctx context.Context, q categorise.DB, query string, f func(...string), args ...any) error {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return err
	}
	v := make([]string, len(cols))
	ptr := make([]any, len(cols))
	for i := range v {
		ptr[i] = &v[i]
	}
	for rows.Next() {
		if err := rows.Scan(ptr...); err != nil {
			return err
		}
		f(v...)
	}
	return rows.Err()
}

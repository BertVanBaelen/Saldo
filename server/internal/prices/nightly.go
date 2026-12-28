package prices

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// The nightly round (design 2.0, section 4): one call per ETF or share a user
// holds, from nightlyHour (Brussels) on. Without a connection it is tried again
// after retryAfter and after twice that. The rule of the night has twins in
// banklink/nightly.go and saxo/fetch.go: change all three.
//
// shortcut: a listing that later changes its currency or ISIN is not noticed,
// look the ISIN up again now and then if that ever happens.
const (
	nightlyHour = 4
	maxTries    = 3
	retryAfter  = 30 * time.Minute
	userTime    = 2 * time.Minute // most a round takes, so nobody waits long for a slow one
	// maxLost calls in a row without an answer: the service is away, and the rest
	// would only use up the day.
	// shortcut: three ETFs that never get one hold up the others, being the
	// oldest; start each try with another one if that ever happens.
	maxLost = 3
)

// turn is a user with a key, and how their last round went.
type turn struct {
	user           int64
	sealed         []byte // the key; every later write is only for this one
	night, outcome string
	triedAt        string
	tries          int
}

// etf is one code to ask: the positions of a user that follow it, and the day
// from which prices are missing or may be corrected.
type etf struct {
	code, from string
	positions  []int64
	due        bool
}

// Nightly does the round of every user that is due at now. Like the bank's it is
// a catch-up job, meant to run every few minutes. One that fails stops no other.
func (s *Service) Nightly(ctx context.Context, now time.Time) error {
	now = now.In(clock.Brussels)
	y, m, d := now.Date()
	cutoff := time.Date(y, m, d, nightlyHour, 0, 0, 0, clock.Brussels)
	if now.Before(cutoff) {
		return nil
	}
	turns, err := s.turns(ctx)
	if err != nil {
		return err
	}
	var errs []error
	for _, t := range turns {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		errs = append(errs, s.nightlyOne(ctx, t, now, cutoff))
	}
	return errors.Join(errs...)
}

func (s *Service) turns(ctx context.Context) ([]turn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, price_key_enc, COALESCE(price_day, ''), COALESCE(price_outcome, ''),
		COALESCE(price_tried_at, ''), price_tries FROM users WHERE price_key_enc IS NOT NULL ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []turn
	for rows.Next() {
		var t turn
		if err := rows.Scan(&t.user, &t.sealed, &t.night, &t.outcome, &t.triedAt, &t.tries); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// nightlyOne does a user's round when it is due and there is something to ask.
func (s *Service) nightlyOne(ctx context.Context, t turn, now, cutoff time.Time) error {
	if last, err := time.Parse(time.RFC3339, t.triedAt); err != nil || last.Before(cutoff) {
		t.tries = 0
	} else if t.night == day(now) && t.outcome != "offline" || t.tries >= maxTries ||
		now.Before(last.Add(retryAfter<<max(t.tries-1, 0))) {
		return nil
	}
	key, err := s.box.Open(t.sealed)
	if err != nil {
		return nil // counts as no key; the log would say so every ten minutes
	}
	todo, begun, err := s.due(ctx, t.user, now, cutoff)
	if err != nil {
		return err
	}
	if len(todo) == 0 {
		if t.outcome == "limit" || t.outcome == "offline" {
			return s.finish(ctx, t, "", now) // what stopped a round no longer matters
		}
		return nil
	}
	// Counted before the first call, so a crash halfway still counts.
	res, err := s.db.ExecContext(ctx, `UPDATE users SET price_tries = ?, price_tried_at = ? WHERE id = ? AND price_key_enc = ?`,
		t.tries+1, now.UTC().Format(time.RFC3339), t.user, t.sealed)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return err // another key since: the next run is for that one
	}
	return s.round(ctx, t, string(key), todo, begun, now)
}

// due lists what a user holds and has no answer for tonight, the oldest price
// first: beyond the daily limit they take turns. begun says that something else
// they hold has one.
func (s *Service) due(ctx context.Context, user int64, now, cutoff time.Time) (list []etf, begun bool, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id, p.code, COALESCE(p.answered_at, ''),
		COALESCE((SELECT MAX(c.date) FROM prices c WHERE c.position_id = p.id), '') AS newest
		FROM account_access x JOIN positions p ON p.account_id = x.account_id
		WHERE x.user_id = ? AND p.code <> ''
		  AND (SELECT SUM(CASE t.kind WHEN 'buy' THEN t.quantity ELSE -t.quantity END) FROM trades t WHERE t.position_id = p.id) > 0
		ORDER BY newest, p.code, p.id`, user)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	week, year := day(now.AddDate(0, 0, -7)), day(now.AddDate(-1, 0, 0))
	var out []etf
	for rows.Next() {
		var id int64
		var code, answered, newest string
		if err := rows.Scan(&id, &code, &answered, &newest); err != nil {
			return nil, false, err
		}
		i := slices.IndexFunc(out, func(e etf) bool { return e.code == code })
		if i < 0 {
			i, out = len(out), append(out, etf{code: code, from: week})
		}
		e := &out[i]
		e.positions = append(e.positions, id)
		e.from = min(e.from, max(newest, year)) // a year is what a free key gives
		if at, err := time.Parse(time.RFC3339, answered); err != nil || at.Before(cutoff) {
			e.due = true
		}
	}
	list = slices.DeleteFunc(out, func(e etf) bool { return !e.due })
	return list, len(list) < len(out), rows.Err()
}

// round asks the prices one by one and keeps each at once. It ends at a refused
// key, the daily limit, an outage, a new or removed key, and when Saldo stops.
// begun: an earlier try of tonight, or a purchase, already fetched something.
func (s *Service) round(ctx context.Context, t turn, key string, todo []etf, begun bool, now time.Time) error {
	outcome := "stopped"
	var fetched, unknown, refused, failed int
	defer func() {
		s.log.Info("prices: nightly round", "user", t.user, "outcome", outcome, "etfs", len(todo),
			"fetched", fetched, "unknown", unknown, "refused", refused, "failed", failed)
	}()
	calls, cancel := context.WithTimeout(ctx, userTime)
	defer cancel()
	keep := context.WithoutCancel(ctx) // an answer is a call spent: also stored when Saldo stops
	lost := 0                          // calls in a row without an answer
	for _, e := range todo {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if lost == maxLost {
			break // the rest is for the next try
		}
		var same bool
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = ? AND price_key_enc = ?)`, t.user, t.sealed).Scan(&same); err != nil || !same {
			return err
		}
		closes, err := s.closes(calls, key, e.code, e.from, now)
		switch {
		case err == nil:
			fetched++
		case errors.Is(err, ErrNotFound):
			unknown++
		case errors.Is(err, ErrRefused):
			// An answer, but not kept as one: a new key asks this ETF again tonight.
			refused++
			lost = 0
			continue
		case errors.Is(err, ErrKey):
			outcome = "key"
			return s.finish(keep, t, outcome, now)
		case errors.Is(err, ErrLimit):
			outcome = "limit"
			return s.finish(keep, t, outcome, now)
		case ctx.Err() != nil:
			return ctx.Err()
		default:
			failed++
			lost++
			continue
		}
		lost = 0
		if err := s.keep(keep, e, closes, now); err != nil {
			return err
		}
	}
	switch {
	case lost > 0:
		outcome = "offline"
	case fetched > 0 || begun: // one that failed in between waits for the next night
		outcome = "ok"
	case refused > 0:
		outcome = "key"
	default:
		outcome = "" // the service knows none of them: nothing was fetched
	}
	return s.finish(keep, t, outcome, now)
}

// keep stores an answer for the positions that still follow the code. A day that
// is not in it keeps its price.
func (s *Service) keep(ctx context.Context, e etf, closes []wealth.Close, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range e.positions {
		res, err := tx.ExecContext(ctx, `UPDATE positions SET answered_at = ? WHERE id = ? AND code = ?`, now.UTC().Format(time.RFC3339), id, e.code)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			continue // deleted during the call
		}
		for _, c := range closes {
			if _, err := tx.ExecContext(ctx, `INSERT INTO prices (position_id, date, price) VALUES (?, ?, ?)
				ON CONFLICT (position_id, date) DO UPDATE SET price = excluded.price`, id, c.Date, c.Price); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// finish stores how a round went, unless the key is another one by now. An empty
// outcome is no round to speak of.
func (s *Service) finish(ctx context.Context, t turn, outcome string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET price_outcome = NULLIF(?1, ''), price_day = CASE WHEN ?1 <> '' THEN ?2 END
		WHERE id = ?3 AND price_key_enc = ?4`, outcome, day(now), t.user, t.sealed)
	return err
}

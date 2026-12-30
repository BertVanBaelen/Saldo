package saxo

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// The fetch of purchases and sales (design 2.0, section 9): after a sign-in, and once
// a night from nightlyHour (Brussels) on. The rule of the night is the one of
// prices/nightly.go and banklink/nightly.go: change all three. What a fetch does to
// the account is for ledger.ApplyBroker.
const (
	nightlyHour = 4
	maxTries    = 3
	retryAfter  = 30 * time.Minute
	fetchTime   = 3 * time.Minute // most the calls of one fetch take
	overlap     = 7               // days before the last good fetch that are asked again
	maxYears    = 30              // the first fetch goes back
)

// working announces a fetch of the user; call done when it is over. False once Saldo
// is stopping.
func (s *Service) working(user int64) (done func(), ok bool) {
	if !s.begin() {
		return nil, false
	}
	add := func(n int) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.fetching[user] += n
	}
	add(1)
	return func() { add(-1); s.calls.Done() }, true
}

// Fetch puts what the viewer bought and sold at Saxo on their account, after the fetch
// that is under way, if any. ErrOffline: Saxo gave no usable answer, ErrNoSession: they
// have to sign in; the account is as it was then.
func (s *Service) Fetch(ctx context.Context, viewer int64, now time.Time) error {
	done, ok := s.working(viewer)
	if !ok {
		return ErrOffline
	}
	defer done()
	return s.fetchNext(ctx, viewer, now)
}

func (s *Service) fetchNext(ctx context.Context, user int64, now time.Time) error {
	turn := of(&s.turns, user)
	turn.Lock()
	defer turn.Unlock()
	return s.fetch(ctx, user, 1, now)
}

// fetchSoon starts the fetch of a sign-in, which goes on when the browser leaves.
func (s *Service) fetchSoon(user int64) {
	done, ok := s.working(user) // here, so whoever asks after the sign-in sees it
	if !ok {
		return
	}
	go func() {
		defer done()
		defer s.survive("a fetch", user)
		err := s.fetchNext(s.ctx, user, s.now())
		if err != nil && !errors.Is(err, ErrOffline) && !errors.Is(err, ErrNoSession) && s.ctx.Err() == nil {
			s.log.Error("saxo: fetch failed", "user", user, "err", err)
		}
	}()
}

// Nightly fetches for every user that is signed in and due at now. It is a catch-up
// job, meant to run every few minutes. One that fails stops no other.
func (s *Service) Nightly(ctx context.Context, now time.Time) error {
	now = now.In(clock.Brussels)
	y, m, d := now.Date()
	cutoff := time.Date(y, m, d, nightlyHour, 0, 0, 0, clock.Brussels)
	if now.Before(cutoff) {
		return nil
	}
	users, err := s.on(ctx)
	if err != nil {
		return err
	}
	var errs []error
	for _, u := range users {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		errs = append(errs, s.nightlyOne(ctx, u, now, cutoff))
	}
	return errors.Join(errs...)
}

// nightlyOne fetches for a user who is due. What Saxo says is in the log and with the
// link; an error here is one of Saldo's own.
func (s *Service) nightlyOne(ctx context.Context, user int64, now, cutoff time.Time) error {
	turn := of(&s.turns, user)
	if !turn.TryLock() {
		return nil // the fetch of a sign-in: that is the one of this night
	}
	defer turn.Unlock()
	var tried, fetched string
	var tries int
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(fetch_tried_at, ''), COALESCE(last_fetch, ''), fetch_tries FROM broker_links
		WHERE user_id = ? AND state = 'on'`, user).Scan(&tried, &fetched, &tries)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if last, err := time.Parse(time.RFC3339, tried); err != nil || last.Before(cutoff) {
		tries = 0
	} else if fetched >= tried || tries >= maxTries || now.Before(last.Add(retryAfter<<max(tries-1, 0))) {
		return nil // both are UTC, so the texts compare as the moments do
	}
	done, ok := s.working(user)
	if !ok {
		return nil
	}
	defer done()
	err = s.fetch(ctx, user, tries+1, now)
	if errors.Is(err, ErrOffline) || errors.Is(err, ErrNoSession) {
		return nil
	}
	return err
}

// fetch asks everything first and then stores it at once, if the link is still the
// one it began with. The caller holds the user's turn.
func (s *Service) fetch(ctx context.Context, user int64, tries int, now time.Time) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	l, err := s.link(ctx, user)
	if errors.Is(err, errNoKey) || err == nil && l.State != "on" {
		return ErrNoSession
	}
	if err != nil {
		return err
	}
	// Counted before the first call, so a crash halfway still counts.
	if _, err := s.db.ExecContext(ctx, `UPDATE broker_links SET fetch_tries = ?, fetch_tried_at = ? WHERE id = ? AND app_key_enc = ?`,
		tries, now.UTC().Format(time.RFC3339), l.ID, l.sealedKey); err != nil {
		return err
	}
	var b ledger.BrokerData
	outcome := "error"
	// A fixed phrase, at most with a status (client.go), or an error of Saldo's own.
	var why error
	defer func() { // counts only: what someone holds stays out of the log
		line := []any{"user", user, "outcome", outcome, "try", tries, "trades", len(b.Trades), "positions", len(b.Positions)}
		if why != nil {
			line = append(line, "err", why)
		}
		s.log.Info("saxo: fetch", line...)
	}()
	calls, end := context.WithTimeout(ctx, fetchTime)
	defer end()
	b, err = s.ask(calls, user, l, now)
	if err == nil {
		var same bool
		if same, err = s.apply(ctx, user, l, b, now); err == nil {
			outcome = "ok"
			if !same {
				outcome = "dropped"
			}
			return nil
		}
	}
	why = err
	switch {
	case ctx.Err() != nil || s.ctx.Err() != nil: // of s as well: ctx follows it a moment later
		outcome, why = "stopped", nil
		return context.Canceled
	case errors.Is(err, ErrNoSession):
		outcome = "ended"
		return err
	case errors.Is(err, ErrOffline) || calls.Err() != nil:
		outcome = "offline"
		if _, err := s.db.ExecContext(ctx, `UPDATE broker_links SET fetch_error = 'offline' WHERE id = ? AND app_key_enc = ?`, l.ID, l.sealedKey); err != nil {
			return err
		}
		return ErrOffline
	}
	return err
}

// ask reads the positions, and the report of trades: from a week before the last good
// fetch, or the first time as far back as there is something.
func (s *Service) ask(ctx context.Context, user int64, l link, now time.Time) (ledger.BrokerData, error) {
	var b ledger.BrokerData
	session := func(ctx context.Context) (Session, error) { return s.Session(ctx, user) }
	key, err := s.c.ClientKey(ctx, session)
	if err != nil {
		return b, err
	}
	if b.Positions, err = s.c.Positions(ctx, session); err != nil {
		return b, err
	}
	now = now.In(clock.Brussels)
	oldest := now.Format(time.DateOnly) // of what is still held
	for _, p := range b.Positions {
		if p.Opened != "" {
			oldest = min(oldest, p.Opened)
		}
	}
	if last, err := time.Parse(time.RFC3339, l.fetched.String); err == nil {
		if last.After(now) { // the clock was set back
			last = now
		}
		b.From = last.In(clock.Brussels).AddDate(0, 0, -overlap).Format(time.DateOnly)
	}
	empty := false // the year after this one, and it began before anything that is held
	for end, years := now, 0; b.From != "" || years < maxYears; years++ {
		start := end.AddDate(-1, 0, 1)
		from := max(start.Format(time.DateOnly), b.From)
		rows, err := s.c.Trades(ctx, session, key, from, end.Format(time.DateOnly))
		if err != nil {
			return b, err
		}
		b.Trades = append(b.Trades, rows...)
		if from == b.From || b.From == "" && empty && len(rows) == 0 {
			break
		}
		empty = len(rows) == 0 && from < oldest
		end = start.AddDate(0, 0, -1)
	}
	return b, nil
}

// apply stores a fetch. False, and nothing stored, when the link is gone, or has
// another key, by now.
func (s *Service) apply(ctx context.Context, user int64, l link, b ledger.BrokerData, now time.Time) (bool, error) {
	defer s.lock(user)()
	cur, err := s.link(ctx, user)
	if errors.Is(err, errNoKey) || err == nil && (cur.ID != l.ID || !bytes.Equal(cur.sealedKey, l.sealedKey)) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	_, err = s.store.ApplyBroker(ctx, user, b, now)
	if errors.Is(err, apperr.ErrNotFound) {
		return false, nil // its account or its user was deleted just now
	}
	return err == nil, err
}

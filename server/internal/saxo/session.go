package saxo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/oauthstate"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

const (
	keepEvery  = time.Minute
	renewAfter = 10 * time.Minute // or half of what the session can live, when that is less
	accessLeft = 5 * time.Minute  // what a session that is asked for is still good for, at least
	// Stopping waits for the call and the write of what is under way, and for the
	// write of an unlinking that waits for those. With the ten seconds the requests
	// get that stays under the 30 of the add-on (config.yaml).
	sessionTime = 8 * time.Second
	storeTime   = 5 * time.Second
)

var (
	// ErrNoRedirectURL: Saldo has no public address for Saxo to send the user back to.
	ErrNoRedirectURL = errors.New("saxo: no address to return to")
	// ErrNoSession: the user has to sign in at Saxo (again).
	ErrNoSession = errors.New("saxo: no session")

	errNoKey = errors.New("saxo: no key") // or one that can no longer be opened
)

// msgBadState is the one answer for every return that does not check out.
const msgBadState = "Deze aanmelding is verlopen of ongeldig. Begin opnieuw."

// State is the link of a user as they may see it. State is nil without a key
// (never linked, or unlinked), else new, on or ended; SessionUntil only when on.
type State struct {
	State        *string `json:"state"`
	AccountID    *int64  `json:"accountId"`
	SessionUntil *string `json:"sessionUntil"`
}

// Service keeps each user's app and session at Saxo.
//
// Whatever changes a session holds the lock of its user, from reading the row to
// writing it, with the call to Saxo in between: every session makes the one before
// it worthless. The other writers, deleting the user or the account, take the row
// away, and a write after that finds none.
type Service struct {
	db     *sql.DB
	box    *secrets.Box
	c      Client
	now    func() time.Time
	log    *slog.Logger
	states *oauthstate.States
	locks  sync.Map // by user: *sync.Mutex

	mu       sync.Mutex // covers stopping and adding to calls
	stopping bool
	calls    sync.WaitGroup
}

// New returns the service; now is time.Now when nil.
func New(db *sql.DB, box *secrets.Box, c Client, now func() time.Time, log *slog.Logger) *Service {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Service{db: db, box: box, c: c, now: now, log: log, states: oauthstate.New(now)}
}

// lock waits for the user's turn; call what it returns to end it.
func (s *Service) lock(user int64) (unlock func()) {
	m, _ := s.locks.LoadOrStore(user, &sync.Mutex{})
	m.(*sync.Mutex).Lock()
	return m.(*sync.Mutex).Unlock
}

// begin announces work that must reach the database; call s.calls.Done after that.
// False once Saldo is stopping.
func (s *Service) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.stopping {
		s.calls.Add(1)
	}
	return !s.stopping
}

// Wait stops new calls for a session and waits for those under way, until what
// they brought is stored, and for unlinking. Call it before the database closes.
func (s *Service) Wait() {
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.calls.Wait()
}

// link is a row of broker_links. Its fields with a secret are exported, so that
// they print as ***.
type link struct {
	ID      int64
	Account *int64
	State   string
	App     App
	Session Session // empty unless State is on
	// The key and the session as they are stored, when it was made, and how long it lives.
	sealedKey, sealed []byte
	renewed, until    sql.NullString
}

// link reads the user's link. errNoKey when there is none, it has no key, or
// what it holds cannot be opened; then only the row is filled in.
func (s *Service) link(ctx context.Context, user int64) (link, error) {
	var l link
	var secret []byte
	err := s.db.QueryRowContext(ctx, `SELECT id, account_id, state, app_key_enc, app_secret_enc, session_enc, renewed_at, session_until
		FROM broker_links WHERE user_id = ?`, user).Scan(&l.ID, &l.Account, &l.State, &l.sealedKey, &secret, &l.sealed, &l.renewed, &l.until)
	if errors.Is(err, sql.ErrNoRows) || err == nil && l.sealedKey == nil {
		return l, errNoKey
	}
	if err != nil {
		return l, err
	}
	k, err1 := s.box.Open(l.sealedKey)
	p, err2 := s.box.Open(secret)
	session, err3 := []byte("{}"), error(nil)
	if l.sealed != nil {
		session, err3 = s.box.Open(l.sealed)
	}
	if err1 != nil || err2 != nil || err3 != nil || json.Unmarshal(session, (*sealedSession)(&l.Session)) != nil {
		// A lost or replaced secret.key: only filling in the key again helps.
		s.log.Warn("saxo: what is stored cannot be opened", "link", l.ID)
		return l, errNoKey
	}
	l.App = App{string(k), string(p)}
	return l, nil
}

// sealedSession is a Session that shows itself, only to be sealed.
type sealedSession Session

// replace stores the session that comes after the one of l, or none: then the
// link has ended. False, and nothing written, when the link is no longer as l was
// read: another session, another key (a link without a session has only that to tell
// by), unlinked or deleted. What is sealed is never the same twice, also not the same
// key saved again.
func (s *Service) replace(ctx context.Context, l link, next *Session) (bool, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeTime)
	defer cancel()
	state, sealed, until, renewed := "ended", []byte(nil), sql.NullString{}, sql.NullString{}
	if next != nil {
		raw, err := json.Marshal(sealedSession(*next))
		if err != nil {
			return false, err
		}
		state, sealed = "on", s.box.Seal(raw)
		until = sql.NullString{String: next.RefreshUntil.UTC().Format(time.RFC3339), Valid: true}
		renewed = sql.NullString{String: s.now().UTC().Format(time.RFC3339Nano), Valid: true}
	}
	res, err := s.db.ExecContext(ctx, `UPDATE broker_links SET state = ?, session_enc = ?, session_until = ?, renewed_at = ?
		WHERE id = ? AND app_key_enc IS ? AND renewed_at IS ? AND session_enc IS ?`,
		state, sealed, until, renewed, l.ID, l.sealedKey, l.renewed, l.sealed)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// State is the viewer's link.
func (s *Service) State(ctx context.Context, viewer int64) (State, error) {
	l, err := s.link(ctx, viewer)
	st := State{AccountID: l.Account}
	if errors.Is(err, errNoKey) {
		return st, nil
	}
	if err != nil {
		return State{}, err
	}
	st.State = &l.State
	if t, err := time.Parse(time.RFC3339, l.until.String); err == nil {
		text := t.In(clock.Brussels).Format(time.RFC3339)
		st.SessionUntil = &text
	}
	return st, nil
}

// shape is what a key or secret can look like: no space, no control character.
var shape = regexp.MustCompile(`^[!-~]{1,100}$`)

// SaveApp asks Saxo whether it knows the app and stores it sealed, in place of the
// one before and its session. After a refusal everything stays as it was, and so it
// does when the browser leaves while Saxo is asked: nobody was told it is saved.
func (s *Service) SaveApp(ctx context.Context, viewer int64, app App, redirect string) error {
	app.Key, app.Secret = strings.TrimSpace(app.Key), strings.TrimSpace(app.Secret)
	if !shape.MatchString(app.Key) || !shape.MatchString(app.Secret) {
		return apperr.Invalid("Vul de App Key en het App Secret van je Saxo-app in.")
	}
	if redirect == "" {
		return ErrNoRedirectURL
	}
	if err := s.c.Check(ctx, app, redirect); err != nil {
		s.log.Warn("saxo: app not accepted", "err", err)
		switch {
		case errors.Is(err, ErrTestKey):
			return apperr.Invalid("Dit is de sleutel van je testapp. Neem de App Key en het App Secret van je Live-app.")
		case errors.Is(err, ErrUnknownKey):
			return apperr.Invalid("Saxo kent deze sleutel niet. Kopieer de App Key van je Live-app opnieuw.")
		case errors.Is(err, ErrAddress):
			return apperr.Invalid("Bij je app staat een ander terugkeeradres. Zet daar precies dit adres: " + redirect)
		}
		return err
	}
	defer s.lock(viewer)()
	_, err := s.db.ExecContext(ctx, `INSERT INTO broker_links (user_id, app_key_enc, app_secret_enc, state) VALUES (?, ?, ?, 'new')
		ON CONFLICT (user_id) DO UPDATE SET app_key_enc = excluded.app_key_enc, app_secret_enc = excluded.app_secret_enc,
			session_enc = NULL, session_until = NULL, renewed_at = NULL, state = 'new'`,
		viewer, s.box.Seal([]byte(app.Key)), s.box.Seal([]byte(app.Secret)))
	return err
}

// Remove wipes the viewer's key, secret and session. The row stays, so linking
// again finds the account. It returns the link, 0 when there was nothing to wipe.
// It may have to wait for a renewal: a browser that leaves, or Saldo stopping, does
// not cut it off.
func (s *Service) Remove(ctx context.Context, viewer int64) (int64, error) {
	if !s.begin() {
		return 0, ErrOffline
	}
	defer s.calls.Done()
	defer s.lock(viewer)()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeTime)
	defer cancel()
	var id int64
	err := s.db.QueryRowContext(ctx, `UPDATE broker_links SET app_key_enc = NULL, app_secret_enc = NULL, session_enc = NULL,
		session_until = NULL, renewed_at = NULL, state = 'off' WHERE user_id = ? AND state <> 'off' RETURNING id`, viewer).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return id, err
}

// Login starts a sign-in and returns Saxo's page for it. Saxo sends the browser
// back to redirect with a code and a state that only this viewer can use, once,
// within 15 minutes.
func (s *Service) Login(ctx context.Context, viewer int64, redirect string) (string, error) {
	l, err := s.link(ctx, viewer)
	if errors.Is(err, errNoKey) {
		return "", apperr.Invalid("Vul eerst de App Key en het App Secret van je Saxo-app in bij Instellingen.")
	}
	if err != nil {
		return "", err
	}
	if redirect == "" {
		return "", ErrNoRedirectURL
	}
	return s.c.AuthURL(l.App, redirect, s.states.Add(viewer, l.ID)), nil
}

// Complete finishes the sign-in Saxo sent the browser back from. The code works
// once, so a browser that leaves does not cut it off. An older session goes on
// when this one is refused.
func (s *Service) Complete(ctx context.Context, viewer int64, code, state, redirect string) error {
	ctx = context.WithoutCancel(ctx)
	id, ok := s.states.Take(state, viewer)
	if !ok || code == "" {
		return apperr.Invalid(msgBadState)
	}
	defer s.lock(viewer)()
	l, err := s.link(ctx, viewer)
	if errors.Is(err, errNoKey) || err == nil && l.ID != id {
		return apperr.Invalid(msgBadState) // unlinked in the meantime
	}
	if err != nil {
		return err
	}
	if !s.begin() {
		return ErrOffline
	}
	defer s.calls.Done()
	call, cancel := context.WithTimeout(ctx, sessionTime)
	defer cancel()
	next, err := s.c.Exchange(call, l.App, code, redirect)
	if err != nil {
		s.log.Warn("saxo: sign-in failed", "link", l.ID, "err", err)
		if errors.Is(err, ErrRefused) {
			return apperr.Invalid("Saxo aanvaardt deze aanmelding niet. Kijk het App Secret van je app na en begin opnieuw.")
		}
		return err
	}
	stored, err := s.replace(ctx, l, &next)
	if err == nil && !stored {
		return apperr.Invalid(msgBadState) // deleted in the meantime
	}
	if err == nil {
		s.log.Info("saxo: signed in", "link", l.ID)
	}
	return err
}

// Session gives a session of the viewer that is good for some minutes, renewing it
// first when needed. ErrNoSession: they have to sign in; ErrOffline: try again later.
func (s *Service) Session(ctx context.Context, viewer int64) (Session, error) {
	defer s.lock(viewer)()
	l, err := s.link(ctx, viewer)
	if errors.Is(err, errNoKey) || err == nil && l.State != "on" {
		return Session{}, ErrNoSession
	}
	if err != nil {
		return Session{}, err
	}
	if l.Session.AccessUntil.Sub(s.now()) >= accessLeft {
		return l.Session, nil
	}
	return s.renew(ctx, l)
}

// renew replaces the session of l. When Saxo refuses that, or the session is past
// its time, the link ends: ErrNoSession. The caller holds the user's lock. Stopping
// cuts off neither the call nor the write.
func (s *Service) renew(ctx context.Context, l link) (Session, error) {
	if !s.begin() {
		return Session{}, ErrOffline
	}
	defer s.calls.Done()
	if !s.now().Before(l.Session.RefreshUntil) {
		return Session{}, s.end(ctx, l, errors.New("saxo: not renewed in time"))
	}
	call, cancel := context.WithTimeout(context.WithoutCancel(ctx), sessionTime)
	defer cancel()
	next, err := s.c.Renew(call, l.App, l.Session)
	if errors.Is(err, ErrRefused) {
		return Session{}, s.end(ctx, l, err)
	}
	if err != nil {
		s.log.Warn("saxo: renewal failed", "link", l.ID, "err", err)
		return Session{}, err
	}
	stored, err := s.replace(ctx, l, &next)
	if err == nil && !stored {
		err = ErrNoSession
	}
	if err != nil {
		return Session{}, err
	}
	return next, nil
}

// end marks that the user has to sign in again, and says so: ErrNoSession. The key
// stays.
func (s *Service) end(ctx context.Context, l link, why error) error {
	s.log.Warn("saxo: the session ended", "link", l.ID, "err", why)
	if _, err := s.replace(ctx, l, nil); err != nil {
		return err
	}
	return ErrNoSession
}

// Keep renews every session in time, until ctx ends: all of them at once, and then
// each one when it is due. It is no job of the scheduler, where another one can
// take minutes.
func (s *Service) Keep(ctx context.Context) {
	started := s.now()
	t := time.NewTicker(keepEvery)
	defer t.Stop()
	for {
		s.round(ctx, started)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// round renews what is due, for all users at the same time: a call that gets no
// answer holds up nobody else.
func (s *Service) round(ctx context.Context, started time.Time) {
	users, err := s.on(ctx)
	if err != nil {
		if ctx.Err() == nil {
			s.log.Error("saxo: links not read", "err", err)
		}
		return
	}
	var all sync.WaitGroup
	for _, u := range users {
		all.Go(func() {
			defer func() {
				// As a job that panics: it must not take Saldo down, here at every start. Not
				// the value itself, which can hold what was being read.
				if v := recover(); v != nil {
					s.log.Error("saxo: a renewal panicked", "user", u, "panic", fmt.Sprintf("%T", v), "stack", string(debug.Stack()))
				}
			}()
			if err := s.keepOne(ctx, u, started); err != nil && ctx.Err() == nil {
				s.log.Error("saxo: session not kept", "user", u, "err", err)
			}
		})
	}
	all.Wait()
}

// on lists the users with a session.
func (s *Service) on(ctx context.Context) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT user_id FROM broker_links WHERE state = 'on' ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var u int64
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// keepOne renews the user's session when it is due. What Saxo says is logged by
// renew; an error here is one of Saldo's own.
func (s *Service) keepOne(ctx context.Context, user int64, started time.Time) error {
	defer s.lock(user)()
	l, err := s.link(ctx, user) // read again: it may have been renewed while this waited
	switch {
	case ctx.Err() != nil:
		return nil
	case errors.Is(err, errNoKey) && l.State == "on":
		err = s.end(ctx, l, err)
	case err == nil && l.State == "on" && l.due(s.now(), started):
		_, err = s.renew(ctx, l)
	}
	if errors.Is(err, errNoKey) || errors.Is(err, ErrOffline) || errors.Is(err, ErrNoSession) {
		return nil
	}
	return err
}

// due reports whether it is time to renew: ten minutes after the last time, sooner
// when the session lives short, and at once after a start, or when the clock was
// set back.
func (l link) due(now, started time.Time) bool {
	made, _ := time.Parse(time.RFC3339Nano, l.renewed.String)
	wait := min(renewAfter, l.Session.RefreshUntil.Sub(made)/2)
	return made.Before(started) || now.Before(made) || now.Sub(made) >= wait
}

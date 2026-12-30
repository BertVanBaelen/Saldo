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
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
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

// TypedTrades is the error of a sign-in after which Saxo replaces so many purchases and
// sales that the user typed: they have to say yes first.
type TypedTrades int

func (n TypedTrades) Error() string {
	return fmt.Sprintf("saxo: %d typed trades on the account", int(n))
}

// msgBadState is the one answer for every return that does not check out.
const msgBadState = "Deze aanmelding is verlopen of ongeldig. Begin opnieuw."

// State is the link of a user as they may see it. State is nil without a key
// (never linked, or unlinked), else new, on or ended; SessionUntil only when on, as
// FetchError: nil or offline. LastFetch is the last good one.
type State struct {
	State        *string  `json:"state"`
	AccountID    *int64   `json:"accountId"`
	SessionUntil *string  `json:"sessionUntil"`
	LastFetch    *string  `json:"lastFetch"`
	Fetching     bool     `json:"fetching"`
	FetchError   *string  `json:"fetchError"`
	Skipped      []string `json:"skipped"` // what Saldo left out, by name
}

// Service keeps each user's app and session at Saxo.
//
// Whatever changes a session holds the lock of its user, from reading the row to
// writing it, with the call to Saxo in between: every session makes the one before
// it worthless. The other writers, deleting the user or the account, take the row
// away, and a write after that finds none.
//
// A fetch holds its user's turn, so there is one at a time, and that lock only to get
// a session and to store what it found.
type Service struct {
	db     *sql.DB
	store  *ledger.Store
	box    *secrets.Box
	c      Client
	now    func() time.Time
	log    *slog.Logger
	states *oauthstate.States
	locks  sync.Map // by user: *sync.Mutex
	turns  sync.Map // by user: *sync.Mutex, taken before that of locks

	ctx context.Context // ends when Saldo stops, and every fetch with it
	cut context.CancelFunc

	mu       sync.Mutex // covers stopping, adding to calls, and fetching
	stopping bool
	calls    sync.WaitGroup
	fetching map[int64]int // by user: the fetches under way or waiting for their turn
}

// New returns the service; now is time.Now when nil.
func New(db *sql.DB, box *secrets.Box, c Client, now func() time.Time, log *slog.Logger) *Service {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	ctx, cut := context.WithCancel(context.Background())
	return &Service{db: db, store: ledger.New(db), box: box, c: c, now: now, log: log, states: oauthstate.New(now),
		ctx: ctx, cut: cut, fetching: map[int64]int{}}
}

// of is the mutex of a user.
func of(m *sync.Map, user int64) *sync.Mutex {
	l, _ := m.LoadOrStore(user, &sync.Mutex{})
	return l.(*sync.Mutex)
}

// lock waits until the user's link is free; call what it returns to end that.
func (s *Service) lock(user int64) (unlock func()) {
	l := of(&s.locks, user)
	l.Lock()
	return l.Unlock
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
// they brought is stored, and for unlinking. A fetch is cut off: it has changed
// nothing. Call it before the database closes.
func (s *Service) Wait() {
	s.mu.Lock()
	s.stopping = true
	s.cut()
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
	// The last good fetch, how the last one went, and what was left out.
	fetched, fetchError sql.NullString
	skipped             string
}

// link reads the user's link. errNoKey when there is none, it has no key, or
// what it holds cannot be opened; then only the row is filled in.
func (s *Service) link(ctx context.Context, user int64) (link, error) {
	var l link
	var secret []byte
	err := s.db.QueryRowContext(ctx, `SELECT id, account_id, state, app_key_enc, app_secret_enc, session_enc, renewed_at, session_until,
		last_fetch, fetch_error, skipped FROM broker_links WHERE user_id = ?`, user).Scan(&l.ID, &l.Account, &l.State, &l.sealedKey, &secret, &l.sealed, &l.renewed, &l.until,
		&l.fetched, &l.fetchError, &l.skipped)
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
	// Before the row: a fetch that ends in between is still going on for who asks, and
	// never over without what it brought.
	s.mu.Lock()
	st := State{Fetching: s.fetching[viewer] > 0, Skipped: []string{}}
	s.mu.Unlock()
	l, err := s.link(ctx, viewer)
	if err != nil && !errors.Is(err, errNoKey) {
		return State{}, err
	}
	st.AccountID, st.LastFetch = l.Account, local(l.fetched)
	if l.skipped != "" { // there is a row
		if err := json.Unmarshal([]byte(l.skipped), &st.Skipped); err != nil {
			return State{}, err
		}
	}
	if err != nil {
		return st, nil
	}
	st.State, st.SessionUntil = &l.State, local(l.until)
	if l.State == "on" && l.fetchError.Valid {
		st.FetchError = &l.fetchError.String
	}
	return st, nil
}

// local is a stored moment on the clock of Brussels, nil without one.
func local(at sql.NullString) *string {
	t, err := time.Parse(time.RFC3339, at.String)
	if err != nil {
		return nil
	}
	text := t.In(clock.Brussels).Format(time.RFC3339)
	return &text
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
// again finds the account; what Saxo counts of it is no longer known. It returns the
// link, 0 when there was nothing to wipe.
// It may have to wait for a renewal: a browser that leaves, or Saldo stopping, does
// not cut it off. A sign-in that was under way ends: purchases can be typed from now
// on, and only a new sign-in asks whether Saxo may replace them.
func (s *Service) Remove(ctx context.Context, viewer int64) (int64, error) {
	if !s.begin() {
		return 0, ErrOffline
	}
	defer s.calls.Done()
	defer s.lock(viewer)()
	s.states.Forget(viewer)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeTime)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var id int64
	var account sql.NullInt64
	err = tx.QueryRowContext(ctx, `UPDATE broker_links SET app_key_enc = NULL, app_secret_enc = NULL, session_enc = NULL,
		session_until = NULL, renewed_at = NULL, state = 'off' WHERE user_id = ? AND state <> 'off' RETURNING id, account_id`, viewer).Scan(&id, &account)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE positions SET broker_quantity = NULL WHERE account_id = ?`, account); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// Login starts a sign-in and returns Saxo's page for it. Saxo sends the browser
// back to redirect with a code and a state that only this viewer can use, once,
// within 15 minutes. The first good fetch after it replaces what the user typed on the
// account while there was no link: TypedTrades without their yes to that. It takes the
// user's lock, so an unlinking comes before it or forgets it.
func (s *Service) Login(ctx context.Context, viewer int64, redirect string, replaceTyped bool) (string, error) {
	defer s.lock(viewer)()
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
	if !replaceTyped {
		var typed TypedTrades
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM trades t JOIN positions p ON p.id = t.position_id
			WHERE t.origin = 'typed' AND p.account_id = ?`, l.Account).Scan(&typed); err != nil {
			return "", err
		}
		if typed > 0 {
			return "", typed
		}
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
		s.fetchSoon(viewer)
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
			defer s.survive("a renewal", u)
			if err := s.keepOne(ctx, u, started); err != nil && ctx.Err() == nil {
				s.log.Error("saxo: session not kept", "user", u, "err", err)
			}
		})
	}
	all.Wait()
}

// survive is deferred by what runs beside the jobs and the requests. As a job that
// panics, it must not take Saldo down, here at every start. Not the value itself is
// logged, which can hold what was being read.
func (s *Service) survive(what string, user int64) {
	if v := recover(); v != nil {
		s.log.Error("saxo: "+what+" panicked", "user", user, "panic", fmt.Sprintf("%T", v), "stack", string(debug.Stack()))
	}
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

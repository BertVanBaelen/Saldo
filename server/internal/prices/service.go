package prices

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const (
	checkISIN  = "IE00B4L5Y983" // a well-known ETF: a key is checked by searching for it
	maxKey     = 100            // characters
	keepAnswer = time.Hour
	maxAnswers = 50 // per user within that hour; the free plan gives 20 calls a day
)

// ErrNoKey: the user has no key for the price service, or one that can no longer
// be opened.
var ErrNoKey = errors.New("prices: no key")

// KeyState says whether a user has a key, and how their last nightly round went.
// Outcome and Day are nil until a round with this key had something to say.
type KeyState struct {
	Configured bool    `json:"configured"`
	Outcome    *string `json:"outcome"` // ok, key, limit or offline
	Day        *string `json:"day"`
}

// Service keeps each user's key and asks the price service with it. Every call
// counts in the daily limit of that key.
type Service struct {
	db  *sql.DB
	box *secrets.Box
	c   Client
	now func() time.Time
	log *slog.Logger

	// mu also covers reading and storing a key, so an answer asked with an old
	// key is never kept for the new one.
	mu      sync.Mutex
	answers map[question]*answer
}

// question is per user: nobody learns, not even from the time an answer takes,
// what somebody else looked up. what is an ISIN, or the code of a listing.
type question struct {
	user int64
	what string
}

// pick chooses the answer from what a search gave: Saldo's own choice for an ISIN, for
// a code that listing, when Saldo could have chosen it.
func (q question) pick(list []Listing, today string) (Listing, bool) {
	if !codeShape.MatchString(q.what) {
		return Pick(list, q.what, today)
	}
	for _, l := range list {
		if l.Code == q.what && ValidISIN(l.ISIN) {
			if l, ok := Pick([]Listing{l}, l.ISIN, today); ok {
				return l, true
			}
		}
	}
	return Listing{}, false
}

type answer struct {
	at time.Time
	// get asks the service once, however many wait for it. It lets go of the key
	// when it has the answer.
	get func() (Listing, error)
}

// New returns the service; now is time.Now when nil.
func New(db *sql.DB, box *secrets.Box, c Client, now func() time.Time, log *slog.Logger) *Service {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Service{db: db, box: box, c: c, now: now, log: log, answers: map[question]*answer{}}
}

// Key is the state of the viewer's key, never the key itself.
func (s *Service) Key(ctx context.Context, viewer int64) (KeyState, error) {
	if _, err := s.key(ctx, viewer); errors.Is(err, ErrNoKey) {
		return KeyState{}, nil
	} else if err != nil {
		return KeyState{}, err
	}
	st := KeyState{Configured: true}
	err := s.db.QueryRowContext(ctx, `SELECT price_outcome, price_day FROM users WHERE id = ?`, viewer).Scan(&st.Outcome, &st.Day)
	return st, err
}

// key opens a user's key.
func (s *Service) key(ctx context.Context, user int64) (string, error) {
	var sealed []byte
	if err := s.db.QueryRowContext(ctx, `SELECT price_key_enc FROM users WHERE id = ?`, user).Scan(&sealed); err != nil {
		return "", err
	}
	if sealed == nil {
		return "", ErrNoKey
	}
	plain, err := s.box.Open(sealed)
	if err != nil {
		// A lost or replaced secret.key: only filling in the key again helps.
		s.log.Warn("prices: a stored key cannot be opened", "user", user)
		return "", ErrNoKey
	}
	return string(plain), nil
}

// SaveKey checks a key with one call and stores it sealed. A key the service did
// not accept is not stored, and the one before it stays.
func (s *Service) SaveKey(ctx context.Context, viewer int64, key string) error {
	key = strings.TrimSpace(key)
	if key == "" || len(key) > maxKey {
		return apperr.Invalid("Vul de sleutel van je EODHD-account in.")
	}
	list, err := s.search(ctx, key, checkISIN)
	if errors.Is(err, ErrNotFound) || err == nil && !slices.ContainsFunc(list, func(l Listing) bool { return l.ISIN == checkISIN }) {
		err = ErrOffline // says nothing about the key
	}
	if err != nil {
		return s.failed("check key", err)
	}
	return s.store(ctx, viewer, s.box.Seal([]byte(key)))
}

// search is the client's. It is about no ETF in particular, so when it is
// refused it is the key that is.
func (s *Service) search(ctx context.Context, key, text string) ([]Listing, error) {
	list, err := s.c.Search(ctx, key, text)
	if errors.Is(err, ErrRefused) {
		err = ErrKey
	}
	return list, err
}

// RemoveKey removes the viewer's key; the prices already there stay.
func (s *Service) RemoveKey(ctx context.Context, viewer int64) error {
	return s.store(ctx, viewer, nil)
}

// store replaces the sealed key; nil removes it. The last round goes with the old
// key, so a new one is used the same night.
func (s *Service) store(ctx context.Context, user int64, sealed []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET price_key_enc = ?, price_day = NULL, price_tries = 0, price_tried_at = NULL,
		price_outcome = NULL WHERE id = ?`, sealed, user); err != nil {
		return err
	}
	s.forget(user)
	return nil
}

// forget drops what a user looked up; the caller holds mu.
func (s *Service) forget(user int64) {
	maps.DeleteFunc(s.answers, func(q question, _ *answer) bool { return q.user == user })
}

// Lookup says what an ISIN is: the listing Saldo follows, or ErrNotFound when
// there is none in euro. The answer is remembered for an hour, so saving a
// purchase right after typing it asks nothing again.
func (s *Service) Lookup(ctx context.Context, viewer int64, isin string) (Listing, error) {
	if !ValidISIN(isin) {
		return Listing{}, apperr.Invalid("Dit is geen geldige ISIN. Kijk ze na op je overzicht.")
	}
	return s.ask(ctx, question{viewer, isin})
}

// brokerExchanges are the exchanges as Saxo ends a symbol with them, and their code at
// the price service.
var brokerExchanges = map[string]string{"xams": "AS", "xpar": "PA", "xetr": "XETRA", "xbru": "BR", "xmil": "MI"}

// Proposal is the listing of what a broker calls by a symbol such as ABCD:xams: that
// ticker on that exchange. ErrNotFound when there is none like that; for an exchange
// Saldo does not know without a call. It is remembered as a Lookup is.
func (s *Service) Proposal(ctx context.Context, viewer int64, symbol string) (Listing, error) {
	ticker, exchange, _ := strings.Cut(symbol, ":")
	code := ticker + "." + brokerExchanges[exchange]
	if !codeShape.MatchString(code) {
		return Listing{}, ErrNotFound
	}
	return s.ask(ctx, question{viewer, code})
}

// ask gives the answer to q, of the last hour when there is one.
func (s *Service) ask(ctx context.Context, q question) (Listing, error) {
	a, err := s.answer(ctx, q)
	if err != nil {
		return Listing{}, err
	}
	l, err := a.get()
	if err != nil && !errors.Is(err, ErrNotFound) {
		s.mu.Lock()
		if s.answers[q] == a {
			delete(s.answers, q)
		}
		s.mu.Unlock()
	}
	return l, err
}

// answer is the remembered answer to q, or a new one that is still to be asked.
func (s *Service) answer(ctx context.Context, q question) (*answer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key, err := s.key(ctx, q.user)
	if err != nil {
		return nil, err
	}
	now, mine := s.now(), 0
	for k, a := range s.answers {
		if now.Sub(a.at) >= keepAnswer {
			delete(s.answers, k)
		} else if k.user == q.user {
			mine++
		}
	}
	if a := s.answers[q]; a != nil {
		return a, nil
	}
	if mine >= maxAnswers {
		s.forget(q.user)
	}
	// Goes on when this request is gone: the call is spent and another may wait for it.
	ctx = context.WithoutCancel(ctx)
	a := &answer{at: now, get: sync.OnceValues(func() (Listing, error) {
		text, _, _ := strings.Cut(q.what, ".") // of a code the ticker
		list, err := s.search(ctx, key, text)
		if err != nil {
			return Listing{}, s.failed("lookup", err)
		}
		l, ok := q.pick(list, day(now))
		if !ok {
			return Listing{}, ErrNotFound
		}
		return l, nil
	})}
	s.answers[q] = a
	return a, nil
}

// Year asks the closing prices of the last year, oldest first. It comes after a
// search that worked, so what is refused here is the ETF: ErrNotFound.
func (s *Service) Year(ctx context.Context, viewer int64, code string) ([]wealth.Close, error) {
	key, err := s.key(ctx, viewer)
	if err != nil {
		return nil, err
	}
	now := s.now().In(clock.Brussels)
	closes, err := s.closes(ctx, key, code, day(now.AddDate(-1, 0, 0)), now)
	if err != nil {
		s.failed("year", err)
		if errors.Is(err, ErrRefused) {
			err = ErrNotFound
		}
		return nil, err
	}
	return closes, nil
}

// closes asks the closing prices from a day on, without that of today: the
// exchange may still be open, and the coming night brings the real one.
func (s *Service) closes(ctx context.Context, key, code, from string, now time.Time) ([]wealth.Close, error) {
	list, err := s.c.Closes(ctx, key, code, from)
	return slices.DeleteFunc(list, func(c wealth.Close) bool { return c.Date >= day(now) }), err
}

// failed logs a call that got no answer. The client's errors are fixed phrases,
// so this names no key and no ISIN.
func (s *Service) failed(op string, err error) error {
	s.log.Warn("prices: call failed", "op", op, "err", err)
	return err
}

func day(t time.Time) string { return t.In(clock.Brussels).Format(time.DateOnly) }

// Package oauthstate keeps the sign-ins under way at a service that sends the
// browser back to Saldo: a bank's consent, and Saxo.
package oauthstate

import (
	"crypto/subtle"
	"slices"
	"sync"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/auth"
)

// ttl is how long the user may take at the service (analysis 6.2).
const ttl = 15 * time.Minute

// States are the sign-ins under way: the random state sent to the service, bound
// to the viewer and what they link (ref), single use. Only its hash is kept.
// shortcut: in memory, so a restart during a sign-in loses it and the user
// starts again.
type States struct {
	now  func() time.Time
	mu   sync.Mutex
	list []pendingState
}

type pendingState struct {
	hash        string
	viewer, ref int64
	expires     time.Time
}

// New returns the states; now is their clock.
func New(now func() time.Time) *States { return &States{now: now} }

// Add returns a new state for the viewer's sign-in for ref.
func (s *States) Add(viewer, ref int64) string {
	token, hash := auth.NewToken()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep()
	s.list = append(s.list, pendingState{hash: hash, viewer: viewer, ref: ref, expires: s.now().Add(ttl)})
	return token
}

// Take spends a state and returns its ref. A state that is found is
// gone afterwards, also when it belongs to someone else, so it never works
// twice; ok is false for an unknown, expired, used or foreign state alike.
func (s *States) Take(token string, viewer int64) (ref int64, ok bool) {
	hash := auth.HashToken(token)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep()
	found := -1
	for i, p := range s.list {
		if subtle.ConstantTimeCompare([]byte(p.hash), []byte(hash)) == 1 {
			found = i
		}
	}
	if found < 0 {
		return 0, false
	}
	p := s.list[found]
	s.list = slices.Delete(s.list, found, found+1)
	return p.ref, p.viewer == viewer
}

// Forget drops the sign-ins of a viewer that are under way.
func (s *States) Forget(viewer int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.list = slices.DeleteFunc(s.list, func(p pendingState) bool { return p.viewer == viewer })
}

// sweep drops expired states; the caller holds mu.
func (s *States) sweep() {
	now := s.now()
	s.list = slices.DeleteFunc(s.list, func(p pendingState) bool { return !now.Before(p.expires) })
}

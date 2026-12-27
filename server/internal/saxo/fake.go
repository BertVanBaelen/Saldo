package saxo

import (
	"context"
	"fmt"
	"sync/atomic"
	"time"
)

// Fake is a Client that asks nobody, for tests and demo mode. Set its fields
// before the Fake is shared.
type Fake struct {
	Now func() time.Time // time.Now when nil
	Err error            // fails every call with it

	n atomic.Int64
}

func (f *Fake) Check(context.Context, App, string) error { return f.Err }

func (f *Fake) AuthURL(_ App, _, state string) string { return "https://saxo.example/?state=" + state }

func (f *Fake) Exchange(_ context.Context, _ App, _, redirect string) (Session, error) {
	return f.session(redirect)
}

func (f *Fake) Renew(_ context.Context, _ App, s Session) (Session, error) {
	return f.session(s.Redirect)
}

func (f *Fake) session(redirect string) (Session, error) {
	if f.Err != nil {
		return Session{}, f.Err
	}
	now := time.Now
	if f.Now != nil {
		now = f.Now
	}
	n := f.n.Add(1)
	return Session{Access: fmt.Sprintf("fake-access-%d", n), Refresh: fmt.Sprintf("fake-refresh-%d", n),
		AccessUntil: now().Add(20 * time.Minute), RefreshUntil: now().Add(time.Hour), Redirect: redirect}, nil
}

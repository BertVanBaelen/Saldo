package saxo

import (
	"context"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Fake is a Client that asks nobody, for tests and demo mode. Set its fields
// before the Fake is shared.
type Fake struct {
	Now func() time.Time // time.Now when nil
	Err error            // fails every call with it

	// What a fetch finds, and what runs before each of its calls: an error is its answer.
	Held   []ledger.BrokerPosition
	Report []ledger.BrokerTrade
	Asked  func() error

	n atomic.Int64
}

func (f *Fake) Check(context.Context, App, string) error { return f.Err }

// AuthURL is no page of anyone: the browser is back at once, as with the fake bank.
func (f *Fake) AuthURL(_ App, redirect, state string) string {
	return redirect + "?code=demo&state=" + state
}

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

func (f *Fake) ask(ctx context.Context, session Sessions) error {
	if _, err := session(ctx); err != nil {
		return err
	}
	if f.Asked != nil {
		if err := f.Asked(); err != nil {
			return err
		}
	}
	return f.Err
}

func (f *Fake) ClientKey(ctx context.Context, session Sessions) (string, error) {
	return "fake-client", f.ask(ctx, session)
}

func (f *Fake) Positions(ctx context.Context, session Sessions) ([]ledger.BrokerPosition, error) {
	if err := f.ask(ctx, session); err != nil {
		return nil, err
	}
	return f.Held, nil
}

func (f *Fake) Trades(ctx context.Context, session Sessions, _, from, to string) ([]ledger.BrokerTrade, error) {
	if err := f.ask(ctx, session); err != nil {
		return nil, err
	}
	var out []ledger.BrokerTrade
	for _, t := range f.Report {
		if t.Date >= from && t.Date <= to {
			out = append(out, t)
		}
	}
	return out, nil
}

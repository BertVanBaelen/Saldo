package prices

import (
	"cmp"
	"context"
	"slices"
	"sync"

	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// Fake is a Client that asks nobody, for tests and demo mode. Set the exported
// fields before the Fake is shared.
type Fake struct {
	Listings map[string][]Listing      // by the text searched
	Prices   map[string][]wealth.Close // by code, oldest first
	Err      error                     // fails every call with it
	Errs     map[string]error          // by code, fails Closes of that one

	mu    sync.Mutex
	calls []string
}

func (f *Fake) record(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
}

// Calls returns every call so far: "search <text>" or "closes <code> <from>".
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *Fake) Search(_ context.Context, _, text string) ([]Listing, error) {
	f.record("search " + text)
	if f.Err != nil {
		return nil, f.Err
	}
	return slices.Clone(f.Listings[text]), nil
}

func (f *Fake) Closes(_ context.Context, _, code, from string) ([]wealth.Close, error) {
	f.record("closes " + code + " " + from)
	if err := cmp.Or(f.Err, f.Errs[code]); err != nil {
		return nil, err
	}
	all, ok := f.Prices[code]
	if !ok {
		return nil, ErrNotFound
	}
	return slices.DeleteFunc(slices.Clone(all), func(c wealth.Close) bool { return c.Date < from }), nil
}

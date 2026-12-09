package demo

import (
	"context"
	"errors"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
)

func TestSeedReceivables(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	if _, err := SeedReceivables(ctx, d, nil); !errors.Is(err, ErrNotDemoDatabase) {
		t.Fatalf("on a database without the demo story: %v, want ErrNotDemoDatabase", err)
	}
	if _, err := Seed(ctx, d, fake.Provider{}, nil); err != nil {
		t.Fatal(err)
	}
	if n := count(t, d, `SELECT COUNT(*) FROM receivable_people`); n != 0 {
		t.Fatalf("Seed alone seeds %d people: the story belongs to demo mode only", n)
	}
	seeded, err := SeedReceivables(ctx, d, nil)
	if err != nil || !seeded {
		t.Fatalf("SeedReceivables = %v, %v", seeded, err)
	}
	for q, want := range map[string]int{
		`SELECT COUNT(*) FROM receivable_people`:                      3,
		`SELECT COUNT(*) FROM receivables`:                            1,
		`SELECT COUNT(*) FROM receivable_shares`:                      3,
		`SELECT COUNT(*) FROM receivable_links WHERE source = 'auto'`: 1,
	} {
		if got := count(t, d, q); got != want {
			t.Errorf("%s = %d, want %d", q, got, want)
		}
	}
	if again, err := SeedReceivables(ctx, d, nil); err != nil || again {
		t.Errorf("second SeedReceivables = %v, %v, want a no-op", again, err)
	}
}

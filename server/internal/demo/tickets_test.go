package demo

import (
	"context"
	"errors"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
)

func TestSeedTickets(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	if _, err := SeedTickets(ctx, d, nil); !errors.Is(err, ErrNotDemoDatabase) {
		t.Fatalf("on a database without the demo story: %v, want ErrNotDemoDatabase", err)
	}
	if _, err := Seed(ctx, d, fake.Provider{}, nil); err != nil {
		t.Fatal(err)
	}
	const q = `SELECT COUNT(*) FROM transactions WHERE counterparty_name = 'Okay' AND status = 'booked' AND amount < 0 AND category_id IS NULL AND account_id = 1`
	if n := count(t, d, q); n != 0 {
		t.Fatalf("Seed alone seeds %d ticket rows: they belong to demo mode only", n)
	}
	if seeded, err := SeedTickets(ctx, d, nil); err != nil || !seeded {
		t.Fatalf("SeedTickets = %v, %v", seeded, err)
	}
	if n := count(t, d, q); n != len(ticketRows) {
		t.Errorf("%d ticket rows, want %d", n, len(ticketRows))
	}
	if again, err := SeedTickets(ctx, d, nil); err != nil || again {
		t.Errorf("second SeedTickets = %v, %v, want a no-op", again, err)
	}
}

package db

import (
	"context"
	"path/filepath"
	"testing"
)

// 0033 (2.0) adds positions, trades and prices, which go with their account, and
// the price key of a user.
func TestMigration0033AddsPositions(t *testing.T) {
	ctx := context.Background()
	d, err := Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err := Migrate(ctx, d, Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	exec := func(q string) {
		t.Helper()
		if _, err := d.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A')`)
	exec(`INSERT INTO accounts (id, type, source, name, tracking) VALUES (1, 'investment', 'manual', 'X', 'positions'), (2, 'investment', 'manual', 'Y', 'positions')`)
	exec(`INSERT INTO positions (id, account_id, isin, code, name) VALUES (1, 1, 'XS0000000009', 'ABCD.AS', 'Fonds'), (2, 2, 'XS0000000009', 'ABCD.AS', 'Fonds')`)
	// the same ETF on two exchanges, and two that have no price yet
	exec(`INSERT INTO positions (id, account_id, isin, name, broker_ref) VALUES (3, 1, 'XS0000000009', 'Fonds', '10'), (4, 1, NULL, 'Fonds', '11'), (5, 1, NULL, 'Fonds', '12')`)
	exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (1, 'buy', '2026-01-02', 1000000, 1184000, 11840), (2, 'buy', '2026-01-02', 1000000, 0, 0)`)
	exec(`INSERT INTO prices (position_id, date, price) VALUES (1, '2026-01-02', 1184000), (2, '2026-01-02', 1184000)`)
	// a night: when it was tried last, and which position has its answer
	exec(`UPDATE users SET price_day = '2026-01-03', price_tries = 1, price_tried_at = '2026-01-03T03:00:00Z', price_outcome = 'ok' WHERE id = 1`)
	exec(`UPDATE positions SET answered_at = '2026-01-03T03:00:00Z' WHERE id = 1`)

	for name, q := range map[string]string{
		"an ISIN twice":           `INSERT INTO positions (account_id, isin, name) VALUES (1, 'XS0000000009', 'Fonds')`,
		"a Saxo number twice":     `INSERT INTO positions (account_id, name, broker_ref) VALUES (1, 'Fonds', '10')`,
		"an unknown account":      `INSERT INTO positions (account_id, name) VALUES (99, 'Fonds')`,
		"no pieces":               `INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (1, 'buy', '2026-01-02', 0, 1, 1)`,
		"an unknown kind":         `INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (1, 'gift', '2026-01-02', 1, 1, 1)`,
		"a closing price of 0":    `INSERT INTO prices (position_id, date, price) VALUES (1, '2026-01-03', 0)`,
		"two prices for one day":  `INSERT INTO prices (position_id, date, price) VALUES (1, '2026-01-02', 5)`,
		"a round without a count": `UPDATE users SET price_tries = NULL WHERE id = 1`,
	} {
		if _, err := d.Exec(q); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}

	exec(`DELETE FROM accounts WHERE id = 1`)
	var positions, trades, prices int
	if err := d.QueryRow(`SELECT (SELECT COUNT(*) FROM positions), (SELECT COUNT(*) FROM trades), (SELECT COUNT(*) FROM prices)`).
		Scan(&positions, &trades, &prices); err != nil || positions != 1 || trades != 1 || prices != 1 {
		t.Errorf("left after the account went: %d positions, %d trades, %d prices, %v; want those of the other account", positions, trades, prices, err)
	}
}

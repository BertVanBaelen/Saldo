package db

import (
	"context"
	"path/filepath"
	"testing"
)

// 0034 (2.0) adds the Saxo link: one per user, gone with the user and with its account;
// and to a position the symbol Saxo has for it.
func TestMigration0034AddsBrokerLinks(t *testing.T) {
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
	exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B'), (3, 'c@example.com', 'C'), (4, 'd@example.com', 'D')`)
	exec(`INSERT INTO accounts (id, type, source, name, tracking) VALUES (1, 'investment', 'manual', 'Saxo', 'positions')`)
	exec(`INSERT INTO broker_links (user_id, account_id, app_key_enc, app_secret_enc, session_enc, session_until, renewed_at, state,
		history_from, last_fetch, fetch_tries, fetch_tried_at, fetch_error, skipped)
		VALUES (1, 1, x'01', x'02', x'03', '2026-12-27T10:00:00Z', '2026-12-27T09:00:00Z', 'on', '2025-01-01', '2026-12-26T03:00:00Z', 1, '2026-12-27T03:00:00Z', 'offline', '["Optie"]')`)
	exec(`INSERT INTO positions (account_id, name, broker_ref, broker_symbol, broker_quantity) VALUES (1, 'Fonds', '10/Etf', 'ABCD:xams', 1000000)`)
	exec(`INSERT INTO broker_links (user_id, state) VALUES (2, 'new'), (3, 'off')`) // two without an account
	for name, q := range map[string]string{
		"a second link of a user": `INSERT INTO broker_links (user_id, state) VALUES (2, 'new')`,
		"an account linked twice": `INSERT INTO broker_links (user_id, account_id, state) VALUES (4, 1, 'new')`,
		"an unknown state":        `INSERT INTO broker_links (user_id, state) VALUES (4, 'busy')`,
		"an unknown user":         `INSERT INTO broker_links (user_id, state) VALUES (99, 'new')`,
	} {
		if _, err := d.Exec(q); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}

	exec(`DELETE FROM accounts WHERE id = 1`)
	exec(`DELETE FROM users WHERE id = 3`)
	exec(`INSERT INTO broker_links (user_id, state) VALUES (4, 'new')`)
	var users, id int
	if err := d.QueryRow(`SELECT SUM(user_id), MAX(id) FROM broker_links`).Scan(&users, &id); err != nil || users != 2+4 {
		t.Errorf("links of users adding up to %d, %v; want only those of 2 and 4", users, err)
	}
	if id <= 3 {
		t.Errorf("a new link got the number %d of a deleted one", id)
	}
}

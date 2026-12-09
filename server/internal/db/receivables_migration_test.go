package db

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

// 0026 only adds tables and two users columns: on a database made by the 1.0
// code every row stays, the reminder columns get their defaults, the CHECK,
// UNIQUE and foreign-key rules of the receivable tables hold, and the cascades
// of the lifecycle table in the receivables plan work.
func TestMigration0026AddsReceivablesWithoutTouchingRows(t *testing.T) {
	ctx := context.Background()
	d, err := Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	full, old := Migrations(), fstest.MapFS{}
	entries, err := fs.ReadDir(full, ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.Name() == "0026_receivables.sql" {
			continue
		}
		b, err := fs.ReadFile(full, entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		old[entry.Name()] = &fstest.MapFile{Data: b}
	}
	backups := filepath.Join(t.TempDir(), "backups")
	if _, err := Migrate(ctx, d, old, backups, nil); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	count := func(q string) int {
		t.Helper()
		var n int
		if err := d.QueryRow(q).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}
	// Refused names the rule that must refuse the statement, so a statement that fails for another reason does not pass.
	refused := func(name, rule, q string, args ...any) {
		t.Helper()
		_, err := d.Exec(q, args...)
		if err == nil {
			t.Errorf("%s was accepted", name)
		} else if !strings.Contains(err.Error(), rule) {
			t.Errorf("%s: %v, want %q", name, err, rule)
		}
	}

	for _, q := range []string{
		`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B')`,
		`INSERT INTO accounts (id, type, source, iban, name) VALUES (1, 'current', 'bank', 'BE68539007547034', 'Zicht'), (2, 'current', 'manual', NULL, 'Pot')`,
		`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (1, 1, 'manager', 'edit'), (1, 2, 'member', 'read'), (2, 1, 'manager', 'edit')`,
		`INSERT INTO categories (id, name, type) VALUES (1, 'Eten', 'expense')`,
		`INSERT INTO transactions (id, account_id, amount, booking_date, counterparty_name, counterparty_iban, status, dedupe_key, category_id, category_origin)
		 VALUES (1, 1, -5000, '2026-12-01', 'Restaurant', NULL, 'booked', 'hash:1', 1, 'manual'),
		        (2, 1, 1500, '2026-12-03', 'Bram', 'BE62510007547061', 'booked', 'hash:2', NULL, NULL),
		        (3, 1, 2500, '2026-12-04', 'Anna', 'BE71096123456769', 'booked', 'hash:3', NULL, NULL),
		        (4, 1, -999, '2026-12-05', 'Kraam', NULL, 'pending', 'hash:4', NULL, NULL)`,
		`INSERT INTO balance_snapshots (account_id, balance, date, origin) VALUES (1, 100000, '2026-12-05', 'bank')`,
	} {
		exec(q)
	}
	dump := func() string {
		t.Helper()
		var out string
		for _, q := range []string{
			`SELECT group_concat(id || '|' || email || '|' || display_name || '|' || role || '|' || quiet_hours_start || '|' || quiet_hours_end || '|' || notify_email || '|' || quiet_hours, ';') FROM users`,
			`SELECT group_concat(id || '|' || type || '|' || source || '|' || COALESCE(iban, '-') || '|' || name || '|' || buffer, ';') FROM accounts`,
			`SELECT group_concat(account_id || '|' || user_id || '|' || role || '|' || permission, ';') FROM account_access`,
			`SELECT group_concat(id || '|' || name, ';') FROM categories`,
			`SELECT group_concat(id || '|' || account_id || '|' || amount || '|' || booking_date || '|' || counterparty_name || '|' || COALESCE(counterparty_iban, '-') || '|' || status || '|' ||
			     dedupe_key || '|' || COALESCE(category_id, '-') || '|' || COALESCE(category_origin, '-'), ';') FROM transactions`,
			`SELECT group_concat(account_id || '|' || balance || '|' || date, ';') FROM balance_snapshots`,
		} {
			var s string
			if err := d.QueryRow(q).Scan(&s); err != nil {
				t.Fatal(err)
			}
			out += s + "\n"
		}
		return out
	}
	before := dump()
	applied, err := Migrate(ctx, d, full, backups, nil)
	if err != nil || !slices.Equal(applied, []int{26}) {
		t.Fatalf("migration: %v %v, want [26]", applied, err)
	}
	if after := dump(); after != before {
		t.Errorf("rows changed by the migration:\nbefore %s\nafter  %s", before, after)
	}
	if files, err := os.ReadDir(backups); err != nil || len(files) != 1 || !strings.Contains(files[0].Name(), "before-0026") {
		t.Fatalf("backup: %v %v", files, err)
	}
	if got := count(`SELECT COUNT(*) FROM users WHERE receivable_reminder_day = 1 AND receivable_reminder_time = '09:00'`); got != 2 {
		t.Fatalf("%d users have the default reminder (Monday 09:00), want 2", got)
	}
	for _, name := range []string{"receivable_people", "receivables", "receivable_shares", "receivable_links", "receivable_settlements", "receivable_senders", "receivable_rejections"} {
		if got := count(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '` + name + `'`); got != 1 {
			t.Errorf("table %s missing", name)
		}
		if got := count(`SELECT COUNT(*) FROM ` + name); got != 0 {
			t.Errorf("table %s starts with %d rows, want none", name, got)
		}
	}

	// graph is one complete advance on an account: a EUR 50.00 transaction split over Anna 25.00, Bram 14.00
	// and Chris 11.00 (Dirk has no share). Anna is repaid by the second incoming row (25.00); the first incoming
	// row (15.00) feeds Bram 14.00 and Chris 1.00; Chris's remaining 10.00 is forgiven.
	graph := func(account, base, anchor, repA, repB int, createdBy any) {
		t.Helper()
		id := func(n int) int { return base + n }
		exec(`INSERT INTO receivable_people (id, account_id, name, phone, email, created_by) VALUES
		      (?, ?, 'Anna', NULL, NULL, ?), (?, ?, 'Bram', '+32470000000', 'bram@example.com', ?), (?, ?, 'Chris', NULL, NULL, ?), (?, ?, 'Dirk', NULL, NULL, ?)`,
			id(1), account, createdBy, id(2), account, createdBy, id(3), account, createdBy, id(4), account, createdBy)
		exec(`INSERT INTO receivables (id, transaction_id, split_mode, payer_included, created_by) VALUES (?, ?, 'custom', 0, ?)`, id(1), anchor, createdBy)
		exec(`INSERT INTO receivable_shares (id, receivable_id, person_id, amount) VALUES (?, ?, ?, 2500), (?, ?, ?, 1400), (?, ?, ?, 1100)`,
			id(1), id(1), id(1), id(2), id(1), id(2), id(3), id(1), id(3))
		exec(`INSERT INTO receivable_links (share_id, transaction_id, amount, source, created_by) VALUES (?, ?, 2500, 'auto', NULL), (?, ?, 1400, 'manual', ?), (?, ?, 100, 'manual', ?)`,
			id(1), repB, id(2), repA, createdBy, id(3), repA, createdBy)
		exec(`INSERT INTO receivable_settlements (share_id, kind, amount, created_by) VALUES (?, 'forgiven', 1000, ?)`, id(3), createdBy)
		exec(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (?, ?, ?), (?, ?, NULL)`,
			account, fmt.Sprintf("BE0000000000%04d", base+1), id(1), account, fmt.Sprintf("BE0000000000%04d", base+2))
		exec(`INSERT INTO receivable_rejections (share_id, transaction_id) VALUES (?, ?)`, id(2), repB)
	}
	graph(1, 0, 1, 2, 3, 2) // anchor 1, repayments 2 and 3, created by user 2
	for _, c := range []struct {
		table string
		want  int
	}{
		{"receivable_people", 4}, {"receivables", 1}, {"receivable_shares", 3}, {"receivable_links", 3},
		{"receivable_settlements", 1}, {"receivable_senders", 2}, {"receivable_rejections", 1},
	} {
		if got := count(`SELECT COUNT(*) FROM ` + c.table); got != c.want {
			t.Fatalf("%s holds %d rows after the graph, want %d", c.table, got, c.want)
		}
	}

	const (
		check  = "CHECK constraint failed"
		unique = "UNIQUE constraint failed"
		fk     = "FOREIGN KEY constraint failed"
	)
	longName := strings.Repeat("x", 61)
	// People: name 1-60, optional phone 6-20 and email 3-254.
	refused("empty name", check, `INSERT INTO receivable_people (account_id, name) VALUES (1, '')`)
	refused("61-character name", check, `INSERT INTO receivable_people (account_id, name) VALUES (1, ?)`, longName)
	refused("short phone", check, `INSERT INTO receivable_people (account_id, name, phone) VALUES (1, 'Eva', '12345')`)
	refused("short email", check, `INSERT INTO receivable_people (account_id, name, email) VALUES (1, 'Eva', 'a@')`)
	refused("person of an unknown account", fk, `INSERT INTO receivable_people (account_id, name) VALUES (99, 'Eva')`)
	exec(`INSERT INTO receivable_people (id, account_id, name) VALUES (50, 1, 'Eva'), (51, 1, 'Eva')`) // the same name twice is two people
	exec(`DELETE FROM receivable_people WHERE id IN (50, 51)`)
	// Receivables: one per transaction, a known split mode, a boolean payer flag.
	refused("second receivable on one transaction", unique, `INSERT INTO receivables (transaction_id, split_mode) VALUES (1, 'equal')`)
	refused("unknown split mode", check, `INSERT INTO receivables (transaction_id, split_mode) VALUES (4, 'other')`)
	refused("payer_included 2", check, `INSERT INTO receivables (transaction_id, split_mode, payer_included) VALUES (4, 'equal', 2)`)
	refused("receivable on an unknown transaction", fk, `INSERT INTO receivables (transaction_id, split_mode) VALUES (99, 'equal')`)
	// Shares: positive cents, one per person and receivable, known person and receivable.
	refused("zero share", check, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (1, 4, 0)`)
	refused("negative share", check, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (1, 4, -5)`)
	refused("second share of one person", unique, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (1, 1, 100)`)
	refused("share of an unknown person", fk, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (1, 99, 100)`)
	refused("share on an unknown receivable", fk, `INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (99, 4, 100)`)
	// Links: positive cents, auto or manual, one per share and transaction (a transaction may feed several shares).
	refused("duplicate link pair", unique, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (1, 3, 1, 'manual')`)
	refused("zero link", check, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (1, 2, 0, 'manual')`)
	refused("negative link", check, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (1, 2, -1, 'manual')`)
	refused("unknown link source", check, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (1, 2, 5, 'bank')`)
	refused("link to an unknown transaction", fk, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (1, 99, 5, 'manual')`)
	refused("link to an unknown share", fk, `INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (99, 2, 5, 'manual')`)
	// Settlements: at most one per share, paid or forgiven, positive cents.
	refused("second settlement on one share", unique, `INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (3, 'paid', 1)`)
	refused("unknown settlement kind", check, `INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (1, 'other', 5)`)
	refused("zero settlement", check, `INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (1, 'paid', 0)`)
	refused("settlement on an unknown share", fk, `INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (99, 'paid', 5)`)
	// Learned senders: one row per account and IBAN, a known person (or NULL).
	refused("second sender row for one IBAN", unique, `INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, 'BE00000000000001', 2)`)
	refused("sender of an unknown person", fk, `INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, 'BE00000000009999', 99)`)
	// Rejections: one per pair.
	refused("duplicate rejection", unique, `INSERT INTO receivable_rejections (share_id, transaction_id) VALUES (2, 3)`)
	refused("rejection of an unknown share", fk, `INSERT INTO receivable_rejections (share_id, transaction_id) VALUES (99, 3)`)
	// Reminder: ISO weekday 1-7, time HH:MM.
	for _, v := range []int{0, 8, -1} {
		refused(fmt.Sprintf("reminder day %d", v), check, `UPDATE users SET receivable_reminder_day = ? WHERE id = 1`, v)
	}
	for _, v := range []string{"9:00", "09:60", "0900", "09:00:00", "ab:cd", ""} {
		refused(fmt.Sprintf("reminder time %q", v), check, `UPDATE users SET receivable_reminder_time = ? WHERE id = 1`, v)
	}
	refused("NULL reminder time", "NOT NULL constraint failed", `UPDATE users SET receivable_reminder_time = NULL WHERE id = 1`)
	exec(`UPDATE users SET receivable_reminder_day = 7, receivable_reminder_time = '17:45' WHERE id = 2`)
	if got := count(`SELECT COUNT(*) FROM users WHERE (id = 2 AND receivable_reminder_day = 7 AND receivable_reminder_time = '17:45') OR (id = 1 AND receivable_reminder_day = 1 AND receivable_reminder_time = '09:00')`); got != 2 {
		t.Fatalf("reminder settings after the updates: %d of 2 users as expected", got)
	}
	// Nothing above may have written anything.
	if got := count(`SELECT (SELECT COUNT(*) FROM receivable_people) + (SELECT COUNT(*) FROM receivables) + (SELECT COUNT(*) FROM receivable_shares) +
		(SELECT COUNT(*) FROM receivable_links) + (SELECT COUNT(*) FROM receivable_settlements) + (SELECT COUNT(*) FROM receivable_senders) + (SELECT COUNT(*) FROM receivable_rejections)`); got != 15 {
		t.Fatalf("the refused statements changed the graph: %d rows, want 15", got)
	}

	// A person who still has a share cannot be deleted; the share and the person stay.
	refused("deleting a person with a share", fk, `DELETE FROM receivable_people WHERE id = 1`)
	if got := count(`SELECT COUNT(*) FROM receivable_people WHERE id = 1`) + count(`SELECT COUNT(*) FROM receivable_shares WHERE person_id = 1`); got != 2 {
		t.Fatalf("a refused person delete changed rows (%d)", got)
	}
	// A deleted user leaves everything they created, with created_by cleared.
	exec(`DELETE FROM users WHERE id = 2`)
	if got := count(`SELECT COUNT(*) FROM receivable_people WHERE created_by IS NOT NULL`) + count(`SELECT COUNT(*) FROM receivables WHERE created_by IS NOT NULL`) +
		count(`SELECT COUNT(*) FROM receivable_links WHERE created_by IS NOT NULL`) + count(`SELECT COUNT(*) FROM receivable_settlements WHERE created_by IS NOT NULL`); got != 0 {
		t.Errorf("%d rows still name the deleted user", got)
	}
	if got := count(`SELECT (SELECT COUNT(*) FROM receivable_people) + (SELECT COUNT(*) FROM receivables) + (SELECT COUNT(*) FROM receivable_links) + (SELECT COUNT(*) FROM receivable_settlements)`); got != 9 {
		t.Errorf("deleting a user changed the receivables: %d rows, want 9", got)
	}

	// A repayment row that is deleted takes its links and rejections with it; the share stays, so its remainder grows again.
	exec(`DELETE FROM transactions WHERE id = 3`)
	if got := count(`SELECT COUNT(*) FROM receivable_links WHERE transaction_id = 3`) + count(`SELECT COUNT(*) FROM receivable_rejections WHERE transaction_id = 3`); got != 0 {
		t.Errorf("%d links or rejections outlive their repayment", got)
	}
	if got := count(`SELECT COUNT(*) FROM receivable_links`); got != 2 {
		t.Errorf("%d links left, want the 2 of the other repayment", got)
	}
	if got := count(`SELECT COUNT(*) FROM receivable_shares`); got != 3 {
		t.Errorf("%d shares left, want 3", got)
	}
	// An anchor that is deleted takes the receivable, its shares, links, settlements and rejections with it; the people stay.
	exec(`DELETE FROM transactions WHERE id = 1`)
	for _, table := range []string{"receivables", "receivable_shares", "receivable_links", "receivable_settlements", "receivable_rejections"} {
		if got := count(`SELECT COUNT(*) FROM ` + table); got != 0 {
			t.Errorf("%s keeps %d rows after its anchor was deleted", table, got)
		}
	}
	if got := count(`SELECT COUNT(*) FROM receivable_people`) + count(`SELECT COUNT(*) FROM receivable_senders`); got != 6 {
		t.Errorf("people and senders: %d rows, want 6", got)
	}
	// Without shares a person can go, and the IBAN learned for them goes too; the unassigned IBAN stays.
	exec(`DELETE FROM receivable_people WHERE id = 1`)
	if got := count(`SELECT COUNT(*) FROM receivable_senders WHERE person_id IS NULL`); got != 1 {
		t.Errorf("%d unassigned senders, want 1", got)
	}
	if got := count(`SELECT COUNT(*) FROM receivable_senders`); got != 1 {
		t.Errorf("%d senders after deleting their person, want 1", got)
	}

	// Deleting an account removes everything on it in one statement, although receivable_shares.person_id has no ON DELETE.
	exec(`INSERT INTO transactions (id, account_id, amount, booking_date, counterparty_name, status, dedupe_key)
	      VALUES (11, 2, -3000, '2026-12-10', 'Bioscoop', 'booked', 'hash:11'), (12, 2, 1000, '2026-12-11', 'Eva', 'booked', 'hash:12'), (13, 2, 2000, '2026-12-12', 'Femke', 'booked', 'hash:13')`)
	graph(2, 100, 11, 12, 13, 1)
	exec(`DELETE FROM accounts WHERE id = 2`)
	for _, table := range []string{"receivable_people", "receivables", "receivable_shares", "receivable_links", "receivable_settlements", "receivable_senders", "receivable_rejections"} {
		var n int
		switch table {
		case "receivable_people", "receivable_senders":
			n = count(`SELECT COUNT(*) FROM ` + table + ` WHERE account_id = 2`)
		default:
			n = count(`SELECT COUNT(*) FROM ` + table)
		}
		if n != 0 {
			t.Errorf("%s keeps %d rows of the deleted account", table, n)
		}
	}
	exec(`DELETE FROM accounts WHERE id = 1`)
	for _, table := range []string{"receivable_people", "receivables", "receivable_shares", "receivable_links", "receivable_settlements", "receivable_senders", "receivable_rejections"} {
		if got := count(`SELECT COUNT(*) FROM ` + table); got != 0 {
			t.Errorf("%s keeps %d rows after both accounts are gone", table, got)
		}
	}

	if applied, err := Migrate(ctx, d, full, backups, nil); err != nil || len(applied) != 0 {
		t.Fatalf("second migration: %v %v", applied, err)
	}
}

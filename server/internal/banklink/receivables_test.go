package banklink

import (
	"context"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/bank"
)

// A repayment from a learned sender is linked automatically by the sync, and
// re-syncing the same fetch, or a fetch where the bank re-sends the payment
// under a new id, never allocates the same cents twice (receivables 1.1-3).
func TestSyncLinksRepaymentsOnce(t *testing.T) {
	e := newSyncEnv(t)
	const anna = "BE00000000000001" // fake: a zero bank code, nobody's account
	e.exec(`INSERT INTO transactions (id, account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (100, 1, -5000, '2026-11-01', 'Restaurant', 'booked', 'anchor')`)
	e.exec(`INSERT INTO receivable_people (id, account_id, name) VALUES (1, 1, 'Anna')`)
	e.exec(`INSERT INTO receivables (id, transaction_id, split_mode) VALUES (1, 100, 'custom')`)
	e.exec(`INSERT INTO receivable_shares (id, receivable_id, person_id, amount) VALUES (1, 1, 1, 4000)`)
	e.exec(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, ?, 1)`, anna)

	pay := bank.Transaction{EntryReference: "r1", BookingDate: "2026-11-16", Amount: 1500, CounterpartyName: "Anna",
		CounterpartyIBAN: anna, Status: bank.StatusBooked}
	e.bank.set(func(b *scriptBank) { b.txs["a1"] = []bank.Transaction{pay} })
	ctx := context.Background()
	for run := 1; run <= 2; run++ {
		if err := e.svc.Sync(ctx, 1, at(18, 10, run)); err != nil {
			t.Fatal(err)
		}
		if got := e.query(`SELECT COUNT(*), SUM(amount), MIN(source) FROM receivable_links`); got != "1 1500 auto" {
			t.Errorf("sync %d: links %q, want one auto link of 1500", run, got)
		}
	}

	// The bank re-sends the payment under a new id: stored, but only proposed.
	resent := pay
	resent.EntryReference = "r2"
	e.bank.set(func(b *scriptBank) { b.txs["a1"] = []bank.Transaction{pay, resent} })
	if err := e.svc.Sync(ctx, 1, at(19, 10, 0)); err != nil {
		t.Fatal(err)
	}
	if got := e.query(`SELECT COUNT(*) FROM transactions WHERE counterparty_iban = '` + anna + `'`); got != "2" {
		t.Fatalf("stored payments %s, want 2 (the re-sent one too)", got)
	}
	if got := e.query(`SELECT COUNT(*), SUM(amount) FROM receivable_links`); got != "1 1500" {
		t.Errorf("after the re-sent payment: links %q, want still one of 1500", got)
	}
}

// A failing matching step rolls back only its own links: the synced rows, the
// balance and the source status are still stored, and the next sync matches
// (receivables review, item 1). The trigger lets the first link in and fails
// the second, so the savepoint must undo a link already written.
func TestSyncKeepsRowsWhenMatchingFails(t *testing.T) {
	e := newSyncEnv(t)
	const anna = "BE00000000000001" // fake: a zero bank code, nobody's account
	e.exec(`INSERT INTO transactions (id, account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (100, 1, -5000, '2026-11-01', 'Restaurant', 'booked', 'anchor')`)
	e.exec(`INSERT INTO receivable_people (id, account_id, name) VALUES (1, 1, 'Anna')`)
	e.exec(`INSERT INTO receivables (id, transaction_id, split_mode) VALUES (1, 100, 'custom')`)
	e.exec(`INSERT INTO receivable_shares (id, receivable_id, person_id, amount) VALUES (1, 1, 1, 4000)`)
	e.exec(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (1, ?, 1)`, anna)
	e.exec(`CREATE TRIGGER fail_match BEFORE INSERT ON receivable_links WHEN NEW.amount = 1000
		BEGIN SELECT RAISE(ABORT, 'forced matching failure'); END`)

	e.bank.set(func(b *scriptBank) {
		b.txs["a1"] = []bank.Transaction{
			{EntryReference: "r2", BookingDate: "2026-11-16", Amount: 1000, CounterpartyName: "Anna", CounterpartyIBAN: anna, Status: bank.StatusBooked},
			{EntryReference: "r1", BookingDate: "2026-11-10", Amount: 1500, CounterpartyName: "Anna", CounterpartyIBAN: anna, Status: bank.StatusBooked},
		}
	})
	ctx := context.Background()
	if err := e.svc.Sync(ctx, 1, at(18, 10, 0)); err != nil {
		t.Fatalf("sync with a failing matching step: %v", err)
	}
	if got := e.query(`SELECT COUNT(*) FROM transactions WHERE counterparty_iban = '` + anna + `'`); got != "2" {
		t.Errorf("stored payments %s, want 2", got)
	}
	if got := e.query(`SELECT status, last_added FROM account_sources WHERE account_id = 1`); got != "ok 2" {
		t.Errorf("source %q, want ok with 2 added", got)
	}
	if got := e.query(`SELECT COUNT(*) FROM balance_snapshots WHERE account_id = 1`); got != "1" {
		t.Errorf("balance snapshots %s, want 1", got)
	}
	if got := e.query(`SELECT COUNT(*) FROM receivable_links`); got != "0" {
		t.Errorf("links %s, want 0: the failed matching step is rolled back whole", got)
	}

	e.exec(`DROP TRIGGER fail_match`)
	if err := e.svc.Sync(ctx, 1, at(18, 11, 0)); err != nil {
		t.Fatal(err)
	}
	if got := e.query(`SELECT COUNT(*), SUM(amount) FROM receivable_links`); got != "2 2500" {
		t.Errorf("after the next sync: links %q, want 2 of 2500", got)
	}
}

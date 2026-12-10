package demo

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"

	"github.com/BertVanBaelen/Saldo/server/internal/bank"
	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// The till receipt test rows (1.2): seven booked Okay payments, one for each PDF
// ticket of the manual test, so a ticket can be uploaded to a row and its lines
// reconciled against the amount the bank took. The amounts are the totals of those
// tickets; the dates are invented (the receipt feature does not match on date) and
// the rows are uncategorised, as a real payment is before its receipt is applied.
// Dated in early October, before the receivables story's rows, so no id or page the
// other demo checks pin moves.
var ticketRows = []struct {
	date   string
	amount int64
}{
	{"2026-10-01", -898}, {"2026-10-02", -4999}, {"2026-10-04", -1848}, {"2026-10-06", -1364},
	{"2026-10-08", -11209}, {"2026-10-10", -2598}, {"2026-10-12", -1272},
}

// SeedTickets adds the receipt test rows to a demo database that Seed filled. It is
// a separate step, run by demo mode only, because the rows change October's
// expenses, which the tests' demo story pins. It does nothing when they are there.
func SeedTickets(ctx context.Context, db *sql.DB, log *slog.Logger) (bool, error) {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	var marker string
	if err := db.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = 'demo'`).Scan(&marker); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, ErrNotDemoDatabase
		}
		return false, err
	}
	var done int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM app_settings WHERE key = 'demo_tickets'`).Scan(&done); err != nil {
		return false, err
	}
	if done > 0 {
		return false, nil
	}
	txs := make([]bank.Transaction, len(ticketRows))
	for i, r := range ticketRows {
		txs[i] = bank.Transaction{EntryReference: fmt.Sprintf("DEMO-TICKET-%d", i+1), BookingDate: r.date, ValueDate: r.date, Amount: r.amount,
			Currency: "EUR", CounterpartyName: "Okay", Communication: "Bancontact · Okay Voorbeelddorp", Status: bank.StatusBooked}
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	n, err := ledger.InsertTransactions(ctx, tx, ledger.Keyed(recvAccount, fake.IBANBertCurrent, connections[0].id, txs))
	if err != nil {
		return false, fmt.Errorf("demo: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO app_settings (key, value) VALUES ('demo_tickets', '1')`); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	log.Info("demo receipt test rows seeded", "transactions", n)
	return true, nil
}

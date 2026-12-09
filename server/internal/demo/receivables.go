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

// The receivables seed (plan 1.1-11): one dinner Bert paid for three friends,
// one of them partly paid back by an automatic link, and one waiting
// repayment that is only a proposal. It is the 1.1 screen without a bank.
//
// Everything is invented. The three people have @example.com addresses and the
// +32 000 00 00 00 phone, and the sender IBANs below have check digits 00 and a
// zero bank code, so they cannot belong to anyone (like the fake bank's own
// IBANs). Nothing comes from the design export.
//
// The extra rows are written after the whole story, so no id of the story
// moves, and dated in October, before the weeks and the first page the story's
// own checks pin. The dinner is advanced for the three friends in full (Bert's
// own share is 0, payer not included), so the report shows no expense for it
// and the linked repayment shows no income: the demo's month figures only gain
// the one unlinked repayment of the proposal.
//
// The people, the receivable, its shares and the learned sender are inserted
// directly (Store.SetReceivable and Store.Link open their own transaction and
// cannot run inside the seed's); the automatic link comes from the real
// ledger.MatchRepayments, so the demo shows exactly what the matcher does.

const (
	recvAccount = 1 // Bert's Zichtrekening

	annaIBAN = "BE00000000000101" // learned for Anna: a repayment from it links itself
	bramIBAN = "BE00000000000202" // not learned: a payment from it is a proposal
)

// receivablePeople are the people of Bert's Zichtrekening.
var receivablePeople = []struct{ name, phone, email string }{
	{"Anna", "+32 000 00 00 00", "anna@example.com"},
	{"Bram", "", "bram@example.com"},
	{"Chris", "", ""}, // no contact details: people do not need any
}

// receivableRows are the bank rows of the story. The dinner is Saturday 24
// October; Anna paid back € 10,00 on Monday 26 October (her IBAN is learned, so
// it links itself); Bram paid his share on Wednesday 28 October from an IBAN
// Saldo does not know yet.
var receivableRows = []struct {
	ref, date                  string
	amount                     int64
	name, iban, comm, category string
}{
	{"DEMO-RECV-1", "2026-10-24", -7550, "Restaurant Het Hoekje", "", "Bancontact · Restaurant Het Hoekje Gent", "Vrije tijd"},
	{"DEMO-RECV-2", "2026-10-26", 1000, "Anna", annaIBAN, "Restaurant, eerste deel", "Terugbetaling"},
	{"DEMO-RECV-3", "2026-10-28", 2517, "Bram", bramIBAN, "Restaurant 24 oktober", "Terugbetaling"},
}

// SeedReceivables adds the receivables story (a dinner advanced for three people,
// one automatic partial repayment and one open proposal) to a demo database that
// Seed filled. It is a separate step, run by demo mode only, because the story
// changes October's income (the unlinked proposal row) and the reminder list that
// the other demo goldens pin. It does nothing when the story is already there.
func SeedReceivables(ctx context.Context, db *sql.DB, log *slog.Logger) (bool, error) {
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
	var people int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM receivable_people`).Scan(&people); err != nil {
		return false, err
	}
	if people > 0 {
		return false, nil
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	n, err := seedReceivables(ctx, tx)
	if err != nil {
		return false, fmt.Errorf("demo: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	log.Info("demo receivables seeded", "transactions", n)
	return true, nil
}

// seedReceivables adds the receivables story to the seeded database and returns
// how many bank rows it inserted.
func seedReceivables(ctx context.Context, tx *sql.Tx) (int, error) {
	exec := func(q string, args ...any) (sql.Result, error) { return tx.ExecContext(ctx, q, args...) }

	// The bank rows, through the same keying and insert path as fetched ones.
	txs := make([]bank.Transaction, len(receivableRows))
	for i, r := range receivableRows {
		txs[i] = bank.Transaction{EntryReference: r.ref, BookingDate: r.date, ValueDate: r.date, Amount: r.amount, Currency: "EUR",
			CounterpartyName: r.name, CounterpartyIBAN: r.iban, Communication: r.comm, Status: bank.StatusBooked}
	}
	rows := ledger.Keyed(recvAccount, fake.IBANBertCurrent, connections[0].id, txs)
	for i, r := range receivableRows {
		var category int64
		if err := tx.QueryRowContext(ctx, `SELECT id FROM categories WHERE name = ? AND parent_id IS NULL`, r.category).Scan(&category); err != nil {
			return 0, fmt.Errorf("receivables: category %s: %w", r.category, err)
		}
		rows[i].CategoryID, rows[i].CategoryOrigin = category, "import"
	}
	n, err := ledger.InsertTransactions(ctx, tx, rows)
	if err != nil {
		return 0, err
	}
	anchor := receivableRows[0]
	var anchorID int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM transactions WHERE account_id = ? AND dedupe_key = ?`,
		recvAccount, rows[0].DedupeKey).Scan(&anchorID); err != nil {
		return 0, err
	}

	// People, in the order the dinner lists them.
	ids := make([]int64, len(receivablePeople))
	for i, p := range receivablePeople {
		res, err := exec(`INSERT INTO receivable_people (account_id, name, phone, email, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
			recvAccount, p.name, nullIfEmpty(p.phone), nullIfEmpty(p.email), Bert, "2026-10-24T22:10:00Z")
		if err != nil {
			return 0, err
		}
		if ids[i], err = res.LastInsertId(); err != nil {
			return 0, err
		}
	}

	// The dinner: the whole bill advanced for the three, divided equally. The
	// shares come from ledger.EqualShares, as the editor computes them, so a later
	// edit in the app finds a division it accepts (€ 25,17, € 25,17, € 25,16).
	total := -anchor.amount
	res, err := exec(`INSERT INTO receivables (transaction_id, split_mode, payer_included, created_by, created_at) VALUES (?, 'equal', 0, ?, ?)`,
		anchorID, Bert, "2026-10-24T22:15:00Z")
	if err != nil {
		return 0, err
	}
	receivable, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	for i, amount := range ledger.EqualShares(total, len(ids)) {
		if _, err := exec(`INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (?, ?, ?)`, receivable, ids[i], amount); err != nil {
			return 0, err
		}
	}

	// Anna's IBAN is known from an earlier confirmed repayment; Bram's is not.
	if _, err := exec(`INSERT INTO receivable_senders (account_id, iban, person_id, created_at) VALUES (?, ?, ?, ?)`,
		recvAccount, annaIBAN, ids[0], "2026-10-25T10:00:00Z"); err != nil {
		return 0, err
	}

	// The automatic link of Anna's € 10,00 comes from the real matcher; it must be
	// exactly that one, or the demo story no longer shows what it should.
	linked, err := ledger.MatchRepayments(ctx, tx, recvAccount)
	if err != nil {
		return 0, err
	}
	if linked != 1 {
		return 0, fmt.Errorf("receivables: %d automatic links, want 1", linked)
	}
	// A link is stamped with the clock; the demo's is the day Anna paid.
	if _, err := exec(`UPDATE receivable_links SET created_at = ? WHERE source = 'auto'`, "2026-10-26T18:00:00Z"); err != nil {
		return 0, err
	}
	return n, nil
}

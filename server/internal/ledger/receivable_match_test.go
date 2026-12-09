package ledger_test

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/bank"
	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// More fake sender IBANs (zero bank code, nobody's account).
const (
	recvIBANShared  = "BE00000000000003"
	recvIBANUnknown = "BE00000000000009"
)

// matchEnv is one seeded database for a matching case on account 1.
type matchEnv struct {
	t   *testing.T
	ctx context.Context
	d   *sql.DB
	s   *ledger.Store
}

func newMatchEnv(t *testing.T) *matchEnv {
	d, s := seeded(t)
	return &matchEnv{t: t, ctx: context.Background(), d: d, s: s}
}

func (e *matchEnv) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.d.Exec(q, args...); err != nil {
		e.t.Fatal(err)
	}
}

// row inserts a transaction with a counterparty name straight into the database.
func (e *matchEnv) row(account, amount int64, date, status, iban, name string) int64 {
	e.t.Helper()
	id := recvTx(e.t, e.d, account, amount, date, status, iban)
	e.exec(`UPDATE transactions SET counterparty_name = ? WHERE id = ?`, name, id)
	return id
}

// advance makes a receivable on a new anchor of account 1 with custom shares,
// in the order given, and returns the share ids.
func (e *matchEnv) advance(amount int64, date string, shares ...ledger.ShareInput) []int64 {
	e.t.Helper()
	anchor := e.row(1, -amount, date, "booked", "", "Restaurant")
	r := recvMust[ledger.Receivable](e.t)(e.s.SetReceivable(e.ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom", Shares: shares}))
	ids := make([]int64, len(r.Shares))
	for i, sh := range r.Shares {
		ids[i] = sh.ID
	}
	return ids
}

// learn records a confirmed sender directly.
func (e *matchEnv) learn(account int64, iban string, person int64) {
	e.exec(`INSERT INTO receivable_senders (account_id, iban, person_id) VALUES (?, ?, ?)`, account, iban, person)
}

// match runs MatchRepayments for an account in its own transaction, as the
// bank sync and the import do.
func (e *matchEnv) match(account int64) int {
	e.t.Helper()
	tx, err := e.d.BeginTx(e.ctx, nil)
	if err != nil {
		e.t.Fatal(err)
	}
	defer tx.Rollback()
	n, err := ledger.MatchRepayments(e.ctx, tx, account)
	if err != nil {
		e.t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// links is the number and total of all links, and the auto total from one row.
func (e *matchEnv) links(from int64) (count, total, auto int64) {
	e.t.Helper()
	if err := e.d.QueryRow(`SELECT COUNT(*), COALESCE(SUM(amount), 0),
		    COALESCE(SUM(CASE WHEN transaction_id = ? AND source = 'auto' THEN amount END), 0) FROM receivable_links`,
		from).Scan(&count, &total, &auto); err != nil {
		e.t.Fatal(err)
	}
	return count, total, auto
}

// proposalFor is the proposal for one incoming row, if any.
func (e *matchEnv) proposalFor(in int64) *ledger.Proposal {
	e.t.Helper()
	for _, p := range recvMust[[]ledger.Proposal](e.t)(e.s.Proposals(e.ctx, bert, "", 0)) {
		if p.TransactionID == in {
			return &p
		}
	}
	return nil
}

// The §3 decision table: each case is the positive baseline (a learned sender,
// one open share, an amount within what is open) with one factor changed.
func TestMatchDecisionTable(tt *testing.T) {
	type want struct {
		auto     int64   // cents automatically linked from the row
		evidence string  // the proposal's evidence, "" for none
		links    []int64 // the proposed amounts
		rest     int64
	}
	for _, c := range []struct {
		name  string
		setup func(e *matchEnv) (in int64)
		want  want
	}{
		{"learned IBAN, one open share, full amount: auto", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2437, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{auto: 2437}},
		{"partial: auto, the remainder stays open", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 1011, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{auto: 1011}},
		{"overpayment: a proposal for what is open, the rest stays income", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 3011, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{evidence: "sender", links: []int64{2437}, rest: 574}},
		{"two identical candidates of the learned person: a proposal, oldest first", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 1237})
			e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: anna, Amount: 1237})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 1237, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{evidence: "sender", links: []int64{1237}}},
		{"an amount filter does not make two shares unique", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 1011})
			e.advance(9000, "2026-11-03", ledger.ShareInput{PersonID: anna, Amount: 5011})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 3011, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{evidence: "sender", links: []int64{1011, 2000}}},
		{"combined from a learned sender: a proposal over both shares", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 1237})
			e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: anna, Amount: 1011})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2248, "2026-11-05", "booked", recvIBANAnna, "Testrij")
		}, want{evidence: "sender", links: []int64{1237, 1011}}},
		{"combined from an unknown sender", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 1237})
			e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: anna, Amount: 1011})
			return e.row(1, 2248, "2026-11-05", "booked", recvIBANUnknown, "Testrij")
		}, want{evidence: "combined", links: []int64{1237, 1011}}},
		{"two people's identical shares, the IBAN learned for neither: a proposal by amount", func(e *matchEnv) int64 {
			anna, bram := recvPerson(e.t, e.s, bert, 1, "Anna"), recvPerson(e.t, e.s, bert, 1, "Bram")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 1237})
			e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: bram, Amount: 1237})
			return e.row(1, 1237, "2026-11-05", "booked", recvIBANUnknown, "Testrij")
		}, want{evidence: "amount", links: []int64{1237}}},
		{"shared sender IBAN (confirmed for Anna, then for Bram): never auto again", func(e *matchEnv) int64 {
			anna, bram := recvPerson(e.t, e.s, bert, 1, "Anna"), recvPerson(e.t, e.s, bert, 1, "Bram")
			a := e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			b := e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: bram, Amount: 2437})
			r1 := e.row(1, 1000, "2026-11-04", "booked", recvIBANShared, "Testrij")
			recvMust[[]ledger.Receivable](e.t)(e.s.Link(e.ctx, bert, r1, []ledger.LinkInput{{ShareID: a[0], Amount: 1000}}))
			r2 := e.row(1, 1000, "2026-11-05", "booked", recvIBANShared, "Testrij")
			recvMust[[]ledger.Receivable](e.t)(e.s.Link(e.ctx, bert, r2, []ledger.LinkInput{{ShareID: b[0], Amount: 1000}}))
			var person sql.NullInt64
			if err := e.d.QueryRow(`SELECT person_id FROM receivable_senders WHERE account_id = 1 AND iban = ?`, recvIBANShared).Scan(&person); err != nil || person.Valid {
				e.t.Errorf("shared IBAN learned as %v (%v), want NULL", person, err)
			}
			return e.row(1, 1437, "2026-11-06", "booked", recvIBANShared, "Testrij")
		}, want{evidence: "amount", links: []int64{1437}}},
		{"missing IBAN: no auto, a proposal by amount", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2437, "2026-11-05", "booked", "", "Storting Anna Peeters")
		}, want{evidence: "amount", links: []int64{2437}}},
		{"missing IBAN: a proposal by name, accents and case folded", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna Ségers")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			return e.row(1, 1011, "2026-11-05", "booked", "", "STORTING SEGERS")
		}, want{evidence: "name", links: []int64{1011}}},
		{"a name is a whole word: Bram is not Abraham", func(e *matchEnv) int64 {
			bram := recvPerson(e.t, e.s, bert, 1, "Bram")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: bram, Amount: 2437})
			return e.row(1, 1011, "2026-11-05", "booked", "", "Abraham")
		}, want{}},
		{"own Saldo account as sender: nothing", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, fake.IBANSavings, anna)
			return e.row(1, 2437, "2026-11-05", "booked", fake.IBANSavings, "Anna")
		}, want{}},
		{"contribution sender: nothing", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			e.exec(`INSERT INTO contribution_senders (account_id, user_id, iban) VALUES (1, ?, ?)`, bert, recvIBANAnna)
			return e.row(1, 2437, "2026-11-05", "booked", recvIBANAnna, "Anna")
		}, want{}},
		{"repayment on another account: nothing", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(4, 2437, "2026-11-05", "booked", recvIBANAnna, "Anna")
		}, want{}},
		{"pending incoming row: nothing until booked", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2437, "2026-11-05", "pending", recvIBANAnna, "Anna")
		}, want{}},
		{"before the anchor: nothing", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2437, "2026-11-01", "booked", recvIBANAnna, "Anna")
		}, want{}},
		{"rejected pair: never auto, never proposed", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			ids := e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			in := e.row(1, 2437, "2026-11-05", "booked", recvIBANAnna, "Anna")
			if err := e.s.Reject(e.ctx, bert, ids[0], in); err != nil {
				e.t.Fatal(err)
			}
			return in
		}, want{}},
		{"outside 180 days after the anchor: nothing", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-01-05", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			return e.row(1, 2437, "2026-07-10", "booked", recvIBANAnna, "Anna")
		}, want{}},
		{"duplicate sync (the same booked row again): nothing more", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			in := e.row(1, 1011, "2026-11-05", "booked", recvIBANAnna, "Testrij")
			if n := e.match(1); n != 1 {
				e.t.Fatalf("first match: %d links, want 1", n)
			}
			return in // the harness matches again
		}, want{auto: 1011}},
		{"an undone automatic link: never auto or proposed again", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2437})
			e.learn(1, recvIBANAnna, anna)
			in := e.row(1, 2437, "2026-11-05", "booked", recvIBANAnna, "Testrij")
			if n := e.match(1); n != 1 {
				e.t.Fatalf("first match: %d links, want 1", n)
			}
			var link int64
			if err := e.d.QueryRow(`SELECT id FROM receivable_links WHERE transaction_id = ? AND source = 'auto'`, in).Scan(&link); err != nil {
				e.t.Fatal(err)
			}
			recvMust[ledger.Receivable](e.t)(e.s.Unlink(e.ctx, bert, link))
			return in
		}, want{}},
		{"the same payment re-sent with a new id: a proposal, not a second link", func(e *matchEnv) int64 {
			anna := recvPerson(e.t, e.s, bert, 1, "Anna")
			e.advance(9000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 5000})
			e.learn(1, recvIBANAnna, anna)
			first := e.row(1, 1237, "2026-11-05", "booked", recvIBANAnna, "Testrij")
			if n := e.match(1); n != 1 {
				e.t.Fatalf("the first payment: %d auto links, want 1", n)
			}
			if _, _, auto := e.links(first); auto != 1237 {
				e.t.Fatalf("the first payment linked %d automatically", auto)
			}
			return e.row(1, 1237, "2026-11-06", "booked", recvIBANAnna, "Testrij")
		}, want{evidence: "sender", links: []int64{1237}}},
	} {
		tt.Run(c.name, func(t *testing.T) {
			e := newMatchEnv(t)
			in := c.setup(e)
			e.match(1)
			if _, _, auto := e.links(in); auto != c.want.auto {
				t.Errorf("auto linked %d from the row, want %d", auto, c.want.auto)
			}
			p := e.proposalFor(in)
			if c.want.evidence == "" {
				if p != nil {
					t.Errorf("unexpected proposal %+v", *p)
				}
				return
			}
			if p == nil {
				t.Fatalf("no proposal, want %q", c.want.evidence)
			}
			amounts := []int64{}
			parts := []ledger.LinkInput{}
			for _, l := range p.Links {
				amounts = append(amounts, l.Amount)
				parts = append(parts, ledger.LinkInput{ShareID: l.ShareID, Amount: l.Amount})
			}
			if p.Evidence != c.want.evidence || !slices.Equal(amounts, c.want.links) || p.Rest != c.want.rest || p.AccountID != 1 {
				t.Errorf("proposal %s %v rest %d (account %d), want %s %v rest %d", p.Evidence, amounts, p.Rest, p.AccountID,
					c.want.evidence, c.want.links, c.want.rest)
			}
			// "Ja, koppelen": a proposal is valid input for Link as it stands.
			if _, err := e.s.Link(e.ctx, bert, in, parts); err != nil {
				t.Errorf("linking the proposal: %v", err)
			}
			if p := e.proposalFor(in); p != nil && p.Remaining == p.Amount {
				t.Errorf("after linking, still proposed: %+v", *p)
			}
		})
	}
}

// Running the matching again, or a second time in a row, adds nothing.
func TestMatchRepaymentsIsIdempotent(t *testing.T) {
	e := newMatchEnv(t)
	anna, bram := recvPerson(t, e.s, bert, 1, "Anna"), recvPerson(t, e.s, bert, 1, "Bram")
	e.advance(9000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 4000}, ledger.ShareInput{PersonID: bram, Amount: 3000})
	e.learn(1, recvIBANAnna, anna)
	e.learn(1, recvIBANBram, bram)
	// Two payments of Anna in one fetch: the second sees what the first left open.
	e.row(1, 1500, "2026-11-04", "booked", recvIBANAnna, "Testrij")
	over := e.row(1, 3000, "2026-11-05", "booked", recvIBANAnna, "Testrij")
	e.row(1, 3000, "2026-11-05", "booked", recvIBANBram, "Testrij")
	if n := e.match(1); n != 2 {
		t.Errorf("first run: %d links, want 2 (Anna's 15 and Bram's 30)", n)
	}
	count, total, _ := e.links(0)
	for run := range 3 {
		if n := e.match(1); n != 0 {
			t.Errorf("run %d added %d links", run+2, n)
		}
	}
	if c, s, _ := e.links(0); c != count || s != total || total != 4500 {
		t.Errorf("links %d / %d cents after re-running, want %d / %d (4500)", c, s, count, total)
	}
	// Anna's 30 is more than her 25 still open: a proposal, never auto.
	if p := e.proposalFor(over); p == nil || p.Evidence != "sender" || p.Links[0].Amount != 2500 || p.Rest != 500 {
		t.Errorf("Anna's overpayment: %+v", p)
	}
	// An account with nothing open is not touched.
	if n := e.match(2); n != 0 {
		t.Errorf("savings account: %d links", n)
	}
}

// learnSender, through Link: a new IBAN gets the person, the same person is a
// no-op, another person makes it ambiguous, and ambiguous stays ambiguous.
func TestLearnSender(t *testing.T) {
	e := newMatchEnv(t)
	anna, bram := recvPerson(t, e.s, bert, 1, "Anna"), recvPerson(t, e.s, bert, 1, "Bram")
	ids := e.advance(9000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 4000}, ledger.ShareInput{PersonID: bram, Amount: 4000})
	learned := func() string {
		var p sql.NullInt64
		if err := e.d.QueryRow(`SELECT person_id FROM receivable_senders WHERE account_id = 1 AND iban = ?`, recvIBANShared).Scan(&p); err != nil {
			return err.Error()
		}
		if !p.Valid {
			return "NULL"
		}
		return fmt.Sprint(p.Int64)
	}
	link := func(share, amount int64) {
		in := e.row(1, amount, "2026-11-05", "booked", recvIBANShared, "Testrij")
		recvMust[[]ledger.Receivable](t)(e.s.Link(e.ctx, bert, in, []ledger.LinkInput{{ShareID: share, Amount: amount}}))
	}
	link(ids[0], 101)
	if got := learned(); got != fmt.Sprint(anna) {
		t.Errorf("after Anna: %s", got)
	}
	link(ids[0], 102)
	if got := learned(); got != fmt.Sprint(anna) {
		t.Errorf("after Anna again: %s", got)
	}
	link(ids[1], 103)
	if got := learned(); got != "NULL" {
		t.Errorf("after Bram: %s, want NULL", got)
	}
	link(ids[0], 104)
	if got := learned(); got != "NULL" {
		t.Errorf("after Anna once more: %s, want NULL (ambiguous stays)", got)
	}
	// No IBAN learns nothing.
	in := e.row(1, 105, "2026-11-05", "booked", "", "Testrij")
	recvMust[[]ledger.Receivable](t)(e.s.Link(e.ctx, bert, in, []ledger.LinkInput{{ShareID: ids[0], Amount: 105}}))
	var n int
	if err := e.d.QueryRow(`SELECT COUNT(*) FROM receivable_senders`).Scan(&n); err != nil || n != 1 {
		t.Errorf("senders: %d (%v), want 1", n, err)
	}
}

// Proposals are for editors: a read member gets none, a hidden account is not found.
func TestProposalsPermissions(t *testing.T) {
	e := newMatchEnv(t)
	e.exec(`UPDATE account_access SET permission = 'read', role = 'member' WHERE account_id = 4 AND user_id = ?`, partner)
	anna := recvPerson(t, e.s, bert, 4, "Anna")
	anchor := e.row(4, -5000, "2026-11-02", "booked", "", "Restaurant")
	recvMust[ledger.Receivable](t)(e.s.SetReceivable(e.ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2437}}}))
	in := e.row(4, 2437, "2026-11-05", "booked", recvIBANUnknown, "Testrij")
	has := func(list []ledger.Proposal) bool {
		return slices.ContainsFunc(list, func(p ledger.Proposal) bool { return p.TransactionID == in })
	}
	if !has(recvMust[[]ledger.Proposal](t)(e.s.Proposals(e.ctx, bert, "gedeeld", 0))) {
		t.Error("the editor does not see the proposal")
	}
	if has(recvMust[[]ledger.Proposal](t)(e.s.Proposals(e.ctx, bert, "persoonlijk", 0))) {
		t.Error("a shared account's proposal in the personal scope")
	}
	if list := recvMust[[]ledger.Proposal](t)(e.s.Proposals(e.ctx, partner, "", 4)); len(list) != 0 {
		t.Errorf("a read member gets %d proposals", len(list))
	}
	if _, err := e.s.Proposals(e.ctx, partner, "", 1); err == nil {
		t.Error("another user's account is not refused")
	}
}

// The write paths match inside their own transaction, before they read their
// answer: SetReceivable, Unsettle and the CSV import (Link and the bank sync
// are covered above and in banklink).
func TestMatchCallSites(t *testing.T) {
	e := newMatchEnv(t)
	anna, bram, chris := recvPerson(t, e.s, bert, 1, "Anna"), recvPerson(t, e.s, bert, 1, "Bram"), recvPerson(t, e.s, bert, 1, "Chris")
	e.learn(1, recvIBANAnna, anna)
	e.learn(1, recvIBANBram, bram)
	e.learn(1, recvIBANShared, chris)

	// SetReceivable: a payment that was waiting links as the receivable is made.
	e.row(1, 1011, "2026-11-05", "booked", recvIBANAnna, "Testrij")
	anchor := e.row(1, -5000, "2026-11-02", "booked", "", "Restaurant")
	r := recvMust[ledger.Receivable](t)(e.s.SetReceivable(e.ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2437}}}))
	if r.Shares[0].Linked != 1011 || len(r.Shares[0].Links) != 1 || r.Shares[0].Links[0].Source != "auto" {
		t.Errorf("SetReceivable answer: %+v", r.Shares[0])
	}

	// Unsettle: a settled share takes nothing; reopened, it takes the waiting payment.
	ids := e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: bram, Amount: 2437})
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, ids[0], "paid"))
	e.row(1, 1237, "2026-11-05", "booked", recvIBANBram, "Testrij")
	if n := e.match(1); n != 0 {
		t.Errorf("a settled share took %d links", n)
	}
	r = recvMust[ledger.Receivable](t)(e.s.Unsettle(e.ctx, bert, ids[0]))
	if sh := r.Shares[0]; sh.Linked != 1237 || sh.Outstanding != 1200 {
		t.Errorf("Unsettle answer: %+v", sh)
	}

	// The CSV import: once, also when the same file comes again.
	e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: chris, Amount: 2437})
	f := ledger.ImportFile{AccountID: 1, Source: "csv", FileName: "a.csv", FileHash: "h", Rows: []ledger.ImportRow{{Line: 2,
		Tx: bank.Transaction{BookingDate: "2026-11-06", Amount: 1111, Currency: "EUR", CounterpartyName: "Chris",
			CounterpartyIBAN: recvIBANShared, Status: bank.StatusBooked, Raw: []byte(`{"Bedrag":"x"}`)}}}}
	for run := 1; run <= 2; run++ {
		if _, _, err := e.s.Import(e.ctx, bert, f, true); err != nil { // a dry run writes nothing
			t.Fatal(err)
		}
		if _, _, err := e.s.Import(e.ctx, bert, f, false); err != nil {
			t.Fatal(err)
		}
		var n, sum int64
		if err := e.d.QueryRow(`SELECT COUNT(*), COALESCE(SUM(l.amount), 0) FROM receivable_links l
			JOIN transactions t ON t.id = l.transaction_id WHERE t.counterparty_iban = ? AND l.source = 'auto'`, recvIBANShared).Scan(&n, &sum); err != nil {
			t.Fatal(err)
		}
		if n != 1 || sum != 1111 {
			t.Errorf("import %d: %d auto links of %d cents, want 1 of 1111", run, n, sum)
		}
	}
}

// A failing matching step does not fail the CSV import: the rows are stored
// and the links the step wrote before failing are rolled back with it
// (receivables review, item 1; the bank sync is in banklink).
func TestImportKeepsRowsWhenMatchingFails(t *testing.T) {
	e := newMatchEnv(t)
	anna := recvPerson(t, e.s, bert, 1, "Anna")
	e.learn(1, recvIBANAnna, anna)
	e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 4000})
	// The first link goes in, the second fails: the savepoint must undo both.
	e.exec(`CREATE TRIGGER fail_match BEFORE INSERT ON receivable_links WHEN NEW.amount = 1000
		BEGIN SELECT RAISE(ABORT, 'forced matching failure'); END`)
	row := func(line int, date string, amount int64) ledger.ImportRow {
		return ledger.ImportRow{Line: line, Tx: bank.Transaction{BookingDate: date, Amount: amount, Currency: "EUR",
			CounterpartyName: "Anna", CounterpartyIBAN: recvIBANAnna, Status: bank.StatusBooked, Raw: []byte(`{"Bedrag":"x"}`)}}
	}
	f := ledger.ImportFile{AccountID: 1, Source: "csv", FileName: "a.csv", FileHash: "fail",
		Rows: []ledger.ImportRow{row(2, "2026-11-04", 1500), row(3, "2026-11-10", 1000)}}
	before, _, _ := e.links(0) // the demo data has links of its own
	b, _, err := e.s.Import(e.ctx, bert, f, false)
	if err != nil {
		t.Fatalf("import with a failing matching step: %v", err)
	}
	if b.Imported != 2 {
		t.Errorf("imported %d, want 2", b.Imported)
	}
	var stored int
	if err := e.d.QueryRow(`SELECT COUNT(*) FROM transactions WHERE counterparty_iban = ?`, recvIBANAnna).Scan(&stored); err != nil || stored != 2 {
		t.Errorf("stored %d (%v), want 2", stored, err)
	}
	if c, _, _ := e.links(0); c != before {
		t.Errorf("%d new links, want 0: the failed step is rolled back whole", c-before)
	}
	// The connection is usable and the next matching links both.
	e.exec(`DROP TRIGGER fail_match`)
	if n := e.match(1); n != 2 {
		t.Errorf("matching after the failure: %d links, want 2", n)
	}
}

// A settled share keeps its amount: raising or lowering it would leave money
// open next to the settlement; the other shares can still change (review, item 2).
func TestSettledShareKeepsItsAmount(t *testing.T) {
	e := newMatchEnv(t)
	anna, bram := recvPerson(t, e.s, bert, 1, "Anna"), recvPerson(t, e.s, bert, 1, "Bram")
	anchor := e.row(1, -5000, "2026-11-02", "booked", "", "Restaurant")
	set := func(a, b int64) (ledger.Receivable, error) {
		return e.s.SetReceivable(e.ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: a}, {PersonID: bram, Amount: b}}})
	}
	r := recvMust[ledger.Receivable](t)(set(2000, 1000))
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, r.Shares[0].ID, "paid"))
	_, err := set(2500, 1000)
	recvConflict(t, "raising a settled share", err, "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan.")
	_, err = set(1500, 1000)
	recvConflict(t, "lowering a settled share", err, "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan.")
	r = recvMust[ledger.Receivable](t)(set(2000, 1500))
	if a := r.Shares[0]; a.State != "paid" || a.Outstanding != 0 || r.Shares[1].Amount != 1500 {
		t.Errorf("after changing only Bram: %+v", r.Shares)
	}
	// Undone, the amount can change again.
	recvMust[ledger.Receivable](t)(e.s.Unsettle(e.ctx, bert, r.Shares[0].ID))
	if r = recvMust[ledger.Receivable](t)(set(2500, 1500)); r.Shares[0].Outstanding != 2500 {
		t.Errorf("after undoing the settlement: %+v", r.Shares[0])
	}
}

// Undoing an import that removes a linked repayment of a settled share also
// removes that settlement: the share is open again, not open next to a
// settlement. A settled share whose links stay keeps its settlement (review, item 2).
func TestUndoReopensSettledShare(t *testing.T) {
	e := newMatchEnv(t)
	anna, bram := recvPerson(t, e.s, bert, 1, "Anna"), recvPerson(t, e.s, bert, 1, "Bram")
	anchor := e.row(1, -9000, "2026-11-02", "booked", "", "Restaurant")
	r := recvMust[ledger.Receivable](t)(e.s.SetReceivable(e.ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 4000}, {PersonID: bram, Amount: 3000}}}))
	sAnna, sBram := r.Shares[0].ID, r.Shares[1].ID
	f := ledger.ImportFile{AccountID: 1, Source: "csv", FileName: "a.csv", FileHash: "undo", Rows: []ledger.ImportRow{{Line: 2,
		Tx: bank.Transaction{BookingDate: "2026-11-04", Amount: 1500, Currency: "EUR", CounterpartyName: "Anna",
			CounterpartyIBAN: recvIBANAnna, Status: bank.StatusBooked, Raw: []byte(`{"Bedrag":"x"}`)}}}}
	b, _, err := e.s.Import(e.ctx, bert, f, false)
	if err != nil {
		t.Fatal(err)
	}
	var imported int64
	if err := e.d.QueryRow(`SELECT id FROM transactions WHERE import_batch_id = ?`, b.ID).Scan(&imported); err != nil {
		t.Fatal(err)
	}
	recvMust[[]ledger.Receivable](t)(e.s.Link(e.ctx, bert, imported, []ledger.LinkInput{{ShareID: sAnna, Amount: 1500}}))
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, sAnna, "paid"))
	// Bram repaid 1000 from a synced row (not in the batch) and forgave the rest.
	synced := e.row(1, 1000, "2026-11-04", "booked", recvIBANBram, "Bram")
	recvMust[[]ledger.Receivable](t)(e.s.Link(e.ctx, bert, synced, []ledger.LinkInput{{ShareID: sBram, Amount: 1000}}))
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, sBram, "forgiven"))

	if _, _, err := e.s.Undo(e.ctx, bert, b.ID, false, time.Date(2026, 11, 20, 9, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	r = recvMust[ledger.Receivable](t)(e.s.ReceivableOf(e.ctx, bert, anchor))
	a, br := r.Shares[0], r.Shares[1]
	if a.State != "open" || a.Settlement != nil || a.Outstanding != 4000 || a.Linked != 0 {
		t.Errorf("Anna after the undo: %+v, want open with 4000 outstanding and no settlement", a)
	}
	if br.State != "forgiven" || br.Settlement == nil || br.Outstanding != 0 {
		t.Errorf("Bram after the undo: %+v, want still forgiven", br)
	}
	// Open again, Anna can be settled anew.
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, sAnna, "paid"))
}

// A rejected payment is never linked automatically, to any share: Anna's
// payment P was refused for S1; once S1 is settled, S2 is her only open share,
// yet P stays a proposal (review, item 3).
func TestRejectionBlocksAutoLinkToAnyShare(t *testing.T) {
	e := newMatchEnv(t)
	anna := recvPerson(t, e.s, bert, 1, "Anna")
	e.learn(1, recvIBANAnna, anna)
	s1 := e.advance(5000, "2026-11-02", ledger.ShareInput{PersonID: anna, Amount: 2000})[0]
	s2 := e.advance(5000, "2026-11-03", ledger.ShareInput{PersonID: anna, Amount: 2000})[0]
	p := e.row(1, 1000, "2026-11-05", "booked", recvIBANAnna, "Anna")
	if n := e.match(1); n != 0 {
		t.Fatalf("two open shares: %d links, want 0", n)
	}
	if err := e.s.Reject(e.ctx, bert, s1, p); err != nil {
		t.Fatal(err)
	}
	recvMust[ledger.Receivable](t)(e.s.Settle(e.ctx, bert, s1, "paid"))
	if n := e.match(1); n != 0 {
		t.Errorf("after settling S1: %d links, want 0 (P was rejected)", n)
	}
	if _, _, auto := e.links(p); auto != 0 {
		t.Errorf("P auto-linked %d cents", auto)
	}
	if pr := e.proposalFor(p); pr == nil || pr.Links[0].ShareID != s2 {
		t.Errorf("P is no longer proposed for S2: %+v", pr)
	}
}

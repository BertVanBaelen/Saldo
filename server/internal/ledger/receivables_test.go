package ledger_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Fake sender IBANs: a zero bank code that belongs to nobody.
const (
	recvIBANAnna = "BE00000000000001"
	recvIBANBram = "BE00000000000002"
)

var recvSeq int

// recvTx inserts a transaction straight into the database and returns its id.
func recvTx(t *testing.T, d *sql.DB, account, amount int64, date, status, iban string) int64 {
	t.Helper()
	recvSeq++
	var ibanArg any
	if iban != "" {
		ibanArg = iban
	}
	res, err := d.Exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, counterparty_iban, status, dedupe_key)
		VALUES (?, ?, ?, 'Testrij', ?, ?, ?)`, account, amount, date, ibanArg, status, fmt.Sprintf("recv-test-%d", recvSeq))
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	return id
}

func recvPerson(t *testing.T, s *ledger.Store, viewer, account int64, name string) int64 {
	t.Helper()
	p, err := s.AddPerson(context.Background(), viewer, account, ledger.PersonInput{Name: name})
	if err != nil {
		t.Fatal(err)
	}
	return p.ID
}

// recvMust unwraps a result for one test; an error fails it: recvMust(t)(call()).
func recvMust[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func recvInvalid(t *testing.T, label string, err error, message string) {
	t.Helper()
	var invalid *apperr.InvalidError
	if !errors.As(err, &invalid) || invalid.Message != message {
		t.Errorf("%s: %v, want invalid %q", label, err, message)
	}
}

func recvConflict(t *testing.T, label string, err error, message string) {
	t.Helper()
	var conflict *apperr.ConflictError
	if !errors.As(err, &conflict) || conflict.Message != message {
		t.Errorf("%s: %v, want conflict %q", label, err, message)
	}
}

func TestEqualShares(t *testing.T) {
	for _, c := range []struct {
		name  string
		total int64
		n     int
		payer bool
		want  []int64
	}{
		{"50,00 over 3 with the payer", 5000, 3, true, []int64{1250, 1250, 1250}},
		{"10,00 over 3", 1000, 3, false, []int64{334, 333, 333}},
		{"1 cent over 2", 1, 2, false, []int64{1, 0}},
		{"10,00 over 2 with the payer: no cent to the payer", 1000, 2, true, []int64{334, 333}},
		{"nobody", 1000, 0, false, nil},
	} {
		n := c.n
		if c.payer {
			n++
		}
		got := ledger.EqualShares(c.total, n)
		if c.payer {
			got = got[:c.n]
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// The README case: pay 50, owe 40, repaid 15 + 25 -> nothing outstanding, own expense 10.
func TestReceivableReadmeCase(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	anna := recvPerson(t, s, bert, 1, "Anna")
	anchor := recvTx(t, d, 1, -5000, "2026-11-02", "booked", "")
	in1 := recvTx(t, d, 1, 1500, "2026-11-05", "booked", recvIBANAnna)
	in2 := recvTx(t, d, 1, 2500, "2026-11-09", "booked", recvIBANAnna)
	before := recvMust[int](t)(s.UncategorisedCount(ctx, bert, ""))

	r := recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 4000}}}))
	if r.Owed != 4000 || r.OwnShare != 1000 || r.OwnExpense != 1000 || r.Outstanding != 4000 || !r.CanEdit {
		t.Fatalf("after saving: %+v", r)
	}
	share := r.Shares[0].ID
	// The manual link teaches Anna's IBAN, so her second payment (exactly what
	// is still open on her only share) links automatically (1.1-3).
	list := recvMust[[]ledger.Receivable](t)(s.Link(ctx, bert, in1, []ledger.LinkInput{{ShareID: share, Amount: 1500}}))
	r = list[0]
	if r.Outstanding != 0 || r.OwnExpense != 1000 || r.Linked != 4000 || r.Shares[0].State != "repaid" || len(r.Shares[0].Links) != 2 ||
		r.Shares[0].Links[0].Source != "manual" || r.Shares[0].Links[1].Source != "auto" || r.Shares[0].Links[1].TransactionID != in2 {
		t.Errorf("after both links: %+v", r)
	}
	_, err := s.Link(ctx, bert, in2, []ledger.LinkInput{{ShareID: share, Amount: 2500}})
	recvConflict(t, "linking the automatically linked cents again", err, "Dit bedrag is al gekoppeld.")

	// The same cents twice: the double-allocation guard.
	_, err = s.Link(ctx, bert, in1, []ledger.LinkInput{{ShareID: share, Amount: 1500}})
	recvConflict(t, "linking the same cents again", err, "Dit bedrag is al gekoppeld.")

	// The notes on the transaction list, and the "te categoriseren" count without the two covered rows.
	byID := map[int64]ledger.Transaction{}
	for _, tr := range allTransactions(t, s, bert, ledger.TxQuery{AccountID: 1, From: "2026-11-01", To: "2026-11-30"}) {
		byID[tr.ID] = tr
	}
	if got := byID[anchor].Receivable; got == nil || *got != (ledger.TxReceivable{Owed: 4000, OwnExpense: 1000, Outstanding: 0}) {
		t.Errorf("anchor note: %+v", got)
	}
	if got := byID[in2].Repayment; got == nil || got.Linked != 2500 || !slices.Equal(got.People, []string{"Anna"}) {
		t.Errorf("repayment note: %+v", got)
	}
	if after := recvMust[int](t)(s.UncategorisedCount(ctx, bert, "")); after != before-2 {
		t.Errorf("uncategorised: %d, want %d (the two covered repayments leave)", after, before-2)
	}

	// The anchor cannot be split, nor can it be removed while links exist.
	_, err = s.SetSplit(ctx, bert, anchor, []ledger.SplitPart{{CategoryID: 1, Amount: -2500}, {CategoryID: 2, Amount: -2500}})
	recvInvalid(t, "splitting an anchor", err, "Een voorschot of terugbetaling kan je niet splitsen.")
	recvConflict(t, "removing with links", s.RemoveReceivable(ctx, bert, anchor), "Ontkoppel eerst de terugbetalingen.")
}

// Forgiveness becomes own expense; a cash payment does not.
func TestReceivableSettle(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	anna, bram := recvPerson(t, s, bert, 1, "Anna"), recvPerson(t, s, bert, 1, "Bram")
	anchor := recvTx(t, d, 1, -5000, "2026-11-02", "booked", "")
	r := recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2500}, {PersonID: bram, Amount: 1500}}}))
	annaShare, bramShare := r.Shares[0].ID, r.Shares[1].ID

	for _, c := range []struct {
		name                    string
		do                      func() (ledger.Receivable, error)
		ownExpense, outstanding int64
		paid, forgiven          int64
	}{
		{"forgive Bram's 15", func() (ledger.Receivable, error) { return s.Settle(ctx, bert, bramShare, "forgiven") }, 2500, 2500, 0, 1500},
		{"Anna paid in cash", func() (ledger.Receivable, error) { return s.Settle(ctx, bert, annaShare, "paid") }, 2500, 0, 2500, 1500},
		{"undo Anna's payment", func() (ledger.Receivable, error) { return s.Unsettle(ctx, bert, annaShare) }, 2500, 2500, 0, 1500},
		{"undo the forgiveness", func() (ledger.Receivable, error) { return s.Unsettle(ctx, bert, bramShare) }, 1000, 4000, 0, 0},
	} {
		r, err := c.do()
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if r.OwnExpense != c.ownExpense || r.Outstanding != c.outstanding || r.Paid != c.paid || r.Forgiven != c.forgiven {
			t.Errorf("%s: own expense %d, outstanding %d, paid %d, forgiven %d; want %d, %d, %d, %d", c.name,
				r.OwnExpense, r.Outstanding, r.Paid, r.Forgiven, c.ownExpense, c.outstanding, c.paid, c.forgiven)
		}
	}

	// A settled share takes no link and no second settlement.
	recvMust[ledger.Receivable](t)(s.Settle(ctx, bert, annaShare, "paid"))
	in := recvTx(t, d, 1, 1000, "2026-11-05", "booked", recvIBANAnna)
	_, err := s.Link(ctx, bert, in, []ledger.LinkInput{{ShareID: annaShare, Amount: 1000}})
	recvInvalid(t, "linking a settled share", err, "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan.")
	_, err = s.Settle(ctx, bert, annaShare, "forgiven")
	recvConflict(t, "settling twice", err, "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan.")
}

// Anchors that cannot carry a receivable, and shares that do not add up.
func TestReceivableRefusals(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	anna, bram := recvPerson(t, s, bert, 1, "Anna"), recvPerson(t, s, bert, 1, "Bram")
	other := recvPerson(t, s, bert, 4, "Chris") // a person of the shared account
	pending := recvTx(t, d, 1, -5000, "2026-11-02", "pending", "")
	incoming := recvTx(t, d, 1, 5000, "2026-11-02", "booked", recvIBANAnna)
	split := recvTx(t, d, 1, -5000, "2026-11-02", "booked", "")
	if _, err := d.Exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 1, -2500), (?, 2, -2500)`, split, split); err != nil {
		t.Fatal(err)
	}
	savings := recvTx(t, d, 2, -5000, "2026-11-02", "booked", "")
	anchor := recvTx(t, d, 1, -1000, "2026-11-02", "booked", "")
	cent := recvTx(t, d, 1, -1, "2026-11-02", "booked", "")
	toOwn := recvTx(t, d, 1, -1000, "2026-11-02", "booked", fake.IBANSavings)
	marked := recvTx(t, d, 1, -1000, "2026-11-02", "booked", "")
	if _, err := d.Exec(`INSERT INTO transfer_overrides (user_id, transaction_id, is_transfer) VALUES (?, ?, 1)`, bert, marked); err != nil {
		t.Fatal(err)
	}

	one := []ledger.ShareInput{{PersonID: anna, Amount: 1000}}
	for _, c := range []struct {
		name string
		tx   int64
		in   ledger.ReceivableInput
		want string
	}{
		{"pending", pending, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Een voorschot kan pas als de bank de transactie boekt."},
		{"incoming", incoming, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Alleen een uitgave kan een voorschot zijn."},
		{"split", split, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Maak eerst de splitsing ongedaan."},
		{"savings account", savings, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Kies een uitgave op een betaalrekening."},
		{"nobody", anchor, ledger.ReceivableInput{Mode: "custom"}, "Kies 1 tot 20 personen."},
		{"twice the same person", anchor, ledger.ReceivableInput{Mode: "custom",
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: 100}, {PersonID: anna, Amount: 100}}}, "Kies personen van deze rekening."},
		{"another account's person", anchor, ledger.ReceivableInput{Mode: "custom",
			Shares: []ledger.ShareInput{{PersonID: other, Amount: 100}}}, "Kies personen van deze rekening."},
		{"more than the amount", anchor, ledger.ReceivableInput{Mode: "custom",
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: 600}, {PersonID: bram, Amount: 401}}}, "De delen zijn samen meer dan het bedrag."},
		{"a zero share", anchor, ledger.ReceivableInput{Mode: "custom",
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: 0}}}, "Elk deel moet minstens € 0,01 zijn."},
		// 1 cent over Anna, Bram and the payer: EqualShares gives Anna the cent and Bram 0.
		{"equal, a zero share", cent, ledger.ReceivableInput{Mode: "equal", PayerIncluded: true,
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: 1}, {PersonID: bram, Amount: 0}}}, "Elk deel moet minstens € 0,01 zijn."},
		{"to an own account", toOwn, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Een overschrijving tussen eigen rekeningen is geen voorschot."},
		{"marked a transfer", marked, ledger.ReceivableInput{Mode: "custom", Shares: one}, "Een overschrijving tussen eigen rekeningen is geen voorschot."},
		{"equal, cent on the wrong person", anchor, ledger.ReceivableInput{Mode: "equal",
			Shares: []ledger.ShareInput{{PersonID: anna, Amount: 333}, {PersonID: bram, Amount: 334}}}, "De verdeling klopt niet. Laad opnieuw."},
		{"bad mode", anchor, ledger.ReceivableInput{Mode: "half", Shares: one}, "Kies gelijk verdelen of zelf verdelen."},
	} {
		_, err := s.SetReceivable(ctx, bert, c.tx, c.in)
		recvInvalid(t, c.name, err, c.want)
	}

	// Equal with the payer: 10,00 over Anna, Bram and the payer.
	r := recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "equal", PayerIncluded: true,
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 334}, {PersonID: bram, Amount: 333}}}))
	if r.OwnShare != 333 || r.Mode != "equal" || !r.PayerIncluded {
		t.Errorf("equal with the payer: %+v", r)
	}

	// A repayment row cannot be an own transfer or lie before the expense.
	own := recvTx(t, d, 1, 334, "2026-11-04", "booked", fake.IBANSavings)
	_, err := s.Link(ctx, bert, own, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 334}})
	recvInvalid(t, "own transfer", err, "Een overschrijving tussen eigen rekeningen is geen terugbetaling.")
	early := recvTx(t, d, 1, 334, "2026-11-01", "booked", recvIBANAnna)
	_, err = s.Link(ctx, bert, early, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 334}})
	recvInvalid(t, "before the expense", err, "De terugbetaling ligt voor de uitgave.")
	elsewhere := recvTx(t, d, 4, 334, "2026-11-04", "booked", recvIBANBram)
	_, err = s.Link(ctx, bert, elsewhere, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 334}})
	recvInvalid(t, "another account", err, "Kies een betaling op dezelfde rekening als de uitgave.")
	// Two parts on one share cannot slip past its outstanding.
	both := recvTx(t, d, 1, 600, "2026-11-04", "booked", recvIBANAnna)
	_, err = s.Link(ctx, bert, both, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 300}, {ShareID: r.Shares[0].ID, Amount: 300}})
	recvInvalid(t, "one share twice", err, "Kies elke persoon één keer.")
	_, err = s.Link(ctx, bert, both, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 335}})
	recvConflict(t, "more than outstanding", err, "Dit bedrag is al gekoppeld.")

	// A person with a share stays.
	recvConflict(t, "removing Anna", s.RemovePerson(ctx, bert, 1, anna), "Anna heeft nog een voorschot.")
}

// Members read, editors write; another user's account is not found.
func TestReceivablePermissions(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	if _, err := d.Exec(`UPDATE account_access SET permission = 'read', role = 'member' WHERE account_id = 4 AND user_id = ?`, partner); err != nil {
		t.Fatal(err)
	}
	anna := recvPerson(t, s, bert, 4, "Anna")
	anchor := recvTx(t, d, 4, -3000, "2026-11-02", "booked", "")
	recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2000}}}))

	r := recvMust[ledger.Receivable](t)(s.ReceivableOf(ctx, partner, anchor))
	if r.CanEdit || r.Outstanding != 2000 {
		t.Errorf("read member sees %+v", r)
	}
	if people := recvMust[[]ledger.Person](t)(s.People(ctx, partner, 4)); len(people) != 1 || people[0].Shares != 1 {
		t.Errorf("read member's people: %+v", people)
	}
	if open := recvMust[[]ledger.Receivable](t)(s.OpenReceivablesFor(ctx, partner)); len(open) != 0 {
		t.Errorf("a read member gets %d open receivables for the reminder", len(open))
	}
	if open := recvMust[[]ledger.Receivable](t)(s.OpenReceivablesFor(ctx, bert)); len(open) != 1 {
		t.Errorf("the editor gets %d open receivables, want 1", len(open))
	}
	for name, err := range map[string]error{
		"set":    recvErrOf(s.SetReceivable(ctx, partner, anchor, ledger.ReceivableInput{Mode: "custom", Shares: []ledger.ShareInput{{PersonID: anna, Amount: 100}}})),
		"settle": recvErrOf(s.Settle(ctx, partner, r.Shares[0].ID, "paid")),
		"person": recvErrOf(s.AddPerson(ctx, partner, 4, ledger.PersonInput{Name: "Bram"})),
		"remove": s.RemoveReceivable(ctx, partner, anchor),
	} {
		if !errors.Is(err, apperr.ErrForbidden) {
			t.Errorf("read member %s: %v, want forbidden", name, err)
		}
	}
	mine := recvTx(t, d, 1, -1000, "2026-11-02", "booked", "")
	if _, err := s.ReceivableOf(ctx, partner, mine); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("another user's row: %v, want not found", err)
	}
	if _, err := s.People(ctx, partner, 1); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("another user's people: %v, want not found", err)
	}
}

func recvErrOf[T any](_ T, err error) error { return err }

// Unlinking reopens the share and stores a rejection for the pair.
func TestReceivableUnlinkRejects(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	anna := recvPerson(t, s, bert, 1, "Anna")
	anchor := recvTx(t, d, 1, -2000, "2026-11-02", "booked", "")
	in := recvTx(t, d, 1, 2000, "2026-11-04", "booked", recvIBANAnna)
	r := recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2000}}}))
	if c := recvMust[[]ledger.Candidate](t)(s.RepaymentCandidates(ctx, bert, r.Shares[0].ID)); !slices.ContainsFunc(c, func(c ledger.Candidate) bool {
		return c.TransactionID == in && c.Remaining == 2000
	}) {
		t.Errorf("candidates without the repayment: %+v", c)
	}
	list := recvMust[[]ledger.Receivable](t)(s.Link(ctx, bert, in, []ledger.LinkInput{{ShareID: r.Shares[0].ID, Amount: 2000}}))
	link := list[0].Shares[0].Links[0].ID
	r = recvMust[ledger.Receivable](t)(s.Unlink(ctx, bert, link))
	if r.Outstanding != 2000 || len(r.Shares[0].Links) != 0 {
		t.Errorf("after unlinking: %+v", r)
	}
	var n int
	if err := d.QueryRow(`SELECT COUNT(*) FROM receivable_rejections WHERE share_id = ? AND transaction_id = ?`, r.Shares[0].ID, in).Scan(&n); err != nil || n != 1 {
		t.Errorf("rejections: %d, %v; want 1", n, err)
	}
	// Without links, the receivable can go; its rejection goes with it.
	if err := s.RemoveReceivable(ctx, bert, anchor); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReceivableOf(ctx, bert, anchor); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("after removing: %v", err)
	}
}

// Replacing a receivable keeps the shares that stay (and their links), and
// refuses to drop or lower a share below what is already repaid.
func TestReceivableReplace(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	anna, bram, chris := recvPerson(t, s, bert, 1, "Anna"), recvPerson(t, s, bert, 1, "Bram"), recvPerson(t, s, bert, 1, "Chris")
	anchor := recvTx(t, d, 1, -6000, "2026-11-02", "booked", "")
	in := recvTx(t, d, 1, 1500, "2026-11-04", "booked", recvIBANAnna)
	r := recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 2000}, {PersonID: bram, Amount: 2000}}}))
	annaShare := r.Shares[0].ID
	recvMust[[]ledger.Receivable](t)(s.Link(ctx, bert, in, []ledger.LinkInput{{ShareID: annaShare, Amount: 1500}}))

	_, err := s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 1000}, {PersonID: bram, Amount: 2000}}})
	recvConflict(t, "lowering Anna", err, "Anna betaalde al € 15,00 terug.")
	_, err = s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "custom",
		Shares: []ledger.ShareInput{{PersonID: bram, Amount: 2000}}})
	recvConflict(t, "dropping Anna", err, "Ontkoppel eerst de terugbetaling van Anna.")

	r = recvMust[ledger.Receivable](t)(s.SetReceivable(ctx, bert, anchor, ledger.ReceivableInput{Mode: "equal",
		Shares: []ledger.ShareInput{{PersonID: anna, Amount: 1667}, {PersonID: chris, Amount: 1667}, {PersonID: bram, Amount: 1666}}}))
	if len(r.Shares) != 3 || r.Shares[0].ID != annaShare || r.Shares[0].Linked != 1500 || r.Owed != 5000 || r.OwnShare != 1000 || r.Outstanding != 3500 {
		t.Errorf("after replacing: %+v", r)
	}
}

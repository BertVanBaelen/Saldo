package ledger_test

import (
	"context"
	"slices"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// potIBAN belongs to no demo account.
const potIBAN = "BE83363012345615"

func newPot(t *testing.T, s *ledger.Store, n ledger.NewAccount) int64 {
	t.Helper()
	n.Name = "Potje"
	a, err := s.CreateAccount(context.Background(), bert, n, demoNow)
	if err != nil {
		t.Fatal(err)
	}
	return a.ID
}

// wantBalance checks an account's amount; since "" is no estimate.
func wantBalance(t *testing.T, s *ledger.Store, what string, id, balance int64, since string, transfers int) {
	t.Helper()
	a, err := s.Account(context.Background(), bert, id, demoNow)
	if err != nil {
		t.Fatal(err)
	}
	var got ledger.Estimate
	if a.Estimate != nil {
		got = *a.Estimate
	}
	if want := (ledger.Estimate{Since: since, Transfers: transfers}); a.Balance != balance || got != want {
		t.Errorf("%s: %d %+v, want %d %+v", what, a.Balance, got, balance, want)
	}
}

func TestBalanceFollowsTransfers(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	iban := potIBAN
	pot := newPot(t, s, ledger.NewAccount{Type: "savings", IBAN: &iban})
	younger := newPot(t, s, ledger.NewAccount{Type: "savings", IBAN: &iban})
	recvTx(t, d, 1, -20000, "2026-10-05", "booked", iban)
	wantBalance(t, s, "nothing typed yet", pot, 0, "", 0)

	for _, id := range []int64{pot, younger} {
		a, err := s.SetBalance(ctx, bert, id, 100000, nil, "2026-10-02", demoNow)
		if err != nil {
			t.Fatal(err)
		}
		if *a.BalanceDate != "2026-10-02" {
			t.Errorf("balanceDate %s", *a.BalanceDate)
		}
	}
	wantBalance(t, s, "one transfer", pot, 120000, "2026-10-02", 1)

	recvTx(t, d, 1, -1, "2026-10-02", "booked", iban)
	recvTx(t, d, 1, -20, "2026-10-06", "pending", iban)
	recvTx(t, d, 1, -300, "2026-11-19", "booked", iban)  // the day after demoNow
	recvTx(t, d, 5, -4000, "2026-10-06", "booked", iban) // Partner's own account
	dollars := recvTx(t, d, 1, -50000, "2026-10-06", "booked", iban)
	if _, err := d.Exec(`UPDATE transactions SET currency = 'USD' WHERE id = ?`, dollars); err != nil {
		t.Fatal(err)
	}
	no := false
	if _, err := s.SetTransferOverride(ctx, bert, recvTx(t, d, 1, -600000, "2026-10-06", "booked", iban), &no); err != nil {
		t.Fatal(err)
	}
	wantBalance(t, s, "the rows that do not count", pot, 120000, "2026-10-02", 1)
	wantBalance(t, s, "the younger account with this IBAN", younger, 100000, "", 0)

	recvTx(t, d, 1, 5000, "2026-10-08", "booked", iban)
	wantBalance(t, s, "money back", pot, 115000, "2026-10-02", 2)
}

// On a shared account a member's estimate holds their own transfers only; once
// a balance with its own money is typed, the growth is the same for both.
func TestSharedSavings(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	iban := potIBAN
	pot := newPot(t, s, ledger.NewAccount{Type: "savings", IBAN: &iban})
	if _, err := d.Exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'member', 'edit')`, pot, partner); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetBalance(ctx, bert, pot, 100000, nil, "2026-10-02", demoNow); err != nil {
		t.Fatal(err)
	}
	recvTx(t, d, 1, -20000, "2026-10-05", "booked", iban) // Bert's own account
	recvTx(t, d, 5, -30000, "2026-10-06", "booked", iban) // Partner's
	for viewer, balance := range map[int64]int64{bert: 120000, partner: 130000} {
		a := recvMust[ledger.Account](t)(s.Account(ctx, viewer, pot, demoNow))
		if a.Balance != balance || a.Estimate == nil || *a.Estimate != (ledger.Estimate{Since: "2026-10-02", Transfers: 1}) {
			t.Errorf("viewer %d: %d %+v, want %d", viewer, a.Balance, a.Estimate, balance)
		}
	}

	put := int64(50000)
	if _, err := s.SetBalance(ctx, partner, pot, 160000, &put, "2026-11-01", demoNow); err != nil {
		t.Fatal(err)
	}
	for _, viewer := range []int64{bert, partner} {
		list := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, viewer, pot, demoNow))
		lines := []wealth.Line{list[0].Line}
		// 160000 - (100000 + 50000)
		if value, growth := list[0].Account.Balance, wealth.Growth(lines, "", "2026-11-18"); value != 160000 || growth != 10000 || list[0].Account.Estimate != nil {
			t.Errorf("viewer %d: value %d, growth %d, estimate %+v", viewer, value, growth, list[0].Account.Estimate)
		}
	}
}

func TestSetBalanceOwnMoney(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	own, tooMuch := int64(60000), int64(ledger.MaxBalance+1)
	opening := int64(100000)
	pot := newPot(t, s, ledger.NewAccount{Type: "savings", Balance: &opening, OwnIn: &own})
	list := func() []ledger.Balance { return recvMust[[]ledger.Balance](t)(s.Balances(ctx, bert, pot)) }
	if got := list(); len(got) != 1 || got[0].OwnIn == nil || *got[0].OwnIn != 60000 {
		t.Errorf("a new account: %+v", got)
	}
	// An app still open on the old version sends no own money: unknown.
	if _, err := s.SetBalance(ctx, bert, pot, 110000, nil, "", demoNow); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 1 || got[0].Balance != 110000 || got[0].OwnIn != nil {
		t.Errorf("without own money: %+v", got)
	}
	if _, err := s.SetBalance(ctx, bert, pot, 110000, &own, "", demoNow); err != nil {
		t.Fatal(err)
	}
	if got := list(); got[0].OwnIn == nil || *got[0].OwnIn != 60000 {
		t.Errorf("with own money: %+v", got)
	}

	_, err := s.SetBalance(ctx, bert, pot, 110000, &tooMuch, "", demoNow)
	wantInvalid(t, "too much", err, "Dit bedrag is te groot.")
	current := newPot(t, s, ledger.NewAccount{Type: "current"})
	_, err = s.SetBalance(ctx, bert, current, 110000, &own, "", demoNow)
	wantInvalid(t, "a current account", err, "Een zichtrekening houdt niet bij wat je zelf stortte.")
	_, err = s.CreateAccount(ctx, bert, ledger.NewAccount{Name: "X", Type: "savings", OwnIn: &own}, demoNow)
	wantInvalid(t, "own money without a balance", err, "Vul het saldo in.")
}

func TestInsertBetween(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	pot := newPot(t, s, ledger.NewAccount{Type: "savings"})
	put := func(date string, balance int64, own *int64) error {
		_, err := s.SetBalance(ctx, bert, pot, balance, own, date, demoNow)
		return err
	}
	// want is the own money per point, oldest first; -1 is unknown.
	want := func(what string, own ...int64) {
		t.Helper()
		var got []int64
		for _, b := range recvMust[[]ledger.Balance](t)(s.Balances(ctx, bert, pot)) {
			if b.OwnIn == nil {
				got = append(got, -1)
			} else {
				got = append(got, *b.OwnIn)
			}
		}
		if !slices.Equal(got, own) {
			t.Errorf("%s: own money %v, want %v", what, got, own)
		}
	}
	c := func(n int64) *int64 { return &n }
	wantInvalid(t, "first", put("2026-08-01", 100000, nil), "")
	wantInvalid(t, "last", put("2026-10-01", 200000, c(90000)), "")

	wantInvalid(t, "between, unknown", put("2026-09-01", 150000, nil), "Vul in hoeveel je zelf stortte. Er staat al een later saldo.")
	want("a refused amount changes nothing", -1, 90000)
	wantInvalid(t, "between", put("2026-09-01", 150000, c(45000)), "")
	want("between", -1, 45000, 45000)
	wantInvalid(t, "the last again", put("2026-10-01", 200000, c(50000)), "")
	want("the last again", -1, 45000, 50000)
	wantInvalid(t, "the middle again", put("2026-09-01", 150000, nil), "")
	want("a correction changes its own row only", -1, -1, 50000)
	// The next point is unknown, so nothing is taken off, not even further on.
	wantInvalid(t, "before an unknown one", put("2026-08-15", 120000, nil), "")
	want("before an unknown one", -1, -1, -1, 50000)
}

func TestInvestmentRefusals(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	total, positions := "total", "positions"
	for what, c := range map[string]struct {
		n       ledger.NewAccount
		message string
	}{
		"no tracking":           {ledger.NewAccount{Type: "investment"}, "Kies hoe je de belegging bijhoudt."},
		"positions":             {ledger.NewAccount{Type: "investment", Tracking: &positions}, "Kies hoe je de belegging bijhoudt."},
		"savings with tracking": {ledger.NewAccount{Type: "savings", Tracking: &total}, "Alleen bij een belegging kies je hoe je ze bijhoudt."},
		"another type":          {ledger.NewAccount{Type: "crypto"}, "Kies een spaarrekening, een zichtrekening of een belegging."},
	} {
		c.n.Name = "X"
		_, err := s.CreateAccount(ctx, bert, c.n, demoNow)
		wantInvalid(t, what, err, c.message)
	}
	fund := newPot(t, s, ledger.NewAccount{Type: "investment", Tracking: &total})
	if a, err := s.Account(ctx, bert, fund, demoNow); err != nil || a.Type != "investment" || a.Tracking == nil || *a.Tracking != "total" || a.State != nil {
		t.Errorf("the fund: %+v, %v", a, err)
	}

	on := true
	_, err := s.UpdateAccount(ctx, bert, fund, ledger.AccountPatch{Shared: &on}, demoNow)
	wantInvalid(t, "sharing", err, "Een belegging kun je niet delen.")
	_, err = s.Invite(ctx, bert, fund, partner, demoNow)
	wantInvalid(t, "inviting", err, "Een belegging kun je niet delen.")
	for _, dryRun := range []bool{true, false} {
		_, _, err = s.Import(ctx, bert, ledger.ImportFile{AccountID: fund}, dryRun)
		wantInvalid(t, "importing", err, "In een belegging kun je geen CSV-bestand importeren.")
	}
}

func TestSavedToInvestment(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	iban, total := potIBAN, "total"
	newPot(t, s, ledger.NewAccount{Type: "investment", Tracking: &total, IBAN: &iban})
	for account, want := range map[int64]string{1: "saved", 2: "internal"} { // 2 is a savings account: that money was saved before
		id := recvTx(t, d, account, -20000, "2026-10-05", "booked", iban)
		rows := recvMust[ledger.Page](t)(s.Transactions(ctx, bert, ledger.TxQuery{AccountID: account, From: "2026-10-05", To: "2026-10-05"})).Items
		i := slices.IndexFunc(rows, func(x ledger.Transaction) bool { return x.ID == id })
		if i < 0 || rows[i].TransferKind == nil || *rows[i].TransferKind != want {
			t.Errorf("from account %d: %+v, want %s", account, rows, want)
		}
	}
}

// The demo's Spaarrekening was typed on 2 October. Its transfers before that day
// come along, for the rows of the past, but change nothing in the value.
func TestWealth(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO accounts (id, type, source, iban, name) VALUES (60, 'savings', 'bank', ?, 'Spaar bij de bank')`, potIBAN)
	exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (60, ?, 'manager', 'edit')`, bert)
	exec(`INSERT INTO balance_snapshots (account_id, balance, date, origin) VALUES (60, 1000, '2026-10-01', 'bank'), (60, 1500, '2026-11-01', 'bank')`)
	recvTx(t, d, 1, -300, "2026-11-10", "booked", potIBAN)

	list := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, 0, demoNow))
	if got := ids(list, func(w ledger.WealthAccount) int64 { return w.Account.ID }); !slices.Equal(got, []int64{2, 3, 60}) {
		t.Fatalf("accounts %v", got)
	}
	for i, want := range []struct {
		balance   int64
		estimate  bool
		transfers int
	}{
		{1290000, true, 13}, // € 200 on the 16th of 12 of the 13 months and on 28 August; two after 2 October
		{420000, false, 0},
		{1500, false, 0}, // the bank's, without the transfer after it
	} {
		w := list[i]
		value, own := w.Line.At("2026-11-18")
		if w.Account.Balance != want.balance || value != want.balance || own != want.balance ||
			(w.Account.Estimate != nil) != want.estimate || len(w.Transfers) != want.transfers {
			t.Errorf("%s: balance %d, value %d, own %d, estimate %v, transfers %v", w.Account.Name, w.Account.Balance, value, own, w.Account.Estimate, w.Transfers)
		}
	}

	if first := list[0].Transfers[0]; first != (wealth.Transfer{Date: "2025-11-16", Amount: 20000, Count: 1}) {
		t.Errorf("the first transfer: %+v", first)
	}

	if one := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, 2, demoNow)); len(one) != 1 || one[0].Account.ID != 2 {
		t.Errorf("only account 2: %+v", one)
	}
	if none := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, 1, demoNow)); len(none) != 0 {
		t.Errorf("a current account: %+v", none)
	}
	_, err := s.Wealth(ctx, partner, 2, demoNow)
	wantErr(t, "hidden", err, apperr.ErrNotFound)
}

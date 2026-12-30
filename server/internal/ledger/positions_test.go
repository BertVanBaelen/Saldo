package ledger_test

import (
	"context"
	"database/sql"
	"slices"
	"sync"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// Invented ISINs.
const (
	isinA = "XS0000000009"
	isinB = "XS0000000017"
	isinC = "XS0000000025"
)

const million = 1_000_000 // one piece

// newETFs is an account of Bert that is kept per ETF or share.
func newETFs(t *testing.T, s *ledger.Store) int64 {
	t.Helper()
	tracking := "positions"
	return newPot(t, s, ledger.NewAccount{Type: "investment", Tracking: &tracking})
}

func first(isin string, closes ...wealth.Close) ledger.TradeInput {
	return ledger.TradeInput{Listing: &prices.Listing{ISIN: isin, Code: "ABCD.AS", Name: "Fonds " + isin}, Closes: closes}
}

func buy(in ledger.TradeInput, date string, quantity, price, costs int64) ledger.TradeInput {
	in.Date, in.Quantity, in.Price, in.Costs = date, quantity, price, costs
	return in
}

func sell(position int64, date string, quantity, price, costs int64) ledger.TradeInput {
	return buy(ledger.TradeInput{PositionID: position, Sell: true}, date, quantity, price, costs)
}

func addTrade(t *testing.T, s *ledger.Store, account int64, in ledger.TradeInput) ledger.Position {
	t.Helper()
	return recvMust[ledger.Position](t)(s.AddTrade(context.Background(), bert, account, in, demoNow))
}

func rowCount(t *testing.T, d *sql.DB, q string, args ...any) int {
	t.Helper()
	var n int
	if err := d.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Three positions, worked out by hand: a split that has no price yet, one that
// is sold, and one with pieces in millionths. Every screen's figure is their sum.
func TestPositionsAddUpToTheAccount(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	etfs := newETFs(t, s)

	split := addTrade(t, s, etfs, buy(first(isinA, wealth.Close{Date: "2025-12-01", Price: 900000}, wealth.Close{Date: "2026-11-17", Price: 1000000}), "2026-03-02", 60*million, 1000000, 0)).ID
	addTrade(t, s, etfs, buy(ledger.TradeInput{PositionID: split}, "2026-11-18", 60*million, 0, 0))
	sold := addTrade(t, s, etfs, buy(first(isinB, wealth.Close{Date: "2026-01-04", Price: 490000}, wealth.Close{Date: "2026-06-30", Price: 610000}), "2026-01-05", 10*million, 500000, 250)).ID
	addTrade(t, s, etfs, sell(sold, "2026-06-01", 10*million, 600000, 250))
	part := addTrade(t, s, etfs, buy(first(isinC, wealth.Close{Date: "2026-11-17", Price: 1251234}), "2026-03-02", 333333, 1184000, 100)).ID
	addTrade(t, s, etfs, buy(ledger.TradeInput{PositionID: part}, "2026-04-01", 1500000, 1201234, 100))

	list := recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow))
	var value, own, growth int64
	for i, want := range []struct {
		id, quantity, value, own, growth, percent, price int64
		date                                             string
	}{
		{split, 120 * million, 600000, 600000, 0, 0, 1000000, "2026-11-17"}, // 120 x € 100 is not what they are worth
		{sold, 0, 0, -9500, 9500, 189, 610000, "2026-06-30"},                // 50250 in, 59750 out
		{part, 1833333, 22939, 22166, 773, 35, 1251234, "2026-11-17"},       // 3947 + 18019 + 200 in
	} {
		p := list[i]
		if p.ID != want.id || p.Quantity != want.quantity || p.Value != want.value || p.Own != want.own || p.Growth != want.growth ||
			p.PercentTenths == nil || *p.PercentTenths != want.percent || *p.Price != want.price || *p.PriceDate != want.date || !p.Priced {
			t.Errorf("position %d: %+v, want %+v", i, p, want)
		}
		value, own, growth = value+p.Value, own+p.Own, growth+p.Growth
	}
	if value != 622939 || own != 612666 || growth != 10273 {
		t.Errorf("together %d %d %d", value, own, growth)
	}

	account := recvMust[ledger.Account](t)(s.Account(ctx, bert, etfs, demoNow))
	if account.Balance != value || account.BalanceDate == nil || *account.BalanceDate != "2026-11-17" || account.Estimate != nil {
		t.Errorf("the account: %d on %v, estimate %v", account.Balance, account.BalanceDate, account.Estimate)
	}
	w := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, etfs, demoNow))[0]
	v, o := w.Line.At("2026-11-18")
	if v != value || o != own || wealth.Growth([]wealth.Line{w.Line}, "", "2026-11-18") != growth || w.Account.Balance != value || len(w.Transfers) != 0 {
		t.Errorf("wealth: %d %d, %+v", v, o, w)
	}
	if w.PricesFrom != nil { // began on 5 January, after the first closing price of all positions
		t.Errorf("prices from %s", *w.PricesFrom)
	}
	addTrade(t, s, etfs, buy(ledger.TradeInput{PositionID: part}, "2025-11-30", million, 1000000, 0))
	w = recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, etfs, demoNow))[0]
	if w.PricesFrom == nil || *w.PricesFrom != "2025-12-01" {
		t.Errorf("prices from %v", w.PricesFrom)
	}
}

// The accounts list reads only the closing prices that count today; its amount
// is that of all of them, also when the price that counts comes after today.
func TestPositionBalanceFromFewPrices(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	c := func(date string, price int64) wealth.Close { return wealth.Close{Date: date, Price: price} }
	for what, tc := range map[string]struct {
		date    string
		closes  []wealth.Close
		balance int64
		day     string
	}{
		"no closing price yet":   {"2026-11-02", nil, 10000, "2026-11-02"},
		"the last of many":       {"2026-10-01", []wealth.Close{c("2026-10-02", 1100000), c("2026-11-16", 1200000), c("2026-11-17", 1300000)}, 13000, "2026-11-17"},
		"bought after it":        {"2026-11-18", []wealth.Close{c("2026-11-17", 1300000)}, 10000, "2026-11-18"},
		"an old one and a later": {"2026-10-01", []wealth.Close{c("2026-10-02", 1100000), c("2026-11-20", 1400000), c("2026-11-21", 1500000)}, 14000, "2026-11-20"},
		"only later ones":        {"2026-10-01", []wealth.Close{c("2026-11-20", 1400000), c("2026-11-21", 1500000)}, 14000, "2026-11-20"},
	} {
		etfs := newETFs(t, s)
		p := addTrade(t, s, etfs, buy(first(isinA, tc.closes...), tc.date, million, 1000000, 0))
		a := recvMust[ledger.Account](t)(s.Account(ctx, bert, etfs, demoNow))
		value, _ := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, etfs, demoNow))[0].Line.At("2026-11-18")
		if a.Balance != tc.balance || value != tc.balance || p.Value != tc.balance || a.BalanceDate == nil || *a.BalanceDate != tc.day || *p.PriceDate != tc.day {
			t.Errorf("%s: balance %d on %v, wealth %d, position %d on %v", what, a.Balance, *a.BalanceDate, value, p.Value, *p.PriceDate)
		}
	}
}

func TestTradeOversold(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	etfs := newETFs(t, s)
	p := addTrade(t, s, etfs, buy(first(isinA), "2026-03-01", 3*million, 1000000, 0))
	early := p.Trades[0].ID
	p = addTrade(t, s, etfs, buy(ledger.TradeInput{PositionID: p.ID}, "2026-03-03", 2*million, 1000000, 0)) // on the day of the sale: comes first
	add := func(in ledger.TradeInput) error { _, err := s.AddTrade(ctx, bert, etfs, in, demoNow); return err }
	update := func(trade int64, in ledger.TradeInput) error {
		_, err := s.UpdateTrade(ctx, bert, trade, in, demoNow)
		return err
	}

	wantInvalid(t, "6 of 5", add(sell(p.ID, "2026-03-03", 6*million, 1000000, 0)), "Op 3 maart had je er 5.")
	wantInvalid(t, "before the first", add(sell(p.ID, "2025-02-01", 1, 1000000, 0)), "Op 1 februari 2025 had je er geen.")
	wantInvalid(t, "5 of 5", add(sell(p.ID, "2026-03-03", 5*million, 1000000, 0)), "")
	wantInvalid(t, "a purchase made smaller", update(early, buy(ledger.TradeInput{}, "2026-03-01", 2_500_000, 1000000, 0)), "Op 3 maart had je er 4,5.")
	wantInvalid(t, "a purchase moved past the sale", update(early, buy(ledger.TradeInput{}, "2026-03-04", 3*million, 1000000, 0)), "Op 3 maart had je er 2.")
	wantInvalid(t, "a purchase that becomes a sale", update(early, sell(0, "2026-03-03", 333_333, 1000000, 0)), "Op 3 maart had je er 2.")
	wantInvalid(t, "a purchase deleted", s.DeleteTrade(ctx, bert, early, demoNow), "Op 3 maart had je er 2.")
	wantInvalid(t, "a later sale", add(sell(p.ID, "2026-04-01", 1, 1000000, 0)), "Op 1 april had je er geen.")

	got := recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow))[0]
	if len(got.Trades) != 3 || got.Quantity != 0 || got.Trades[0].Quantity != 3*million || got.Trades[0].Date != "2026-03-01" {
		t.Errorf("a refusal changed something: %+v", got)
	}
}

func TestTradeLimits(t *testing.T) {
	_, s := seeded(t)
	etfs := newETFs(t, s)
	const pieces, euro = 1_000_000_000 * million, 10_000
	for _, tc := range []struct {
		what    string
		in      ledger.TradeInput
		message string
	}{
		{"tomorrow", buy(first(isinA), "2026-11-19", million, euro, 0), "Kies vandaag of een dag in het verleden."},
		{"no day", buy(first(isinA), "2026-02-30", million, euro, 0), "Kies vandaag of een dag in het verleden."},
		{"a year typed as 26", buy(first(isinA), "0026-03-01", million, euro, 0), "Kies vandaag of een dag in het verleden."},
		{"before 1970", buy(first(isinA), "1969-12-31", million, euro, 0), "Kies vandaag of een dag in het verleden."},
		{"1970", buy(first(isinC), "1970-01-01", million, euro, 0), ""},
		{"nothing", buy(first(isinA), "2026-11-18", 0, euro, 0), "Vul in hoeveel stuks het zijn."},
		{"less than nothing", buy(first(isinA), "2026-11-18", -million, euro, 0), "Vul in hoeveel stuks het zijn."},
		{"too many", buy(first(isinA), "2026-11-18", pieces+1, 0, 0), "Dit aantal is te groot."},
		{"too dear", buy(first(isinA), "2026-11-18", 1, 10_000_000*euro+1, 0), "Deze prijs is te hoog."},
		{"a price below 0", buy(first(isinA), "2026-11-18", 1, -1, 0), "De prijs en de kosten kunnen niet negatief zijn."},
		{"costs below 0", buy(first(isinA), "2026-11-18", 1, 1, -1), "De prijs en de kosten kunnen niet negatief zijn."},
		{"costs too high", buy(first(isinA), "2026-11-18", 1, 1, ledger.MaxBalance+1), "Dit bedrag is te groot."},
		{"together too much", buy(first(isinA), "2026-11-18", 1001*million, 10_000_000*euro, 0), "Dit bedrag is te groot."},
		{"the most there may be", buy(first(isinA), "2026-11-18", pieces, 0, ledger.MaxBalance), ""},
		{"the dearest", buy(first(isinB), "2026-11-18", 1000*million, 10_000_000*euro, 0), ""},
	} {
		_, err := s.AddTrade(context.Background(), bert, etfs, tc.in, demoNow)
		wantInvalid(t, tc.what, err, tc.message)
	}
}

func TestTradeChangeAndDelete(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	etfs := newETFs(t, s)
	p := addTrade(t, s, etfs, buy(first(isinA, wealth.Close{Date: "2026-11-17", Price: 1184000}), "2026-03-01", 2_500_000, 1184000, 295))
	if tr := p.Trades[0]; tr.Kind != "buy" || tr.Amount != 29600 || tr.Costs != 295 || tr.Origin != "typed" || p.Name != "Fonds "+isinA || *p.ISIN != isinA || p.Exchange != "Euronext Amsterdam" {
		t.Errorf("the purchase: %+v", p)
	}
	// The ISIN is known by now: whoever asked the service for it joins, and its prices are not stored again.
	second := addTrade(t, s, etfs, buy(first(isinA, wealth.Close{Date: "2026-11-17", Price: 1}), "2026-02-01", million, 1000000, 0))
	if second.ID != p.ID || len(second.Trades) != 2 || second.Trades[0].Date != "2026-02-01" || *second.Price != 1184000 {
		t.Errorf("a second purchase: %+v", second)
	}
	other := newETFs(t, s)
	if elsewhere := addTrade(t, s, other, buy(first(isinA), "2026-02-01", million, 1000000, 0)); elsewhere.ID == p.ID {
		t.Error("two accounts share a position")
	}

	trade := p.Trades[0].ID
	changed := recvMust[ledger.Position](t)(s.UpdateTrade(ctx, bert, trade, buy(ledger.TradeInput{}, "2026-01-15", 2*million, 1000000, 100), demoNow))
	if tr := changed.Trades[0]; tr.ID != trade || tr.Date != "2026-01-15" || tr.Quantity != 2*million || tr.Price != 1000000 || tr.Amount != 20000 || tr.Costs != 100 || changed.Quantity != 3*million {
		t.Errorf("changed: %+v", changed)
	}
	_, err := s.UpdateTrade(ctx, bert, trade, buy(ledger.TradeInput{}, "2026-11-19", million, 1, 0), demoNow)
	wantInvalid(t, "changed to tomorrow", err, "Kies vandaag of een dag in het verleden.")

	// What Saxo brings (Part D) is not typed over.
	for _, origin := range []string{"saxo", "opening", "difference"} {
		if _, err := d.Exec(`UPDATE trades SET origin = ? WHERE id = ?`, origin, trade); err != nil {
			t.Fatal(err)
		}
		_, err := s.UpdateTrade(ctx, bert, trade, buy(ledger.TradeInput{}, "2026-01-15", million, 1, 0), demoNow)
		wantInvalid(t, "change "+origin, err, "Aankopen op deze rekening komen van Saxo.")
		if origin != "difference" { // that one the owner typed: TestDeleteOfABroker
			wantInvalid(t, "delete "+origin, s.DeleteTrade(ctx, bert, trade, demoNow), "Aankopen op deze rekening komen van Saxo.")
		}
	}
	if _, err := d.Exec(`UPDATE trades SET origin = 'typed' WHERE id = ?`, trade); err != nil {
		t.Fatal(err)
	}

	for _, id := range []int64{trade, second.Trades[0].ID} {
		if n := rowCount(t, d, `SELECT COUNT(*) FROM prices WHERE position_id = ?`, p.ID); n != 1 {
			t.Errorf("%d prices while there are trades", n)
		}
		if err := s.DeleteTrade(ctx, bert, id, demoNow); err != nil {
			t.Fatal(err)
		}
	}
	if list := recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow)); len(list) != 0 || rowCount(t, d, `SELECT COUNT(*) FROM prices`) != 0 {
		t.Errorf("after the last trade: %+v", list)
	}
	if a := recvMust[ledger.Account](t)(s.Account(ctx, bert, etfs, demoNow)); a.Balance != 0 || a.BalanceDate != nil {
		t.Errorf("an empty account: %d on %v", a.Balance, a.BalanceDate)
	}

	addTrade(t, s, etfs, buy(first(isinA, wealth.Close{Date: "2026-11-17", Price: 1}), "2026-02-01", million, 1000000, 0))
	if err := s.DeleteAccount(ctx, bert, etfs, "", demoNow); err != nil {
		t.Fatal(err)
	}
	if positions, trades, closes := rowCount(t, d, `SELECT COUNT(*) FROM positions`), rowCount(t, d, `SELECT COUNT(*) FROM trades`), rowCount(t, d, `SELECT COUNT(*) FROM prices`); positions != 1 || trades != 1 || closes != 0 {
		t.Errorf("after deleting the account: %d positions, %d trades, %d prices, want only the other account's", positions, trades, closes)
	}
}

// A screen that still shows a deleted ETF never writes in the one that came after it.
func TestDeletedIDsAreNotUsedAgain(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	etfs := newETFs(t, s)
	old := addTrade(t, s, etfs, buy(first(isinA), "2026-03-01", million, 1000000, 0))
	if err := s.DeleteTrade(ctx, bert, old.Trades[0].ID, demoNow); err != nil {
		t.Fatal(err)
	}
	next := addTrade(t, s, etfs, buy(first(isinB), "2026-03-01", 2*million, 1000000, 0))
	in := buy(ledger.TradeInput{PositionID: old.ID}, "2026-03-02", million, 1000000, 0)
	_, err := s.AddTrade(ctx, bert, etfs, in, demoNow)
	wantErr(t, "add", err, apperr.ErrNotFound)
	_, err = s.UpdateTrade(ctx, bert, old.Trades[0].ID, in, demoNow)
	wantErr(t, "update", err, apperr.ErrNotFound)
	wantErr(t, "delete", s.DeleteTrade(ctx, bert, old.Trades[0].ID, demoNow), apperr.ErrNotFound)
	if list := recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow)); len(list) != 1 || list[0].ID != next.ID || list[0].Quantity != 2*million || len(list[0].Trades) != 1 {
		t.Errorf("the ETF that came after: %+v", list)
	}
}

// The day of the balance is that of what is still held; closeDate is of closing
// prices only.
func TestPositionDays(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	etfs := newETFs(t, s)
	days := func(what, balance string, closes ...string) {
		t.Helper()
		if a := recvMust[ledger.Account](t)(s.Account(ctx, bert, etfs, demoNow)); *a.BalanceDate != balance {
			t.Errorf("%s: balance of %s, want %s", what, *a.BalanceDate, balance)
		}
		got := []string{}
		for _, p := range recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow)) {
			if p.CloseDate == nil {
				got = append(got, "-")
			} else {
				got = append(got, *p.CloseDate)
			}
		}
		if !slices.Equal(got, closes) {
			t.Errorf("%s: closes of %q, want %q", what, got, closes)
		}
	}
	held := addTrade(t, s, etfs, buy(first(isinA, wealth.Close{Date: "2026-11-02", Price: 1}, wealth.Close{Date: "2026-11-03", Price: 1000000}), "2026-03-01", million, 1000000, 0)).ID
	sold := addTrade(t, s, etfs, buy(first(isinB), "2026-03-01", million, 1000000, 0)).ID
	addTrade(t, s, etfs, sell(sold, "2026-11-18", million, 1000000, 0))
	days("one sold", "2026-11-03", "2026-11-03", "-")
	addTrade(t, s, etfs, buy(ledger.TradeInput{PositionID: held}, "2026-11-10", million, 1000000, 0))
	days("bought after the last close", "2026-11-10", "2026-11-03", "-")
	addTrade(t, s, etfs, sell(held, "2026-11-12", 2*million, 1000000, 0))
	days("everything sold", "2026-11-18", "2026-11-03", "-")
}

func TestTradeAccess(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	etfs, other := newETFs(t, s), newETFs(t, s)
	p := addTrade(t, s, etfs, buy(first(isinA), "2026-03-01", million, 1000000, 0))
	in := buy(ledger.TradeInput{PositionID: p.ID}, "2026-03-01", million, 1000000, 0)
	all := func(viewer int64) map[string]error {
		_, add := s.AddTrade(ctx, viewer, etfs, in, demoNow)
		_, update := s.UpdateTrade(ctx, viewer, p.Trades[0].ID, in, demoNow)
		return map[string]error{"can": s.CanTrade(ctx, viewer, etfs), "add": add, "update": update, "delete": s.DeleteTrade(ctx, viewer, p.Trades[0].ID, demoNow)}
	}
	for what, err := range all(partner) {
		wantErr(t, "hidden: "+what, err, apperr.ErrNotFound)
	}
	_, err := s.Positions(ctx, partner, etfs, demoNow)
	wantErr(t, "hidden: list", err, apperr.ErrNotFound)
	_, err = s.AddTrade(ctx, bert, other, in, demoNow)
	wantErr(t, "the position of another account", err, apperr.ErrNotFound)

	if _, err := d.Exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, ?, 'member', 'read')`, etfs, partner); err != nil {
		t.Fatal(err)
	}
	for what, err := range all(partner) {
		wantErr(t, "read-only: "+what, err, apperr.ErrForbidden)
	}
	if list := recvMust[[]ledger.Position](t)(s.Positions(ctx, partner, etfs, demoNow)); len(list) != 1 || len(list[0].Trades) != 1 {
		t.Errorf("read-only: %+v", list)
	}

	total := "total"
	for _, account := range []int64{1, 2, newPot(t, s, ledger.NewAccount{Type: "investment", Tracking: &total})} {
		wantInvalid(t, "another kind", s.CanTrade(ctx, bert, account), "Deze rekening houdt geen ETF's of aandelen bij.")
		_, err := s.Positions(ctx, bert, account, demoNow)
		wantInvalid(t, "the list of another kind", err, "Deze rekening houdt geen ETF's of aandelen bij.")
	}
}

// Two devices at once: one position per ISIN, and never more sold than held.
func TestTradesAtTheSameMoment(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	etfs := newETFs(t, s)
	atOnce := func(n int, in ledger.TradeInput) (saved int) {
		var wg sync.WaitGroup
		errs := make([]error, n)
		for i := range n {
			wg.Go(func() { _, errs[i] = s.AddTrade(ctx, bert, etfs, in, demoNow) })
		}
		wg.Wait()
		for _, err := range errs {
			if err == nil {
				saved++
			} else {
				wantInvalid(t, "at once", err, "Op 2 maart had je er 5.")
			}
		}
		return saved
	}
	if n := atOnce(5, buy(first(isinA, wealth.Close{Date: "2026-11-17", Price: 1}), "2026-03-01", million, 1000000, 0)); n != 5 {
		t.Errorf("%d of 5 purchases saved", n)
	}
	list := recvMust[[]ledger.Position](t)(s.Positions(ctx, bert, etfs, demoNow))
	if len(list) != 1 || len(list[0].Trades) != 5 || rowCount(t, d, `SELECT COUNT(*) FROM prices`) != 1 {
		t.Fatalf("five first purchases at once: %+v", list)
	}
	if n := atOnce(8, sell(list[0].ID, "2026-03-02", million, 1000000, 0)); n != 5 {
		t.Errorf("%d of 5 pieces sold", n)
	}
}

func TestPositionsAccountRefusals(t *testing.T) {
	ctx := context.Background()
	_, s := seeded(t)
	etfs := newETFs(t, s)
	const follows = "De waarde van deze belegging volgt uit je aankopen."
	tracking, amount := "positions", int64(100)
	_, err := s.SetBalance(ctx, bert, etfs, 100, nil, "", demoNow)
	wantInvalid(t, "typing a balance", err, follows)
	for what, n := range map[string]ledger.NewAccount{"balance": {Balance: &amount}, "own money": {OwnIn: &amount}} {
		n.Name, n.Type, n.Tracking = "X", "investment", &tracking
		_, err := s.CreateAccount(ctx, bert, n, demoNow)
		wantInvalid(t, "created with "+what, err, follows)
	}
	on := true
	_, err = s.UpdateAccount(ctx, bert, etfs, ledger.AccountPatch{Shared: &on}, demoNow)
	wantInvalid(t, "sharing", err, "Een belegging kun je niet delen.")
	list := recvMust[[]ledger.WealthAccount](t)(s.Wealth(ctx, bert, etfs, demoNow))
	if a := list[0]; a.Line.Start() != "" || a.PricesFrom != nil || a.Account.Tracking == nil || *a.Account.Tracking != "positions" {
		t.Errorf("without purchases: %+v", a)
	}
	if got := recvMust[[]ledger.Balance](t)(s.Balances(ctx, bert, etfs)); !slices.Equal(got, []ledger.Balance{}) {
		t.Errorf("balances: %+v", got)
	}
}

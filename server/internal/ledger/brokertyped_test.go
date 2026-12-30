package ledger_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const (
	fromSaxo    = "Aankopen op deze rekening komen van Saxo."
	otherFields = "De gegevens kloppen niet."
	noDiff      = "Er is nu geen verschil met Saxo om toe te voegen."
	tooMuch     = "Dit bedrag is te groot."
)

// at is the position of an ETF or share of the broker.
func (f *broker) at(account int64, ref string) ledger.Position {
	f.t.Helper()
	id := int64(rowCount(f.t, f.d, `SELECT id FROM positions WHERE broker_ref = ?`, ref))
	for _, p := range recvMust[[]ledger.Position](f.t)(f.s.Positions(context.Background(), bert, account, early(today))) {
		if p.ID == id {
			return p
		}
	}
	f.t.Fatalf("no position %s", ref)
	return ledger.Position{}
}

// link gives a position the prices of an ISIN; its code is that of the invented "L" and the ISIN.
func (f *broker) link(position int64, isin string, closes ...wealth.Close) ledger.Position {
	f.t.Helper()
	return recvMust[ledger.Position](f.t)(f.s.LinkPrice(context.Background(), bert, position, listing(isin), closes, early(today)))
}

func listing(isin string) prices.Listing {
	return prices.Listing{ISIN: isin, Code: "L" + isin[10:] + ".PA", Name: "Naam van de koersdienst"}
}

func closeOf(date string, price int64) wealth.Close { return wealth.Close{Date: date, Price: price} }

// differs posts a difference and fails unless the answer is this refusal ("" is none).
func (f *broker) differs(what string, account int64, in ledger.DifferenceInput, message string) {
	f.t.Helper()
	before := rowCount(f.t, f.d, `SELECT COUNT(*) FROM trades`)
	_, err := f.s.AddDifference(context.Background(), bert, account, in, early(today))
	wantInvalid(f.t, what, err, message)
	if n := rowCount(f.t, f.d, `SELECT COUNT(*) FROM trades`); message != "" && n != before {
		f.t.Errorf("%s: refused, and %d trades", what, n-before)
	}
}

// changed fails unless the difference is refused because it is another one by now.
func (f *broker) changed(what string, account int64, in ledger.DifferenceInput) {
	f.t.Helper()
	before := rowCount(f.t, f.d, `SELECT COUNT(*) FROM trades`)
	_, err := f.s.AddDifference(context.Background(), bert, account, in, early(today))
	var conflict *apperr.ConflictError
	if !errors.As(err, &conflict) || conflict.Message != "Het verschil met Saxo is intussen veranderd. Kijk het opnieuw na." {
		f.t.Errorf("%s: %v", what, err)
	}
	if n := rowCount(f.t, f.d, `SELECT COUNT(*) FROM trades`); n != before {
		f.t.Errorf("%s: %d trades stored", what, n-before)
	}
}

// A price is linked, then another one. The "Beginstand" is worked out again, but for an
// amount the owner typed.
func TestLinkPrice(t *testing.T) {
	ctx := context.Background()
	// 100 pieces from before the history, and 10 bought in it at € 110: a "Beginstand" on
	// 5 January at € 110, the only price there is, so € 11.000.
	f := newBroker(t)
	id := f.fetch(today, "", rows(row("buy", "T0", other, "2026-01-05", 1, 100), row("buy", "T1", etf, "2026-03-02", 10, 110000)),
		open(other, "2026-01-05", 1), open(etf, "2024-05-06", 100), open(etf, "2026-03-02", 10))
	f.wants("before", "11/Etf 110 | opening 2026-01-05 100 1100000 | buy 2026-03-02 10 110000", "12/Etf 1 | buy 2026-01-05 1 100")
	p := f.at(id, etf)

	first := []wealth.Close{closeOf("2025-12-30", 1000000), closeOf("2026-01-06", 1300000), closeOf("2026-11-17", 1200000)}
	for _, x := range []struct {
		what               string
		typed              int64 // what the owner says the "Beginstand" cost, 0 is nothing
		isin, exchange     string
		closes             []wealth.Close
		price, amount      int64 // of the "Beginstand"
		value, own, growth int64
	}{
		// 6 days before it the closing price was € 100: 100 x 100 = € 10.000. Worth 110 x € 120 = € 13.200, in 10.000 + 1.100
		{"a first price", 0, isinA, "Euronext Parijs", first, 1000000, 1000000, 1320000, 1110000, 210000},
		// The first price after it is the close of 2 February, € 50: € 5.000. Worth 110 x € 60 = € 6.600, in 5.000 + 1.100
		{"another ISIN", 0, isinB, "Euronext Parijs", []wealth.Close{closeOf("2026-02-02", 500000), closeOf("2026-11-17", 600000)}, 500000, 500000, 660000, 610000, 50000},
		// No close before the purchase at € 110: € 11.000. Worth 110 x € 60, in 11.000 + 1.100
		{"prices that begin later", 0, isinC, "Euronext Parijs", []wealth.Close{closeOf("2026-11-17", 600000)}, 1100000, 1100000, 660000, 1210000, -550000},
		// € 9.000 typed stays; worth 13.200, in 9.000 + 1.100
		{"with an amount that was typed", 900000, isinA, "Euronext Parijs", first, 1000000, 900000, 1320000, 1010000, 310000},
		{"and another ISIN again", 0, isinB, "Euronext Parijs", []wealth.Close{closeOf("2026-02-02", 500000), closeOf("2026-11-17", 600000)}, 500000, 900000, 660000, 1010000, -350000},
	} {
		if x.typed != 0 {
			recvMust[ledger.Position](t)(f.s.SetTradeAmount(ctx, bert, f.at(id, etf).Trades[0].ID, x.typed, early(today)))
		}
		got := f.link(p.ID, x.isin, x.closes...)
		o := got.Trades[0]
		if o.Origin != "opening" || o.Date != "2026-01-05" || o.Quantity != 100*million || o.Price != x.price || o.Amount != x.amount || o.Costs != 0 {
			t.Errorf("%s: the \"Beginstand\" %+v", x.what, o)
		}
		if got.Value != x.value || got.Own != x.own || got.Growth != x.growth || !got.Priced {
			t.Errorf("%s: %+v", x.what, got)
		}
		if got.ID != p.ID || *got.ISIN != x.isin || got.Exchange != x.exchange || got.Name != "Fonds 11/Etf" || *got.BrokerQuantity != 110*million || len(got.Trades) != 2 {
			t.Errorf("%s: %+v", x.what, got)
		}
		if b := got.Trades[1]; b.Price != 1100000 || b.Amount != 110000 {
			t.Errorf("%s: the purchase changed: %+v", x.what, b)
		}
		if n := f.text(`SELECT GROUP_CONCAT(date || ' ' || price) FROM (SELECT * FROM prices ORDER BY position_id, date)`); n != joined(x.closes) {
			t.Errorf("%s: prices %s, want only %s", x.what, n, joined(x.closes))
		}
		if n := f.text(`SELECT code || ' ' || answered_at FROM positions WHERE id = ?`, p.ID); n != listing(x.isin).Code+" 2026-11-18T03:10:00Z" {
			t.Errorf("%s: %s", x.what, n)
		}
	}

	// The gain from before the first day is in "Alles" only: 100 x (50 - 90) = - € 4.000 of the - € 3.500.
	line := recvMust[[]ledger.WealthAccount](t)(f.s.Wealth(ctx, bert, id, early(today)))[0].Line
	if all, year := wealth.Growth([]wealth.Line{line}, "", today), wealth.Growth([]wealth.Line{line}, "2025-11-18", today); all != -350000 || year != 50000 {
		t.Errorf("growth %d, of a year %d", all, year)
	}

	// The same ETF twice on the account, as on two exchanges, each with its own prices.
	if got := f.link(f.at(id, other).ID, isinB, closeOf("2026-11-17", 700000)); *got.ISIN != isinB || got.Value != 7000 {
		t.Errorf("a second position of one ISIN: %+v", got)
	}
	if got := f.at(id, etf); got.Value != 660000 {
		t.Errorf("the first one: %+v", got)
	}

	// The next fetch leaves the price and the "Beginstand" as they are.
	f.fetch("2026-11-19", "2026-11-11", nil, open(other, "2026-01-05", 1), open(etf, "2024-05-06", 110))
	if got := f.at(id, etf); got.Trades[0].Amount != 900000 || got.Value != 660000 || *got.ISIN != isinB {
		t.Errorf("after a fetch: %+v", got)
	}
}

func joined(closes []wealth.Close) string {
	var list []string
	for _, c := range closes {
		list = append(list, fmt.Sprint(c.Date, " ", c.Price))
	}
	return strings.Join(list, ",")
}

// Who may link, and what: not what was typed, and nothing at all when a price cannot be right.
func TestLinkPriceRefused(t *testing.T) {
	ctx := context.Background()
	f := newBroker(t)
	id := f.fetch(today, "", rows(row("buy", "T1", etf, "2026-03-02", 10, 110000)), open(etf, "2024-05-06", 100), open(etf, "2026-03-02", 10))
	p := f.at(id, etf)
	mine := newETFs(t, f.s)
	typed := addTrade(t, f.s, mine, buy(first(isinA, closeOf("2026-11-17", 1)), "2026-03-02", million, 1000000, 0))
	linking := func(viewer, position int64, closes ...wealth.Close) (error, error) {
		_, symbol := f.s.BrokerSymbol(ctx, viewer, position)
		_, link := f.s.LinkPrice(ctx, viewer, position, listing(isinB), closes, early(today))
		return symbol, link
	}
	before := f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', id, isin, code, answered_at)) FROM positions`)
	refused := func(what string, viewer, position int64, want error) {
		t.Helper()
		symbol, link := linking(viewer, position, closeOf("2026-11-17", 1200000))
		if want == nil {
			const own = "De ISIN van deze ETF of dit aandeel typte je zelf. Verwijder de aankoop en typ ze opnieuw."
			wantInvalid(t, what, symbol, own)
			wantInvalid(t, what, link, own)
			return
		}
		wantErr(t, what, symbol, want)
		wantErr(t, what, link, want)
	}
	refused("typed", bert, typed.ID, nil)
	refused("none", bert, 999999, apperr.ErrNotFound)
	refused("someone else's", partner, p.ID, apperr.ErrNotFound)
	refused("someone else's, typed", partner, typed.ID, apperr.ErrNotFound)
	f.exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, 2, 'member', 'read')`, id)
	refused("only to look at", partner, p.ID, apperr.ErrForbidden)

	_, link := linking(bert, p.ID, closeOf("2026-11-17", 100_000_000_001)) // the "Beginstand" has the price of the purchase, before it
	wantInvalid(t, "within the bounds", link, "")
	_, link = linking(bert, p.ID, closeOf("2026-03-02", 100_000_000_001))
	wantInvalid(t, "a \"Beginstand\" over them", link, "Deze prijs is te hoog.")
	if got := f.at(id, etf); *got.Price != 100_000_000_001 {
		t.Errorf("a refusal changed the prices: %+v", got)
	}
	f.exec(`UPDATE positions SET isin = NULL, code = NULL, answered_at = NULL WHERE broker_ref IS NOT NULL`)
	if after := f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', id, isin, code, answered_at)) FROM positions`); after != before {
		t.Errorf("before %s, after %s", before, after)
	}

	if symbol, err := f.s.BrokerSymbol(ctx, bert, p.ID); symbol != "F11:xams" || err != nil {
		t.Errorf("the symbol: %q, %v", symbol, err)
	}
	f.exec(`UPDATE positions SET broker_symbol = NULL`)
	if symbol, err := f.s.BrokerSymbol(ctx, bert, p.ID); symbol != "" || err != nil {
		t.Errorf("without a symbol: %q, %v", symbol, err)
	}
}

func TestDifference(t *testing.T) {
	ctx := context.Background()
	in := func(position int64, pieces float64, date string, cents int64) ledger.DifferenceInput {
		return ledger.DifferenceInput{PositionID: position, Quantity: int64(pieces * million), Date: date, Amount: cents}
	}
	f := newBroker(t)
	id := f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", 60, 600000)), open(etf, "2026-03-02", 120))
	p := f.at(id, etf)
	const bought = " | buy 2026-03-02 60 600000"

	f.changed("half of it", id, in(p.ID, 30, "2026-11-13", 0))
	f.changed("the other way", id, in(p.ID, -60, "2026-11-13", 0))
	f.changed("nothing", id, in(p.ID, 0, "2026-11-13", 0))
	f.differs("tomorrow", id, in(p.ID, 60, "2026-11-19", 0), "Kies vandaag of een dag in het verleden.")
	f.differs("no day", id, in(p.ID, 60, "", 0), "Kies vandaag of een dag in het verleden.")
	f.differs("less than nothing", id, in(p.ID, 60, "2026-11-13", -1), "Het bedrag kan niet negatief zijn.")
	f.differs("too much", id, in(p.ID, 60, "2026-11-13", ledger.MaxBalance+1), tooMuch)

	// Saxo has more: a purchase. Posted twice, the second finds nothing left to settle.
	f.differs("a split", id, in(p.ID, 60, "2026-11-13", 0), "")
	f.wants("a split", "11/Etf 120"+bought+" | difference 2026-11-13 60 0")
	if d := f.at(id, etf); d.Quantity != 120*million || d.Trades[1].Kind != "buy" || d.Trades[1].Price != 0 || d.Trades[1].Costs != 0 {
		t.Errorf("a split: %+v", d)
	}
	f.changed("twice", id, in(p.ID, 60, "2026-11-13", 0))
	f.differs("no difference", id, in(p.ID, 0, "2026-11-13", 0), noDiff)

	// A screen left open overnight: Saxo has 7 more since.
	f.fetch("2026-11-15", "2026-11-07", nil, open(etf, "2026-03-02", 127))
	f.fetch("2026-11-16", "2026-11-08", nil, open(etf, "2026-03-02", 113))
	f.changed("seen the night before", id, in(p.ID, 7, "2026-11-13", 10000))
	// Saxo has 7 fewer: a sale, for € 100. What came in for them is no price.
	f.differs("fewer", id, in(p.ID, -7, "2026-11-13", 10000), "")
	f.wants("fewer", "11/Etf 113"+bought+" | difference 2026-11-13 60 0 | difference 2026-11-13 7 10000")
	if d := f.at(id, etf).Trades[2]; d.Kind != "sell" || d.Price != 0 || d.Amount != 10000 || d.Costs != 0 {
		t.Errorf("fewer: %+v", d)
	}
	// Moved in from elsewhere, for € 1.234,56: what a piece was worth that day is not known.
	f.fetch("2026-11-17", "2026-11-09", nil, open(etf, "2026-03-02", 118))
	got := recvMust[ledger.Position](t)(f.s.AddDifference(ctx, bert, id, in(p.ID, 5, today, 123456), early(today)))
	if d := got.Trades[3]; d.Origin != "difference" || d.Kind != "buy" || d.Date != today || d.Price != 0 || d.Amount != 123456 || got.Own != 600000-10000+123456 || got.Quantity != 118*million {
		t.Errorf("moved in: %+v", got)
	}

	// Without a count there is nothing to compare with, nor on an account that is typed.
	unread := open(etf, "2026-03-02", 0)
	unread.Unusable = true
	f.fetch(today, "2026-11-10", nil, unread)
	f.differs("not counted", id, in(p.ID, 5, "2026-11-13", 0), noDiff)
	mine := newETFs(t, f.s)
	typed := addTrade(t, f.s, mine, buy(first(isinA), "2026-03-02", million, 1000000, 0))
	f.differs("typed", mine, in(typed.ID, 1, "2026-11-13", 0), noDiff)

	for what, x := range map[string]struct {
		viewer, account, position int64
	}{
		"someone else's":             {partner, id, p.ID},
		"of another account":         {bert, mine, p.ID},
		"no position":                {bert, id, 999999},
		"no account":                 {bert, 999999, p.ID},
		"someone else's, not Saxo's": {partner, mine, typed.ID},
	} {
		_, err := f.s.AddDifference(ctx, x.viewer, x.account, in(x.position, 1, "2026-11-13", 0), early(today))
		wantErr(t, what, err, apperr.ErrNotFound)
	}
	f.exec(`INSERT INTO account_access (account_id, user_id, role, permission) VALUES (?, 2, 'member', 'read')`, id)
	_, err := f.s.AddDifference(ctx, partner, id, in(p.ID, 1, "2026-11-13", 0), early(today))
	wantErr(t, "only to look at", err, apperr.ErrForbidden)
}

// The pieces are looked at on the day of a sale, and nowhere else.
func TestDifferencePieces(t *testing.T) {
	f := newBroker(t)
	id := f.fetch(today, "", rows(
		row("buy", "T1", etf, "2026-03-02", 10, 100000), row("sell", "T2", etf, "2026-05-04", 10, 110000), row("buy", "T3", etf, "2026-06-01", 10, 120000),
		row("buy", "T4", other, "2026-03-02", 10, 100000), row("sell", "T5", other, "2026-05-04", 15, 180000)),
		open(etf, "2026-06-01", 5))
	p := f.at(id, etf)
	fewer := func(date string) ledger.DifferenceInput {
		return ledger.DifferenceInput{PositionID: p.ID, Quantity: -5 * million, Date: date, Amount: 60000}
	}
	f.differs("before the first", id, fewer("2026-03-01"), "Op 1 maart had je er geen.")
	f.differs("all sold that day", id, fewer("2026-05-04"), "Op 4 mei had je er 10.")
	f.differs("none left", id, fewer("2026-05-31"), "Op 31 mei had je er geen.")
	f.differs("held then, short later", id, fewer("2026-03-02"), "")
	f.wants("held then", "11/Etf 5 | buy 2026-03-02 10 100000 | difference 2026-03-02 5 60000 | sell 2026-05-04 10 110000 | buy 2026-06-01 10 120000",
		"12/Etf 0 | buy 2026-03-02 10 100000 | sell 2026-05-04 15 180000")

	// 15 sold of 10: a purchase of the other 5 puts that right, but not one after the sale.
	short := f.at(id, other)
	if short.Quantity != -5*million || short.Growth != 0 || short.Oversold == nil || *short.Oversold != "2026-05-04" {
		t.Fatalf("not short: %+v", short)
	}
	missing := func(date string) ledger.DifferenceInput {
		return ledger.DifferenceInput{PositionID: short.ID, Quantity: 5 * million, Date: date, Amount: 50000}
	}
	f.differs("after the sale", id, missing("2026-05-05"), "Kies 4 mei of een vroegere dag: toen verkocht je meer dan Saldo had.")
	f.differs("short", id, missing("2026-05-04"), "")
	if got := f.at(id, other); got.Quantity != 0 || got.Growth != 180000-100000-50000 || got.Oversold != nil {
		t.Errorf("put right: %+v", got)
	}
}

// A split settled with 0 is neither gain nor loss: not on its day, when its first new price
// is still to come, and not after it.
func TestDifferenceSplitIsNoGrowth(t *testing.T) {
	for what, x := range map[string]struct {
		before, after float64
		old, new      int64 // the price of a piece
	}{
		"60 to 120": {60, 120, 1100000, 550000}, // 60 x € 110 = 120 x € 55 = € 6.600
		"120 to 60": {120, 60, 550000, 1100000},
	} {
		for _, first := range []string{"2026-11-16", "2026-11-17"} { // the first new close: of the day itself, or the day after
			f := newBroker(t)
			id := f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", x.before, 600000)), open(etf, "2026-03-02", x.before)) // € 6.000 in
			p := f.at(id, etf)
			f.link(p.ID, isinA, closeOf("2026-11-12", x.old), closeOf("2026-11-13", x.old))
			f.fetch("2026-11-17", "2026-11-09", nil, open(etf, "2026-03-02", x.after))
			f.differs(what, id, ledger.DifferenceInput{PositionID: p.ID, Quantity: int64((x.after - x.before) * million), Date: "2026-11-16"}, "")
			growth := func(when string) {
				t.Helper()
				for _, day := range []string{"2026-11-15", "2026-11-16", "2026-11-17", today} {
					if got := f.growth(id, day); got != 60000 {
						t.Errorf("%s, %s: a growth of %d on %s, want 60000", what, when, got, day)
					}
				}
			}
			growth("no new price yet")
			f.exec(`INSERT INTO prices (position_id, date, price) VALUES (?, ?, ?)`, p.ID, first, x.new)
			growth("a new price on " + first)
			// From then on the new pieces count, at the new price: € 1 more each.
			f.exec(`INSERT INTO prices (position_id, date, price) VALUES (?, ?, ?)`, p.ID, today, x.new+10000)
			if got, want := f.growth(id, today), 60000+int64(x.after)*100; got != want {
				t.Errorf("%s: a growth of %d after another price, want %d", what, got, want)
			}
		}
	}
}

// What can be typed again of a trade depends on where it came from, and on nothing else.
func TestChangeTradeByOrigin(t *testing.T) {
	ctx := context.Background()
	for _, state := range []string{"new", "on", "ended", "off"} {
		f := newBroker(t)
		id := f.fetch(today, "", rows(row("sell", "T1", etf, "2026-03-02", 50, 600000)), open(etf, "2024-05-06", 170))
		p := f.at(id, etf)
		f.exec(`UPDATE broker_links SET state = ?`, state)
		f.exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount, origin) VALUES (?, 'buy', '2026-11-16', 60000000, 0, 0, 'difference')`, p.ID)
		f.exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount) VALUES (?, 'buy', '2026-11-17', 1000000, 1000000, 10000)`, p.ID)
		trade := map[string]int64{}
		for _, x := range f.at(id, etf).Trades {
			trade[x.Origin] = x.ID
		}
		all := func() string {
			return f.text(`SELECT GROUP_CONCAT(CONCAT_WS(' ', origin, kind, date, quantity, price, amount, costs, amount_typed), '; ') FROM trades`)
		}
		amount := func(origin string, cents int64) error {
			_, err := f.s.SetTradeAmount(ctx, bert, trade[origin], cents, early(today))
			return err
		}
		costs := func(origin string, cents int64) error {
			_, err := f.s.SetTradeCosts(ctx, bert, trade[origin], cents, early(today))
			return err
		}
		five := func(origin string) error {
			_, err := f.s.UpdateTrade(ctx, bert, trade[origin], buy(ledger.TradeInput{}, "2026-11-17", 2*million, 1000000, 0), early(today))
			return err
		}
		before := all()
		// 170 now and 50 sold: 220 on the first day, at the € 120 of that sale
		if before != "saxo sell 2026-03-02 50000000 1200000 600000 0 0; opening buy 2026-03-02 220000000 1200000 2640000 0 0; difference buy 2026-11-16 60000000 0 0 0 0; typed buy 2026-11-17 1000000 1000000 10000 0 0" {
			t.Fatalf("%s: %s", state, before)
		}
		wantInvalid(t, "the amount of a trade of Saxo", amount("saxo", 1), fromSaxo)
		wantInvalid(t, "the amount of a typed one", amount("typed", 1), otherFields)
		wantInvalid(t, "the costs of a \"Beginstand\"", costs("opening", 1), fromSaxo)
		wantInvalid(t, "the costs of a difference", costs("difference", 1), fromSaxo)
		wantInvalid(t, "only the costs of a typed one", costs("typed", 1), otherFields)
		for _, origin := range []string{"saxo", "opening", "difference"} {
			wantInvalid(t, "all of "+origin, five(origin), fromSaxo)
		}
		for origin, change := range map[string]func(string, int64) error{"saxo": costs, "opening": amount, "difference": amount} {
			wantInvalid(t, "too much for "+origin, change(origin, ledger.MaxBalance+1), tooMuch)
			negative := "Het bedrag kan niet negatief zijn."
			if origin == "saxo" {
				negative = "De prijs en de kosten kunnen niet negatief zijn."
			}
			wantInvalid(t, "less than nothing for "+origin, change(origin, -1), negative)
		}
		for _, who := range []int64{trade["saxo"], trade["opening"], trade["difference"], 999999} {
			_, a := f.s.SetTradeAmount(ctx, partner, who, 1, early(today))
			_, c := f.s.SetTradeCosts(ctx, partner, who, 1, early(today))
			wantErr(t, "someone else's amount", a, apperr.ErrNotFound)
			wantErr(t, "someone else's costs", c, apperr.ErrNotFound)
		}
		if after := all(); after != before {
			t.Errorf("%s: refused, and changed\nfrom %s\nto   %s", state, before, after)
		}

		// € 1.500 for 60 pieces is no price: they were worth the € 100 of the purchase a day
		// later. The "Beginstand" keeps its price.
		wantInvalid(t, "costs of Saxo", costs("saxo", 295), "")
		wantInvalid(t, "what the \"Beginstand\" cost", amount("opening", 2000000), "")
		wantInvalid(t, "what the difference cost", amount("difference", 150000), "")
		wantInvalid(t, "a typed one", five("typed"), "")
		if got, want := all(), "saxo sell 2026-03-02 50000000 1200000 600000 295 0; opening buy 2026-03-02 220000000 1200000 2000000 0 1; difference buy 2026-11-16 60000000 1000000 150000 0 1; typed buy 2026-11-17 2000000 1000000 20000 0 0"; got != want {
			t.Errorf("%s:\n got %s\nwant %s", state, got, want)
		}
		wantInvalid(t, "a difference for nothing after all", amount("difference", 0), "")
		if got := f.at(id, etf).Trades[2]; got.Price != 0 || got.Amount != 0 || got.Origin != "difference" {
			t.Errorf("%s: for nothing: %+v", state, got)
		}

		wantInvalid(t, "delete one of Saxo", f.s.DeleteTrade(ctx, bert, trade["saxo"], early(today)), fromSaxo)
		wantInvalid(t, "delete a \"Beginstand\"", f.s.DeleteTrade(ctx, bert, trade["opening"], early(today)), fromSaxo)
		wantErr(t, "delete someone else's", f.s.DeleteTrade(ctx, partner, trade["difference"], early(today)), apperr.ErrNotFound)
		wantInvalid(t, "delete the difference", f.s.DeleteTrade(ctx, bert, trade["difference"], early(today)), "")
		wantInvalid(t, "delete the typed one", f.s.DeleteTrade(ctx, bert, trade["typed"], early(today)), "")
		if got := f.at(id, etf); len(got.Trades) != 2 || got.Quantity != 170*million {
			t.Errorf("%s: deleted: %+v", state, got)
		}
	}
}

// Changing an amount or costs, or deleting a difference, never fails on pieces that were
// already missing, and an ETF of the broker outlives its last trade.
func TestDeleteOfABroker(t *testing.T) {
	ctx := context.Background()
	f := newBroker(t)
	id := f.fetch(today, "", rows(row("buy", "T1", etf, "2026-03-02", 10, 100000), row("sell", "T2", etf, "2026-05-04", 15, 180000)), open(other, "2026-03-05", 7))
	add := func(ref string, pieces int64) int64 {
		p := recvMust[ledger.Position](t)(f.s.AddDifference(ctx, bert, id, ledger.DifferenceInput{PositionID: f.at(id, ref).ID, Quantity: pieces * million, Date: "2026-03-03", Amount: 50000}, early(today)))
		return p.Trades[slices.IndexFunc(p.Trades, func(x ledger.Trade) bool { return x.Origin == "difference" })].ID
	}
	settled := add(etf, 5)
	wantInvalid(t, "without it 15 are sold of 10", f.s.DeleteTrade(ctx, bert, settled, early(today)), "")
	p := f.at(id, etf)
	if p.Quantity != -5*million || *p.BrokerQuantity != 0 || len(p.Trades) != 2 {
		t.Errorf("the difference is not shown again: %+v", p)
	}
	_, err := f.s.SetTradeCosts(ctx, bert, p.Trades[1].ID, 295, early(today))
	wantInvalid(t, "costs while pieces are missing", err, "")

	// Saxo still counts 7 pieces of it, and its price is linked.
	only := f.at(id, other).ID
	f.link(only, isinA, closeOf("2026-11-17", 1200000))
	wantInvalid(t, "the only line", f.s.DeleteTrade(ctx, bert, add(other, 7), early(today)), "")
	got := f.at(id, other)
	if got.ID != only || len(got.Trades) != 0 || got.Quantity != 0 || *got.BrokerQuantity != 7*million || !got.Priced || *got.CloseDate != "2026-11-17" {
		t.Errorf("without a line: %+v", got)
	}
	if a := recvMust[ledger.Account](t)(f.s.Account(ctx, bert, id, early(today))); a.Balance != 0 {
		t.Errorf("the account is worth %d", a.Balance)
	}

	// The same for a purchase typed on it after unlinking; one of the owner's own ISIN goes along.
	f.exec(`UPDATE broker_links SET state = 'off'`)
	f.exec(`UPDATE positions SET broker_quantity = NULL`)
	add2 := func(in ledger.TradeInput) ledger.Position {
		return recvMust[ledger.Position](t)(f.s.AddTrade(ctx, bert, id, buy(in, "2026-11-17", million, 1000000, 0), early(today)))
	}
	onBroker, own := add2(ledger.TradeInput{PositionID: only}), add2(first(isinB))
	for _, x := range []ledger.Position{onBroker, own} {
		wantInvalid(t, "typed", f.s.DeleteTrade(ctx, bert, x.Trades[0].ID, early(today)), "")
	}
	if got, want := f.text(`SELECT GROUP_CONCAT(id) FROM (SELECT id FROM positions ORDER BY id)`), fmt.Sprintf("%d,%d", min(p.ID, only), max(p.ID, only)); got != want {
		t.Errorf("positions %s, want %s", got, want)
	}

	// Linked again, and Saxo has none of it any more: the next fetch cleans up.
	f.exec(`UPDATE broker_links SET state = 'on'`)
	f.fetch("2026-11-19", "2026-11-11", nil)
	f.wants("cleaned up", "11/Etf 0 | buy 2026-03-02 10 100000 | sell 2026-05-04 15 180000+295")
}

// While Saxo is linked nothing can be typed on its account; after unlinking it can, and the
// first good fetch after linking again replaces it.
func TestTypedOnTheAccountOfABroker(t *testing.T) {
	ctx := context.Background()
	f := newBroker(t)
	id := f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", 10, 100000)), open(etf, "2026-03-02", 10))
	p := f.at(id, etf)
	mine := newETFs(t, f.s)
	in := buy(ledger.TradeInput{PositionID: p.ID}, "2026-11-13", 2*million, 1000000, 0)
	for _, state := range []string{"new", "on", "ended", "off"} {
		f.exec(`UPDATE broker_links SET state = ?`, state)
		want := fromSaxo
		if state == "off" {
			want = ""
		}
		_, add := f.s.AddTrade(ctx, bert, id, in, early(today))
		_, fresh := f.s.AddTrade(ctx, bert, id, buy(first(isinB), "2026-11-13", million, 1000000, 0), early(today))
		wantInvalid(t, state+": may type", f.s.MayType(ctx, id), want)
		wantInvalid(t, state+": a purchase", add, want)
		wantInvalid(t, state+": a new ISIN", fresh, want)
		wantInvalid(t, state+": another account", f.s.MayType(ctx, mine), "")
	}
	if got := f.at(id, etf); got.Quantity != 12*million {
		t.Errorf("typed: %+v", got)
	}
	f.exec(`UPDATE broker_links SET state = 'on'`)
	f.fetch(today, "2026-11-07", rows(row("buy", "T2", etf, "2026-11-13", 2, 20100)), open(etf, "2026-03-02", 12))
	f.wants("replaced", "11/Etf 12 | buy 2026-03-02 10 100000 | buy 2026-11-13 2 20100")
}

// 100 pieces at a flat € 120, and 50 that came from another broker on a Saturday, where
// they were bought for € 2.500: what was paid is no price.
func TestDifferenceMovedIn(t *testing.T) {
	ctx := context.Background()
	const saturday = "2026-11-14"
	flat := func(price int64) (list []wealth.Close) {
		for _, day := range []string{"2025-11-18", "2026-03-02", "2026-05-14", "2026-08-03", "2026-11-13", "2026-11-16", "2026-11-17"} {
			list = append(list, closeOf(day, price))
		}
		return list
	}
	for _, first := range []string{"linked first", "settled first"} {
		f := newBroker(t)
		id := f.fetch("2026-11-13", "", rows(row("buy", "T1", etf, "2025-12-01", 100, 1200000)), open(etf, "2025-12-01", 100))
		p := f.at(id, etf)
		if first == "linked first" {
			f.link(p.ID, isinA, flat(1200000)...)
		}
		f.fetch("2026-11-15", "2026-11-06", nil, open(etf, "2025-12-01", 150))
		f.differs(first, id, ledger.DifferenceInput{PositionID: p.ID, Quantity: 50 * million, Date: saturday, Amount: 250000}, "")
		if first == "settled first" {
			if d := f.at(id, etf); d.Trades[1].Price != 0 || d.Value != 1450000 || d.Growth != 0 {
				t.Errorf("without a price it is worth its own money: %+v", d)
			}
			f.link(p.ID, isinA, flat(1200000)...)
		}
		moved := func() ledger.Trade { return f.at(id, etf).Trades[1] }
		line := func() []wealth.Line {
			return []wealth.Line{recvMust[[]ledger.WealthAccount](t)(f.s.Wealth(ctx, bert, id, early(today)))[0].Line}
		}
		is := func(what, day string, value, all, half int64) {
			t.Helper()
			from, _ := wealth.PeriodStart("6m", day)
			got, _ := wealth.At(line(), day)
			if a, h := wealth.Growth(line(), "", day), wealth.Growth(line(), from, day); got != value || a != all || h != half {
				t.Errorf("%s, %s, on %s: worth %d, growth %d, of 6 months %d; want %d, %d and %d", first, what, day, got, a, h, value, all, half)
			}
		}
		if d := moved(); d.Price != 1200000 || d.Amount != 250000 || d.Origin != "difference" {
			t.Errorf("%s: %+v", first, d)
		}
		// 150 x € 120 = € 18.000, in 12.000 + 2.500: € 3.500 from before that day
		is("flat", saturday, 1800000, 350000, 0)
		is("flat", today, 1800000, 350000, 0)
		for _, end := range []string{saturday, today} {
			for _, point := range wealth.Chart(line(), "", end) {
				if want := map[bool]int64{true: 1800000, false: 1200000}[point.Date >= saturday]; point.Value != want {
					t.Errorf("%s: the chart has %d on %s, want %d", first, point.Value, point.Date, want)
				}
			}
		}

		// For nothing after all, and then for € 2.500 again. Free pieces count from the next price.
		set := func(cents int64) {
			t.Helper()
			recvMust[ledger.Position](t)(f.s.SetTradeAmount(ctx, bert, moved().ID, cents, early(today)))
		}
		set(0)
		if d := moved(); d.Price != 0 || d.Amount != 0 {
			t.Errorf("%s: for nothing: %+v", first, d)
		}
		is("for nothing", saturday, 1200000, 0, 0)
		f.link(p.ID, isinA, flat(1200000)...)
		if d := moved(); d.Price != 0 {
			t.Errorf("%s: linking gave free pieces a price: %+v", first, d)
		}
		set(250000)
		if d := moved(); d.Price != 1200000 || d.Amount != 250000 {
			t.Errorf("%s: for € 2.500 again: %+v", first, d)
		}
		is("again", today, 1800000, 350000, 0)

		// € 10 more a piece is the growth of the period too: 150 x 10 = € 1.500.
		f.exec(`INSERT INTO prices (position_id, date, price) VALUES (?, ?, 1300000)`, p.ID, today)
		is("up", today, 1950000, 500000, 150000)

		// It was another ETF, at € 60: 150 x 60 = 9.000, in 14.500; 50 x 60 - 2.500 = 500 from before
		// that day, and 100 x (60 - 120) from the first one.
		f.link(p.ID, isinB, flat(600000)...)
		if d := moved(); d.Price != 600000 || d.Amount != 250000 {
			t.Errorf("%s: another ETF: %+v", first, d)
		}
		is("another ETF", today, 900000, -550000, 0)
	}
}

// 10 of 100 pieces moved out, for € 500: what came in is no price either.
func TestDifferenceMovedOut(t *testing.T) {
	f := newBroker(t)
	id := f.fetch("2026-11-13", "", rows(row("buy", "T1", etf, "2026-03-02", 100, 1200000)), open(etf, "2026-03-02", 100))
	p := f.link(f.at(id, etf).ID, isinA, closeOf("2026-11-13", 1200000))
	f.fetch("2026-11-15", "2026-11-06", nil, open(etf, "2026-03-02", 90))
	f.differs("moved out", id, ledger.DifferenceInput{PositionID: p.ID, Quantity: -10 * million, Date: "2026-11-14", Amount: 50000}, "")
	// 90 x € 120 = € 10.800, in 12.000 - 500: € 700 less than they were worth
	if got := f.at(id, etf); got.Value != 1080000 || got.Growth != -70000 || *got.Price != 1200000 || got.Trades[1].Price != 0 {
		t.Errorf("moved out: %+v", got)
	}
}

// The same listing again, a year later: a free key gives a year of prices, and the ones
// from before that must not go, nor what followed from them.
func TestLinkPriceAgain(t *testing.T) {
	f := newBroker(t)
	id := f.fetch(today, "", rows(row("buy", "T0", other, "2026-01-05", 1, 100)), open(other, "2026-01-05", 1), open(etf, "2024-05-06", 100))
	p := f.at(id, etf)
	f.link(p.ID, isinA, closeOf("2026-01-05", 800000), closeOf("2026-02-02", 900000), closeOf("2026-11-17", 1290000))
	f.fetch("2026-11-19", "2026-11-11", nil, open(other, "2026-01-05", 1), open(etf, "2024-05-06", 110))
	f.differs("moved in", id, ledger.DifferenceInput{PositionID: p.ID, Quantity: 10 * million, Date: "2026-02-03", Amount: 50000}, "")

	// 100 x € 80 = € 8.000 and € 500; worth 110 x € 130 = € 14.300
	got := f.link(p.ID, isinA, closeOf("2026-06-01", 1250000), closeOf("2026-11-17", 1300000))
	if got.Trades[0].Price != 800000 || got.Trades[0].Amount != 800000 || got.Trades[1].Price != 900000 || got.Value != 1430000 || got.Own != 850000 {
		t.Errorf("the same listing: %+v", got)
	}
	const prices = `SELECT GROUP_CONCAT(date || ' ' || price) FROM (SELECT * FROM prices ORDER BY date)`
	if n := f.text(prices); n != "2026-01-05 800000,2026-02-02 900000,2026-06-01 1250000,2026-11-17 1300000" {
		t.Errorf("the same listing: prices %s", n)
	}

	// Another one: 100 x € 130 = € 13.000, for that is its first price.
	got = f.link(p.ID, isinB, closeOf("2026-06-01", 1300000))
	if n := f.text(prices); n != "2026-06-01 1300000" || got.Trades[0].Amount != 1300000 || got.Trades[1].Price != 1300000 || got.Trades[1].Amount != 50000 {
		t.Errorf("another listing: prices %s, %+v", n, got)
	}
}

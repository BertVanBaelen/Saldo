package ledger_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/db"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// broker is Bert with a link at a broker, of which nothing was fetched yet. Every
// write to an account, a position or a trade is counted.
type broker struct {
	t *testing.T
	d *sql.DB
	s *ledger.Store
}

func newBroker(t *testing.T) *broker {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if _, err := db.Migrate(context.Background(), d, db.Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	f := &broker{t, d, ledger.New(d)}
	f.exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'a@example.com', 'A'), (2, 'b@example.com', 'B')`)
	f.exec(`INSERT INTO broker_links (user_id, state) VALUES (1, 'on')`)
	f.exec(`CREATE TABLE written (what TEXT)`)
	for _, table := range []string{"accounts", "positions", "trades"} {
		for _, what := range []string{"INSERT", "UPDATE", "DELETE"} {
			f.exec(fmt.Sprintf(`CREATE TRIGGER log_%[1]s_%[2]s AFTER %[1]s ON %[2]s BEGIN INSERT INTO written VALUES ('%[1]s %[2]s'); END`, what, table))
		}
	}
	return f
}

func (f *broker) exec(q string, args ...any) {
	f.t.Helper()
	if _, err := f.d.Exec(q, args...); err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
}

func (f *broker) text(q string, args ...any) string {
	f.t.Helper()
	var s sql.NullString
	if err := f.d.QueryRow(q, args...).Scan(&s); err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
	return s.String
}

func early(day string) time.Time {
	d, _ := time.ParseInLocation(time.DateOnly, day, clock.Brussels)
	return d.Add(4*time.Hour + 10*time.Minute)
}

// fetch puts what a broker gave early on a day on the account.
func (f *broker) fetch(day, from string, trades []ledger.BrokerTrade, positions ...ledger.BrokerPosition) int64 {
	f.t.Helper()
	id, err := f.s.ApplyBroker(context.Background(), bert, ledger.BrokerData{From: from, Trades: trades, Positions: positions}, early(day))
	if err != nil {
		f.t.Fatalf("the fetch of %s: %v", day, err)
	}
	return id
}

// Every ETF, symbol, number and amount here is invented.
func row(kind, id, ref, date string, pieces float64, cents int64) ledger.BrokerTrade {
	return ledger.BrokerTrade{ID: id, Ref: ref, Name: "Fonds " + ref, Symbol: "F" + ref[:2] + ":xams", Kind: kind, Date: date, Quantity: int64(pieces * million), Amount: cents}
}

func open(ref, day string, pieces float64) ledger.BrokerPosition {
	return ledger.BrokerPosition{Ref: ref, Name: "Fonds " + ref, Symbol: "F" + ref[:2] + ":xams", Opened: day, Quantity: int64(pieces * million)}
}

func rows(list ...ledger.BrokerTrade) []ledger.BrokerTrade { return list }

const (
	etf   = "11/Etf"
	other = "12/Etf"
)

// wants fails unless the account holds exactly this: per ETF or share its number,
// what the broker counts, and its trades, oldest first ("open" is a "Beginstand").
func (f *broker) wants(what string, want ...string) {
	f.t.Helper()
	list, err := f.d.Query(`SELECT p.broker_ref, p.broker_quantity, COALESCE(t.kind, ''), COALESCE(t.date, ''), COALESCE(t.quantity, 0),
		COALESCE(t.amount, 0), COALESCE(t.costs, 0), COALESCE(t.origin, '') FROM positions p LEFT JOIN trades t ON t.position_id = p.id
		ORDER BY p.broker_ref, t.date, t.kind, t.id`)
	if err != nil {
		f.t.Fatal(err)
	}
	defer list.Close()
	got, last := []string{}, ""
	pieces := func(q int64) string { return strconv.FormatFloat(float64(q)/million, 'f', -1, 64) }
	for list.Next() {
		var ref sql.NullString
		var count sql.NullInt64
		var kind, date, origin string
		var quantity, amount, costs int64
		if err := list.Scan(&ref, &count, &kind, &date, &quantity, &amount, &costs, &origin); err != nil {
			f.t.Fatal(err)
		}
		if len(got) == 0 || ref.String != last {
			c := "?"
			if count.Valid {
				c = pieces(count.Int64)
			}
			got, last = append(got, ref.String+" "+c), ref.String
		}
		if kind == "" {
			continue
		}
		if origin != "saxo" {
			kind = origin
		}
		line := fmt.Sprintf(" | %s %s %s %d", kind, date, pieces(quantity), amount)
		if costs != 0 {
			line += fmt.Sprintf("+%d", costs)
		}
		got[len(got)-1] += line
	}
	if err := list.Err(); err != nil {
		f.t.Fatal(err)
	}
	if !slices.Equal(got, append([]string{}, want...)) {
		f.t.Errorf("%s:\n got %s\nwant %s", what, strings.Join(got, "\n     "), strings.Join(want, "\n     "))
	}
}

func (f *broker) skipped(what, want string) {
	f.t.Helper()
	if got := f.text(`SELECT skipped FROM broker_links WHERE user_id = 1`); got != want {
		f.t.Errorf("%s: skipped %s, want %s", what, got, want)
	}
}

// growth is what the account gained according to its own positions, and fails when
// that is not what the account is worth less the own money.
func (f *broker) growth(account int64, day string) int64 {
	f.t.Helper()
	list := recvMust[[]ledger.Position](f.t)(f.s.Positions(context.Background(), bert, account, early(day)))
	a := recvMust[ledger.Account](f.t)(f.s.Account(context.Background(), bert, account, early(day)))
	var value, own, growth int64
	for _, p := range list {
		value, own, growth = value+p.Value, own+p.Own, growth+p.Growth
	}
	if a.Balance != value || growth != value-own {
		f.t.Errorf("the account is worth %d, its positions %d, own %d, growth %d", a.Balance, value, own, growth)
	}
	return growth
}

const today = "2026-11-18"

func TestBrokerFirstFetch(t *testing.T) {
	ctx := context.Background()
	f := newBroker(t)
	tracking := "positions"
	mine := recvMust[ledger.Account](t)(f.s.CreateAccount(ctx, bert, ledger.NewAccount{Name: "Saxo", Type: "investment", Tracking: &tracking}, early(today)))
	id := f.fetch(today, "", rows(
		row("buy", "T1", etf, "2026-03-02", 10, 91837), // booked in euro, whatever it is traded in
		row("buy", "T2", other, "2026-04-01", 0.333333, 3350),
		row("sell", "T3", etf, "2026-05-04", 4, 40000),
	), open(etf, "2026-03-02", 6), open(other, "2026-04-01", 0.333333))
	f.wants("first", "11/Etf 6 | buy 2026-03-02 10 91837 | sell 2026-05-04 4 40000", "12/Etf 0.333333 | buy 2026-04-01 0.333333 3350")
	if got := f.text(`SELECT account_id || ' ' || history_from || ' ' || last_fetch FROM broker_links`); got != fmt.Sprintf("%d 2026-03-02 2026-11-18T03:10:00Z", id) {
		t.Errorf("the link: %s", got)
	}
	a := recvMust[ledger.Account](t)(f.s.Account(ctx, bert, id, early(today)))
	if id == mine.ID || a.Name != "Saxo" || a.Type != "investment" || a.Source != "manual" || *a.Tracking != "positions" || a.Permission != "edit" || a.Role != "manager" || a.Balance != 91837-40000+3350 {
		t.Errorf("the account: %+v", a)
	}
	list := recvMust[[]ledger.Position](t)(f.s.Positions(ctx, bert, id, early(today)))
	p := list[0]
	if p.Own != 51837 || p.Value != p.Own || p.Growth != 0 || p.Priced || p.ISIN != nil || p.Name != "Fonds 11/Etf" || *p.BrokerQuantity != 6*million {
		t.Errorf("without a price an ETF is worth its own money: %+v", p)
	}
	if p.Trades[0].Price != 918370 || p.Trades[1].Price != 1000000 || list[1].Trades[0].Price != 1005001 {
		t.Errorf("a price is what was booked over the pieces: %+v %+v", p.Trades, list[1].Trades)
	}
	if got := f.text(`SELECT GROUP_CONCAT(broker_symbol) FROM positions`); got != "F11:xams,F12:xams" {
		t.Errorf("symbols %s", got)
	}
	if n := rowCount(t, f.d, `SELECT COUNT(*) FROM trades t JOIN positions p ON p.id = t.position_id WHERE p.account_id = ?`, mine.ID); n != 0 {
		t.Errorf("%d trades on the account typed before", n)
	}

	// Nothing at the broker yet: the account is there all the same.
	f = newBroker(t)
	id = f.fetch(today, "", nil)
	f.wants("nothing yet")
	if got := f.text(`SELECT account_id || ' ' || history_from || ' ' || skipped FROM broker_links`); got != fmt.Sprintf("%d %s []", id, today) {
		t.Errorf("nothing yet: %s", got)
	}
	if again := f.fetch("2026-11-19", "2026-11-11", nil); again != id {
		t.Errorf("a second account %d", again)
	}
}

// The same again writes nothing, not even a row that is as it was.
func TestBrokerSameFetchTwice(t *testing.T) {
	f := newBroker(t)
	list := rows(
		row("sell", "T1", etf, "2026-03-02", 5, 50000),
		row("buy", "T2", etf, "2026-11-13", 10, 91837),
		row("TransferIn", "T3", other, "2026-11-13", 2, 0),
		row("buy", "T4", "13/Stock", "2026-11-17", 1, 100),
	)
	held := []ledger.BrokerPosition{open(etf, "2025-02-03", 100), open(etf, "2026-11-13", 10), open(other, "2026-11-13", 2), open("13/Stock", "2026-11-17", 1), open("14/Fund", "2020-01-02", 3)}
	f.fetch(today, "", list, held...)
	f.exec(`UPDATE trades SET costs = 295 WHERE broker_ref = 'T2'`)
	all := func() string {
		return f.text(`SELECT GROUP_CONCAT(x, '; ') FROM (
			SELECT CONCAT_WS(' ', 'p', id, account_id, name, broker_ref, broker_symbol, broker_quantity, isin, code) x FROM positions UNION ALL
			SELECT CONCAT_WS(' ', 't', id, position_id, kind, date, quantity, price, amount, costs, origin, amount_typed, broker_ref) FROM trades UNION ALL
			SELECT CONCAT_WS(' ', 'l', id, account_id, history_from, skipped) FROM broker_links)`)
	}
	before := all()
	if !strings.Contains(before, "opening") || !strings.Contains(before, "TransferIn") {
		t.Fatalf("not much to compare: %s", before)
	}
	f.exec(`DELETE FROM written`)
	f.fetch("2026-11-19", "", list, held...)               // everything asked again
	f.fetch("2026-11-19", "2026-11-11", list[1:], held...) // only the week
	slices.Reverse(list)
	slices.Reverse(held)
	f.fetch("2026-11-19", "2026-11-11", list, held...) // in another order
	if after := all(); after != before {
		t.Errorf("before %s\nafter  %s", before, after)
	}
	if got := f.text(`SELECT GROUP_CONCAT(what, ', ') FROM written`); got != "" {
		t.Errorf("written for nothing: %s", got)
	}
	if got := f.text(`SELECT last_fetch FROM broker_links`); got != "2026-11-19T03:10:00Z" {
		t.Errorf("last fetch %s", got)
	}
}

// Inside the week that is asked again a trade follows the broker; before it nothing moves.
func TestBrokerOverlap(t *testing.T) {
	start := func() *broker {
		f := newBroker(t)
		f.fetch("2026-11-14", "", rows(
			row("buy", "T1", etf, "2026-03-02", 10, 100000),
			row("buy", "T2", etf, "2026-11-12", 5, 50000),
			row("buy", "T3", etf, "2026-11-13", 3, 30000),
		), open(etf, "2026-03-02", 10), open(etf, "2026-11-12", 5), open(etf, "2026-11-13", 3))
		f.exec(`UPDATE trades SET costs = 295 WHERE broker_ref = 'T2'`)
		return f
	}
	t2, t3 := row("buy", "T2", etf, "2026-11-12", 5, 50000), row("buy", "T3", etf, "2026-11-13", 3, 30000)
	const (
		from  = "2026-11-07"
		first = " | buy 2026-03-02 10 100000"
		two   = " | buy 2026-11-12 5 50000+295"
		three = " | buy 2026-11-13 3 30000"
	)
	for what, c := range map[string]struct {
		trades []ledger.BrokerTrade
		held   float64
		want   string
	}{
		"nothing new":           {rows(t2, t3), 18, "11/Etf 18" + first + two + three},
		"another amount":        {rows(row("buy", "T2", etf, "2026-11-12", 5, 50100), t3), 18, "11/Etf 18" + first + " | buy 2026-11-12 5 50100+295" + three},
		"another quantity":      {rows(row("buy", "T2", etf, "2026-11-12", 6, 60000), t3), 19, "11/Etf 19" + first + " | buy 2026-11-12 6 60000+295" + three},
		"another day":           {rows(row("buy", "T2", etf, "2026-11-10", 5, 50000), t3), 18, "11/Etf 18" + first + " | buy 2026-11-10 5 50000+295" + three},
		"a sale after all":      {rows(row("sell", "T2", etf, "2026-11-12", 5, 50000), t3), 8, "11/Etf 8" + first + " | sell 2026-11-12 5 50000+295" + three},
		"cancelled":             {rows(t3), 13, "11/Etf 13" + first + three},
		"both cancelled":        {nil, 10, "11/Etf 10" + first},
		"cancelled and redone":  {rows(t3, row("buy", "T9", etf, "2026-11-12", 5, 50100)), 18, "11/Etf 18" + first + " | buy 2026-11-12 5 50100" + three},
		"a list with a hole":    {rows(t3), 18, "11/Etf 18" + first + two + three}, // the broker still counts its pieces
		"an empty list":         {nil, 18, "11/Etf 18" + first + two + three},
		"a hole and a cancel":   {nil, 15, "11/Etf 15" + first + two}, // not the oldest: the one that explains what the broker counts
		"cancelled in its list": {rows(t2, t3, row("Cancel", "T8", etf, "2026-11-12", 5, 50000)), 13, "11/Etf 13" + first + two + three},
		"cancelled by number":   {rows(row("Cancel", "T2", etf, "2026-11-12", 5, 50000), t3), 13, "11/Etf 13" + first + two + three}, // shows as a difference
	} {
		f := start()
		f.fetch(today, from, c.trades, open(etf, "2026-03-02", c.held))
		f.wants(what, c.want)
	}

	// Before the first day asked nothing is missing.
	f := start()
	f.fetch("2026-11-25", "2026-11-13", rows(t3), open(etf, "2026-03-02", 1))
	f.wants("before the week", "11/Etf 1"+first+two+three)

	// Another ETF after all: it moves.
	f = start()
	f.fetch(today, from, rows(row("buy", "T2", other, "2026-11-12", 5, 50000), t3), open(etf, "2026-03-02", 13), open(other, "2026-11-12", 5))
	f.wants("another ETF", "11/Etf 13"+first+three, "12/Etf 5 | buy 2026-11-12 5 50000")

	// The last trade of an ETF that is gone takes it along.
	f = newBroker(t)
	f.fetch("2026-11-14", "", rows(row("buy", "T1", other, "2026-03-02", 1, 100), t2), open(other, "2026-03-02", 1), open(etf, "2026-11-12", 5))
	f.fetch(today, from, nil, open(other, "2026-03-02", 1))
	f.wants("the only one cancelled", "12/Etf 1 | buy 2026-03-02 1 100")
}

// A purchase of the last days that an incomplete list leaves out stays too: the row
// of the positions counts, for an earlier report had its trade.
func TestBrokerHoleInTheLastDays(t *testing.T) {
	f := newBroker(t)
	bought := row("buy", "T1", etf, "2026-11-16", 5, 50000)
	f.fetch("2026-11-17", "", rows(bought), open(etf, "2026-11-16", 5))
	f.fetch(today, "2026-11-10", nil, open(etf, "2026-11-16", 5))
	f.wants("a hole", "11/Etf 5 | buy 2026-11-16 5 50000")
}

// The report comes a day later than the positions.
func TestBrokerPurchaseOfYesterday(t *testing.T) {
	bought := row("buy", "T2", etf, "2026-11-17", 10, 91837)
	old := row("buy", "T1", etf, "2026-03-02", 60, 600000)

	f := newBroker(t) // the very first purchase
	f.fetch(today, "", nil, open(etf, "2026-11-17", 10))
	f.wants("the first night")
	if got := f.text(`SELECT history_from FROM broker_links`); got != "2026-11-17" {
		t.Errorf("the history begins on %s, and tomorrow the purchase is before it", got)
	}
	f.fetch("2026-11-19", "2026-11-11", rows(bought), open(etf, "2026-11-17", 10))
	f.wants("the night after", "11/Etf 10 | buy 2026-11-17 10 91837")

	f = newBroker(t) // more of what is there
	f.fetch(today, "", rows(old), open(etf, "2026-03-02", 60), open(etf, "2026-11-17", 10))
	f.wants("more, the first night", "11/Etf 60 | buy 2026-03-02 60 600000")
	f.fetch("2026-11-19", "2026-11-11", rows(bought), open(etf, "2026-03-02", 60), open(etf, "2026-11-17", 10))
	f.wants("more, the night after", "11/Etf 70 | buy 2026-03-02 60 600000 | buy 2026-11-17 10 91837")

	// Four days later it is no longer a matter of waiting.
	f = newBroker(t)
	f.fetch(today, "", rows(old), open(etf, "2026-03-02", 60), open(etf, "2026-11-15", 10), open(other, "2026-11-14", 3))
	f.wants("waited long enough", "11/Etf 60 | buy 2026-03-02 60 600000", "12/Etf 3")

	// The report of that day is there: a row Saldo cannot use shows as a difference.
	f = newBroker(t)
	f.fetch(today, "", rows(old, row("TransferIn", "T3", etf, "2026-11-17", 10, 0)), open(etf, "2026-03-02", 60), open(etf, "2026-11-17", 10))
	f.wants("moved in yesterday", "11/Etf 70 | buy 2026-03-02 60 600000")
}

func TestBrokerOpening(t *testing.T) {
	buy, sell := func(id, date string, pieces float64, cents int64) ledger.BrokerTrade {
		return row("buy", id, etf, date, pieces, cents)
	},
		func(id, date string, pieces float64, cents int64) ledger.BrokerTrade {
			return row("sell", id, etf, date, pieces, cents)
		}
	old := row("buy", "T0", other, "2026-01-05", 1, 100) // the first day of the history
	const oldLine = "12/Etf 1 | buy 2026-01-05 1 100"
	for what, c := range map[string]struct {
		trades []ledger.BrokerTrade
		held   []ledger.BrokerPosition
		want   string
		growth int64
	}{
		"held from before": {rows(buy("T1", "2026-02-10", 100, 100000)), []ledger.BrokerPosition{open(etf, "2024-05-06", 100), open(etf, "2026-02-10", 100)},
			"11/Etf 200 | opening 2026-01-05 100 100000 | buy 2026-02-10 100 100000", 0},
		"sold since": {rows(sell("T1", "2026-02-10", 50, 60000)), nil,
			"11/Etf 0 | opening 2026-01-05 50 60000 | sell 2026-02-10 50 60000", 0},
		// 20 were sold yesterday, not in the report yet: 60 - 80 + 50 is too few
		"the deepest shortage": {rows(sell("T1", "2026-02-10", 50, 50000), buy("T2", "2026-03-10", 80, 80000)), []ledger.BrokerPosition{open(etf, "2026-03-10", 60)},
			"11/Etf 60 | opening 2026-01-05 50 50000 | sell 2026-02-10 50 50000 | buy 2026-03-10 80 80000", 0},
		"never traded since": {nil, []ledger.BrokerPosition{open(etf, "2019-05-06", 7)},
			"11/Etf 7 | opening 2026-01-05 7 0", 0},
		"nothing missing": {rows(buy("T1", "2026-02-10", 60, 60000)), []ledger.BrokerPosition{open(etf, "2026-02-10", 60)},
			"11/Etf 60 | buy 2026-02-10 60 60000", 0},
		// The broker's own count of a split, without a row for it: no "Beginstand", for it
		// would be a purchase of 60 pieces at the old price.
		"a split": {rows(buy("T1", "2026-02-10", 60, 600000)), []ledger.BrokerPosition{open(etf, "2026-02-10", 120)},
			"11/Etf 120 | buy 2026-02-10 60 600000", 0},
		"a split, and sold more than was bought": {rows(buy("T1", "2026-02-10", 60, 600000), sell("T2", "2026-04-10", 100, 550000)), []ledger.BrokerPosition{open(etf, "2026-02-10", 20)},
			"11/Etf 20 | buy 2026-02-10 60 600000 | sell 2026-04-10 100 550000", -50000},
		// what came in for the 10 pieces nobody saw bought is not growth
		"bought and sold on the first day": {rows(sell("T1", "2026-02-10", 70, 70000), buy("T2", "2026-02-10", 60, 60000)), nil,
			"11/Etf 0 | buy 2026-02-10 60 60000 | sell 2026-02-10 70 70000", 0},
		// Signs of a split: then the pieces agree with a "Beginstand" at a wrong price, and
		// nobody sees it. 10 old ones, and 90 more for nothing or outside the report.
		"free pieces": {rows(buy("T1", "2026-05-04", 90, 0)), []ledger.BrokerPosition{open(etf, "2019-05-06", 10), open(etf, "2026-05-04", 90)},
			"11/Etf 100 | buy 2026-05-04 90 0", 0},
		"out and in for nothing": {rows(sell("T1", "2026-05-04", 10, 0), buy("T2", "2026-05-04", 100, 0)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100)},
			"11/Etf 100 | buy 2026-05-04 100 0 | sell 2026-05-04 10 0", 0},
		"ten for one": {rows(buy("T1", "2026-02-10", 2, 90000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100), open(etf, "2026-02-10", 20)},
			"11/Etf 120 | buy 2026-02-10 2 90000", 0},
		"ten for one, and a sale that is not in the report": {rows(buy("T1", "2026-02-10", 2, 90000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100), open(etf, "2026-02-10", 20), open(etf, "2026-11-10", -19)},
			"11/Etf 101 | buy 2026-02-10 2 90000", 0},
		"on the first day of the history": {rows(buy("T1", "2026-01-05", 2, 90000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100), open(etf, "2026-01-05", 20)},
			"11/Etf 120 | buy 2026-01-05 2 90000", 0},
		// 1000 old ones and 20 bought, then one for ten: 100 and 2
		"one for ten": {rows(buy("T1", "2026-02-10", 20, 20000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100), open(etf, "2026-02-10", 2)},
			"11/Etf 102 | buy 2026-02-10 20 20000", 0},
		// No signs of one: what is open lies between bought less sold and bought. There were
		// 100 old ones each time.
		"old ones sold": {rows(sell("T1", "2026-02-10", 40, 40000), buy("T2", "2026-03-10", 50, 50000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 60), open(etf, "2026-03-10", 50)},
			"11/Etf 110 | opening 2026-01-05 100 100000 | sell 2026-02-10 40 40000 | buy 2026-03-10 50 50000", 0},
		"new ones sold": {rows(buy("T1", "2026-02-10", 50, 50000), sell("T2", "2026-03-10", 40, 40000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 100), open(etf, "2026-02-10", 10)},
			"11/Etf 110 | opening 2026-01-05 100 100000 | buy 2026-02-10 50 50000 | sell 2026-03-10 40 40000", 0},
		"more sold than bought": {rows(buy("T1", "2026-02-10", 20, 20000), sell("T2", "2026-03-10", 70, 70000)), []ledger.BrokerPosition{open(etf, "2019-05-06", 50)},
			"11/Etf 50 | opening 2026-01-05 100 100000 | buy 2026-02-10 20 20000 | sell 2026-03-10 70 70000", 0},
		"a row that cannot be used": {rows(row("TransferIn", "T1", etf, "2026-02-10", 100, 0)), []ledger.BrokerPosition{open(etf, "2024-05-06", 100)},
			"11/Etf 100", 0},
	} {
		f := newBroker(t)
		id := f.fetch(today, "", append(c.trades, old), append(c.held, open(other, "2026-01-05", 1))...)
		f.wants(what, c.want, oldLine)
		// Without a price nothing grows. Less than no pieces are worth 0: that shows, as the difference does.
		if got := f.growth(id, today); got != c.growth {
			t.Errorf("%s: a growth of %d, want %d", what, got, c.growth)
		}
	}

	// Only once. What comes to light later is a difference, not a "Beginstand".
	f := newBroker(t)
	f.fetch("2026-11-14", "", rows(old), open(other, "2026-01-05", 1))
	f.fetch(today, "2026-11-07", nil, open(etf, "2019-05-06", 7), open(other, "2026-01-05", 1))
	f.wants("later", "11/Etf 7", oldLine)
	f.fetch("2026-11-19", "2026-11-11", rows(sell("T5", "2026-11-18", 7, 7000)), open(other, "2026-01-05", 1))
	f.wants("sold later, more than there was", "11/Etf 0 | sell 2026-11-18 7 7000", oldLine)
}

// With a price linked: a split that is booked as a sale and a purchase, or as free
// pieces, neither gains nor loses, also before the first closing price after it.
func TestBrokerSplitIsNoGrowth(t *testing.T) {
	for what, split := range map[string][]ledger.BrokerTrade{
		"out and in": {row("buy", "T2", etf, "2026-11-17", 120, 600000), row("sell", "T3", etf, "2026-11-17", 60, 600000)},
		"free":       {row("buy", "T2", etf, "2026-11-17", 60, 0)},
	} {
		f := newBroker(t)
		id := f.fetch("2026-11-16", "", rows(row("buy", "T1", etf, "2026-03-02", 60, 600000)), open(etf, "2026-03-02", 60))
		f.exec(`UPDATE positions SET code = 'F11.AS', isin = 'XS0000000009'`)
		f.exec(`INSERT INTO prices (position_id, date, price) SELECT id, '2026-11-16', 1000000 FROM positions`)
		f.fetch(today, "2026-11-09", split, open(etf, "2026-11-17", 120))
		if got := f.growth(id, today); got != 0 {
			t.Errorf("%s: a growth of %d", what, got)
		}
		f.exec(`INSERT INTO prices (position_id, date, price) SELECT id, '2026-11-17', 500000 FROM positions`)
		if got := f.growth(id, today); got != 0 {
			t.Errorf("%s: a growth of %d after the new price", what, got)
		}
	}
}

func TestBrokerHistoryBegins(t *testing.T) {
	f := newBroker(t)
	f.fetch("2026-11-14", "", rows(row("Rebook", "T0", other, "2026-11-10", 1, 100), row("buy", "T1", etf, "2026-11-12", 10, 100000)), open(etf, "2026-11-12", 10))
	if got := f.text(`SELECT history_from FROM broker_links`); got != "2026-11-10" {
		t.Errorf("the history begins on %s, a row Saldo cannot use counts too", got)
	}
	// What comes later from before it is in the "Beginstand", or would be.
	f.fetch("2026-11-15", "2026-11-07", rows(row("buy", "T1", etf, "2026-11-12", 10, 100000), row("buy", "T2", etf, "2026-11-10", 1, 9000), row("buy", "T3", etf, "2026-11-09", 5, 50000)),
		open(etf, "2026-11-12", 11))
	f.wants("from before it", "11/Etf 11 | buy 2026-11-10 1 9000 | buy 2026-11-12 10 100000")
	if got := f.text(`SELECT history_from FROM broker_links`); got != "2026-11-10" {
		t.Errorf("the beginning moved to %s", got)
	}
}

func TestBrokerSkipped(t *testing.T) {
	f := newBroker(t)
	unread := row("buy", "T3", etf, "2026-03-03", 0, 0)
	unread.Unusable = true
	option := ledger.BrokerTrade{ID: "T4", Name: "Optie\x00\u202e X", Kind: "buy", Date: "2026-03-04", Quantity: million, Amount: 100}
	nameless := ledger.BrokerPosition{Opened: "2026-03-04", Quantity: million, Symbol: "F99:xams", Unusable: true}
	long := row("buy", "", "15/Etf", "2026-03-04", 1, 100)
	long.Name, long.Unusable = strings.Repeat("é", 120), true
	f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", 10, 100000), row("TransferIn", "T2", etf, "2026-03-02", 1, 0), row("TransferIn", "T5", etf, "2026-03-05", 1, 0), unread, option, long),
		nameless, open(etf, "2026-03-02", 10))
	want := `["Fonds 11/Etf (TransferIn)","Fonds 11/Etf","Optie X","` + strings.Repeat("é", 100) + `","F99:xams"]`
	f.skipped("each once", want)
	f.wants("skipped", "11/Etf 10 | buy 2026-03-02 10 100000")
	f.fetch(today, "2026-11-07", rows(ledger.BrokerTrade{Unusable: true}), open(etf, "2026-03-02", 10))
	want = want[:len(want)-1] + `,"Onbekend effect"]`
	f.skipped("kept, and one more", want)
	var many []ledger.BrokerTrade
	for i := range 60 {
		many = append(many, ledger.BrokerTrade{Name: fmt.Sprintf("Optie %d", i), Kind: "buy", Date: "2026-11-15"})
	}
	f.fetch("2026-11-19", "2026-11-11", many, open(etf, "2026-03-02", 10))
	if n := f.text(`SELECT json_array_length(skipped) FROM broker_links`); n != "50" {
		t.Errorf("%s names, want 50", n)
	}
	if got := f.text(`SELECT skipped FROM broker_links`); !strings.HasPrefix(got, want[:len(want)-1]) {
		t.Errorf("the first ones went: %s", got)
	}
}

// A trade that is already there stays when its number comes back in a row Saldo cannot use.
func TestBrokerStoredTradeStays(t *testing.T) {
	bought := row("buy", "T1", etf, "2026-11-12", 10, 100000)
	unread := bought
	unread.Amount, unread.Unusable = 0, true
	foreign := unread
	foreign.Ref = "" // not even its ETF can be read
	twin := bought
	twin.Amount = 100100
	for what, list := range map[string][]ledger.BrokerTrade{
		"unreadable":             {unread},
		"unreadable, also where": {foreign},
		"another kind":           {row("Rebook", "T1", etf, "2026-11-12", 10, 100000)},
		"one number, two trades": {bought, twin},
	} {
		f := newBroker(t)
		f.fetch("2026-11-14", "", rows(bought), open(etf, "2026-11-12", 10))
		f.fetch(today, "2026-11-07", list, open(etf, "2026-03-02", 4))
		f.wants(what, "11/Etf 4 | buy 2026-11-12 10 100000")
		if f.text(`SELECT skipped FROM broker_links`) == "[]" {
			t.Errorf("%s: not named", what)
		}
	}
}

func TestBrokerNumberTwice(t *testing.T) {
	bought := row("buy", "T1", etf, "2026-03-02", 10, 100000)
	other2 := row("buy", "T1", other, "2026-03-02", 10, 100000)
	unread := row("sell", "T1", etf, "2026-03-02", 10, 0)
	unread.Unusable = true
	cancel := row("Cancel", "T1", etf, "2026-03-02", 10, 100000)
	for what, c := range map[string]struct {
		list    []ledger.BrokerTrade
		skipped string
		want    []string
	}{
		"the same row":       {rows(bought, bought), `[]`, []string{"11/Etf 10 | buy 2026-03-02 10 100000"}},
		"another ETF":        {rows(bought, other2), `["Fonds 11/Etf","Fonds 12/Etf"]`, []string{"11/Etf 10"}},
		"a sale unread":      {rows(bought, unread), `["Fonds 11/Etf"]`, []string{"11/Etf 10"}},
		"unread, and then":   {rows(unread, bought), `["Fonds 11/Etf"]`, []string{"11/Etf 10"}},
		"a cancellation":     {rows(cancel, bought), `["Fonds 11/Etf (Cancel)"]`, []string{"11/Etf 10 | buy 2026-03-02 10 100000"}},
		"and the same again": {rows(bought, other2, bought), `["Fonds 11/Etf","Fonds 12/Etf"]`, []string{"11/Etf 10"}},
	} {
		f := newBroker(t)
		f.fetch(today, "", c.list, open(etf, "2020-03-02", 10))
		f.wants(what, c.want...)
		f.skipped(what, c.skipped)
	}
}

// What is over the bounds of a typed trade is a row Saldo cannot use; its day counts for nothing.
func TestBrokerBounds(t *testing.T) {
	for what, bad := range map[string]ledger.BrokerTrade{
		"no pieces":          row("buy", "T1", etf, "2026-03-02", 0, 100),
		"minus":              row("buy", "T1", etf, "2026-03-02", -1, 100),
		"too many":           row("buy", "T1", etf, "2026-03-02", 1_000_000_001, 100),
		"minus euro":         row("buy", "T1", etf, "2026-03-02", 1, -1),
		"too much":           row("buy", "T1", etf, "2026-03-02", 1000, ledger.MaxBalance+1),
		"too high a price":   row("buy", "T1", etf, "2026-03-02", 0.000001, 1001),
		"no day":             row("buy", "T1", etf, "", 1, 100),
		"tomorrow":           row("buy", "T1", etf, "2026-11-19", 1, 100),
		"the year 1":         row("buy", "T1", etf, "0001-01-01", 1, 100),
		"no number, or kind": {Ref: etf, Name: "Fonds 11/Etf", Date: "2026-03-02", Quantity: million, Amount: 100},
	} {
		f := newBroker(t)
		f.fetch(today, "", rows(bad), open(etf, "2020-03-02", 10))
		f.wants(what, "11/Etf 10")
		f.skipped(what, `["Fonds 11/Etf"]`)
		want := "2026-03-02"
		if bad.Date != want {
			want = today
		}
		if got := f.text(`SELECT history_from FROM broker_links`); got != want {
			t.Errorf("%s: the history begins on %s", what, got)
		}
	}
}

func TestBrokerCounts(t *testing.T) {
	f := newBroker(t)
	f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", 60, 600000)), open(etf, "2026-03-02", 60), open(other, "2026-03-05", 3))
	f.wants("one without a trade", "11/Etf 60 | buy 2026-03-02 60 600000", "12/Etf 3")
	f.fetch("2026-11-15", "2026-11-07", nil, open(etf, "2026-03-02", 100), open(etf, "2026-03-03", 25), open(etf, "2026-04-03", -5))
	f.wants("more, and the other one gone", "11/Etf 120 | buy 2026-03-02 60 600000")
	unread := open(etf, "2026-03-02", 0)
	unread.Unusable = true
	f.fetch("2026-11-16", "2026-11-08", nil, unread, open(etf, "2026-03-03", 25), ledger.BrokerPosition{Name: "Fonds 11/Etf", Opened: "2026-03-02", Quantity: million})
	f.wants("a row that cannot be read", "11/Etf ? | buy 2026-03-02 60 600000") // not 25
	f.skipped("a row that cannot be read", `["Fonds 11/Etf"]`)
	f.fetch("2026-11-17", "2026-11-09", nil)
	f.wants("gone, without a sale in the report", "11/Etf 0 | buy 2026-03-02 60 600000")

	// Not known is no reason to remove a trade that is missing from the list.
	f = newBroker(t)
	f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-11-12", 10, 100000)), open(etf, "2026-11-12", 10))
	f.fetch("2026-11-15", "2026-11-07", nil, unread)
	f.wants("a hole, and a row that cannot be read", "11/Etf ? | buy 2026-11-12 10 100000")

	// Too few pieces: refused nowhere, worth 0.
	f = newBroker(t)
	id := f.fetch("2026-11-14", "", rows(row("buy", "T1", etf, "2026-03-02", 10, 100000)), open(etf, "2026-03-02", 10))
	f.fetch(today, "2026-11-07", rows(row("sell", "T2", etf, "2026-11-16", 15, 180000)))
	f.wants("a sale of more than there is", "11/Etf 0 | buy 2026-03-02 10 100000 | sell 2026-11-16 15 180000")
	list := recvMust[[]ledger.Position](t)(f.s.Positions(context.Background(), bert, id, early(today)))
	if p := list[0]; p.Quantity != -5*million || p.Value != 0 || *p.BrokerQuantity != 0 {
		t.Errorf("a sale of more than there is: %+v", p)
	}
	f.growth(id, today)
}

// What was typed while there was no link goes, on a position of its own or on the broker's.
func TestBrokerReplacesTyped(t *testing.T) {
	f := newBroker(t)
	id := f.fetch("2026-11-10", "", rows(row("buy", "T1", etf, "2026-03-02", 10, 100000)), open(etf, "2026-03-02", 10))
	f.exec(`INSERT INTO positions (id, account_id, isin, code, name) VALUES (90, ?, 'XS0000000009', 'ABCD.AS', 'Getikt')`, id)
	f.exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount, origin) VALUES (90, 'buy', '2026-11-12', 1000000, 1, 1, 'typed'),
		((SELECT id FROM positions WHERE broker_ref = '11/Etf'), 'buy', '2026-11-12', 2000000, 1, 2, 'typed'),
		((SELECT id FROM positions WHERE broker_ref = '11/Etf'), 'buy', '2026-11-11', 3000000, 0, 0, 'difference')`)
	f.fetch(today, "2026-11-03", rows(row("buy", "T2", etf, "2026-11-12", 2, 20000)), open(etf, "2026-03-02", 15))
	f.wants("typed in between", "11/Etf 15 | buy 2026-03-02 10 100000 | difference 2026-11-11 3 0 | buy 2026-11-12 2 20000")
}

// All or nothing, and nothing for a link that is not there any more.
func TestBrokerAllOrNothing(t *testing.T) {
	f := newBroker(t)
	f.exec(`CREATE TRIGGER fails BEFORE INSERT ON trades WHEN NEW.broker_ref = 'T2' BEGIN SELECT RAISE(ABORT, 'no'); END`)
	apply := func() error {
		_, err := f.s.ApplyBroker(context.Background(), bert, ledger.BrokerData{Trades: rows(row("buy", "T1", etf, "2026-03-02", 1, 100), row("buy", "T2", other, "2026-03-03", 1, 100))}, early(today))
		return err
	}
	if apply() == nil {
		t.Error("a write that failed is no error")
	}
	if n := rowCount(t, f.d, `SELECT (SELECT COUNT(*) FROM accounts) + (SELECT COUNT(*) FROM positions) + (SELECT COUNT(*) FROM trades) + (SELECT COUNT(*) FROM broker_links WHERE last_fetch IS NOT NULL OR account_id IS NOT NULL)`); n != 0 {
		t.Errorf("%d rows left of a fetch that failed", n)
	}
	f.exec(`DROP TRIGGER fails`)
	f.exec(`DELETE FROM broker_links`)
	if err := apply(); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("without a link: %v", err)
	}
	if n := rowCount(t, f.d, `SELECT COUNT(*) FROM accounts`); n != 0 {
		t.Error("an account without a link")
	}
}

// Sold for nothing is a loss of all of it that nobody sees, for the pieces agree: a
// merger, mostly. Saldo names it and shows the difference. A split that is booked as
// sold and bought on one day is none.
func TestBrokerSoldForNothing(t *testing.T) {
	bought := row("buy", "T1", etf, "2026-03-02", 10, 100000)
	gone := row("sell", "T2", etf, "2026-11-16", 10, 0)
	unread := row("buy", "T3", etf, "2026-11-16", 20, 0)
	unread.Unusable = true
	const stays = "11/Etf 0 | buy 2026-03-02 10 100000"
	for what, c := range map[string]struct {
		list    []ledger.BrokerTrade
		count   float64
		skipped string
		want    string
	}{
		"alone":                 {rows(gone), 0, `["Fonds 11/Etf"]`, stays},
		"into another ETF":      {rows(gone, row("buy", "T3", other, "2026-11-16", 10, 0)), 0, `["Fonds 11/Etf"]`, stays},
		"bought the day after":  {rows(gone, row("buy", "T3", etf, "2026-11-17", 20, 200000)), 20, `["Fonds 11/Etf"]`, "11/Etf 20 | buy 2026-03-02 10 100000 | buy 2026-11-17 20 200000"},
		"a purchase unread":     {rows(gone, unread), 20, `["Fonds 11/Etf"]`, "11/Etf 20 | buy 2026-03-02 10 100000"},
		"a split, for nothing":  {rows(gone, row("buy", "T3", etf, "2026-11-16", 20, 0)), 20, `[]`, "11/Etf 20 | buy 2026-03-02 10 100000 | buy 2026-11-16 20 0 | sell 2026-11-16 10 0"},
		"for a cent it is sold": {rows(row("sell", "T2", etf, "2026-11-16", 10, 1)), 0, `[]`, "11/Etf 0 | buy 2026-03-02 10 100000 | sell 2026-11-16 10 1"},
	} {
		f := newBroker(t)
		id := f.fetch("2026-11-14", "", rows(bought), open(etf, "2026-03-02", 10))
		f.fetch(today, "2026-11-07", c.list, open(etf, "2026-11-16", c.count))
		f.exec(`DELETE FROM positions WHERE broker_ref = '12/Etf'`)
		f.wants(what, c.want)
		f.skipped(what, c.skipped)
		if a := recvMust[ledger.Account](t)(f.s.Account(context.Background(), bert, id, early(today))); c.want == stays && a.Balance != 100000 {
			t.Errorf("%s: worth %d, want the € 1.000 that went in", what, a.Balance)
		}
	}
}

// Splits without a "Beginstand" (TestBrokerOpening), with a price: what the account
// shows then, and after the owner says what the old pieces cost.
func TestBrokerSplitBeforeLinking(t *testing.T) {
	for what, c := range map[string]struct {
		bought                         ledger.BrokerTrade
		open                           ledger.BrokerPosition
		price                          int64 // of the first close, on 2 June
		value, own                     int64
		missing, paid, settled, growth int64
	}{
		// 90 x € 160 = € 14.400 and 10 missing; those cost € 9.000: 100 x 160 - 9.000 = € 7.000
		"free pieces": {row("buy", "T1", etf, "2026-05-04", 90, 0), open(etf, "2026-05-04", 90), 1600000, 1440000, 0, 10, 900000, 1600000, 700000},
		// 2 x € 45 = € 90, bought for € 900, and 118 missing; the old ones cost € 4.500: 120 x 45 - 900 - 4.500 = 0
		"ten for one": {row("buy", "T1", etf, "2026-02-10", 2, 90000), open(etf, "2026-02-10", 20), 450000, 9000, 90000, 118, 450000, 540000, 0},
		// 20 x € 100 = € 2.000, bought for € 200, and 82 missing; the old ones cost € 10.000: 102 x 100 - 200 - 10.000 = 0
		"one for ten": {row("buy", "T1", etf, "2026-02-10", 20, 20000), open(etf, "2026-02-10", 2), 1000000, 200000, 20000, 82, 1000000, 1020000, 0},
	} {
		f := newBroker(t)
		old := open(etf, "2019-05-06", 100)
		if what == "free pieces" {
			old.Quantity = 10 * million
		}
		id := f.fetch(today, "", rows(c.bought), old, c.open)
		p := f.link(f.at(id, etf).ID, isinA, closeOf("2026-06-02", c.price), closeOf("2026-11-17", c.price))
		if p.Value != c.value || p.Own != c.own || *p.BrokerQuantity-p.Quantity != c.missing*million {
			t.Errorf("%s: %+v", what, p)
		}
		f.differs(what, id, ledger.DifferenceInput{PositionID: p.ID, Quantity: c.missing * million, Date: "2026-06-02", Amount: c.paid}, "")
		if got := f.at(id, etf); got.Value != c.settled || got.Own != c.own+c.paid || got.Growth != c.growth || got.Quantity != *got.BrokerQuantity {
			t.Errorf("%s, settled: %+v", what, got)
		}
	}
}

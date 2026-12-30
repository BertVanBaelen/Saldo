package demo

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// The savings and investments story (plan 2.0, task 20): interest on Bert's
// Spaarrekening, an account with three ETFs and a fund kept by its total value.
//
// Everything is invented. The ISINs are made up, with a right check digit so that
// the app takes them; none is known to belong to an ETF. Every price follows from
// the table below, so each demo has the same amounts.

// etf is an invented ETF: its first and last closing price and how far the days
// between stray from the line between them, in cents, and what Bert did with it.
type etf struct {
	isin, code, name string
	from, to, swing  int64
	trades           []etfTrade
}

// etfTrade is at the closing price of its day; fewer than 0 pieces is a sale.
type etfTrade struct {
	date   string
	pieces int64 // millionths
}

var etfs = []etf{
	{"XS0000000108", "VOORBEELD-WERELD.AS", "Voorbeeld Wereld ETF", 8620, 10425, 550,
		[]etfTrade{{"2025-12-03", 20_000_000}, {"2026-03-04", 15_000_000}, {"2026-06-03", 12_500_000}, {"2026-09-02", 10_000_000}}},
	{"XS0000000207", "VOORBEELD-OBLIGATIES.BR", "Voorbeeld Obligaties ETF", 5120, 4780, -90, []etfTrade{{"2026-01-14", 40_000_000}}},
	{"XS0000000306", "VOORBEELD-EUROPA.XETRA", "Voorbeeld Europa ETF", 3040, 3710, 240,
		[]etfTrade{{"2025-12-10", 30_000_000}, {"2026-08-19", -30_000_000}}},
	{"XS0000000405", "VOORBEELD-VASTGOED.PA", "Voorbeeld Vastgoed ETF", 2410, 2560, -120, nil}, // not Bert's: to type a first purchase of
}

// typed is an amount on a day, with the own money put in since the one before.
type typed struct {
	date         string
	balance, own int64
}

var fundAmounts = []typed{
	{"2025-10-31", 328640, 300000},
	{"2025-12-31", 436115, 100000},
	{"2026-03-31", 429780, 0},
	{"2026-06-30", 448960, 0},
	{"2026-10-30", 461235, 0},
}

// savingsAmounts come before the one amount Seed gives the Spaarrekening. The own
// money is the transfers of the bank story; the rest is interest.
var savingsAmounts = []typed{
	{"2025-11-03", 1013530, 1013530},
	{"2026-01-02", 1063170, 40000},
	{"2026-04-02", 1125305, 60000},
	{"2026-07-02", 1187585, 60000},
}

const savingsOwn = 60000 // own money in the amount of Seed: August (twice) and September

// closes are the closing prices of a year, on weekdays up to the day before the
// demo's.
func (e etf) closes() []wealth.Close {
	const last = 260 // the number of the last weekday, counted from 0
	// wave is a triangle between -length and length; every length used fits a
	// whole number of times in last, so it is 0 on the first and the last day.
	wave := func(i, length int64) int64 {
		switch x := i % length * 4; {
		case x <= length:
			return x
		case x <= 3*length:
			return 2*length - x
		default:
			return x - 4*length
		}
	}
	end, _ := time.Parse(time.DateOnly, fake.StoryEnd)
	var out []wealth.Close
	for d := end.AddDate(-1, 0, 0); d.Before(end); d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		i := int64(len(out))
		cents := e.from + (e.to-e.from)*i/last + e.swing*(wave(i, 130)+wave(i, 52)+wave(i, 20))/(130+52+20)
		out = append(out, wealth.Close{Date: d.Format(time.DateOnly), Price: cents * 100})
	}
	return out
}

// booked is what a trade comes to at the closing price of its day, with € 3,00 for the
// broker and 0,12 % stock-exchange tax as its costs.
func (t etfTrade) booked(closes []wealth.Close) (price, amount, costs int64, err error) {
	i := slices.IndexFunc(closes, func(c wealth.Close) bool { return c.Date == t.date })
	if i < 0 {
		return 0, 0, 0, fmt.Errorf("investments: no price on %s", t.date)
	}
	price = closes[i].Price
	amount = wealth.Amount(max(t.pieces, -t.pieces), price)
	return price, amount, 300 + (amount*12+5000)/10000, nil
}

// Prices is demo mode's price service: it asks nobody and knows only the ETFs
// above, and by their ticker too those of saxo.go.
func Prices() *prices.Fake {
	// Saving a key searches for this one. It has no price, so nobody can buy it.
	const checkISIN = "IE00B4L5Y983"
	f := &prices.Fake{Listings: map[string][]prices.Listing{checkISIN: {{ISIN: checkISIN}}}, Prices: map[string][]wealth.Close{}}
	add := func(e etf) []prices.Listing {
		closes := e.closes()
		last := closes[len(closes)-1]
		f.Listings[e.isin] = []prices.Listing{{ISIN: e.isin, Code: e.code, Name: e.name, Currency: "EUR", Price: last.Price, Date: last.Date}}
		f.Prices[e.code] = closes
		return f.Listings[e.isin]
	}
	for _, e := range etfs {
		add(e)
	}
	for _, e := range saxoETFs {
		ticker, _, _ := strings.Cut(e.code, ".")
		f.Listings[ticker] = add(e.etf)
	}
	return f
}

// SeedInvestments adds the savings and investments story to a demo database that
// Seed filled, and gives Bert a key for p, the service on Prices. It is a
// separate step, run by demo mode only, because it changes what Bert saves and
// invests, which the tests' demo story pins. It does nothing when the story is
// already there.
func SeedInvestments(ctx context.Context, db *sql.DB, p *prices.Service, log *slog.Logger) (bool, error) {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	var isDemo, done bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM app_settings WHERE key = 'demo'),
		EXISTS (SELECT 1 FROM app_settings WHERE key = 'demo_investments')`).Scan(&isDemo, &done)
	switch {
	case err != nil:
		return false, err
	case !isDemo:
		return false, ErrNotDemoDatabase
	case done:
		return false, nil
	}
	// Outside the transaction, so first: a start that stops halfway does it again.
	if err := p.SaveKey(ctx, Bert, "demo"); err != nil {
		return false, fmt.Errorf("demo: %w", err)
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if err := seedInvestments(ctx, tx); err != nil {
		return false, fmt.Errorf("demo: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO app_settings (key, value) VALUES ('demo_investments', '1')`); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	log.Info("demo savings and investments seeded")
	return true, nil
}

func seedInvestments(ctx context.Context, tx *sql.Tx) error {
	exec := func(q string, args ...any) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}
	amounts := func(account int64, list []typed) error {
		for _, a := range list {
			if err := exec(`INSERT INTO balance_snapshots (account_id, balance, own_in, date, origin) VALUES (?, ?, ?, ?, 'manual')`,
				account, a.balance, a.own, a.date); err != nil {
				return err
			}
		}
		return nil
	}

	// The one amount of Seed gets its own money. When Bert changed that history in
	// an older demo, it stays as it is.
	savings := manualAccounts[0]
	res, err := tx.ExecContext(ctx, `UPDATE balance_snapshots SET own_in = ?1 WHERE account_id = ?2 AND date = ?3 AND balance = ?4 AND own_in IS NULL
		AND (SELECT COUNT(*) FROM balance_snapshots WHERE account_id = ?2) = 1`, savingsOwn, savings.id, savings.updated, savings.balance)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 1 {
		if err := amounts(savings.id, savingsAmounts); err != nil {
			return err
		}
	}

	investment := func(name, colour, tracking string) (id int64, err error) {
		const created = "2026-06-03T08:22:00Z"
		if err := tx.QueryRowContext(ctx, `INSERT INTO accounts (type, source, name, colour, tracking, created_by, created_at)
			VALUES ('investment', 'manual', ?, ?, ?, ?, ?) RETURNING id`, name, colour, tracking, Bert, created).Scan(&id); err != nil {
			return 0, err
		}
		return id, exec(`INSERT INTO account_access (account_id, user_id, role, permission, joined_at) VALUES (?, ?, 'manager', 'edit', ?)`, id, Bert, created)
	}
	account, err := investment("Beleggingen", "blue", "positions")
	if err != nil {
		return err
	}
	for _, e := range etfs {
		if len(e.trades) == 0 {
			continue
		}
		var position int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO positions (account_id, isin, code, name) VALUES (?, ?, ?, ?) RETURNING id`,
			account, e.isin, e.code, e.name).Scan(&position); err != nil {
			return err
		}
		closes := e.closes()
		for _, c := range closes {
			if err := exec(`INSERT INTO prices (position_id, date, price) VALUES (?, ?, ?)`, position, c.Date, c.Price); err != nil {
				return err
			}
		}
		for _, t := range e.trades {
			price, amount, costs, err := t.booked(closes)
			if err != nil {
				return err
			}
			kind, pieces := "buy", t.pieces
			if pieces < 0 {
				kind, pieces = "sell", -pieces
			}
			if err := exec(`INSERT INTO trades (position_id, kind, date, quantity, price, amount, costs) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				position, kind, t.date, pieces, price, amount, costs); err != nil {
				return err
			}
		}
	}
	fund, err := investment("Pensioenspaarfonds", "teal", "total")
	if err != nil {
		return err
	}
	return amounts(fund, fundAmounts)
}

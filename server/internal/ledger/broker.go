package ledger

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// A fetch at a broker (2.0, design section 9): what it does to the account is all
// decided here. In doubt a trade is left out or left alone, for then the pieces differ
// from what the broker counts, and that is shown; a wrong amount is not.

const (
	// brokerLate is how many days a purchase that is in the positions already may be
	// missing from the report, which is made once a day.
	brokerLate = 3
	maxSkipped = 50 // names
)

// BrokerTrade is a row of a broker's report of purchases and sales.
type BrokerTrade struct {
	ID       string // the broker's number of the trade
	Ref      string // the broker's number of the ETF or share, "" for what Saldo does not keep
	Name     string
	Symbol   string // such as ABCD:xams
	Kind     string // buy or sell; the broker's own word for anything else, which Saldo cannot use
	Date     string // "" when it cannot be read
	Quantity int64  // millionths
	Amount   int64  // cents in euro as booked, so with the costs
	Unusable bool   // something in the row cannot be read, or it was not booked in euro
}

// BrokerPosition is an open purchase: an ETF or share has a row for each.
type BrokerPosition struct {
	Ref, Name, Symbol string // as in BrokerTrade
	Opened            string // the day
	Quantity          int64
	Unusable          bool
}

// BrokerData is everything of one fetch.
type BrokerData struct {
	From      string // the first day asked, "" for as far back as there is
	Trades    []BrokerTrade
	Positions []BrokerPosition
}

// instrument is one ETF or share: what Saldo has of it, and what a fetch says.
type instrument struct {
	id                int64 // 0 while it is not in Saldo
	ref, name, symbol string
	trades            []Trade

	report  []BrokerTrade    // the ones to take over, oldest first
	open    []BrokerPosition // its open rows
	count   int64            // the pieces the broker counts
	unsure  bool             // it has a row Saldo cannot use
	unknown bool             // one of those is an open row: how many there are is not known
}

// ApplyBroker puts one fetch on the account of the user's link, all of it or nothing,
// and returns that account; the first fetch makes it. apperr.ErrNotFound: the link is gone.
func (s *Store) ApplyBroker(ctx context.Context, user int64, b BrokerData, now time.Time) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var account int64
	var history, raw string
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(account_id, 0), COALESCE(history_from, ''), skipped FROM broker_links WHERE user_id = ?`, user).
		Scan(&account, &history, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, apperr.ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	var skipped []string
	if err := json.Unmarshal([]byte(raw), &skipped); err != nil {
		return 0, err
	}
	if account == 0 {
		tracking := trackPositions
		if account, err = insertAccount(ctx, tx, user, NewAccount{Name: "Saxo", Type: "investment", Colour: Colours[0], Tracking: &tracking}, nil); err != nil {
			return 0, err
		}
	}
	// Typed while there was no link: signing in again asked before this replaces them.
	for _, q := range []string{
		`DELETE FROM trades WHERE origin = 'typed' AND position_id IN (SELECT id FROM positions WHERE account_id = ?)`,
		`DELETE FROM positions WHERE account_id = ? AND broker_ref IS NULL AND id NOT IN (SELECT position_id FROM trades)`,
	} {
		if _, err := tx.ExecContext(ctx, q, account); err != nil {
			return 0, err
		}
	}
	list, err := loadInstruments(ctx, tx, account)
	if err != nil {
		return 0, err
	}
	first := history == ""
	list, reported, names, begins := b.sort(list, history, now)
	for _, in := range list {
		write, remove := in.settle(b.From, begins, first, reported)
		if err := in.store(ctx, tx, account, write, remove); err != nil {
			return 0, err
		}
	}
	for _, n := range names {
		if len(skipped) < maxSkipped && !slices.Contains(skipped, n) {
			skipped = append(skipped, n)
		}
	}
	text, err := json.Marshal(skipped)
	if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE broker_links SET account_id = ?, history_from = ?, last_fetch = ?, fetch_error = NULL, skipped = ? WHERE user_id = ?`,
		account, begins, now.UTC().Format(time.RFC3339), string(text), user); err != nil {
		return 0, err
	}
	return account, tx.Commit()
}

// loadInstruments reads what the account has from the broker, oldest first.
func loadInstruments(ctx context.Context, tx *sql.Tx, account int64) ([]*instrument, error) {
	trades, err := loadTrades(ctx, tx, `JOIN positions p ON p.id = t.position_id WHERE p.account_id = ?`, account)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, broker_ref FROM positions WHERE account_id = ? AND broker_ref IS NOT NULL ORDER BY id`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*instrument
	for rows.Next() {
		in := &instrument{}
		if err := rows.Scan(&in.id, &in.ref); err != nil {
			return nil, err
		}
		in.trades = trades[in.id]
		out = append(out, in)
	}
	return out, rows.Err()
}

// usable reports whether the row is a purchase or sale within the bounds of a typed one.
func (t BrokerTrade) usable(now time.Time) bool {
	return !t.Unusable && t.ID != "" && t.Ref != "" && (t.Kind == "buy" || t.Kind == "sell") && t.Amount >= 0 && t.Amount <= MaxBalance &&
		TradeInput{Date: t.Date, Quantity: t.Quantity, Price: wealth.PriceOf(t.Quantity, t.Amount)}.Check(now) == nil
}

func brokerName(name, symbol string) string {
	return cmp.Or(prices.Clean(name), prices.Clean(symbol), "Onbekend effect")
}

// sort deals a fetch out over the ETFs and shares: those of list, and the new ones
// after them. begins is the first day of the history, reported the ETF or share of
// every number in the report ("" for a row that cannot be used), names what is left out.
func (b BrokerData) sort(list []*instrument, history string, now time.Time) (out []*instrument, reported map[string]string, names []string, begins string) {
	type refDay struct{ ref, day string }
	known := map[refDay]bool{} // the days of which a report had something of an ETF or share
	find := map[string]*instrument{}
	for _, in := range list {
		find[in.ref] = in
		for _, t := range in.trades {
			if t.Origin == "saxo" {
				known[refDay{in.ref, t.Date}] = true
			}
		}
	}
	get := func(ref, name, symbol string) *instrument {
		in := find[ref]
		if in == nil {
			in = &instrument{ref: ref, name: brokerName(name, symbol), symbol: prices.Clean(symbol)}
			find[ref], list = in, append(list, in)
		}
		return in
	}
	day, late := today(now), today(now.AddDate(0, 0, -brokerLate))
	begins = day

	// A row that comes twice counts once; two trades with one number are neither of them sure.
	var rows []BrokerTrade
	at := map[string]int{}
	for _, t := range b.Trades {
		t.Unusable = !t.usable(now)
		if t.Date >= "1970-01-01" && t.Date <= day {
			begins = min(begins, t.Date)
			known[refDay{t.Ref, t.Date}] = true
		}
		if t.ID != "" && (t.Kind == "buy" || t.Kind == "sell") { // a "Cancel" of the same number is no trade
			i, twice := at[t.ID]
			if twice && rows[i] == t {
				continue
			}
			if twice {
				rows[i].Unusable, t.Unusable = true, true
			} else {
				at[t.ID] = len(rows)
			}
		}
		rows = append(rows, t)
	}
	bought := map[refDay]bool{}
	for _, t := range rows {
		if t.Kind == "buy" && !t.Unusable {
			bought[refDay{t.Ref, t.Date}] = true
		}
	}
	reported = map[string]string{}
	var trades []BrokerTrade
	for _, t := range rows {
		// Sold for nothing: merged into another ETF, mostly. It would lose all its value while
		// the pieces agree. With a purchase on that day it is a split.
		if t.Kind == "sell" && t.Amount == 0 && !bought[refDay{t.Ref, t.Date}] {
			t.Unusable = true
		}
		if !t.Unusable {
			reported[t.ID] = t.Ref
			trades = append(trades, t)
			continue
		}
		name := brokerName(t.Name, t.Symbol)
		if t.Kind != "buy" && t.Kind != "sell" && t.Kind != "" {
			name = prices.Clean(name + " (" + t.Kind + ")")
		}
		names = append(names, name)
		if _, ok := reported[t.ID]; !ok {
			reported[t.ID] = ""
		}
		if t.Ref != "" {
			get(t.Ref, t.Name, t.Symbol).unsure = true
		}
	}

	for _, p := range b.Positions {
		switch {
		case p.Unusable || p.Ref == "" || p.Quantity > maxQuantity || p.Quantity < -maxQuantity:
			names = append(names, brokerName(p.Name, p.Symbol))
			if p.Ref != "" {
				in := get(p.Ref, p.Name, p.Symbol)
				in.unsure, in.unknown = true, true
			}
		case p.Opened >= late && !known[refDay{p.Ref, p.Opened}]:
			begins = min(begins, p.Opened) // else its trade is from before the history tomorrow
		default:
			in := get(p.Ref, p.Name, p.Symbol)
			in.count += p.Quantity
			in.open = append(in.open, p)
		}
	}
	begins = cmp.Or(history, begins)

	// On one day the sales first: the last price of a split that is booked as a sale of the
	// old pieces and a purchase of the new ones is then the new one (wealth.PriceOn).
	slices.SortStableFunc(trades, func(a, b BrokerTrade) int {
		return cmp.Or(strings.Compare(a.Date, b.Date), -strings.Compare(a.Kind, b.Kind))
	})
	for _, t := range trades {
		if t.Date >= begins { // what is from before it is in a "Beginstand"
			in := get(t.Ref, t.Name, t.Symbol)
			in.report = append(in.report, t)
		}
	}
	return list, reported, names, begins
}

func (t Trade) pieces() int64 {
	if t.Kind == "sell" {
		return -t.Quantity
	}
	return t.Quantity
}

// settle works out the trades the ETF or share should have. write are those that are
// new (without an id) or changed, remove the ids of those that are gone.
func (in *instrument) settle(from, begins string, first bool, reported map[string]string) (write []Trade, remove []int64) {
	for _, r := range in.report {
		t := Trade{Kind: r.Kind, Date: r.Date, Quantity: r.Quantity, Price: wealth.PriceOf(r.Quantity, r.Amount), Amount: r.Amount, Origin: "saxo", ref: r.ID}
		i := slices.IndexFunc(in.trades, func(o Trade) bool { return o.ref == t.ref })
		if i < 0 {
			in.trades, write = append(in.trades, t), append(write, t)
			continue
		}
		t.ID, t.Costs = in.trades[i].ID, in.trades[i].Costs
		if t != in.trades[i] {
			in.trades[i], write = t, append(write, t)
		}
	}

	// Gone from the days that were asked: cancelled, unless the broker still counts its
	// pieces. Then the list had a hole.
	var held int64
	var gone []Trade
	for _, t := range in.trades {
		held += t.pieces()
		ref, ok := reported[t.ref]
		if t.Origin == "saxo" && t.Date >= max(from, begins) && (!ok || ref != "" && ref != in.ref) {
			gone = append(gone, t)
		}
	}
	for len(gone) > 0 && held != in.count && !in.unknown {
		// the one that explains what the broker counts, else the oldest
		i := max(0, slices.IndexFunc(gone, func(t Trade) bool { return held-t.pieces() == in.count }))
		held -= gone[i].pieces()
		remove = append(remove, gone[i].ID)
		gone = slices.Delete(gone, i, i+1)
	}
	in.trades = slices.DeleteFunc(in.trades, func(t Trade) bool { return slices.Contains(remove, t.ID) })

	if first && !in.unsure && in.short(begins) {
		quantity, h := in.count-held, wealth.Holding{Trades: wealthTrades(in.trades)}
		for _, t := range in.trades {
			quantity = max(quantity, -h.Quantity(t.Date))
		}
		price := openingPrice(begins, nil, in.trades)
		if amount := wealth.Amount(quantity, price); quantity > 0 && quantity <= maxQuantity && amount <= MaxBalance {
			t := Trade{Kind: "buy", Date: begins, Quantity: quantity, Price: price, Amount: amount, Origin: "opening"}
			in.trades, write = append(in.trades, t), append(write, t)
		}
	}
	return write, remove
}

// short reports whether there is evidence that the history does not go back to the
// first purchase: an open row from before it, or a sale first. Too few pieces alone are
// none: that can be a split, and a "Beginstand" would make a loss of it. Nor is there one
// with signs of a split since: a trade for nothing, or pieces open from the days of the
// history that are more than were bought in them, or fewer than that less what was sold.
// Its pieces and its price are then of two sizes.
func (in *instrument) short(begins string) bool {
	old, saleFirst := false, len(in.report) > 0
	var held, bought, sold int64
	for _, p := range in.open {
		if p.Opened < begins {
			old = true
		} else {
			held += max(p.Quantity, 0) // a sale that is not settled yet has a row below 0
		}
	}
	for _, t := range in.report {
		if t.Amount == 0 {
			return false
		}
		if t.Kind == "buy" {
			bought += t.Quantity
			saleFirst = saleFirst && t.Date != in.report[0].Date
		} else {
			sold += t.Quantity
		}
	}
	return bought-sold <= held && held <= bought && (old || saleFirst)
}

// openingPrice is what a piece of a "Beginstand" was worth on its day: the last
// closing price, at most 10 days old, else the first price after it, of a close or of
// a real trade; 0 when none is known. On one day the close counts, then the trade that
// was stored first.
func openingPrice(day string, closes []wealth.Close, trades []Trade) int64 {
	d, _ := time.Parse(time.DateOnly, day)
	oldest := d.AddDate(0, 0, -10).Format(time.DateOnly)
	next := slices.IndexFunc(closes, func(c wealth.Close) bool { return c.Date > day })
	if next < 0 {
		next = len(closes)
	}
	if next > 0 && closes[next-1].Date >= oldest {
		return closes[next-1].Price
	}
	var best Trade
	for _, t := range trades {
		if (t.Origin == "saxo" || t.Origin == "typed") && t.Price > 0 && t.Date >= day &&
			(best.Date == "" || t.Date < best.Date || t.Date == best.Date && t.ID < best.ID) {
			best = t
		}
	}
	if next < len(closes) && (best.Date == "" || closes[next].Date <= best.Date) {
		return closes[next].Price
	}
	return best.Price
}

// store writes what settle decided, and what the broker counts. An ETF or share
// without trades of which the broker has none either is no longer kept.
func (in *instrument) store(ctx context.Context, tx *sql.Tx, account int64, write []Trade, remove []int64) error {
	empty := len(in.trades) == 0 && (in.unknown || in.count == 0)
	switch {
	case in.id == 0 && empty:
		return nil
	case in.id == 0:
		if err := tx.QueryRowContext(ctx, `INSERT INTO positions (account_id, name, broker_ref, broker_symbol) VALUES (?, ?, ?, NULLIF(?, '')) RETURNING id`,
			account, in.name, in.ref, in.symbol).Scan(&in.id); err != nil {
			return err
		}
	case empty && !in.unknown:
		_, err := tx.ExecContext(ctx, `DELETE FROM positions WHERE id = ?`, in.id)
		return err
	}
	for _, id := range remove {
		if _, err := tx.ExecContext(ctx, `DELETE FROM trades WHERE id = ?`, id); err != nil {
			return err
		}
	}
	for _, t := range write {
		q, args := `INSERT INTO trades (kind, date, quantity, price, amount, position_id, origin, broker_ref) VALUES (?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''))`,
			[]any{t.Kind, t.Date, t.Quantity, t.Price, t.Amount, in.id, t.Origin, t.ref}
		if t.ID != 0 { // typed costs stay
			q, args = `UPDATE trades SET kind = ?, date = ?, quantity = ?, price = ?, amount = ? WHERE id = ?`, append(args[:5:5], t.ID)
		}
		if _, err := tx.ExecContext(ctx, q, args...); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `UPDATE positions SET broker_quantity = ?1 WHERE id = ?2 AND broker_quantity IS NOT ?1`,
		sql.NullInt64{Int64: in.count, Valid: !in.unknown}, in.id)
	return err
}

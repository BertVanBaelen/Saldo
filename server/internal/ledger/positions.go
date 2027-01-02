package ledger

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// ETFs and shares (2.0): purchases and sales as typed, and the closing prices
// beside them. What they are worth and earned is wealth.Holdings' answer.

// trackPositions is accounts.tracking of an investment kept per ETF or share.
const trackPositions = "positions"

const (
	maxQuantity = 1_000_000_000 * 1_000_000 // millionths of a piece
	maxPrice    = 10_000_000 * 10_000       // hundredths of a cent (€ 10.000.000)
)

const (
	msgFollowsTrades = "De waarde van deze belegging volgt uit je aankopen."
	msgNoPositions   = "Deze rekening houdt geen ETF's of aandelen bij."
	msgFromSaxo      = "Aankopen op deze rekening komen van Saxo."
	msgOtherFields   = "De gegevens kloppen niet."
)

// TradeInput is a purchase or sale as typed. A new one names a position of the
// account, or brings the listing of its ISIN with a year of closing prices.
type TradeInput struct {
	PositionID             int64
	Sell                   bool
	Date                   string
	Quantity, Price, Costs int64 // millionths of a piece, hundredths of a cent, cents
	Listing                *prices.Listing
	Closes                 []wealth.Close
}

// Position is one ETF or share of an account, over its whole life.
type Position struct {
	ID       int64   `json:"id"`
	ISIN     *string `json:"isin"` // nil while no price is linked, as Price
	Name     string  `json:"name"`
	Exchange string  `json:"exchange"`
	Quantity int64   `json:"quantity"` // 0 is sold
	// Price is what is known of PriceDate, to show. The value is not always
	// the pieces at this price: a split waits for its first new one.
	Price          *int64  `json:"price"`
	PriceDate      *string `json:"priceDate"`
	CloseDate      *string `json:"closeDate"` // of the newest closing price, never of an own purchase
	Value          int64   `json:"value"`
	Own            int64   `json:"own"`
	Growth         int64   `json:"growth"`
	PercentTenths  *int64  `json:"percentTenths"`
	Priced         bool    `json:"priced"`
	BrokerQuantity *int64  `json:"brokerQuantity"`
	Oversold       *string `json:"oversold"` // the first day more was sold than Saldo saw bought
	Trades         []Trade `json:"trades"`   // oldest first

	holding wealth.Holding
}

// Trade is a stored purchase or sale. Amount is without the costs.
type Trade struct {
	ID       int64  `json:"id"`
	Kind     string `json:"kind"` // buy or sell
	Date     string `json:"date"`
	Quantity int64  `json:"quantity"`
	Price    int64  `json:"price"`
	Amount   int64  `json:"amount"`
	Costs    int64  `json:"costs"`
	Origin   string `json:"origin"`

	ref string // the broker's number of it
}

// priced reports whether the price is what a piece was worth on that day, and the amount
// what was once paid for them elsewhere: of a "Beginstand", and of a difference that
// brought pieces for money. Any other difference has no price.
func (t Trade) priced() bool {
	return t.Origin == "opening" || t.Origin == "difference" && t.Kind == "buy" && t.Amount > 0
}

// Closes are the first and the last closing price known, "" without any.
func (p Position) Closes() (first, last string) {
	if n := len(p.holding.Closes); n > 0 {
		return p.holding.Closes[0].Date, p.holding.Closes[n-1].Date
	}
	return "", ""
}

// Check refuses what cannot be right whatever is on the account.
func (in TradeInput) Check(now time.Time) error {
	_, err := time.Parse(time.DateOnly, in.Date)
	switch {
	case err != nil || in.Date > today(now) || in.Date < "1970-01-01": // a year typed as 26
		return apperr.Invalid("Kies vandaag of een dag in het verleden.")
	case in.Quantity <= 0:
		return apperr.Invalid("Vul in hoeveel stuks het zijn.")
	case in.Quantity > maxQuantity:
		return apperr.Invalid("Dit aantal is te groot.")
	case in.Price < 0 || in.Costs < 0:
		return apperr.Invalid("De prijs en de kosten kunnen niet negatief zijn.")
	case in.Price > maxPrice:
		return apperr.Invalid("Deze prijs is te hoog.")
	case in.Costs > MaxBalance || wealth.Amount(in.Quantity, in.Price) > MaxBalance:
		return apperr.Invalid("Dit bedrag is te groot.")
	}
	return nil
}

func (in TradeInput) kind() string {
	if in.Sell {
		return "sell"
	}
	return "buy"
}

// Oversold refuses to sell more than the held pieces of a day.
func Oversold(day string, held int64, now time.Time) error {
	pieces := "geen"
	if held > 0 {
		pieces = piecesDutch(held)
	}
	return apperr.Invalid("Op " + dayDutch(day, now) + " had je er " + pieces + ".")
}

// CanTrade is nil when the viewer may type purchases and sales on the account.
func (s *Store) CanTrade(ctx context.Context, viewer, account int64) error {
	return canTrade(ctx, s.db, viewer, account)
}

func canTrade(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, viewer, account int64) error {
	a, err := accessOf(ctx, q, viewer, account)
	if err != nil {
		return err
	}
	if err := a.edit(); err != nil {
		return err
	}
	if a.tracking != trackPositions {
		return apperr.Invalid(msgNoPositions)
	}
	return nil
}

// AddTrade stores a purchase or sale and returns its position. A position that
// is not on the account is apperr.ErrNotFound.
func (s *Store) AddTrade(ctx context.Context, viewer, account int64, in TradeInput, now time.Time) (Position, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Position{}, err
	}
	defer tx.Rollback()
	if err := canTrade(ctx, tx, viewer, account); err != nil {
		return Position{}, err
	}
	if err := mayType(ctx, tx, account); err != nil {
		return Position{}, err
	}
	if err := in.Check(now); err != nil {
		return Position{}, err
	}
	position, err := positionFor(ctx, tx, account, in, now)
	if err != nil {
		return Position{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO trades (position_id, kind, date, quantity, price, amount, costs) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		position, in.kind(), in.Date, in.Quantity, in.Price, wealth.Amount(in.Quantity, in.Price), in.Costs); err != nil {
		return Position{}, err
	}
	if err := checkHeld(ctx, tx, position, now); err != nil {
		return Position{}, err
	}
	if err := tx.Commit(); err != nil {
		return Position{}, err
	}
	return s.position(ctx, account, position, now)
}

// positionFor is the position a new trade belongs to. One for a new ISIN is
// made here with its closing prices, unless another save was first while the
// price service was asked: then the trade joins that one.
func positionFor(ctx context.Context, tx *sql.Tx, account int64, in TradeInput, now time.Time) (int64, error) {
	var l prices.Listing
	if in.Listing != nil {
		l = *in.Listing
	}
	var id int64
	err := tx.QueryRowContext(ctx, `SELECT id FROM positions WHERE account_id = ? AND (id = ? OR isin = ?) ORDER BY broker_ref IS NOT NULL, id LIMIT 1`,
		account, in.PositionID, l.ISIN).Scan(&id)
	if !errors.Is(err, sql.ErrNoRows) {
		return id, err
	}
	if in.Listing == nil {
		return 0, apperr.ErrNotFound
	}
	if err := tx.QueryRowContext(ctx, `INSERT INTO positions (account_id, isin, code, name, answered_at) VALUES (?, ?, ?, ?, ?) RETURNING id`,
		account, l.ISIN, l.Code, l.Name, now.UTC().Format(time.RFC3339)).Scan(&id); err != nil {
		return 0, err
	}
	return id, addCloses(ctx, tx, id, in.Closes)
}

func addCloses(ctx context.Context, tx *sql.Tx, position int64, closes []wealth.Close) error {
	for _, c := range closes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO prices (position_id, date, price) VALUES (?, ?, ?)
			ON CONFLICT (position_id, date) DO UPDATE SET price = excluded.price`, position, c.Date, c.Price); err != nil {
			return err
		}
	}
	return nil
}

// checkHeld ends every typed change of a position: it refuses when on any day
// more is sold than there was.
func checkHeld(ctx context.Context, tx *sql.Tx, position int64, now time.Time) error {
	trades, err := loadTrades(ctx, tx, `WHERE t.position_id = ?`, position)
	if err != nil {
		return err
	}
	if day, held, bad := (wealth.Holding{Trades: wealthTrades(trades[position])}).Oversold(); bad {
		return Oversold(day, held, now)
	}
	return nil
}

// storedTrade is a trade that is there, as far as a change needs it.
type storedTrade struct {
	account, position int64
	origin            string
	TradeInput
}

// tradeOf finds a trade the viewer may change. A hidden one is apperr.ErrNotFound,
// one that came from elsewhere than these origins is refused.
func tradeOf(ctx context.Context, tx *sql.Tx, viewer, trade int64, origins ...string) (storedTrade, error) {
	var t storedTrade
	err := tx.QueryRowContext(ctx, `SELECT p.account_id, p.id, t.origin, t.kind = 'sell', t.date, t.quantity, t.price
		FROM trades t JOIN positions p ON p.id = t.position_id WHERE t.id = ?`, trade).
		Scan(&t.account, &t.position, &t.origin, &t.Sell, &t.Date, &t.Quantity, &t.Price)
	if errors.Is(err, sql.ErrNoRows) {
		return t, apperr.ErrNotFound
	}
	if err != nil {
		return t, err
	}
	if err := canTrade(ctx, tx, viewer, t.account); err != nil {
		return t, err
	}
	switch {
	case slices.Contains(origins, t.origin):
		return t, nil
	case t.origin == "typed":
		return t, apperr.Invalid(msgOtherFields)
	}
	return t, apperr.Invalid(msgFromSaxo)
}

// changeTrade changes a trade of one of these origins and returns its position.
func (s *Store) changeTrade(ctx context.Context, viewer, trade int64, now time.Time, change func(*sql.Tx, storedTrade) error, origins ...string) (Position, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Position{}, err
	}
	defer tx.Rollback()
	t, err := tradeOf(ctx, tx, viewer, trade, origins...)
	if err != nil {
		return Position{}, err
	}
	if err := change(tx, t); err != nil {
		return Position{}, err
	}
	if err := tx.Commit(); err != nil {
		return Position{}, err
	}
	return s.position(ctx, t.account, t.position, now)
}

// UpdateTrade replaces everything typed of a purchase or sale; its position,
// and so its ISIN, stays.
func (s *Store) UpdateTrade(ctx context.Context, viewer, trade int64, in TradeInput, now time.Time) (Position, error) {
	return s.changeTrade(ctx, viewer, trade, now, func(tx *sql.Tx, t storedTrade) error {
		if err := in.Check(now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE trades SET kind = ?, date = ?, quantity = ?, price = ?, amount = ?, costs = ? WHERE id = ?`,
			in.kind(), in.Date, in.Quantity, in.Price, wealth.Amount(in.Quantity, in.Price), in.Costs, trade); err != nil {
			return err
		}
		return checkHeld(ctx, tx, t.position, now)
	}, "typed")
}

// DeleteTrade removes a purchase or sale that was typed, and with the last one its
// position and closing prices. One of a broker stays: it can still count pieces of it,
// and the next fetch cleans up. A difference goes whatever is held then, for it is shown again.
func (s *Store) DeleteTrade(ctx context.Context, viewer, trade int64, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	t, err := tradeOf(ctx, tx, viewer, trade, "typed", "difference")
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM trades WHERE id = ?`, trade); err != nil {
		return err
	}
	if t.origin == "typed" {
		if err := checkHeld(ctx, tx, t.position, now); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM positions WHERE id = ? AND broker_ref IS NULL AND id NOT IN (SELECT position_id FROM trades)`, t.position); err != nil {
		return err
	}
	return tx.Commit()
}

// Positions returns the ETFs and shares of an account the viewer can see, those
// sold included, oldest first.
func (s *Store) Positions(ctx context.Context, viewer, account int64, now time.Time) ([]Position, error) {
	a, err := accessOf(ctx, s.db, viewer, account)
	if err != nil {
		return nil, err
	}
	if a.tracking != trackPositions {
		return nil, apperr.Invalid(msgNoPositions)
	}
	return s.positions(ctx, account, now)
}

func (s *Store) positions(ctx context.Context, account int64, now time.Time) ([]Position, error) {
	day := today(now)
	lists, err := s.loadPositions(ctx, []int64{account}, day, true)
	if err != nil {
		return nil, err
	}
	list := append([]Position{}, lists[account]...)
	for i := range list {
		list[i].figures(day)
	}
	return list, nil
}

// position is one position of an account the caller has checked.
func (s *Store) position(ctx context.Context, account, id int64, now time.Time) (Position, error) {
	list, err := s.positions(ctx, account, now)
	if err != nil {
		return Position{}, err
	}
	for _, p := range list {
		if p.ID == id {
			return p, nil
		}
	}
	return Position{}, apperr.ErrNotFound // deleted since
}

// figures fills in what follows from the trades and prices on a day.
func (p *Position) figures(day string) {
	line := []wealth.Line{wealth.Holdings{p.holding}}
	p.Quantity = p.holding.Quantity(day)
	p.Value, p.Own = wealth.At(line, day)
	p.Growth, p.PercentTenths = wealth.Growth(line, "", day), wealth.Percent(line, day)
	if price, date, ok := p.holding.PriceOn(day); ok && p.Priced {
		p.Price, p.PriceDate = &price, &date
	}
	if _, last := p.Closes(); last != "" {
		p.CloseDate = &last
	}
	if short := p.holding.Short; short != "" {
		p.Oversold = &short
	}
}

// loadPositions reads the positions of accounts the caller has checked, oldest
// first and without their figures. history is every closing price; without it
// only those that count on day, all a balance needs.
func (s *Store) loadPositions(ctx context.Context, accounts []int64, day string, history bool) (map[int64][]Position, error) {
	out := map[int64][]Position{}
	if len(accounts) == 0 {
		return out, nil
	}
	in := idList(accounts)
	trades, err := loadTrades(ctx, s.db, `JOIN positions p ON p.id = t.position_id WHERE p.account_id IN `+in)
	if err != nil {
		return nil, err
	}
	closes, err := s.loadCloses(ctx, in, day, history)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT account_id, id, isin, name, COALESCE(code, ''), broker_quantity FROM positions
		WHERE account_id IN `+in+` ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var account int64
		var code string
		var p Position
		if err := rows.Scan(&account, &p.ID, &p.ISIN, &p.Name, &code, &p.BrokerQuantity); err != nil {
			return nil, err
		}
		p.Exchange, p.Priced = prices.Exchange(code), code != ""
		p.Trades = append([]Trade{}, trades[p.ID]...)
		p.holding = wealth.Holding{Trades: wealthTrades(p.Trades), Closes: closes[p.ID], Unpriced: !p.Priced}
		p.holding.Short, _, _ = p.holding.Oversold()
		out[account] = append(out[account], p)
	}
	return out, rows.Err()
}

// loadCloses reads the closing prices of accounts per position, oldest first.
// Without history: the last one up to day and those after it, for PriceOn looks
// no further. CROSS JOIN keeps SQLite on the key of prices.
func (s *Store) loadCloses(ctx context.Context, accounts, day string, history bool) (map[int64][]wealth.Close, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT c.position_id, c.date, c.price FROM positions p
		CROSS JOIN prices c ON c.position_id = p.id AND c.date >= CASE WHEN ?1 THEN '' ELSE
		    COALESCE((SELECT MAX(l.date) FROM prices l WHERE l.position_id = p.id AND l.date <= ?2), '') END
		WHERE p.account_id IN `+accounts+` ORDER BY c.position_id, c.date`, history, day)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]wealth.Close{}
	for rows.Next() {
		var id int64
		var c wealth.Close
		if err := rows.Scan(&id, &c.Date, &c.Price); err != nil {
			return nil, err
		}
		out[id] = append(out[id], c)
	}
	return out, rows.Err()
}

// loadTrades reads trades (t) per position, oldest first, on one day purchases
// before sales.
func loadTrades(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, where string, args ...any) (map[int64][]Trade, error) {
	rows, err := q.QueryContext(ctx, `SELECT t.position_id, t.id, t.kind, t.date, t.quantity, t.price, t.amount, t.costs, t.origin, COALESCE(t.broker_ref, '')
		FROM trades t `+where+` ORDER BY t.date, t.kind, t.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]Trade{}
	for rows.Next() {
		var position int64
		var t Trade
		if err := rows.Scan(&position, &t.ID, &t.Kind, &t.Date, &t.Quantity, &t.Price, &t.Amount, &t.Costs, &t.Origin, &t.ref); err != nil {
			return nil, err
		}
		out[position] = append(out[position], t)
	}
	return out, rows.Err()
}

func wealthTrades(list []Trade) []wealth.Trade {
	out := make([]wealth.Trade, len(list))
	for i, t := range list {
		out[i] = wealth.Trade{ID: t.ID, Date: t.Date, Sell: t.Kind == "sell", Opening: t.priced(),
			Quantity: t.Quantity, Price: t.Price, Amount: t.Amount, Costs: t.Costs}
	}
	return out
}

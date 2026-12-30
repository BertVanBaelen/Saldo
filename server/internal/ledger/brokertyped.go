package ledger

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// What the owner does with what a broker brought (2.0, design section 9): link the price
// of an ETF or share, settle a difference in pieces, and say what something cost.

const (
	msgOwnISIN           = "De ISIN van deze ETF of dit aandeel typte je zelf. Verwijder de aankoop en typ ze opnieuw."
	msgNoDifference      = "Er is nu geen verschil met Saxo om toe te voegen."
	msgDifferenceChanged = "Het verschil met Saxo is intussen veranderd. Kijk het opnieuw na."
)

// MayType refuses to type purchases and sales on an account that gets them from a
// broker. After unlinking it is an account like any other.
func (s *Store) MayType(ctx context.Context, account int64) error {
	return mayType(ctx, s.db, account)
}

func mayType(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, account int64) error {
	var linked bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM broker_links WHERE account_id = ? AND state <> 'off')`, account).Scan(&linked)
	if err == nil && linked {
		return apperr.Invalid(msgFromSaxo)
	}
	return err
}

// BrokerSymbol is what the broker calls a position the viewer may link a price to, such
// as ABCD:xams, "" when it did not say. A hidden position is apperr.ErrNotFound.
func (s *Store) BrokerSymbol(ctx context.Context, viewer, position int64) (string, error) {
	_, symbol, err := linkable(ctx, s.db, viewer, position)
	return symbol, err
}

func linkable(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, viewer, position int64) (account int64, symbol string, err error) {
	var ofBroker bool
	err = q.QueryRowContext(ctx, `SELECT account_id, COALESCE(broker_symbol, ''), broker_ref IS NOT NULL FROM positions WHERE id = ?`, position).
		Scan(&account, &symbol, &ofBroker)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", apperr.ErrNotFound
	}
	if err == nil {
		err = canTrade(ctx, q, viewer, account)
	}
	if err == nil && !ofBroker {
		err = apperr.Invalid(msgOwnISIN)
	}
	return account, symbol, err
}

// LinkPrice gives a position of a broker the listing it follows from now on, in place of
// the one before, with its closing prices. Those of the same listing add to what is
// there, for a free key gives no more than a year. What a "Beginstand" and pieces that
// moved in were worth is worked out again, and with it what a "Beginstand" cost, unless
// the owner typed that.
func (s *Store) LinkPrice(ctx context.Context, viewer, position int64, l prices.Listing, closes []wealth.Close, now time.Time) (Position, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Position{}, err
	}
	defer tx.Rollback()
	account, _, err := linkable(ctx, tx, viewer, position)
	if err != nil {
		return Position{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM prices WHERE position_id = ?1 AND NOT EXISTS (SELECT 1 FROM positions WHERE id = ?1 AND code = ?2)`,
		position, l.Code); err != nil {
		return Position{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE positions SET isin = ?, code = ?, answered_at = ? WHERE id = ?`,
		l.ISIN, l.Code, now.UTC().Format(time.RFC3339), position); err != nil {
		return Position{}, err
	}
	if err := addCloses(ctx, tx, position, closes); err != nil {
		return Position{}, err
	}
	trades, closes, err := pricesOf(ctx, tx, position)
	if err != nil {
		return Position{}, err
	}
	for _, t := range trades {
		if !t.priced() {
			continue
		}
		price := openingPrice(t.Date, closes, trades)
		if err := (TradeInput{Date: t.Date, Quantity: t.Quantity, Price: price}).Check(now); err != nil {
			return Position{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE trades SET price = ?, amount = CASE WHEN amount_typed THEN amount ELSE ? END WHERE id = ?`,
			price, wealth.Amount(t.Quantity, price), t.ID); err != nil {
			return Position{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Position{}, err
	}
	return s.position(ctx, account, position, now)
}

// pricesOf reads what the price of a "Beginstand" is worked out from, oldest first.
func pricesOf(ctx context.Context, tx *sql.Tx, position int64) ([]Trade, []wealth.Close, error) {
	trades, err := loadTrades(ctx, tx, `WHERE t.position_id = ?`, position)
	if err != nil {
		return nil, nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT date, price FROM prices WHERE position_id = ? ORDER BY date`, position)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var closes []wealth.Close
	for rows.Next() {
		var c wealth.Close
		if err := rows.Scan(&c.Date, &c.Price); err != nil {
			return nil, nil, err
		}
		closes = append(closes, c)
	}
	return trades[position], closes, rows.Err()
}

// DifferenceInput settles what the broker counts more or less than Saldo has. Quantity
// is the difference the owner saw, below 0 when the broker has fewer: so an amount never
// lands on another number of pieces. Amount is what was paid or received for all of
// them, 0 for a split or free pieces.
type DifferenceInput struct {
	PositionID, Quantity, Amount int64
	Date                         string
}

// AddDifference stores the line that makes the pieces equal to those of the broker. For
// fewer pieces only the day itself is looked at: some can be missing already, and this is
// how the owner puts that right. For more, that is on or before the first day of it.
func (s *Store) AddDifference(ctx context.Context, viewer, account int64, in DifferenceInput, now time.Time) (Position, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Position{}, err
	}
	defer tx.Rollback()
	if err := canTrade(ctx, tx, viewer, account); err != nil {
		return Position{}, err
	}
	var counted sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT broker_quantity FROM positions WHERE id = ? AND account_id = ?`, in.PositionID, account).Scan(&counted)
	if errors.Is(err, sql.ErrNoRows) {
		return Position{}, apperr.ErrNotFound
	}
	if err != nil {
		return Position{}, err
	}
	trades, closes, err := pricesOf(ctx, tx, in.PositionID)
	if err != nil {
		return Position{}, err
	}
	h := wealth.Holding{Trades: wealthTrades(trades)}
	difference := counted.Int64 - h.Quantity(today(now))
	switch {
	case !counted.Valid:
		return Position{}, apperr.Invalid(msgNoDifference)
	case in.Quantity != difference:
		return Position{}, apperr.Conflict(msgDifferenceChanged)
	case difference == 0:
		return Position{}, apperr.Invalid(msgNoDifference)
	}
	t, err := settling(TradeInput{Sell: difference < 0, Date: in.Date, Quantity: max(difference, -difference)}, in.Amount, trades, closes, now)
	if err != nil {
		return Position{}, err
	}
	// after the sale it would leave the growth unknown for good
	if short, _, bad := h.Oversold(); bad && !t.Sell && t.Date > short {
		return Position{}, apperr.Invalid("Kies " + dayDutch(short, now) + " of een vroegere dag: toen verkocht je meer dan Saldo had.")
	}
	if left := h.Quantity(t.Date); t.Sell && left < t.Quantity {
		for _, o := range h.Trades {
			if o.Sell && o.Date == t.Date {
				left += o.Quantity // as Oversold says it: before the sales of that day
			}
		}
		return Position{}, Oversold(t.Date, left, now)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO trades (position_id, kind, date, quantity, price, amount, origin, amount_typed) VALUES (?, ?, ?, ?, ?, ?, 'difference', 1)`,
		in.PositionID, t.kind(), t.Date, t.Quantity, t.Price, in.Amount); err != nil {
		return Position{}, err
	}
	if err := tx.Commit(); err != nil {
		return Position{}, err
	}
	return s.position(ctx, account, in.PositionID, now)
}

// settling is the line of a difference with its price. That is never what was paid: the
// other pieces would be worth that too. Pieces that came for money get the price of a
// "Beginstand"; a split, free pieces and what went away have none.
func settling(t TradeInput, amount int64, trades []Trade, closes []wealth.Close, now time.Time) (TradeInput, error) {
	if err := checkAmount(amount); err != nil {
		return t, err
	}
	t.Price = 0
	if !t.Sell && amount > 0 {
		t.Price = openingPrice(t.Date, closes, trades)
	}
	return t, t.Check(now)
}

func checkAmount(amount int64) error {
	switch {
	case amount < 0:
		return apperr.Invalid("Het bedrag kan niet negatief zijn.")
	case amount > MaxBalance:
		return apperr.Invalid("Dit bedrag is te groot.")
	}
	return nil
}

// SetTradeAmount replaces what was paid for a "Beginstand", or paid or received for a
// difference. A "Beginstand" keeps its price: what its pieces were worth on that day.
func (s *Store) SetTradeAmount(ctx context.Context, viewer, trade, amount int64, now time.Time) (Position, error) {
	return s.changeTrade(ctx, viewer, trade, now, func(tx *sql.Tx, t storedTrade) error {
		if err := checkAmount(amount); err != nil {
			return err
		}
		if t.origin == "difference" {
			trades, closes, err := pricesOf(ctx, tx, t.position)
			if err != nil {
				return err
			}
			if t.TradeInput, err = settling(t.TradeInput, amount, trades, closes, now); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE trades SET price = ?, amount = ?, amount_typed = 1 WHERE id = ?`, t.Price, amount, trade)
		return err
	}, "opening", "difference")
}

// SetTradeCosts replaces the costs of a trade of the broker: those that are not in the
// amount it booked.
func (s *Store) SetTradeCosts(ctx context.Context, viewer, trade, costs int64, now time.Time) (Position, error) {
	return s.changeTrade(ctx, viewer, trade, now, func(tx *sql.Tx, t storedTrade) error {
		t.Costs = costs
		if err := t.Check(now); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE trades SET costs = ? WHERE id = ?`, costs, trade)
		return err
	}, "saxo")
}

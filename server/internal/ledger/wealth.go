package ledger

import (
	"context"
	"slices"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// Savings and investments (2.0): what was typed, plus the transfers Saldo
// recognises, or the pieces held at their last price. Nothing derived is stored.

// Estimate says how many recognised transfers a balance holds on top of the
// amount typed on Since.
type Estimate struct {
	Since     string `json:"since"`
	Transfers int    `json:"transfers"`
}

// WealthAccount is a savings or investment account over time. Transfers are all
// the recognised ones up to today, also those before the first typed amount.
// PricesFrom is the first closing price of an account that began before it.
type WealthAccount struct {
	Account    Account
	Line       wealth.Line
	Transfers  []wealth.Transfer
	PricesFrom *string
}

// Wealth returns the viewer's accounts that are not current accounts, oldest
// first; only is an account id or 0 for all. A hidden account is
// apperr.ErrNotFound, a current one gives an empty list.
func (s *Store) Wealth(ctx context.Context, viewer, only int64, now time.Time) ([]WealthAccount, error) {
	list, err := s.accounts(ctx, viewer, only, now, true)
	if err != nil {
		return nil, err
	}
	if only != 0 && len(list) == 0 {
		return nil, apperr.ErrNotFound
	}
	out := []WealthAccount{}
	for _, a := range list {
		if a.Type != "current" {
			out = append(out, WealthAccount{Account: a, Line: a.line, Transfers: a.transfers, PricesFrom: pricesFrom(a.line)})
		}
	}
	return out, nil
}

// pricesFrom is the first closing price of positions held before it, else nil.
func pricesFrom(line wealth.Line) *string {
	hs, _ := line.(wealth.Holdings)
	first := ""
	for _, h := range hs {
		if len(h.Closes) > 0 && (first == "" || h.Closes[0].Date < first) {
			first = h.Closes[0].Date
		}
	}
	if hs.Start() < first {
		return &first
	}
	return nil
}

// loadLines sets the line of every account that is not a current account,
// moves the balance of those kept by hand along with the recognised transfers,
// and gives those with positions the value of their pieces today. Without
// history those have only the closing prices for that.
func (s *Store) loadLines(ctx context.Context, viewer int64, list []Account, now time.Time, history bool) error {
	var typed, manual, held []int64
	for _, a := range list {
		if a.Type == "current" {
			continue
		}
		if a.holds() {
			held = append(held, a.ID)
			continue
		}
		typed = append(typed, a.ID)
		if a.Source == "manual" {
			manual = append(manual, a.ID)
		}
	}
	if len(typed)+len(held) == 0 {
		return nil
	}
	today := today(now)
	positions, err := s.loadPositions(ctx, held, today, history)
	if err != nil {
		return err
	}
	points, err := s.balances(ctx, typed)
	if err != nil {
		return err
	}
	transfers, err := s.recognisedTransfers(ctx, viewer, manual, today)
	if err != nil {
		return err
	}
	for i := range list {
		a := &list[i]
		if a.Type == "current" {
			continue
		}
		if a.holds() {
			a.follow(positions[a.ID], today)
			continue
		}
		line := wealth.Typed{Transfers: transfers[a.ID], Investment: a.Type == "investment"}
		for _, p := range points[a.ID] {
			line.Points = append(line.Points, wealth.TypedPoint{Date: p.Date, Balance: p.Balance, OwnIn: p.OwnIn})
		}
		a.line, a.transfers = line, line.Transfers
		if a.Source != "manual" || len(line.Points) == 0 {
			continue
		}
		a.Balance, _ = line.At(today)
		e := Estimate{Since: line.Points[len(line.Points)-1].Date}
		for _, t := range line.Transfers {
			if t.Date > e.Since {
				e.Transfers += t.Count
			}
		}
		if e.Transfers > 0 {
			a.Estimate = &e
		}
	}
	return nil
}

// holds says whether the account's value follows from its pieces.
func (a Account) holds() bool { return a.Tracking != nil && *a.Tracking == trackPositions }

// follow gives an account the value of its positions on day, and as its date
// that of the newest price of what is held; of all, once everything is sold.
func (a *Account) follow(positions []Position, day string) {
	hs := wealth.Holdings{}
	held := func(p Position) bool { return p.holding.Quantity(day) > 0 }
	soldOut := !slices.ContainsFunc(positions, held)
	for _, p := range positions {
		hs = append(hs, p.holding)
		if _, date, ok := p.holding.PriceOn(day); ok && (soldOut || held(p)) && (a.BalanceDate == nil || date > *a.BalanceDate) {
			a.BalanceDate = &date
		}
	}
	a.line = hs
	a.Balance, _ = hs.At(day)
}

// recognisedTransfers are the transfers up to today to and from the accounts
// ids, per account and day, oldest first: booked euro rows on the viewer's
// other accounts with the account's IBAN, unless the viewer said a row is no
// transfer. As in visibleTx the viewer's oldest account with an IBAN gets the
// row, but that query reads every transaction and this one runs on every screen:
// CROSS JOIN keeps SQLite on the index of counterparty_iban.
func (s *Store) recognisedTransfers(ctx context.Context, viewer int64, ids []int64, today string) (map[int64][]wealth.Transfer, error) {
	out := map[int64][]wealth.Transfer{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT a.id, t.booking_date, SUM(-t.amount), COUNT(*)
		FROM accounts a
		CROSS JOIN transactions t ON t.counterparty_iban = a.iban AND t.account_id <> a.id
		JOIN account_access x ON x.account_id = t.account_id AND x.user_id = ?1
		WHERE a.id IN `+idList(ids)+` AND a.iban <> ''
		  AND t.status = 'booked' AND t.currency = 'EUR' AND t.booking_date <= ?2
		  AND a.id = (SELECT MIN(o.id) FROM accounts o JOIN account_access m ON m.account_id = o.id AND m.user_id = ?1
		              WHERE o.iban = a.iban AND o.id <> t.account_id)
		  AND NOT EXISTS (SELECT 1 FROM transfer_overrides v WHERE v.user_id = ?1 AND v.transaction_id = t.id AND v.is_transfer = 0)
		GROUP BY a.id, t.booking_date ORDER BY a.id, t.booking_date`, viewer, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var t wealth.Transfer
		if err := rows.Scan(&id, &t.Date, &t.Amount, &t.Count); err != nil {
			return nil, err
		}
		out[id] = append(out[id], t)
	}
	return out, rows.Err()
}

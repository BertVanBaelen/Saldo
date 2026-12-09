package ledger

import (
	"context"
	"database/sql"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// BudgetExtra adds cents to the ordinary budget in exactly one month.
type BudgetExtra struct {
	AccountID  int64  `json:"accountId"`
	CategoryID int64  `json:"categoryId"`
	Month      string `json:"month"`
	Amount     int64  `json:"amount"`
}

type BudgetExtraInput struct {
	AccountID  int64      `json:"accountId"`
	CategoryID int64      `json:"categoryId"`
	Month      string     `json:"month"`
	Amount     Opt[int64] `json:"amount"`
}

func budgetExtrasOf(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, where string, args ...any) ([]BudgetExtra, error) {
	rows, err := q.QueryContext(ctx, `SELECT account_id, category_id, month, amount FROM budget_extras WHERE `+where+
		` ORDER BY account_id, category_id, month`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []BudgetExtra{}
	for rows.Next() {
		var extra BudgetExtra
		if err := rows.Scan(&extra.AccountID, &extra.CategoryID, &extra.Month, &extra.Amount); err != nil {
			return nil, err
		}
		out = append(out, extra)
	}
	return out, rows.Err()
}

// BudgetExtras includes paused and past extras for the viewer's current accounts.
// Calculation loaders exclude archived categories; retaining them here also permits export.
func (s *Store) BudgetExtras(ctx context.Context, viewer int64, scope string) ([]BudgetExtra, error) {
	ids, err := s.reportSelection(ctx, viewer, scope, 0)
	if err != nil || len(ids) == 0 {
		return []BudgetExtra{}, err
	}
	marks, args := idPlaceholders(ids)
	return budgetExtrasOf(ctx, s.db, `account_id IN `+marks, args...)
}

func (s *Store) SetBudgetExtra(ctx context.Context, viewer int64, in BudgetExtraInput, now time.Time) ([]BudgetExtra, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := editableCurrent(ctx, tx, viewer, in.AccountID); err != nil {
		return nil, err
	}
	if err := validateBudgetTarget(ctx, tx, in.CategoryID, in.Month, now); err != nil {
		return nil, err
	}
	switch {
	case !in.Amount.Set || in.Amount.Null:
		return nil, apperr.Invalid("Vul een extra bedrag in.")
	case in.Amount.V < 0:
		return nil, apperr.Invalid("Een extra budget is niet negatief.")
	case in.Amount.V > MaxBuffer:
		return nil, apperr.Invalid("Dit bedrag is te groot.")
	}
	if in.Amount.V == 0 {
		_, err = tx.ExecContext(ctx, `DELETE FROM budget_extras WHERE account_id = ? AND category_id = ? AND month = ?`,
			in.AccountID, in.CategoryID, in.Month)
	} else {
		var base int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT monthly_amount FROM budgets
			WHERE account_id = ? AND category_id = ? AND from_month <= ? ORDER BY from_month DESC LIMIT 1), 0)`,
			in.AccountID, in.CategoryID, in.Month).Scan(&base); err != nil {
			return nil, err
		}
		if base > MaxBuffer-in.Amount.V {
			return nil, apperr.Invalid("Het budget met het extra bedrag is te groot.")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO budget_extras (account_id, category_id, month, amount) VALUES (?, ?, ?, ?)
			ON CONFLICT (account_id, category_id, month) DO UPDATE SET amount = excluded.amount`,
			in.AccountID, in.CategoryID, in.Month, in.Amount.V)
	}
	if err != nil {
		return nil, err
	}
	out, err := budgetExtrasOf(ctx, tx, `account_id = ? AND category_id = ?`, in.AccountID, in.CategoryID)
	if err != nil {
		return nil, err
	}
	return out, tx.Commit()
}

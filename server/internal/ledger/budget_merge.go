package ledger

import (
	"context"
	"database/sql"
	"slices"
)

// budgetStep is one budget row of an account and category: from month on, the
// amount in cents; nil is "no budget, use the average".
type budgetStep struct {
	month  string
	amount *int64
}

// sumBudgets adds the budgets of two top categories of one account, each a step
// function sorted by month, for a merge or for a top that becomes a sub (0.9.2-7,
// README decision 18 as amended): at every month where either side starts a row,
// the result is the sum when both sides have an amount in effect, else "use the
// average" (an average is not a budget of 0). A step equal to the one before is
// dropped, so a leading "average" writes nothing and a nil row only follows an
// amount (the convention of SetBudget).
func sumBudgets(a, b []budgetStep) []budgetStep {
	var months []string
	for _, s := range slices.Concat(a, b) {
		months = append(months, s.month)
	}
	slices.Sort(months)
	at := func(steps []budgetStep, m string) (v *int64) {
		for _, s := range steps {
			if s.month <= m {
				v = s.amount
			}
		}
		return v
	}
	var out []budgetStep
	var prev *int64
	for _, m := range slices.Compact(months) {
		x, y := at(a, m), at(b, m)
		var r *int64
		if x != nil && y != nil {
			sum := *x + *y
			r = &sum
		}
		if r == nil && prev == nil || r != nil && prev != nil && *r == *prev {
			continue
		}
		out = append(out, budgetStep{m, r})
		prev = r
	}
	return out
}

// addBudgets hands the budget rows of src to the top that receives it (into, or
// into's top when into is a sub), for every account of every user, by sumBudgets;
// then src's rows are gone. Only when both src and the receiver are top expense
// categories that do not count as saved: otherwise (a sub, an income or saving
// source or receiver) src's rows are deleted and the receiver keeps its own. The
// paused rows of an archived src are not brought back: they go, the receiver's stay.
func addBudgets(ctx context.Context, tx *sql.Tx, src stored, into int64) error {
	var recv int64
	var holds bool
	if err := tx.QueryRowContext(ctx, `SELECT t.id, t.type = 'expense' AND t.saving = 0
		FROM categories c JOIN categories t ON t.id = COALESCE(c.parent_id, c.id) WHERE c.id = ?`, into).Scan(&recv, &holds); err != nil {
		return err
	}
	if holds && src.parent == nil && src.typ == "expense" && !src.saving && !src.archived.Valid && recv != src.id {
		if _, err := tx.ExecContext(ctx, `INSERT INTO budget_extras (account_id, category_id, month, amount)
			SELECT account_id, ?2, month, amount FROM budget_extras WHERE category_id = ?1
			ON CONFLICT (account_id, category_id, month) DO UPDATE SET amount = budget_extras.amount + excluded.amount`, src.id, recv); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT account_id, category_id = ?1, from_month, monthly_amount FROM budgets
			WHERE category_id IN (?1, ?2) ORDER BY from_month`, src.id, recv)
		if err != nil {
			return err
		}
		sides := map[int64]*[2][]budgetStep{} // per account: the receiver's rows, src's rows
		for rows.Next() {
			var account int64
			var fromSrc bool
			var s budgetStep
			var amount sql.NullInt64
			if err := rows.Scan(&account, &fromSrc, &s.month, &amount); err != nil {
				rows.Close()
				return err
			}
			if amount.Valid {
				s.amount = &amount.Int64
			}
			p := sides[account]
			if p == nil {
				p = new([2][]budgetStep)
				sides[account] = p
			}
			i := 0
			if fromSrc {
				i = 1
			}
			p[i] = append(p[i], s)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM budgets WHERE category_id = ?`, recv); err != nil {
			return err
		}
		for account, p := range sides {
			for _, s := range sumBudgets(p[0], p[1]) {
				if _, err := tx.ExecContext(ctx, `INSERT INTO budgets (account_id, category_id, monthly_amount, from_month) VALUES (?, ?, ?, ?)`,
					account, recv, s.amount, s.month); err != nil {
					return err
				}
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM budget_extras WHERE category_id = ?`, src.id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM budgets WHERE category_id = ?`, src.id)
	return err
}

package ledger

import (
	"context"
	"database/sql"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// Category notices (0.9.2-9, migration 0024): a merge or delete tells every
// other user on Start, names only, never a count. In-app only: no push, no mail.

// noticeRetention is how long a category notice is kept, read or not.
const noticeRetention = 60 * 24 * time.Hour

// noteCategoryChange writes one notice per user other than actor, inside the
// change's own transaction (a rolled-back change tells nobody), and drops the
// notices older than noticeRetention.
func noteCategoryChange(ctx context.Context, tx *sql.Tx, actor int64, c CategoryChange, now time.Time) error {
	action := "deleted"
	if c.Action == "merge" {
		action = "merged"
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO category_notices (user_id, actor_id, actor_name, action, name, into_name, created_at)
		SELECT u.id, a.id, a.display_name, ?, ?, NULLIF(?, ''), ? FROM users u, users a WHERE a.id = ? AND u.id <> a.id`,
		action, c.Name, c.Into, now.UTC().Format(time.RFC3339), actor); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM category_notices WHERE created_at < ?`, now.Add(-noticeRetention).UTC().Format(time.RFC3339))
	return err
}

// categoryNoticeAlerts are the viewer's unread category notices as alerts: a
// delete warns (rules and budget are gone), a merge informs. The actor's stored
// name shows only when the viewer shares an account with the actor now (as an
// account notice names only a member); otherwise, or once the actor is deleted,
// "Iemand" (review finding 6).
func (s *Store) categoryNoticeAlerts(ctx context.Context, viewer int64) (warn, info []Alert, err error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT n.id, n.action, n.name, COALESCE(n.into_name, ''),
		       CASE WHEN EXISTS (SELECT 1 FROM account_access me JOIN account_access x ON x.account_id = me.account_id
		                         WHERE me.user_id = n.user_id AND x.user_id = n.actor_id) THEN n.actor_name ELSE '' END
		FROM category_notices n WHERE n.user_id = ? AND n.read_at IS NULL ORDER BY n.id`, viewer)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		a := Alert{Type: "category", Href: "/categorieen"}
		var action, name, into, actor string
		if err := rows.Scan(&a.NoticeID, &action, &name, &into, &actor); err != nil {
			return nil, nil, err
		}
		if actor == "" {
			actor = "Iemand"
		}
		if action == "merged" {
			a.Kind = "ok"
			a.Title = actor + " heeft " + name + " samengevoegd met " + into
			a.Note = "Wat bij " + name + " stond, staat nu bij " + into
			info = append(info, a)
			continue
		}
		a.Kind = "warn"
		a.Title = actor + " heeft " + name + " verwijderd"
		to := "Transacties staan bij Te categoriseren"
		if into != "" {
			to = "Transacties staan nu bij " + into
		}
		a.Note = to + " · regels en budget van " + name + " zijn weg"
		warn = append(warn, a)
	}
	return warn, info, rows.Err()
}

// ReadCategoryNotice marks one of the viewer's category notices read; a notice
// addressed to someone else, or an unknown id, is apperr.ErrNotFound.
func (s *Store) ReadCategoryNotice(ctx context.Context, viewer, id int64, now time.Time) error {
	res, err := s.db.ExecContext(ctx, `UPDATE category_notices SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?`,
		now.UTC().Format(time.RFC3339), id, viewer)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return apperr.ErrNotFound
	}
	return nil
}

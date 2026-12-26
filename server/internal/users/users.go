// Package users reads and changes a user's profile and display preferences.
// Sign-in, devices and invitations are in package auth.
package users

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// User is the viewer's profile as the API shows it.
type User struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	Email   string `json:"email"`
	Role    string `json:"role"`
	Initial string `json:"initial"`
}

// Preferences are the user's last scope, theme and tab list. Tabs is nil (JSON
// null) until the user has chosen.
type Preferences struct {
	Scope string `json:"scope"`
	Theme string `json:"theme"`
	Tabs  *Tabs  `json:"tabs"`
}

// Scopes and themes the API accepts.
var (
	Scopes = []string{"alles", "persoonlijk", "gedeeld"}
	Themes = []string{"system", "light", "dark"}
)

// TabIDs are the six main tabs (Meer is always last and not in the list) and
// FeatureIDs the four of them that can be off. Keep in step with NAV and
// features.ts in web/src/app.
var (
	TabIDs     = []string{"start", "transacties", "overzicht", "planning", "vorderingen", "vermogen"}
	FeatureIDs = []string{"overzicht", "planning", "vorderingen", "vermogen"}
)

// Tabs is the user's tab order (a permutation of TabIDs) and the features that
// are off (a subset of FeatureIDs). Off is a display and notification choice.
type Tabs struct {
	Order    []string `json:"order"`
	Disabled []string `json:"disabled"`
}

// DefaultTabs is today's order with every feature on.
func DefaultTabs() Tabs {
	return Tabs{Order: slices.Clone(TabIDs), Disabled: []string{}}
}

// Check reports a list that is not a full permutation of TabIDs or that
// switches off something other than a feature.
func (t Tabs) Check() error {
	if len(t.Order) != len(TabIDs) {
		return apperr.Invalid("Kies elk onderdeel precies één keer.")
	}
	for i, id := range t.Order {
		if !slices.Contains(TabIDs, id) || slices.Contains(t.Order[:i], id) {
			return apperr.Invalid("Kies elk onderdeel precies één keer.")
		}
	}
	for i, id := range t.Disabled {
		if !slices.Contains(FeatureIDs, id) || slices.Contains(t.Disabled[:i], id) {
			return apperr.Invalid("Alleen Overzicht, Planning, Vorderingen en Vermogen kunnen uit.")
		}
	}
	return nil
}

// parseTabs reads the stored column: strict on write, forgiving on read. NULL
// and unreadable text (a hand edit) mean "never chosen"; any other list is
// repaired like resolveTabs in web/src/app/nav.ts does: known ids stay in their
// stored order, unknown and double ones go, missing ones follow in the default
// order (a tab added later appears at the end), and only features can be off
// (a missing feature is on). So a later version never turns stored lists into
// "never chosen" or unmutes a notification.
func parseTabs(s sql.NullString) *Tabs {
	var stored Tabs
	if !s.Valid || json.Unmarshal([]byte(s.String), &stored) != nil {
		return nil
	}
	t := Tabs{Order: []string{}, Disabled: []string{}}
	for _, id := range stored.Order {
		if slices.Contains(TabIDs, id) && !slices.Contains(t.Order, id) {
			t.Order = append(t.Order, id)
		}
	}
	for _, id := range TabIDs {
		if !slices.Contains(t.Order, id) {
			t.Order = append(t.Order, id)
		}
	}
	for _, id := range stored.Disabled {
		if slices.Contains(FeatureIDs, id) && !slices.Contains(t.Disabled, id) {
			t.Disabled = append(t.Disabled, id)
		}
	}
	return &t
}

// Initial is the upper-case first letter of a name, for avatars.
func Initial(name string) string {
	r, _ := utf8.DecodeRuneInString(strings.TrimSpace(name))
	if r == utf8.RuneError {
		return "?"
	}
	return string(unicode.ToUpper(r))
}

// CheckName trims a display name and checks its length (1–40 characters).
func CheckName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 40 {
		return "", apperr.Invalid("De naam moet tussen 1 en 40 tekens lang zijn.")
	}
	// The name goes into e-mail subjects and bodies.
	if strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", apperr.Invalid("De naam mag geen regeleinden of andere stuurtekens bevatten.")
	}
	return name, nil
}

// Get returns the user and their preferences.
func Get(ctx context.Context, db *sql.DB, id int64) (User, Preferences, error) {
	var u User
	var p Preferences
	var tabs sql.NullString
	err := db.QueryRowContext(ctx,
		`SELECT id, display_name, email, role, last_scope, theme, nav_tabs FROM users WHERE id = ?`, id).
		Scan(&u.ID, &u.Name, &u.Email, &u.Role, &p.Scope, &p.Theme, &tabs)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, Preferences{}, apperr.ErrNotFound
	}
	if err != nil {
		return User{}, Preferences{}, err
	}
	u.Initial = Initial(u.Name)
	p.Tabs = parseTabs(tabs)
	return u, p, nil
}

// DisabledFeatures are the features the user has switched off (empty when they
// have not chosen, or when the user is gone).
func DisabledFeatures(ctx context.Context, db *sql.DB, id int64) (map[string]bool, error) {
	var s sql.NullString
	err := db.QueryRowContext(ctx, `SELECT nav_tabs FROM users WHERE id = ?`, id).Scan(&s)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	off := map[string]bool{}
	if t := parseTabs(s); t != nil {
		for _, f := range t.Disabled {
			off[f] = true
		}
	}
	return off, nil
}

// List returns every user, in the order they joined.
func List(ctx context.Context, db *sql.DB) ([]User, error) {
	rows, err := db.QueryContext(ctx, `SELECT id, display_name, email, role FROM users ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []User{}
	for rows.Next() {
		var u User
		if err := rows.Scan(&u.ID, &u.Name, &u.Email, &u.Role); err != nil {
			return nil, err
		}
		u.Initial = Initial(u.Name)
		list = append(list, u)
	}
	return list, rows.Err()
}

// SetName changes the display name and returns the user.
func SetName(ctx context.Context, db *sql.DB, id int64, name string) (User, error) {
	name, err := CheckName(name)
	if err != nil {
		return User{}, err
	}
	res, err := db.ExecContext(ctx, `UPDATE users SET display_name = ? WHERE id = ?`, name, id)
	if err != nil {
		return User{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return User{}, apperr.ErrNotFound
	}
	u, _, err := Get(ctx, db, id)
	return u, err
}

// SetPreferences changes the scope, theme and/or tab list (nil leaves a value
// as is) and returns the stored preferences.
func SetPreferences(ctx context.Context, db *sql.DB, id int64, scope, theme *string, tabs *Tabs) (Preferences, error) {
	if scope == nil && theme == nil && tabs == nil {
		return Preferences{}, apperr.Invalid("Geef een weergave, een thema of de onderdelen op.")
	}
	if scope != nil && !slices.Contains(Scopes, *scope) {
		return Preferences{}, apperr.Invalid("Kies alles, persoonlijk of gedeeld.")
	}
	if theme != nil && !slices.Contains(Themes, *theme) {
		return Preferences{}, apperr.Invalid("Kies systeem, licht of donker.")
	}
	// shortcut: a JSON null for tabs equals an absent field (a Go pointer cannot tell them apart); the client never sends null.
	var stored any
	if tabs != nil {
		if err := tabs.Check(); err != nil {
			return Preferences{}, err
		}
		t := *tabs
		if t.Disabled == nil {
			t.Disabled = []string{}
		}
		b, err := json.Marshal(t)
		if err != nil {
			return Preferences{}, err
		}
		stored = string(b)
	}
	res, err := db.ExecContext(ctx,
		`UPDATE users SET last_scope = COALESCE(?, last_scope), theme = COALESCE(?, theme), nav_tabs = COALESCE(?, nav_tabs) WHERE id = ?`,
		scope, theme, stored, id)
	if err != nil {
		return Preferences{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Preferences{}, apperr.ErrNotFound
	}
	_, p, err := Get(ctx, db, id)
	return p, err
}

package ledger

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
)

// The shared category tree (phase 0.4-1, docs/api.md "Categories"). Every
// signed-in user sees and edits the same tree of names, types, colours and icons;
// counts only ever cover the viewer's own transactions.

// Opt is a JSON field of a PATCH body: Set when present, Null when null.
type Opt[T any] struct {
	Set, Null bool
	V         T
}

// UnmarshalJSON is called only for a field that is present.
func (o *Opt[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Null = true
		return nil
	}
	return json.Unmarshal(b, &o.V)
}

// TreeCategory is one category of the tree as the API shows it.
type TreeCategory struct {
	ID       int64   `json:"id"`
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Colour   string  `json:"colour"`
	ParentID *int64  `json:"parentId"`
	Icon     *string `json:"icon"`
	Count    int     `json:"count"`
	// Saving is the effective "Telt als gespaard" (0.8-0a): a subcategory
	// shows its parent's value.
	Saving bool `json:"saving"`
	// Archived (0.9.2-6) is the one place anything learns that a category is
	// archived: hidden from pickers, its rules and budget paused, its history kept.
	Archived bool `json:"archived"`
	order    int
}

// CategoryInput is the body of POST and PATCH /api/categories. Archived is
// PATCH only and travels alone or, to restore under another name, with Name.
type CategoryInput struct {
	Name     Opt[string] `json:"name"`
	Type     Opt[string] `json:"type"`
	Colour   Opt[string] `json:"colour"`
	ParentID Opt[int64]  `json:"parentId"`
	Icon     Opt[string] `json:"icon"`
	Saving   Opt[bool]   `json:"saving"`
	Archived Opt[bool]   `json:"archived"`
}

const msgArchived = "Die categorie is gearchiveerd."

const maxCategoryName = 60

// paletteColours are the 16 pastels of a category (c1..c16); income tops also
// take "soft", and any top takes a custom #rrggbb.
var paletteColours = []string{"c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13", "c14", "c15", "c16"}

var hexColour = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// legacyColour tells whether a colour fits the CHECK list of categories.colour.
func legacyColour(v string) bool {
	switch v {
	case "c1", "c2", "c3", "c4", "c5", "c6", "soft":
		return true
	}
	return false
}

// colourColumns splits an API colour (the effective colour: c1..c16, soft or a
// lowercase #rrggbb) into the two stored columns. A legacy key is stored as
// colour with no tint; c7..c16 and a hex are stored as tint with colour 'c6'
// as placeholder. Every write of a category colour goes through here, so the
// two columns never disagree.
// shortcut: two columns because the CHECK on colour cannot be widened without
// a table rebuild (foreign keys would cascade-delete rules and splits),
// rebuild and drop tint: accepted in 1.0, see docs/security-review-v1.md.
func colourColumns(v string) (colour string, tint *string) {
	if legacyColour(v) {
		return v, nil
	}
	return "c6", &v
}

// effectiveColour is the SQL expression of the colour the API shows, for the
// categories table under alias ("" for none). Every read of a category colour
// uses it: a missed read shows a tinted category as the c6 placeholder.
func effectiveColour(alias string) string {
	if alias != "" {
		alias += "."
	}
	return "COALESCE(" + alias + "tint, " + alias + "colour)"
}

// Categories lists the tree in tree order: the expense tops, each followed by
// its subcategories, then the income tops likewise. Count is the number of
// the viewer's own transactions directly in a category: a split row counts
// once under each category it has a part in, not under its own (hidden)
// category.
func (s *Store) Categories(ctx context.Context, viewer int64) ([]TreeCategory, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT c.id, c.name, c.type, `+effectiveColour("c")+`, c.parent_id, c.sort_order, c.icon,
		       (SELECT COUNT(*) FROM transactions t JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?1
		        WHERE t.category_id = c.id AND NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = t.id))
		     + (SELECT COUNT(DISTINCT s.transaction_id) FROM transaction_splits s
		        JOIN transactions t ON t.id = s.transaction_id
		        JOIN account_access me ON me.account_id = t.account_id AND me.user_id = ?1
		        WHERE s.category_id = c.id),
		       COALESCE((SELECT p.saving FROM categories p WHERE p.id = c.parent_id), c.saving), c.archived_at IS NOT NULL
		FROM categories c`, viewer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var all []TreeCategory
	for rows.Next() {
		var c TreeCategory
		if err := rows.Scan(&c.ID, &c.Name, &c.Type, &c.Colour, &c.ParentID, &c.order, &c.Icon, &c.Count, &c.Saving, &c.Archived); err != nil {
			return nil, err
		}
		all = append(all, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortFunc(all, func(a, b TreeCategory) int {
		return cmp.Or(cmp.Compare(a.Type, b.Type), cmp.Compare(a.order, b.order), cmp.Compare(a.ID, b.ID))
	})
	list := []TreeCategory{}
	for _, top := range all {
		if top.ParentID != nil {
			continue
		}
		list = append(list, top)
		for _, sub := range all {
			if sub.ParentID != nil && *sub.ParentID == top.ID {
				list = append(list, sub)
			}
		}
	}
	return list, nil
}

func (s *Store) category(ctx context.Context, viewer, id int64) (TreeCategory, error) {
	list, err := s.Categories(ctx, viewer)
	if err != nil {
		return TreeCategory{}, err
	}
	for _, c := range list {
		if c.ID == id {
			return c, nil
		}
	}
	return TreeCategory{}, apperr.ErrNotFound
}

// cleanName trims a name and collapses its white space. Punctuation such as
// commas and ampersands is plain data ("Energie, nutsvoorzieningen").
func cleanName(raw string) (string, error) {
	if strings.ContainsFunc(raw, unicode.IsControl) {
		return "", apperr.Invalid("Een naam mag geen stuurtekens bevatten.")
	}
	name := strings.Join(strings.Fields(raw), " ")
	if name == "" {
		return "", apperr.Invalid("Geef de categorie een naam.")
	}
	if utf8.RuneCountInString(name) > maxCategoryName {
		return "", apperr.Invalid("Een naam heeft hoogstens 60 tekens.")
	}
	return name, nil
}

// stored is a category row as the write paths need it.
type stored struct {
	id       int64
	name     string
	parent   *int64
	typ      string
	colour   string
	icon     *string
	saving   bool // as stored: only a top expense category stores true
	children int  // live subcategories only: archived ones travel with their top
	archived sql.NullString
}

func loadCategory(ctx context.Context, tx *sql.Tx, id int64) (stored, error) {
	var c stored
	err := tx.QueryRowContext(ctx, `SELECT id, name, parent_id, type, `+effectiveColour("c")+`, icon, saving,
		(SELECT COUNT(*) FROM categories k WHERE k.parent_id = c.id AND k.archived_at IS NULL), archived_at FROM categories c WHERE id = ?`, id).
		Scan(&c.id, &c.name, &c.parent, &c.typ, &c.colour, &c.icon, &c.saving, &c.children, &c.archived)
	if errors.Is(err, sql.ErrNoRows) {
		return c, apperr.ErrNotFound
	}
	return c, err
}

// place resolves the parent of a category: it must exist and be top-level.
func place(ctx context.Context, tx *sql.Tx, parentID, self int64) (stored, error) {
	p, err := loadCategory(ctx, tx, parentID)
	if errors.Is(err, apperr.ErrNotFound) {
		return p, apperr.Invalid("Die hoofdcategorie bestaat niet.")
	}
	if err != nil {
		return p, err
	}
	if p.id == self {
		return p, apperr.Invalid("Een categorie kan niet onder zichzelf staan.")
	}
	if p.parent != nil {
		return p, apperr.Invalid("Saldo heeft twee niveaus: kies een hoofdcategorie als plaats.")
	}
	if p.archived.Valid {
		return p, apperr.Invalid("Die hoofdcategorie is gearchiveerd.")
	}
	return p, nil
}

// unique refuses a name that a live sibling already has (case-insensitive, as
// the partial unique index categories_name).
func unique(ctx context.Context, tx *sql.Tx, name string, parent *int64, self int64) error {
	var taken bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM categories
		WHERE COALESCE(parent_id, 0) = COALESCE(?, 0) AND name = ? COLLATE NOCASE AND id <> ? AND archived_at IS NULL)`, parent, name, self).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return apperr.Invalid("Er is al een categorie ‘" + name + "’ op die plaats.")
	}
	return nil
}

// iconOf checks the icon of a create or change body: one emoji, or null or ""
// for none. Not sent on a change means unchanged (the caller).
func iconOf(in Opt[string]) (*string, error) {
	v := strings.TrimSpace(in.V)
	if in.Null || v == "" {
		return nil, nil
	}
	if !categorise.ValidIcon(v) {
		return nil, apperr.Invalid("Kies een icoon uit de lijst.")
	}
	return &v, nil
}

// topColour checks the colour of a top category of a type ("" = default) and
// returns it normalised (hex in lower case). Any top takes c1..c16 or a
// #rrggbb; "soft" is the income green and only income tops take it.
func topColour(typ, colour string) (string, error) {
	switch {
	case colour == "" && typ == "income":
		return "soft", nil
	case colour == "":
		return "c6", nil
	case colour == "soft" && typ == "income", slices.Contains(paletteColours, colour):
		return colour, nil
	case hexColour.MatchString(colour):
		return strings.ToLower(colour), nil
	}
	return "", apperr.Invalid("Kies een kleur uit het palet of een eigen kleur (#rrggbb).")
}

// savingOf checks "Telt als gespaard" for a category that ends up with parent
// and type: only a top expense category takes true; false is always fine.
func savingOf(in Opt[bool], parent *int64, typ string) (bool, error) {
	if !in.V || in.Null {
		return false, nil
	}
	if parent != nil {
		return false, apperr.Invalid("Een subcategorie telt mee via haar hoofdcategorie.")
	}
	if typ == "income" {
		return false, apperr.Invalid("Een inkomstencategorie kan niet als gespaard tellen.")
	}
	return true, nil
}

func validType(t string) error {
	if t != "expense" && t != "income" {
		return apperr.Invalid("Kies Uitgaven of Inkomsten.")
	}
	return nil
}

// CreateCategory adds a top category ({name, type, colour}) or a
// subcategory ({name, parentId}) that takes its parent's type and colour.
func (s *Store) CreateCategory(ctx context.Context, viewer int64, in CategoryInput) (TreeCategory, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return TreeCategory{}, err
	}
	defer tx.Rollback()
	id, err := createCategoryIn(ctx, tx, in)
	if err != nil {
		return TreeCategory{}, err
	}
	if err := tx.Commit(); err != nil {
		return TreeCategory{}, err
	}
	return s.category(ctx, viewer, id)
}

// createCategoryIn is the body of CreateCategory inside the caller's
// transaction (the import creates categories in its own), returning the new id.
func createCategoryIn(ctx context.Context, tx *sql.Tx, in CategoryInput) (int64, error) {
	name, err := cleanName(in.Name.V)
	if err != nil {
		return 0, err
	}
	icon, err := iconOf(in.Icon)
	if err != nil {
		return 0, err
	}
	var parent *int64
	var typ, colour string
	if in.ParentID.Set && !in.ParentID.Null {
		if in.Type.Set || in.Colour.Set {
			return 0, apperr.Invalid("Een subcategorie krijgt het type en de kleur van haar hoofdcategorie.")
		}
		p, err := place(ctx, tx, in.ParentID.V, 0)
		if err != nil {
			return 0, err
		}
		parent, typ, colour = &p.id, p.typ, p.colour
	} else {
		typ = in.Type.V
		if err := validType(typ); err != nil {
			return 0, err
		}
		if colour, err = topColour(typ, in.Colour.V); err != nil {
			return 0, err
		}
	}
	saving, err := savingOf(in.Saving, parent, typ)
	if err != nil {
		return 0, err
	}
	if err := unique(ctx, tx, name, parent, 0); err != nil {
		return 0, err
	}
	var id int64
	col, tint := colourColumns(colour)
	err = tx.QueryRowContext(ctx, `INSERT INTO categories (name, parent_id, type, colour, tint, icon, saving, sort_order)
		VALUES (?1, ?2, ?3, ?4, ?6, ?5, ?7, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE parent_id IS ?2))
		RETURNING id`, name, parent, typ, col, icon, tint, saving).Scan(&id)
	return id, err
}

// UpdateCategory renames, moves, retypes, recolours, re-icons or flags
// ("Telt als gespaard", 0.8-0a) a category. Moving under a parent adopts its
// type, colour and saving flag (a subcategory stores no flag of its own);
// recolouring a top category recolours its subcategories. A category with
// subcategories cannot move under another one, nor change its type. A top
// category moved under another one adds its budget to the new top's
// (addBudgets, 0.9.2-7). A saving or income category has no budget: turning a
// category income or making it count as saved (itself or through a new
// parent) deletes its budget rows, and its subcategories' when it is flagged.
// Every change also clears the recurring items whose category no longer fits
// (clearUnfitItemCategories); a subcategory moved under another top keeps its
// items.
func (s *Store) UpdateCategory(ctx context.Context, viewer, id int64, in CategoryInput) (TreeCategory, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return TreeCategory{}, err
	}
	defer tx.Rollback()
	c, err := loadCategory(ctx, tx, id)
	if err != nil {
		return TreeCategory{}, err
	}
	if in.Archived.Set {
		if in.Archived.Null || in.Type.Set || in.Colour.Set || in.ParentID.Set || in.Icon.Set || in.Saving.Set || in.Name.Set && in.Archived.V {
			return TreeCategory{}, apperr.Invalid("Archiveren kan niet samen met een andere wijziging.")
		}
		if in.Archived.V || c.archived.Valid {
			if err := setArchived(ctx, tx, c, in); err != nil {
				return TreeCategory{}, err
			}
			if err := tx.Commit(); err != nil {
				return TreeCategory{}, err
			}
			return s.category(ctx, viewer, id)
		}
		// restoring a live category changes nothing; a name sent with it renames below
	}
	if c.archived.Valid {
		return TreeCategory{}, apperr.Invalid("Zet de categorie eerst terug.")
	}
	name := c.name
	if in.Name.Set {
		if name, err = cleanName(in.Name.V); err != nil {
			return TreeCategory{}, err
		}
	}
	icon := c.icon
	if in.Icon.Set {
		if icon, err = iconOf(in.Icon); err != nil {
			return TreeCategory{}, err
		}
	}
	parent, typ, colour := c.parent, c.typ, c.colour
	parentSaving := false // the category moves under a saving parent
	toTop := in.ParentID.Set && in.ParentID.Null
	if in.ParentID.Set && !toTop {
		if c.children > 0 {
			return TreeCategory{}, apperr.Invalid("Verplaats eerst de subcategorieën. Saldo heeft twee niveaus.")
		}
		p, err := place(ctx, tx, in.ParentID.V, id)
		if err != nil {
			return TreeCategory{}, err
		}
		parent, typ, colour = &p.id, p.typ, p.colour
		parentSaving = p.saving && (c.parent == nil || *c.parent != p.id)
	}
	if toTop {
		parent = nil
	}
	if in.Type.Set && in.Type.V != typ {
		if parent != nil || c.children > 0 {
			return TreeCategory{}, apperr.Invalid("Alleen een hoofdcategorie zonder subcategorieën kan van type veranderen.")
		}
		if err := validType(in.Type.V); err != nil {
			return TreeCategory{}, err
		}
		typ, colour = in.Type.V, "" // the default colour of the new type
	}
	if in.Colour.Set {
		if parent != nil {
			return TreeCategory{}, apperr.Invalid("Een subcategorie krijgt de kleur van haar hoofdcategorie.")
		}
		colour = in.Colour.V
	}
	if parent == nil {
		if colour, err = topColour(typ, colour); err != nil {
			return TreeCategory{}, err
		}
	}
	// The stored flag stays only while the category stays a top expense category.
	saving := c.saving && parent == nil && typ == "expense"
	if in.Saving.Set {
		if saving, err = savingOf(in.Saving, parent, typ); err != nil {
			return TreeCategory{}, err
		}
	}
	if err := unique(ctx, tx, name, parent, id); err != nil {
		return TreeCategory{}, err
	}
	moved := (parent == nil) != (c.parent == nil) || parent != nil && *parent != *c.parent
	col, tint := colourColumns(colour)
	if _, err := tx.ExecContext(ctx, `UPDATE categories SET name = ?1, parent_id = ?2, type = ?3, colour = ?4, tint = ?8, icon = ?7, saving = ?9,
		sort_order = CASE WHEN ?5 THEN (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE parent_id IS ?2 AND id <> ?6)
		                  ELSE sort_order END
		WHERE id = ?6`, name, parent, typ, col, moved, id, icon, tint, saving); err != nil {
		return TreeCategory{}, err
	}
	flagged := saving && !c.saving
	if c.parent == nil && parent != nil { // a top becomes a sub: its budget adds up in the new top (0.9.2-7)
		if err := addBudgets(ctx, tx, c, *parent); err != nil {
			return TreeCategory{}, err
		}
	} else if typ == "income" && c.typ != "income" || flagged || parentSaving {
		if _, err := tx.ExecContext(ctx, `DELETE FROM budget_extras WHERE category_id = ?1
			OR (?2 AND category_id IN (SELECT id FROM categories WHERE parent_id = ?1))`, id, flagged); err != nil {
			return TreeCategory{}, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM budgets WHERE category_id = ?1
			OR (?2 AND category_id IN (SELECT id FROM categories WHERE parent_id = ?1))`, id, flagged); err != nil {
			return TreeCategory{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE categories SET type = ?, colour = ?, tint = ? WHERE parent_id = ?`, typ, col, tint, id); err != nil {
		return TreeCategory{}, err
	}
	if c.parent == nil && parent != nil { // only archived subs are left (live ones refuse the move): they travel with their top
		if _, err := tx.ExecContext(ctx, `UPDATE categories SET parent_id = ? WHERE parent_id = ?`, parent, id); err != nil {
			return TreeCategory{}, err
		}
	}
	if err := clearUnfitItemCategories(ctx, tx); err != nil { // a new type, flag or parent changes what fits
		return TreeCategory{}, err
	}
	if err := tx.Commit(); err != nil {
		return TreeCategory{}, err
	}
	return s.category(ctx, viewer, id)
}

// archiveStamp is the format of categories.archived_at: UTC with a fixed
// nine-digit fraction, so stamps sort as text.
const archiveStamp = "2006-01-02T15:04:05.000000000Z"

// setArchived archives or restores a category (0.9.2-6). Archiving a top writes
// one stamp on it and on its live subs, later than any stamp of its branch, so a
// sub archived on its own (even in the same second) keeps a stamp of its own.
// Restoring restores exactly the rows of the branch that carry the category's
// stamp, under in.Name when it is sent; a sub whose top is archived, or a name a
// live sibling has, is refused. Archiving an archived category changes nothing.
func setArchived(ctx context.Context, tx *sql.Tx, c stored, in CategoryInput) error {
	if in.Archived.V {
		if c.archived.Valid {
			return nil
		}
		stamp := time.Now().UTC()
		var last sql.NullString
		if err := tx.QueryRowContext(ctx, `SELECT MAX(archived_at) FROM categories WHERE id = ?1 OR parent_id = ?1`, c.id).Scan(&last); err != nil {
			return err
		}
		if t, err := time.Parse(archiveStamp, last.String); last.Valid && err == nil && !stamp.After(t) {
			stamp = t.Add(time.Nanosecond)
		}
		_, err := tx.ExecContext(ctx, `UPDATE categories SET archived_at = ?2 WHERE (id = ?1 OR parent_id = ?1) AND archived_at IS NULL`,
			c.id, stamp.Format(archiveStamp))
		return err
	}
	if c.parent != nil {
		var top string
		var archived bool
		if err := tx.QueryRowContext(ctx, `SELECT name, archived_at IS NOT NULL FROM categories WHERE id = ?`, *c.parent).Scan(&top, &archived); err != nil {
			return err
		}
		if archived {
			return apperr.Invalid("Zet eerst ‘" + top + "’ terug.")
		}
	}
	name := c.name
	if in.Name.Set {
		var err error
		if name, err = cleanName(in.Name.V); err != nil {
			return err
		}
	}
	if err := unique(ctx, tx, name, c.parent, c.id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE categories SET archived_at = NULL, name = CASE WHEN id = ?1 THEN ?3 ELSE name END
		WHERE (id = ?1 OR parent_id = ?1) AND archived_at = ?2`, c.id, c.archived.String, name)
	return err
}

// CategoryOrder is the body of PUT /api/categories/order: the tops of Type
// (ParentID null) or the live subcategories of ParentID, in the new order.
type CategoryOrder struct {
	ParentID *int64  `json:"parentId"`
	Type     string  `json:"type"`
	IDs      []int64 `json:"ids"`
}

// ReorderCategories (0.9.2-8) gives the live siblings of one set sort_order
// 1..n in the order of in.IDs, which must be exactly them (a stale list is a
// 400, like ReorderRules). Archived siblings follow in their old order, so a
// restored category lands after the live ones. The tree is shared, so any user
// may do it, for everyone. It answers the viewer's tree.
func (s *Store) ReorderCategories(ctx context.Context, viewer int64, in CategoryOrder) ([]TreeCategory, error) {
	if len(in.IDs) > 500 {
		return nil, apperr.Invalid("Er zijn te veel categorieën om te ordenen.")
	}
	if in.ParentID == nil && validType(in.Type) != nil || in.ParentID != nil && in.Type != "" {
		return nil, apperr.Invalid("De gegevens kloppen niet.")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if in.ParentID != nil {
		if _, err := place(ctx, tx, *in.ParentID, 0); err != nil {
			return nil, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, archived_at IS NOT NULL FROM categories
		WHERE parent_id IS ?1 AND (?1 IS NOT NULL OR type = ?2) ORDER BY sort_order, id`, in.ParentID, in.Type)
	if err != nil {
		return nil, err
	}
	var live, archived []int64
	for rows.Next() {
		var id int64
		var gone bool
		if err := rows.Scan(&id, &gone); err != nil {
			rows.Close()
			return nil, err
		}
		if gone {
			archived = append(archived, id)
		} else {
			live = append(live, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !slices.Equal(slices.Sorted(slices.Values(in.IDs)), slices.Sorted(slices.Values(live))) {
		return nil, apperr.Invalid("De lijst met categorieën is veranderd. Laad ze opnieuw.")
	}
	for i, id := range slices.Concat(in.IDs, archived) {
		if _, err := tx.ExecContext(ctx, `UPDATE categories SET sort_order = ? WHERE id = ?`, i+1, id); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.Categories(ctx, viewer)
}

// clearUnfitItemCategories sets the category of every recurring item back to "Zonder categorie" (0.9.1-3) that no
// longer fits: an expense item's top must be an expense category that does not count as saved, a saving item's top
// must, and an ignored item has none. The rule of Item.checkCategory, for every item at once.
func clearUnfitItemCategories(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `UPDATE recurring_items SET category_id = NULL WHERE category_id IS NOT NULL AND id NOT IN (
		SELECT i.id FROM recurring_items i JOIN categories c ON c.id = i.category_id JOIN categories t ON t.id = COALESCE(c.parent_id, c.id)
		WHERE i.state <> 'ignored' AND (i.kind = 'expense' AND t.type = 'expense' AND t.saving = 0 OR i.kind = 'saving' AND t.saving = 1))`)
	return err
}

// CategoryChange names what a merge or delete did, read inside its transaction,
// for the audit (0.9.2-8) and the notice to the others (0.9.2-9). Into is ""
// for a delete without a target.
type CategoryChange struct{ Action, Name, Into string }

// receiver loads the category that takes over what c held (a merge, or a delete
// with a target): it exists, is live, is not c nor one of c's subcategories, and
// has c's type.
func receiver(ctx context.Context, tx *sql.Tx, c stored, into int64) (stored, error) {
	t, err := loadCategory(ctx, tx, into)
	switch {
	case errors.Is(err, apperr.ErrNotFound):
		return t, apperr.Invalid("Die categorie bestaat niet.")
	case err != nil:
		return t, err
	case t.id == c.id:
		return t, apperr.Invalid("Kies een andere categorie dan deze.")
	case t.archived.Valid:
		return t, apperr.Invalid(msgArchived)
	case t.parent != nil && *t.parent == c.id:
		return t, apperr.Invalid("Kies een categorie buiten deze hoofdcategorie.")
	case t.typ != c.typ:
		return t, apperr.Invalid("Kies een categorie van hetzelfde type.")
	}
	return t, nil
}

// mergeRows moves everything of every user that uses category from to category
// to, then deletes from (which has no subcategories left). Transactions keep
// their origin and rule; a suggestion the target already has stays the target's.
// Budgets are addBudgets' (the caller's): here from's are only deleted.
func mergeRows(ctx context.Context, tx *sql.Tx, from, to int64) error {
	for _, q := range []string{
		`UPDATE transactions SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE transaction_splits SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE rules SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE recurring_items SET category_id = ?2 WHERE category_id = ?1`, // clearUnfitItemCategories drops the ones that do not fit
		`UPDATE category_mappings SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE receipt_items SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE receipt_items SET ai_category_id = ?2 WHERE ai_category_id = ?1`,
		`UPDATE receipts SET rest_category_id = ?2 WHERE rest_category_id = ?1`,
		`UPDATE receipt_mappings SET category_id = ?2 WHERE category_id = ?1`,
		`UPDATE OR IGNORE category_suggestions SET category_id = ?2 WHERE category_id = ?1`,
		`DELETE FROM category_suggestions WHERE category_id = ?1`,
		`DELETE FROM budgets WHERE category_id = ?1`,
		`DELETE FROM categories WHERE id = ?1`,
	} {
		if _, err := tx.ExecContext(ctx, q, from, to); err != nil {
			return err
		}
	}
	return nil
}

// MergeCategory merges category id into category into for everyone (0.9.2-7),
// in one transaction, and answers into as the viewer sees it. The source may be
// archived; into must be live, of the same type and not one of the source's
// subcategories. A top with live subcategories merges only into another top: each
// of its subcategories (live or archived) that meets a live subcategory of the
// same name (case-insensitively) is merged into it, every other one moves under
// into with its type and colour. A top with only archived subcategories merged
// into a subcategory takes them along into it. Then the source's own rows go to
// into (mergeRows), its budget adds up in into's top (addBudgets), and recurring
// items that no longer fit become "Zonder categorie". Last, every other user gets
// a notice (noteCategoryChange, 0.9.2-9).
func (s *Store) MergeCategory(ctx context.Context, viewer, id, into int64, now time.Time) (TreeCategory, CategoryChange, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	defer tx.Rollback()
	c, err := loadCategory(ctx, tx, id)
	if err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	t, err := receiver(ctx, tx, c, into)
	if err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	if c.children > 0 && t.parent != nil {
		return TreeCategory{}, CategoryChange{}, apperr.Invalid("Voeg een hoofdcategorie met subcategorieën samen met een andere hoofdcategorie.")
	}
	type sub struct {
		id   int64
		name string
	}
	var subs []sub
	rows, err := tx.QueryContext(ctx, `SELECT id, name FROM categories WHERE parent_id = ? ORDER BY id`, id)
	if err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	for rows.Next() {
		var k sub
		if err := rows.Scan(&k.id, &k.name); err != nil {
			rows.Close()
			return TreeCategory{}, CategoryChange{}, err
		}
		subs = append(subs, k)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	col, tint := colourColumns(t.colour)
	for _, k := range subs { // before their parent: parent_id is ON DELETE SET NULL
		to := t.id
		if t.parent == nil {
			var same sql.NullInt64
			if err := tx.QueryRowContext(ctx, `SELECT MIN(id) FROM categories WHERE parent_id = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL`,
				t.id, k.name).Scan(&same); err != nil {
				return TreeCategory{}, CategoryChange{}, err
			}
			if !same.Valid {
				if _, err := tx.ExecContext(ctx, `UPDATE categories SET parent_id = ?2, type = ?3, colour = ?4, tint = ?5, saving = 0,
					sort_order = (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE parent_id = ?2) WHERE id = ?1`,
					k.id, t.id, t.typ, col, tint); err != nil {
					return TreeCategory{}, CategoryChange{}, err
				}
				continue
			}
			to = same.Int64
		}
		if err := mergeRows(ctx, tx, k.id, to); err != nil {
			return TreeCategory{}, CategoryChange{}, err
		}
	}
	if err := addBudgets(ctx, tx, c, t.id); err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	if err := mergeRows(ctx, tx, id, t.id); err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	if err := clearUnfitItemCategories(ctx, tx); err != nil { // an expense item may have followed into a saving category
		return TreeCategory{}, CategoryChange{}, err
	}
	change := CategoryChange{Action: "merge", Name: c.name, Into: t.name}
	if err := noteCategoryChange(ctx, tx, viewer, change, now); err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	if err := tx.Commit(); err != nil {
		return TreeCategory{}, CategoryChange{}, err
	}
	out, err := s.category(ctx, viewer, t.id)
	return out, change, err
}

// RemoveCategory deletes a category for everyone (0.9.2-7), a top together
// with its subcategories (the whole branch), in one transaction. With moveTo (a
// live category of the same type outside the branch) the transactions of every
// user (keeping their origin), split parts, saved import mappings and recurring
// items go there; with moveTo 0 the transactions lose category, origin and rule,
// the items become "Zonder categorie", the mappings "leave uncategorised", and it
// is refused while a split part uses a category of the branch. Either way the
// branch's rules (every user's), budgets and suggestions are deleted; a
// transaction's rule_id follows its rule to NULL (the foreign key), its origin stays.
// Last, every user but actor gets a notice (noteCategoryChange, 0.9.2-9).
func (s *Store) RemoveCategory(ctx context.Context, actor, id, moveTo int64, now time.Time) (CategoryChange, error) {
	const branch = `(SELECT id FROM categories WHERE id = ?1 OR parent_id = ?1)`
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CategoryChange{}, err
	}
	defer tx.Rollback()
	c, err := loadCategory(ctx, tx, id)
	if err != nil {
		return CategoryChange{}, err
	}
	change := CategoryChange{Action: "delete", Name: c.name}
	var steps []string
	if moveTo == 0 {
		var split bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM transaction_splits WHERE category_id IN `+branch+`)`, id).Scan(&split); err != nil {
			return change, err
		}
		if split {
			return change, apperr.Invalid("Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie.")
		}
		steps = []string{
			`UPDATE transactions SET category_id = NULL, category_origin = NULL, rule_id = NULL WHERE category_id = ?1`,
			`UPDATE recurring_items SET category_id = NULL WHERE category_id = ?1`, // the foreign key does it too
			`UPDATE category_mappings SET category_id = NULL WHERE category_id = ?1`,
		}
	} else {
		t, err := receiver(ctx, tx, c, moveTo)
		if err != nil {
			return change, err
		}
		change.Into = t.name
		steps = []string{
			`UPDATE transactions SET category_id = ?2 WHERE category_id = ?1`,
			`UPDATE transaction_splits SET category_id = ?2 WHERE category_id = ?1`,
			`UPDATE recurring_items SET category_id = ?2 WHERE category_id = ?1`, // clearUnfitItemCategories below drops the ones that do not fit
			`UPDATE category_mappings SET category_id = ?2 WHERE category_id = ?1`,
			`UPDATE receipt_items SET category_id = ?2 WHERE category_id = ?1`, // the foreign keys of the receipt tables do the delete path
			`UPDATE receipt_items SET ai_category_id = ?2 WHERE ai_category_id = ?1`,
			`UPDATE receipts SET rest_category_id = ?2 WHERE rest_category_id = ?1`,
			`UPDATE receipt_mappings SET category_id = ?2 WHERE category_id = ?1`,
		}
	}
	steps = append(steps,
		`DELETE FROM rules WHERE category_id = ?1`,
		`DELETE FROM budgets WHERE category_id = ?1`,
		`DELETE FROM category_suggestions WHERE category_id = ?1`,
		`DELETE FROM categories WHERE parent_id = ?1`, // the subs first: parent_id is ON DELETE SET NULL
		`DELETE FROM categories WHERE id = ?1`)
	for _, q := range steps {
		if _, err := tx.ExecContext(ctx, strings.ReplaceAll(q, "category_id = ?1", "category_id IN "+branch), id, moveTo); err != nil {
			return change, err
		}
	}
	if err := clearUnfitItemCategories(ctx, tx); err != nil { // an expense item may have followed into a saving category
		return change, err
	}
	if err := noteCategoryChange(ctx, tx, actor, change, now); err != nil {
		return change, err
	}
	return change, tx.Commit()
}

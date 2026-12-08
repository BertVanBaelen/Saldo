package ledger_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/planning"
)

// archiveKit is the shared set-up of the archive tests (plan 0.9.2-6) on the demo:
// Bert's personal Zichtrekening is account 1.
type archiveKit struct {
	t *testing.T
	d *sql.DB
	s *ledger.Store
}

func newArchiveKit(t *testing.T) archiveKit {
	d, s := seeded(t)
	return archiveKit{t, d, s}
}

func (k archiveKit) top(name string) int64 {
	k.t.Helper()
	c, err := k.s.CreateCategory(context.Background(), bert, ledger.CategoryInput{Name: ledger.Opt[string]{Set: true, V: name},
		Type: ledger.Opt[string]{Set: true, V: "expense"}})
	if err != nil {
		k.t.Fatalf("create %s: %v", name, err)
	}
	return c.ID
}

func (k archiveKit) sub(parent int64, name string) int64 {
	k.t.Helper()
	c, err := k.s.CreateCategory(context.Background(), bert, ledger.CategoryInput{Name: ledger.Opt[string]{Set: true, V: name},
		ParentID: ledger.Opt[int64]{Set: true, V: parent}})
	if err != nil {
		k.t.Fatalf("create %s: %v", name, err)
	}
	return c.ID
}

// archive sets archived on id, with a name when name != "".
func (k archiveKit) archive(id int64, on bool, name string) (ledger.TreeCategory, error) {
	in := ledger.CategoryInput{Archived: ledger.Opt[bool]{Set: true, V: on}}
	if name != "" {
		in.Name = ledger.Opt[string]{Set: true, V: name}
	}
	return k.s.UpdateCategory(context.Background(), bert, id, in)
}

func (k archiveKit) must(id int64, on bool) {
	k.t.Helper()
	if _, err := k.archive(id, on, ""); err != nil {
		k.t.Fatalf("archived=%v on %d: %v", on, id, err)
	}
}

func (k archiveKit) stamp(id int64) string {
	k.t.Helper()
	var s sql.NullString
	if err := k.d.QueryRow(`SELECT archived_at FROM categories WHERE id = ?`, id).Scan(&s); err != nil {
		k.t.Fatal(err)
	}
	return s.String
}

// archived is the tree's flag of each id.
func (k archiveKit) archived(ids ...int64) []bool {
	k.t.Helper()
	list, err := k.s.Categories(context.Background(), bert)
	if err != nil {
		k.t.Fatal(err)
	}
	out := make([]bool, len(ids))
	for i, id := range ids {
		j := slices.IndexFunc(list, func(c ledger.TreeCategory) bool { return c.ID == id })
		if j < 0 {
			k.t.Fatalf("category %d is not in the tree", id)
		}
		out[i] = list[j].Archived
	}
	return out
}

func (k archiveKit) exec(q string, args ...any) {
	k.t.Helper()
	if _, err := k.d.Exec(q, args...); err != nil {
		k.t.Fatalf("%s: %v", q, err)
	}
}

// refused fails unless err is the 400 with message.
func refused(t *testing.T, what string, err error, message string) {
	t.Helper()
	if err == nil || err.Error() != apperr.Invalid(message).Error() {
		t.Errorf("%s: %v, want %q", what, err, message)
	}
}

const msgArchived = "Die categorie is gearchiveerd."

// Archive and restore: a top takes its live subs along with one stamp, a sub
// archived on its own (in the same second, or with a later stamp) keeps its
// own, the refusals, and idempotent calls change nothing.
func TestCategoryArchiveAndRestore(t *testing.T) {
	k := newArchiveKit(t)
	hobby := k.top("Hobby")
	muziek, lezen, tuin := k.sub(hobby, "Muziek"), k.sub(hobby, "Lezen"), k.sub(hobby, "Tuin")

	// Tuin on its own, then Hobby right after it (the same second).
	k.must(tuin, true)
	k.must(hobby, true)
	if got := k.archived(hobby, muziek, lezen, tuin); !slices.Equal(got, []bool{true, true, true, true}) {
		t.Errorf("after archiving: %v", got)
	}
	if k.stamp(hobby) != k.stamp(muziek) || k.stamp(hobby) != k.stamp(lezen) || k.stamp(tuin) == k.stamp(hobby) {
		t.Errorf("stamps: hobby %s muziek %s lezen %s tuin %s", k.stamp(hobby), k.stamp(muziek), k.stamp(lezen), k.stamp(tuin))
	}
	stamp := k.stamp(hobby)
	if c, err := k.archive(hobby, true, ""); err != nil || !c.Archived || k.stamp(hobby) != stamp {
		t.Errorf("archiving again: %+v, %v, stamp %s was %s", c, err, k.stamp(hobby), stamp)
	}
	_, err := k.archive(tuin, false, "")
	refused(t, "restore a sub under an archived top", err, "Zet eerst ‘Hobby’ terug.")
	_, err = k.s.UpdateCategory(context.Background(), bert, tuin, ledger.CategoryInput{Name: ledger.Opt[string]{Set: true, V: "Tuintje"}})
	refused(t, "rename an archived category", err, "Zet de categorie eerst terug.")
	_, err = k.s.CreateCategory(context.Background(), bert, ledger.CategoryInput{Name: ledger.Opt[string]{Set: true, V: "Film"},
		ParentID: ledger.Opt[int64]{Set: true, V: hobby}})
	refused(t, "a new sub under an archived top", err, "Die hoofdcategorie is gearchiveerd.")

	k.must(hobby, false)
	if got := k.archived(hobby, muziek, lezen, tuin); !slices.Equal(got, []bool{false, false, false, true}) {
		t.Errorf("after restoring Hobby: %v, want Tuin alone archived", got)
	}
	if c, err := k.archive(muziek, false, ""); err != nil || c.Archived {
		t.Errorf("restoring a live sub: %+v, %v", c, err)
	}

	// A sub whose stamp is later than now (a clock that went back) still stays out of its top's restore.
	k.exec(`UPDATE categories SET archived_at = '2099-01-01T00:00:00.000000000Z' WHERE id = ?`, lezen)
	k.must(hobby, true)
	if k.stamp(hobby) <= "2099-01-01T00:00:00.000000000Z" {
		t.Errorf("top stamp %s is not after its sub's", k.stamp(hobby))
	}
	k.must(hobby, false)
	if got := k.archived(hobby, muziek, lezen); !slices.Equal(got, []bool{false, false, true}) {
		t.Errorf("after the second restore: %v", got)
	}

	// Any other field next to archived is refused, a name too when archiving.
	for name, in := range map[string]ledger.CategoryInput{
		"colour": {Archived: ledger.Opt[bool]{Set: true, V: true}, Colour: ledger.Opt[string]{Set: true, V: "c2"}},
		"name":   {Archived: ledger.Opt[bool]{Set: true, V: true}, Name: ledger.Opt[string]{Set: true, V: "X"}},
		"parent": {Archived: ledger.Opt[bool]{Set: true, V: false}, ParentID: ledger.Opt[int64]{Set: true, Null: true}},
	} {
		_, err := k.s.UpdateCategory(context.Background(), bert, muziek, in)
		refused(t, "archived with "+name, err, "Archiveren kan niet samen met een andere wijziging.")
	}

	// A name a live sibling holds: refused; restored under another name: fine.
	k.sub(hobby, "Tuin")
	_, err = k.archive(tuin, false, "")
	refused(t, "restore next to a live Tuin", err, "Er is al een categorie ‘Tuin’ op die plaats.")
	if c, err := k.archive(tuin, false, "Oude tuin"); err != nil || c.Archived || c.Name != "Oude tuin" {
		t.Errorf("restore under another name: %+v, %v", c, err)
	}

	// Live subs block a move; archived ones travel with their top.
	oud := k.top("Oud")
	x := k.sub(oud, "X")
	k.must(x, true)
	if _, err := k.s.UpdateCategory(context.Background(), bert, oud, ledger.CategoryInput{ParentID: ledger.Opt[int64]{Set: true, V: hobby}}); err != nil {
		t.Fatalf("moving a top whose only sub is archived: %v", err)
	}
	var parent int64
	if err := k.d.QueryRow(`SELECT parent_id FROM categories WHERE id = ?`, x).Scan(&parent); err != nil || parent != hobby {
		t.Errorf("the archived sub went to %d (%v), want %d", parent, err, hobby)
	}
	// Delete: a top whose only sub is archived goes with it; an archived target is refused.
	weg := k.top("Weg2")
	y := k.sub(weg, "Y")
	k.must(y, true)
	_, err = k.s.RemoveCategory(context.Background(), bert, weg, y, demoNow)
	refused(t, "delete into an archived category", err, msgArchived)
	if _, err := k.s.RemoveCategory(context.Background(), bert, weg, 0, demoNow); err != nil {
		t.Fatalf("delete a top whose only sub is archived: %v", err)
	}
	var left int
	if err := k.d.QueryRow(`SELECT COUNT(*) FROM categories WHERE id IN (?, ?)`, weg, y).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d of the branch left, %v", left, err)
	}
	// A move under an archived top is refused.
	gone := k.top("Gearchiveerd")
	k.must(gone, true)
	_, err = k.s.UpdateCategory(context.Background(), bert, k.top("Nieuw"), ledger.CategoryInput{ParentID: ledger.Opt[int64]{Set: true, V: gone}})
	refused(t, "move under an archived top", err, "Die hoofdcategorie is gearchiveerd.")
}

// One guard per call site that names a category, and the writes that leave a
// stored archived category as it is.
func TestCategoryArchiveGuards(t *testing.T) {
	ctx := context.Background()
	k := newArchiveKit(t)
	live, gone := k.top("Levend"), k.top("Weg")
	var row int64
	if err := k.d.QueryRow(`SELECT id FROM transactions WHERE account_id = 1 AND status = 'booked' AND amount < 0
		AND NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = transactions.id) ORDER BY id LIMIT 1`).Scan(&row); err != nil {
		t.Fatal(err)
	}
	var amount int64
	if err := k.d.QueryRow(`SELECT amount FROM transactions WHERE id = ?`, row).Scan(&amount); err != nil {
		t.Fatal(err)
	}
	// A split with a part in Weg, then Weg archived: the same parts are saved again.
	parts := []ledger.SplitPart{{CategoryID: live, Amount: amount - amount/2}, {CategoryID: gone, Amount: amount / 2}}
	if _, err := k.s.SetSplit(ctx, bert, row, parts); err != nil {
		t.Fatal(err)
	}
	rule, err := k.s.CreateRule(ctx, bert, ledger.RuleInput{Counterparty: ledger.Opt[string]{Set: true, V: "Archieftest"},
		CategoryID: ledger.Opt[int64]{Set: true, V: gone}})
	if err != nil {
		t.Fatal(err)
	}
	item := func(category int64) string {
		return fmt.Sprintf(`{"accountId":1,"description":"Abonnement","counterparty":"Archieftest","amount":-1500,"frequency":"monthly","day":3,"kind":"expense","categoryId":%d}`, category)
	}
	var in ledger.ItemInput
	if err := json.Unmarshal([]byte(item(gone)), &in); err != nil {
		t.Fatal(err)
	}
	it, err := k.s.CreateItem(ctx, bert, in, demoNow, planning.Key)
	if err != nil {
		t.Fatal(err)
	}
	k.must(gone, true)

	if _, err := k.s.SetSplit(ctx, bert, row, parts); err != nil {
		t.Errorf("re-saving an unchanged split part in an archived category: %v", err)
	}
	other := k.top("Ander")
	_, err = k.s.SetSplit(ctx, bert, row, []ledger.SplitPart{{CategoryID: other, Amount: amount - amount/2}, {CategoryID: gone, Amount: amount / 2}})
	if err != nil {
		t.Errorf("changing the other part only: %v", err)
	}
	if _, err := k.s.RemoveSplit(ctx, bert, row); err != nil {
		t.Fatal(err)
	}
	_, err = k.s.SetSplit(ctx, bert, row, []ledger.SplitPart{{CategoryID: live, Amount: amount - amount/2}, {CategoryID: gone, Amount: amount / 2}})
	refused(t, "a new split part", err, msgArchived)

	_, err = k.s.UpdateTransaction(ctx, bert, row, ledger.TxPatch{CategoryID: ledger.Opt[int64]{Set: true, V: gone}})
	refused(t, "manual pick", err, msgArchived)

	_, err = k.s.CreateRule(ctx, bert, ledger.RuleInput{Counterparty: ledger.Opt[string]{Set: true, V: "Iets"}, CategoryID: ledger.Opt[int64]{Set: true, V: gone}})
	refused(t, "rule create", err, msgArchived)
	_, err = k.s.UpdateRule(ctx, bert, rule.ID, ledger.RuleInput{CategoryID: ledger.Opt[int64]{Set: true, V: gone}})
	refused(t, "rule PATCH of categoryId", err, msgArchived)
	if _, err := k.s.UpdateRule(ctx, bert, rule.ID, ledger.RuleInput{Priority: ledger.Opt[int]{Set: true, V: 7}}); err != nil {
		t.Errorf("priority of a paused rule: %v", err)
	}
	if _, err := k.s.UpdateRule(ctx, bert, rule.ID, ledger.RuleInput{Counterparty: ledger.Opt[string]{Set: true, V: "Archief"}}); err != nil {
		t.Errorf("conditions of a paused rule: %v", err)
	}
	_, err = k.s.PreviewRule(ctx, bert, ledger.RulePreviewInput{RuleInput: ledger.RuleInput{Counterparty: ledger.Opt[string]{Set: true, V: "Iets"},
		CategoryID: ledger.Opt[int64]{Set: true, V: gone}}})
	refused(t, "preview", err, msgArchived)
	_, _, err = k.s.ApplyRule(ctx, bert, rule.ID)
	refused(t, "ApplyRule", err, "Die categorie is gearchiveerd. Zet haar terug om de regel toe te passen.")

	_, err = k.s.PutMappings(ctx, bert, "bilance", []ledger.SavedMapping{{Category: "A", Subcategory: "B", CategoryID: &gone}})
	refused(t, "import mapping", err, msgArchived)

	if err := json.Unmarshal([]byte(item(gone)), &in); err != nil {
		t.Fatal(err)
	}
	_, err = k.s.CreateItem(ctx, bert, in, demoNow, planning.Key)
	refused(t, "item named", err, msgArchived)
	if got, err := k.s.UpdateItem(ctx, bert, it.ID, ledger.ItemFields{Description: ledger.Opt[string]{Set: true, V: "Abo"}}, demoNow); err != nil ||
		got.CategoryID == nil || *got.CategoryID != gone {
		t.Errorf("describing an item of an archived category: %+v, %v", got, err)
	}

	_, err = k.s.SetBudget(ctx, bert, ledger.BudgetInput{AccountID: 1, CategoryID: gone, FromMonth: "2026-11", Amount: ledger.Opt[int64]{Set: true, V: 1000}}, demoNow)
	refused(t, "budget", err, "Een gearchiveerde categorie heeft geen budget.")
}

// What pauses: rules, budgets, suggestions and saved mappings leave an
// archived category out and take it back after the restore; the rows stay.
func TestCategoryArchivePauses(t *testing.T) {
	ctx := context.Background()
	k := newArchiveKit(t)
	c := k.top("Archief")
	rule, err := k.s.CreateRule(ctx, bert, ledger.RuleInput{Counterparty: ledger.Opt[string]{Set: true, V: "Archieftest"},
		CategoryID: ledger.Opt[int64]{Set: true, V: c}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := k.s.SetBudget(ctx, bert, ledger.BudgetInput{AccountID: 1, CategoryID: c, FromMonth: "2026-11", Amount: ledger.Opt[int64]{Set: true, V: 5000}}, demoNow); err != nil {
		t.Fatal(err)
	}
	// Two manual rows teach "Zzz Winkel" → Archief; one waits.
	for i, cat := range []any{c, c, nil} {
		origin := any("manual")
		if cat == nil {
			origin = nil
		}
		k.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key, category_id, category_origin)
			VALUES (1, -1000, '2026-11-1`+fmt.Sprint(i)+`', 'Zzz Winkel', 'booked', 'archief`+fmt.Sprint(i)+`', ?, ?)`, cat, origin)
	}
	k.exec(`INSERT INTO category_mappings (user_id, source, source_category, source_subcategory, category_id) VALUES (?, 'bilance', 'Hobby', '', ?)`, bert, c)
	k.exec(`INSERT INTO import_batches (id, source, file_name, file_hash, account_id) VALUES (900, 'bilance', 'a.csv', 'h', 1)`)
	k.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key, import_batch_id, import_category, import_subcategory)
		VALUES (1, -700, '2026-11-02', 'Iemand', 'booked', 'archief-import', 900, 'Hobby', '')`)

	ruleIDs := func() (out []int64) {
		t.Helper()
		rules, err := categorise.RulesFor(ctx, k.d, 1)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rules {
			out = append(out, r.ID)
		}
		return out
	}
	has := func() (rules, budget, suggestion, backfill, mapping bool) {
		t.Helper()
		rules = slices.Contains(ruleIDs(), rule.ID)
		bs, err := k.s.Budgets(ctx, bert, "")
		if err != nil {
			t.Fatal(err)
		}
		budget = slices.ContainsFunc(bs, func(b ledger.Budget) bool { return b.CategoryID == c })
		sg, err := k.s.Suggestions(ctx, bert)
		if err != nil {
			t.Fatal(err)
		}
		suggestion = slices.ContainsFunc(sg, func(s categorise.Suggestion) bool { return s.CategoryID == c })
		bf, err := k.s.BackfillPreview(ctx, bert)
		if err != nil {
			t.Fatal(err)
		}
		backfill = slices.ContainsFunc(bf.Groups, func(g ledger.BackfillGroup) bool { return g.Category.ID == c })
		ms, err := k.s.Mappings(ctx, bert, "bilance")
		if err != nil {
			t.Fatal(err)
		}
		mapping = slices.ContainsFunc(ms, func(m ledger.SavedMapping) bool { return m.Category == "Hobby" })
		return
	}
	if r, b, s, f, m := has(); !r || !b || !s || !f || !m {
		t.Fatalf("live: rules %v budget %v suggestion %v backfill %v mapping %v", r, b, s, f, m)
	}
	k.must(c, true)
	if r, b, s, f, m := has(); r || b || s || f || m {
		t.Errorf("archived: rules %v budget %v suggestion %v backfill %v mapping %v", r, b, s, f, m)
	}
	// Confirming the suggestion is gone; saving another pair keeps the archived one's row.
	if _, err := k.s.DecideSuggestion(ctx, bert, ledger.SuggestionInput{CounterpartyKey: categorise.Normalise("Zzz Winkel"), CategoryID: c}, "confirmed"); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("confirming a suggestion of an archived category: %v", err)
	}
	if _, err := k.s.PutMappings(ctx, bert, "bilance", []ledger.SavedMapping{{Category: "Ander", Subcategory: ""}}); err != nil {
		t.Fatal(err)
	}
	var kept int
	if err := k.d.QueryRow(`SELECT COUNT(*) FROM category_mappings WHERE source_category = 'Hobby' AND category_id = ?`, c).Scan(&kept); err != nil || kept != 1 {
		t.Errorf("the archived mapping row: %d, %v", kept, err)
	}
	if n, err := k.s.ReapplyCategories(ctx, bert, 900); err != nil || n != 0 {
		t.Errorf("reapply into an archived category: %d, %v", n, err)
	}
	var stored, rows int
	if err := k.d.QueryRow(`SELECT (SELECT COUNT(*) FROM rules WHERE id = ?), (SELECT COUNT(*) FROM budgets WHERE category_id = ?)`, rule.ID, c).Scan(&stored, &rows); err != nil || stored != 1 || rows != 1 {
		t.Errorf("stored rule %d, budget rows %d, %v", stored, rows, err)
	}

	k.must(c, false)
	if r, b, s, f, m := has(); !r || !b || !s || !f || !m {
		t.Errorf("restored: rules %v budget %v suggestion %v backfill %v mapping %v", r, b, s, f, m)
	}
	if n, err := k.s.ReapplyCategories(ctx, bert, 900); err != nil || n != 1 {
		t.Errorf("reapply after the restore: %d, %v", n, err)
	}
}

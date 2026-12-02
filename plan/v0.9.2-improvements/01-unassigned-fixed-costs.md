# 0.9.2-1 · Budgetten: fixed costs that belong to a budget but are not assigned

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | built, to verify (written 30 Nov 2026) |
| Size | S |
| Features | IMP-1 |
| Concepts | [budget](../../analysis/concepts/budget.md), [recurring-item](../../analysis/concepts/recurring-item.md), [forecast](../../analysis/concepts/forecast.md) |
| Screens | [planning](../../analysis/screens/planning.md) |
| Depends on | – (0.9.1-3 item category and suggestion, 0.9.1-4 budget as total, 0.9.1-5a rows and warnings, 0.9.1-5b "Zonder categorie" assign; all built) |
| Who | Sonnet |
| Files | `web/src/lib/budgetTotal.ts` + `budgetTotal.test.ts`, `web/src/pages/PlanningInstellenBudget.tsx` + `PlanningInstellenBudget.test.tsx`, `web/src/pages/PlanningInstellen.css` (the `pin-brow-fix` wrapper), `analysis/screens/planning.md`, `analysis/concepts/budget.md` |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

## Goal
User feedback (30 Nov 2026): "budget planning moet nagekeken worden dat de terugkerende kosten niet in de dagelijkse kosten worden gerekend (budget wonen is 730 euro, 700 op een datum dan is de dagelijkse kost 1 euro, niet 24)". The engine already plans only the extra, `max(0, total − recurring)`, but `recurring` counts only items **assigned** to the budget's category. When Huur has no category, or another one, the whole 730 is spread as "Dagelijkse uitgaven (schatting)" and the 700 is expected on its date as well.

Decision of the user (30 Nov 2026): **the engine stays unchanged**. There is no automatic fallback to the suggested category and no golden moves. Instead, a budget row on Planning instellen › Budgetten warns about every confirmed expense item whose payments say it belongs to this budget's category but that is not assigned to it, and offers one tap, "Toewijzen", which assigns it.

Not covered (known limit): an item assigned to a budgeted category X whose payments sit in a category Y **without** a budget gives no warning. X's extra still shrinks by the item, so the forecast plans X's daily spending too low, and the user sees nothing wrong on either row.

Reproduction (throwaway engine test, 30 Nov 2026, today 2026-11-15, Wonen budget 730, Huur −700 monthly on the 1st, other Wonen spending 30/month): assigned to Wonen, the December daily estimate is −0.96 and the variable line is −30. Not assigned, or assigned to another category, the daily estimate is −23.54, the variable line is −730 and the contribution costs are 1,430 instead of 730.

## What exists (read 30 Nov 2026)
- **Engine:** `recurring` counts only items with `Category != 0` (`server/internal/planning/forecast_project.go:410-418`), and a budget's plan is `max(0, total − recurring)` (`:587-589`). The loader sets `Category` from the stored `category_id` only, rolled up to its top expense category (`forecast_load.go:39-44`). This phase does not touch any of it.
- **Suggestion on the wire:** `GET /api/planning/items` gives **every** confirmed expense and saving item a `suggestedCategoryId`, assigned or not (`server/internal/server/planning.go:45-77`). It is the own category (sub or top) carried by most of the item's matched, booked payments (`planning/suggest.go:3-12`), and `null` without a fitting payment. Web type: `RecurringItem.suggestedCategoryId?: number | null` (`web/src/lib/planningItems.ts:28`); a PATCH may not carry it (`:45-46`).
- So **case F** (an item assigned to another category than its payments) is already on the wire: `topOf(item.categoryId) !== topOf(item.suggestedCategoryId)`. No server change is needed for it.
- **Helpers:** `web/src/lib/budgetTotal.ts`:
  - `topOf` (`:17-21`) and `under` (`:23-25`: confirmed expense items of an account whose top is `topId`);
  - `uncategorised` (`:27-29`), `assignedItems` (`:31-33`), `monthlyFixed` (`:35-42`);
  - `budgetWarnings(total, recurring, average, month)` (`:44-53`). Its header (`:1-3`) says the warnings of a budget row are decided **only** in this file.
- **The row** (0.9.1-5a), `BudgetSection` in `web/src/pages/PlanningInstellenBudget.tsx`:
  - `budgetWarnings` per line (`:454`), rendered as `<p className="pin-brow-warn" role="note">` (`:482-486`), the only warning style of the row;
  - the items behind "Vast" with the existing hint "Betalingen staan meestal in …" (`:544-549`).
- **The assign path** (0.9.1-5b):
  - `suggestion(i)`: the suggested category when the tree knows it and `categoryFits` (`:390-394`);
  - `preview` and `assigning` state (`:369-371`);
  - the strip input (`:395-398`): `previewed` is looked up in `todo`, which holds the **uncategorised** items only (`:389`), and `from` is hard-coded to `null`: `editor.impactOf(account.id, { item: previewed, from: null, to: topOf(target.id) })`. So it cannot preview a move of an item that already has a category (case F);
  - `assign(item, category)` (`:416-427`): `api.updatePlanningItem(item.id, { categoryId })`; on success the toast "<item> telt nu bij <category>", `setPreview(null)` and `onItemSaved()` (`:420-424`); on failure only `toast(errorMessage(e))` (`:425`), so **`preview` stays set**; `finally` clears `assigning` (`:426`);
  - offline convention of the screen: controls render for an editor and are **disabled** (`disabled={!can}`, `can = editable && online`, `:400`; the chips `:640`, `:664`), and the screen says "Je bent offline. Aanpassen kan weer zodra je verbinding hebt." (`PlanningInstellenBudget.test.tsx:169-178`, `:800`);
  - the strip "Effect op de planning · laagste maand tot …" (`:435-450`);
  - the "Zonder categorie · telt in geen budget" card with chip, "Toewijzen" and "Annuleren" (`:617-660`).
- **Strip formula:** `AssignChange { item, from, to }` already takes a non-null `from` (`web/src/lib/planningImpact.ts:27-32`). `impactEnds` subtracts the item's cost from `from` and adds it to `to` per month, and moves only categories with a budget row (`:47-72`). So a move from Overig to Wonen previews correctly.
- **Demo:** Bert's Zichtrekening has Huur −1,005.00 monthly on the 1st, counterparty "Immo Verhaeghe", no category (`server/internal/demo/planning.go:29`). Its budgets are only Vrije tijd, Vervoer and Overig (account 1) and Boodschappen (account 4), with **no budget on Wonen** (`:45-53`). The 0.9.1 exit criteria list Huur under "Zonder categorie" with suggestion Wonen (`plan/v0.9.1-improvements/README.md:116`).
- **Web test fixtures:** `NO_CATEGORY` (Huur −650 with suggestion 1 = Wonen, …) and `withBudget(categoryId, total, spent)` (`web/src/pages/PlanningInstellenBudget.test.tsx:655-673`).

## Rules
- **Which items warn on a row** (account `a`, budget row of top category `c`, month in view): one new pure helper `misplaced(items, accountId, topId, tree)` in `budgetTotal.ts`. It returns the account's confirmed expense items (as `under`, without the top filter) where:
  - `topOf(suggestedCategoryId, tree) === topId`, **and**
  - `topOf(categoryId, tree) !== topId`, which is either no category (case B) or another top (case F).

  Sort by amount, largest cost first, then by description. A suggested category the tree does not know, or that does not fit (`categoryFits`), gives no warning (as `suggestion` in 0.9.1-5b). A suggestion that is a subcategory of `c` counts for `c`. An item without an occurrence in the month in view still warns: assignment is not per month.
- **Text**, one `pin-brow-warn` line per item under the existing warnings, at most **2** lines:
  - no category: "Huur valt in Wonen maar is niet toegewezen (€ 700 per maand)";
  - another category: "Huur valt in Wonen maar telt bij Overig (€ 700 per maand)".
  - The name is the top category's (`l.name`), the amount is `eur0(-item.amount)` per occurrence with its rhythm ("per maand", "per kwartaal", "per jaar": a yearly € 684 must not read as monthly, review finding 37; a short map in `budgetTotal.ts`, because `itemRhythm` is a sentence). (The second wording is **To confirm F** below.)
  - With more than 2 items, a third line "+ n meer" (n = the rest), with no button. The "Zonder categorie" card still lists every one, and stays the way to review a suggestion first: chip, then Toewijzen. Case B therefore shows in both places (the lead's call below).

  The text is built in `budgetTotal.ts`, next to `budgetWarnings` (one place for row warnings). The row renders it with the same `pin-brow-warn` paragraph. There is no second warning style.
- **"Toewijzen"**: a small button on the warning line. Its accessible name is "Toewijzen: Huur aan Wonen".
  - **The strip previews any confirmed expense item** (review finding 36; built so). `preview` stays an item id, but `previewed` is looked up in all the account's confirmed expense items (`editor.expenses`), not in `todo` (uncategorised only), and the move is `{ item, from: topOf(item.categoryId, tree), to: topOf(suggestion, tree) }` (`moveOf`): `from` is the item's **current** top (`null` when uncategorised, Overig's id in case F). The card's chip and the row's button share this one state, so only one preview is active at a time.
  - One tap: set `preview` to the item (the strip shows the move while the request runs), compute the effect once with that `impactOf`, then call `assign(item, category, effect)`. The category sent is **the suggested category itself** (a sub when the payments carry a sub), as 0.9.1-5b sends it.
  - The toast becomes "Huur telt nu bij Wonen · laagste maand <diffText>", e.g. "· laagste maand € 700 meer". Without an impact, the existing toast is kept; the card's own "Toewijzen" keeps the toast as it was.
  - **`assign` changes:** it takes the toast suffix as an optional argument. It clears `preview` in `finally` (`:426`), so success and failure alike drop the strip. Today the failure path (`:425`) leaves `preview` set; the builder moves `setPreview(null)` from `:422` into `finally`, which also changes 0.9.1-5b's failure behaviour (its chip un-presses after an error; the existing test of that case is rewritten). On success the reload drops the warning (the item is now in "Vast"); on failure the warning stays with the `errorMessage` toast.
  - Busy: while a request runs the row buttons are disabled, and the one of the item being saved has `aria-busy`, as the card's (`:645`).
- **Read-only viewers** (`editable` false): the warning line shows, with no button. **Offline** (editable, not online): the button shows **disabled** (`disabled={!can}`, the screen's convention, `:400`, `:640`), and the screen's existing offline notice explains it.
- **Unchanged:**
  - the engine, the loader, every server file and the wire;
  - the "Zonder categorie" card, `budgetWarnings`' two texts and order, the strip formula, the item form's hint.
- **Known limits (document in `analysis/concepts/budget.md` and `analysis/screens/planning.md`; the engine keeps them):**
  - **Unmatched payments (case D, no budget):** an item without counterparty or IBAN matches only by its exact amount, and a payment more than 7 days off matches nothing. Its payments then count as variable spending of their category, so the 6-month average already contains the cost, and the item is still expected on its date. The user sees a "Dagelijkse uitgaven (schatting)" about the cost/30 too high every day, and the row note "gemiddeld €…" includes the cost. No warning shows, because a suggestion needs matched payments.
  - **Assumed paid in the running month (case E):** an assigned item whose payment this month did not match counts in `recurring` and its payment also counts as "besteed". The user sees the row's bar full ("€ 705 besteed deze maand"), and no daily estimate for the rest of the running month. Later months are right.
  - **Quarterly and yearly items** lower only the extra of the month they fall in (0.9.1 decision).
  - **Assigned to a budgeted X, paid from an unbudgeted Y (the reverse of case F; lead decision, not built in 0.9.2):** the warning shows only on the row of the suggested category, and Y has no row. X's extra still shrinks by the item, so X's daily spending is planned too low. The user sees the item under X's "Vaste kosten" with the existing hint "Betalingen staan meestal in Y" (`:549`, visible only when the list is unfolded), and no warning on any row.

## To confirm before building
- **Confirm F:** case F's line reads "Huur valt in Wonen maar telt bij Overig (€ 700 per maand)"; only the "niet toegewezen" wording came from the user.
- **Confirm one tap:** "Toewijzen" on the row assigns at once with no preview step, while the "Zonder categorie" card keeps its two steps (chip → Toewijzen).

## Steps
1. **Sonnet**: `budgetTotal.ts`: `misplaced(...)` and the line text helper (e.g. `misplacedWarnings(items, topName, tree, byId): { item, text }[]` capped at 2, plus the "+ n meer" line). Add vitest cases to `budgetTotal.test.ts`.
2. **Sonnet**: `PlanningInstellenBudget.tsx`: under the row's `budgetWarnings` paragraphs, render the new lines with the existing `pin-brow-warn` class (in a `pin-brow-fix` wrapper with the button, `PlanningInstellen.css`). Add "Toewijzen", the strip lookup over all confirmed expense items with `from` = the item's current top, and `assign` with the toast suffix and `preview` cleared in `finally`, as in the rules. `BudgetEditor` gets `misplaced: (accountId, categoryId) => RecurringItem[]` next to `assigned`, and `expenses: (accountId) => RecurringItem[]` for the strip.
3. **Sonnet**: `PlanningInstellenBudget.test.tsx`: the cases below.
4. **Sonnet**: analysis docs: the warning and its one tap on the Budgetten screen (`analysis/screens/planning.md`); the four known limits above (`analysis/concepts/budget.md`).

## Tests
**`budgetTotal.test.ts`:**
- An unassigned Huur with suggestion Wonen warns on Wonen: "Huur valt in Wonen maar is niet toegewezen (€ 650 per maand)"; a yearly item reads "(€ 684 per jaar)".
- An item on Overig with suggestion Wonen warns on Wonen with the "telt bij Overig" text, and does not warn on Overig.
- A suggestion that is a subcategory of Wonen warns on Wonen.
- An item assigned to a sub of Wonen with suggestion Wonen does not warn.
- No warning for: an item without a suggestion (Familiale verzekering); a suggestion of an unknown category id; a saving item; an item of another account; an ignored item.
- Three misplaced items give 2 lines (largest first) and "+ 1 meer".

**`PlanningInstellenBudget.test.tsx`** (`NO_CATEGORY`, `withBudget(1, 73000, 0)`):
- The Wonen row shows the warning line and a "Toewijzen: Huur aan Wonen" button. Netflix and Spotify do not warn on Wonen; with no budget on Abonnementen there is no row for them.
- A tap sends `PATCH /api/planning/items/1 { categoryId: 1 }`, toasts "Huur telt nu bij Wonen · laagste maand …" (the diff from the fixture), reloads, and the warning is gone.
- While the PATCH is pending, the strip shows "Effect op de planning" with the assignment's diff (hand-derived from the fixture: € 2.600 meer in February).
- An item assigned to another top (fixture: Huur `categoryId` = Overig, whose budget of € 500 is below it, `suggestedCategoryId` 1) shows the "telt bij Overig" line. The strip's preview uses `from` = Overig: € 600 meer, where `from` = none would give € 2.600.
- A failed PATCH: error toast, the warning and its button stay, the strip goes back to "zoals nu", the card's chip is not pressed.
- Three misplaced items: two lines, the largest first, "+ 1 meer", two buttons.
- Read-only viewer: the line without the button. Offline: the button is disabled (the screen's convention), with the screen's offline notice.
- The two existing warnings keep their text and come first.
- A row without misplaced items renders exactly as before; the existing cases of "the two warnings" and "Zonder categorie" pass unchanged, except two that now see the row's own button or the dropped preview: the Krant preview (`Toewijzen: Krant` instead of `/^Toewijzen/`) and the refused-PATCH case (the preview is dropped on failure).

**Engine goldens, all byte-identical** (no Go file changes):
- `TestForecastDemo`, `TestForecastSpeed`, `TestProjectEdges` (`planning/forecast_test.go`);
- `TestWorld`, `TestWorldDayless`, `TestWorldTotal`, `TestBudgetOfZeroIsListed` (`planning/world_test.go`);
- `TestHistoryMonths` and the reference tests (`planning/reference_test.go`), `planning/contribution_test.go`, `TestSuggestCategories`, `TestSuggestCategoriesRules`, `TestSuggestCategoriesDemo` (`planning/suggest_test.go`);
- `server/planning_forecast_test.go`, `server/planning_alerts_golden_test.go` (`testdata/alerts_golden.txt`), `server/reports_budgets_golden_test.go` (`testdata/reports_budgets_golden.txt`);
- `receipt/receipt_test.go`, `notify` (`sharedmonth_test.go`, contribution trigger), `demo/planning_test.go`, the `ledger` report tests.

## Who builds it
- **Sonnet**: all steps. The lead runs the full gate and derives the demo numbers below.

## Done when
- The full gate is green and every engine golden above is byte-identical.
- **Demo walk-through** (today 2026-11-18, Bert, Planning instellen › Budgetten, Zichtrekening):
  - Huur is under "Zonder categorie" with suggestion Wonen, and **no** Wonen row exists (no budget on Wonen, `demo/planning.go:45-53`), so no warning shows yet.
  - Add a Wonen budget by hand ("Budget toevoegen" › Wonen; amount **lead derives**, e.g. the prefill or € 1.100). The Wonen row shows "Huur valt in Wonen maar is niet toegewezen (€ 1.005 per maand)" with "Toewijzen".
  - Tap it: the strip previews, the toast reads "Huur telt nu bij Wonen · laagste maand … meer" (diff **lead derives**), the warning goes, Huur moves into Wonen's "Vaste kosten (1)", and the row reads "Vast € 1.005 + Extra … = …" (**lead derives**).
  - On Planning, December's "Dagelijkse uitgaven (schatting)" for the Zichtrekening drops by the Huur amount spread over the month. Before and after values: **lead derives** from the engine, as in the reproduction (−23.54 → −0.96 per day for 730/700).
- Both themes, 375 px and desktop: the warning line wraps under the row without a horizontal scroll.

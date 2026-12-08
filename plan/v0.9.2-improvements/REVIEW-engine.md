# Review of the 0.9.2 plan: engine, server and release phases (independent, read-only, 30 Nov 2026)

Roadmap note (8 Dec 2026): receipts moved from 1.1 to [1.2](../v1.2-receipts/README.md). The receipt citations below use the new path; the historical findings are unchanged.

Read: `README.md`, `01-`, `02-`, `03-`, `06-` to `09-`, `13-`, checked against the code of HEAD `5abe139` (branch `v0.9.2-improvements`, = released 0.9.1) and the design canvas notes of the page "IMP: Categorieën beheren" (`noteCatBeheer`, `noteCatBeheerOpen`). The screen phases 04, 05, 10, 11, 12 are reviewed separately.

**Verdict.** The plan can be built after two changes and the user answers three questions. The budget sum of a merge turns a category that runs on its average into a small fixed budget (finding 1). The spike rule cannot cap anything with 5 months, and it caps at most one month in 6 (finding 2). The rest are wrong claims about the code that a builder would trip over: the rule guard, the 0022 migration test, the mapping and split guards, and the `capped` field.

## Findings, by severity

### Blockers (decide before 0.9.2-7 is built)

1. **The budget sum treats "no budget, use the average" as 0, so a merge or move can cut a category's plan to a fraction of its spending.** 07 Rules "Budget sum" and README decision 18 make `none` + amount = amount, and example E lets one side's rows "move" when the other side has none. But `none` is not zero. It means the category runs on its 6-month average (`BudgetFor` → `ok=false`, `planning/reference.go:105-116`; the engine then plans `avg[c]`, `forecast_project.go:587-591`; 0.9.1 known limit "A budget without amount … keeps the variable average"). Example: Huisdieren has a budget of € 40, and Boodschappen has no budget row with an average of € 300. After the merge, Boodschappen has a budget of € 40 from that month on. The forecast then plans € 40 a month while the merged history holds about € 340, so every month end, low, alert and shared-account `Need.Costs` (`:704`) drops by about € 300. The same happens the other way round: a source on its average next to a target with an amount loses the source's spending. Today's `UPDATE OR IGNORE` (`ledger/categories.go:534`) has the same flaw, but the plan sells it as "budgets added up". A second problem: the merge source may be archived (06), and its rows are then paused (06 `fcQueryBudgets … archived_at IS NULL`). Summing them silently brings a budget the user stopped back to life.
   **Change:** at a breakpoint where either side is `none`, make the result `none`. The merged category then runs on the average of the merged history, because transactions move with the merge. Only amount + amount adds up. Leave out the rows of an archived source. Have the dialog say "het budget van X vervalt, het gemiddelde geldt" when one side has no amount. Re-derive examples A, B, E and F (A: `(01, —)`, `(03, 34000)`; B: `(02, —)`, `(08, —)`, which is no rows at all; E: account 2 keeps no rows; F unchanged). Ask the user: this overrides README decision 18 as written.

### Important

2. **The hinge quartiles never cap anything at n = 5, and at most one month in a window of 6.** 03 Rule 1 sets `spikeMinMonths = 5`. With n = 5 the upper half is `v4, v5`, so `Q3 = (v4+v5)/2` contains the candidate itself. `v5 > Q3 + 1.5·(Q3−Q1)` reduces to `v5 < 6·Q1 − 5·v4 ≤ v4`, which can never hold. Example: `[100,100,100,100,900]` gives `Q3 = 500` and a fence of 1100, so the spike is not capped. With n = 6, `Q3 = v5`, so only `v6` can ever be a spike, and two spikes in a window lift Q3 and neither is capped (`[100,100,100,100,900,1000]`: fence 2100). The window is never longer than 6 (`fcHistory = 6`, `forecast_project.go:169`; `HistoryMonths`, `reference.go:73-90`). So the forecast and the reference can never say "2 uitschieters genegeerd". The "Odd n" case (capped 0) hides the n = 5 problem because nothing there could have been capped anyway.
   **Change:** either set `spikeMinMonths = 6` and write the limit down ("at most one spike per 6 months; two exceptional months are both kept"), or use leave-one-out: judge the largest value against the quartiles and median of the other n−1 values. That works from n = 5 and is easier to explain by hand. Add n = 5 and two-spike cases to `TestAverageCapped`. Plural texts can only come from the item rule, which is unlabelled.

3. **The rule guard cannot be limited to "a named category" as the plan says.** 06 Guards says that `applyInput` checks only the named id. It does not. `applyInput` ends with `return categoryExists(ctx, q, r.CategoryID)` on every create and PATCH, also when `in.CategoryID` is not set (`ledger/rules.go:313`). If `categoryExists` refuses archived ids, any edit of a paused rule fails, priority included, which contradicts 06 Tests ("a PATCH of only the priority of a paused rule … succeed[s]"). `PreviewRule` of a stored paused rule (`rules.go:436-446`) still runs `Plan` into the archived category.
   **Change:** keep `categoryExists` as it is. Add the archived check inside `if in.CategoryID.Set` (`rules.go:304`), in `PreviewRule` (`:442`) and in `ApplyRule` (`:457`). Add a guard case for a conditions-only PATCH of a paused rule.

4. **Two more guards would refuse rows the user did not change, and one could destroy saved mappings.**
   - (a) Splits: `SplitTransaction` re-sends every part, and each part goes through `categoryExists` (`ledger/categorise.go:329-333`). A split with one part in an archived category can then no longer be edited without moving that part.
   - (b) Import mappings: `PutMappings` checks every entry (`importcategories.go:190-195`). If the web re-saves a mapping that `Mappings` answered as "no saved choice", and "no saved choice" means `categoryId: null`, the PUT stores `NULL` = "leave uncategorised" (`saveMappings`, `:136-140`). The user's mapping is then lost for good, and restoring the category does not bring it back.
   - (c) `ReapplyCategories` (`importcategories.go:237-244`) applies saved mappings directly in SQL, so a mapping to an archived category is still applied. 06 lists only `:152`.

   **Change:** (a) allow a part whose category equals the stored part's category. (b) leave archived targets out of `Mappings` (omit the row, never `null`). (c) add `AND m.category_id NOT IN (SELECT id FROM categories WHERE archived_at IS NOT NULL)`. Add a test for each.

5. **Migration 0023 breaks an existing test, so "nothing existing changes" (06 Tests, "Moves") is false.** `TestMigration0022AddsTheItemCategoryWithoutTouchingRows` builds the old database from every file `< "0022"`, then migrates with the full set and requires `slices.Equal(applied, []int{22})` and a single `before-0022` backup (`db/item_category_migration_test.go:32, 67-71`). With 0023 present it gets `[22 23]`. Phase 06 says to use this test as the template for the new 0023 test. If 06 copies it, the 0023 test breaks again when 09 adds 0024.
   **Change:** in 06, change the 0022 test to the pattern of `notify_migration_test.go:33` (all files except the one under test) and write the 0023 and 0024 tests the same way. List the 0022 test under README "Goldens › Expected to change".

6. **The notice shows the actor's name to users who could not see it before.** 09 Privacy and README decision 22 say "no new disclosure". But the only list of users is admin-only: `GET /api/users` is the `admin` row, "403 otherwise" (`server/privacy_test.go:519`), and its names are an allowed exception for Bert only (`:401`). Account notices name an actor only to someone who shares or shared the account (`ledger/joins.go:125-129`). A category notice reaches every user (`users u, users a WHERE u.id <> a.id`), including users who share nothing and invited users who have not signed in yet (`password_hash` NULL, `0001_init.sql:17`). So it reveals that another user exists and what they are called.
   **Change:** store the actor's name, but show it at read time only when the viewer shares an account with the actor; otherwise show "Iemand". Add a probe in the privacy world where Derde (who shares no account with Bert) merges a category and Bert sees "Iemand". Or ask the user to accept the disclosure explicitly.

7. **Delete, archive and merge change other users' private data without saying so.**
   - Delete with a target now deletes every user's rules, private user rules included (07 Rules "Delete"; today they follow, `categories.go:527`).
   - Archive pauses other users' rules (06, `RulesFor`) and their budgets, also on accounts the actor cannot see.
   - The budget sum rewrites budgets on hidden accounts.

   The actor's dialog counts only the actor's own rules (`CategorieenEditors.tsx:528-529`). Archive sends no notice at all (09 Rules), even though it changes the partner's forecast and the required contributions on a shared account (`Need.Costs`).
   **Change:** have the delete and archive dialogs say "ook regels en budgetten van anderen" without numbers. Either send the notice for archive too, or write the limit down. Add these effects to `plan/v1.0-release/backend-security-review.md` D6 (`:232-240`, which still describes only "affect other users' categorization").

8. **The top-up line names the wrong date.** 02 Rule 3 gives the date of the deepest low ("laagste punt 12 jan"). The money has to be in the account before the balance first goes below zero (or below the buffer), and that can be weeks earlier: in the 02 sketch, December's low is already −€ 278. A user who reads "12 jan" tops up too late.
   **Change:** `topUp` also returns the first date the balance goes below the threshold. The text becomes "Aanvullen: € 397 vóór 3 dec om niet onder nul te komen · laagste punt 12 jan". Add a vitest case with two dips. The amount itself (cumulative, `max(0, −min)`) is correct.

9. **`capped` on the reference is ambiguous, and the Budgetten note would read the wrong number.** The Budgetten row's "gemiddeld €…" and the average warning come from `refWithAverage.Average`, which is `facts.Average(id)` for every source, budget included (`server/reports_budgets.go:18-23, 65-68`; `PlanningInstellenBudget.tsx:410, 453-458`). 03 Rule 4 puts `capped` on `RefCategory`, the result of `In()`, whose `Reference` is the budget when one applies. `RefCategory` is also what the receipt reads (`receipt/receipt.go:184-193`).
   **Change:** store the capped count per category next to `average` in `BudgetReference`. Put `capped` (omitempty) on `refWithAverage` (it describes `Average`), and on `RefCategory` only when `Source == "average"`. Note that `refWithAverage{…}` is a positional literal (`:67`). Also name the "Vaste kosten zonder budget" lines (`:698-701`, the forecast `average`) in Rule 6a.

10. **Hook 2 (the "gemiddelde" amount of an item) has no test and no golden that reaches it.** Every demo item is `'fixed'` (`demo/planning.go:66`). The only `average` item in the fixtures is W1's Gym, with 2 history months (`planning/world_test.go:102`). 03's new tests cover hook 1 (engine) and hook 3 (reference) only. The lead's script "over every fixture's monthly series" does not cover the series of an item's rows either.
   **Change:** add an engine test: an average item with 6 matched rows, one of them a spike, whose occurrences take the capped mean with the sign kept. Add a case with 4 rows (unchanged). Extend the lead's script to item row series.

### Nits

11. 13 Rule 2 documents "the `409` name clash answer". 06 and 07 keep a `400` (`unique`, `categories.go:233-235`; 07 "the server keeps refusing a clash"). Change it to `400`. 13 Rules 1 and 8 still say "the notice's migration if phase 9 adds one". 09 adds 0024, so drop the "if".
12. 01, the "telt bij Overig" preview: `previewed` is looked up in `todo`, which holds uncategorised items only, and the strip's `from` is hard-coded to `null` (`PlanningInstellenBudget.tsx:396-398`). Case F needs its own preview state. `assign`'s failure path does not clear `preview` (`:422`), although 01 says it does. 01 Rules say offline shows "no button", 01 Tests say "disabled": pick one.
13. 01 covers only the suggested category's row. The reverse case is silent: an item assigned to budgeted X whose payments say Y, where Y has no budget. X's extra still shrinks by the item, so X's variable spending is planned too low, and no warning shows. Add it to the known limits or warn on X's row too.
14. 03's first worked case: the uncapped average of `[100×5, 900]` is 1400/6 = **233,33**, not 266,67.
15. Capping lowers an average of costs, which is the less prudent direction: `Need.Costs` and the contributions drop with it (`forecast_project.go:704`). The user asked for this. Say it in the CHANGELOG and in `concepts/forecast.md`.
16. The reason given in README build order and 06 "Depends on" is wrong: 06 does not edit `budget_reference.go`, and 03 does not edit `forecast_load.go`. The only shared file is `planning/forecast_test.go`. Either keep the order with the right reason or let 06 start in wave 1.
17. `loadCategory.children` counts archived subcategories (`categories.go:198`). A top whose only subs are archived gets "Verplaats eerst de subcategorieën" (`:391-393`) or the main-with-subs merge rule, about subs the user cannot see. Name archived subs in the message, or decide.
18. Restore by timestamp: a sub archived on its own in the same second as its top is restored together with the top. Store `archived_at` with sub-second precision, or restore by `parent_id` plus the timestamp.
19. 09: Start keys alerts by `'notice' + a.noticeId` (`Start.tsx:141`), so account notice 3 and category notice 3 collide. Key by type too.
20. After 07 is merged and before wave 3 ships, the old delete dialog still says "Die kiezen voortaan <target>" (`CategorieenEditors.tsx:528-529`), while rules are now deleted. Either change that one string in 07 step 4, or keep `DELETE ?moveTo=<id>` with today's meaning until 0.9.2-11.
21. Archive has two side effects that are not written down: an archived top's budget also leaves the past months of Overzicht's reference (one `LoadBudgets`, `budget_reference.go:48`), and an item of an archived top counts in no budget yet is not listed under "Zonder categorie" (`budgetTotal.ts:27-29` tests `categoryId == null`). Document both, or list such items there.
22. 13 does not reach 1.0:
    - 1.0-1 export (`v1.0-release/01-export.md:18`) needs the `archived` flag and a decision on `category_notices`.
    - The `0010_category_tint.sql:8` shortcut ("table rebuild in 1.0-3") is in no 1.0 file; any rebuild must now also carry `archived_at` and the partial index.
    - Add these notes next to the receipt ones (now 1.2).
23. The design's open questions 1 (reports after a move) and 2 (items of a deleted category: "geen categorie plus a warning, or follow") were answered by the lead (decision 19), not by the user, and the "plus a warning" option was dropped. List them with the "to confirm" items:
    - 01: two "Lead to confirm" points;
    - 07: the mappings on delete;
    - 09: the actor's name.

## Faithfulness to the user's requests
- (1) The engine is unchanged; the warning plus one-tap assign is the chosen answer. The reproduction arithmetic holds: Need 730 + 700 = 1 430 unassigned, 30 + 700 assigned (`forecast_project.go:704-711`). Case F is on the wire: `SuggestCategories` counts variable parts of matched rows whatever the item's category is (`suggest.go:26`; `getPlanningItems`, `server/planning.go:56-74`).
- (3) Low, high and top-up are built as asked; see 8 for the date.
- (4) Server only, no migration, as chosen; see 2, 9 and 10.
- (5) Every item of `noteCatBeheer` has a phase:
  - archive, move, copy, merge, delete with a target, order, rules on the detail, own counts, the notice;
  - "copy … and budget" was changed by the lead to "no budget" (decision 18; correctly flagged);
  - "merge adds the budgets up" needs finding 1.
- Vorderingen and the Throw Deck are correctly out.

## Migrations
- 0023 is valid SQLite. It adds a nullable column (no rebuild, so the cascade warning of `0010:1-8` does not apply), runs `DROP INDEX` / `CREATE UNIQUE INDEX … (COALESCE(parent_id, 0), name COLLATE NOCASE) WHERE archived_at IS NULL` (a partial expression index), and runs inside the migration transaction (`db.go:170`).
- A 0.9.1 database cannot hold a duplicate, because the old index was the same constraint without `WHERE`.
- No write to `categories` depends on the index for an `ON CONFLICT` (grep: the inserts in `categories.go:348`, `categorise/categorise.go:76` and `demo/demo.go:185` only rely on `unique()`).
- The backup is named after the first pending version (`db.go:147`), so with both migrations pending it is `before-0023`.
- 0024 is an additive table. The foreign keys are as stated, and `RemoveUser` deletes `users` (`lifecycle.go:283`), so the cascade holds. See 5 for the tests.

## Golden claims
Verified that every test named in README "Goldens" and in 01, 03, 06 and 07 exists (grep `func Test…`), except `TestAverageCapped`, which is new.
- **01 holds:** no Go file changes.
- **02 holds:** no test compares a whole `Month`. `forecast_test.go:201` formats `Low` only, and `server/planning_forecast_test.go:23` decodes into its own struct, so adding `high` moves nothing.
- **03 holds only for fixtures without a capped month:**
  - `fcBudgets` and `fcAverages` print plan, spent, rest and source only;
  - `planBudget` is a struct conversion, so adding `Capped` to both structs compiles;
  - `capped` with omitempty leaves `reports_budgets_golden.txt` unchanged when no month is capped;
  - the demo's Vrije tijd series is checked by hand: fence 131,5, nothing capped. (The average of the listed whole euros is 40,33; the 40,28 comes from cents.)
- **06 does not hold as stated:** see 5.
- **07** rewrites `TestRemoveCategory`, `TestCategorySaving` (`ledger/categories_test.go:98-105`, not listed under that name in the README), `TestItemCategoryLifecycle` and `TestBudgets` (`ledger/planning_test.go:344`, not listed in the README).

NOT verified:
- the demo's other averages (Vervoer 12900, Overig 900, Boodschappen 26821, Overig 6247) against the spike rule (needs the seed's monthly series);
- the fixtures behind `reports_budgets_golden.txt` and `receipt/week_golden_test.go`;
- the lead-derived demo numbers of 01 and 02.

## Citations checked (HEAD)
`forecast_project.go:44, 84-93, 169, 218-223, 382-405, 410-418, 540-549, 587-589, 674-676, 703-727`; `forecast_load.go:28-46`; `reference.go:47-116`; `budget_reference.go:41-106`; `suggest.go:3-48`; `server/planning.go:38-77`; `server/planning_forecast.go:35-44, 57, 92, 216-224`; `server/reports_budgets.go:14-74`; `ledger/categories.go:40-52, 111-152, 195-236, 348-350, 365-459, 464-469, 484-553`; `ledger/planning.go:170-200, 487-571`; `ledger/categorise.go:83-92, 124, 330`; `ledger/rules.go:22, 304-313, 436-446, 457-479, 488`; `ledger/importcategories.go:95, 136-152, 192, 212-244`; `ledger/backfill.go:85, 140-200`; `ledger/suggestions.go:36-40`; `ledger/alerts.go:10-23, 53, 137, 143`; `ledger/joins.go:125-210`; `ledger/lifecycle.go:270-289`; `categorise/rules.go:170-198`; `categorise/manual.go:18`; `auth/auth.go:44-66`; `server/categories.go:61-82`; `server/server.go:191, 222-225, 230`; `server/signin.go:120-124`; `server/privacy_test.go:62-74, 397-402, 519, 707, 1000-1011, 1240`; `db/db.go:46, 147, 170`; `db/*_migration_test.go`; `0001_init.sql:14-27, 161-170, 249`; `0010:1-8`; `0013:14`; `0017_planning.sql:34-40`; `docs/api.md:365`; `web/src/lib/budgetTotal.ts:1-53`; `planningImpact.ts:27-72`; `planningItems.ts:45, 64`; `planning.ts:27, 55, 101, 130`; `PlanningInstellenBudget.tsx:80-90, 325-330, 365-430, 453-458, 698-701`; `PlanningItemForm.tsx:178-183`; `StartForecast.tsx:33, 49, 88, 116`; `Start.tsx:102-141`; `Transacties.tsx:231`; `CategorieenEditors.tsx:528-529`; `plan/v1.2-receipts/04…:27`, `05…:17`; `v1.0-release/frontend-reuse-kokonut-review.md:335`; `docs/third-party-ui.md:41`. All are accurate to within a few lines; the exceptions are the claims in findings 3, 4, 5 and 16.

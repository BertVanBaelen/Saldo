# Review of the 0.9.2 screen phases (independent, read-only, 1 Dec 2026)

Scope: `04`, `05`, `10`, `11`, `12`, README decisions 16 to 22 and the build order, the web steps of `01` and `02`. Read against the code of the branch (HEAD `5abe139`), the five design boards (artifact `229ab1bc…`, saved copies of `Categorie-Optie-B`, `Desktop-Categorie-Kiezen`, `Categorie-Beheer`, `Categorie-Beheer-2`, `Desktop-Categorieen`) and the Rules of `06` to `09`. React Aria claims were checked in `web/node_modules` (react-aria-components 1.22.1). Engine and server phases are the other reviewer's.

## Verdict
No blocker. The screens deliver the boards' behaviour and the deviations are mostly stated as decisions (16, 18, 20, 21). Eighteen findings are **important**, because a builder who follows the text will hit them: four are builder traps in the picker (1, 3, 4, 7), two are gaps between phases (5: archived ids reach chips and pills; 16: "gepauzeerd" is promised by `06` and built by nobody), two are numbers or words that mislead the user on a destructive screen (25, 30), and 6, 8, 18 are process. Fix 1 to 8 before the picker builders start. Counts: 0 blocker, 18 important, 22 nit.

Claims that checked out (no action): the call sites `TransactieDetail.tsx:356/550`, `PlanningItemForm.tsx:250`, the existing `Sheet`, `Select`, `useSheetClose`, `data-autofocus` and focus-return behaviour (`Sheet.tsx:32-34, 78, 85-89, 115`), `groupTree` (`lib/categories.ts:42`), `categoryFits` (`lib/planningItems.ts`), `api.suggestions`, the missing `api.suggestions` fetch in Transacties (`Transacties.tsx:373-384`), the guarded `localStorage` precedent (`AppContext.tsx:64-68`), the `409` absence in `06`/`07`, `Categorieen.test.tsx` group ranges, the `TreeCategory.count` being direct (tops are summed on the client, `Categorieen.tsx:~297`), the `GlobalDOMAttributes` note that keyboard events are not forwarded (`@react-types/shared/src/dom.d.ts:319`), the fold table (`categorise/rules.go:139-172`), the server's order for suggestions (`docs/api.md` "confidence desc"), the vocabulary `Zonder categorie` / `Niet gecategoriseerd`.

---

## A. 04 and 05 (the picker): findings

### 1. important. The wrapper `keydown` for ArrowLeft/ArrowRight double-steps the vertical tabs. `04:37`
Plan: "The vertical list also answers ArrowLeft and ArrowRight … a `keydown` handler on a wrapper … the builder checks it."
Evidence: `react-aria/dist/private/tabs/TabsKeyboardDelegate.mjs:14-26`: `getKeyLeftOf`/`getKeyRightOf` "follow the locale's text direction regardless of orientation" and wrap; `getKeyAbove`/`getKeyBelow` are `null` only in the horizontal list (`:42, :46`). `useSelectableCollection.mjs:126-147` handles Left/Right whenever the delegate answers. So in 1.22.1 all four arrows already work in the vertical list; a wrapper handler runs after React Aria's and moves a second step (two tabs per press). It is also true that `TabList` cannot take `onKeyDown` (`dom.d.ts:319`), but nothing is needed.
Change: delete the wrapper rule. Test: vertical = ArrowUp/Down/Left/Right each move exactly one tab and wrap; horizontal = Left/Right one tab, Up/Down do nothing (no preventDefault); Home/End. Say in 04 that the board's `tabKey` (`Desktop-Categorie-Kiezen.dc.html`, model) is what React Aria already does.

### 2. nit. The test "each tab's `aria-controls` is the panel's `id`" fails. `04:56`
Evidence: `useTab.mjs:58`: `'aria-controls': isSelected ? tabPanelId : undefined`; React Aria mounts only the selected panel.
Change: "the selected tab's `aria-controls` is the panel's `id`; the others have none".

### 3. important. The panel header sits inside the `TabPanel`: the arrow buttons lose focus and the live region is replaced. `04:39`
Plan: one `TabPanel` per top, its header (name, "N subcategorieën" in an `aria-live="polite"` span, "Vorige/Volgende hoofdcategorie") inside it.
Evidence: React Aria renders only the selected panel, so pressing "Volgende" unmounts the panel that holds the focused button: focus falls to `<body>` inside an `aria-modal` Sheet (`Sheet.tsx` traps Tab only when `activeElement` is the first or last item, `:90-101`). A live region that is itself inserted with the new content is not reliably announced. 05's check list ("the tab change is spoken", `05:82`) cannot pass.
Change: render the header (with the two buttons and a persistent `role="status"` that is updated) outside the `TabPanel`, once above it; the `TabPanel` holds only the tile grid (and the swipe handlers). Add the test: focus stays on "Volgende" after a press, the status text changes. If the builder prefers one header per panel, it must refocus by `data-key` the way the old picker did (`CategoryPicker.tsx:43-48`).

### 4. important. `defaultOpen` makes the drawer a Sheet that registers below its parent Sheet. `05:36, 05:53`
Plan: `CategoryField defaultOpen={pickCategory === true}` opens the drawer in the same commit as the item sheet ("Kies…" of Budgetten › Zonder categorie, `PlanningInstellenBudget.tsx:728 pickCategory={form.pick}`, `PlanningItemForm.tsx:222`).
Evidence: `Sheet.tsx:75-117` does `open.push(token)` and the first-focus move in a layout effect. The drawer's `Sheet` is a React descendant of the item `Sheet`, so its layout effect runs first: the stack becomes `[drawer, item]`, the item sheet is "top" (it answers Escape, Tab and the backdrop, `:44, :84`), and its own effect then focuses its first field (`:78`), stealing focus from the drawer. Escape would close the item sheet and not the drawer.
Change: `CategoryField` starts closed and applies `defaultOpen` in a `useEffect` (runs after the parents' layout effects). Test: with `defaultOpen`, Escape closes only the drawer and `document.activeElement` is the drawer's `data-autofocus` element. The same applies to any future caller (the Throw Deck) that mounts the drawer open: put it in `CategoryDrawer`'s contract.

### 5. important. Archived ids reach the chips and pills: 04 "does not know the flag". `04:36, 04:46, 05:36`
Evidence: the tree keeps listing archived categories (`06:33`). 04 filters chip ids to "exist in the tree, pass `only`, are of the kind in view" and 05 filters pills to "not current, in the tree, pass `only`". An archived id passes all of these: `recents` in `localStorage` (a category archived after it was picked), `suggestedCategoryId` of an item (`06` filters only `GET /api/suggestions`, not the item list), and `categoryOrigin === 'suggestion'`. The transaction detail passes no `only` at all (`05:51`). Tapping such a chip sends a pick that the server refuses ("Die categorie is gearchiveerd.").
Change: one rule, no second filter: a chip or pill is shown only when its id is among the categories the panel itself offers (the result of `groupTree(only ? tree.filter(only) : tree)`, which `06` step 4 makes skip archived). Test in `04`: a recent and a suggestion pointing at an archived category show no chip; same in `CategoryField`.

### 6. important. The boards are not in the repo and the plan cites their line numbers. `04:20`, `10:23`, `11:24`, `12:24`
Evidence: `04:20` "they are not in the repo"; 04, 10, 11, 12 cite `Categorie-Optie-B.dc.html:289-394`, `:127-191` and describe board texts ("Voorgesteld en recent", menu notes, the clash copy). The artifact is mutable and a Sonnet builder may not have the Artifact tool. The menu entry notes, the delete option sublabels and the budget line are specified only in the boards.
Change: save the five `.dc.html` files (or a text extract of every visible string and state) under `plan/v0.9.2-improvements/design/` and cite those paths; list the menu entry notes in `11` (see 28).

### 7. important. Budget mode has no tab, so `initial` and `data-autofocus` have no target. `04:38, 04:39, 04:41, 05:54`
Evidence: 04 defines `initial` as "the category whose tab opens" and puts `data-autofocus` on "the current tile, else the selected tab". In budget mode there are no tabs and no `value`. `05:54` expects "the drawer focuses the tile of `initial`" ("Vaste kosten zonder budget", today `PlanningInstellenBudget.tsx:372-386, :602-603`). Without a target `Sheet.tsx:78` falls back to the first focusable: the "Sluiten" button or the search box (soft keyboard on the phone).
Change: in budget mode `data-autofocus` goes on the tile of `initial`, else the first tile. Add a test in 04 and in `05:76`.

### 8. important. 0.9.2-5 is too big for one Sonnet agent (the 0.9.1 review, finding 9, said the same of 0.9.1-5). `05:60-67`
Scope: two components (one with a placed popover), recents, `fold`/`suggestionFor`, three pages, 40+ tests rewritten, five docs. 04 and 05 ship together anyway, so splitting costs nothing.
Change: 05a = `recentCategories`, `fold`/`suggestionFor`, `CategoryDrawer`, `CategoryField` and their tests (no call sites; `tsc` green); 05b = the four call sites, the `Transacties` suggestions fetch, the three test rewrites, docs. The lead gates 04+05a+05b once.

### 9. nit. Kind switch: the app's `SegmentedControl` is a radio group in another look than the board. `04:34`, `10:29`
Evidence: `ui/SegmentedControl.tsx` is a React Aria `ToggleButtonGroup` single selection: roles are `radio` (`PlanningTerugkerend.test.tsx:82` uses `getByRole('radio')`), selected = surface + shadow. The board's "Soort" and the segments of the list are `aria-pressed` buttons with an inverted pill (`seg()`: `--text` on `--bg`). 04 says `SegmentedControl`; 10 says segments with `aria-pressed`.
Change: decide once: use `SegmentedControl` everywhere (radios, app look, then 10's tests use `radio`) or build one `aria-pressed` pill. Say which.

### 10. nit. Two visible board items are not in the rules. `04:35`
Board: `placeholder="Zoek een categorie"` on the input and a visible "Resultaten" heading above the result list (`Categorie-Optie-B.dc.html:140, :150`). 04 has only the hidden label and a hidden status. Add both (the placeholder is what a sighted user sees).

### 11. nit. Do not copy the nearby `Popover` of Transacties. `05:34`
Evidence: `Transacties.tsx:247-283` closes on a `document` `keydown` Escape without `stopPropagation`; inside a Sheet that closes both. 05 says "as `Select.tsx:97`" (React `onKeyDown` on the element, `stopPropagation`), which is right and only works while focus is inside the popover. Add a sentence: the Escape handler is a React `onKeyDown` on the popover element, never a `document` listener; test with an open item Sheet (already in `05:73`).

### 12. nit. `fold` whitespace differs from Go's. `05:46`
`strings.Fields` splits on `unicode.IsSpace` (includes U+0085, not U+FEFF); JS `\s` is the reverse. Rare; a miss means no pill. Add U+0085 and U+FEFF to the leftovers and test `fold` against the four cases of `categorise_test.go:97-108` plus one NBSP.

### 13. nit. Behaviour when a pick is refused, and recents without storage. `05:32, 05:40`
`CategoryDrawer` closes after every `onPick`, also when `disabled` (offline toast, `TransactieDetail.tsx:218-224`): the user loses their place for nothing. Keep it open when `disabled`. With storage blocked, `useRecentCategories` should still keep the list in memory for the session (a module-level array) so "the next open shows the pick under recent" holds; today the second drawer instance re-reads `[]`.

### 14. nit. Test gaps in 04 and 05, and a contradictory Files line. `04:13 vs 04:49`, `05:69-76`
04's Files lists `lib/emoji.ts (export one helper)` but step 1 says it is untouched and no `plain` is exported (`emoji.ts:316` is private); drop it from 04's Files. Missing in 05: a test for `defaultOpen` (4), for the resize while open (`05:34` promises it), for the chip/pill filter (5), for focus after "Volgende" (3), for budget mode autofocus (7). 04:46 should also say what `value` of an archived category does to the opening tab (falls back to the first top).

---

## B. 10, 11, 12 (Categorieën)

### 15. important. 10 names the wrong selectors and omits files. `10:13, 10:36`
Evidence: `PlanningBudget.tsx:170` and `PlanningInstellen.tsx:196` fetch the tree only for names and for `useBudgetEditor`. The one list that offers categories is `addable` in `PlanningInstellenBudget.tsx:318-328` (`tree.filter(c => c.parentId === null && c.type === 'expense' && !c.saving …)`), which `05:54` turns into the drawer's `only`. A builder following 10 filters nothing there and "Budget toevoegen" can offer an archived top; the server then answers "Een gearchiveerde categorie heeft geen budget." (`06:35`). 10's Files lack `PlanningInstellenBudget.tsx`, `PlanningItemForm.tsx`, `TransactieDetail.tsx`, `Transacties.tsx` (stale-pick reload), although step 3 touches them. README `:36` ("three phases edit `PlanningInstellenBudget.tsx`") becomes four.
Change: name `addable` (add `!c.archived` there, or `selectable`), drop `PlanningBudget`/`PlanningInstellen`, complete the Files list, update README `:36`.

### 16. important. "gepauzeerd" is promised by 06 and built by nobody; the rule editor cannot show a rule of an archived category. `06:36`, `10:36`, `CategorieenEditors.tsx:975`
Evidence: `06:36`: "`GET /api/rules` still lists them (the web shows 'gepauzeerd' from the tree)". Grep of 10/11/12: no "gepauzeerd". The rule editor's Select is built from the whole tree (`CategorieenEditors.tsx:970-982`); 10 filters it with `selectable`, so a rule pointing at an archived category shows "Kies een categorie" and a save has no value; `ApplyRule` answers "Die categorie is gearchiveerd. Zet haar terug om de regel toe te passen." (`06:35`) with no screen for it.
Change: in 10: the Regels tab row (and `RuleView`/`RuleEditor` header) gets a "gepauzeerd" chip when its category is archived; the rule editor keeps the rule's current archived category as a disabled-looking option labelled "<naam> (gearchiveerd)"; the apply refusal is shown as the existing form error. Tests for each.

### 17. important. How the ⋯ menu hands over to a dialog is unspecified; stacking Sheets steals focus. `10:32, 11:38`
Evidence: `Sheet.tsx` closes asynchronously (`CLOSE_MS` 300) and its cleanup does `before.focus()` (`:115`); if the dialog Sheet opens while the menu Sheet is still leaving, the cleanup moves focus behind the modal dialog. The page's existing pattern avoids it: one `Ed` state machine and one Sheet whose content is swapped (`Categorieen.tsx:27-31, :195-207, :774-779`). 10 and 11 say "Sheet" for the menu and "Sheet" for each dialog, without a state design; three phases then edit `Ed`, `editor()` and `body` of the same file.
Also `10:32` says the board shows a popover on desktop ("known deviation"). It does not: `Desktop-Categorieen.dc.html:158-159` is a centred modal, 480 px, `aria-modal`; the model comment says "popover" but the markup is not. So there is no deviation to state.
Change: in 10, define the state once: extend `Ed` with `menu`, then the dialog kinds that 11 adds (`move`, `copy`, `demote`, `merge`, `delete`, `clash`), shown through the existing `open()`/`close()` (one Sheet on the phone, the side panel or a centred Sheet on desktop, as decided), focus keys `menu-<id>`. Remove the "known deviation" sentence.

### 18. important. 0.9.2-10 is too big for one agent. `10:41-44`
List, search, segments, menu, Volgorde with the order route, the suggested strip, the archived list with restore, the selector filters, the stale-pick handling, and a rewrite of two test groups. Change: 10a = list, search, segments, menu skeleton, Volgorde, archived list; 10b = the strip, the selectors (15, 16), the stale-pick reload, tests. 11 and 12 are sequential on the same files, so no extra conflict.

### 19. nit. Volgorde details. `10:33`
(a) After a move the keyed row is reordered in the DOM and the focused button can blur; the Regels code re-focuses with `focusKey` (`Categorieen.tsx:397-401`) and its test asserts it (`Categorieen.test.tsx:480`). 10 says "announce … as the rules do"; add focus retention and the same test. (b) "Dragging … known limit, README": README Known limits (`:85-93`) do not list it; add it. The board's caption (`Categorie-Beheer-2.dc.html:242`) says "dragging on the grip works too. The order is the order in the picker and in reports"; the picker follows the tree order, reports do not (they sort by amount); say so in 10 so nobody tests it.

### 20. nit. Archived rows and the archived value. `10:35, 10:36`
(a) The archived rows offer only "Terugzetten" (as the board), but `06:38` and `07` allow merging or deleting an archived category as clean-up: the UI never offers it, so archived rows accumulate. One line: decide (add ⋯ with Samenvoegen and Verwijderen on archived rows) or state it as a known limit. (b) "Gearchiveerd · kies een andere" for an item whose category is archived is put in `PlanningItemForm`, but 05 replaces that row by `CategoryField`: build it into the field (second line when the value is archived), so the transaction detail gets it too.

### 21. nit. Tests that move are listed twice or not at all. `10:47`, `11:47`, `12:41`
10 rewrites the whole "Categorieën" group (`Categorieen.test.tsx:114-320`); 11 rewrites `:139-264`, `:266`, `:293`, all inside it. The "Telt als gespaard" group (`:321-392`) opens the editor by tapping a row and `:354` asserts "sends none when the category moves", which is the Plaats select that 11 removes; neither list names it, and 12 names only the "Categorieën" group. Change: one table per phase: test, what it does after this phase.

### 22. nit. 10, 11 and 12 have no Look rule and no lead check list. `10-12`, `Categorie-Beheer.dc.html`
04/05 state tokens, 375 px, dark, reduced motion and 44 px targets and give the lead a check list (`05:78-88`). 10-12 do not. The board's list controls are below the app's 44 px rule: up/down 36×40, "Regel" 36, "Negeren" 36, "Terugzetten" 38, clear 36, the chevron 32 wide. Add a Look bullet (44 px, tokens, 375 px, dark, `prefers-reduced-motion`) and a short lead walk-through per phase.

### 23. nit. Labels and plurals. `10:30, 10:34`
The existing top row says "N subcategorieën" via `plural(k, 'subcategorie', 'subcategorieën')` (`Categorieen.tsx:~300`); the plan writes "N sub". Use `plural()` (`lib/categories.ts:100`) for "1 regel" / "K regels" and the full word. The existing add buttons say "Categorie toevoegen" (`Categorieen.tsx:236, :357`); the board says "+ Hoofdcategorie": keep the app's label or decide to change both buttons (the tests at `:139` click the old name).

### 24. important. The delete default and the option wording change without a decision. `11:33`
Evidence: today a subcategory defaults to its parent (`CategorieenEditors.tsx:517`, `useState<'parent'|'other'|'none'>`; test `Categorieen.test.tsx:406` "moves a subcategory's transactions to its parent by default") and offers "Naar <hoofdcategorie>" as one tap; "Niet gecategoriseerd" with "Ze komen bij Te categoriseren in Transacties" (`:586`). 11 makes `none` the default and drops the parent radio; the label is "Naar Te categoriseren (aanbevolen)". README decision 19 does not mention it. The board's sublabel is "Ze komen terug in Categoriseren, met een voorstel waar dat kan": "Categoriseren" is the Throw Deck, out of scope, so a builder copying the board writes a page that does not exist.
Change: add to decision 19 "default `Niet gecategoriseerd`, the parent is a tile in the picker"; keep the app's words "Niet gecategoriseerd" and the sublabel of `:586` (or write "Te categoriseren" in both); never mention "Categoriseren".

### 25. important. "K regels" understates what a merge or delete does to rules. `11:28, 11:32, 11:33` against `07:29, 07:33`
Evidence: 11 counts "K regels" from `api.rules` (the rules the viewer can see). The server moves, on merge, and deletes, on delete, the rules of every user, private user rules included (`07:29` "rules (every user's, private ones too)"). On a destructive confirm the dialog says "K regels worden verwijderd" and the other user loses a rule the viewer could not count. The existing editor words it as the viewer's own ("Je 1 regel kiest …", `CategorieenEditors.tsx:~540`).
Change: "Jouw K regels …" and the constant line "Regels van anderen gaan ook mee." (merge) / "worden ook verwijderd." (delete), next to "Transacties op rekeningen die je niet ziet, gaan ook mee." Leaks nothing.

### 26. important. The clash dialog has no wording for promote and restore. `11:34`
The title is "<doel> heeft al <naam>". For "Maak hoofdcategorie" the target is the top level and for "Terugzetten" it is the former place; there is no `<doel>`. Also the options' sublabels are given only for the move/copy case ("Eén <naam> onder <doel>", "Twee aparte subcategorieën…"). Write the three variants: promote ("Er is al een hoofdcategorie ‘X’"), restore, demote, and the sublabels for each (a top-level merge says "Eén ‘X’ in de hoofdcategorieën"). Also say that `Samenvoegen` is hidden for a promote when the same-named top is of the other type (the clash is on the top level whatever the type, `11:34`; the server refuses merging types, `07:29`).

### 27. nit. Toast and undo plumbing. `11:36`
`toast()` is a single slot (`AppContext.tsx:115-120`); `CatEditor` itself toasts `saved.name + ' opgeslagen'` (`CategorieenEditors.tsx:~303`), and the page then reloads and may toast again. The undo toast must be the last toast of the action and `CatEditor`'s own toast must be replaced, not followed. Say so, and that the undo `run` re-reads nothing: it sends the inverse and then reloads.

### 28. nit. Menu notes and focus after an action. `11:26-30, 11:38`
(a) The notes under the menu entries are board text: Verplaats "Knippen: transacties, regels en budget gaan mee", Kopieer "… dezelfde naam, emoji en budget" (`Categorie-Beheer.dc.html`, menu `acts`). The Kopieer note contradicts decision 18 (a copy has no budget). Write all notes in 11. (b) "Focus returns to the ⋯ button" holds for Annuleren only; after move, merge, archive, delete the row may be gone. Specify the target (the neighbour row, or the tab) as `DelEditor`'s `done(..., 'cat-' + next)` does (`Categorieen.tsx:~705`).

### 29. nit. `planningBudgets` scope, and the split refusal. `11:31, 11:33`
`api.planningBudgets(scope)` takes the app scope (`api.ts:232`); with "Persoonlijk" selected the dialog's sum would miss shared budgets. Call it with `'alles'`, and say so. The split refusal is recognised by its text; define the string once (like `SAVING_REFUSED`, `CategorieenEditors.tsx:44`) next to the server's text, and test the exact string.

### 30. important. "Gemiddeld" in the detail is a fourth average without the spike cap. `12:28`
Evidence: IMP-3 is the user's request that averages ignore spikes (README `:12, :63`); the forecast, the "gemiddelde" item amount and Overzicht's reference all cap. 12 computes its own plain mean over six months with `reportMonths`. The same category then reads "gemiddeld € 61" on Budgetten (capped, `reference` in `PlanningInstellenBudget.tsx:~380` from `api.reportBudgets({average: true})`) and "Gemiddeld € 72" in the detail. README Known limits do not list it.
Change: reuse `api.reportBudgets({ scope: 'alles', from, to, average: true })` (full amount, capped, with `capped`) for the tile and show the spike note as on Budgetten; or label it and add it to Known limits. Prefer reuse (one call, no new arithmetic, no `firstMonth` logic).

### 31. important. The scope of the detail's numbers is not stated. `12:28, 12:30, 12:31`
`reportMonths`, `planningBudgets` and `transactions` take a scope; the tree `count` is over every account. With the app on "Persoonlijk" the tiles would mix scopes ("Deze maand" persoonlijk, "Transacties" alles). Say: `scope: 'alles'` for all (as the tree count), budgets per group from `alles`, and add a test with the scope set to persoonlijk.

### 32. important. "Recente transacties … each a link" has no target. `12:31`
Evidence: no route per transaction (`App.tsx:36-90`); the rows of Transacties are buttons that set `sel` (`Transacties.tsx:464-474`). Change: plain rows plus one link "Alle transacties" to `/transacties?categorie=<id>` (the param `drillQuery` reads, `Transacties.tsx:365`; check it for an income id and a sub id, the filter list has only expense tops, `:230`), or drop the link. Add the test for the target.

### 33. nit. Desktop default panel and header text. `12:27`
`defaultEd()` (`Categorieen.tsx:137-142`) returns the editor of the first top; 12 must say that without `?categorie` the desktop panel shows the detail of `selCat` or the first top. The header sentence ("Subcategorie van X" / "Hoofdcategorie · N subcategorieën") and the sub's link "Naar <hoofdcategorie>" are in "What exists" (`12:24`) but not in Rules. Also say that the phone's "Back keeps the expansion" needs the expanded set to live in `Categorieen` (the list unmounts) or the list to stay mounted hidden.

### 34. nit. `api.rules(applied)` clashes with the existing signature. `12:30`, `08:35`
`api.rules` is `(signal?)` (`api.ts:307`) and is called as `useAsync((signal) => api.rules(signal))` in `Transacties.tsx:384` and `Categorieen.tsx:100`. `08` says `api.rules(applied?)`. Use `api.rules(signal?, opts?: { applied?: boolean })`, and let the page load `applied=1` once instead of a second request from the detail.

### 35. nit. Label. `12:30`
"Nieuwe regel": the app and the board say "Regel toevoegen" (`Categorieen.tsx:236`, board "+ Regel toevoegen").

---

## C. 01 and 02 (web steps)

### 36. important. The strip cannot preview an item that already has a category. `01:60-63, 01:76`
Evidence: `PlanningInstellenBudget.tsx:396-398`: `previewed = todo.find(i => i.id === preview)` with `todo = editor.uncategorised(...)`, and `from: null`. A misplaced item (case F, assigned to Overig) is not in `todo`, so `preview` finds nothing, no strip, and the test "the strip's preview uses `from` = Overig" cannot pass. 01 says "sets `preview` to the assignment" but the steps do not change the lookup.
Change: `previewed` searches all the account's confirmed expense items; `from = topOf(previewed.categoryId, tree)` (null when none); keep `preview` an item id. Add to step 2.

### 37. nit. Text for yearly and quarterly items, and double surfaces. `01:52-56, 01:64`
"(€ 684)" is the amount per occurrence: for the yearly Familiale verzekering it reads as monthly while `monthlyFixed` leaves yearly items out. Append the rhythm the item rows already show (`itemRhythm`): "(€ 684 per jaar)". Case B (no category) shows twice, as a warning with a one-tap button and in the "Zonder categorie" card with chip then Toewijzen; the plan flags it for the lead, keep that and say the card stays the way to review a suggestion first.

### 38. nit. Four columns at 375 px. `02:39`
Evidence: `.fc-labels` is four equal columns (`components.css:505`), `.fc-end, .fc-res` are 12 px mono (`:508`); `↓ −€ 1.278` is ten characters (about 72 px) in a column of about 76 px, a five-digit low overflows. Change: whole euros without the `€` on the two new lines, or `min-width: 0; overflow: hidden; text-overflow: ellipsis` with the full value in `title`/the accessible name; the lead checks a 4- and 5-digit low at 375 px.

---

## D. README, 13 and wording

### 39. nit. Cross-file inconsistencies.
- README `:109` (IMP-4): "a field with the category and up to two suggestions" on the transaction detail; `05:47` says a row gets at most the one winner. Say "one suggestion" there (two for nothing else; the field shows two only if two sources exist).
- `13:28`: "the `409` name clash answer". `06:33` and `07:34` keep `400` ("Er is al een categorie ‘…’ op die plaats.", `ledger/categories.go:233`, `apperr.Invalid`); no `409` exists. Change 13 to `400`.
- README Known limits: add "no drag to order", "default delete target changed" (24), "the detail's average" (30 if kept).

### 40. nit. Words that differ between phases and from the app.
- The strip's "Regel" (`10:34`) = `confirmSuggestion` (rule and categorise), which the Suggesties tab calls "Bevestigen" (`Categorieen.tsx:~620`), while its "Maak regel" opens the editor; two near names for different actions. Keep "Bevestigen" with `aria-label` "Regel maken voor X", or label it "Regel" and add the tab's low-certainty caveat for `level: 'low'` rows.
- Transaction detail: the source strip says "Suggestie" (`TransactieDetail.tsx:~447`), the new pill says "Voorstel:"; the recurring pill says "Meestal:". Fine on their own, but one detail now has "Suggestie" and "Voorstel" for the same thing; use "Voorstel" in the strip text or accept.
- "Naar Te categoriseren" / "Niet gecategoriseerd" / "Zonder categorie" are three words for three places in the app (`CategorieenEditors.tsx:586`, `Transacties.tsx:219`, `PlanningInstellenBudget.tsx:619`); 11 should use the first two as they are today (24).
- "Alle categorieën" (a heading above the list in the board) and "Gedeeld met alle gebruikers · alleen namen, nooit bedragen" (existing note) vs the board's "Jij en je partner gebruiken dezelfde categorieën. …": 10 says "keep what exists" but also lists the board text; say which note stays.

---

## Design faithfulness: what is silently missing
Stated as decisions (fine): sub-level budgets, "Heel X", counts "9×", undo only for move, rename and archive, the 16 swatches kept, the Regels tab kept, the "nieuw" chip, copy without budget, Volgorde without grip (but see 19).
Not stated: placeholder and "Resultaten" heading (10), "gepauzeerd" (16), "Alle categorieën" heading, the sub's "Naar <hoofdcategorie>" link and header sentence (33), the menu notes (28), 44 px targets in 10 to 12 (22), the board's hint under tiles for budget mode (decision 16 covers it), archived-row actions (20), the board's undo on every action (decision 21 covers it).

## Consistency with 06 to 09 (read)
Matches: `PUT /api/categories/order` body and the "veranderd" `400` text (`08:27` vs `10:33`); restore refusal "Zet eerst ‘<top>’ terug." (`06:33` vs `10:35`); `PATCH {archived}` only with `name` (`06:33` vs `11:34`); merge `POST …/merge {into}` and the delete target rules (`07:29-33` vs `11:32-33`); the split refusal text is the existing one (`ledger/categories.go:504`); the `none` colour rule for "Maak hoofdcategorie" (`ledger/categories.go:386-415`, the colour stays); undo of a move lands last among siblings (`:431-439`). Mismatches: `13:28` `409` (39), `08:35` `api.rules` signature (34), "K regels" (25), "gepauzeerd" (16), `addable` (15). Counts from the viewer's own accounts only: `11` and `12` use `count`, `api.rules`, `planningBudgets`, none a total over hidden rows; the exception is wording (25).

## Test plan: things claimed unchanged without a check
"the other two tabs behave exactly as before" (`10:55`) is checkable by the unchanged `screen`, "Regels", "rule editor", "Suggesties" groups, but the first `screen` case (`Categorieen.test.tsx:52`) asserts the tree: list it as moving. "The rule editor, delete-and-move, import mapping and the Transacties filter are untouched" (`05:94`) is checkable by `git diff --stat`; say so in the lead's gate. No accessibility test beyond roles and names exists for the panel: add the focus tests of 3, 4, 19.

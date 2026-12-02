# 0.9.2-10 · Categorieën: the single list

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | built, to verify (written 30 Nov 2026; 10a and 10b built 1 Dec 2026, see "Build notes"; gate to run by the lead) |
| Size | M |
| Features | IMP-5 |
| Concepts | [category](../../analysis/concepts/category.md), [categorisation-rule](../../analysis/concepts/categorisation-rule.md) |
| Screens | [categorieen](../../analysis/screens/categorieen.md) |
| Depends on | [0.9.2-6](06-category-archive.md) (`archived`), [0.9.2-8](08-order-applied-audit.md) (the order route); runs after the picker phases 0.9.2-4 and 0.9.2-5 are merged |
| Who | Sonnet |
| Files | `web/src/pages/Categorieen.tsx`, new `CategorieenLijst.tsx`, new `CategorieenMenu.tsx`, `Categorieen.css`, `CategorieenEditors.tsx` (rule editor's category field only), new `web/src/lib/categoryList.ts` + `categoryList.test.ts`, `web/src/lib/categories.ts`, the selectors named in Rules, `Categorieen.test.tsx`, `web/src/test/helpers.tsx` |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

## Goal
The Categorieën tab becomes the design's list (IMP: Categorieën beheren, phone 1, phone 2, desktop): search, a filter Uitgaven | Inkomsten | Gearchiveerd, an expandable tree with counts, **Volgorde**, a ⋯ menu per row, and the suggested rules at the top. Archived categories leave every selector. The dialogs behind the menu are 0.9.2-11, the detail is 0.9.2-12.

## What exists (read 30 Nov 2026)
- `Categorieen.tsx` (812 lines) has three tabs, `TABS` (`:20-25`: Categorieën, Regels, Suggesties, deep links `?tab=` and `&regel=`), the editor state `Ed` (`:27-31`), `catTab` (`:291-384`: groups Uitgaven and Inkomsten, a row per category that opens the editor, the "Gedeeld met alle gebruikers" note), `ruleTab` (`:415-511`, global priority with up and down), `suggTab` (`:513-645`, with "Geschiedenis toepassen", `CategorieenBackfill.tsx`), `editor` (`:658-747`) and the page (`:785-811`: phone bottom sheet, desktop side panel). It loads `api.categories`, `api.rules`, `api.suggestions`, `api.accounts` (`:99-102`).
- The row: pastel circle with the emoji (`CatIcon`), name, "N subcategorieën", the "gespaard" chip, the viewer's own count (`c.count`, tops incl. subs) (`:295-338`). Nothing is searchable or collapsible, there is no order mode, and no archived state.
- The design's list (phone files `Categorie-Beheer.dc.html`, `Categorie-Beheer-2.dc.html`): header "Categorieën" with a "Volgorde" / "Klaar" button, search "Zoek een categorie" (clear button "Zoekopdracht wissen"), the segments with "Gearchiveerd N", "Voorgestelde regels · N" rows (emoji, counterparty, "→ Boodschappen › Poes · 7×", button "Regel", an x "Negeren"), rows with a chevron ("Subcategorieën van X", `aria-expanded`), ⋯ "Acties voor X" (44 px) or, in Volgorde, "X omhoog" / "X omlaag", the note "Jij en je partner gebruiken dezelfde categorieën. Wat je hier verandert, geldt voor iedereen.", "+ Hoofdcategorie"; the archived list: emoji, name, "Hoofdcategorie · N transacties" or "in Wonen · N transacties", "Terugzetten", the note "Gearchiveerde categorieën blijven in je overzichten en oude transacties. Ze staan niet in de kiezer, hun regels zijn gepauzeerd en hun budget telt niet mee."
- Selectors that read the tree: `CategoryPicker` (`components/CategoryPicker.tsx:11-35`, with `only`), the rule editor's category field (`CategorieenEditors.tsx`), `PlanningBudget.tsx:170`, `PlanningInstellen.tsx:196`, `PlanningItemForm.tsx`, `ImporterenCategories.tsx:98`, `TransactieDetail.tsx` (picker and split editor); `Transacties.tsx:383` and `Overzicht.tsx:496` read it for filters and names.
- The toast takes a button action with 6 s on screen (`app/AppContext.tsx:8-13`, `:115-120`).

## Rules
- **Tabs stay** (lead: no functionality lost): Categorieën | Regels | Suggesties, `?tab=` and `&regel=` unchanged. The design's list **is** the Categorieën tab; the Regels tab (global order) and the Suggesties tab with "Geschiedenis toepassen" are untouched. The title stays "Categorieën en regels".
- **Controls**: search with a clear button; segments Uitgaven | Inkomsten | Gearchiveerd (the third only when something is archived, with its count; `aria-pressed`); header button "Volgorde" / "Klaar" (`aria-pressed`). On desktop the list column keeps the side panel (the editors and, in 0.9.2-12, the detail).
- **Rows** (pure function in `lib/categoryList.ts`, tested): a top: emoji on its colour, name, `N sub · M transacties` (own count incl. subs, `c.count`; without accounts no counts, as today), the "gespaard" chip kept; a sub: emoji, name, `M transacties · K regels` (K from `api.rules` by `categoryId`, visible rules only). Tapping the row opens the **existing editor** for now (0.9.2-12 changes it to the detail); the chevron toggles the subs (a separate button, never inside another button); archived subs and tops never appear in the Uitgaven/Inkomsten lists, and an expanded top counts only live subs.
- **Search**: case- and diacritics-insensitive on top and sub names; a top shows when it or one of its subs matches and opens to the matching subs; no match: "Geen categorie gevonden."
- **Menu** ("Acties voor X", `aria-haspopup="dialog"`): the existing `Sheet` (bottom sheet on the phone, centred dialog on desktop; the design shows a popover there, known deviation). Title with emoji, name and "in Wonen" or "Hoofdcategorie". This phase ships the entries **Bewerken** (the existing `CatEditor`, "Naam, emoji, kleur en soort"), **Subcategorie toevoegen** (tops only, "Onder Wonen") and **Verwijderen** (the existing `DelEditor`, red); 0.9.2-11 adds the other six entries and replaces `DelEditor`. Entries are a data array so 0.9.2-11 only appends.
- **Volgorde**: replaces ⋯ with "X omhoog" / "X omlaag" buttons (disabled at the ends; tops move within their type, subs within their top) that call `PUT /api/categories/order` (0.9.2-8) with the whole live sibling set, announce the new place in an `aria-live` line as the rules do (`Categorieen.tsx:388-413`), reload the list on the "veranderd" `400`. Search, the segments, the strip and "+ Hoofdcategorie" are hidden while it is on; offline disables the buttons. Dragging by a grip is **not built** (known limit, README); up and down work by keyboard and touch.
- **Suggested rules strip** "Voorgestelde regels · N" above the tree (Uitgaven and Inkomsten segments, not in Volgorde or Gearchiveerd): the first three of `api.suggestions`, each with the target category as `CatChip`-like emoji and path, the counterparty, `seen` times ("7×"), the button "Regel" (`aria-label` "Regel maken voor X") = today's `confirmSuggestion` with today's toast, and "Negeren" = `dismissSuggestion`; when more than three, a link "Alle suggesties" to `?tab=suggesties`. Suggestions to archived categories do not arrive (0.9.2-6).
- **Gearchiveerd segment**: rows as in the design with a "Terugzetten" button that sends `PATCH {archived: false}`; a sub whose top is archived has it disabled with the text "Zet eerst ‘Wonen’ terug." A name clash on restore is the shared flow of 0.9.2-11; until then the server message shows in a toast.
- **Archived categories leave the selectors** (lead, single source, README): 0.9.2-6 already makes `groupTree` skip them (so the picker panel of 0.9.2-4 and the import mapping select are clean) and `categoryFits` of the item sheet. This phase covers the selectors that do not use `groupTree`, with `selectable(c)` of `lib/categories.ts`: the rule editor's category field, the budget lists of `PlanningBudget.tsx` and `PlanningInstellen.tsx`, the picker and split editor of `TransactieDetail.tsx` where they still list the tree on their own, and `PlanningItemForm.tsx` (an item whose stored category is archived shows the name with "Gearchiveerd · kies een andere"; its other fields stay editable). One filter only: if the picker phases already offer one, use it, never a second. `Transacties.tsx` and `Overzicht.tsx` keep every category (history). A pick that went stale (the server's "Die categorie is gearchiveerd.") shows as a toast and reloads the tree.
- **Not built**: the design's "nieuw" chip on a fresh category (the wire has no creation date) and dragging by a grip (above).
- Keep what exists: the focus management by `data-key`, the offline line, the skeleton, the error state, the "Gedeeld met alle gebruikers · alleen namen, nooit bedragen" meaning (the count note), the live region.

## Steps
1. **Sonnet**: `lib/categoryList.ts` (rows, search, archived rows, rule counts, sibling sets for the order call) with `categoryList.test.ts`.
2. **Sonnet**: `CategorieenLijst.tsx` and `CategorieenMenu.tsx`, the Categorieën tab in `Categorieen.tsx` uses them (the Regels and Suggesties code untouched), `Categorieen.css`; Volgorde; the strip; the archived list.
3. **Sonnet**: apply `selectable` in the selectors named above and the stale-pick toast.
4. **Sonnet**: tests below.

## Tests
- **Tests that move**: `Categorieen.test.tsx` groups "Categorieën" (`:114-320`) and "Telt als gespaard" `marks saving categories in the tree` (`:393`) are rewritten for the new rows, the chevron, search and the menu; `screen` (`:51-113`), "Regels", "rule editor", "preview", "Suggesties", "Geschiedenis toepassen" and "offline" stay (the tab bar is the same); `test/helpers.tsx` gets an archived fixture and the stubs of `reorderCategories`; `api.test.ts` is untouched here (the wrappers are 0.9.2-8's).
- **New** (vitest): rows and counts of the demo tree (own counts, "gespaard" chip); chevron opens subs with `aria-expanded`; search matches a sub and opens its top, "é" finds "e", a miss shows the empty line; the segments (Gearchiveerd absent without archived rows); the menu lists Bewerken, Subcategorie toevoegen (tops only), Verwijderen and opens the existing editors; Volgorde moves a top and a sub with the right body (`parentId`/`type`/`ids`), announces it, handles the stale `400`, hides search and strip, and is disabled offline; the strip: "Regel" calls `confirmSuggestion` with the existing toast, "Negeren" dismisses, "Alle suggesties" leads to the tab; "Terugzetten" sends `archived: false` and is disabled for a sub of an archived top; an archived category is absent from the picker, the rule editor, the budget lists, the item form (with the hint) and the mapping select but present in the Transacties filter and Overzicht.
- **No server golden** is touched.

## Who builds it
- **Sonnet**: all steps (screens and wiring; no money logic).

## Done when
The Categorieën tab is the design's list with search, filter, Volgorde, menu and suggested strip, the other two tabs behave exactly as before, no selector offers an archived category, and the tests above pass.

---

# Build notes 0.9.2-10a (1 Dec 2026)

**Built as 10a** (review finding 18): the list, search, the three segments, the menu skeleton, Volgorde, the archived list with Terugzetten, the expansion state and the labels. **Not built (10b):** the suggested strip, the selector filters (`addable`, the rule editor, "gepauzeerd", the stale-pick reload). **Not built (11, 12):** the dialogs, the detail.

## What was built, and where it differs from the text above
- **Files:** `web/src/lib/categoryList.ts` (+ test: rows, search, archived rows, the sibling sets and the body of the order call, rule counts), `pages/CategorieenLijst.tsx` (list, search, segments, Volgorde, archived rows), `pages/CategorieenMenu.tsx` (the menu: `menuEntries` is the data array 11 appends to, `CatMenu`), `Categorieen.tsx` (state, `moveCat`, `restore`), `Categorieen.css`, `CategorieenEditors.tsx` (only `Head` and `Look` are now exported), `Categorieen.test.tsx`.
- **One `Ed` state machine** (ruling, finding 17): `Ed` gained `{ kind: 'menu'; id; back }`; `modal(ed)` says which kinds are a Sheet **also on the desktop** (the board's centred 480 px `aria-modal` dialog, `Desktop-Categorieen.dc.html:157-168`; class `.ct-sheet--modal`), the others stay in the desktop side panel. `open()` and `close()` are the only way in and out: one Sheet, its content swapped (menu to editor), never a second Sheet over it; focus keys `menu-<id>`. `back` is what the desktop panel keeps showing behind the dialog (`shown` ignores a menu). **0.9.2-11: add your dialog kinds to `Ed`, to `modal()` and to `editor()`, carry `back` along, append to `menuEntries`.**
- **The Volgorde button** sits in the list's own toolbar next to the search (not in the page header: the phone header has no room next to "Categorieën en regels"); the state `ordering` lives in the page so the "Categorie toevoegen" buttons hide with it. While it is on, the search, the segments and the add buttons are hidden and **both types are listed** (Uitgaven, Inkomsten) so every set can be ordered; the chevrons still work. A move sends the whole live set (`orderBody`), announces "‘X’ staat nu op positie N van M.", keeps the focus on the pressed button (the other one at an end, as the Regels do), reloads on the "veranderd" 400 and is disabled offline.
- **Segments** are the app's `SegmentedControl` (radio roles): "Uitgaven", "Inkomsten", "Gearchiveerd N" (only when something is archived; it goes away with the last one). The search also filters the archived rows.
- **Rows** (`listRows`): a top shows `N subcategorieën · M transacties` (`plural()`, live subcategories only; no counts without accounts); a sub shows `M transacties · K regels`. Collapsed at the start; the expansion set lives in the page (`exp`), so it survives a tab change and 12's phone detail can keep it. A top that matches a search only through a subcategory opens to the matching ones.
- **Labels kept** (ruling 3): "Categorie toevoegen" (phone dashed button and desktop header, both hidden in Volgorde), the note "Gedeeld met alle gebruikers · alleen namen, nooit bedragen", the foot text. Dropped with the old rows: the "Jouw transacties" column head and "Geen subcategorieën".
- **Menu** (all targets 44 px): Bewerken (top: "Naam, emoji, kleur en soort"; sub: "Naam, emoji en plaats", **11: change it to the board's "Naam, emoji" when the Plaats select leaves the editor**), Subcategorie toevoegen (every live top, "Onder X"), Verwijderen (danger; disabled with its reason for a top that has live subcategories, until 11's branch delete). Each entry swaps the Sheet's content for the existing editor, as before.
- **Archived rows** offer only "Terugzetten" (`aria-label` "Terugzetten: X"; known limit in the README). A plain `PATCH {archived:false}`; success toasts "X teruggezet", reloads and focuses the next restorable row or the search field; the server's refusal is shown as a toast (a taken name: 11's clash flow replaces it). A subcategory whose top is archived has the button disabled and the line "Zet eerst ‘Wonen’ terug.". Both buttons are disabled offline.
- **Small fixes on the way:** the desktop's default editor and the delete's "next" skip an archived top; a saved subcategory opens its top.
- **Look:** tokens only, targets 44 px (chevron, ⋯, up/down, Terugzetten, clear), 16 px search font, 375 px (the three segments get 6 px padding), dark through the tokens, only colour, opacity and the chevron's rotation animate (the global `prefers-reduced-motion` rule covers them).

## Lead walk-through (375 px and desktop, light and dark, demo)
1. Meer, Categorieën en regels: the tree collapsed, counts in the sub line; the chevron opens Wonen (subs with "K regels"); search "energ" opens Wonen to Energie, "Geen categorie gevonden." for "zzz", the clear button focuses the field.
2. ⋯ on a top and on a sub: one sheet (phone) or a centred 480 px dialog (desktop); Escape closes it and returns to ⋯; Bewerken, Subcategorie toevoegen and Verwijderen continue in the same sheet (desktop: in the side panel).
3. Volgorde: the arrows move a top and a sub, the announcement is spoken, the focus stays, the ends are disabled; Klaar returns; reload the page: the order held and the picker (Transacties detail) follows it.
4. Archive a category through the API (or on a copy of the data): "Gearchiveerd N" appears, Terugzetten restores it, a taken name shows the server's text, a sub of an archived top is disabled with the hint.
5. Keyboard only through all of it; the Regels and Suggesties tabs work as before.

## The existing tests of `Categorieen.test.tsx`: what each does after 10a (review finding 21)
| Test (group) | After 10a |
|---|---|
| screen: shows a skeleton, then the tree with the tabs and their counts | rewritten (also asserts search, segments, Volgorde) |
| screen: moves between tabs with the arrow keys | unchanged |
| screen: shows the error with retry | unchanged |
| screen: opens a rule from ?regel= (phone), (desktop) | unchanged |
| Categorieën: groups the tree under Uitgaven and Inkomsten with the viewer's own counts | rewritten (segment, meta line, chevron) as "lists the tops of one segment…" |
| Categorieën: hides the counts for a viewer without accounts, and shows an empty tree | unchanged |
| Categorieën: adds a top category with a colour picked by keyboard | unchanged; **moves to 11** with the edit dialog |
| Categorieën: adds a subcategory from its top category and an income category | unchanged; **moves to 11** (the editor's own "Subcategorie toevoegen" and Plaats select go; the menu route is a new 10a test) |
| Categorieën: offers sixteen named swatches / palette beyond six / own colour | unchanged (editor internals stay until 11) |
| Categorieën: recolours an income top category | rewritten (picks the Inkomsten segment first) |
| Categorieën: offers Groen to an income category only | rewritten (Inkomsten segment first) |
| Categorieën: does not offer Groen to an expense category | unchanged |
| Categorieën: renames, moves and recolours in the desktop panel | rewritten (expands Wonen first); **moves to 11** (Plaats select, move and rename dialogs) |
| Categorieën: keeps a top with subcategories in place and explains why it cannot be removed | unchanged; **moves to 11** (branch delete lifts the refusal) |
| Categorieën: shows the server's message on the name field | unchanged; **11** decides what stays on the field |
| Telt als gespaard: shows the switch on a top expense category only | rewritten (expands Wonen and Sparen, Inkomsten segment for Loon) |
| Telt als gespaard: saves the flag with a change, with a new category, and sends none when the category moves | unchanged; **moves to 11** (the "sends none when the category moves" part uses the Plaats select) |
| Telt als gespaard: shows the server's refusal at the switch | unchanged |
| Telt als gespaard: marks saving categories in the tree | rewritten (expands Sparen) |
| remove: moves a subcategory's transactions to its parent by default | rewritten (expands Wonen); **moves to 11** (new delete dialog, default "Niet gecategoriseerd", decision 19) |
| remove: moves to another category of the same type, or leaves them uncategorised | unchanged; **moves to 11** |
| Regels (5 tests), rule editor (6), preview (5), Suggesties (6 with `it.each`), Geschiedenis toepassen, offline | unchanged (the rule editor's archived option is 10b's; the detail's rules are 12's) |
| **New in 10a** | search; tops kept across a tab change; the ⋯ menu (top, sub, adding a sub, desktop dialog with the panel behind it); Volgorde (swap of controls, a top with focus and announcement, a sub, the stale 400, offline); archived (no segment without them, rows and the blocked sub, restore with focus, the refusal, the last one leaves, offline); no counts without accounts; the rule count of a sub; `categoryList.test.ts` |

## What 10b, 11 and 12 must know
- **10b:** the strip goes between the toolbar and the segments in `CategorieenLijst.tsx` (hide it in Volgorde and in Gearchiveerd; README ruling 40: keep "Bevestigen" with `aria-label` "Regel maken voor X", or "Regel" with the low-certainty caveat). Use `selectable`/`offered` for the selectors; note that `otherTargets` (the delete editor) and the editor's Plaats select still list archived categories. The first top for the desktop panel already skips archived ones.
- **11:** see the `Ed` / `modal` / `back` / `menuEntries` notes above; `restore()` in `Categorieen.tsx` is where the clash flow starts (it currently toasts the server's refusal); the toast is a single slot.
- **12:** the expansion lives in `Categorieen` (`exp`), `ordering` too; the row button still calls `open({kind:'cat'})` (replace it by the detail there); `ruleCounts` is ready for the detail's rule list; `api.rules` is loaded without `applied` here.

---

# Build notes 0.9.2-10b (1 Dec 2026)

**Built as 10b:** the strip of suggested rules, the selector filters (finding 15), "gepauzeerd" and the rule editor with an archived category (finding 16), the stale-pick reload, the tests (finding 21), this walk-through. Not run: the lead runs the gate (`tsc -b --noEmit` was the only command run).

## What was built, and where it differs from the text above
- **Strip** (`CategorieenLijst.tsx`, `strip()`; CSS `.ct-strip-*` at the end of `Categorieen.css`): the first three of `api.suggestions` (the page's own `sugg`, no new fetch), heading "Voorgestelde regels · N" (N is all of them), per row the category's emoji, the counterparty, "→ Boodschappen › Poes · 7×" (`seen`), **Bevestigen** with `aria-label` "Regel maken voor X" (finding 40: the tab's own verb) and an x "Negeren: X". Both buttons call the page's `decide` (the Suggesties tab's function): the same call, the same toast with "Regel openen", the same focus rule (the next row's Bevestigen, else the Suggesties tab). A `level: 'low'` row has the tab's sentence "Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging." as a third line. More than three: the link "Alle suggesties" (a real link to `?tab=suggesties`, but it runs the page's `setTab`, so the desktop panel does not keep showing a category on the other tab). Hidden in Volgorde and in Gearchiveerd, absent without suggestions or when they failed to load (the tree does not wait for them). Buttons disabled offline or while one decision runs.
- **Deviation: the strip sits under the segments, not between the toolbar and the segments** (10a's hand-off said the latter): the board (`Categorie-Beheer.dc.html:41-47`) puts "Voorgestelde regels" after the segments and above "Alle categorieën", and the segments then do not jump when the strip goes away under Gearchiveerd.
- **`addable`** (`PlanningInstellenBudget.tsx:329`) already has `!c.archived` and its test (`does not offer an archived category`): verified, not touched.
- **Selectors:** `otherTargets` (the delete editor) and the editor's Plaats select skip archived categories (a plain `!x.archived`, the tree order stays). **Found on the way:** `ImporterenCategories.tsx` called `groupTree(tree, true)` (archived included), against 06's plan (the mapping select was to be clean, and the server refuses an archived target): changed to `groupTree(tree)`, with a test in `Importeren.test.tsx`.
- **Gepauzeerd:** `PausedChip` (`CategorieenEditors.tsx`, the app's dashed `chip--pending`) in the Regels rows (after the category chip), in the rule editor's header and in `RuleView`'s header, when the rule's category is archived. The rule editor lists the rule's **current** archived category as "Vervoer (gearchiveerd)" and no other archived one; under the select a line says the rule is paused. **A paused rule is saved and previewed without its `categoryId`** (`inputOf(d, r, paused)`): the server accepts the other edits of a paused rule only when the request does not name the archived category (`docs/api.md`, "Guards"), and the preview of a rule with no category says "kies een categorie". Picking a live category lifts the pause (the id is sent again). "Ook toepassen" on a paused rule shows the server's ApplyRule sentence as the editor's form error **before anything is saved** (nothing half-done); a 400 of the server on save (the category was archived while the editor was open) is the existing form error.
- **Stale pick:** `TransactieDetail.tsx`, in `run` (every write of the detail: pick, confirm, split, apply to similar): the toast of the server's message as before, and for exactly "Die categorie is gearchiveerd." (`CATEGORY_ARCHIVED` in `lib/categories.ts`) `cats.reload()` so the field and the drawer lose the category. The pick is not retried. `PlanningItemForm` and the budget add flow have no reload: a refusal shows as their own error (not in this phase's scope).

## The tests of 10b (finding 21)
| Test (group) | After 10b |
|---|---|
| screen (4), Categorieën (all, incl. "Telt als gespaard" and "remove"), Volgorde, the ⋯ menu, archived categories (10a) | unchanged (the strip is in every test of the tab, because the `SUGG` fixture is loaded; none of them reads it) |
| Regels (5), rule editor (6), Suggesties (6), Geschiedenis toepassen, offline | unchanged (the strip is not on those tabs) |
| preview (5) | unchanged, plus `leaves the category out of the body of a paused rule` (`inputOf`) |
| **New: voorgestelde regels (9)** | the first three under the segments with path, `seen` and the low caveat, also under Inkomsten; Bevestigen = `confirmSuggestion` with the tab's toast, the row goes, focus on the next; Negeren; four suggestions: "· 4", three rows, "Alle suggesties" to the tab (phone) and the desktop panel cleared (wide); hidden in Volgorde and Gearchiveerd; absent without suggestions; the tree stays when they fail; disabled offline |
| **New: gearchiveerde categorieën in keuzelijsten en regels (7)** | Plaats and the delete target without an archived one; Regels rows and the rule editor "gepauzeerd" with "Vervoer (gearchiveerd)" as the one archived option; a read-only rule too; conditions of a paused rule saved and previewed without `categoryId`; the apply refusal as the form error before saving; the stale 400 as the form error; another category lifts the pause |
| `TransactieDetail.test.tsx` **new (2)** | a refused pick "Die categorie is gearchiveerd." toasts and reloads the tree (the drawer then has no such tab); any other refusal does not reload |
| `Importeren.test.tsx` **new (1)** | an archived category is not a mapping target (`bilanceApi(over)` takes stub overrides now) |
| `PlanningInstellenBudget.test.tsx` | unchanged: `does not offer an archived category` covers `addable` |

## Lead walk-through (375 px and desktop, light and dark, demo with one archived category)
1. Categorieën with suggestions: "Voorgestelde regels · N" under the segments, three rows with emoji, counterparty, "→ path · 7×", Bevestigen and x, 44 px each at 375 px; a low-certainty row has the extra sentence; more than three: "Alle suggesties" opens the Suggesties tab. Bevestigen toasts like the tab ("Regel gemaakt: …", "Regel openen"), the row goes, focus on the next Bevestigen. Volgorde and Gearchiveerd hide the strip.
2. Archive a category that a rule points at (API or a copy): Regels shows "gepauzeerd" on that rule; its editor shows the chip, "Naam (gearchiveerd)" in Categorie, the explanation line, and a preview "… · kies een categorie"; change a condition, Opslaan works; tick "Ook toepassen", Opslaan: the red line with the server's sentence and nothing saved; pick a live category: the chip and the line go.
3. The ⋯ menu › Verwijderen, and Bewerken › Plaats: no archived category is offered.
4. Transacties (two browsers or sessions): archive "Vrije tijd" in one, pick it in the other from an open drawer: the toast "Die categorie is gearchiveerd.", the next drawer has no "Vrije tijd".
5. Importeren, a Bilance file, Koppel de categorieën: no archived category in a target select.
6. Keyboard only through the strip; dark mode: the warn-soft rows keep the muted lines readable.

## What 11 and 12 must know
- **11:** `otherTargets` is exported and now skips archived; the delete dialog's tiles must too (use the picker's `only`). Rules of others pause when a category is archived, one more reason for the dialogs' "regels van anderen" line. `CatEditor` still counts **all** subs (`kids`, archived ones included) for its Plaats-disabled rule and its own Verwijderen button, while the menu counts live ones only: decide in 11 (a top with only archived subs). `PAUSED_APPLY` is a private constant of `CategorieenEditors.tsx`; the clash flow for "Terugzetten" is still 11's.
- **12:** the detail's rule list can show `PausedChip` (exported) for a rule of an archived category; `inputOf(d, r, paused)` is the way a paused rule is saved.

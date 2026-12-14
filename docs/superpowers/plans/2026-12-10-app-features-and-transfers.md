# App Features and Clearer Transfers (1.3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let each user switch Overzicht, Planning and Vorderingen on or off and order the tabs (off means off: tab, Start widgets and alerts, notifications, page), ask for that choice at the first sign-in, add a Vorderingen widget to Start, and say plainly what a transfer between own accounts does.

**Architecture:** One per-user setting `users.nav_tabs` (JSON `{order, disabled}`, `NULL` = never chosen) is served inside `preferences` of `GET /api/me` and written by `PUT /api/me/preferences`. The web app derives the tab bar, sidebar, Start widgets, a route guard, the first-sign-in picker and the Meer › Onderdelen row from it; the server reads it in `notify.Deliver` (mute) and `listAlerts`. Transfer wording is strings only.

**Tech Stack:** Go (SQLite via `modernc`, stdlib `net/http`), React + TypeScript + Vite, vitest + Testing Library, plain CSS.

**Spec:** [plan/v1.3-app-features-and-transfers/README.md](../../../plan/v1.3-app-features-and-transfers/README.md) and its phase files `01-onderdelen.md`, `02-clearer-transfer-wording.md`, `03-off-means-off.md`, `04-first-login-picker.md`, `05-start-vorderingen-widget.md` (approved 10 Dec 2026). Read the phase file next to its task.

## Global Constraints
- Switchable features: exactly `overzicht`, `planning`, `vorderingen`. `start`, `transacties` and `meer` are always on. Tab ids in saved order: `start, transacties, overzicht, planning, vorderingen`; Meer is not in the list and is always last.
- Stored shape: `{"order": [5 ids, a permutation], "disabled": [subset of the 3 feature ids, no duplicates]}`; migration `0029_user_nav_tabs.sql` (next free number); the Go package `users` is the only validator.
- Strict on write, forgiving on read: the server refuses a bad list (Dutch `apperr.Invalid`); the web merges on read (unknown ids dropped, missing ids appended in default order and **on**).
- Off is a display and notification choice: no data deleted, no number changed, the API stays reachable.
- UI text is Dutch, exactly as quoted in the tasks; code, comments and docs are English. Test data is invented (the repo is public).
- No new dependency. Do **not** import the React Aria `Switch` or anything from the Planning/Meldingen chunk into the main bundle (see the comment in `web/src/App.tsx`); use a native `<input type="checkbox" role="switch">`.
- Money is integer cents. The widget reads server figures; the client computes none.
- Commits: one per task on branch `v1.3-app-features`, only once the user has said commits are wanted (standing preference: no commit or push unless asked). End each message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Brief targeted tests per task; one full run at the end (Task 13): `cd server && go test ./...`, `cd web && npm run typecheck && npm test && npm run build`.
- Keep analysis docs current as scope changes (user preference): each task lists the doc it touches.

## Review Focus
Failure modes the spec implies but its numbered requirements do not state. Each has a test in the task named.
1. A saved list written before a feature existed lacks that id: it must come back **on**, appended in default order, not silently off (Task 3).
2. `nav_tabs` holds text that is not valid JSON (a hand edit): `GET /api/me` must still answer, with `tabs: null` (Task 2).
3. All three features off: tab bar is Start, Transacties, Meer; Start shows the hero and the accounts, and its bottom grid still lays out (Tasks 4 and 6).
4. A message for two recipients, one with the feature off: only the other one gets it (the mute is per recipient, not per viewer) (Task 9).
5. A push or bookmark `/planning?maand=2026-12` while Planning is off: the "staat uit" screen shows, and after "Aanzetten" the page opens with the query intact (Task 5).

---

### Task 1: Branch and docs baseline

**Files:** none changed; moves the uncommitted analysis docs onto a branch.

- [ ] **Step 1:** `git switch -c v1.3-app-features` (from `main` at `62d02fb`; the working tree's uncommitted docs come along). The three small corrections that this plan makes to the phase docs (`tabs: null` as absent, no JSON `CHECK`, no widget skeleton, a failed first-sign-in save is toasted) are already written into them.
- [ ] **Step 2: Commit** the docs: `git add plan analysis docs/superpowers/plans && git commit -m "Plan 1.3: app features, first sign-in choice, Vorderingen widget, clearer transfers"`.

---

### Task 2: Server — store and serve the tab list (1.3-1)

> **Changed 14 Dec 2026 (user request, D16):** the demo does NOT seed a default tab list any more (the `UPDATE users SET nav_tabs` in `demo.go` is gone), so a fresh demo opens on the first-sign-in page; the server tests expect `"tabs": null` for the demo users. The steps below describe the first version.

**Files:**
- Create: `server/internal/db/migrations/0029_user_nav_tabs.sql`
- Modify: `server/internal/users/users.go`, `server/internal/server/handlers.go` (`putPreferences`), `server/internal/demo/demo.go`
- Test: `server/internal/users/users_test.go`, `server/internal/server/server_test.go` (`TestPreferences` and a new test)

**Interfaces:**
- Produces (`package users`):
  - `var TabIDs = []string{"start","transacties","overzicht","planning","vorderingen"}`, `var FeatureIDs = []string{"overzicht","planning","vorderingen"}`
  - `type Tabs struct { Order []string \`json:"order"\`; Disabled []string \`json:"disabled"\` }`
  - `func DefaultTabs() Tabs` (order = `TabIDs`, `Disabled` = empty non-nil slice) and `func (t Tabs) Check() error`
  - `Preferences` gains `Tabs *Tabs \`json:"tabs"\`` (nil → JSON `null` = never chosen)
  - `func SetPreferences(ctx context.Context, db *sql.DB, id int64, scope, theme *string, tabs *Tabs) (Preferences, error)`
  - `func DisabledFeatures(ctx context.Context, db *sql.DB, id int64) (map[string]bool, error)` (empty map for `NULL`)
- API: `PUT /api/me/preferences` accepts optional `"tabs": {order, disabled}`; `GET /api/me` and the PUT answer carry `preferences.tabs`.

- [ ] **Step 1: Write the failing tests** in `users_test.go`:
  - `TestTabsCheck`: `DefaultTabs().Check()` is nil; each of these is an `apperr.Invalid`: an order with 4 ids, with a duplicate, with an unknown id (`"kassabon"`), `Disabled: ["start"]`, `Disabled: ["planning","planning"]`.
  - `TestTabsStored` (open a DB as `notify/notify_test.go` `setup` does: `db.Open` + `db.Migrate(ctx, d, db.Migrations(), "", nil)`; insert users 1 and 2): `Get(1)` has `Tabs == nil`; after `SetPreferences(..., nil, nil, &Tabs{Order: reversed TabIDs, Disabled: ["vorderingen"]})` user 1 reads it back and user 2 still has `nil`; a later `SetPreferences(scope only)` leaves the tabs; `DisabledFeatures(1)` is `{"vorderingen": true}` and `DisabledFeatures(2)` is empty; after `UPDATE users SET nav_tabs = 'nope' WHERE id = 1`, `Get(1)` returns `Tabs == nil` and no error (Review Focus 2); `SetPreferences(nil, nil, nil)` is `apperr.Invalid`.
- [ ] **Step 2: Run and see them fail:** `cd server && go test ./internal/users -run 'TestTabs' -v` → compile error (undefined `Tabs`).
- [ ] **Step 3: Implement** the migration (`ALTER TABLE users ADD COLUMN nav_tabs TEXT;` with a comment: JSON, `NULL` until the user chooses) and the `users` additions above. `Get` selects `nav_tabs` into a `sql.NullString` and unmarshals; unreadable text or a list that fails `Check()` yields `Tabs == nil`. `SetPreferences` runs `tabs.Check()` first, stores `json.Marshal(*tabs)` through `COALESCE(?, nav_tabs)`; the "nothing given" message becomes `"Geef een weergave, een thema of de onderdelen op."`. Dutch messages for `Check`: `"Kies elk onderdeel precies één keer."` (order), `"Alleen Overzicht, Planning en Vorderingen kunnen uit."` (disabled). Add a one-line `// shortcut:` comment that a JSON `null` equals an absent field.
- [ ] **Step 4:** In `putPreferences` add `Tabs *users.Tabs \`json:"tabs"\`` to the body and pass it on, and update every other caller of `SetPreferences` (`grep -rn SetPreferences server`). In `demo.go` `seed`, after the users insert loop, `UPDATE users SET nav_tabs = ?` with the default list as a JSON literal (`demo.go` has a package variable named `users`: do not import the package).
- [ ] **Step 5: Server test.** Update `TestPreferences` expectations (`equalJSON` bodies gain the demo's default `"tabs": {"order": [...], "disabled": []}`). Add `TestPreferencesTabs` (`demoServer(t)`): a valid `PUT {"tabs": {order, disabled: ["planning"]}}` answers 200 and `GET /api/me` shows it; these bodies each answer 400 `invalid`: tabs with 4 ids, `disabled: ["start"]`, an unknown field inside `tabs`.
- [ ] **Step 6: Run:** `cd server && go build ./... && go test ./internal/users ./internal/server -run 'Tabs|Preferences' -v` → PASS. Also `go test ./internal/db` (migration list).
- [ ] **Step 7: Docs** `docs/api.md` (`GET /api/me` sample gets `"tabs"`, the `PUT` paragraph describes it and the absent/`null` rule). **Commit** `Store and serve the per-user tab list`.

---

### Task 3: Web — tab list in the app state (1.3-1)

**Files:**
- Create: `web/src/app/features.ts`, `web/src/app/nav.test.ts`
- Modify: `web/src/lib/types.ts`, `web/src/app/nav.ts`, `web/src/app/AppContext.tsx`, `web/src/test/helpers.tsx`
- Test: `web/src/app/nav.test.ts`, `web/src/app/AppContext.test.tsx`

**Interfaces:**
- Produces:
  - `types.ts`: `TabId = 'start'|'transacties'|'overzicht'|'planning'|'vorderingen'`, `FeatureId = 'overzicht'|'planning'|'vorderingen'`, `Tabs { order: TabId[]; disabled: FeatureId[] }`, `Preferences.tabs: Tabs | null`
  - `features.ts`: `FEATURES: { id: FeatureId; name: string; explanation: string }[]` (the three Dutch explanations of `01-onderdelen.md` decision 10, verbatim) and `featureOfType: Record<string, FeatureId>` (`rood`, `buffer` → planning; `week`, `month` → overzicht; `receivables` → vorderingen; comment: keep in step with `Type.Feature` in `server/internal/notify/types.go`)
  - `nav.ts`: `DEFAULT_TABS: Tabs`, `resolveTabs(tabs: Tabs | null): Tabs`, `orderedTabs(tabs: Tabs | null): NavItem[]` (enabled main tabs in saved order, without Meer), `featureOfScreen(id: ScreenId | null): FeatureId | null`
  - `AppContext`: `tabs: Tabs | null` (raw, `null` = never chosen), `setTabs(t: Tabs): void` (state at once, then `save({ tabs })`, like `setTheme`), `featureOn(id: FeatureId): boolean`
  - `test/helpers.tsx`: `ME.preferences.tabs = DEFAULT_TABS`

- [ ] **Step 1: Write the failing tests** in `nav.test.ts`: `resolveTabs(null)` equals `DEFAULT_TABS`; a saved reversed order is kept; an id the list lacks (`{order: ['start','transacties','overzicht','planning'], disabled: []}`) comes back appended and on (Review Focus 1); an unknown id in `order` and a non-feature id in `disabled` are dropped; `orderedTabs` leaves out a disabled feature and never contains `meer`; `featureOfScreen('planning')` is `'planning'`, `('transacties')` is `null`. In `AppContext.test.tsx`: `setTabs` calls `api.savePreferences` with `{ tabs }` once and `featureOn('planning')` turns false.
- [ ] **Step 2: Run:** `cd web && npx vitest run src/app/nav.test.ts` → FAIL (not exported).
- [ ] **Step 3: Implement** the types, `features.ts`, the `nav.ts` helpers and the context members; extend `save`'s parameter type with `tabs?: Tabs`. Offline `save` already returns silently; the controls that call `setTabs` are disabled offline (Tasks 7 and 11).
- [ ] **Step 4:** Add `tabs: DEFAULT_TABS` to `ME` in `helpers.tsx`; fix any other typecheck error from the new required field (`npm run typecheck`).
- [ ] **Step 5: Run:** `npx vitest run src/app && npm run typecheck` → PASS. **Commit** `Web: the tab list in the app state`.

---

### Task 4: Shell follows the list (1.3-1)

**Files:** Modify `web/src/components/Shell.tsx`; Test `web/src/components/Shell.test.tsx`.

**Interfaces:** Consumes `useApp().tabs`, `orderedTabs`, `navItem('meer')`.

- [ ] **Step 1: Write the failing tests** (a `me` with a custom list through `renderAt('/', {...ME, preferences: {...ME.preferences, tabs}})`): reversed order → tab bar and sidebar main group show Vorderingen … Start (tab bar then Meer last); `disabled: ['planning','vorderingen']` → tab bar texts `['Start','Transacties','Overzicht','Meer']` and the sidebar has no Planning or Vorderingen link; all three disabled → `['Start','Transacties','Meer']` (Review Focus 3). The existing "six tabs" test must still pass unchanged.
- [ ] **Step 2: Run:** `npx vitest run src/components/Shell.test.tsx` → new tests FAIL.
- [ ] **Step 3: Implement:** `Sidebar` main group renders `orderedTabs(tabs)`; `TabBar` renders `[...orderedTabs(tabs), navItem('meer')!]`. `TABS` (scroll memory) and `screenOf` keep the full `NAV`.
- [ ] **Step 4: Run** the same file → PASS. **Commit** `Shell: tab bar and sidebar follow the user's list`.

---

### Task 5: An off feature says so (1.3-1)

**Files:**
- Create: `web/src/pages/FeatureOff.tsx`, `web/src/pages/FeatureOff.test.tsx`
- Modify: `web/src/App.tsx` (`AppRoutes`)

**Interfaces:**
- Produces: `FeatureOff({ id }: { id: FeatureId })` renders heading `"<Naam> staat uit"`, text `"Je hebt dit onderdeel uitgezet. Zet het weer aan om het te gebruiken."`, button `"Aanzetten"` (disabled while `!online`; calls `setTabs` with `disabled` minus `id`) and link `"Naar Start"` (`/`).
- Consumes: `featureOfScreen(screenOf(pathname))`, `useApp().featureOn / tabs / setTabs / online`, `FEATURES`.

- [ ] **Step 1: Write the failing tests:** with Planning off, `renderAt('/planning/instellen')` and `renderAt('/overzicht/bon/maand/2026-11')`-style paths show the heading (`"Planning staat uit"`, `"Overzicht staat uit"`) and not the page; with Vorderingen off `/vorderingen` shows it; `/transacties` and `/meer` always render their page. Review Focus 5: render at `/planning?maand=2026-12` with Planning off, click "Aanzetten" (`savePreferences` called with a `tabs` whose `disabled` is empty) and the `Where` test location is still `/planning?maand=2026-12` and the Planning page is shown. Offline (`online` false) the button is disabled.
- [ ] **Step 2: Run:** `npx vitest run src/pages/FeatureOff.test.tsx` → FAIL.
- [ ] **Step 3: Implement** `FeatureOff` and a `FeatureGuard` layout component in `App.tsx` (`useLocation` → feature of the path → `<FeatureOff/>` or `<Outlet/>`); wrap the routes `overzicht`, `overzicht/bon/:periode/:van`, `planning`, `planning/instellen`, `vorderingen` in one pathless `<Route element={<FeatureGuard />}>` inside the Shell route. In the idle-preload effect skip the lazy chunks of an off feature (Planning and PlanningInstellen for planning, OverzichtBon for overzicht).
- [ ] **Step 4: Run** the new file plus `src/App` tests (`npx vitest run src/pages/FeatureOff.test.tsx src/App`) → PASS. **Commit** `An off feature shows a staat-uit screen`.

---

### Task 6: Start follows the features (1.3-1)

**Files:** Modify `web/src/pages/Start.tsx`, `web/src/pages/Start.css`; Test `web/src/pages/Start.test.tsx`, `web/src/pages/StartForecast.test.tsx` (only if a fixture changes).

**Interfaces:** Consumes `useApp().featureOn`.

- [ ] **Step 1: Write the failing tests** (`me` with the feature off): Planning off → no "Verwacht eindsaldo per rekening" section, `api.planning` not called, a server alert `{type:'planning', ...}` is not shown while a `consent` alert still is, the hero label is plain text (no link to `/planning`), the `.start-top` element has class `start-top--one`; Overzicht off → no "Uitgaven" section and `api.reportMonths` not called; both off with all three off still shows the hero and the account lists and `.start-bottom--one` (Review Focus 3); default (all on) keeps every existing Start test green.
- [ ] **Step 2: Run:** `npx vitest run src/pages/Start.test.tsx` → new tests FAIL.
- [ ] **Step 3: Implement:** a small `HeroLabel` used by `SingleHero` and `MultiHero` (a `Link` with the visually-hidden "naar Planning" when Planning is on, a `<span className="hero-label">` when off); filter `type === 'planning'` alerts when Planning is off; render `StartForecast` only when on and add `start-top--one` otherwise; the spending request and card need `hasCurrent && featureOn('overzicht')` (no request when off); `slots` follows. CSS: inside the existing desktop media query, `.start-top--one { grid-template-columns: minmax(0, 1fr); }`.
- [ ] **Step 4: Run** `npx vitest run src/pages/Start src/pages/StartForecast` → PASS. **Commit** `Start follows the app features`.

---

### Task 7: Meer › Onderdelen (1.3-1)

> **Changed 10 Dec 2026 after the first build (user request, D14):** Onderdelen became its own screen `/onderdelen` (lazy page `pages/Onderdelen.tsx`, a link row in Meer, a Beheer entry in `nav.ts`) with a drag handle at the start of each row (React Aria `GridList` + `useDragAndDrop`) instead of the inline panel with up and down buttons below. `FeatureSwitch` and the saved shape are unchanged. The steps below describe the first version.

**Files:**
- Create: `web/src/components/FeatureSwitch.tsx`, `web/src/pages/MeerOnderdelen.tsx`, `web/src/pages/Meer.test.tsx`
- Modify: `web/src/pages/Meer.tsx`, `web/src/pages/Meer.css`, `web/src/styles/components.css` (the shared switch styles)
- Docs: `analysis/concepts/app-shell.md`, `analysis/screens/meer.md`, `analysis/screens/start.md`, `plan/README.md` (1.3-1 status)

**Interfaces:**
- Produces: `FeatureSwitch({ label: string; description?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void })`: a labelled native `<input type="checkbox" role="switch">`, 44 px target; reused by Task 11. `Onderdelen()` (no props) is the opened content of the Meer row.
- Consumes: `useApp().tabs / setTabs / online`, `resolveTabs`, `DEFAULT_TABS`, `FEATURES`, `Icon` names `arrowUp` and `arrowDown`.

- [ ] **Step 1: Write the failing tests** in `Meer.test.tsx` (`stubApi()`, `renderAt('/meer')`): the row "Onderdelen" with sub line "Wat je gebruikt en in welke volgorde" is collapsed (`aria-expanded=false`) and opens on click; opened, it lists Start, Transacties, Overzicht, Planning, Vorderingen in the saved order, with a switch for each; Start's and Transacties' switches are disabled and say "Altijd aan"; switching Planning off calls `savePreferences` with `{ tabs: { order, disabled: ['planning'] } }`; "Overzicht omlaag" swaps it with Planning in the saved `order` (the argument shows `['start','transacties','planning','overzicht','vorderingen']`); "Start omhoog" and "Vorderingen omlaag" are disabled; "Standaard herstellen" saves `DEFAULT_TABS`; the line "Meer staat altijd onderaan" is present; offline every control is disabled.
- [ ] **Step 2: Run:** `npx vitest run src/pages/Meer.test.tsx` → FAIL.
- [ ] **Step 3: Implement** `FeatureSwitch` and `MeerOnderdelen` and add the disclosure row before "Weergave" in the App list of `Meer.tsx` (same markup pattern as the theme row: a `button` with `aria-expanded`, a `hidden` panel). Each row shows the feature's `explanation` from `FEATURES`; the buttons are `aria-label="<Naam> omhoog"` / `"<Naam> omlaag"`.
- [ ] **Step 4: Run** `npx vitest run src/pages/Meer.test.tsx` → PASS. Check by eye once at 375 px in the demo (`docs/local-testing.md`): row, switches, arrows.
- [ ] **Step 5: Docs:** convert the "Planned (1.3)" notes of `app-shell.md`, `meer.md`, `start.md` for 1.3-1 to present tense (what is built), mark 1.3-1 `done` in `plan/v1.3-app-features-and-transfers/README.md` and `plan/README.md`. **Commit** `Meer: Onderdelen row to switch features and order tabs`.

---

### Task 8: Clearer transfer wording (1.3-2)

**Files:** Modify `web/src/pages/TransactieDetail.tsx`, `web/src/lib/reports.ts`, `web/src/pages/Transacties.tsx`, `web/src/pages/OverzichtSheet.tsx`, `web/src/pages/StartSpending.tsx`, `web/src/pages/Categorieen.tsx` and every web test that asserts a changed string. Docs: `analysis/concepts/internal-transfer.md`, `analysis/screens/transacties.md`.

**Interfaces:** Produces `transferNote(between: number): string` in `OverzichtSheet.tsx` as the single footnote (already exported); `StartSpending.tsx` calls it instead of its own sentence. The wording table of `02-clearer-transfer-wording.md` is the source of every string.

- [ ] **Step 1: Update the tests first** (they must fail on the old strings): `grep -rn "overschrijving" web/src --include=*.test.tsx --include=*.test.ts -i` lists them (most in `TransactieDetail.test.tsx`). Change the asserted strings to the table's new ones: label `"Tussen je eigen rekeningen"`; button `"Niet meetellen in Overzicht"` / `"Wel meetellen"`; toasts `"Telt niet meer mee in Overzicht"` / `"Telt weer mee"` / `"Weer automatisch"`; Overzicht income row `"Van eigen rekeningen"`; chip `"Inkomen · van eigen rekeningen"`; footnote `"Geld tussen je eigen rekeningen (€ X) telt per rekening mee, maar niet in het totaal samen."` in both Overzicht and Start.
- [ ] **Step 2: Run:** `npx vitest run src/pages/TransactieDetail.test.tsx src/pages/Transacties src/pages/Overzicht src/pages/Start src/lib/reports` → the changed assertions FAIL.
- [ ] **Step 3: Change the strings** per the table in the files listed (labels, notes, buttons and toasts in `TRANSFER_LABEL`/`TRANSFER_NOTE`/`mark()` of `TransactieDetail.tsx`; `reports.ts:480` name; `Transacties.tsx:223`; `OverzichtSheet.tsx:28` and `StartSpending.tsx:89` via `transferNote`; `Categorieen.tsx:360`). Leave the strings the spec lists under "Left as they are" (kinds `saved` and `shared` notes, IBAN texts, the planning type, all code names and the `inkomen-overschrijving` value).
- [ ] **Step 4: Run** the same suites → PASS. `grep -rn "Is een overschrijving\|Is geen overschrijving\|Gemarkeerd als" web/src` finds nothing.
- [ ] **Step 5: Docs** (`internal-transfer.md` "Dutch labels", `transacties.md` buttons; mark 1.3-2 done in both plan READMEs). **Commit** `Say plainly what a transfer between own accounts does`.

---

### Task 9: Server — off features mute notifications and the planning alert (1.3-3)

**Files:** Modify `server/internal/notify/types.go`, `server/internal/notify/deliver.go`, `server/internal/server/handlers.go` (`listAlerts`); Test `server/internal/notify/deliver_test.go`, `server/internal/notify/types_test.go`, `server/internal/server/server_test.go`. Docs: `analysis/concepts/notification.md`, `docs/api.md`.

**Interfaces:**
- Produces: `Type.Feature string` (`"planning"` on `rood` and `buffer`, `"overzicht"` on `week` and `month`, `"vorderingen"` on `receivables`, empty elsewhere).
- Consumes: `users.DisabledFeatures(ctx, db, id) (map[string]bool, error)` (Task 2; `users` is a leaf package, so `notify` may import it: confirm with `go build ./...`).

- [ ] **Step 1: Write the failing tests.** `types_test.go`: only the five types above have a non-empty `Feature`, each one of the three feature ids. `deliver_test.go` `TestDeliverMutesOffFeatures` (`planningHarness`, users 1 `bert` and 2): set user 1's `nav_tabs` to the default order with `disabled: ["planning"]`; `Deliver(testMessage(bert, TypeRood, "k1"))` sends nothing and leaves two `suppressed` rows (email and push); the same for user 2 sends (Review Focus 4); set user 1's list back to `disabled: []` and deliver key `k1` again: still nothing sent (never replays), key `k2` is sent; with Planning off a `TypeConsent` message to user 1 is still sent; the user's `notification_prefs` rows are unchanged. `server_test.go` `TestAlertsSkipPlanningWhenOff` (`demoServer`): first assert the demo alerts contain an alert of type `planning` (so the test cannot pass vacuously), then `PUT` tabs with `disabled: ["planning"]` and assert none has that type.
- [ ] **Step 2: Run:** `cd server && go test ./internal/notify ./internal/server -run 'Mutes|SkipPlanning|Types' -v` → FAIL.
- [ ] **Step 3: Implement.** Add `Feature` to `Type` and the five values. In `Deliver`, after `prefs` is loaded and before the channel loop, read `users.DisabledFeatures` for `m.User`; when `typ.Feature != ""` and it is disabled, `on` is false for both channels (the existing `suppress` branch then writes the rows). In `listAlerts` skip `s.planningAlerts` when `planning` is disabled for the viewer.
- [ ] **Step 4: Run** the same command plus `go test ./internal/notify` → PASS. **Docs:** a "Planned" → built paragraph in `notification.md` (the mute, "chips stay as they were"), `docs/api.md` alerts note. **Commit** `Off features mute their notifications and the planning alert`.

---

### Task 10: Web — hide Vorderingen controls and note muted notifications (1.3-3)

**Files:** Modify `web/src/pages/TransactieDetail.tsx`, `web/src/pages/Instellingen.tsx`, `web/src/pages/Meldingen.tsx`, `web/src/pages/Meldingen.css`; Test `TransactieDetail.test.tsx`, `Instellingen.test.tsx`, `Meldingen.test.tsx`.

**Interfaces:** Consumes `useApp().featureOn`, `featureOfType`.

- [ ] **Step 1: Write the failing tests** (Vorderingen off, then Planning off): `TransactieDetail` of an outgoing booked row has no "Geld voorgeschoten" button and an incoming row has no "Koppel aan vordering"; a transaction that already has a receivable still shows its strip text ("… voorgeschoten") but not the "Bekijk in Vorderingen" link, and a repayment still shows "Terugbetaling van … telt niet als inkomen"; `Instellingen` has no Vorderingen section in its list and `/instellingen/vorderingen` shows the list; `Meldingen` with Planning off shows `"Planning staat uit · geen meldingen"` in place of the subline of the `rood` and `buffer` rows and keeps their chips; with Vorderingen off the same for `receivables`.
- [ ] **Step 2: Run:** `npx vitest run src/pages/TransactieDetail.test.tsx src/pages/Instellingen.test.tsx src/pages/Meldingen.test.tsx` → new tests FAIL.
- [ ] **Step 3: Implement:** add `&& featureOn('vorderingen')` to `canAdvance` and `canLink` (`TransactieDetail.tsx:316,339`); pass no `end` link to the `advanceStrip` when off (`strip`'s fifth parameter is optional); filter the `vorderingen` section out of `visible` in `Instellingen.tsx:1117` when off; in `Meldingen.tsx` `row(t)` replace the subline with `` `${feature.name} staat uit · geen meldingen` `` and add a dim class when `featureOfType[t.key]` is off.
- [ ] **Step 4: Run** the same suites → PASS. **Commit** `Off features hide their controls inside other pages`.

---

### Task 11: First sign-in picker (1.3-4)

**Files:** Create `web/src/pages/FirstRun.tsx`, `web/src/pages/FirstRun.css`, `web/src/pages/FirstRun.test.tsx`; Modify `web/src/App.tsx` (`AppRoutes`); Docs `analysis/screens/inloggen.md`, `analysis/screens/start.md`.

**Interfaces:** Consumes `FeatureSwitch` (Task 7), `FEATURES`, `DEFAULT_TABS`, `useApp().tabs / setTabs / online`, `Bare` from `components/ui`.

- [ ] **Step 1: Write the failing tests** (`renderAt('/', {...ME, preferences: {...ME.preferences, tabs: null}})`): shows heading `"Welkom bij Saldo"`, the line `"Altijd aan: Start, Transacties en Meer."`, the three features with their explanations, all ticked, and no tab bar or sidebar; "Doorgaan" saves `{ tabs: { order: DEFAULT_TABS.order, disabled: [] } }` and the Start page shows; unticking Planning saves `disabled: ['planning']` and the tab bar then has no Planning; a deep link (`renderAt('/vorderingen')` with `tabs: null`) opens Vorderingen after "Doorgaan"; a saved list (including the default) never shows it; offline "Doorgaan" is disabled and `"Je bent offline. Kies zodra je weer verbinding hebt."` shows.
- [ ] **Step 2: Run:** `npx vitest run src/pages/FirstRun.test.tsx` → FAIL.
- [ ] **Step 3: Implement** `FirstRun` as a `Bare` page (centred column, max 440 px, heading takes focus on mount, 48 px primary button) and make `AppRoutes` return `<FirstRun />` while `useApp().tabs === null` (hooks stay above the early return). Confirm with a search that the demo viewer is preset (Task 2) so demo mode never shows it.
- [ ] **Step 4: Run** the file plus `npx vitest run src/App src/components/Shell.test.tsx` → PASS. **Docs:** mention in `inloggen.md` and `start.md`; mark 1.3-4 done in the plan READMEs. **Commit** `Ask which features to use at the first sign-in`.

---

### Task 12: Start Vorderingen widget (1.3-5)

**Files:** Create `web/src/pages/StartReceivables.tsx`, `web/src/pages/StartReceivables.test.tsx`; Modify `web/src/pages/Start.tsx`, `web/src/pages/Start.css`, `web/src/test/helpers.tsx` (`Stub.receivables`, default an empty `ReceivableList`); Docs `analysis/screens/start.md`.

**Interfaces:**
- Produces: `ReceivablesCard({ list }: { list: ReceivableList })` (renders nothing when `list.totals.outstanding <= 0 && list.proposals.length === 0`).
- Consumes: `api.receivables({ scope, state: 'open' }, signal)`, `byPerson(list.receivables, { openOnly: true })` (`lib/receivables.ts`), `plural(n, one, more)` (`lib/categories.ts`), `eur`.

- [ ] **Step 1: Write the failing tests.** `StartReceivables.test.tsx` (use the receivable fixtures style of `Vorderingen.test.tsx`; invented names): title `"Vorderingen"` with the outstanding total; five people with money open show the top three by amount and `"en 2 anderen"`; `proposals.length === 2` shows `"2 terugbetalingen te bevestigen"` (1 → `"1 terugbetaling te bevestigen"`), none shows no such line; the whole card is a single link to `/vorderingen`; nothing outstanding and no proposal renders nothing. In `Start.test.tsx`: the request is `receivables({scope:'alles', state:'open'})` and switching the scope to `persoonlijk` requests that scope and an answer for the old scope is not shown; Vorderingen off makes no request; a failed request leaves the card out without an error; the bottom grid counts it (`.start-bottom--one` is absent with spending + receivables).
- [ ] **Step 2: Run:** `npx vitest run src/pages/StartReceivables.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** In `Start`, a `useAsync` like the spending one (key `'start:recv:' + scope`, carries its `scope`, `.catch(() => null)`), only when `featureOn('vorderingen')` and a current account exists; render the card after the spending card and add it to `slots`. The card follows `SpendingCard`'s markup (a `section` with `section-head` title and Mono total, one `Link className="card"` with rows `name` / `amount` and the proposals line with a chevron). Total label and wording as on the Vorderingen page ("Nog open"). CSS in `Start.css`. Add `receivables` to `Stub` with an empty default so every existing Start test keeps passing.
- [ ] **Step 4: Run** `npx vitest run src/pages/StartReceivables.test.tsx src/pages/Start` → PASS. Check by eye in the demo at 375 px and desktop width. **Docs:** `start.md`, mark 1.3-5 done. **Commit** `Start: Vorderingen widget`.

---

### Task 13: Release checklist and full gate (all of 1.3)

**Files:** Modify `saldo/config.yaml`, `server/cmd/saldo/main.go`, `web/package.json`, `web/package-lock.json`, `saldo/CHANGELOG.md`, `plan/README.md`, `plan/v1.3-app-features-and-transfers/README.md`, `docs/api.md`, `docs/local-testing.md`, the "Planned (1.3 …)" sections still left in `analysis/`.

- [ ] **Step 1: Version `1.3.0`** in the four files of `analysis.md` 13.7 (`saldo/config.yaml` `version`; `server/cmd/saldo/main.go` `var version` and its ldflags comment; `web/package.json`; the two `saldo-web` lines of `web/package-lock.json`). Then `grep -rn "1\.2\.0" saldo/config.yaml server/cmd/saldo/main.go web/package.json web/package-lock.json` shows only other packages' versions.
- [ ] **Step 2: `saldo/CHANGELOG.md`** gets `## 1.3.0` in the style of 1.2.0: starts with the Home Assistant **backup** sentence (migration 0029 was added), then the features (Onderdelen, off means off, first-sign-in choice for everyone once, Vorderingen widget on Start, clearer transfer wording with the new button names), "What changes for existing users" (everyone sees the picker once; nothing else changes until they switch a feature off) and the known limits (O2: budget figures stay visible with Planning off; O3: existing receivables keep counting and matching with Vorderingen off).
- [ ] **Step 3: Docs.** `plan/README.md` and the 1.3 README: statuses `built, version 1.3.0 set`; turn every remaining "Planned (1.3 …)" note in `analysis/` into present tense (`grep -rn "Planned (1.3" analysis`); `docs/local-testing.md` gets a short "1.3" checklist (switch Planning off, see tab/Start/alerts/page change; first-sign-in picker with a fresh user; Vorderingen widget in the demo).
- [ ] **Step 4: The full gate.** `cd server && go vet ./... && go test ./...` → PASS; `cd web && npm run typecheck && npm test && npm run build` → PASS. Search `grep -rn "Is een overschrijving" web/src` → nothing.
- [ ] **Step 5: By hand, once, in the demo** (375 px and desktop): switch Planning off → tab, Start chart, alert, hero link and `/planning` all change, "Aanzetten" restores; reorder tabs and reload (order kept); a fresh user sees the picker; the Vorderingen card links to Vorderingen. Report what was and was not checked.
- [ ] **Step 6: Commit** `Version 1.3.0: app features, first sign-in choice, Vorderingen widget, clearer transfers` (no push, no merge unless the user asks).

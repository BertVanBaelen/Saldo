# 1.3-1 · Onderdelen: features on and off, tab order

| | |
|---|---|
| Version | [1.3 App features and clearer transfers](README.md) |
| Status | built 10 Dec 2026 (version 1.3.0 set; reviewed once at the end, see the version README) |
| Size | M |
| Features | FEAT-1 |
| Concepts | app-shell, user-and-visibility |
| Depends on | – (1.2 is merged: migration 0029 follows 0027 and 0028 on main) |

## Goal
Each user chooses which optional features are on (Overzicht, Planning, Vorderingen) and in what order the tabs stand. An off feature leaves the tab bar, the sidebar and Start, and opens a short "staat uit" screen when a link or bookmark leads to its page. The choice follows the user to every device.

Not in this phase: stopping the notifications and hiding the controls inside other pages ([1.3-3](03-off-means-off.md)), the choice at the first sign-in ([1.3-4](04-first-login-picker.md)), the Vorderingen widget ([1.3-5](05-start-vorderingen-widget.md)).

## What a feature is
A feature is a part of the app with its own tab that the others do not need to work. Start, Transacties and Meer are not features in this sense: Start is the way home, Transacties is the data that Overzicht, the alerts and the account pages drill into, Meer is the road to this setting.

| Feature | Tab | On Start | Notifications (1.3-3) |
|---|---|---|---|
| Overzicht | yes | the "Uitgaven <maand>" card | `week`, `month` |
| Planning | yes | the "Komende maanden" chart, the planning alerts, the link on the "Saldo nu" label | `rood`, `buffer` |
| Vorderingen | yes | the new widget (1.3-5) | `receivables` |

## Current state (checked in the code, 10 Dec 2026)
- **One list feeds both bars.** `web/src/app/nav.ts` has 12 items in `NAV`. Six have `tab: true` (Start, Transacties, Overzicht, Planning, Vorderingen, Meer); five have `side: 'main'` (the same without Meer); six have `side: 'beheer'`. `Meer` has no `side`: on desktop it is the user block at the bottom of the sidebar.
- **Rendering.** `Shell.tsx` draws the phone bar from `NAV.filter(n => n.tab)` and the sidebar from `NAV.filter(n => n.side === 'main')` and `'beheer'`. A third use, the `TABS` set, remembers the last location and scroll position per primary tab; it stays on the full list.
- **Layout needs no work for the bars.** The phone bar is a grid with `grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr)` (`styles/components.css`, `.tabbar`): fewer tabs simply get wider.
- **Start is built from separate widgets** (`pages/Start.tsx`): the alerts (`Alerts`), the hero (`SingleHero` / `MultiHero`, whose label links to `/planning`), `StartForecast` (its own request, `api.planning(scope, 3)`, a link to `/planning`), `SpendingCard` (its own request, `api.reportMonths` and `api.categories`, a link to `/overzicht`), then the personal and shared account sections. The bottom grid counts its slots (`slots`, `start-bottom--one`); the top grid (`.start-top`) is two equal columns from 1024 px and has no one-column variant yet.
- **Planning alerts come from the server.** `listAlerts` (`server/internal/server/handlers.go`) calls `planningAlerts` (a forecast per current account) and hands the result to `Store.Alerts`. They carry `type: 'planning'`.
- **Preferences already exist, per user, on the server.** `users.last_scope` and `users.theme` (migration 0001), read by `users.Get` into `users.Preferences{Scope, Theme}`, changed by `users.SetPreferences`, served inside `GET /api/me` as `preferences` and written by `PUT /api/me/preferences`. The web side is `api.savePreferences`, `AppContext.save()` (it does nothing offline) and `types.ts` `Preferences`.
- **Other pages link into these pages and keep working:** Start → `/planning` and `/overzicht`, a transaction → `/vorderingen?uitgave=<id>`, `LinkToReceivable` → `/vorderingen`, push notifications carry URLs such as `/planning?maand=2026-12`. That is why an off page needs a screen of its own (decision 7).
- **Where a settings row fits.** `Meer.tsx` has an "App" list with Instellingen, Meldingen and a disclosure row Weergave (theme); Instellingen and Meldingen are rows that open their own screen. The desktop reaches the same page from the sidebar user block.
- The analysis page `analysis/concepts/app-shell.md` still says five tabs; the code has six since 1.1 (Vorderingen). Fix it in this phase.

## Options considered
**Where the setting lives**

| | Where | For | Against |
|---|---|---|---|
| **Server, per user (chosen)** | a column on `users`, next to `theme` and `last_scope` | the same on every device; the server can read it (the notification mute of 1.3-3 needs that); "first sign-in" is per person, not per device | a migration, an API field, validation |
| Per device | `localStorage` (like `saldo.recentCategories.<id>`) | no migration, no API | set up again on every device; the server cannot mute notifications; the first-sign-in step would repeat on every device |
| Two lists (phone and desktop) | two columns | a lean phone bar with a full sidebar | twice the UI and validation for a small gain |

**What "off" does to Start** (the user chose "off means off", 10 Dec)

| | Rule | Verdict |
|---|---|---|
| A | A widget shows only while its feature is on, no exceptions | **Chosen**, worded as a feature switch so it is a deliberate choice and not a side effect of the layout |
| B | Informational widgets follow, warnings stay | Rejected: a "Planning staat uit" that still warns is not off |
| C | A separate list of Start widgets | Rejected: a second concept for a small gain |
| D | A follow-by-default override switch per widget | Rejected for now; it can be added on top later |

## Decisions (my calls unless marked; see the table in the version README)
1. **Switchable:** `overzicht`, `planning`, `vorderingen`. Start, Transacties and Meer cannot be switched off.
2. **Order.** The list covers the five main tabs: Start, Transacties, Overzicht, Planning, Vorderingen. **Meer is not in the list**: it is always shown, last on the phone, and is the road back to this setting. Start can move.
3. **Storage.** One nullable column `users.nav_tabs TEXT` holding JSON `{"order": [...], "disabled": [...]}`. **`NULL` means "never chosen"** (1.3-4 uses it to ask once); a saved list always exists after that, and "Standaard herstellen" writes the default list (today's order, nothing disabled), never `NULL`. Migration `0029_user_nav_tabs.sql`, additive, without a `CHECK` (no migration uses JSON functions; `users.Get` treats unreadable text as `NULL`).
4. **Strict on write, forgiving on read.** The server accepts a full permutation of the five ids in `order` and `disabled` as a subset of the three feature ids. Both the server (`users.Get` and `DisabledFeatures`) and the web app (`resolveTabs`) merge on read: unknown ids are dropped and ids the stored list lacks are appended in default order and **on**. So a feature added in a later version is not silently off for users who already saved a list.
5. **Off is a display and notification choice, not a permission.** No data is deleted or recalculated, no number changes, the API answers as before.
6. **Start.** With Planning off: no "Komende maanden" chart and no request for it, no alert of type `planning`, the "Saldo nu" label is plain text and not a link; the top grid gets a one-column variant (`start-top--one`) so the hero spans the row. With Overzicht off: no "Uitgaven" card and no request for it; the bottom slot count follows. The planning alerts are removed in the web app here; the server stops computing them in 1.3-3.
7. **The "staat uit" screen.** A guard in `AppRoutes` uses `screenOf(pathname)` (the first path segment, so `/planning/instellen` and `/overzicht/bon/...` are caught too). It shows "Planning staat uit" with "Je hebt dit onderdeel uitgezet. Zet het weer aan om het te gebruiken." and two actions: "Aanzetten" (saves the list, then the page opens) and a link "Naar Start". "Aanzetten" is disabled offline. The idle preload of the lazy chunks skips off features.
8. **Where it is edited (changed 10 Dec 2026 at the user's request, D14).** Meer › App gets a row **Onderdelen** (sub line "Wat je gebruikt en in welke volgorde") that opens its **own screen** `/onderdelen`, like Instellingen and Meldingen (phone: a back link to Meer; desktop: it is in the sidebar's Beheer group). The screen has two sections (the second one added at the user's request, D14): **In gebruik**, the tabs that are on in the saved order, and, only when something is off, **Uitgeschakeld**, the tabs that are off (dimmed, no handle, not draggable). Turning a switch moves the row to the other section; an item that is turned off keeps its slot in the saved `order`, so turning it on again puts it back where it was (no change to the stored shape). Each row in "In gebruik" has, at the start, a **drag handle** (a three-lines icon, 44 px), then the icon, the name with a one-line explanation, and the switch. The order changes by dragging the handle: with a finger, with the mouse and with the keyboard (Enter on the handle, arrow keys, Enter), with the screen reader announcing it (React Aria's drag and drop; no extra dependency). The switches of Start and Transacties are on and disabled with the note "Altijd aan"; under the list a line says "Meer staat altijd onderaan" and a text button "Standaard herstellen" resets. The first version of this analysis had an inline row with up and down buttons; the buttons are gone.
9. **Saved at once, like the theme.** While offline the controls are disabled, in line with the offline banner ("Wijzigen kan weer zodra je verbinding hebt").
10. **One copy of the explanations.** `app/features.ts` holds the three features with their id, Dutch name and explanation; this row and the first-sign-in step (1.3-4) both read it:
    - Overzicht: "Zie per maand, kwartaal of jaar wat je verdient, uitgeeft en spaart, per categorie."
    - Planning: "Zie hoe elke komende maand eindigt, met terugkerende posten, budgetten en waarschuwingen vooraf."
    - Vorderingen: "Hou bij wie je nog geld schuldig is nadat je voor anderen betaalde, en wanneer het terugkomt."

## API
`PUT /api/me/preferences` gets a third optional field next to `scope` and `theme`:

```json
{ "tabs": { "order": ["start", "transacties", "overzicht", "planning", "vorderingen"], "disabled": ["vorderingen"] } }
```
An absent `tabs` leaves the stored list as it is; `tabs: null` behaves the same (a Go pointer cannot tell them apart), and the client never sends it: "Standaard herstellen" writes the default object. `GET /api/me` answers `preferences.tabs` as the object, or `null` until the user has chosen. Errors are Dutch `apperr.Invalid` messages: an unknown id, an id twice or missing, a disabled id that is not a feature (Start, Transacties). The message "Geef een weergave of een thema op." of `SetPreferences` must mention the tabs too.

## Steps
1. **Migration and users package.** `0029_user_nav_tabs.sql`; in `server/internal/users/users.go` a `TabIDs` list and a `FeatureIDs` list (next to `Scopes` and `Themes`), a `Tabs` type, validation, `Get` reading the column and `SetPreferences` writing it (it now takes three optional values: use the optional-field pattern, not a third pointer).
2. **Handlers.** `putPreferences` body and `meBody` in `server/internal/server/handlers.go`.
3. **Web data.** `types.ts` (`Preferences.tabs`), `api.ts`, `app/features.ts` (the feature list with its copy) and a pure `orderedTabs(tabs)` / `featureOn(tabs, id)` in `app/nav.ts` (merge on read), `AppContext` (`tabs`, `setTabs`, `featureOn`; same optimistic pattern as `setTheme`).
4. **Shell.** `TabBar` and the main group of `Sidebar` render the ordered, enabled tabs instead of `NAV.filter(...)`; Meer stays last. `TABS` and `screenOf` keep the full `NAV`.
5. **The guard and the screen.** A `FeatureOff` component and the check in `AppRoutes`; the idle preload skips off features.
6. **Start.** Hide the forecast chart, the planning alerts, the spending card and the hero link as in decision 6; no request for what is hidden; `start-top--one` in `Start.css`.
7. **The Onderdelen screen** (`pages/Onderdelen.tsx`, lazy like Meldingen, route `/onderdelen`, nav entry in the Beheer group) and a plain link row in `Meer.tsx`; the drag handles use React Aria's `GridList` with `useDragAndDrop`.
8. **Docs.** `docs/api.md` ("`PUT /api/me/preferences`" and the `GET /api/me` sample), `analysis/concepts/app-shell.md` (six tabs, features), `analysis/screens/meer.md` (the Onderdelen row), `analysis/screens/start.md` (widgets follow features), `saldo/CHANGELOG.md`, `plan/README.md`.

## Tests (brief per step; one full run at the end)
- **users:** `NULL` before a choice; a saved list round-trips; unknown id, duplicate, missing id and a disabled Start or Transacties are refused with the Dutch message; unreadable text in the column reads as `NULL`; a `PUT` with only `theme` leaves the tabs alone.
- **server API:** `GET /api/me` shows the list after a `PUT`; privacy probe: a user's list never appears for another user (the existing preference probes in `privacy_test.go` and `server_test.go` are the model).
- **web unit:** `orderedTabs` / `featureOn` for the default, a custom order, a disabled feature, an unknown id (dropped), a missing id (appended, on).
- **Shell:** the bar and the sidebar follow the order; an off feature is absent from both; Meer is last; scroll memory still works for the remaining tabs.
- **Guard:** `/planning`, `/planning/instellen` and `/overzicht/bon/...` show the "staat uit" screen when off; "Aanzetten" saves and opens the page; offline it is disabled.
- **Start:** with Planning off no chart, no planning alert, no forecast request, plain "Saldo nu" label; with Overzicht off no spending card and no report request; both off still shows hero and accounts.
- **Meer (no test file exists yet):** the row opens, a switch and an arrow call `savePreferences` with the full list, Start's and Transacties' switches are disabled, "Standaard herstellen" writes the default, controls are disabled offline.
- **By hand, once:** demo at 375 px and 360 px with six, four and two tabs; desktop with the hero alone; light and dark; keyboard only through the row.

## Risks and known limits
- **Two lists of ids** (the server's `TabIDs` / `FeatureIDs` and the web `NAV` / `features.ts`) must stay in step: a comment on both, and the merge on read keeps a new web feature from breaking old saved lists.
- Hiding the hero link makes Planning unreachable from Start on purpose; the user can turn it back on under Meer › Onderdelen.
- The offline behaviour of the row differs from the theme switch (which works locally offline); it follows the banner's promise instead.

- **Last write wins across devices.** Every change sends the whole list (saves on one device are sent in order). A device that loaded the list before another device changed it writes its older list back on its next change. Acceptable for a per-person setting; an etag would fix it if it ever bites.

## Done when
A user can switch Overzicht, Planning and Vorderingen off and on, reorder the tabs, sees the change at once, finds it unchanged on another device, can restore the default, and cannot switch off Start, Transacties or Meer. An off feature is gone from the bar, the sidebar and Start (and nothing for it is requested), and its page says it is off with a way back. The full gate is green.

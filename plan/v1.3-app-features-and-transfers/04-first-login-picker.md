# 1.3-4 · First sign-in: choose your features

| | |
|---|---|
| Version | [1.3 App features and clearer transfers](README.md) |
| Status | built 10 Dec 2026 (version 1.3.0 set; reviewed once at the end, see the version README) |
| Size | S |
| Features | FEAT-3 |
| Concepts | app-shell, authentication, user-and-visibility |
| Depends on | [1.3-1](01-onderdelen.md) (the setting and the feature copy) |

## Goal
The first time someone signs in, Saldo asks which features they want to start with and says in one line what each does. The choice is the same list that Meer › Onderdelen edits later.

## Current state (checked in the code, 10 Dec 2026)
- After sign-in the page goes to `?terug=` or Start (`nextPath` in `Inloggen.tsx`). The app then loads `GET /api/me` in `Gate` (`App.tsx`) and renders `AppProvider` around `AppRoutes`, so the viewer and `preferences` are known before any page.
- There is a first-run screen already, but for another thing: when the user has no accounts yet, Start shows the card "Welkom bij Saldo" with three steps (`Welcome` in `Start.tsx`).
- Sign-in pages and other pages without navigation use `Bare` from `components/ui`.
- In demo mode `/api/me` answers at once and nobody sees sign-in. The web tests build a viewer in `web/src/test/helpers.tsx`. The demo users have no saved list either (changed 14 Dec 2026 at the user's request): a fresh demo opens on the picker, like every existing user after the update.

## Decisions (my calls unless marked; see the table in the version README)
1. **"Never chosen" is `preferences.tabs === null`** (1.3-1, decision 3). No extra column and no flag. A reset in Onderdelen writes the default list, so it never brings the step back.
2. **It is per person, not per device**, because it lives on the server: a second phone does not ask again.
3. **Where.** In `AppRoutes`, which already sits inside `AppProvider`: while `tabs` is `null` it renders the picker (a bare page, no sidebar or tab bar) instead of the routes. The address does not change, so a deep link (`?terug=`, a push link) opens its page right after "Doorgaan". The picker comes before the "Welkom bij Saldo" card of an empty Start.
4. **Content.** A heading, one line, the always-on features, and one switch per feature with its explanation from `app/features.ts` (the single copy shared with Onderdelen):

```
Welkom bij Saldo
Kies wat je wilt gebruiken. Later wijzigen kan onder Meer › Onderdelen.
Altijd aan: Start, Transacties en Meer.

[x] Overzicht    Zie per maand, kwartaal of jaar wat je verdient, uitgeeft
                 en spaart, per categorie.
[x] Planning     Zie hoe elke komende maand eindigt, met terugkerende posten,
                 budgetten en waarschuwingen vooraf.
[x] Vorderingen  Hou bij wie je nog geld schuldig is nadat je voor anderen
                 betaalde, en wanneer het terugkomt.
                                                  [ Doorgaan ]
```
5. **Everything is ticked by default.** Skipping is safe, and switching something off is a deliberate act. "Doorgaan" saves `{order: <default>, disabled: [<unticked>]}` through the same `PUT /api/me/preferences` as Onderdelen.
6. **Existing users see it once** after the update (you and Partner): they have `NULL` too, so the step doubles as a "what is new". The alternative is a migration that fills "all on" for them; not chosen.
7. **Offline.** "Doorgaan" is disabled and a line says "Je bent offline. Kies zodra je weer verbinding hebt." The app cannot be used before the choice is saved, which is the same as being unable to load `me`.
8. **Accessibility.** The heading takes focus on open; each switch is labelled by the feature name and described by its explanation; "Doorgaan" is a 48 px primary button; the page works at 360 px and at desktop width (a centred column of at most 440 px, like the sign-in pages).
9. **Demo and tests.** The viewer of `web/src/test/helpers.tsx` gets a saved default list, or every web test would open the picker; one test per outcome opens it on purpose. The demo users do NOT get one (changed 14 Dec 2026, the user's request: a fresh demo should show the first-sign-in page); the server tests expect `"tabs": null` for the demo users.

## Steps
1. **Component.** A `FirstRun` page in `web/src/pages/` (and its CSS) on `Bare`, reading `FEATURES` from `app/features.ts` and saving through `AppContext.setTabs`.
2. **Hook it in.** `AppRoutes` renders it while `tabs === null`.
3. **Fixtures.** The test helper gets a default list (the demo users do not, see decision 9); check that the existing suites that mount `AppRoutes` or `Shell` still pass.
4. **Docs.** `analysis/screens/inloggen.md` (what happens after the first sign-in), `analysis/screens/start.md`, `saldo/CHANGELOG.md` (say that everyone sees the step once), `plan/README.md`.

## Tests (brief per step; one full run at the end)
- With `tabs` null the picker shows, with all three switches on, and the routes do not; "Doorgaan" saves the ticked set and the requested page opens.
- Unticking Planning saves `disabled: ['planning']` and the tab bar has no Planning afterwards.
- A saved list (including the default) never shows the picker; "Standaard herstellen" does not bring it back.
- Offline "Doorgaan" is disabled; a failed save is toasted and not rolled back, as for the theme: the picker returns on the next load.
- Keyboard: focus on the heading, switches reachable, "Doorgaan" last.

## Done when
A new user, and an existing user once, meets the picker before the first screen, sees what each feature is, and lands on their page with only the chosen features visible. Nobody sees it twice. The full gate is green.

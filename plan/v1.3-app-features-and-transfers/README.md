# Version 1.3 · App features and clearer transfers

**After this version you can** switch the optional features of Saldo (Overzicht, Planning, Vorderingen) on or off and order your tabs. A feature that is off is off everywhere: its tab, its widgets and alerts on Start, its notifications and its page. At your first sign-in Saldo asks which features you want to start with, with a line of explanation each. Start gets a Vorderingen widget, and a transaction and Overzicht say plainly what a transfer between your own accounts does.

Status: **built, version 1.3.0 set** (10 December 2026). The five phases were built by parallel agents on branch `v1.3-app-features` (uncommitted when this was written), each with its own unit tests, then one full test run (Go and web) and one independent review of the whole branch. Open: O1 (the planning type "Overschrijving"), and the known limits below.

## Why (the user's words, 10 Dec 2026, translated)
1. *"I want to be able to disable tabs and control the order."* The phone bar has six tabs (about 59 px each at 360 px) and not everyone uses all of them, Vorderingen for example. The user then asked to **word it as "app features" that you can disable**, with an effect on the widgets of Start too, and answered "yes" to **fully off**: when a feature is off its notifications stop and its page is blocked as well, not only its tab and widgets.
2. *"I want to review the 'overschrijving' part of the application. I do not understand this and I do not know if it is needed or what it does."* The review (below, and in [1.3-2](02-clearer-transfer-wording.md)) found that the behaviour is needed and the wording is not clear. So the answer is clearer words, not a different mechanism.
3. *"When someone logs in for the first time it should ask which features should be active to start with, with a little explanation."*
4. *"Also make a widget for Vorderingen."*

## What the review of "overschrijving" found
"Overschrijving" (a bank transfer) appears in four different places, which is why it is confusing:

| # | Where | What it is | Verdict |
|---|---|---|---|
| 1 | Automatic detection (`visibleTx`, `reportBucket`) | Money between your own accounts is recognised and left out of income and expenses, shown as Gespaard, or as "Naar gedeelde rekening", depending on the view | **Needed.** Without it, a €450 contribution counts as an expense on one side and as income on the other |
| 2 | The buttons "Is een overschrijving" / "Is geen overschrijving" / "Terug naar automatisch" on a transaction | A per-user override of 1. Without a partner row it simply leaves the row out of Overzicht | **Needed, but misnamed**: it works as "do not count this" |
| 3 | The planning item type "Overschrijving naar / van" | In the forecast it is treated exactly like an expense or an income; only the label "· overschrijving", the prefill of a detected suggestion and "no category" differ | **Cosmetic.** Decided 14 Dec (O1): left as it is, not in 1.3 |
| 4 | Labels: the income row "Overschrijvingen", the footnote "tellen per rekening mee, maar niet in het totaal samen", the card on a manual account | Display of 1 | Follows 1 |

## Features
| Id | Feature | Phase |
|---|---|---|
| FEAT-1 | Switch Overzicht, Planning and Vorderingen on or off per user and order the tabs; an off feature leaves the tab bar, the sidebar and Start, and its page says it is off | [1.3-1](01-onderdelen.md) |
| FEAT-2 | Off means off: the notifications of an off feature stop, and its controls inside other pages are hidden; nothing is deleted and no number changes | [1.3-3](03-off-means-off.md) |
| FEAT-3 | The first sign-in asks which features to start with, each with a short explanation | [1.3-4](04-first-login-picker.md) |
| START-1 | A Vorderingen widget on Start: what is still owed, by whom, and repayments to confirm | [1.3-5](05-start-vorderingen-widget.md) |
| XFER-1 | Say plainly what a transfer between your own accounts does: new labels, notes and button names on the transaction, in Overzicht and in Categorieën, with no change to the numbers | [1.3-2](02-clearer-transfer-wording.md) |

## Phases
| Phase | Title | Size | Features | Depends on | Status |
|---|---|---|---|---|---|
| [1.3-1](01-onderdelen.md) | Onderdelen: features on and off, tab order | M | FEAT-1 | – (1.2 is merged; migration 0029 is next) | built |
| [1.3-2](02-clearer-transfer-wording.md) | Clearer transfer wording | S | XFER-1 | – (1.2 is merged) | built |
| [1.3-3](03-off-means-off.md) | Off means off: notifications and in-page controls | S | FEAT-2 | 1.3-1; after 1.3-2 (same file) | built |
| [1.3-4](04-first-login-picker.md) | First sign-in: choose your features | S | FEAT-3 | 1.3-1 | built |
| [1.3-5](05-start-vorderingen-widget.md) | Start: Vorderingen widget | S | START-1 | 1.3-1 (both edit `Start.tsx`) | built |

Sizes: **4 S · 1 M**.

**Build order.** 1.3-1 first: it holds the setting that 1.3-3, 1.3-4 and 1.3-5 read. 1.3-2 is independent and can run next to it (different files). After 1.3-1, phases 1.3-3, 1.3-4 and 1.3-5 do not depend on each other; the two clashes are files: 1.3-2 before 1.3-3 (`TransactieDetail.tsx` and its test), 1.3-1 before 1.3-5 (`Start.tsx`). One release, `1.3.0`; keep the `-dev` suffix until all five are verified.

## Decisions and open questions
"User" means the user said it; "my call" was a proposal written down so it could be rejected. The user approved the whole analysis on 10 Dec 2026, so every "my call" below is confirmed.

| # | Decision | Who | Status |
|---|---|---|---|
| D1 | Switch app features on and off and order the tabs (first asked as "disable tabs") | user | decided |
| D2 | Off means off: tab, Start widgets and alerts, notifications and page | user ("yes", 10 Dec) | decided |
| D3 | The first sign-in asks which features to start with, with a short explanation | user | decided |
| D4 | A Vorderingen widget on Start | user | decided |
| D5 | Transfers: relabel only (option A). Not a new "exclude" flag (B), not both (C). Reasons in [1.3-2](02-clearer-transfer-wording.md) | user ("ok that is good", 10 Dec) | decided |
| D6 | Switchable: Overzicht, Planning, Vorderingen. Start, Transacties and Meer are always on: Transacties is the data the others drill into | my call | confirmed (10 Dec) |
| D7 | One list per user for the phone bar and the sidebar's main group; Meer fixed last on the phone; Start can move; Beheer pages untouched | my call | confirmed (10 Dec) |
| D8 | Stored on the server per user (`users.nav_tabs`); `NULL` means "never chosen", which is what triggers the first sign-in step | my call | confirmed (10 Dec) |
| D9 | The settings entry is called "Onderdelen" and sits under Meer › App; "Standaard herstellen" writes the default list. How it is edited: see D14 (the up and down buttons of the first version are replaced) | my call | confirmed (10 Dec) |
| D10 | Off is a display and notification choice, not a permission: no data is deleted, no number changes, the API stays reachable | my call | confirmed (10 Dec) |
| D11 | Existing users (you and Partner) see the first-sign-in step once after the update; everything is ticked by default | my call | confirmed (10 Dec) |
| D12 | The widget rules of [1.3-5](05-start-vorderingen-widget.md) | my call | confirmed (10 Dec) |
| D13 | The Dutch wording of [1.3-2](02-clearer-transfer-wording.md) and the explanations of [1.3-1](01-onderdelen.md) | my call | confirmed (wording may still change in review) |
| D14 | Onderdelen is its **own screen** (/onderdelen, a link row in Meer › App, in the desktop sidebar''s Beheer group) with a **drag handle** (three lines) at the start of each row to change the order, instead of an inline panel with up and down buttons; turned-off items sit in a separate section "Uitgeschakeld" at the bottom, without a handle (they keep their slot in the saved order). Drag and drop through React Aria (already a dependency; touch, mouse, keyboard and screen reader) | the user''s request (10 Dec, after the first build) | confirmed |
| D15 | The Vorderingen card on Start keeps "Ongedaan maken" after "Koppelen". It saves the payment as rejected, so that payment is not proposed again (it can still be linked by hand in Vorderingen); there is no undo after "Niet dit" (the API cannot remove a rejection) | my call | confirmed (14 Dec) |
| D16 | The demo users start without a saved tab list: a fresh demo opens on the first-sign-in page, like every existing user after the update | the user's request (14 Dec) | confirmed |
| O1 | Should the planning item type "Overschrijving" go (merge into "Gewone uitgave" / "Gewone inkomst")? It changes no number | decided 14 Dec: **not in 1.3**, left as it is; it may come back as its own small change | closed for 1.3 |
| O2 | With Planning off, budget figures in Overzicht and the budget row in Categorieën stay visible: they are category data, not the Planning screen | my call (known limit) | confirmed (10 Dec) |
| O3 | With Vorderingen off, receivables that already exist keep counting in reports and their automatic repayment matching keeps running; only new ones cannot be made | my call (known limit) | confirmed (10 Dec) |

## Non-goals
- No change to how transfers are detected, paired or summed, and no API or database change for XFER-1.
- No new "exclude from Overzicht" flag (option B of 1.3-2): the manual override already does that when no partner row exists.
- No hiding of the Beheer pages (Rekeningen, Bankkoppelingen, Categorieën, Importeren, Meldingen, Instellingen): on the phone they already sit under Meer.
- Off is not a permission and not a delete: no data is removed or recalculated, and the API stays as it is.
- No per-device lists, no renaming of tabs, no admin-set features for other users, no separate list of Start widgets.
- The inner tabs of Planning and Categorieën are not touched.

## Working agreement
As in 1.2 (the user's standing preference): brief, targeted tests per step, **one full run at the end** (`go test ./...`, web typecheck, vitest, build); the analysis, the phase files, `plan/README.md`, `docs/api.md` and `saldo/CHANGELOG.md` are kept current as the scope changes, not only at the end; the ponytail rule (smallest change that fully works, house components, no new dependency); Dutch UI text, English code and docs; invented data only.

## Release
Add-on version `1.3.0`. Migration `0029` is additive (one nullable column, no rewritten row), but the usual Home Assistant backup before updating applies. Keep the `-dev` suffix on `saldo/config.yaml` until all phases are verified.

## Concepts
app-shell, user-and-visibility, notification, internal-transfer, transaction, scope, period-overview.

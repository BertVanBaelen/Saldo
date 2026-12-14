# 1.3-3 · Off means off: notifications and in-page controls

| | |
|---|---|
| Version | [1.3 App features and clearer transfers](README.md) |
| Status | built 10 Dec 2026 (version 1.3.0 set; reviewed once at the end, see the version README) |
| Size | S |
| Features | FEAT-2 |
| Concepts | notification, user-and-visibility, app-shell |
| Depends on | [1.3-1](01-onderdelen.md) (the setting); merge after [1.3-2](02-clearer-transfer-wording.md) (both edit `TransactieDetail.tsx` and its test) |

## Goal
The user chose that an off feature is off everywhere (decision D2). 1.3-1 removes its tab, its Start widgets and alerts, and blocks its page. This phase finishes the job: its notifications stop, the server stops computing its Start alert, and its controls inside other pages are hidden. Nothing is deleted and no number changes.

## Current state (checked in the code, 10 Dec 2026)
- **Notifications have one choke point.** `Service.Deliver(ctx, now, m)` in `server/internal/notify/deliver.go` receives every message with its type (`TypeByKey(m.Type)`) and user. It already drops a message that is expired or that the user can no longer see (`Result.Dropped`), and per channel it writes a **suppressed** row when a channel is off, "so turning it on later never replays".
- **Types by feature** (`notify/types.go`, `Types`): `TypeRood`, `TypeBuffer` → Planning; `TypeWeek`, `TypeMonth` → Overzicht; `TypeReceivables` → Vorderingen. The settings *group* of the Vorderingen reminder is "transacties" (next to `TypeCat`), so the map is by type, not by group. All other types (bank, gedeeld, categorise, device) belong to no switchable feature and are never muted.
- **The planning alert of Start** is computed per request: `listAlerts` calls `planningAlerts`, a forecast per current account.
- **Vorderingen shows up outside its own page** (search "receivable" and "vordering" in `web/src`, about 125 mentions in 23 files; the ones that matter): on a transaction (`TransactieDetail.tsx`: the advance editor `AdvanceEditor`, `LinkToReceivable` on an incoming row, the link `/vorderingen?uitgave=<id>`, `ReceivablePeopleSheet`), one mention in `Transacties.tsx`/`.css`, and the reminder section of `Instellingen.tsx` (`ReminderSheet`, "Vorderingen: when the weekly reminder comes").
- **Numbers.** Receivables already recorded count in reports and the forecast as a net own expense (docs/api.md, "Derivation"). Budgets and recurring items of Planning shape the Overzicht budget figures.

## Decisions (my calls; see the table in the version README)
1. **The mute lives in `Deliver`.** A message whose type belongs to an off feature is treated as if both channels were off: suppressed rows, nothing sent, nothing replayed when the feature is turned on again (the same rule as a channel that is off). The scheduled triggers still run; they deliver nothing. A builder may also skip the forecast work of an off user inside the planning trigger if it is cheap.
2. **The per-type choices stay.** The user's Meldingen chips are never changed by the feature switch: "off" is a master mute that sits above them, and turning the feature back on restores exactly what they were.
3. **The server stops computing the planning alert** for a user with Planning off (`listAlerts` skips `planningAlerts`): one forecast per account less on every Start load.
4. **Meldingen says so.** On the Meldingen screen the rows of an off feature (the Planning group, the Overzicht group, and the Vorderingen row) are shown dimmed with "Planning staat uit · geen meldingen" and keep their chips.
5. **Vorderingen controls inside other pages are hidden** when Vorderingen is off: the advance editor and the link-to-receivable controls on a transaction, the link to Vorderingen, and the reminder section of Instellingen. What explains an existing number stays: a transaction that already has a receivable keeps its read-only note ("Terugbetaling van … telt niet als inkomen"), because it explains why a figure is what it is.
6. **Limits kept on purpose (O2, O3 of the version README).** With Vorderingen off, receivables that exist keep counting in reports and their automatic repayment matching keeps running, only new ones cannot be made; with Planning off, budget figures in Overzicht and the budget row in Categorieën stay visible. "Off" hides and silences; it never changes a figure.

## Steps
1. **Users helper.** `users.DisabledFeatures(ctx, db, user)` (a set of the disabled ids; empty for `NULL`), built on 1.3-1's `Tabs`.
2. **Type → feature map** in `server/internal/notify/types.go` (one small table next to `Types`), and the check in `Deliver` after the visibility check.
3. **`listAlerts`** skips `planningAlerts` for a user with Planning off.
4. **Web.** Hide the Vorderingen controls and the Instellingen reminder section when `featureOn('vorderingen')` is false; the Meldingen notes of decision 4.
5. **Docs.** `analysis/concepts/notification.md` (a line under "Types and defaults": an off feature mutes its types), `docs/api.md` (the alert list and the notifications note), `saldo/CHANGELOG.md`, `plan/README.md`.

## Tests (brief per step; one full run at the end)
- **notify:** a `rood` message for a user with Planning off is suppressed on both channels and never sent; the same message for a user with Planning on is sent; turning Planning on later does not replay it; a bank or device message is never muted; a `receivables` message for a user with Vorderingen off is suppressed; the user's chips are unchanged.
- **API:** `GET /api/alerts` has no `planning` alert for a user with Planning off and still has the bank and consent alerts; another user's setting never changes my alerts (privacy suite).
- **Web:** `TransactieDetail` has no advance editor or link-to-receivable with Vorderingen off and keeps the read-only note of an existing receivable; `Instellingen` has no reminder section; `Meldingen` shows the notes and keeps the chips.

## Done when
With Planning, Overzicht or Vorderingen off, no push or e-mail of that feature goes out, Start's planning alert is not computed, Vorderingen controls are gone from the transaction and from Instellingen, Meldingen says why its rows are silent, and no figure anywhere has changed. The full gate is green.

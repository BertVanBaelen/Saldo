# 1.3-5 · Start: Vorderingen widget

| | |
|---|---|
| Version | [1.3 App features and clearer transfers](README.md) |
| Status | built 10 Dec 2026 (version 1.3.0 set; reviewed once at the end, see the version README) |
| Size | S |
| Features | START-1 |
| Concepts | scope, shared-account, transaction |
| Depends on | [1.3-1](01-onderdelen.md) (it hides with the feature; both edit `Start.tsx`) |

## Goal
Start shows what is still owed to you, by whom, and whether a repayment waits for confirmation, without opening Vorderingen. It follows the Start scope and disappears when Vorderingen is off.

## Current state (checked in the code, 10 Dec 2026)
- **The data exists.** `GET /api/receivables[?scope=&account=&state=open|all]` answers `receivables`, `proposals` and `totals` (`owed`, `linked`, `paid`, `forgiven`, `outstanding`). `state=open` leaves out the settled ones; `scope` takes `alles`, `persoonlijk`, `gedeeld`. A read-only member gets `proposals: []`. The web call is `api.receivables({ scope, state: 'open' })`.
- **A helper exists.** `byPerson(receivables, { openOnly: true })` in `web/src/lib/receivables.ts` groups the open shares per person with their outstanding amount; `progress()` and `stateLabel()` are there too.
- **The Vorderingen page** shows a summary card (`totals.outstanding`, a progress bar), the repayment proposals and the list per person or per expense. The widget is a glance at the first part, with a link to the rest.
- **Start already has the pattern**: `SpendingCard` and `StartForecast` are sections with their own request through `useAsync`, a skeleton while loading, and a failed request leaves the card out. The bottom grid counts its slots (`slots`, `start-bottom--one`) and is an auto-fit grid from 1024 px (`minmax(280px, 1fr)`), so a fourth card fits.
- **No Vorderingen widget or alert exists on Start today.**

## Decisions (my calls; see the table in the version README)
1. **What it shows.** The section title "Vorderingen" with the outstanding total on the right (Mono, like the spending card's total); a card with the top three people by outstanding amount (name and amount), "en 2 anderen" when there are more, and a line "1 terugbetaling te bevestigen ›" when proposals wait. The label of the total follows the Vorderingen summary (read it when building).

```
Vorderingen                              € 65,00
┌──────────────────────────────────────────┐
│ Bram                           € 15,00   │
│ Anna                           € 50,00   │
│ 1 terugbetaling te bevestigen          ›  │
└──────────────────────────────────────────┘
```
2. **When it shows.** Only when something is outstanding or a proposal waits. No empty card and no "geen vorderingen" line: Start stays quiet for people who do not use the feature, and the first receivable makes it appear.
3. **Scope.** It follows the Start scope (`scope` of the request). Read-only members see amounts and no proposals line.
4. **Link.** The whole card links to `/vorderingen`; the proposals line is part of that link.
5. **Placement.** A slot in the bottom grid after "Uitgaven <maand>" and before the account sections; on a phone it stacks in that order. `slots` counts it, so `start-bottom--one` still means "fewer than two cards".
6. **Loading and failure.** No skeleton (it would flash for everyone with nothing owed): the card appears when the answer is in; a failed request, or a viewer without a current account, leaves it out, as the other cards do. It reloads with `dataVersion`.
7. **Off.** With Vorderingen off (1.3-1) it is not rendered and **no request is made**.
8. **No alert.** The widget is information. No Start alert, no push and no e-mail are added; the weekly reminder of 1.1 stays what it is.

## Steps
1. **Component.** `web/src/pages/StartReceivables.tsx` (and CSS in `Start.css`): `ReceivablesCard`, after the pattern of `StartSpending.tsx`; people from `byPerson`, amounts with `eur`.
2. **Start.** Fetch it once per scope and `dataVersion` (skip when the feature is off or there is no current account), add its slot to `slots`, render it after the spending card.
3. **Docs.** `analysis/screens/start.md` (the widget), `saldo/CHANGELOG.md`, `plan/README.md`. No API change.

## Tests (brief per step; one full run at the end)
- The card lists the top three people and "en 2 anderen" for five; the proposals line shows its count; the whole card is one link to `/vorderingen`.
- Nothing outstanding and no proposal: no card. A failed request: no card and no error. A read-only member: amounts, no proposals line.
- Vorderingen off: no card and no request to `/api/receivables`.
- The scope switch changes the request (`scope=persoonlijk`) and the amounts.
- `slots` and `start-bottom--one` with the extra card (Start layout test).
- Demo: the demo story's receivables (`demo.SeedReceivables`) give a card with people at 375 px and at desktop width.

## Redesign (14 Dec 2026): design A, action first
The first card (the decisions above) was replaced by the user's design "A" (Vord-Widget-A). What was built (`StartReceivables.tsx`, `.vw-*` in `Start.css`; described in [start.md](../../analysis/screens/start.md)):
- The title links "€ 65,50 open" to Vorderingen; the card is no longer one link (decision 4 is replaced).
- A progress bar and "€ 10,00 van € 75,50 terug · 3 personen" from the `totals` of the open list (`progress()`); nothing is computed from shares.
- The first actionable proposal as a block "Betaling gevonden" with **Koppelen** and **Niet dit** in place, "+ N meer te bevestigen" for the rest. Both reuse the Vorderingen logic, now shared in `lib/receivables.ts` (`actionable`, `proposalLinks`, `rejectAll`); one request at a time (`useMutationGuard`), `aria-disabled` offline, the server's message toasted. After a success the list reloads (`recv.reload` and `refreshShell`, as Vorderingen does) and a `role=status` note replaces the block: "Gekoppeld. … heeft terugbetaald." with **Ongedaan maken** (`DELETE /api/receivable-links/{id}` for every link made), or "Niet gekoppeld. De betaling blijft bij Vorderingen." without undo.
- People rows (top three, 52 px links, the Vorderingen initial avatar) with a sub line: "Te koppelen", "€ x van € y terug" or "<expense> · N dagen open" (warning colour from 14 days), and "+ N anderen · € total"; a footer link "Alle vorderingen ›".
- `.vd-bar` moved from the lazy `Vorderingen.css` to `styles/components.css`, so Start does not need the Vorderingen chunk.
- The buttons are 44 px (the design had 40 px).

Left out on purpose:
- **The done state** ("Alles is terugbetaald"): with nothing open and no proposal the card still does not show (decision 2 stands).
- **"Vraag terug…"**, the ask block of the design: the repayment-message flow is a separate piece.
- **Undo for "Niet dit"**: the API has no way to take a rejection back.

Known limits: "Ongedaan maken" after Koppelen stores a rejection (as "Ontkoppelen" does), so the share is open again but that payment is not proposed again; the note stays until the user leaves Start (a next proposal shows then); when the link settles the last open money the card leaves at once, with its note.

## Done when
Start shows the outstanding total, the top people and the waiting repayments for the chosen scope, hides itself when there is nothing to show or the feature is off (making no request), and links to Vorderingen. The full gate is green.

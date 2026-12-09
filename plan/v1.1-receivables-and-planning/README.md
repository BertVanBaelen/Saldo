# Version 1.1 - Receivables, Throw Deck and monthly budget extras

Status: **BUDGET-1 implemented locally**, 8 December 2026 in the working checkout on `v1.0-release`. The user approved native execution of this first slice: storage/API, forecast/reference, explicit monthly editor and export. Automated verification and a fresh code review are complete; visual/device release checks remain open below. Nothing is released or deployed. **Receivables (CLAIM-1 to CLAIM-4) are built** in the same working checkout, as in [receivables-implementation-plan.md](receivables-implementation-plan.md) (migration 0026, API, weekly reminder, web, demo data, local test notes), and **await the final review and the browser checks**: nothing of them is released or verified in a browser. The Throw Deck remains in analysis; the proposals below for it and for CLAIM-5/6 are not approved implementation specifications.

Roadmap: [../README.md](../README.md). The user moved the existing local-PDF receipt work to [1.2](../v1.2-receipts/README.md), without changing its scope. The Android notification-opening and status-bar-icon bug stays in 1.0, separate from these features.

## Confirmed by the user

| ID | Requirement | Priority |
|---|---|---|
| CLAIM-1 | Start from a transaction and mark all or part of its amount as money advanced to others; say who owes how much, divided equally or unequally | required |
| CLAIM-2 | Keep people per account, with optional phone number and e-mail; allow multiple people without contact details | required |
| CLAIM-3 | Check repayments automatically; automatically link a unique certain match, otherwise ask for confirmation | required; matching policy confirmed in a follow-up |
| CLAIM-4 | Remind the user every week while money is still owed | required |
| DECK-1 | Add the Throw Deck for fast transaction categorisation | required; interaction details still to analyse |
| BUDGET-1 | Plan an **extra amount above the normal budget for one selected month**, not a replacement total or a permanent increase | required; additive input confirmed in a follow-up |
| CLAIM-5 | Send/share a request using e-mail, WhatsApp or SMS when contact details are available | nice to have |
| CLAIM-6 | A payment QR code | nice to have |

The user's example is paying EUR 50 for a meal with friends and marking the repayable part from Transacties. The participants and repayable total must be explicit; the app must not guess whether the payer is included in a division.

The user also confirmed the mockup's financial treatment: only the payer's own share counts as an expense; repayments are not new income; the full outgoing payment reduces bank cash immediately, and outstanding receivables do not increase available cash or the forecast before receipt.

## Design evidence

The user supplied a local export named `Saldo - ontwerp.html` (the actual filename uses an en dash). Its two bundled pages are **Telefoon - Vorderingen** and **Desktop - Vorderingen**. The nested templates and interaction code were read locally without executing the export. The external canvas URL in the older plan did not expose the design content.

The supplied export contains receivables only, not a Throw Deck board. It is not copied into the public repository: any personal details in the export have not been cleared for publication.

The receivables design shows:

- entry from a payment, choosing people, an optional payer share and a division preview;
- views per expense or per person, filters Open/Alles, open totals and repayment progress;
- partial repayments and a possible bank match with "Ja, koppelen" / "Nee";
- a detail view with a reminder, manual paid and forgiveness actions;
- a prepared message for the system share sheet/copy and an EPC-style payment QR;
- only the payer's share as expense, the advanced part as a receivable, and repayment not as new income;
- outstanding money excluded from available balance and the forecast until received.

User decisions supersede two details of that mockup: reminders are **weekly**, not only one configurable delay, and a unique certain match may be linked **automatically**, rather than every match requiring confirmation. The mockup's messages explicitly say Saldo sends nothing itself; whether to keep that sharing-only approach is a proposal below, not a decision already made by the user.

## Current code and constraints

| Area | Evidence in the checkout | Consequence |
|---|---|---|
| Transaction detail | [TransactieDetail.tsx](../../web/src/pages/TransactieDetail.tsx), existing edit permissions, category picker, note and split | Reuse this entry point; an allocation to people is not an ordinary category split |
| Bank transaction | [ledger/transactions.go](../../server/internal/ledger/transactions.go), `Transaction` and `Split` | Preserve booked amount, date and counterparty; do not replace the bank row with the payer's share |
| Reports | [ledger/reports.go](../../server/internal/ledger/reports.go), `reportParts` and `reportBucket` | Reports currently classify the entire row or category split; receivable portions need a consistent financial treatment, not only a new screen |
| Forecast facts | [planning/forecast_project.go](../../server/internal/planning/forecast_project.go), `FactRow`, `FactPart`, `Project` | Cash balance uses full bank amounts, while expense parts drive category/history calculations; keep that distinction |
| Existing non-user people | [0020_contributors.sql](../../server/internal/db/migrations/0020_contributors.sql), [ledger/contributions.go](../../server/internal/ledger/contributions.go) | Contributors serve shared-account contributions, require an IBAN and use contribution shares; they are not a general address book for personal-account receivables |
| Existing sender matching | `ClaimSender`, `AccountContributions` in the same ledger file | Useful prior art for account-scoped incoming rows and masked IBANs; do not silently turn a repayment into a household contribution |
| Category picker | [CategoryDrawer.tsx](../../web/src/components/CategoryDrawer.tsx) explicitly supports a later Throw Deck | Reuse its phone sheet/desktop popover, focus handling, recents and archived-category filtering |
| Categorisation writes | [docs/api.md](../../docs/api.md), "Categorise a transaction" and "Suggestions" | A manual pick, confirming a suggestion and applying to similar rows have different side effects; the deck must not silently create a rule |
| Budgets | [ledger/planning.go](../../server/internal/ledger/planning.go), `BudgetInput` and `SetBudget` | A write applies **from** a month and deletes later rows for that account/category; two ordinary writes are not a safe one-month override |
| Budget selection | [planning/reference.go](../../server/internal/planning/reference.go), `BudgetFor` | Selects the latest `from_month <= month`; nil means use the average |
| Budget UI | [PlanningInstellenBudget.tsx](../../web/src/pages/PlanningInstellenBudget.tsx), `useBudgetEditor` | Current +/- controls autosave a lasting total; the temporary extra needs a visibly separate action |
| Budget consumers | [planning/budget_reference.go](../../server/internal/planning/budget_reference.go), forecast `Project`, and the web impact preview | Apply the extra consistently to forecast, Overzicht references, previews and derived summaries, not just the editor |

## Receivables - confirmed accounting, proposed implementation

### Financial meaning - confirmed

The user confirmed the supplied mockup's accounting rather than treating every repayment as fresh income. An illustrative case, independent of the number of friends:

| Event | Bank cash change | Own expense | Still owed |
|---|---|---|---|
| Pay EUR 50, allocate EUR 40 to others | -50 | 10 | 40 |
| Receive a linked repayment of EUR 15 | +15 | still 10 | 25 |
| Receive the remaining EUR 25 | +25 | still 10 | 0 |

No expected repayment increases available cash in advance. Existing bank amounts remain unchanged. This requires reviewing category totals, historical averages, Overzicht drill-down, forecast history, week/month overviews and exports together. Do not implement it by changing only the transaction category or marking an unrelated bank row as an internal transfer.

### Candidate data model

Keep contacts, debts and bank matches separate:

- account-owned people, optional phone/e-mail and a distinct ID even when contact details are empty;
- one receivable group anchored to the booked outgoing transaction;
- one owed share per person, plus the payer's retained expense allocation;
- explicit allocations of incoming booked transaction cents to owed shares, with the decision source (manual/automatic);
- account-scoped sender identities learned only from a confirmed association.

Names for tables/routes are not fixed yet. Reuse existing permission checks and migration patterns, not the `contributors` table's different business meaning. A remaining amount should be derived from allocations and any explicit write-off, not maintained as a second independently mutable balance.

### Matching and safety

The user approved automatic linking only for a **unique, certain** match; otherwise show a proposal. Proposed minimum evidence: the same destination account, an incoming booked transaction, an already confirmed sender association, one eligible outstanding share and a compatible amount/reference. An equal amount, a similar name, phone number or e-mail address alone is not enough.

Still define the exact partial-payment and combined-payment rules before implementation. Two claims for the same person/amount, a shared sender IBAN, a missing IBAN/reference or an overpayment must not be resolved by guessing. Re-syncing, re-opening the screen or re-running matching must never allocate the same cents twice.

Equal division must distribute remainder cents deterministically and preview who gets them. Unequal shares must reconcile exactly with the repayable amount. The payer's share can be zero. Pending transactions must not silently become a permanent debt before their booked amount is known.

The mockup's "Markeer als betaald" and "Kwijtschelden" need explicit semantics: manual settlement must not invent a bank transaction; forgiveness turns the unpaid part into own expense, but the accounting date still needs a decision. A correction or reversal must remain possible without double-counting cash or reusing an allocated repayment.

### Permissions, reminders and optional sharing

Propose the transaction's account permissions: members can read; editors manage allocations and people. A personal account's people never become a global address book. Do not grant a contact access to Saldo.

For the required reminder, propose one weekly digest of still-open amounts to the Saldo user, using the existing notification preferences, deduplication and lock-screen privacy. No mail/SMS/WhatsApp is sent automatically to friends. Which account members receive it, and its day/time, remain open.

For CLAIM-5, the smallest option is user-initiated share/copy or opening the chosen mail/messaging app, with the text visible before sending. Direct server-side WhatsApp/SMS delivery would add external services, credentials and costs; it is not assumed.

For CLAIM-6, investigate a locally generated bank-payment QR (EPC/SCT), using the receiving account, outstanding amount and a unique reference. Validate it with the intended Belgian bank apps before promising compatibility. Generating a payment instruction is not initiating a payment. Never copy the mockup's demo IBAN, recipient or QR algorithm into production.

## Throw Deck - initial analysis, not yet approved

The supplied export does not contain this board. The earlier plan names it and deliberately made `CategoryDrawer` reusable, but does not specify swipe directions, undo or persistence.

Proposed minimum flow:

1. Start from uncategorised transactions in the selected scope that the user may edit.
2. Show one transaction with its amount, date, account and any existing suggestion.
3. Confirm a suggestion, choose through the existing picker, or skip for now.
4. Advance only after a successful save; preserve the card and show the error otherwise.
5. Provide ordinary buttons/keyboard actions as well as gestures, with reduced-motion support.

Use the existing per-transaction manual categorisation endpoint for a single-card choice. "Apply to similar" and "create a rule" remain explicit separate actions: confirming a general suggestion can otherwise create a rule and change several transactions.

Do not overwrite an imported/manual category that changed since a card was loaded. The current manual PATCH deliberately replaces categories; a deck queue may need a server-side stale-state guard. A split row is not uncategorised. Read-only accounts must not strand the user on unsaveable cards.

Open: the actual Throw Deck board, gesture mapping, skip persistence, safe undo (the current PATCH cannot restore `categoryId: null`), entry point and whether income/pending transactions belong in the first version. None of these is silently treated as approved.

## One-month budget extra - implemented first slice

The user chose **an extra amount**, for example +EUR 200 in December, rather than a replacement total.

A separate month-specific delta keyed by account, top expense category and `YYYY-MM` is stored in migration 0025. Normal budget history remains untouched. Update/remove the extra without creating a synthetic planned expense or two lasting budget changes.

Illustrative behavior:

| Month | Ordinary budget | Planned extra | Effective budget |
|---|---|---|---|
| November | 300 | 0 | 300 |
| December | 300 | 200 | 500 |
| January | 300 | 0 | 300 |

If a pre-existing January budget is 350, January stays 350. A later normal-budget edit must not erase December's extra or other scheduled extras. Removing December's extra restores the ordinary December calculation.

Both fixed budgets and the existing average-based baseline are supported. For a fixed total, add the extra to the total, then apply the existing fixed-cost subtraction; for an average-based category, add it to the variable average. It is not added again through a one-off item. Increasing spending in December can lower January's projected **balance** even though January's **budget** is unchanged.

The account/edit/current-account checks, active top-expense-category restrictions, integer cents and current-month-to-24-month horizon are reused. Explicit writes bound the extra and the resulting fixed total, including permanent edits that retain extras; a dynamic average is not frozen or additionally capped. Zero removes the extra; negative extras are refused.

Planning instellen has a separate "Tijdelijk extra budget" sheet: the fixed account and month, category picker, ordinary amount, extra, resulting total and forecast impact, with explicit save and retry. Permanent +/- controls never save the extra as a new base. The saved extras can be edited or removed. Archive pauses them, restore resumes them, eligible merge/move sums same-month deltas; archived/ineligible sources, deletion and income/saving conversion discard them. Forecasts and report references apply them; the existing average fields do not change. The new selectable Budgetten export contains ordinary rows and monthly extras.

Local verification: the touched Go packages, production web build and final web suite (70 files, 1634 tests) pass. A fresh read-only review found no significant issues. A fake-data browser check saved EUR 200 above a EUR 300 December budget, reloaded the saved EUR 500 total, confirmed January's EUR 300 base and the later cash impact, then removed the extra without changing any ordinary budget rows. One unchanged account-loading test failed in an earlier full run and passed both alone and in the final full run; its intermittent cause is not established.

Still open before release: visual checks at actual phone and full desktop widths, and on the intended devices. The native browser returned no screenshot and has no viewport-resize action; the application's frame protection correctly prevented an iframe-based width check. No security headers were weakened for verification.

## Decisions of 9 December 2026

Taken by the user in chat, binding:

- **Order:** receivables (CLAIM-1 to CLAIM-4) are built first. The Throw Deck follows afterwards; its design is the board **Categoriseren-Stapel** (`project/Categoriseren-Stapel.dc.html` in the design artifact `Saldo – ontwerp`: a card stack, "Saldo stelt voor" with the suggestion or "Tik om een categorie te kiezen", LATER / NEMEN swipe hints, progress "N open" and a percentage). Sharing text and payment QR (CLAIM-5/6) are not part of the first delivery.
- **Weekly reminder:** goes to the **editors of the account**; the weekday and time are set in the settings (Instellingen), not fixed in code.
- **Forgiveness (Kwijtschelden):** the forgiven part counts as own expense on the **original transaction date**, so past months and averages are restated.
- **CLAIM-5 (sharing text) added to 1.1.0 on 9 December 2026, on the user's request:** a prepared message that asks a person to pay back, opened in the user's own WhatsApp, SMS or mail app or copied/shared; user-initiated only, Saldo sends nothing itself and nothing is sent server-side. The message names the account number of the account the expense was paid from, through one narrow route, `GET /api/accounts/{id}/payment-iban` (editors only), decided by the user on 9 December 2026. CLAIM-6 (payment QR) is still open.
- **Small fix, done:** the ⋯ menu on a budget row (Planning instellen → Budgetten) opened an inline "Verwijderen" row; it is now the shared popover (phone: sheet).

Calls by the builder, to be corrected by the user (defaults chosen where the analysis left a gap): a transaction that is split over categories cannot carry a receivable in 1.1 (remove the split first); automatic linking only for an incoming booked transaction whose sender IBAN was linked to the same person by an earlier confirmation, with exactly one open share of that person on that account and an amount not above what is still owed; everything else (partial against several shares, overpayment, unknown sender, two candidates) is a proposal the user confirms; "Markeer als betaald" settles the remainder without a bank row and can be undone; a linked repayment never counts as income.

## Research order and acceptance work

These are analysis workstreams, **not sized implementation phases**:

1. Use the confirmed financial treatment and settle the lifecycle of receivables; then define the schema, permission rules and exact matching cases.
2. Finish visual/device release checks for the implemented BUDGET-1 slice; keep it separate from the remaining 1.1 work.
3. Obtain/agree the Throw Deck interaction and the stale-card/undo contract.
4. Write the reviewed design and only then an implementation plan with sizes, phase IDs and dependencies.

Acceptance cases to carry into that plan:

- partial/full advance, payer included/excluded, equal/unequal division and indivisible cents;
- several people with no contact data, multiple accounts and personal/shared/read-only visibility;
- partial repayment, two identical candidates, unknown sender, duplicate sync, reversed/corrected match and already allocated cents;
- no increase in forecast cash before actual receipt; no repayment counted as fresh income;
- a weekly reminder repeats in a new week, not twice in one week, and stops when settled;
- a failed/stale categorisation does not lose a card, overwrite a manual edit or create a rule unexpectedly;
- only the selected month's budget increases; later scheduled base budgets survive; subsequent cash balances still reflect the extra spending;
- average-based budgets, recurring-cost subtraction, category lifecycle and consistent forecast/report/export figures;
- migration and encrypted backup/restore of any added records; no real contacts or receipts in fixtures.

## Still to decide

- The date used for forgiveness/corrections and the treatment of transactions already split across categories; net-own-expense accounting is confirmed.
- Exact criteria for automatic matching, partial/combined payments, cross-account repayments and manual cash settlement.
- Reminder recipients on shared accounts and weekly day/time.
- Throw Deck board/gestures, skip and undo.
- Whether optional sharing and QR fit the first 1.1 delivery; they remain nice to have, not prerequisites.

No release date or effort estimate for the remaining features is assigned until these decisions are resolved. BUDGET-1 adds migration 0025 and product code, but no dependency or version change. It does not complete version 1.1.

# 1.2-5 · Local model fallback, review and split apply

| | |
|---|---|
| Version | [1.2 Local receipts](README.md) |
| Status | review and apply built (RECEIPT-6, 10 Dec 2026); the local model (RECEIPT-5) is deferred |
| Size | L |
| Features | RECEIPT-5, RECEIPT-6 |
| Concepts | app-shell, categorisation-rule, category, design-system, money-and-format, transaction, user-and-visibility |
| Depends on | [1.2-4](04-transaction-match-and-learning.md) |

## Goal
Use a constrained local model only for unmatched lines, then require a complete review before applying ordinary Saldo split parts.

## Steps
1. Send one unmatched line plus a fixed category ID/name candidate list to the local companion worker. If it is unavailable, keep the line unresolved for manual review and continue the rest of Saldo normally.
2. Use constrained decoding or score each candidate; reject an unknown category ID. The candidate list holds only categories whose archived flag is false (0.9.2; a split part cannot name an archived category either), and the review row's category control reuses the 0.9.2 picker field (`CategoryField` with its drawer and popover).
3. Calibrate the percentage on 1.2-1 fixtures. Do not trust or display free-form model confidence prose.
4. Keep low-confidence lines unresolved and let the user choose a category.
5. Group receipt lines by final category and sum their signed integer-cent amounts.
6. Reconcile the grouped total with both the receipt total and the booked transaction amount.
7. If more than 10 categories remain, ask the user to combine choices; never silently drop a category or line.
8. Preview the ordinary split with category, amount, source and affected report.
9. Apply it in one database transaction through the existing 2-10-part split invariants, recording the receipt ID as source metadata.
10. Update the confirming user's fixed mappings from the final choices.
11. Preserve the original PDF and reviewable line items after apply.
12. Never send a PDF, account, transaction, user ID, full receipt or prior extraction to the companion.

## UI
- Entry point in Transactie detail: `PDF toevoegen`.
- Phone: full-height route or shared bottom sheet; desktop: existing side-panel pattern.
- Review row: original line, amount, category picker, source and calibrated probability.
- Apply button is disabled until every line is resolved and cents reconcile.
- PDF preview uses the authenticated private file route with `no-store`.

## Tests
- Invalid/unknown model IDs, threshold boundaries and worker outage.
- Partial review, duplicate submit and stale receipt/category lifecycle.
- 2-10 part sign and sum invariants, including more than 10 proposed groups.
- Exact category/subcategory totals in reports after apply.
- Keyboard, focus, reduced motion, 375 px and desktop layout.

## Done when
Known lines need no model call, unknown lines receive local constrained suggestions, and an incomplete or unbalanced result cannot be applied.

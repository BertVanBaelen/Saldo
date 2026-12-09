# 1.2-3 · Local PDF extraction and parser

| | |
|---|---|
| Version | [1.2 Local receipts](README.md) |
| Status | planned |
| Size | M |
| Features | RECEIPT-2 |
| Concepts | import, transaction, money-and-format |
| Depends on | [1.2-2](02-receipt-storage-and-api.md) |

## Goal
Turn selectable PDF text into an editable, cent-exact receipt preview without changing a transaction.

## Steps
1. Run Poppler with a fixed argument list, one concurrent worker, a timeout and bounded stdout/stderr.
2. Try the selected-text extraction mode chosen by 1.2-1, then report a clear error for an image-only PDF.
3. Parse merchant, receipt date, currency, quantity, unit/line amount, subtotal, discounts, deposits, VAT markers and total.
4. Handle Belgian decimal comma/dot forms, negative return lines and `KORTING`, `BOTTEN`, `TOTAAL`, `BTW` and `TVA` conventions.
5. Keep the original extracted text and stable line positions for manual comparison.
6. Produce warnings instead of silently ignoring unexplained amounts, duplicate lines or a non-reconciling total.
7. Use integer cents throughout and never let the parser write a category or split.

## Tests
- Every 1.2-1 fixture and malformed-text case.
- Damaged/locked PDFs, zero pages, long output and timeouts.
- Decimal, discount, VAT, return and total reconciliation cases.

## Done when
The fixture set parses reproducibly, and every receipt either reconciles in cents or is clearly marked for manual repair.

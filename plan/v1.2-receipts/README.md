# Version 1.2 · Local receipts and line categorisation

**After this version you can** upload a PDF receipt on a transaction, extract its selectable text on the Home Assistant server, read and categorise its line items, match them to a bank transaction, and apply the confirmed category totals as a normal Saldo split. Saldo first uses exact/user-learned product rules; only unknown lines go to a small local language model. A low-confidence line is resolved by the user and teaches the local list for next time.

> **Changed on 24 December 2026.** RECEIPT-5 is delivered in [1.4.4](../v1.4.4-ai-receipt-lines/README.md), through Home AI instead of a local model of its own. The promise below that receipt lines never go to an AI service no longer holds for the text of the lines the owner asks about with a tap; with a cloud provider in Home AI that text leaves the house. The PDF, the amounts and the learned list still stay on the server.

## Revised scope (10 December 2026): learned list first, model later

After the brainstorm of 10 December the user chose **approach A**: this version ships **without any model**. Every line is matched against a per-user learned list (exact, then similar, then "ask the user once"; every explicit choice is remembered), and the user reviews the result before it becomes a split. The model of RECEIPT-5 is **deferred** to a later version, to be decided after a month of real use (the home server has no GPU, and "most things bought are the same as usual"). The seam for it is small and written down: a `source` value `model` and a probability column, added by a later migration, and one nil-able function in the matching step.

What this changes in the phases below (the text of each phase keeps its original wording where it is not revised):
- **1.2-1** is now "real PDF samples": seven real Okay/Colruyt tickets showed that `pdftotext -raw` is the right mode and that discounts sit on their own lines under the article. No model benchmark.
- **1.2-2 and 1.2-3** (storage, API, extraction, parser) are built as one piece, in a pure `server/internal/till` package (parser, PDF reader) and `ledger/receipts.go`; routes are `/api/transactions/{id}/receipt…` (one receipt per transaction, so no `receipt_jobs` and no `/api/receipts` list), see [docs/api.md](../../docs/api.md) "Receipts (1.2)".
- **1.2-4** is split: the learned list is built (RECEIPT-4); the **screen to browse or forget mappings is deferred**; the **match from the PDF side** is built (10 December evening: `POST /api/receipts/match` lists the payments with the ticket's amount, shown on Meer → Kassabon koppelen and as an Android share target), while a **suggestion from the transaction side (RECEIPT-3)** is deferred.
- **1.2-5** is split: review and apply (RECEIPT-6) are built; the **local model fallback (RECEIPT-5) is deferred**.
- **Discounts** are part of the calculation: a promotion line is attached to its article, the line's category covers it, and groups, rest and split use net amounts. A "rest line" takes the difference between the lines and the bank amount.
- Added the same evening at the user's request (Android phone): a fit warning before the review, the line-by-line review with a main category and a progress bar, `POST /api/receipts/match`, the share target and the Kassabon koppelen screen. Section "Additions" of the design has the rules.
- The design is in [docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md](../../docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md).

Status: **built, version 1.2.0 set and pushed on branch `v1.2-receipts`** (10 December 2026); released when the branch is merged to `main` and CI passes (`release.yml`, see `analysis.md` 13.7). Original status: **planned**. Written 30 November 2026 after review against `main` at `740bcb2`; moved from 1.1 to **1.2** at the user's request on 8 December 2026. The receipt scope and feature IDs are unchanged. Version [1.1](../v1.1-receivables-and-planning/README.md) now covers receivables, Throw Deck and one-month budget increases. Roadmap: [../README.md](../README.md).

Everything in this version runs on the user's Home Assistant installation. Receipt PDFs, extracted line items, learned mappings and local-model input never go to a cloud OCR, embedding or AI service.

The language model is an **optional separate Home Assistant add-on/container**. Saldo itself remains fully usable without it: PDF extraction, fixed rules, learned mappings, manual categorisation and transaction splits continue to work. Installing the companion add-on only enables the local fallback for previously unknown receipt lines.

## Concepts

account, app-shell, authentication, categorisation-rule, category, design-system, import, money-and-format, scope, shared-account, transaction, user-and-visibility.

## Features

| Id | Feature |
|---|---|
| RECEIPT-1 | Upload, store, view and remove a PDF receipt privately under the transaction/account it belongs to |
| RECEIPT-2 | Extract selectable PDF text locally, parse Belgian receipts and show an editable result with warnings |
| RECEIPT-3 | Match receipts to transactions by an explicit user choice or a date/amount/merchant suggestion |
| RECEIPT-4 | Categorise receipt lines from a user-specific fixed list that grows from confirmations and corrections |
| RECEIPT-5 | Ask a small local language model only for unmatched lines and show a calibrated probability before confirmation |
| RECEIPT-6 | Group confirmed line amounts by Saldo category, create an ordinary transaction split and preserve the receipt as its source |

## Product flow

```text
PDF upload on a transaction
  -> validate and store the PDF in /data
  -> extract selectable text locally
  -> parse merchant, date, total and line items
  -> suggest a transaction when no transaction was selected
  -> classify each line:
       exact rule
       -> normalized user-learned mapping
       -> local model, only if still unknown
       -> user choice when confidence is low
  -> group lines by category/subcategory
  -> verify grouped cents equal the receipt and transaction amount
  -> show a review sheet
  -> user confirms
  -> save the ordinary transaction split
  -> confirmed choices update the private fixed list
```

The first implementation is **review before apply**. No model result silently changes a transaction, rule, budget, report or receipt history.

## Decisions checked against the current code

1. **PDF text extraction comes before OCR.** If a PDF has a usable selectable text layer, no OCR is run. It is faster, more accurate and much lighter for Home Assistant.
2. **A local model is a fallback, not the parser.** Merchant, date, currency, line amounts and totals are extracted and checked by deterministic code. The model chooses only among Saldo's existing category IDs.
3. **The fixed list is learned per user.** A confirmed correction creates or strengthens an exact/normalised `merchant + receipt line -> category` mapping. It does not silently create a generic transaction rule and does not learn from another user's receipts.
4. **The model cannot create categories.** Every answer is constrained to existing expense categories/subcategories. Unknown/invalid IDs are rejected rather than interpreted.
5. **A percentage is not a blind model self-report.** Thresholds are calibrated on local, labelled Belgian receipt samples. The review records the model version and probability, and values below the calibrated threshold require a user choice.
6. **Raw line items and split parts are different data.** Receipt lines remain in receipt tables for audit/detail. Only totals grouped by category become `transaction_splits`.
7. **The current split limit stays at 10 in the first release.** Typical receipts group to a few categories. If one receipt produces more than 10 distinct selected categories, the review asks the user to merge/combine choices before apply; Saldo does not silently drop a line.
8. **Apply uses the existing split guarantees.** Parts must be 2–10, have the transaction's sign, be non-zero and add exactly to the booked transaction amount. Pending transactions cannot receive a receipt split.
9. **No automatic match can attach a receipt.** Date, absolute amount and merchant may rank candidate transactions, but the user selects or confirms the transaction. A receipt is not attached on a model decision.
10. **Receipt files follow account visibility.** Anyone who can see the transaction/account may view its attached receipt. Only an account member with edit permission may upload, remove, categorise or apply it. This mirrors the transaction's existing shared-account privacy.
11. **Corrections are private.** The category tree remains shared; learned receipt mappings remain owned by the confirming user. A shared-account receipt applied by one editor changes the visible split for every member because the split is account data.
12. **The original PDF is not parsed in the browser.** `pdftotext`, any OCR fallback and any local model worker run on Home Assistant. The browser only uploads and reviews structured results.
13. **No arbitrary AI endpoint.** The companion worker is reached only at its fixed Home Assistant-internal address. The Saldo add-on options must not accept an arbitrary public URL, proxy or user-supplied cloud API key.
14. **Saldo has no model dependency.** If the companion add-on is absent, disabled or unavailable, Saldo does not fail receipt import. It uses fixed mappings, learned mappings and manual review, and shows model fallback as unavailable.
15. **Receipt storage is covered by the existing cold backup.** PDFs live below `SALDO_STATE_DIR` (`/data`), with private filesystem permissions and separate database metadata. They are included in the 1.0 encrypted Home Assistant backup/restore model.
16. **Deleting an account or receipt cleans both.** Database rows use foreign keys/cascades, and orphan files are removed after the committed transaction. A failed file delete is visible in logs as an object ID, never as extracted receipt text.
17. **Image-only PDFs are not part of the required 1.2 gate.** They produce a clear "geen leesbare tekstlaag" result. OCR is an optional follow-up after the selected-text path is measured; enabling it must be explicit because it raises CPU and image-parser exposure.

## Architecture

### Data

Add a numbered migration for:

- `receipts`: id, account, transaction (nullable until confirmed), uploaded by, original file name, safe stored name, SHA-256, media type, page count, byte size, state, merchant, receipt date, total cents, currency, extraction/model versions, error and timestamps;
- `receipt_items`: receipt, stable line number/order, original line, normalised text, quantity if parsed, unit cents if parsed, line cents, confidence, suggested category, final category and classification source;
- `receipt_category_mappings`: user, optional normalised merchant, normalised product pattern, category, confirmations, last used and enabled flag;
- `receipt_jobs`: only if processing cannot be completed reliably inside the upload request; status, retry count and coarse error key, never raw document text.

The original PDF is written as `/data/receipts/<opaque-id>.pdf` with mode `0600`. The receipt directory is `0700`. Paths never come from the uploaded name.

### Runtime

The base Saldo image gets a pinned Poppler package for `pdftotext` and `pdfinfo`. Go starts the tools with argument lists, a request timeout, one concurrent document worker, bounded stdout and bounded stderr. It never invokes a shell.

The AI worker is a separate Home Assistant add-on image, for example **Saldo Local AI**. It contains a pinned open-weight GGUF model, a CPU `llama.cpp` worker and no application database. The worker exposes only a fixed internal classification contract:

```text
GET  /healthz
POST /v1/classify
```

`/v1/classify` receives only:

- the normalized merchant;
- one normalized receipt line;
- candidate Saldo category IDs and short descriptions.

It returns only the best allowed category ID and per-candidate scores. It never receives a PDF, account, transaction, user identity, balance, full receipt or extraction history, and it stores no request body. Saldo owns the confidence calibration, decisions and learned mappings.

The companion add-on must support `amd64` and `aarch64`, run CPU-only, include exact model/version/hash metadata, require no internet at runtime and expose no host port. A model update is a companion-add-on release, not a Saldo database migration. The two containers must also work when started in either order.

### API

Planned routes:

```text
POST   /api/receipts
GET    /api/transactions/{id}/receipts
GET    /api/receipts/{id}
GET    /api/receipts/{id}/file
PATCH  /api/receipts/{id}/items/{itemId}
POST   /api/receipts/{id}/match
POST   /api/receipts/{id}/apply
DELETE /api/receipts/{id}
GET    /api/receipt-mappings
PATCH  /api/receipt-mappings/{id}
DELETE /api/receipt-mappings/{id}
```

All routes use the existing authentication and privacy test inventory. New financial routes require an explicit rule in `server/internal/server/privacy_test.go`. PDF serving uses `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, safe inline download headers and no public static path.

### Categorisation precedence

For every line:

1. an enabled exact user mapping for this merchant and line;
2. an enabled normalized mapping that fits the merchant/line;
3. a high-confidence local-model answer;
4. no category, requiring user review.

A model or mapping may suggest a category, but it never creates a Saldo category or a transaction rule by itself. Confirmed corrections update the mapping list; repeated contradictions lower or replace an old mapping only when the user confirms the change.

## User interface

Add the entry point in **Transactie detail**:

1. `PDF toevoegen`
2. upload/progress state
3. parsed receipt summary: merchant, date, currency, total and transaction match
4. editable line table with category/subcategory, source (`vast`, `geleerd`, `lokaal model`, `zelf`) and probability
5. errors/warnings when item totals, receipt total or transaction total do not reconcile
6. grouped split preview
7. one `Toepassen` action, disabled until reconciliation and every low-confidence line are resolved

The phone layout uses a bottom sheet or full-height route; the desktop layout uses the existing side panel pattern. PDF preview opens the authenticated private file, never a copied public URL. The upload and line review UI must reuse the shared sheet, form feedback and action components planned in [the 1.0 frontend reuse review](../v1.0-release/frontend-reuse-kokonut-review.md).

## Phases

| Phase | Title | Size | Features | Depends on | Status |
|---|---|---|---|---|---|
| [1.2-1](01-spike-local-pdf-and-model.md) | Belgian PDF layouts and local worker | M | RECEIPT-2, RECEIPT-5 | 1.1 (roadmap order; 1.0 provides backup/export) | planned |
| [1.2-2](02-receipt-storage-and-api.md) | Receipt storage, privacy and API | M | RECEIPT-1 | 1.2-1 | planned |
| [1.2-3](03-pdf-extraction-and-parser.md) | Local PDF extraction and parser | M | RECEIPT-2 | 1.2-2 | planned |
| [1.2-4](04-transaction-match-and-learning.md) | Transaction matching and fixed-list learning | M | RECEIPT-3, RECEIPT-4 | 1.2-3 | planned |
| [1.2-5](05-local-model-review-and-apply.md) | Local model fallback, review and split apply | L | RECEIPT-5, RECEIPT-6 | 1.2-4 | planned |
| [1.2-6](06-hardening-and-release.md) | Hardening, real-device test and release | S | all | 1.2-5 | planned |

## Exit criteria

- All PDF processing and category inference remain local.
- Saldo works without the optional AI add-on and retains the fixed-list/manual flow.
- The companion AI add-on receives only a merchant, one unmatched line and allowed category candidates.
- The companion stores no receipt content and exposes no host port.
- A selectable-text PDF produces stable line items and a reconciled total.
- Exact/learned mappings are tried before the local model.
- A model answer contains only an existing Saldo category and a calibrated percentage.
- Low-confidence lines require a user decision and teach the private fixed list.
- A receipt applies only after explicit confirmation on a booked transaction.
- Receipt-derived splits follow the same 2-10 part and integer-cent invariants as manual splits.
- Subcategory spending appears in the existing Overzicht/Planning/report paths without a second financial model.
- Receipt, model and parser access obey account permissions and the privacy suite.
- PDFs, metadata and learned mappings survive encrypted Home Assistant backup and restore.

## Deliberate non-goals for 1.2

- OCR of photographed thermal receipts;
- OCR of scanned/image-only PDFs unless a later optional phase passes the same resource/security gates;
- automatic bank-transaction attachment without confirmation;
- cloud OCR, hosted Jev, hosted LLMs or a configurable public AI endpoint;
- automatic category/subcategory creation;
- automatic application below the confidence threshold;
- more than 10 transaction split parts;
- training or fine-tuning a shared model on receipt data from multiple Saldo installations.

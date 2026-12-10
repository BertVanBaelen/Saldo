# Saldo 1.2 · receipts with a learned list (approach A)

Written 10 Dec 2026, branch `v1.2-receipts`, from `main` at `c0c9faa` (1.1.0 released). It narrows the existing plan ([plan/v1.2-receipts](../../../plan/v1.2-receipts/README.md), written 30 Nov) after the brainstorm of 10 Dec. The plan stays the long-term scope; this document says what is built first and what is left for later.

## Intent
Drop a PDF till receipt on a booked transaction and get its cost split per subcategory (food, drinks, health, ...) without typing. The owner buys mostly the same things every week, so after a few receipts nearly every line is already known. That makes a language model a cold-start helper, not the engine.

## Decision (10 Dec 2026)
**A: learned list only, no model in this cut.** Lookup per line: exact match, then fuzzy match, then "ask the user once". Every explicit choice is remembered. **B (a small local model for lines still unknown) stays possible** through one seam (below) and is decided after a month of real use, by counting how many lines still fall through.

Set aside, with the reason:
- *Gemini free tier / cloud API*: reverses plan decision 13 (nothing leaves the Home Assistant box) and receipt lines of a pharmacy are health data.
- *Claude through an MCP*: the upload would happen in Claude, not Saldo; the whole PDF goes to Anthropic; date + amount is not a unique id; a PDF is untrusted text for an agent with tools.
- *Kev (Qwen LoRA scorer)*: it needs a GPU for anything above 0.8B, runs PyTorch in fp32 on CPU, and has no Dutch/French evidence.

## Goals, non-goals, anti-goals
**Goals**
1. Upload a PDF on a booked outgoing transaction; extract its text locally; parse merchant, date, lines and total.
2. Prefill a category per line from the user's own learned list; the user fixes the rest in a review sheet.
3. Apply the grouped totals as the ordinary split of that transaction (or its plain category when one group remains).
4. Everything local; Saldo works without any model.

**Non-goals (this cut)**
- A language model or any other inference (B).
- Uploading without a transaction and suggesting the match (RECEIPT-3 candidate ranking), OCR of images/scans, receipts for incoming transactions, one receipt for several transactions.
- A screen to list, edit or disable learned mappings. A wrong mapping is corrected by choosing the right category on a later receipt (last explicit choice wins).
- A per-merchant parser for each Belgian chain: one generic parser, and the review sheet is the safety net.

**Anti-goals** (a failure even if it works)
- A receipt silently changes a transaction: apply only on the user's explicit action.
- A line or cent is dropped or invented: the parts add up to the booked amount in integer cents, always.
- Receipt text, PDFs or mappings reach another user, a log line, or any network.

## Constraints
Ponytail: smallest change that fully works, house components, no new Go or npm dependency (the one new runtime piece is Poppler's `pdftotext`, already in the plan). Integer cents; Dutch UI text, English code and docs; invented data only (public repository). Light tests while building; the lead runs the full gate once at the end.

## Approaches considered
1. **A, learned list only (chosen).** No RAM cost, no second add-on, fully private; costs some tagging in the first weeks.
2. A plus a local llama.cpp add-on (the 30 Nov plan). Faster cold start, 1-2 GB RAM and a second thing to maintain; accuracy on Belgian abbreviations unproven. Deferred, not dropped.
3. A plus Kev-0.8B. Native probabilities, but see above. Dropped.

## How it works
```text
PDF on a booked outgoing transaction (edit permission)
  -> %PDF magic, 10 MB cap, stored as <state>/receipts/<opaque>.pdf (0600)
  -> pdftotext -layout (timeout, bounded output, one at a time)
  -> parser: merchant, date, lines with their discounts, total, warnings
  -> per line: exact learned mapping -> fuzzy learned mapping -> nothing
     (a discount belongs to the line above it and follows that line's category)
  -> review: user picks categories, removes wrong lines, assigns the "rest"
  -> apply: one DB transaction, ordinary split (2-10 parts) or plain category (1 group)
  -> every categorised line is remembered for next time
```

### Discounts (user request, 10 Dec 2026)
The owner's tickets show every promotion as its own line with a negative amount right under the product it applies to ("Okay korting 4678 50% -2,85"). The calculation of the ticket is `sum(lines) - sum(discounts) = TE BETALEN = bank amount`, and the cost of a category is what was paid for its products. So each discount is **attached to the line above it** and a line has `cents` (as printed), `discountCents` (zero or negative) and `netCents = cents + discountCents`. The category of a line covers its discount; the groups, the rest and the split use net amounts. The review shows the calculation per line ("5,70 - 2,85 korting = 2,85"). "Hoeveelheidsvoordeel toegekend (in prijs verrekend)" and "Uw totale hoeveelheidsvoordeel (al in totaalbedrag verrekend)" are information: that advantage is already inside the printed line amounts and is never subtracted again. A negative line with nothing above it stays a line of its own. Discounts are never learned as products.

### The rest line (my call)
The parser will miss lines, and a till receipt can differ from the bank amount (a voucher, a tip). Instead of an editor for amounts, the review shows one computed line: `rest = |transaction| - sum(net lines)`. If it is above zero the user gives it a category (it becomes a part); if it is below zero there are too many lines and apply stays blocked until a wrong line is removed. So apply always reconciles against the booked amount, and a parser miss costs one tap.

### Learned list
Table `receipt_mappings`: per user, `merchant_key` (normalised merchant, first two words), `pattern` (normalised line: lower case, diacritics folded, digits and punctuation kept only where they carry meaning, runs of spaces collapsed), `category_id`, `confirmations`, `last_used_at`. Lookup order for a line, all within the viewer's own mappings and only to live expense categories (archived or retyped categories stop matching and match again when restored):
1. same pattern, same merchant;
2. same pattern, any merchant (the same product at another shop);
3. fuzzy: character-trigram Dice similarity of at least 0.8 within the viewer's mappings, best one wins when it beats the runner-up. Source `gelijkaardig`.
Sources shown in the review: `geleerd` (exact), `gelijkaardig` (fuzzy), `zelf` (chosen by the user in this review).
*Shortcut:* plan decision "a contradicting correction needs a second confirmation" is dropped: the explicit choice in a review is the confirmation and the last one wins. Revisit when a mapping screen exists.

### Seam for B
`classify` is one function in `ledger` that fills `category_id` and `source` per item. B adds one more step before it returns "nothing" (a `func(ctx, merchant, line string, candidates []int64) (cat int64, p float64, ok bool)` field on the store, nil in A) and one new `source` value (`model`) plus a nullable probability column in a later migration. Nothing else changes: the review, apply and learning already work on "a category and where it came from".

## Data (migration `0027_receipts.sql`)
- `receipts`: one per transaction (`transaction_id` UNIQUE, cascade); `uploaded_by`; `file_key` (opaque), `file_name` (display only), `sha256`, `size_bytes`; `merchant`, `receipt_date`, `total_cents`; `warnings` (JSON array of Dutch sentences); `rest_category_id`; `state` `review|applied`; timestamps.
- `receipt_items`: `receipt_id` (cascade), `position`, `text` (as printed, art. number and quantity columns stripped), `norm`, `cents` (as printed, signed), `discount_cents` (zero or negative), `discount_text`, `category_id` (SET NULL), `source`.
- `receipt_mappings`: as above, unique on `(user_id, merchant_key, pattern)`, cascade on user and category.
- Category merge re-points `receipt_items`, `receipts.rest_category_id` and `receipt_mappings` like it does for `category_mappings`; delete falls to the foreign keys.
- Files: orphans (a transaction or account deleted by cascade) are swept at start-up; deleting a receipt removes its file after the database delete commits.

## API contract (the web part builds against this)
Everything hangs off the transaction, so the privacy rule is the transaction's: anyone who can see the transaction can read its receipt; only an editor can change it. An unknown, invisible or receipt-less transaction answers the same 404.

| Route | Does | Answers |
|---|---|---|
| `GET /api/transactions/{id}/receipt` | the receipt view | 200 view, 404 |
| `POST /api/transactions/{id}/receipt` | multipart field `file`; stores, extracts, parses, prefills | 201 view; 400 not a PDF / too big / no text layer; 409 already has one, or transaction not booked/outgoing; 503 busy or no PDF reader |
| `DELETE /api/transactions/{id}/receipt` | removes rows and PDF; an applied split stays | 204 |
| `GET /api/transactions/{id}/receipt/file` | the PDF, `application/pdf`, inline, `no-store`, `nosniff` | 200 / 404 |
| `PATCH /api/transactions/{id}/receipt/items/{itemId}` | `{"categoryId": 14}` or `null` | 200 view |
| `DELETE /api/transactions/{id}/receipt/items/{itemId}` | removes a wrongly read line | 200 view |
| `PUT /api/transactions/{id}/receipt/rest` | `{"categoryId": 14}` or `null` | 200 view |
| `POST /api/transactions/{id}/receipt/apply` | validates, writes the split or category, learns | 200 `{"transaction": <Transaction>, "receipt": <view>}` |

A review that is `applied` is read-only (item, rest and apply answer 409). To redo it: delete the receipt and upload again; apply replaces the split.

`Transaction` gains `hasReceipt: boolean`.

```json
{
  "transactionId": 345, "fileName": "colruyt.pdf", "state": "review",
  "merchant": "COLRUYT", "date": "2026-12-05", "totalCents": 5230,
  "transactionCents": 5230,
  "warnings": ["De bedragen van de regels tellen niet op tot het totaal."],
  "items": [
    {"id": 1, "position": 1, "text": "MELK HALFVOL 1L", "quantity": 1, "cents": 129, "discountCents": 0, "discountText": "",
     "netCents": 129, "categoryId": 14, "source": "geleerd"},
    {"id": 2, "position": 2, "text": "BACON 125g", "quantity": 1, "cents": 570, "discountCents": -285, "discountText": "Okay korting 4678 50%",
     "netCents": 285, "categoryId": null, "source": null}
  ],
  "restCents": 0, "restCategoryId": null,
  "groups": [{"categoryId": 14, "cents": 4100}],
  "canEdit": true, "canApply": false,
  "applyBlocked": "Kies nog een categorie voor 3 regels."
}
```
`transactionCents` and every `cents` are positive spending, integer cents; `discountCents` is zero or negative, `netCents = cents + discountCents` (a standalone negative line has a negative `cents`). `groups` is the preview of the parts (net lines plus rest, per category, in the order of the first line of each); `applyBlocked` is a ready Dutch sentence or `null`. `canApply` is `applyBlocked == null && state == "review" && canEdit`. The server computes both so the UI holds no rules.

Apply is blocked when: a line has no category; the rest is not zero and has no category; the rest is negative; a group nets to zero or below; more than 10 groups; the transaction has a receivable (existing rule of `SetSplit`).

## UI (Dutch)
In the transaction detail: for a booked outgoing transaction an editor sees **Kassabon toevoegen** (PDF picker); when `hasReceipt` it shows **Kassabon bekijken**. Both open one review sheet (the shared sheet, `CategoryField` with its drawer and popover for each line, expense categories only): header merchant, date and total; warnings; the lines with amount, category and a small source label; a remove button per line; the rest line when it is not zero; the preview of the parts; **Toepassen** (disabled with the reason in `applyBlocked`); **PDF openen**; **Kassabon verwijderen**. Phone: the sheet is full height. Keyboard, focus and reduced motion as the other sheets.

## Parser (checked against 7 real tickets, 10 Dec 2026)
The owner supplied seven Colruyt-group tickets (six Okay, one Colruyt; invented look-alikes are the committed fixtures, the real ones stay out of the repository). What they showed:
- **Reading mode.** `pdftotext -layout` puts the columns of the amounts away from their product (item names and numbers land on different lines); `-raw` (content-stream order) keeps each product, quantity, unit price and amount on one line and each promotion right under its product. So the reader runs `-raw` first and `-layout` only when `-raw` yields no lines. (The development machine has xpdf 4.00, the add-on image gets Poppler; both define `-raw` the same way, but the first run in the container is still a check.)
- **Okay layout (raw):** `A 39137 EVERYDAY emmental geraspt 500g 1 4,10 4,10` (VAT code, article number, name, quantity or `0,344 kg`, unit price with two or three decimals, amount); a name can continue on the next line; a promotion is `A Okay korting 4678 50% -2,85` (or `KORTING 26426 30%`); information lines (`GEWICHTSARTIKELEN EUR/kg`, `Spaaractie`, `Hoeveelheidsvoordeel ...`) carry no amount of their own; a two-page ticket repeats its header in the middle.
- **Colruyt layout (raw):** the name, then the article number alone, then `A 1 1,59 1,59` (no name on the amount line).
- **Totals.** `Totaal betaald € x` minus `Teruggave € y` is clean in every ticket; the `TE BETALEN` value is not (raw scrambles its labels). Every ticket reconciles: `TOTAAL GOEDEREN - Totale Okay korting (+ overige korting) = TE BETALEN = BANCONTACT`.

Rules: lines are read only after the table header (`Benaming`/`Omschrijving`/`Artikel`), and reading stops at the first `TE BETALEN`, `TOTAAL`, `TOTAL`, `FOOD INC` or `Totale ...` line; a line ends in an amount `-?1.234,56` (comma or dot decimals, optional minus); the text before it loses the leading VAT letter and article number and the trailing quantity and unit-price tokens; a negative amount is a discount of the line above; a line with `€` is a summary, never an item. Date: first `dd/mm/yyyy`, `dd.mm.yy` or `yyyy-mm-dd`. Merchant: the first all-capitals line or line ending in `N.V.`/`B.V.`/`NV`/`BV`/`SA` (the Colruyt ticket opens with a quality-control notice), else the first line with letters; the mapping key is its first word of three or more letters ("okay"), so all branches of a chain share their mappings. A ticket whose net lines do not add up to its total gets a warning, not an error. No per-chain code: two layouts, one parser.

*Idea for later (not built):* the VAT letter on Colruyt-group tickets separates food (`A`) from non-food (`C`) for free; a tie-breaker for the model in B or the fuzzy step.

## Additions (10 Dec 2026, evening): fit check, match and share, step-through

Asked for by the user after the first build; decisions: all three are built; the phone is **Android** (so a share target is possible; iPhone has none); the demo rows keep their invented dates (a real ticket will therefore also show the date warning there).

### A. The fit check before the review (web only)
After an upload the sheet compares the receipt with the transaction **before** it shows the lines. Rules (one pure function, `lib/receipt.ts`, `receiptFit`):
- **Amount:** the ticket total is known (`totalCents != null`) and differs from `transactionCents`.
- **Date:** the ticket date is known and the booking date is not 0 to 5 days after it (card payments book late over a weekend; a booking before the ticket date is suspicious).
If either differs the sheet shows "Past deze kassabon bij deze transactie?" with both values side by side and two buttons: "Toch gebruiken" (shows the review) and "Andere kiezen" (deletes the stored receipt, back to the detail). Only for a fresh upload (`initial` given), never when a stored receipt is reopened. No server change.

### B. `POST /api/receipts/match` (server)
`multipart/form-data` with one part `file`, the same PDF rules and errors as the upload (400 not a PDF or no text, 413 over 10 MB, 429 on the same per-user upload limit, 503 without a reader or receipt folder). The PDF is read and **not stored** (a temporary file, removed before the answer). Answer `200`:
```json
{"fileName": "kassabon.pdf", "merchant": "OKAY VOORBEELDDORP", "date": "2026-11-05", "totalCents": 1364,
 "candidates": [{"transactionId": 349, "accountId": 1, "accountName": "Zichtrekening", "bookingDate": "2026-11-06",
                 "counterparty": "Okay", "amount": -1364, "categoryId": null, "dateFits": true}]}
```
`date` and `totalCents` are `null` when the PDF has none; then `candidates` is `[]`. A candidate is a **booked** transaction with `amount = -totalCents` on an account where the viewer has `edit` permission (the rule of `editable()`), that has **no receipt** and no receivable (a row that already has a split is still offered: applying the receipt replaces it). There is no date window (decided while building: with an exact amount the list stays short, and a payment booked long after the ticket must stay findable); a far date only sorts last. `dateFits` is true when the booking date is 0 to 5 days after the ticket date (false without a ticket date). Order: `dateFits` first, then the smaller distance in days, then the newest id; at most 20. Never a transaction of an account the viewer may not edit (not even as a count); a read-only member, or another user, gets `[]` for it.

### C. Share target (Android, an installed web app)
`manifest.webmanifest` gets `share_target`: `action` `/kassabon`, `method` POST, `enctype` multipart/form-data, `params.files` `[{"name": "file", "accept": ["application/pdf", ".pdf"]}]`. The service worker answers that POST itself (it never reaches the server): the PDF is put in the Cache API (cache `saldo-share`, key `/__share/file`, headers `Content-Type` and `X-File-Name`), the previous one is replaced, and the answer is a **303** to `/kassabon?delen=1`. The `/kassabon` page takes the file from that cache (and deletes it). The activation cleanup of old caches must leave `saldo-share` alone.

### D. The Kassabon screen (`/kassabon`, web)
Reached from the share sheet (file already stashed) or from Meer ("Kassabon koppelen", file picker). It sends the PDF to `POST /api/receipts/match`, shows what was read (shop, date, total) and the candidate rows (counterparty, booking date, amount, account; "andere datum" under those whose date does not fit). Tapping a row uploads the file to `POST /api/transactions/{id}/receipt` and opens the review sheet right there; no candidates says so and offers to pick another PDF. The screen holds the file in memory only.

### E. Step-through categorisation (web)
The user picks a **main category** (the transaction's own category when it has one, else a first card with the top expense categories). Then the lines still unknown, one at a time: the text, the quantity and the net amount, and under it the **subcategories of the main category** (plus the main category itself) as chips; one tap sets the category (source `zelf`) and moves on. A progress bar says "3 van 7" for the lines to do, with "Vorige" and "Volgende" buttons. "Unknown" is a line without a category, or with a `gelijkaardig` suggestion (its chip is highlighted: a tap confirms); a `geleerd` line is skipped. "Andere categorie…" opens the normal picker for a line that belongs elsewhere. After the last line the sheet shows the overview with "Toepassen". No server change: it uses `PATCH …/receipt/items/{itemId}`.

## What is left to the builder
Exact regexes and thresholds, SQL, the privacy rows (one per route, `TestEveryRouteHasAPrivacyRow` forces them), file and component names, test fixtures (invented receipts only).

## Risks and unknowns
- **One shop family is verified, the rest is not.** The seven real tickets are all Colruyt-group; other chains (Delhaize, Albert Heijn, web shops, pharmacies) are untested until a sample of each is tried. The review sheet and the rest line make a miss cheap, not invisible.
- **The share target is unverified on a real phone** (built 10 Dec 2026, evening). The service worker handler and the page are covered by tests, but the multipart parsing of a real share, the first launch of an installed app from the share sheet (the device cookie is `SameSite=Strict`; the POST is answered by the worker and redirected, so it should not matter, to be seen) and the share entry appearing in Chrome's list on a phone that already had the app installed (a reinstall may be needed) can only be checked on Android over https. A share that arrives before the worker controls the page would POST to the server, which has no such route: the user then picks the PDF in the app (Meer → Kassabon koppelen).
- **Real ticket dates and the demo:** the seeded demo rows have invented dates, so a real ticket shows the fit warning and "andere datum" there; with real rows (booked 0 to 5 days after the ticket) neither shows.
- `pdftotext` is not on the Windows development machine: parser tests run on text, the PDF step is covered where Poppler exists (the container) and by an injectable reader in the server tests.
- Aggressive fuzzy matching could put a different product in the wrong bucket; it is only a prefill the user sees before applying, and shows its source.

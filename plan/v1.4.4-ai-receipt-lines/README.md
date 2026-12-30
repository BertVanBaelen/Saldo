# Version 1.4.4 · AI on receipt lines

**After this version you can** get a suggestion from AI for every line of a till receipt that Saldo does not know, with one tap per receipt.

Status: **built** (24 December 2026) and merged to `main` as PR #48 (30 December 2026), version 1.4.4, without the trial below.

Design: [2026-12-24-saldo-1-4-4-ai-receipt-lines-design.md](../../docs/superpowers/specs/2026-12-24-saldo-1-4-4-ai-receipt-lines-design.md). Plan: [2026-12-24-saldo-1-4-4-ai-receipt-lines.md](../../docs/superpowers/plans/2026-12-24-saldo-1-4-4-ai-receipt-lines.md).

## Features
| Id | Feature | Task |
|---|---|---|
| IMP-1 | An AI answer per receipt line, stored apart from its category (migration 0031) | 2 |
| IMP-2 | `POST /api/transactions/{id}/receipt/items/{itemId}/ai` asks about one line (`ai.Service.Pick`) | 3 |
| IMP-3 | "Vraag AI voor 7 regels" in the review, with the sentence that says where the text goes | 4, 5 |
| IMP-4 | "Gebruik voorstel" and "↻ AI" per line, in the steps and in the overview | 5 |

This is RECEIPT-5 of [1.2](../v1.2-receipts/README.md), through Home AI instead of a local model of its own.

## Decisions
The six decisions of the design, and these, made while building:

| # | Decision |
|---|---|
| D1 | Of the shop name only the words are sent that the bank's name for the payment has too, as whole words ("okay"). The PDF reader takes the first line in capitals for the shop, and on another shop's receipt that can be the customer: "JAN PROEFMANS" at "Apotheek Janssens" sends nothing. The bank's name is not sent instead: the payee can be a friend who paid the bill. |
| D2 | An answer is stored with the text that was asked about: SQLite reuses the ids of a removed receipt. |
| D3 | An AI answer follows its category when that is merged, or deleted with a target. |
| D4 | Why a round of questions stopped shows beside the button (or on the line of ↻ AI): with a long receipt the sheet's own error line is off screen. |
| D5 | The sentence that says where the text goes stays as long as a line can be asked, also only with its own ↻ AI, and the line on Meer names the receipt lines too. |

## Trial with a real model (not done)
Twenty invented lines were to go to the owner's provider before the release. Pass: at least 14 right and at most 3 wrong. On 30 December the owner chose to release without it and to judge the suggestions on their own receipts: nothing is applied before they confirm it. When the suggestions disappoint, Home AI needs a profile for receipt lines (its instruction speaks of a bank transaction).

## Known and left
1. What a shop prints inside a line goes along: a cashier's name, a number of fewer than six digits. A receipt in the name of a friend you paid back sends that name: the bank gives it too.
2. A line AI found nothing for is asked again only with ↻ AI, one at a time.
3. Two people who ask about the same line: the last answer stays.
4. Not checked: a real provider, Home Assistant's own time limit on a request, Safari and Firefox.
5. Small points of the final review, not fixed: a category archived while the sheet is open is still offered (the server refuses it); an answer to ↻ AI can disappear from the screen until the sheet is opened again when another pick is saved at that moment; the keyboard focus is lost in the steps after "AI stelt hetzelfde voor."; the AI buttons do not name their line for a screen reader.
6. A line that always fails stops every round at that line: give it a category by hand and the rest can be asked.

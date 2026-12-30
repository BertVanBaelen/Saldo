# Saldo 1.4.4: an AI suggestion per unknown receipt line, and the reload button of 1.4.3 (design)

Status: approved by the owner on 24 December 2026 ("Ja, kassabonnen", on the proposal in the conversation of that day). A short design for a small change. Nothing is built.
Plan: `docs/superpowers/plans/2026-12-24-saldo-1-4-4-ai-receipt-lines.md`. Order: 1.4.2 (PR #46), 1.4.3 with the change below, 1.4.4, then the chatbot (1.5).

## Why

The owner asked: "ik wil voor de rekeningen te uploaden ook een ai voorstel per rij die niet gekend is", and a reload AI icon button when the suggestion on a transaction was not made by AI. "Rekeningen" are the till receipts (kassabonnen). The learned list of 1.2 knows what was bought before; a line it does not know has to be picked by hand. This is RECEIPT-5 of plan 1.2, deferred on 10 December 2026, now through Home AI instead of a model of its own.

**This reverses a decision.** On 10 December 2026 receipt text was not to leave the house (plan 1.2; the lines of a pharmacy are health data). With a cloud model in Home AI it now does. That is why nothing is asked by itself: the owner taps a button per receipt, and the button says where the text goes.

## What the owner sees

**On a receipt in review**, in the line-by-line steps and in the overview, when Home AI is on and ready and the receipt can be edited:

```
[ Vraag AI voor 7 regels ]
De winkelnaam en de tekst van deze regels gaan naar Google Gemini. Bedragen niet.

LOTUS KOEKJES MET STUKJES                          € 8,78
Voorstel van AI: Voeding › Snoep     [Gebruik voorstel]
```

- The button counts the lines without a category that were not asked yet, and disappears when there are none. While it runs it reads "AI denkt na… 3 van 7"; answers appear one by one and the owner can keep working.
- On a network-local model the sentence is "De winkelnaam en de tekst van deze regels blijven op je eigen netwerk."
- "Gebruik voorstel" sets the category as a pick by hand does (source `zelf`), so it is learned when the receipt is applied and AI is not needed for that line next time.
- No suggestion found: "AI vond geen voorstel." with the button **↻ AI** to ask again.
- A line with a "gelijkaardig" suggestion also has **↻ AI**. A different answer shows as "Voorstel van AI: …" next to it; the same one as "AI stelt hetzelfde voor."

**On a transaction (changes 1.4.3)**: when a suggestion that is not from AI is on the row, the button is an icon button in that line, `Voorstel: Boodschappen  [↻ AI]  [Gebruik voorstel]`. Without any suggestion the text button "Vraag AI" of the 1.4.3 design stays, because a lone icon is unclear there.

## Decisions

1. **One route, one line:** `POST /api/transactions/{id}/receipt/items/{itemId}/ai` asks about one line, stores the answer and answers that `ReceiptItem`. The web asks the lines one after another. No job, no batch route, no long request.
2. **What is sent:** of the merchant, as `counterparty`, only the words the bank's name for the payment holds too (possibly none: the PDF reader can take a customer's name on the receipt for the shop), the text of the line as `communication` (both through `ai.Mask`), direction `out`, the live expense categories. Never an amount, discount, quantity, date, file name or the PDF. Home AI is not changed: same client, same `/v1/choose`, same profile, same daily cap (default 300; each line is one question).
3. **An AI answer is stored apart from the category** (`receipt_items.ai_category_id`, `ai_asked_at`). So a line with only an AI suggestion still counts as "without a category": it blocks "Toepassen" and is never learned until the owner confirms it. It survives closing the sheet. It is stored with the text that was asked about, because SQLite reuses the ids of a removed receipt.
4. **The line gives its state in two fields:** `aiAsked` (true once an answer, also "none", was stored) and `aiCategoryId` (null when there is none, or when that category was archived, deleted or is no expense category).
5. **Errors are those of 1.4.3** (`409 ai_off`, `429 ai_limit`, `502 ai_unavailable`, 45 s deadline). Any of them stops the round; the answers that came stay, and nothing is stored for the failed line. An applied receipt is `409`, a hidden row `404`, a read-only member `403`, all before the add-on is called.
6. **First a trial.** Home AI's instruction speaks of a bank transaction, not of a receipt line, and no model was tried yet. Twenty invented lines go through the owner's provider first. Pass: at least 14 of 20 in the right main category and at most 3 in a wrong one. Not passed: stop and go back to the owner; the way out is a profile for receipt lines in Home AI (a small release there). (30 December: the owner chose to release without the trial and to judge it on their own receipts.)

## Change to 1.4.3

- `AIState` gets `categoryId` (the stored answer's category for `answer`, else null), so the detail can say "AI stelt hetzelfde voor (24 dec)." when AI agrees with the suggestion on the row. Without it that case would read "AI deed al een voorstel", which looks as if nothing happened.
- With a non-AI suggestion on the row: the icon button (`sync` icon and the text "AI", accessible name "Vraag AI", or "Vraag AI opnieuw" once asked) sits in the suggestion line. Under the line nothing while `unasked`; after an answer the text of the table, or the "hetzelfde" text.
- Everything else of that design stays as approved.

## Approaches

- **When to ask.** (A, chosen) One button per receipt: nothing leaves without a tap. (B) By itself after the upload: one tap less, but a pharmacy receipt goes out before the owner can decide.
- **Where the answer lives.** (A, chosen) Two new columns. (B) Only on the screen: no migration, but closing the sheet throws paid answers away. (C) As a new `source` with the category filled in: needs a table rebuild for its CHECK, and "Toepassen" would accept and learn answers nobody looked at.
- **The wire.** (A, chosen) The existing call. (B) A profile for receipts in Home AI: a better instruction, but a release there first; only if the trial says so.

## Goals, non-goals, anti-goals

Goals: every unknown line can get a suggestion with one tap; a confirmed line is known from then on. Non-goals: AI for the rest line or for finding the payment, a percentage, asking for several lines in one question, AI on an imported bank file. Anti-goals: receipt text leaving without a tap; a suggestion that is applied or learned without being confirmed; an error or log line that holds a merchant, a line, a secret or the add-on's text.

## Left to the builder

Class names and spacing in `ReceiptSheet.css`, and the names of test helpers.

## Not verified

Any model on real receipt lines (the trial is the first), the Ingress proxy's timeout, a real phone.

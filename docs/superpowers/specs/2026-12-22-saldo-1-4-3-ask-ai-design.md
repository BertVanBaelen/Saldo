# Saldo 1.4.3: say what the AI did for a transaction, and let the owner ask it now (design)

Status: approved by the owner on 22 December 2026 ("het is oke, geen aanpassing nodig"); changed on 24 December 2026 at the owner's request, see "Change of 24 December". A short design for a small change. The plan is
`docs/superpowers/plans/2026-12-22-saldo-1-4-3-ask-ai.md`. The owner said they would merge PR #46 (version 1.4.2) first; this work is version **1.4.3**
on a branch from `main`, and its version bump is the last step so a late merge of #46 only costs one conflict resolution.

## Why

After 1.4.1 the owner opens an uncategorised transaction and cannot tell whether the AI looked at it. Three different situations all show nothing:
the add-on was never asked (the step runs only after a bank sync, only for rows of the last 90 days, one question per counterparty and direction, and
it skips a counterparty that has a frequency suggestion, a decision or an answer), it was asked and found nothing (a stored "no answer", valid for 30
days), or it answered with a category that was archived since. The owner also wants a way to make the AI look at *this* counterparty now when the offer
on the row is not an AI one.

## What the owner sees

In the detail of an uncategorised row (phone sheet and desktop panel), under the category label and the existing offer line, only when Home AI is on and
ready (`GET /api/ai/status`), the row is on an account the owner may edit, and it is not an own-account transfer:

```
Categorie
  Voorstel: Boodschappen                    [Gebruik voorstel]     <- existing line, a frequency offer
  AI heeft dit nog niet bekeken.            [Vraag AI]
  [ Kies een categorie                      ]
```

| State of the counterparty (the server says it) | Line | Button |
|---|---|---|
| an AI offer is on the row | the existing "Voorstel van AI: …" line, nothing added | none |
| `none`: a stored "no answer", or an answer whose category is archived or of the other type | "AI vond geen voorstel (22 dec)." | "Vraag AI opnieuw" |
| `answer` but not offered (the owner decided that category before) | "AI deed al een voorstel (22 dec)." | "Vraag AI opnieuw" |
| `unasked` | "AI heeft dit nog niet bekeken." | "Vraag AI" |

Pressing the button asks Home AI now, stores the answer and shows the result: the "Voorstel van AI: …" line with "Gebruik voorstel", or the "AI vond
geen voorstel" line. While it runs the button reads "AI denkt na…" and is busy. A failure shows the server's one-line Dutch message and keeps the old
state. Nothing is applied without the owner's tap, as before.

## Change of 24 December

The owner asked for a reload AI icon button when the suggestion on a transaction was not made by AI. So with a non-AI suggestion on the row the button is
an icon button in that line, and the "AI heeft dit nog niet bekeken." line is left out there:

```
Categorie
  Voorstel: Boodschappen          [↻ AI]  [Gebruik voorstel]
```

Without any suggestion the text button "Vraag AI" of the table stays: a lone icon is unclear there. After an answer the text of the table shows under the
offer line, without its button. When AI answers the category that is already offered, the list shows it once (decision 2) and the line says "AI stelt
hetzelfde voor (24 dec)."; for that the state holds the answer's category: `{"state":…,"askedAt":…,"categoryId":2|null}` (`null` unless `answer`).

## Decisions

1. **Two routes, loaded when a detail opens.** `GET /api/transactions/{id}/ai` answers `{"state":"answer"|"none"|"unasked","askedAt":"…Z"|null,"categoryId":n|null}` and
   `POST /api/transactions/{id}/ai` (no body) asks the add-on and answers the new state in the same shape. Both need edit permission on the row's
   account (hidden: 404, read-only: 403) and refuse a row that cannot be asked about (categorised, split, amount 0, no counterparty name, own-account
   transfer) with `400` "Voor deze transactie kan AI geen voorstel doen.". Errors of the ask: `409 ai_off` "AI staat uit of is nu niet klaar." (no
   add-on, off, not ready, status unreadable), `429 ai_limit` "De daglimiet van AI is bereikt. Probeer het morgen opnieuw.", `502 ai_unavailable` "AI
   antwoordt nu niet. Probeer het later opnieuw." (any other failure). Nothing is stored on an error.
2. **A requested answer beats a frequency suggestion on its row.** Today `aiSuggestions` hides an AI answer whenever the frequency list holds the
   counterparty, so asking would show nothing. It now hides it only when the frequency list offers the *same* category (no duplicate); a different AI
   category is offered next to the frequency one, and the web's `offerFor` picks the AI item when both fit a row. The frequency suggestion stays in
   Suggesties. The automatic step is unchanged: it still skips every counterparty that has a frequency suggestion, so no tokens go there unasked.
   Side effect, accepted: an automatic answer that predates a later frequency suggestion also shows now.
3. **The ask is `ai.Service.Ask`**, in the package that already masks, validates the candidate and stores. It sends exactly what the automatic step sends:
   the masked counterparty and communication, the direction and the candidate categories, never an amount, a date or an IBAN. It ignores the 90-day
   window and the frequency skip (the owner asked), and it counts against Home AI's daily cap for Saldo's client. No contract change (contract v1,
   `Classify` as it is), no migration.
4. **A deadline of 45 s on the ask** (`aiAskTimeout`), because the server's `WriteTimeout` is 60 s (`server/cmd/saldo/main.go:234`) while the AI client
   waits up to 70 s. A slower add-on answers `502`. Found by reading; the Home Assistant Ingress proxy's own limit is not known.
5. **Demo mode answers one counterparty** ("Bakkerij De Graankorrel" gets "Boodschappen") from its fake add-on, so the feature can be shown and tested
   in the demo. The demo's fake still stores no key and sends nothing anywhere.

## Changes while building (24 December, after a review of the server part)

- The state is `unasked` for a question of before the viewer had a row of that counterparty and direction: one answer is stored per household, and its
  date would tell one user that the other had such a row.
- A booked row takes the arrival time of the pending row it replaces (same payment), so its state stays known.
- When the state is an answer the page does not offer, the detail loads the suggestions once more: the step after a sync answers later than the page loads them.
- The status call of an ask has the 10 s limit of the automatic step.
- Asking has its own busy state: the rest of the detail stays usable for the up to 45 s of an answer.
- **Decision 2 is replaced (the owner's choice, 24 December).** Its side effect is common: every counterparty where the owner chose otherwise than an
  earlier automatic answer showed the AI one first. Saldo's own suggestion now wins everywhere, as in 1.4. The answer to a question of now is shown by the
  detail that asked (page state, nothing stored), also for a category refused before. Later the line names it: "AI stelde Wonen › Energie voor (22 dec).",
  which replaces "AI deed al een voorstel".

## Approaches considered

- **Where the state lives.** (A, chosen) A route pair read when a detail opens: smallest, costs nothing on the list. (B) Put the states in `GET
  /api/suggestions`: one request, but the list grows with every open counterparty and every page load pays. (C) A field on every transaction: touches every
  list endpoint and test.
- **Precedence.** (A, chosen) Relax the frequency skip and prefer AI in `offerFor`: no schema change; the rare automatic case changes too. (B) A column on
  `ai_suggestions` that remembers "asked by hand" (migration 0031): exact, but a migration for an edge case.
- **Where the ask runs.** (A, chosen) `ai.Service.Ask`, next to the batch code. (B) A second path in the server package: duplicates masking and the candidate check.

## Goals, non-goals, anti-goals

Goals: the owner can always tell what the AI did for a row, and can ask it. Non-goals: showing a reason why a row was never asked (several can apply at
once); a button in the list or in Suggesties; asking for many rows at once; a model choice per ask. Anti-goals: an ask that stores an answer for a row the
viewer may not edit; an error that carries a counterparty, a communication, an IBAN, the secret, the host or the add-on's text; a call that outlives the
server's write timeout.

## Left to the builder

Exact class names and spacing (follow `.tx-offer`), the short date format (the one the detail already uses), and the test-helper names in
`web/src/test/helpers.tsx`.

## Not verified

The Ingress proxy's timeout; a real provider's answer; Safari, the Home Assistant app and the on-screen keyboard. The three states come from reading
`server/internal/ledger/aisuggest.go` and are proven by the plan's tests, not by a run on real data.

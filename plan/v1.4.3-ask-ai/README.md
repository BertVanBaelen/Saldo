# Version 1.4.3 · Vraag AI

**After this version you can** open an uncategorised transaction and see whether AI looked at it and what it found, and ask it now with one button, also when Saldo already suggests a category itself.

Status: **built** on branch `v1.4.3-ask-ai` (24 December 2026, version 1.4.3 set); it releases when merged to `main` after the owner's say-so.

Design: [2026-12-22-saldo-1-4-3-ask-ai-design.md](../../docs/superpowers/specs/2026-12-22-saldo-1-4-3-ask-ai-design.md). Plan: [2026-12-22-saldo-1-4-3-ask-ai.md](../../docs/superpowers/plans/2026-12-22-saldo-1-4-3-ask-ai.md).

## Features
| Id | Feature | Task |
|---|---|---|
| IMP-1 | What AI did for a transaction: never asked, nothing found, or an answer, with the day (`GET /api/transactions/{id}/ai`) | 1, 3, 5 |
| IMP-2 | "Vraag AI" asks about one transaction now (`POST` on the same path, `ai.Service.Ask`) | 2, 3, 5 |
| IMP-3 | "↻ AI" beside "Gebruik voorstel" when the suggestion is not from AI (owner's request of 24 December) | 5 |
| IMP-4 | An AI answer is offered beside a frequency suggestion of another category; two cards of one counterparty share their rows | 1, 4, review |

## Decisions
The five decisions of the design, and these, made while building:

| # | Decision |
|---|---|
| D1 | The state hides a question of before the viewer had a row of that counterparty and direction: the answer is stored once per household, and its date would tell one user about the other's transactions. |
| D2 | While AI is asked only its own button is busy: an answer can take 45 s. |
| D3 | An automatic AI answer from before the user's own choices is also offered first (accepted in the design). The review of 24 December shows this is common, not rare: the owner decides whether only an answer they asked for may win. |

## Known and left
1. A step after a bank sync that started before the user pressed "Vraag AI" can ask the same counterparty once more and replace the answer.
2. The `400` of the two routes tells that an IBAN belongs to an account in Saldo, also one the viewer cannot see (the receivables do the same).
3. Closing the detail while AI thinks and opening it again shows "AI heeft dit nog niet bekeken." until the answer is in: a second press is a second question.
4. A transaction that was still pending when AI was asked, and that the bank booked before this version was installed, says "AI heeft dit nog niet bekeken." From this version on a booked transaction keeps the time its pending one arrived.
5. Small things of the final review, not fixed: the line "AI deed al een voorstel" does not name the category the user refused; after an answer the button can be pressed again for the moment the suggestions reload; in Suggesties the focus skips one card after confirming an AI card that stood behind Saldo's card of the same counterparty, and "Nieuwe tegenpartij" returns on the AI card after "Negeren" on Saldo's; the two rows of one counterparty in the strip have the same accessible names; the result beside a suggestion may not be read aloud.
6. Not checked: a real provider, Home Assistant's own time limit on a request, Safari and Firefox.

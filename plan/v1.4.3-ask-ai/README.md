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
| IMP-4 | Saldo's own suggestion stays first; the answer to "↻ AI" takes its place in the detail where it was asked, and the line names what AI chose | 5, owner's choice of 24 December |

## Decisions
The five decisions of the design, and these, made while building:

| # | Decision |
|---|---|
| D1 | The state hides a question of before the viewer had a row of that counterparty and direction: the answer is stored once per household, and its date would tell one user about the other's transactions. |
| D2 | While AI is asked only its own button is busy: an answer can take 45 s. |
| D3 | The owner chose on 24 December: Saldo's own suggestion first, until they press "↻ AI". The answer then stays in the page only: no column that remembers "asked by hand", so no migration. The two cards per counterparty of the first build are gone. |

## Known and left
1. A step after a bank sync that started before the user pressed "Vraag AI" can ask the same counterparty once more and replace the answer.
2. The `400` of the two routes tells that an IBAN belongs to an account in Saldo, also one the viewer cannot see (the receivables do the same).
3. Closing the detail while AI thinks and opening it again shows "AI heeft dit nog niet bekeken." until the answer is in: a second press is a second question.
4. A transaction that was still pending when AI was asked, and that the bank booked before this version was installed, says "AI heeft dit nog niet bekeken." From this version on a booked transaction keeps the time its pending one arrived.
5. The result beside a suggestion may not be read aloud by every screen reader (`role="status"` is added together with its text).
6. Not checked: a real provider, Home Assistant's own time limit on a request, Safari and Firefox.

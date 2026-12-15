# 1.3-2 · Clearer transfer wording

| | |
|---|---|
| Version | [1.3 App features and clearer transfers](README.md) |
| Status | built 10 Dec 2026 (version 1.3.0 set; reviewed once at the end, see the version README) |
| Size | S |
| Features | XFER-1 |
| Concepts | internal-transfer, transaction, scope, period-overview |
| Depends on | – (1.2 is merged) |

## Goal
A person who reads a transaction or Overzicht can tell, without knowing the word "overschrijving", whether money between their own accounts counts as income or spending, and what the two buttons on a transaction do. **No number changes**: no server code, no migration, no API field, no change to detection.

## What a transfer does today (checked in the SQL, 10 Dec 2026)
A row is a *transfer* for the viewer when a partner row exists on another account they can see (the counterparty IBAN is an own account, or the opposite amount appears on another own account within 3 days) unless the viewer overrode it (`transfer_overrides`, per user). `reportBucket` in `server/internal/ledger/reports.go` then decides, per view:

| Situation | Overzicht |
|---|---|
| Both accounts are in the view (for example Alles) and the other history has started | left out |
| To a savings or investment account | Gespaard (net: a withdrawal subtracts) |
| Personal to shared, or the other side is outside the view (one account filtered) | an expense row "Naar gedeelde rekening" / "Naar eigen rekening"; incoming, the income row "Overschrijvingen" |
| Marked by hand and no partner row exists | left out |

The same flag also removes the row from the "te categoriseren" count (`uncategorisedCond`), makes the creation of a receivable refuse the row (`msgRecvTransfer` in `ledger/receivables.go`), and is ignored by the forecast (account-level, viewer independent).

So "exclude from Overzicht" is exactly right for the first and last row, which is the plain "tussen eigen rekeningen" kind, and wrong for Gespaard and for the one-account view.

## Options considered
| | What | Verdict |
|---|---|---|
| **A. Relabel only** | Keep the logic. Say what the flag does in plain Dutch, rename the two buttons | **Chosen (user, 10 Dec)** |
| B. A real "exclude" flag replacing the override | Always out, in every view, also for non-transfers | Rejected: changes numbers (existing overrides would flip meaning; a forced exclude loses the Gespaard and shared logic); the Vorderingen check and the "te categoriseren" count need remapping; needs a migration. Without a partner row today's override already does it |
| C. Both | The automatic transfer plus a separate exclude flag | Rejected: two near-identical switches are more confusing than today |

The cases that decided it (brainstorm, 10 Dec):
- **Shared account, €450 a month:** Alles must leave it out (the shared account's rent and groceries count there), Persoonlijk must show it as an expense (it left your own money), Gedeeld counts it as income. A flag or a category gives one answer for all views, so only view-dependent logic is right. *Transfer logic wins.*
- **Importing years of history:** detection pairs every row at once; a flag is per row and has no rules. *Detection wins.*
- **A bank charge refunded a week later (same account):** two ordinary rows that never pair; flagging both leaves them out. *A manual exclude wins, and today's override already does it, only misnamed.*
- **Savings at a bank Saldo does not know:** detection cannot see it; a category with "Telt als gespaard" counts it as Gespaard, split by purpose. *A category wins.* (A saving category also works for deposits and withdrawals of known accounts; the detection is the automatic version of it.)

## Wording (my proposal, approved with the analysis on 10 Dec 2026; the strings can still change in review)
| Where | Now | Proposed |
|---|---|---|
| `TransactieDetail.tsx` label, kind `internal` | "Overschrijving tussen eigen rekeningen" | "Tussen je eigen rekeningen" |
| its note | "Overschrijving tussen je eigen rekeningen. Telt niet als inkomen of uitgave." | "Je verplaatst eigen geld tussen twee van je rekeningen. Het telt niet mee in het totaal van Overzicht; per rekening zie je het wel." |
| button, row is not a transfer | "Is een overschrijving" | "Niet meetellen in Overzicht" |
| button, row is a transfer | "Is geen overschrijving" | "Wel meetellen" |
| button, after a hand mark | "Terug naar automatisch" | unchanged |
| toasts | "Gemarkeerd als overschrijving" / "Gemarkeerd als geen overschrijving" / "Weer automatisch" | "Telt niet meer mee in Overzicht" / "Telt weer mee" / "Weer automatisch" |
| Overzicht income row (one-account view), `lib/reports.ts` | "Overschrijvingen" | "Van eigen rekeningen" |
| Transacties filter chip, `Transacties.tsx` | "Inkomen · overschrijvingen" | "Inkomen · van eigen rekeningen" |
| footnote, `OverzichtSheet.tsx` `transferNote` and the same sentence written out in `StartSpending.tsx` | "Overschrijvingen tussen je eigen rekeningen (€ X) tellen per rekening mee, maar niet in het totaal samen." | "Geld tussen je eigen rekeningen (€ X) telt per rekening mee, maar niet in het totaal samen." (one string: `StartSpending` uses the exported helper) |
| `Categorieen.tsx` help text | "Overschrijvingen tussen je eigen rekeningen herkent Saldo zelf: ze tellen niet mee als uitgave of inkomst. Wat naar een spaarrekening gaat, telt als gespaard." | "Wat je tussen je eigen rekeningen verplaatst, herkent Saldo zelf: het telt niet mee als uitgave of inkomst. Wat naar een spaarrekening gaat, telt als gespaard." |

Left as they are, on purpose:
- The notes for kinds `saved` and `shared` ("Overschrijving naar je spaarrekening…", "…naar de gedeelde rekening…"): there the word is the bank sense and the note already says what happens.
- The texts about recognising an account by its IBAN (`Rekening.tsx`, `Rekeningen.tsx`, `AddAccount.tsx`, card "Overschrijvingen naar deze rekening"): they are about the bank transfer itself.
- The planning item type "Overschrijving naar / van" (open question O1 of the version README).
- Code names and the API: `transfer`, `transferKind`, `transferOverride`, `setTransfer`, the drill-down value `inkomen-overschrijving` (it is in URLs and tests). `docs/api.md` does not change.

For a transfer to savings, "Wel meetellen" means "count it as an ordinary expense, not as Gespaard"; the note under the row says what it is today, so the button is read next to it.

## Steps
1. **Agree the wording** with the user (the table above) before editing; change the table, not the code, if a phrase is wrong.
2. **Transaction detail.** Labels, notes, the two buttons and the toasts in `web/src/pages/TransactieDetail.tsx` (`TRANSFER_LABEL`, `TRANSFER_NOTE`, the `transferMark` block, `mark()`).
3. **Overzicht and Transacties.** The income row name in `lib/reports.ts`, the chip text in `Transacties.tsx`; keep the `inkomen-overschrijving` value.
4. **Footnote.** `StartSpending.tsx` uses `transferNote` from `OverzichtSheet.tsx` instead of its own copy of the sentence.
5. **Categorieën** help text.
6. **Tests.** Update the tests that assert a changed string: find them with a search for "overschrijving" in `web/src` (the most are in `TransactieDetail.test.tsx`; also `Transacties`, `Overzicht`, `Start` and `reports` tests). Test data such as the CSV row "Overschrijving" in `test/helpers.tsx` is bank text and stays.
7. **Docs.** `analysis/concepts/internal-transfer.md` ("Dutch labels"), `analysis/screens/transacties.md` (the buttons), `saldo/CHANGELOG.md`, `plan/README.md`.

## Tests (brief; one full run at the end)
Only strings change, so only the suites that assert them need a run while working: `TransactieDetail`, `Transacties`, `Overzicht*`, `Start*`, `Categorieen`, `reports`. A final search for the old button texts must find nothing. No server test changes.

## Done when
In the demo, the transaction of an own-account transfer, of "Naar spaarrekening" and of "Naar gedeelde rekening" each say in plain words whether and where they count; the two buttons say what they do; Overzicht and Start say the same thing in the same words; no old button text remains; the numbers in every view are unchanged. The full gate is green.

## Open question, not in this phase
The planning item type "Overschrijving" (Soort › "Overschrijving naar / van") has no numeric effect in the forecast: only `saving` (the Gespaard line) and `contribution` (the shared account's required contribution) are special in `server/internal/planning/forecast_project.go`; a `transfer` is counted like an expense or an income. Its remaining effects are the label "· overschrijving", the kind that detection prefills when a recurring payment goes to an own account (`detectKind`), and that it cannot carry a category. Merging it into "Gewone uitgave" / "Gewone inkomst" would remove one concept from the form, but touches stored `kind` values, `kindsFor`, `KIND_LABEL`, detection and tests. Decide after 1.3-2 is seen in use (O1).

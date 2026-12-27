# Account

Analysis: 3, 4.7, 4.8, 6.3, 8 · Data: `account`, `account_source`, `balance_snapshot` · Screens: [start](../screens/start.md), [rekeningen](../screens/rekeningen.md), [transacties](../screens/transacties.md) · Phases: [0.1-1](../../plan/v0.1-mockup/01-foundation-and-start.md), [0.1-4](../../plan/v0.1-mockup/04-rekeningen-meer-meldingen.md), [0.1-6](../../plan/v0.1-mockup/06-decisions-in-the-mockup.md), [0.1-7](../../plan/v0.1-mockup/07-missing-designs.md), [0.2-1](../../plan/v0.2-foundation/01-spike-enable-banking.md), [0.2-6](../../plan/v0.2-foundation/06-first-bank-link.md), [0.3-1](../../plan/v0.3-bank-sync/01-sync-engine.md), [0.3-3](../../plan/v0.3-bank-sync/03-transacties.md), [0.3-4](../../plan/v0.3-bank-sync/04-rekeningen-and-manual-accounts.md), [0.3-5](../../plan/v0.3-bank-sync/05-start-balances.md), [0.6-1](../../plan/v0.6-shared-accounts/01-membership-and-lifecycle.md), [0.9-1](../../plan/v0.9-notifications/01-email-templates.md), [1.0-1](../../plan/v1.0-release/01-export.md), [1.0-3](../../plan/v1.0-release/03-backup-and-restore.md), [2.0](../../plan/v2.0-investments/README.md)

## Types
| Type | Dutch | Source in v1 | Buffer | Counts as available money |
|---|---|---|---|---|
| current | zichtrekening | bank API (Enable Banking), or manual without a bank link | yes | yes |
| savings | spaarrekening | manual balance, plus the transfers Saldo recognises when it has an IBAN (2.0) | no | no |
| investment | belegging | manual (2.0): purchases and sales per ETF or share, or the total value ([investment](investment.md)) | no | no |

## Rules
- Bank accounts are keyed by **IBAN** (unique among API accounts). Account ids change per bank session, so always match by IBAN.
- **Personal or shared** follows from the number of members (one, or more than one); see [scope](scope.md). Every current account has its own buffer and forecast.
- Manual accounts are **private** to their creator. A manual account is a savings account, an investment (2.0), or a current account without a bank link (then it has a buffer and a forecast from its manual balance). A manual account may carry an IBAN **only to recognise transfers** to it. That IBAN is never used for grouping or joining.
- Each sync stores the **bank-reported balance** as a `balance_snapshot`. The forecast starts from it, not from a sum of transactions.
- Savings balances are updated by hand. The app keeps a history and shows the date (risk 8): "Handmatig · bijgewerkt 2 okt". Since 2.0 an update also asks what you put in yourself, so the rest is interest, and a savings account with an IBAN adds the transfers since the last update: "Geschat · 2 overschrijvingen sinds 2 okt" ([investment](investment.md)).
- Every account has its own **colour** (8 to choose from), used wherever the account itself is shown (decision 3 Nov 2026), and its own **minimum buffer** in cents (current accounts only), both set under Rekeningen. On a shared account, name, colour and buffer apply to all members and are changed by members with Bewerken.
- Personal accounts are green with a person icon, shared accounts violet with a two-person icon ([design-system](design-system.md)).
- Lifecycle (4.8): remove a bank link (keep or delete history), remove an account from your login, manager hand-over ([shared-account](shared-account.md)).
- IBANs in messages are masked: `BE68 •••• •••• 4821`.

## Account colours
Eight colours, separate from the category pastels (keys green, violet, blue, teal, orange, pink, yellow, gray; labels Groen, Violet, Blauw, Petrol, Oranje, Roze, Oker, Grijs). Icons on an account colour use `--onAcc`. Hex values per theme: [rekeningen](../screens/rekeningen.md#account-colours-8). Demo: Zichtrekening green, Spaarrekening orange, Reserve yellow, Gedeelde rekening violet. A savings account shows "Telt niet mee in de planning" instead of a buffer.

## Data
- `account`: type, source (`api` | `manual`), IBAN, name, colour, minimum buffer (cents), currency, created by; `tracking` (`positions` | `total`, investments only, 2.0).
- `account_source`: account, provider connection, priority (`primary` | `fallback`).
- `balance_snapshot`: account, balance (cents), date, origin (`bank` | `manual`), `own_in` (what you put in yourself since the previous one; empty is unknown, 2.0).

## Demo values (18 Nov 2026)
| Account | Scope | Balance | Buffer | Icon colour |
|---|---|---|---|---|
| Zichtrekening | Persoonlijk | € 1.968,82 | € 900 | green |
| Gedeelde rekening | Gedeeld | € 946,08 | € 600 | violet |
| Spaarrekening | Persoonlijk, savings | € 12.500,00 | – | orange |
| Reserve | Persoonlijk, savings | € 4.200,00 | – | yellow |

The app's demo differs since 2.0: Spaarrekening € 12.900,00 (two transfers since 2 October), and the investments Beleggingen € 7.906,38 (blue) and Pensioenspaarfonds € 4.612,35 (teal).

## Related
[scope](scope.md) · [shared-account](shared-account.md) · [bank-connection](bank-connection.md) · [buffer-and-states](buffer-and-states.md) · [investment](investment.md)

## Shared flag (0.8-0b)
`accounts.shared` (0 or 1, manager only, `PATCH /api/accounts/{id}` with `{"shared": true}`): with it a one-member account is shared (scope Gedeeld, "Naar gedeelde rekening", contributions). The API's `kind` is the one derived value (flag or more than one member); a flagged account with one member lists its manager as its only member. The switch lives in the "Delen" card of the account page; the flag stays on when the last other member leaves and the manager switches it off only while nobody else is a member or invited. An account also carries `invitations` (open invitations, for its manager only). See [shared-account](shared-account.md) and [rekeningen](../screens/rekeningen.md).

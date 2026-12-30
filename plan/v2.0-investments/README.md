# Version 2.0 · Savings and investments

**After this version you can** see on one page what you save and invest and how much of it is growth, apart from what you put in yourself, with a closing price every night for the ETFs and shares you enter per purchase.

Status: **2.0-1 to 2.0-4 built** on branch `v2.0-savings-and-investments` (26 December 2026), with demo, export and docs (27 December 2026). The link with Saxo, on the server and on the screens, and all six main tabs in the bar of a phone (30 December 2026). Saxo in the demo and the docs (30 December 2026). **To do:** the owner links their own account, and the release. Not merged, no version number set.

Design: [2026-12-25-sparen-en-beleggen-design.md](../../docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md). Plan: [2026-12-25-saldo-2-0-savings-and-investments.md](../../docs/superpowers/plans/2026-12-25-saldo-2-0-savings-and-investments.md). Concept: [investment](../../analysis/concepts/investment.md). Roadmap: [../README.md](../README.md).

## Parts
The ids are those of the design. They replace INV-1 to INV-3, the outline of before the design.

| Id | Part | Tasks | Size | Status |
|---|---|---|---|---|
| 2.0-0 | Trial of the price service with the owner's own key | 1 | S | passed, 26 Dec 2026 |
| 2.0-1 | Savings and funds: value, own money and growth; a balance that follows the transfers Saldo recognises (migration 0032) | 3 to 6 | M | built, 26 Dec 2026 |
| 2.0-2 | The page Vermogen, the sixth main tab, the card "Sparen en beleggen" on Start | 7 to 9 | M | built, 26 Dec 2026 |
| 2.0-3 | Prices from EODHD: a key per user, what an ISIN is, closing prices every night (migration 0033) | 11, 12, 14, 15 | M | built, 26 Dec 2026 |
| 2.0-4 | ETFs and shares per purchase and sale, and what each is worth and earned | 10, 13, 15, 16 | L | built, 26 Dec 2026 |
| 2.0-5 | Trial of Saxo with the owner's own account | 2 | S | passed, 26 Dec 2026 |
| 2.0-6 | Saxo: signing in, and staying signed in | 17, 19 | M | built, 30 Dec 2026; the owner's own account to do |
| 2.0-7 | Saxo: purchases and sales arrive by themselves | 18, 19 | M | built, 30 Dec 2026; the owner's own account to do |
| 2.0-8 | Demo, export, docs and release | 20, 21 | S | demo, export and docs done, 30 Dec 2026; the release to do |

## Decisions
The owner's are in the design, all others in the plan under "Decided here, not in the spec". The ones that show most:

| # | Decision |
|---|---|
| D1 | In doubt an amount is own money, never growth. Growth that is only partly known says "deels onbekend" and shows no percentage. |
| D2 | A trade for € 0 (the extra pieces of a split) counts from the first closing price on or after its day. |
| D3 | A position without a price counts at what was paid for it. |
| D4 | A free key follows at most 18 ETFs and shares. Saldo says so and does not enforce it: a paid key has no such limit. |
| D5 | The link with Saxo will only read, never order. |

## Before the release (open)
1. The owner saves a wrong and a right key on the real server and lets one night pass. Until then a night with a real key is not checked.
2. A local database that ran an earlier migration 0033 of this branch must be made anew.
3. For the owner to decide: a member with "Bewerken" may update the balance of a shared savings account on the server, but the web shows that form to the manager only.
4. What only a phone can show: [docs/phone-check.md](../../docs/phone-check.md).

## Known and left
1. Only prices in euro, looked up by ISIN. Without one, an investment is kept by its total value.
2. No dividends as such, no taxes: the growth is not a taxable gain.
3. A split is typed by hand, as a purchase for € 0 on its day.
4. An investment cannot be shared.

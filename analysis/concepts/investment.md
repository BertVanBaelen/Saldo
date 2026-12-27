# Investment, own money and growth

Analysis: 1 (scope v2), 3 · Data: `positions`, `trades`, `prices`, `accounts.tracking`, `balance_snapshots.own_in`, price key and last round on `users` · Screens: Vermogen, the card "Sparen en beleggen" on [start](../screens/start.md), the page of an account ([rekeningen](../screens/rekeningen.md)), Instellingen › Koersen ([instellingen](../screens/instellingen.md)) · Design: `design/project/sparen-en-beleggen/` · Code: `server/internal/wealth`, `server/internal/prices` · Phases: [2.0](../../plan/v2.0-investments/README.md)

Built in 2.0 (26 December 2026). Reasons and rejected options: the [design](../../docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md). For the user: [DOCS](../../saldo/DOCS.md#savings-and-investments).

## Growth
- An account has a **value** and **own money** on every day. Growth is value minus own money; over a period, what that difference became bigger or smaller. Nothing of it is stored.
- **In doubt an amount is own money, never growth.** When a part is not known, the screen says "rente onbekend", "groei onbekend" or "deels onbekend", without a percentage.
- The percentage is the growth since the beginning against the most own money that was ever in. It is not a return per year.
- On savings growth is called "rente", on investments "groei" or "koerswinst".
- Savings and investments never enter the forecast, a buffer, a budget or a notification, and their sum carries no verdict ([scope](scope.md)).

## Three ways to keep an account
| | Value | Own money |
|---|---|---|
| Savings account | the last balance typed, plus the transfers recognised since then when it has an IBAN ([internal-transfer](internal-transfer.md)) | "Zelf gestort" per update; the first balance counts whole |
| Investment, "Totale waarde" | the last value typed | "Zelf ingelegd" per update; empty on the first one makes the growth unknown |
| Investment, "Per ETF of aandeel" | pieces × closing price, per position | what the purchases cost with their costs, minus what the sales brought in |

How an investment is kept (`accounts.tracking`) is chosen when it is made and does not change. An investment is manual and private: it cannot be shared and holds no transactions.

## Positions, trades and prices
- A **position** is one ETF or share in one account, found by its ISIN. A **trade** is a purchase or a sale on a day. You cannot sell more than you had on that day.
- The price that counts is the last one known: a closing price, or the price of a trade when that is newer. A position without any price counts at what was paid for it.
- **Split:** a trade for € 0 with the extra pieces, on the day of the split. It counts from the first closing price on or after that day, so nothing jumps in between. That is why no screen multiplies pieces by a price itself.
- **Prices** come from EODHD with a key per user, once a night after 04:00 Belgian time, in euro only. A new ETF brings the closing prices of the past year along. "Geen nieuwe koers sinds …" appears after more than six days without a new one.
- A free key follows 18 ETFs or shares: 20 calls a day, one per ETF a night and two for a new one.
- What goes out and how the key is kept: [security baseline](../../docs/security-baseline.md), "Prices (2.0)".

## Data
- `positions`: account, ISIN, exchange code, name. `trades`: position, buy or sell, date, quantity, price, amount without costs, costs, origin. `prices`: position, date, closing price. All go with the account; no price is shared between accounts.
- Amounts are whole cents, a quantity millionths of a piece, a price hundredths of a cent.

## Not in 2.0
Dividends, prices in another currency, reading purchases from a file, a return per year, taxes. The link with Saxo is the next part of 2.0 and not built yet.

## Demo values (18 Nov 2026, the app only)
| Account | Kept | Value | Growth since the beginning |
|---|---|---|---|
| Beleggingen | per ETF | € 7.906,38 | +€ 609,07 · + 8,3 % |
| Pensioenspaarfonds | total value | € 4.612,35 | +€ 612,35 · + 15,3 % |
| Spaarrekening | savings | € 12.900,00 | +€ 164,70 rente |
| Reserve | savings | € 4.200,00 | € 0,00 rente |

## Related
[account](account.md) · [scope](scope.md) · [internal-transfer](internal-transfer.md) · [money-and-format](money-and-format.md) · [demo-data](demo-data.md)

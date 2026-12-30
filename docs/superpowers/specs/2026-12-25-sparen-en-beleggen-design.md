# Saldo 2.0: savings and investments, with real growth (design)

Status: **approved by the owner on 25 December 2026. Built on 26 December: 2.0-1 to 2.0-4 (savings, Vermogen, prices, ETFs). The Saxo trial passed the same day; the link was built by 30 December, version 2.0.0.** The owner chose the approach first (see "Decided by the owner"). Checked twice against the code by a second reader (the Saxo part in the second round); the findings are worked in, and the calculation rules were worked through with small numbers. What Saxo really sends is not tried yet: that is phase 2.0-5. Build plan: `docs/superpowers/plans/2026-12-25-saldo-2-0-savings-and-investments.md`; the small points it settles stand at its end.

Mockup: the canvas *Saldo – sparen en beleggen* (artifact `d673bb6a-400c-407d-b0ee-283d4d0e3fc8`): `Main` (Vermogen on a phone), `Telefoon-Belegging`, `Telefoon-Spaarrekening`, `Telefoon-Rekening-Toevoegen`, `Telefoon-Aankoop`, `Start-Kaart`, `Desktop-Vermogen`. Its figures are invented. Where this document differs from it, this document wins ("Where this differs from the mockup").

This replaces the three phases in `plan/v2.0-investments/` (INV-1 to INV-3).

## Why

The owner asked to add investments, ETFs and savings accounts, and that it "would be great if I could even track how much my investments went up". I think the point is one honest number: what the money earned by itself, apart from what the owner put in.

What exists today does not give that. A savings account in Saldo shows "Sinds 3 juni: + € 2.400", which mixes deposits with interest, and its balance stands still until it is typed again, although Saldo already recognises the transfers to it. An investment account cannot be made at all; only the database and the reports are ready for one.

## Decided by the owner (25 December 2026)

1. **Purchases are typed by hand**, per ETF or share; Saldo fetches the closing price every night.
2. Growth = value now minus what you put in yourself. A deposit never counts as gain; for savings the difference is interest.
3. Funds without a price are kept by their total value.
4. **A link with Saxo is part of 2.0**, so purchases there arrive by themselves (section 9). The owner knows that 2.0 comes out later because of it. Purchases elsewhere are typed.

## Goals, non-goals, anti-goals

Goals
- G1. Vermogen shows what you save and invest, and how much that grew in 6 months, 1 year or in total, apart from what you put in.
- G2. An ETF shows its value, its gain in euro and percent, and its purchases, without any work after typing them.
- G3. A savings account follows the transfers to it, and shows its interest apart.
- G4. Purchases and sales at Saxo arrive by themselves.

Non-goals
- CSV import, a link with another broker than Saxo, a yearly return (IRR), dividends paid out, cash that waits at the broker, prices in another currency than euro, crypto.
- Tax. The gain in Saldo is not the taxable gain (for purchases before 2026 that starts from the value on 31 December 2025).
- Sharing an investment account, or switching one between "per ETF" and "total value" afterwards.
- Notifications about prices.

Anti-goals (a failure even if it works)
- Own money shown as gain. **In doubt Saldo counts it as own money, never as growth.**
- An amount for the same account that differs between two screens.
- A verdict on a sum, or savings and investments in the forecast, a buffer or "vrij te besteden".

## Approaches

- **A. Type purchases, fetch a price every night. Chosen by the owner, together with D.** Gain per ETF, always current. Costs: every purchase is typed, and a price service is needed.
- **B. As A, with a CSV import per platform.** Less typing for who buys every month, but every platform has its own file. Can be added later: an import would write the same purchases.
- **C. Total value only.** No service from outside, but no gain per ETF and every value typed by hand. This is what funds without a price use.
- **D. As A, plus a link with Saxo. Chosen by the owner.** No typing for Saxo. Costs: an app the owner requests at Saxo, a session that has to be kept alive, and signing in again now and then. It fills in the same purchases as A, so it comes on top and replaces nothing. A platform without a link keeps A or C.

Price service: **EODHD**, free plan. It searches by ISIN, gives unadjusted closing prices, allows 20 calls a day and one year back, and its terms allow private use. Yahoo needs no key but is unofficial and can stop any day; the free plan of Twelve Data seems to cover US exchanges only.

## How it works

### 1. One rule for every account
Every account in Vermogen has, on any day, a **value** and an amount of **own money**.

- **Growth over a period** = (value − own money) at the end − (value − own money) at the start. For an account that begins inside the period, the start is 0, except for a gain it already had when it was added (a fund, or the "Beginstand" of section 9): that counts in "Alles" only, never in "6 mnd" or "1 jaar".
- **Percentage** = total growth ÷ the most own money that was in at the end of any day. So it stays right after selling half, and after selling one ETF to buy another. Shown for investments only, and only for the total, not for a period.
- A period starts 6 months or 1 year ago to the day; the figures are calculated for that day, not for the nearest of the chart's points (about one a week). Growth of a typed account lands on the day you typed it, so its date always stands beside it.
- All of it is calculated when it is read. Nothing derived is stored, so correcting an old purchase corrects everything after it.

| Kind | Value on a day | Own money on a day |
|---|---|---|
| Savings, and an investment by total value | the last typed amount, plus the transfers recognised since | what you put in, see 2 |
| Investment per ETF or share | quantity held × last known price, summed | purchases (with costs) minus sales (after costs) |

### 2. Savings, and investments by total value
Only for `source = 'manual'`; a manual current account and every bank account stay as they are.

- **Recognised transfers** are booked rows on the viewer's other accounts whose counterparty IBAN is this account's IBAN, in and out, without the rows the viewer marked as no transfer. When two accounts of the viewer have that IBAN, the oldest one gets them, as in the transaction list. (The list "Overschrijvingen naar deze rekening" also shows pending rows and stops at 50, so this is a query of its own.)
- **The balance moves by itself:** `balance` in the accounts list becomes the last typed amount plus the recognised transfers dated after it, up to today. It is one number for every screen (Start, Rekeningen, Rekening, Vermogen), with "Geschat · 2 overschrijvingen sinds 2 okt" beside it. Without an IBAN the typed amount stands, as today.
- **Updating the balance** gets one field more: "Zelf gestort sinds 2 oktober" (minus for a withdrawal). With an IBAN it is filled in with the recognised transfers. While you type, one line says what follows from it: "Dat geeft € 36,00 rente." A deposit Saldo cannot see (from a partner, another bank, or made the same day) shows up there as interest that is too high, before you save. On a shared account the field says "Samen gestort sinds …".
- **What you save is stored, also when you changed nothing.** So interest already shown never changes when a bank link or its history is removed.
- **Unknown stays own money.** The field may be left empty when there is nothing to fill in. Then, and for every amount typed before this version, the whole difference counts as own money and the row says "rente onbekend". A growth in which such a row takes part says "deels onbekend" beside the amount, or "rente onbekend" (a fund: "groei onbekend") when there is no other growth, and shows no percentage. The first typed amount is own money too.
- **A row of the Geschiedenis can be tapped** to fill in or correct it, in the same form with the recognised transfers of that interval proposed. That is how the interest of the past appears: one tap per old row. Correcting a row changes that row only. A new amount between two others needs its own money filled in, and takes it off the next row, so the total stays right.
- **A new fund** asks "Waarde vandaag" and "Zelf ingelegd".

Stored as one nullable column on `balance_snapshots`: own money put in since the previous point (on the first point: up to and including that day). `NULL` means unknown.

### 3. Investments per ETF or share
- **A purchase or sale:** ISIN, date (not in the future), quantity (up to 6 decimals), price per piece (up to 4 decimals), costs including the stock-exchange tax. The total is calculated. The ISIN's check digit is verified first, so a typing error costs no call.
- The form shows what the ISIN is ("iShares Core MSCI World · Euronext Amsterdam · € 118,40") before it is saved. For an ETF already on the account you pick it instead of typing the ISIN.
- The amount in euro is stored with every purchase and sale; the price per piece only serves as a known price.
- The server refuses a typed balance on such an account: its value always follows from the pieces.
- Purchases and sales can be changed and deleted. A sale of more than you held on that day is refused, also when an earlier purchase is changed or deleted. On one day purchases come before sales.
- A price of € 0 is allowed: that is how free shares, or the extra pieces of a split, are entered. Such a line counts in the value only from the first known price dated on or after its own day; until then the position is worth what it was without that line, so a split does not show as growth.
- **The price of a day** is the last known price on or before it: a closing price, or the price of your own purchase or sale (not a price of 0; a closing price wins on the same day). When that is more than 10 days old and a closing price follows within 10 days, that one counts; otherwise "1 jaar" could start from a purchase price of years ago. Before the first closing price the chart rests on your own purchases, and says so: "Vóór 25 december 2025 kent Saldo alleen je aankoopprijzen."
- A position sold completely moves to "Verkocht" with what it earned, and stays in the growth.
- The account's `balance` is the value; `balanceDate` the day of the newest price of what is still held: a closing price, or the price of a purchase or sale. Once everything is sold it is the newest price of all.

Everything is stored as whole numbers: quantity in millionths, prices in hundredths of a cent, amounts in cents, rounded per position. The multiplication can exceed 64 bits, so a typed amount is bounded and the calculation guarded.

### 4. Prices
- **The key is per user**, typed in Instellingen under "Koersen" with an explanation of how to get a free one. The terms forbid sharing a key, so a partner who also wants prices uses a key of their own. It is stored sealed like the bank key, checked with one call when saved, and never shown or sent back. Removing it stops the lookups; the prices already there stay.
- **Without a key** you can still add savings and funds by total value. "Per ETF of aandeel" then says that a key is needed, with a link.
- **A new ISIN** costs two calls: one search, one year of closing prices. Saldo takes a listing in **euro** with exactly this ISIN, in a fixed order of exchanges (Amsterdam, Xetra, Paris, Brussels, Milan, then any other), whose last price is at most 10 days old. No such listing: "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde." Nothing is saved then.
- **Every night after 04:00**, like the bank sync and with the same catch-up, one call per different ETF of the user, for the last 7 days (so a corrected price is taken over too). The one with the oldest price goes first, so with more than 20 ETFs they take turns. An ETF that fails waits for the next night; a wrong key or the daily limit ends the round; without a connection the round is tried again at most twice that night. The night and the number of tries are stored, as for the bank sync, so a restart does not start counting again.
- **When it goes wrong** the last price stays and the account says why: "Geen nieuwe koers sinds 3 nov", "De koersdienst weigert je sleutel" (with a link), or "Daglimiet van de koersdienst bereikt".
- **What leaves the house:** the ISIN or the exchange code of an ETF, and your key. Never a quantity, amount, date of purchase or name. EODHD does see which ETFs you ask about, and your server's address. The form says so.

### 5. The screens
- **Vermogen** as in the mockup: the total ("Samen, ter info"), Beleggen and Sparen with their growth, the growth card with 6 mnd / 1 jaar / Alles, and the accounts. Above it the switch Alles / Persoonlijk / Gedeeld of the other main tabs, so its total always equals the card on Start. Without accounts: an empty state that explains both kinds and leads to "Rekening toevoegen".
- **Rekening**: an investment has growth, positions and purchases, or growth and the update form. A savings account has a "Rente" card instead of "Saldoverloop". "Rekening toevoegen" gets the third kind, "Belegging". Recent transactions and Delen are not shown on an investment, and the server refuses to share one, to invite someone to it and to import a CSV file into it.
- **A main tab, switched in Onderdelen, on by default.** **On a phone all six stand in the bar** (owner, 30 Dec 2026): the tab Meer went, and its page, now "Profiel en beheer", opens from the profile avatar on top of every main tab. Built before that: five in the bar and the rest on top in Meer. On a desktop it is in the sidebar. New users see it in the first-sign-in list like the others. An app that is still open on the old version cannot save its tabs until it is reloaded.
- **Start** gets the card "Sparen en beleggen" for the chosen scope. While Vermogen is on, those accounts stand in that card and not in the account lists as well. While it is off, Start is as today.
- Every text that says "spaarrekening" and now also means an investment is corrected (Start, Rekeningen, Rekening, Transacties, Overzicht, the transfer texts).

### 6. The rest of Saldo
- A transfer to an investment account with an IBAN becomes "Gespaard" in the transaction list too; in the reports it already is.
- Forecast, buffers, budgets, Overzicht and notifications do not change: they only take current accounts.
- The export gets the purchases and the own money, in the part "accounts".
- Demo mode has an invented portfolio and a fake price service, and sends nothing.

### 7. Data and routes
Migration (additive, no row rewritten; the changelog says to take a backup):

| Table | What |
|---|---|
| `accounts` | + `tracking`: `positions` or `total`, for an investment only |
| `balance_snapshots` | + `own_in` (cents, nullable), see 2 |
| `users` | + the sealed price key, the last round (night, number of tries, outcome) |
| `positions` | account, ISIN, exchange code, name, Saxo's own number for it. One per account and ISIN when typed, one per account and Saxo number when linked (the same ETF on two exchanges is two positions); the ISIN is empty while no price is linked |
| `trades` | position, buy or sell, date, quantity, price, amount in euro, costs, whether the costs were typed, Saxo's trade number (once per account) |
| `prices` | position, date, closing price |
| `broker_links` | user (one Saxo link each, deleted with the user), account (empty until the first fetch), the sealed app key, secret and session, when the session ends, its state, the start of the history, the last successful fetch |

Positions, trades and prices hang under the account, so deleting it deletes all of them, and no price is shared between users. Deleting the Saxo account deletes the link with its key and session too; the confirmation says so.

| Route | What |
|---|---|
| `GET /api/wealth?scope=&period=6m\|1y\|all` | the totals, growth, chart points and accounts of Vermogen |
| `GET /api/accounts/{id}/growth?period=` | the same for one account |
| `GET /api/accounts/{id}/positions` | positions with their trades |
| `POST /api/accounts/{id}/trades`, `PATCH` and `DELETE /api/trades/{id}` | purchases and sales |
| `GET /api/prices/lookup?isin=` | what an ISIN is; limited per user per hour |
| `GET`, `PUT` and `DELETE /api/prices/key` | whether there is a key and how the last night went; save; remove |
| `GET`, `PUT` and `DELETE /api/broker/saxo`, `POST /api/broker/saxo/login` and `/callback` | the state of the link; save key and secret; unlink; start and finish signing in |
| `PUT /api/positions/{id}/price` | link a Saxo position to its price, by ISIN or by accepting the proposal |
| `POST /api/accounts`, `PUT` balance | take `tracking` and own money too |

Writing needs Bewerken, as for every account. Every route gets its rows in the privacy suite.

### 8. Security
- Three new fixed outbound hosts: `https://eodhd.com`, and Saxo's sign-in and API. For all three: no redirects, 15 seconds, at most 1 MB of answer. The exchange code comes from the service, so it is checked against a strict pattern before it goes into an address.
- **The service takes the key in the address.** Go puts the address in its network errors, so these are stripped before anything is logged. A test proves that the key is in no log and no answer.
- Names from the service are plain text, cut to 100 characters.
- The security baseline and the "what leaves your network" docs name both services.

### 9. The Saxo link
**What Saxo allows** (its developer pages and help centre, read on 25 December 2026): a retail client with a funded account can request a live app for their own account, free of charge, after making one in Saxo's test environment. A read-only app exists and cannot place orders. Such an app works for its owner only. Signing in without a person (with a certificate) is for partners, not for retail clients.

**What the owner does once:** request the app at Saxo as read-only, with `<public_url>/instellingen/saxo/terug` as the address to return to; type its key and secret in Instellingen under "Saxo"; press "Aanmelden bij Saxo". Saxo's own page asks for the password, Saldo never sees it. The checks on returning are those of the bank link, on a page of its own.

**Staying signed in**
- Saldo renews the session every 10 minutes, apart from the queue of nightly jobs (one slow job there may take 10 minutes), and at once after a restart. In Saxo's examples a session that is not renewed ends after 40 minutes; the real time comes with every answer and is what Saldo goes by.
- Each renewal replaces the previous one. So there is one at a time per link, also while signing in or unlinking; the new one is stored sealed before anything else happens; and Saldo waits for that when it stops.
- **When the session has ended** nothing is lost: the prices and the growth go on, only new purchases are missing. The account says "Saxo vraagt om je opnieuw aan te melden", and after signing in Saldo fetches everything since the last successful time. It happens when Saldo was off too long, when Saxo ends the session, or when the answer to a renewal gets lost on the way. A nightly backup of Home Assistant stops Saldo too, normally for a few minutes only.

**What comes in, every night**
- **The purchases and sales** since the last time, with a week of overlap, each under Saxo's own trade number. Within that week a corrected trade is updated and a cancelled one removed; costs typed by the owner stay. All the owner's accounts at Saxo together are one account in Saldo.
- **Only shares, ETFs and funds.** Anything else (options, currencies) is skipped and named on the account.
- **Another currency:** own money is the euro amount Saxo booked, so a purchase in dollars is right too. The price comes from a listing in euro.
- **The price** comes from the price service, for Saxo may not hand out the ISIN and switches prices off by default. So a new ETF is linked to its price once: Saldo proposes one from Saxo's ticker and exchange, and the owner confirms or types the ISIN. Until then the position counts for exactly its own money, so without growth, and says "Nog geen koers".

**When Saxo's history does not go back to the first purchase**
- The missing pieces (held now, or sold later without a purchase) become one line "Beginstand" on the first day of the history, at the closing price of that day, or without one at the price of the first trade after it. So growth counts from that day, and nothing from before is claimed.
- The owner can type what they really paid. The gain from before then counts in "Alles" only, as for a fund.
- Trades from before that day are never added afterwards: "Beginstand" already holds them.
- Only when it is sure that the history is too short, and never with signs of a split: the pieces would agree while the amount is wrong. Then it is a difference, which the owner settles.

**When the quantities differ**
- After every fetch Saldo compares with the positions at Saxo. A difference is shown ("Saxo telt 120 stuks, Saldo 60") and never repaired by itself.
- When more is sold than Saldo saw bought, the growth of that ETF stands still from that day on and says "onbekend" or "deels onbekend", until the missing purchase is added, on that day or before it.
- "Verschil toevoegen" makes a line for it: at € 0 for a split or free shares, or with what the owner paid for shares moved in from elsewhere. What was paid is not what they were worth: the line takes the price of its day, and the gain from before counts in "Alles" only. That line, the costs and what was paid for a "Beginstand" are the only things that can be typed on this account.

**Rules**
- Linking makes a new account, "Saxo": an investment per ETF or share like any other, with a row in `broker_links` (`accounts.source` allows only bank and manual, and stays manual). It does not merge with an account typed before.
- Unlinking wipes the key, secret and session and keeps the account; purchases can be typed on it from then on. Linking again goes on with the same account, never a second one. Rows typed in between are removed first, after a yes.
- Saldo only asks and never orders: the code has no call that places, changes or cancels an order, and a test guards that. Key, secret and session are sealed, per user, in no log and no answer.
- Demo mode has a fake Saxo, sends nothing and accepts no key.

**Other platforms, as far as could be found:** Trade Republic has no official way for private use, only unofficial tools that sign in as if they were the app and can break any day; not built. Revolut offers a statement to download, no link for shares and ETFs. For Curvo and the Argenta funds nothing was found. A CSV import (approach B) is the realistic next step for Trade Republic and Revolut.

## Where this differs from the mockup

| Mockup | Here | Why |
|---|---|---|
| "ISIN of naam" | ISIN only | a name gives many listings and costs a call per try; the ISIN is on every broker's statement |
| Vermogen always under Meer | in the tab bar, always; no tab Meer | owner, 30 Dec 2026: the profile avatar already opened Meer |
| Updating savings: balance and date | also "Zelf gestort sinds …", with the interest that follows from it | without it a deposit Saldo cannot see would count as interest |
| Interest of the whole past at once | "rente onbekend" on the old rows until you tap them | the same reason |
| No Alles / Persoonlijk / Gedeeld on Vermogen | the switch, as on the other main tabs | otherwise its total can differ from Start's |
| – | "Koersen" in Instellingen, "Verkocht", the messages when a price fails | not drawn yet; built in the style of the screens around them |

## Phases

| Phase | What | Size | Needs |
|---|---|---|---|
| 2.0-0 | **Trial first:** a small script asks for the owner's own key and ISINs and prints name, exchange, last price and date. The owner runs it; the key and ISINs are not stored. Go on when every ETF the owner holds has a recent price in euro; otherwise back to the owner | S | the owner's free key |
| 2.0-1 | The rule (value, own money, growth) for savings and funds, the balance that follows transfers, the update form, the kind "Belegging · totale waarde" | M | – |
| 2.0-2 | Vermogen, the sixth tab, the card on Start, the corrected texts | M | 2.0-1 |
| 2.0-3 | The price service: key, lookup, nightly prices | M | 2.0-0 |
| 2.0-4 | Positions, purchases and sales, and their screens | L | 2.0-2, 2.0-3 |
| 2.0-5 | **Saxo trial:** the owner requests the app (with a guide in Dutch) and runs a small script with it. It answers what Saxo's pages leave open: is the app read-only, does it accept Saldo's address to return to (the owner copies the address they land on into the script, the page does not exist yet), how long does a session last, how far back do the trades go, are the commission and stock-exchange tax in the booked amount or apart, how do a split and a corrected trade look, does Saxo's ticker find the right price. Go on when the trades and quantities agree with what Saxo shows; otherwise back to the owner. **Asked at the same time as 2.0-0**, because requesting the app takes the owner's time | S | the owner's Saxo app |
| 2.0-6 | Saxo: signing in, keeping the session, signing in again | M | 2.0-5 |
| 2.0-7 | Saxo: trades, comparing quantities, linking an ETF to its price | M | 2.0-4, 2.0-6 |
| 2.0-8 | Demo portfolio, export, docs, security baseline, the mockup into `design/`, plan 2.0 rewritten, `analysis/concepts/investment.md`, CHANGELOG, version 2.0.0 in the four files, the full Go and web run, a check on phone and desktop width | S | all |

Outcome on 26 December 2026: 2.0-0 passed for the ETF the owner entered. 2.0-5 passed with the owner's own account: the app can only read, every purchase came back, the quantities agree, and the booked amount holds the costs and the tax. A sale, a split and a corrected trade were not in it.

If the Saxo trial fails, the owner decides whether 2.0 comes out without the link; nothing in 2.0-1 to 2.0-4 depends on it.

2.0-1 and 2.0-2 are useful without any price service. They do not wait for the trials.

Order with other work: a branch from `main` after 1.4.4 is merged. Independent of Vraag Saldo (1.5), which waits for approval; whichever goes second takes the next migration number.

Tests: hand-calculated cases for the rule (a deposit, interest, an unknown deposit, a point inserted or corrected, a removed bank history, a sale, a reinvested sale, a split, a purchase of years ago, a corrected purchase, a "Beginstand" with and without what was paid, a difference settled), the price and Saxo clients against a local fake server, two renewals at once, the privacy rows. Short checks per step, one full run at the end.

## Risks
- **The service may not know every ETF.** Its free key could not be tried here. 2.0-0 decides before the part that depends on it is built.
- **Balances change after the update.** Savings accounts with an IBAN go from the typed amount to the estimate. The changelog says so.
- **The Saxo session may end more often than hoped**: at a long power cut or backup, a lost answer, or when Saxo changes its conditions. Then it is a sign-in now and then, not a hands-off link.
- **The costs of a trade may be missing** in what Saxo gives: its trade report names only spread costs. Then the gain is a little too high until the costs are typed. 2.0-5 shows it.
- **A split** makes the value jump until the extra pieces are entered at € 0. For Saxo the difference is shown with a button.
- **Two members of one shared savings account** can see a different estimate until the next typed amount: each sees the transfers from their own accounts only. The interest is the same for both, because it is stored.
- **A transfer dated before your update that reaches Saldo later** is not in the proposed amount. The line with the interest shows it; tapping the row corrects it.
- **The free plan can change.** The service sits behind one small interface; the prices already fetched stay.

## Sources for the Saxo link
[Requesting a live app](https://www.developer.saxo/openapi/learn/direct-clients-request-for-openapi-application-credentials-for-the-live-environ) · [personal use](https://openapi.help.saxo/hc/en-us/articles/4416505486481-Can-I-use-OpenAPI-for-personal-use) · [signing in and certificates](https://www.developer.saxo/openapi/learn/security) · [staying signed in](https://openapi.help.saxo/hc/en-us/articles/4416637029649-How-do-I-get-an-access-token-that-lasts-longer-than-the-24H-token) · [example lifetimes](https://www.developer.saxo/openapi/learn/oauth-authorization-code-grant) · [read-only app](https://openapi.help.saxo/hc/en-us/articles/41565532782109-Can-I-limit-my-app-to-cash-only-trading-or-certain-products) · [trades](https://www.developer.saxo/openapi/referencedocs/cs/v1/historicalreportdata-trades) · [prices off by default](https://openapi.help.saxo/hc/en-us/articles/4418427366289)

## Left to the builder
File layout and package names, the shape of the JSON answers, component names, the wording of messages not quoted here (Dutch, in the tone of the app), the exact limits on typed amounts.

## My calls to check
A key per user; ISIN only; euro only; an investment cannot be shared; Vermogen on by default and as a sixth tab; savings and investments move out of Start's account lists into the card; the percentage over the most own money at one time; "rente onbekend" for the past until you tap a row; the version number 2.0.0; prices from the price service for Saxo too; linking Saxo always makes a new account, one for all your accounts at Saxo; growth from before Saxo's history only when you type what you paid.

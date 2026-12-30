# Saldo 2.0: savings and investments, with real growth (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saldo shows what the owner saves and invests and how much that grew apart from what they put in, with ETFs priced every night and purchases at Saxo arriving by themselves.

**Architecture:** one pure package, `wealth`, answers "value and own money on day X" for a typed account and for an account with positions; `ledger` loads the rows into it and every screen reads its figures, so nothing derived is stored. Two services stand beside it, each behind a small client interface with a fake: `prices` (EODHD, key per user, nightly) and `saxo` (sign-in, session, trades). The web gets a sixth main tab, Vermogen, and cards of their own on Rekening and Start.

**Tech Stack:** Go (std `net/http`, SQLite), React + TypeScript (Vite, Vitest, Testing Library). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md` (approved by the owner on 25 December 2026). Section numbers below (§) are the spec's.

**Branch:** `v2.0-savings-and-investments`, cut from `main` after 1.4.3 and 1.4.4 are merged (or from `v1.4.4-ai-receipt-lines` when the owner wants to start before that; then those two are merged first). The spec and this plan are its first commit. Migration numbers assume 2.0 comes before Vraag Saldo (1.5); otherwise take the next free ones.

## Parts and stops

| Part | Tasks | Works without | Stop |
|---|---|---|---|
| A. The two trials | 1, 2 | – | the owner runs them; each decides one part below |
| B. Savings, funds and Vermogen (built and reviewed 26 December 2026) | 3 to 9 | A | – |
| C. Prices and positions | 10 to 16 | Saxo | not before trial 1 passed |
| D. Saxo | 17 to 19 | – | not before trial 2 passed and its table is filled in |
| E. Demo, export, docs, release | 20, 21 | – | – |

Part B starts at once, beside the trials. If trial 2 fails, the owner decides whether 2.0 comes out without D; nothing in B or C depends on it.

Reviews (not after every task): after Task 5, 9, 14, 16, 19, and the whole branch after Task 21. Every subagent asks `graphify-out/` first for questions about the code and uses the skills that fit (ponytail, test-driven-development; dataviz for the chart; ux-writing for new Dutch text).

## Global Constraints

- Money in whole cents. Quantity in millionths of a piece, price in hundredths of a cent (€ 118,40 = 1184000). Never a float for money or quantity, in Go or in the web.
- In doubt an amount is own money, never growth (spec, anti-goals). Nothing derived is stored; `own_in` is input.
- An amount for the same account is the same on every screen: `Account.balance` is the one source of the value.
- Savings and investments never enter the forecast, a buffer, a budget, Overzicht or a notification. No verdict on a sum.
- Migrations only add; no row is rewritten.
- Outbound: only `https://eodhd.com`, and Saxo's sign-in and API hosts. No redirects followed, 15 seconds (session renewal: 8), at most 1 MB of answer. Demo mode sends nothing.
- Never sent to EODHD: quantity, amount, date of purchase, account or user. Never logged, returned or put in an error: a key, secret, session, or an address that holds one.
- Saxo is read-only: the code holds no path of Saxo's order service, and a test guards that.
- The user types their own keys and signs in at Saxo themselves. No real key, ISIN list or trade ever enters the repository (it is public); tests and demo use invented holdings.
- Writing needs `permission = 'edit'`; a hidden account is `404`. Every new route has its row in `privacyRows`, and its private strings in the sentinels.
- Dutch copy, exactly as in the spec and here. Growth is "groei", savings growth is "rente"; the figure in Vermogen carries "Samen, ter info".
- Brief tests per task. The full gates run once, in Task 21.

## Review Focus

1. Yesterday's deposit has not been synced yet when the owner updates the balance: the line "Dat geeft € 500,00 rente." shows it before saving, and tapping the row afterwards, when the transfer has arrived, proposes the right amount. (Task 6)
2. An app still open on the old version saves a balance without own money: it is stored as unknown, never as interest and never as an error. (Task 4)
3. The price service answers a day with `null`, `0` or `"NA"` as closing price: that day is skipped, and the value does not drop to zero. (Task 11)
4. A quantity typed the Belgian way, "1.250" or "0,333333" or "12,5": read right or refused, never a factor 1000 off. (Task 15)
5. The return page of Saxo is reloaded or opened twice: the code is posted once, and a second visit says the attempt expired without breaking the link that was just made. (Tasks 17, 19)

## File structure

| New file | Holds |
|---|---|
| `server/internal/wealth/wealth.go` | `Line`, growth, percentage, chart points, period start |
| `server/internal/wealth/typed.go`, `holdings.go` | the two kinds of `Line`: typed amounts, and positions |
| `server/internal/ledger/wealth.go`, `positions.go` | loading those lines; trades and positions |
| `server/internal/server/wealth.go`, `positions.go`, `prices.go`, `broker.go` | the routes |
| `server/internal/prices/` | `eodhd.go` (client), `service.go` (key, lookup, nightly), `fake.go` |
| `server/internal/saxo/` | `client.go`, `session.go`, `fetch.go`, `fake.go` |
| `server/internal/oauthstate/` | `banklink/state.go`, moved, for the bank and Saxo |
| `web/src/lib/wealth.ts` | proposals, interest, number parsing and wording |
| `web/src/pages/Vermogen.tsx`, `StartWealth.tsx`, `RekeningSparen.tsx`, `RekeningBelegging.tsx`, `TradeForm.tsx`, `Koersen.tsx`, `Saxo.tsx` | the screens |

---

# Part A: the trials (no change in the repository)

Both live in `.superpowers/sdd/2026-12-25-saldo-2-0-savings-and-investments/`, which git ignores. The owner runs them in the app's terminal. Ask for both at the same time: requesting the Saxo app takes the owner's time.

### Task 1: trial of the price service

**Files:** `proef-koersen.ps1`, writes `proef-koersen-resultaat.txt` beside itself.

- [x] **Step 1: Write the script.** It asks the key (`Read-Host -AsSecureString`) and ISINs until an empty line; stores neither. Per ISIN: `GET /api/search/{isin}?api_token=…&fmt=json`, then the choice of §4 (currency EUR, exactly this ISIN, order AS, XETRA, PA, BR, MI, any other, last price at most 10 days old), then `GET /api/eod/{CODE}.{EXCHANGE}?api_token=…&fmt=json&from={a year ago}`. On screen: name, exchange, last price and date. In the result file only: "ETF 1", exchange code, age of the last price in days, number of closing prices, the names of the JSON fields, the HTTP status, and whether a wrong key gives 401. Errors show the status only, never the address.
- [x] **Step 2: Try it** against a local fake server (parameter `-Adres`), with one ISIN found, one without a listing in euro and one status 402. Expected: the three outcomes, and `Select-String` for the test key finds nothing in the result file.
- [x] **Step 3: The owner runs it** with their free key and all the ETFs they hold.
- [x] **Step 4: Decide.** Passed when every ETF has a price in euro of at most 10 days old and at least 200 closing prices: write the outcome (no ISINs) under the phases in the spec, and use the field names seen for the fixtures of Task 11. Not passed: stop before Part C and ask the owner; the ETFs without a price would be kept by total value.

**Outcome, 26 December 2026: passed** for the one ETF the owner entered: found on its exact ISIN in euro, last price 2 days old, 255 closing prices in a year, a wrong key gives 401. Fields of the search: `Code`, `Exchange`, `Name`, `Type`, `Country`, `Currency`, `ISIN`, `isPrimary`, `previousClose`, `previousCloseDate`; of the closing prices: `date`, `open`, `high`, `low`, `close`, `adjusted_close`, `volume`. An ETF the owner did not enter and that has no price is kept by its total value.

### Task 2: trial of Saxo

**Files:** `saxo-app-aanvragen.md` (Dutch guide), `proef-saxo.ps1`, writes `proef-saxo-resultaat.txt`.

- [x] **Step 1: Write the guide**, from the pages under "Sources for the Saxo link" read again that day: a developer account, an app in the test environment, then the live app for your own account; **read-only**; the return address `<public_url>/instellingen/saxo/terug`; where the key and secret stand; what to do with the browser's address after signing in (Saldo shows its "not found" page there today, which is fine: the address is what counts).
- [x] **Step 2: Write the script** (`-Omgeving sim|live`). It asks key and secret hidden, opens Saxo's sign-in page, takes the address the owner landed on, checks its `state`, exchanges the code, renews once, and tries the first renewal token again. Then only `GET`: the client, the positions, the trades per year back until a year is empty, the details of each instrument. No call to an order service exists in it.
- [x] **Step 3: The result file** holds only what the table below asks: yes or no, lifetimes, counts, field names, instrument types and exchange codes. No key, name, ISIN, quantity or amount. On screen the script shows the quantities per ETF, so the owner can compare them with Saxo's own page.
- [x] **Step 4: Try it** in the test environment or against a local fake, then the owner runs it live.
- [x] **Step 5: Fill in the table** and correct Tasks 17 to 19 where the answer differs. Not passed (the quantities do not agree, or no trades come back): stop before Part D and ask the owner.

**Outcome, 26 December 2026: passed with the owner's own account.** Every purchase came back, the quantities per ETF agree with Saxo's own page, and the booked amount is the full amount on the statement, with costs and stock-exchange tax. **Part D can start.** Not seen, because the account has none: a sale, a split, a corrected or cancelled trade, a purchase of more than a year ago, a share that is no ETF.

**What trial 2 settles**

| | Question | Answer | What it means for Part D |
|---|---|---|---|
| a | Is the app read-only? | yes, "NOT enabled for trading" | the guard in Task 17 stays as well |
| b | Lifetime of access and session | 20 and 60 minutes, also after renewing | every 10 minutes is enough; Saldo goes by the times in the answer |
| c | Is a used renewal token refused? | no | nothing changes |
| d | How far back do trades go? | to the first purchase, which is less than a year old; the two years before it are empty. Further back is not proven | "Beginstand" stays for what is missing |
| e | Is commission and tax in the booked amount? | yes; the fields for spread costs are empty | `costs` stays 0, own money is the booked amount |
| f | A split, a corrected and a cancelled trade | **not seen.** Only `Bought`, `TradeType` `Market`; no trade number twice | only `Bought` and `Sold` are taken over. Any other kind changes nothing: its name goes into `skipped`, and the comparison of quantities shows the difference. Never guess |
| g | Names of instrument types and exchanges | `Etf`; exchanges `AMS`, `PAR`, and `XETR_ETF` for an ETF on Xetra. The symbol ends in the market code: `xams`, `xpar`, `xetr` | match the price listing by that ending (`xams` AS, `xpar` PA, `xetr` XETRA, `xbru` BR, `xmil` MI), not by the exchange name; types not seen yet as Saxo's pages name them |
| h | Is the account kept in euro? | yes | trades of an account in another currency are skipped and named |

Also seen: `positions/me` gives one row per purchase, so the pieces are added up per `Uic`. A valid key makes `/authorize` answer 302; an unknown key gives 400 "Invalid or unknown client_id", an address that is not registered 400 "Value of redirect_uri parameter is not registered". The owner first pasted the key of the test app: Saldo asks this when the key is saved, and says which of the two is wrong and when the key belongs to the test environment.

---

# Part B: savings, funds and Vermogen

### Task 3: the rule

**Files:**
- Create: `server/internal/wealth/wealth.go`, `server/internal/wealth/typed.go`, `design/project/sparen-en-beleggen/` (the seven boards of the mockup)
- Test: `server/internal/wealth/wealth_test.go`

**Interfaces:**
- Produces:
  ```go
  // Line is one account over time. A day is YYYY-MM-DD, an amount is cents.
  type Line interface {
  	Start() string                    // the first day, "" while there is nothing
  	At(day string) (value, own int64) // at the end of the day; 0, 0 before Start
  	Opening() int64                   // the gain it already had when it was added
  	OwnDays() []string                // the days its own money changed, oldest first
  }
  type Point struct{ Date string; Value, Own int64 } // json date, value, own
  func At(lines []Line, day string) (value, own int64)
  func Growth(lines []Line, from, to string) int64     // from "" is since the beginning, openings included
  func Percent(lines []Line, to string) *int64         // tenths of a percent, nil while no own money was ever in
  func Chart(lines []Line, from, to string) []Point    // from, then a point every 7 days counted back from to; from "" is the first Start
  func PeriodStart(period, today string) (string, bool) // "6m", "1y", "all" (""); false for anything else

  type Typed struct { Points []TypedPoint; Transfers []Transfer } // both oldest first
  type TypedPoint struct { Date string; Balance int64; OwnIn *int64 }
  type Transfer struct { Date string; Amount int64; Count int } // one per day; positive is into the account
  ```

- [x] **Step 1:** Cut the branch, commit the spec and this plan (`docs: design and plan of 2.0`). (Done by the controller on 25 December 2026, boards included.) Copy the seven boards from the canvas (artifact `d673bb6a-400c-407d-b0ee-283d4d0e3fc8`) to `design/project/sparen-en-beleggen/`, so every later task can see them; add a line to `design/README.md`.
- [x] **Step 2: Write the failing tests** (`c` is a helper that returns a pointer).

```go
func TestTyped(t *testing.T) {
	l := Typed{
		Points:    []TypedPoint{{"2026-01-10", 100000, nil}, {"2026-07-10", 163600, c(60000)}},
		Transfers: []Transfer{{"2026-03-01", 60000, 1}, {"2026-08-01", 5000, 1}},
	}
	for day, want := range map[string][2]int64{
		"2026-01-09": {0, 0}, "2026-01-10": {100000, 100000}, "2026-03-01": {160000, 160000},
		"2026-07-10": {163600, 160000}, "2026-08-01": {168600, 165000},
	} {
		if v, o := l.At(day); v != want[0] || o != want[1] {
			t.Errorf("%s: %d, %d, want %v", day, v, o, want)
		}
	}
	// all 3600; from 2026-03-01 3600; from 2026-07-10 0
}
```
  - `TestTypedUnknown`: 1000 then 2000 with `OwnIn` nil gives own money 2000 and growth 0.
  - `TestTypedFund`: first point 1200 with `OwnIn` 1000, then 1300 with `OwnIn` 0: `Opening` 200; growth 300 for "all" and 100 for a period that starts before the first point; `Percent` 300.
  - `TestTypedHistoryRemoved`: the points of `TestTyped` without its transfers still give growth 3600 on 2026-08-01.
  - `TestPercentSameDay`: two lines, one going from 1000 own to −100 (sold at 1100) and one from 0 to 1100 on the same day, worth 1100: growth 100, `Percent` 100 (10 %), not 48.
  - `TestNothingYet`: no lines, and a line without points: `At` 0 and 0, growth 0, `Percent` nil, `Chart` empty.
  - `TestChart`: from 2026-12-01 to 2026-12-25 gives 1, 4, 11, 18 and 25 December.
  - `TestPeriodStart`: "6m" on 2026-08-31 is 2026-02-28 and "1y" on 2028-02-29 is 2027-02-28 (last day of a shorter month); "x" is false.
- [x] **Step 3: Run** `cd server && go test ./internal/wealth -count=1`. Expected: build failure.
- [x] **Step 4: Implement.** `Growth` per line is gain(to) − gain(from), with gain = value − own; a line that starts after `from` counts gain(to) − `Opening`. `Percent` is total growth × 1000 ÷ the highest sum of own money over the union of all `OwnDays`, rounded half away from zero. In `Typed.At` a transfer counts from the day after the last typed point up to and including the day asked.
- [x] **Step 5: Run** the same command, and `go vet ./internal/wealth`. Expected: PASS.
- [x] **Step 6: Commit** `wealth: value, own money and growth of an account on any day`.

### Task 4: own money stored, and a balance that follows the transfers

**Files:**
- Create: `server/internal/db/migrations/0032_own_money.sql`, `server/internal/ledger/wealth.go`
- Modify: `server/internal/ledger/manage.go`, `accounts.go`, `invitations.go`, `imports.go`, `transactions.go` (`transferKind`), `server/internal/server/manage.go`
- Test: `server/internal/ledger/wealth_test.go`

**Interfaces:**
- Consumes: `wealth.Typed`, `wealth.Transfer`, `wealth.At`; `accessOf`, `putSnapshot`, `validBalance`.
- Produces:
  - Columns `accounts.tracking TEXT CHECK (tracking IN ('positions', 'total'))` and `balance_snapshots.own_in INTEGER`, both nullable.
  - `NewAccount` gains `Tracking *string` (`tracking`) and `OwnIn *int64` (`ownIn`). Type `investment` is accepted with tracking `total` only (Task 13 adds `positions`); another type with a tracking, or an investment without one, is `Invalid`.
  - `SetBalance(ctx, viewer, id, balance int64, ownIn *int64, date string, now)`; the body of `PUT /api/accounts/{id}/balance` takes `ownIn` (null or absent: unknown).
  - `Balance.OwnIn *int64` (`ownIn`); `Account.Tracking *string` (`tracking`); `Account.Estimate *Estimate` (`estimate`, `{since, transfers}`, nil without recognised transfers since the last typed amount).
  - `type WealthAccount struct { Account Account; Line wealth.Line; Transfers []wealth.Transfer }` and `func (s *Store) Wealth(ctx context.Context, viewer, only int64, now time.Time) ([]WealthAccount, error)`: the viewer's accounts that are not current; `only` 0 is all, another id that is hidden is `ErrNotFound`.

- [x] **Step 1: Write the failing tests**, on the seeded demo database of `ledger_test.go`:
  - `TestBalanceFollowsTransfers`: a manual savings account with an IBAN, typed € 1.000 on 2 October; a booked row to that IBAN of −€ 200 on 5 October on another account of the viewer gives balance 120000, `balanceDate` 2026-10-02 and `estimate {2026-10-02, 1}`. Not counted: a row on 2 October itself, a pending row, a row after today, a row the viewer marked as no transfer, and a row to a second, younger account with the same IBAN (the oldest gets it). An incoming row of € 50 lowers the balance.
  - `TestSetBalanceOwnMoney`: with `ownIn` 60000 it is stored; without it NULL is stored and `Balances` answers null.
  - `TestInsertBetween`: 1000 and 2000 (own 900); a point of 1500 between them with own 450 leaves 450 on the last; without own money it is `Invalid("Vul in hoeveel je zelf stortte. Er staat al een later saldo.")`; saving the last row again with own 500 changes only that row.
  - `TestInvestmentRefusals`: sharing, inviting and importing a CSV file into it are `Invalid`: "Een belegging kun je niet delen." (twice) and "In een belegging kun je geen CSV-bestand importeren."
  - `TestSavedToInvestment`: an outgoing transfer to an investment account with an IBAN has kind `saved`.
- [x] **Step 2: Run** `cd server && go test ./internal/ledger -run 'TestBalanceFollows|TestSetBalanceOwn|TestInsertBetween|TestInvestmentRefusals|TestSavedTo' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement.** The recognised transfers are one query over the index on `transactions.counterparty_iban`, not `visibleTx` (it would run on every accounts list): booked rows in EUR on the viewer's other accounts, grouped per account and day, `SUM(-amount)`, for `source = 'manual'` and type not `current`, only when the account is the lowest id among the viewer's accounts with that IBAN other than the row's own, and without a `transfer_overrides` row of the viewer with `is_transfer = 0`. `accounts()` sets `Balance` and `Estimate` from `wealth.At` for these accounts; without a typed amount it stays 0 without an estimate. In `SetBalance`, a new date with a later point whose `own_in` is not NULL takes its own money off that point, in the same transaction. The text for a wrong type becomes "Kies een spaarrekening, een zichtrekening of een belegging."
- [x] **Step 4: Run** `go test ./internal/db ./internal/ledger ./internal/planning -count=1`, then `go test ./internal/server -run 'TestPrivacy|Balance|Account' -count=1`. Expected: PASS, the speed test of the transfer detection included.
- [x] **Step 5: Commit** `ledger: own money per typed balance, and a balance that follows the transfers`.

### Task 5: the routes for growth

**Files:**
- Create: `server/internal/server/wealth.go`
- Modify: `server/internal/server/server.go`, `privacy_test.go`, `docs/api.md`
- Test: `server/internal/server/wealth_test.go`

**Interfaces:**
- Consumes: `Store.Wealth`, `wealth.*`. A savings account of a bank takes part with its balances only: no recognised transfers, growth 0.
- Produces:
  - `GET /api/accounts/{id}/growth?period=6m|1y|all` → `{period, from, value, own, growth, total, percentTenths, points: [{date, value, own}], transfers: [{date, amount, count}], pricesFrom}`. `growth` is over the period, `total` since the beginning. `from` is the first day of the period, or the account's start when that is later; null while there is nothing. `percentTenths` is over the whole life, null for savings. `transfers` are the recognised ones per day, all of them whatever the period (the form proposes from them for old rows too). `pricesFrom` is null here (Task 13 fills it).
  - `GET /api/wealth?scope=&period=` → `{period, from, value, own, growth, total, points, investments: {value, growth, total, percentTenths}, savings: {value, growth, total}, accounts: [{id, value, total, percentTenths}]}`. Everywhere `growth` is over the period and `total` since the beginning; `percentTenths` belongs to `total`, and is null for savings. `scope` as on the other routes ("", `alles`, `persoonlijk`, `gedeeld`).
  - A current account: `400 invalid` "Groei bestaat alleen voor sparen en beleggen." A wrong period: `400 invalid` "Kies 6 maanden, 1 jaar of alles."

- [x] **Step 1: Write the failing tests.** `TestWealthRoute`: a savings account with € 36 interest and a fund with € 200 opening gain; "all" gives growth 23600 and "6m" (both began inside it) 3600; `total` is 23600 in both, and so are the sums of `total` in the two groups and over the accounts; `value` equals the sum of `balance` in `GET /api/accounts`; `gedeeld` leaves both out and answers zeros and empty lists, not null. `TestGrowthRoute`: the shape above, `percentTenths` null for savings, the two refusals. In `privacyRows` a row per route: the partner gets `404` for Bert's account, exactly like an unknown id, and `/api/wealth` holds none of the other user's names or amounts.
- [x] **Step 2: Run** `cd server && go test ./internal/server -run 'TestWealthRoute|TestGrowthRoute|TestEveryRoute|TestPrivacy' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement** both handlers, register them, describe them in `docs/api.md`, with `ownIn`, `tracking` and `estimate`.
- [x] **Step 4: Run** the same command. Expected: PASS.
- [x] **Step 5: Commit** `api: growth of one account and of everything you save and invest`. **Review point: Tasks 3 to 5.**

### Task 6: savings and funds on Rekening and in "Rekening toevoegen"

**Files:**
- Create: `web/src/lib/wealth.ts`, `web/src/pages/RekeningSparen.tsx`
- Modify: `web/src/lib/types.ts`, `api.ts`, `accounts.ts` (`accountIcon`: `chart` for an investment; `syncLine`), `web/src/pages/Rekening.tsx` (its `UpdateCard` moves out), `AddAccount.tsx`, `web/src/components/BalanceLine.tsx`, `web/src/test/helpers.tsx`
- Test: `web/src/lib/wealth.test.ts`, `web/src/pages/Rekening.test.tsx`

**Interfaces:**
- Consumes: the JSON of Tasks 4 and 5.
- Produces:
  - Types `Growth`, `Wealth`, `GrowthPeriod = '6m' | '1y' | 'all'`; `Account.type` gains `'investment'`; `Account.tracking`, `Account.estimate`; `BalancePoint.ownIn: number | null`.
  - `api.growth(id, period, signal?)`, `api.wealth(scope, period, signal?)`, `api.setBalance(id, {balance, date, ownIn})`.
  - `lib/wealth.ts`: `proposal(transfers, after: string | null, through: string): number | null` (the sum with `after` < date ≤ `through`; null without any), `interest(balance, previous, ownIn: number | null): number | null`, `gainLine(cents, kind: 'savings' | 'investment'): string`, `percentText(tenths): string` ("+ 10,4 %"), `PERIODS: {id, label}[]` ("6 mnd", "1 jaar", "Alles").
  - `BalanceLine` gains `compare?: BalanceLinePoint[]`: a second, dashed line in `--muted` on the same scale (own money), with the band between the two filled lightly, as on the boards. Used by Tasks 7 and 16.
  - `RekeningSparen.tsx`: `GrowthCard({a, growth})` and `UpdateCard({a, points, transfers, onSaved})`.

- [x] **Step 1: Write the failing tests.** `wealth.test.ts`: `proposal` counts the end day and not the begin day; `interest(163600, 100000, 60000)` is 3600 and null with an unknown own amount; `gainLine(3600, 'savings')` is "Dat geeft € 36,00 rente.", of −1200 "Dat is € 12,00 minder dan je zelf stortte.", of 0 "Dat geeft geen rente."; for an investment "Dat geeft € 36,00 winst." and "Dat geeft € 12,00 verlies."
  In `Rekening.test.tsx`:
  - The update form proposes the recognised sum in "Zelf gestort sinds 2 oktober" and changes it with the date until the user types in it; saving sends what stands there, also untouched.
  - A deposit that has not arrived yet: € 1.500 over € 1.000 with 0 filled in shows "Dat geeft € 500,00 rente."; when the transfer is there later, tapping that row proposes 500 and its line says "Dat geeft geen rente."
  - Left empty without recognised transfers, it sends `ownIn: null` and the row says "rente onbekend"; the first row says "begin".
  - A shared account says "Samen gestort sinds …". Someone who may only read sees the rows, and no button on them.
  - "Belegging" in Rekening toevoegen shows "Waarde vandaag" and "Zelf ingelegd", no buffer, and sends `type: 'investment', tracking: 'total'`.
  - An investment has no "Recente transacties" and no "Delen"; "Geschat · 2 overschrijvingen sinds 2 okt" stands under a balance with an estimate.
- [x] **Step 2: Run** `cd web && npx vitest run src/lib/wealth.test.ts src/pages/Rekening.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement**, after the boards `Telefoon-Spaarrekening` and `Telefoon-Rekening-Toevoegen`. A manual savings account gets a card "Rente" and a fund a card "Groei", in place of "Saldoverloop"; both show value against own money with the period switch, the growth over that period, and what you put in over it (own money of the last point minus that of the first). "Per ETF of aandeel" is not offered yet: Task 15 adds it. A row of Geschiedenis opens the same form in a `Sheet`, filled in with that row; its date is fixed. The hero chip of an investment says "Telt niet mee in de planning" and "Beleggingen hebben geen buffer". The proposal for a date uses the typed point before that date.
- [x] **Step 4: Run** `npm run typecheck && npx vitest run src/lib src/pages/Rekening.test.tsx src/pages/Rekeningen.test.tsx`. Expected: PASS.
- [x] **Step 5: Commit** `web: interest apart from what you put in, and funds by their total value`.

### Task 7: the page Vermogen

**Files:**
- Create: `web/src/pages/Vermogen.tsx`, `Vermogen.css`
- Modify: `web/src/App.tsx`, `web/src/pages/Rekeningen.tsx`
- Test: `web/src/pages/Vermogen.test.tsx`, `web/src/pages/Rekeningen.test.tsx`

**Interfaces:**
- Consumes: `api.wealth`, `api.accounts`, `BalanceLine` with `compare`, `PERIODS`, `percentText`, `AppPageHeader` with `scope`.
- Produces: `export function Vermogen()` at the path `/vermogen`.

- [x] **Step 1: Write the failing tests:** the total with "Samen, ter info", Beleggen with euro and percent, Sparen with "rente" in euro only, all since the beginning (`total`), also while a period is chosen; the card "Gegroeid" over the period, with "Zelf ingelegd", "Koerswinst" and "Rente" below it; opening on "1 jaar"; choosing "6 mnd" asks `period=6m` and keeps the old figures on screen while loading; the scope switch asks the new scope; a loss has a minus and a word, not colour alone; the chart has a text alternative with the first and last value; without accounts the empty state explains both kinds and leads to `/rekeningen?toevoegen=handmatig`, which opens the form of a manual account and cleans the address when it closes (read beside `uitnodiging` in `Rekeningen.tsx`).
- [x] **Step 2: Run** `cd web && npx vitest run src/pages/Vermogen.test.tsx src/pages/Rekeningen.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement** after the boards `Main` and `Desktop-Vermogen`, with the Alles / Persoonlijk / Gedeeld switch of the other main tabs, and without the board's back arrow (it is a main tab). "+" leads to the same address as the empty state. An account row leads to `/rekeningen/{id}`; its line below the name says "Bijgewerkt 2 okt" or "Geschat · …".
- [x] **Step 4: Run** `npm run typecheck` and the same test. Expected: PASS.
- [x] **Step 5: Commit** `web: Vermogen, what you save and invest and how much it grew`.

### Task 8: the sixth tab

**Files:**
- Modify: `server/internal/users/users.go`, `web/src/lib/types.ts`, `web/src/app/nav.ts`, `features.ts`, `web/src/components/Shell.tsx`, `web/src/pages/Meer.tsx`, `Onderdelen.tsx`, `web/src/App.tsx` (the route moves inside `FeatureGuard`)
- Test: `server/internal/users/users_test.go`, `server/internal/server/server_test.go` (`TestPreferencesTabs`), `web/src/app/nav.test.ts`, `web/src/components/Shell.test.tsx`, `web/src/pages/Meer.test.tsx`

**Interfaces:**
- Produces: tab and feature id `vermogen`, last in `TabIDs` and `DEFAULT_TABS.order`; `BAR_TABS = 5`; `barTabs(tabs): NavItem[]` (the first five that are on) and `moreTabs(tabs): NavItem[]` (the rest). `orderedTabs` stays, for the sidebar.

- [x] **Step 1: Write the failing tests.** Go: a stored list of five tabs reads as six with `vermogen` last and on; `Check` refuses a list of five; the refusal says "Alleen Overzicht, Planning, Vorderingen en Vermogen kunnen uit." Web: with everything on `barTabs` holds the five of today and `moreTabs` Vermogen; with Planning off, or Vermogen dragged to third place, it is in the bar; on `/vermogen` with everything on "Meer" has `aria-current`; Meer shows Vermogen on top in a list of its own, and nothing extra when all fit; the sidebar shows all six.
- [x] **Step 2: Run** `cd server && go test ./internal/users -count=1 && go test ./internal/server -run TestPreferencesTabs -count=1` and `cd web && npx vitest run src/app src/components/Shell.test.tsx src/pages/Meer.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement.** Label "Vermogen", icon `coins`, explanation "Zie wat je spaart en belegt, en hoeveel dat groeit los van wat je zelf inlegt." In Onderdelen a line above the sixth place says "Vanaf hier onder Meer op je telefoon."
- [x] **Step 4: Run** the same commands plus `npx vitest run src/pages/Onderdelen.test.tsx src/pages/FirstRun.test.tsx src/pages/FeatureOff.test.tsx` and `npm run typecheck`. Expected: PASS; tests that count five tabs change with the list.
- [x] **Step 5: Commit** `Vermogen is a main tab: in the bar when there is room, else on top in Meer`.

**Changed on 30 December 2026, by the owner:** all six main tabs stand in the bar of a phone and the tab Meer went. Its page is now "Profiel en beheer" (still `/meer`), opened by the profile avatar on top of every main tab, Vorderingen and a feature that is off included. `barTabs` and `moreTabs` are gone. Commit `web: all six main tabs in the bar, the rest behind the profile`.

### Task 9: the card on Start, and the texts

**Files:**
- Create: `web/src/pages/StartWealth.tsx`
- Modify: `web/src/pages/Start.tsx`, `Rekeningen.tsx`, `Rekening.tsx`, `AddAccount.tsx`, `Transacties.tsx`, `TransactieDetail.tsx`, `Categorieen.tsx`, `OverzichtPickers.tsx`, `web/src/lib/planningMonths.ts`, `web/src/lib/reports.ts`, `server/internal/receipt/receipt.go`
- Test: `web/src/pages/Start.test.tsx`

**Interfaces:**
- Consumes: `api.wealth(scope, 'all')`, `featureOn('vermogen')`.
- Produces: `WealthCard({scope})`.

- [x] **Step 1: Write the failing tests:** with Vermogen on, a savings account stands in the card "Sparen en beleggen" and not in "Persoonlijke rekeningen", and the card's total equals Vermogen's for the same scope, with the growth since the beginning (`total`) in total and per kind; with it off, Start is exactly as today; a failed request shows the card with "Opnieuw", and the rest of Start stays; the hero says "Samen, ter info · zonder sparen en beleggen".
- [x] **Step 2: Run** `cd web && npx vitest run src/pages/Start.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement** the card after the board `Start-Kaart`, then go through `git grep -n -i spaarrekening -- 'web/src/*.ts' 'web/src/*.tsx' server/internal/receipt` line by line. A text that now also covers an investment names both: "Naar sparen en beleggen", "Overschrijving naar je spaarrekening of belegging. Telt als gespaard, niet als uitgave.", "Spaarrekeningen en beleggingen tellen niet mee als beschikbaar geld in je planning. Daarom hebben ze geen buffer." Texts about one savings account, and Bankkoppelingen's about Argenta, stay.
- [x] **Step 4: Run** `npm run typecheck && npx vitest run src/pages/Start.test.tsx src/pages/Transacties.test.tsx src/pages/TransactieDetail.test.tsx src/lib` and `cd ../server && go test ./internal/receipt -count=1`. Expected: PASS.
- [x] **Step 5: Commit** `web: savings and investments in one card on Start, and named together in the texts`.
- [x] **Step 6: Look at it** in the demo, 375 px and 1280 px wide, light and dark: Start, Vermogen, a savings account, Meer, Onderdelen. **Review point: Tasks 6 to 9.**

---

# Part C: prices and positions (after trial 1 passed)

### Task 10: the rule for positions

**Files:**
- Create: `server/internal/wealth/holdings.go`
- Test: `server/internal/wealth/holdings_test.go`

**Interfaces:**
- Consumes: `Line` (Task 3).
- Produces:
  ```go
  type Trade struct { ID int64; Date string; Sell, Opening bool; Quantity, Price, Amount, Costs int64 }
  type Close struct { Date string; Price int64 }
  type Holding struct { Trades []Trade; Closes []Close; Unpriced bool } // closes oldest first; trades in any order
  func (h Holding) Quantity(day string) int64
  func (h Holding) PriceOn(day string) (price int64, date string, ok bool)
  func (h Holding) Oversold() (day string, held int64, bad bool) // the first day more is sold than held
  type Holdings []Holding                                       // is a Line; Unknown is true while an unpriced holding has trades, else false
  func Amount(quantity, price int64) int64                     // cents, half up, 128 bits inside
  ```

- [x] **Step 1: Write the failing tests** (amounts in cents):
  - `TestAmount`: 2,5 × € 118,40 = 29600; 0,333333 × € 100,50 = 3350; a thousand million pieces at € 10.000.000 = 10^18 without overflow.
  - `TestHalfSold`: 10 at € 100 with € 2,50 costs on 2 February, 5 sold at € 140 with € 2,50 costs on 1 June, closes 100, 140, 140: own 100250, then 30500; value 100000, then 70000; growth 39500; `Percent` 394.
  - `TestOldPurchase`: 10 at € 50 in 2020, closes 2025-12-29 (€ 100) and 2026-12-24 (€ 110): value 50000 on 10 December 2025, 100000 on 25 December 2025; growth over the year to 25 December 2026 is 10000, "all" 60000.
  - `TestSplit`: 60 at € 100, then 60 at € 0 when the price halves: growth 0. A price of 0 is never a known price.
  - `TestReinvested`: 1000 sold at 1100 and all of it in another ETF the same day: `Percent` 100.
  - `TestSoldOut`: value 0, growth stays what it earned. `TestSameDay`: a sale and a purchase on one day are fine when the purchase covers it, whatever their order.
  - `TestOversold`: with 5 held on 3 March, a sale of 6 gives that day and 5.
  - `TestUnpriced`: value equals own money, growth 0, also with two purchases at different prices; half of it sold for more than all of it cost, the value is 0 and not negative; `Unknown` is true for any period, and false for a priced holding.
  - `TestOpening`: an opening line of 100 pieces at € 60 with amount 6000 has `Opening` 0; with amount 4000 (what was paid) it is 2000 and counts in "all" only.
- [x] **Step 2: Run** `cd server && go test ./internal/wealth -count=1`. Expected: build failure.
- [x] **Step 3: Implement.** Own money: a purchase adds `Amount + Costs`, a sale takes off `Amount − Costs`. The price of a day is §3's rule: the last known on or before it (a closing price beats a trade's price of the same day), and when that is more than 10 days old and a closing price follows within 10 days, that one. `Opening()` is the sum of `Amount(Quantity, Price) − Amount` over the opening trades. `Amount` uses `bits.Mul64` and `bits.Div64`.
- [x] **Step 4: Run** the same command. Expected: PASS.
- [x] **Step 5: Commit** `wealth: value and own money of shares and ETFs`.

### Task 11: the client of the price service

**Files:**
- Create: `server/internal/prices/eodhd.go`, `server/internal/prices/fake.go`
- Test: `server/internal/prices/eodhd_test.go`

**Interfaces:**
- Consumes: `wealth.Close` (Task 10).
- Produces:
  ```go
  type Listing struct { ISIN, Code, Name, Currency string; Price int64; Date string } // Code is "IWDA.AS"
  type Client interface {
  	Search(ctx context.Context, key, text string) ([]Listing, error) // an ISIN or a ticker; every listing found
  	Closes(ctx context.Context, key, code, from string) ([]wealth.Close, error) // oldest first
  }
  var ErrKey, ErrLimit, ErrNotFound, ErrOffline error // 401 and 403; 402 and 429; 404; no usable answer
  type EODHD struct { Base string; HTTP *http.Client } // Base is empty except in tests
  func Pick(list []Listing, isin, today string) (Listing, bool) // §4: EUR, this ISIN, AS XETRA PA BR MI then any, at most 10 days old
  func ValidISIN(s string) bool // shape and check digit
  func parsePrice(s string) (int64, bool) // "118.4" is 1184000; rounds at the fifth decimal; false for "", "NA", null, 0 and negative
  type Fake struct{ … } // canned listings and closes, counts calls, returns a set error
  ```

- [x] **Step 1: Write the failing tests** against `httptest`, with the field names seen in trial 1 and invented values: a year of closes in order; `null`, `0` and `"NA"` as close are skipped; each status gives its error; an answer over 1 MB, one that is no JSON, a redirect and a refused connection give `ErrOffline`; a code outside `^[A-Z0-9-]{1,20}\.[A-Z0-9]{1,10}$` is never requested and never returned by `Search`; a name of 300 characters is cut to 100; `Search` asks `limit=50` (without it EODHD answers 15 listings and Amsterdam can be missing); `Pick` takes Amsterdam over Xetra, refuses dollars, another ISIN and a price of 11 days old; `ValidISIN` accepts IE00B4L5Y983 and refuses IE00B4L5Y984. `TestKeyStaysSecret`: for every error above, neither the key nor `api_token` is in `err.Error()`, `%+v` or a `slog` line of it.
- [x] **Step 2: Run** `cd server && go test ./internal/prices -count=1`. Expected: build failure.
- [x] **Step 3: Implement.** Read numbers with `json.Decoder.UseNumber`, never through a float. Errors are fixed phrases, as in `ai/client.go`: the `*url.Error` of Go holds the address with the key, so it is dropped, not wrapped (cancel and deadline stay recognisable).
- [x] **Step 4: Run** the same command. Expected: PASS.
- [x] **Step 5: Commit** `prices: a client for closing prices that never shows its key`.

### Task 12: the key and what an ISIN is

**Files:**
- Create: `server/internal/db/migrations/0033_positions.sql`, `server/internal/prices/service.go`, `server/internal/server/prices.go`
- Modify: `server/internal/server/server.go` (`Options.Prices`), `signin.go` (`limits`), `privacy_test.go`, `server/cmd/saldo/main.go`, `docs/api.md`
- Test: `server/internal/prices/service_test.go`, `server/internal/server/prices_test.go`

**Interfaces:**
- Consumes: `prices.Client`, `secrets.Box`.
- Produces:
  - Migration: `users` + `price_key_enc BLOB`, `price_day TEXT`, `price_tries INTEGER NOT NULL DEFAULT 0`, `price_outcome TEXT`; and
    ```sql
    CREATE TABLE positions (
        id INTEGER PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        isin TEXT, code TEXT, name TEXT NOT NULL,       -- isin and code are empty while no price is linked
        broker_ref TEXT, broker_quantity INTEGER,       -- Saxo's own number, and what Saxo counts (Part D)
        UNIQUE (account_id, broker_ref)
    );
    CREATE UNIQUE INDEX positions_isin ON positions (account_id, isin) WHERE broker_ref IS NULL;
    CREATE TABLE trades (
        id INTEGER PRIMARY KEY,
        position_id INTEGER NOT NULL REFERENCES positions (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('buy', 'sell')),
        date TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0), -- millionths
        price INTEGER NOT NULL CHECK (price >= 0),      -- hundredths of a cent
        amount INTEGER NOT NULL CHECK (amount >= 0),    -- cents in euro, without costs
        costs INTEGER NOT NULL DEFAULT 0 CHECK (costs >= 0),
        origin TEXT NOT NULL DEFAULT 'typed' CHECK (origin IN ('typed', 'saxo', 'opening', 'difference')),
        amount_typed INTEGER NOT NULL DEFAULT 0,
        broker_ref TEXT,
        UNIQUE (position_id, broker_ref)
    );
    CREATE TABLE prices (
        position_id INTEGER NOT NULL REFERENCES positions (id) ON DELETE CASCADE,
        date TEXT NOT NULL, price INTEGER NOT NULL CHECK (price > 0),
        PRIMARY KEY (position_id, date)
    ) WITHOUT ROWID;
    ```
  - `prices.New(db *sql.DB, box *secrets.Box, c Client, now func() time.Time, log *slog.Logger) *Service` with `Key(ctx, viewer) (KeyState, error)`, `SaveKey(ctx, viewer, key string) error`, `RemoveKey(ctx, viewer) error`, `Lookup(ctx, viewer, isin string) (Listing, error)`, `Year(ctx, viewer, code string) ([]wealth.Close, error)`; `ErrNoKey`. `KeyState` is `{configured, outcome, day}`; `outcome` is null, `ok`, `key`, `limit` or `offline`.
  - `GET`, `PUT` (`{key}`) and `DELETE /api/prices/key`; `GET /api/prices/lookup?isin=` → `{isin, name, exchange, price, date}`, 20 per hour per user (`limits.priceLookup`).

- [x] **Step 1: Write the failing tests.** Service: a saved key is stored sealed (its text is in no column); `SaveKey` makes one call, with ISIN `IE00B4L5Y983`, and stores nothing on `ErrKey`; two lookups of one ISIN by one user within the hour make one call, another user makes their own with their own key; a wrong check digit makes none; removing the key keeps prices. Routes: no answer or log line holds the key; without a key the lookup is `409 no_price_key` "Vul eerst je sleutel voor koersen in bij Instellingen."; no listing is `400 invalid` "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde."; `ErrKey` "De koersdienst weigert je sleutel.", `ErrLimit` "Daglimiet van de koersdienst bereikt. Probeer het morgen opnieuw." (both `409`); `ErrOffline` as `bankFail` answers `ErrUnavailable`; saving a key in demo mode is refused like the bank's. Privacy: the partner's key state is not visible.
- [x] **Step 2: Run** `cd server && go test ./internal/prices ./internal/db -count=1` and `go test ./internal/server -run 'TestPrice|TestEveryRoute|TestPrivacy' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement.** The lookups of the last hour stay in memory per user and ISIN, so saving the purchase right after costs only the call for the year. `Options.Prices` nil answers 503, like `Bank`.
- [x] **Step 4: Run** the same commands. Expected: PASS.
- [x] **Step 5: Commit** `prices: a key per user, sealed, and what an ISIN is`.

### Task 13: purchases and sales

**Files:**
- Create: `server/internal/ledger/positions.go`, `server/internal/server/positions.go`
- Modify: `server/internal/ledger/wealth.go`, `accounts.go`, `manage.go`, `server/internal/server/server.go`, `wealth.go`, `privacy_test.go`, `docs/api.md`
- Test: `server/internal/ledger/positions_test.go`, `server/internal/server/positions_test.go`

**Interfaces:**
- Consumes: `wealth.Holdings`, `prices.Service.Lookup` and `Year`.
- Produces:
  - `CreateAccount` accepts tracking `positions` (without `balance` or `ownIn`); `SetBalance` on it is `Invalid("De waarde van deze belegging volgt uit je aankopen.")`.
  - `type TradeInput struct { PositionID int64; Sell bool; Date string; Quantity, Price, Costs int64; Listing *prices.Listing; Closes []wealth.Close }`
  - `CanTrade(ctx, viewer, account int64) error`, `AddTrade(ctx, viewer, account int64, in TradeInput, now) (Position, error)`, `UpdateTrade(ctx, viewer, trade int64, in TradeInput, now) (Position, error)`, `DeleteTrade(ctx, viewer, trade int64) error`, `Positions(ctx, viewer, account int64, now) ([]Position, error)`.
  - `GET /api/accounts/{id}/positions` → `{prices: {configured, outcome, newest, since}, positions: [{id, isin, name, exchange, quantity, price, priceDate, value, own, growth, percentTenths, priced, brokerQuantity, trades: [{id, kind, date, quantity, price, amount, costs, origin}]}]}`. `since` is the first closing price of the account; `quantity` 0 is sold. The growth here is over the whole life.
  - `POST /api/accounts/{id}/trades` (`{isin | positionId, kind, date, quantity, price, costs}`) → 201 with the position; `PATCH` and `DELETE /api/trades/{id}`.
  - `pricesFrom` in `/growth`: the first closing price, when the account began before it.

- [x] **Step 1: Write the failing tests.** Ledger: an account with a purchase has `balance` = pieces × last price and `balanceDate` = that price's date, the same in `Accounts`, `Wealth` and `Positions`; a sale of 6 out of 5 is `Invalid("Op 3 maart had je er 5.")`, also when an earlier purchase is made smaller or deleted; refused: a date in the future, quantity 0, more than 1.000.000.000 pieces, a price above € 10.000.000, an amount above `MaxBalance`; a price of 0 is fine; deleting the last trade of a position removes the position with its prices; a second purchase of an ISIN joins the first. Routes: a new ISIN makes two calls, another purchase of it none; when the call for the year fails nothing is saved; the access check comes before any call; a trade of another user is `404` on `PATCH` and `DELETE`.
- [x] **Step 2: Run** `cd server && go test ./internal/ledger -run 'TestPosition|TestTrade' -count=1` and `go test ./internal/server -run 'TestTrade|TestPositions|TestEveryRoute|TestPrivacy' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement.** Order in the handler: `CanTrade`, then lookup and year for a new ISIN, then `AddTrade` in one transaction that ends with `Oversold` over the whole position. The quantity in "had je er 5" is written the Dutch way, up to 6 decimals, without zeros at the end.
- [x] **Step 4: Run** the same commands and `go test ./internal/wealth -count=1`. Expected: PASS.
- [x] **Step 5: Commit** `positions: purchases and sales, valued at the last closing price`.

### Task 14: prices every night

**Files:**
- Create: `server/internal/prices/nightly.go`
- Modify: `server/cmd/saldo/main.go`
- Test: `server/internal/prices/nightly_test.go`

**Interfaces:**
- Produces: `func (s *Service) Nightly(ctx context.Context, now time.Time) error`, registered as `sched.Every(10*time.Minute, "prices", …)`, not in demo mode.

- [x] **Step 1: Write the failing tests,** with the fake client and a clock:
  - Nothing before 04:00 in Brussels; one round after it; no second round that night, also with a new `Service` on the same database (a restart).
  - Two accounts with the same ETF cost one call and both get the price; an ETF sold completely costs none.
  - With 25 ETFs and `ErrLimit` at the 21st: 20 are done, the outcome is `limit`, and the next night starts with the five oldest.
  - `ErrKey` ends the round with outcome `key`; `ErrNotFound` of one ETF does not stop the others; `ErrOffline` is tried again after 30 minutes and after an hour, then not until the next night.
  - A corrected closing price of the last 7 days replaces the stored one; after three weeks off the call asks from the last stored price, so no gap stays.
  - A failing user does not stop the next one.
- [x] **Step 2: Run** `cd server && go test ./internal/prices -run TestNightly -count=1`. Expected: build failure.
- [x] **Step 3: Implement.** `from` is the older of 7 days ago and the newest stored price. The try is counted before the first call, as in `banklink/nightly.go`; use its backoff.
- [x] **Step 4: Run** `go test ./internal/prices ./cmd/saldo -count=1`. Expected: PASS.
- [x] **Step 5: Commit** `prices: fetch the closing prices every night, within the free plan`. **Review point: Tasks 10 to 14, with a security look at the key.**

### Task 15: the key in Instellingen, and the purchase form

**Files:**
- Create: `web/src/pages/Koersen.tsx`, `web/src/pages/TradeForm.tsx`
- Modify: `web/src/lib/wealth.ts`, `types.ts`, `api.ts`, `web/src/pages/Instellingen.tsx` (section `koersen`), `AddAccount.tsx`, `web/src/test/helpers.tsx`
- Test: `web/src/lib/wealth.test.ts`, `web/src/pages/Koersen.test.tsx`, `web/src/pages/TradeForm.test.tsx`

**Interfaces:**
- Produces:
  - `parseScaled(text: string, decimals: 4 | 6): number` (a whole number, `NaN` when it is unclear or has more decimals), `scaledText(n, decimals): string`, `validIsin(text): boolean`, `tradeTotal(quantity, price): number` (cents, `BigInt` inside).
  - `api.positions`, `addTrade`, `updateTrade`, `deleteTrade`, `priceKey`, `savePriceKey`, `removePriceKey`, `lookup`.
  - `TradeForm({account, positions, trade?, onClose, onSaved})`, a `Sheet`.

- [x] **Step 1: Write the failing tests.** `parseScaled`: "12,5" with 6 decimals is 12500000; "0,333333" is 333333; "1.250" is `NaN` for a quantity (is it 1250 or 1,25?) while "1250", "1.250,5" and "1 250" are read; "118,40" with 4 decimals is 1184000; "0,1234567" is `NaN`. `tradeTotal(2500000, 1184000)` is 29600. Form: a complete ISIN with a right check digit is looked up once and shows "iShares Core MSCI World · Euronext Amsterdam · € 118,40"; a wrong check digit says "Dit is geen geldige ISIN. Kijk ze na op je overzicht." without a request; an ETF already on the account is chosen from a list; the total with costs is shown while typing; the unclear quantity says "Schrijf 1250 of 1,25."; the server's refusal of a sale shows at the quantity. Koersen: the steps for a free key, "Je sleutel is opgeslagen", replacing and removing, never the key itself; the last night as "Koersen opgehaald op 24 dec", "De koersdienst weigert je sleutel" or "Daglimiet bereikt". Without a key "Per ETF of aandeel" in Rekening toevoegen says a key is needed, with a link.
- [x] **Step 2: Run** `cd web && npx vitest run src/lib/wealth.test.ts src/pages/Koersen.test.tsx src/pages/TradeForm.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement** after the board `Telefoon-Aankoop`. Both the form and Koersen say what leaves the house: "De koersdienst EODHD ziet welke ETF's je opvraagt en het adres van je server. Nooit hoeveel je ervan hebt."
- [x] **Step 4: Run** `npm run typecheck` and the same tests with `src/pages/Instellingen.test.tsx`. Expected: PASS.
- [x] **Step 5: Commit** `web: a key for prices, and typing a purchase or sale`.

### Task 16: an investment per ETF on Rekening

**Files:**
- Create: `web/src/pages/RekeningBelegging.tsx`
- Modify: `web/src/pages/Rekening.tsx`, `Vermogen.tsx`, `Rekening.css`
- Test: `web/src/pages/RekeningBelegging.test.tsx`

**Interfaces:**
- Consumes: `api.positions`, `api.growth`, `GrowthCard`, `TradeForm`.
- Produces: `PositionsCard({a, data, onChanged})`.

- [x] **Step 1: Write the failing tests:** a position shows value, gain in euro and percent, pieces and last price with its date; opening it lists its purchases, and tapping one edits it; deleting asks first and shows the server's refusal; sold positions stand under "Verkocht" with what they earned; "Geen nieuwe koers sinds 3 nov" when the newest price is more than 6 days old (a long weekend stays quiet); "De koersdienst weigert je sleutel" links to `/instellingen/koersen`, and "Daglimiet van de koersdienst bereikt" says so without a link; "Vóór 25 december 2025 kent Saldo alleen je aankoopprijzen." under a chart that starts earlier; without purchases one button, "Eerste aankoop toevoegen"; someone without Bewerken sees no buttons.
- [x] **Step 2: Run** `cd web && npx vitest run src/pages/RekeningBelegging.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement** after the board `Telefoon-Belegging`. This kind has no "Saldo bijwerken".
- [x] **Step 4: Run** `npm run typecheck && npx vitest run src/pages/RekeningBelegging.test.tsx src/pages/Rekening.test.tsx src/pages/Vermogen.test.tsx`. Expected: PASS.
- [x] **Step 5: Commit** `web: what each ETF is worth and what it earned`.
- [x] **Step 6: Look at it** on 375 px and 1280 px, light and dark. **Review point: Tasks 15 and 16.**

---

# Part D: Saxo (after trial 2 passed and its table is filled in)

### Task 17: signing in, and staying signed in

**Built on 27 December 2026.** Decided on the way:
- Saving a key first asks Saxo's `/authorize`; only a known key with the right address is stored. `SaveApp` and `Complete` therefore take the return address, and `Session` keeps it, for a renewal needs it too.
- `Client` has `Check` besides `AuthURL`, `Exchange` and `Renew`. `Service.Session(ctx, viewer)` gives a session with at least 5 minutes of access left, renewing first when needed.
- `Remove` returns the id of the link, for the audit log. `Login` has no `replaceTyped` and `New` no `store` yet: Task 18.
- The update after a renewal also compares the sealed key and the sealed session, not only `renewed_at`: a link without a session has nothing else to tell by.
- Stopping waits for a renewal, a sign-in and an unlinking under way: at most 28 of the 30 seconds, worked out and not measured.
- `go test -race` could not run (no C compiler on the machine); the race job of CI covers the package once this is pushed.

**Files:**
- Create: `server/internal/oauthstate/` (`git mv` of `banklink/state.go`, exported as `States`, `New(now)`, `Add(viewer, ref int64) string`, `Take(token string, viewer int64) (ref int64, ok bool)`), `server/internal/db/migrations/0034_broker_links.sql`, `server/internal/saxo/client.go`, `session.go`, `fake.go`, `server/internal/server/broker.go`
- Modify: `server/internal/banklink/banklink.go`, `server/internal/server/server.go`, `signin.go`, `privacy_test.go`, `server/cmd/saldo/main.go`, `saldo/config.yaml` (`timeout: 30`), `docs/api.md`
- Test: `server/internal/saxo/client_test.go`, `session_test.go`, `server/internal/server/broker_test.go`

**Interfaces:**
- Produces:
  - `broker_links`: `id`, `user_id` UNIQUE (cascade), `account_id` UNIQUE nullable (cascade), `app_key_enc`, `app_secret_enc`, `session_enc` BLOB, `session_until`, `renewed_at`, `state` (`new`, `on`, `ended`, `off`), `history_from`, `last_fetch`, `fetch_day`, `fetch_tries`, `fetch_error`, `skipped` (JSON list of names).
  - ```go
    type App struct{ Key, Secret string }                                       // prints as ***
    type Session struct{ Access, Refresh string; AccessUntil, RefreshUntil time.Time } // prints as ***
    type Client interface {
    	AuthURL(app App, redirect, state string) string
    	Exchange(ctx context.Context, app App, code, redirect string) (Session, error)
    	Renew(ctx context.Context, app App, s Session) (Session, error)
    	Trades(ctx context.Context, s Session, from, to string) ([]ledger.BrokerTrade, error) // Task 18
    	Positions(ctx context.Context, s Session) ([]ledger.BrokerPosition, error)            // Task 18
    }
    var ErrRefused, ErrOffline error // Saxo said no; no usable answer
    func New(db *sql.DB, box *secrets.Box, c Client, store *ledger.Store, now func() time.Time, log *slog.Logger) *Service
    ```
    `Service`: `State(ctx, viewer) (State, error)`, `SaveApp(ctx, viewer, App) error`, `Remove(ctx, viewer) error`, `Login(ctx, viewer, redirect string, replaceTyped bool) (string, error)`, `Complete(ctx, viewer, code, state string) error`, `Keep(ctx)` (its own loop), `Wait()`.
  - `GET /api/broker/saxo` → `{state, accountId, lastFetch, sessionUntil, fetching, fetchError, skipped, redirectUrl}`, `state` null without a key; `PUT` (`{key, secret}`), `DELETE`; `POST …/login` (`{replaceTyped?}`) → `{url}`, 10 per hour; `POST …/callback` (`{code, state}`) → the state. The return address is `<public_url>/instellingen/saxo/terug`.

- [x] **Step 1: Write the failing tests** (fake Saxo over `httptest`; two connections at once where it says so):
  - `TestRenew`: due 10 minutes after the last one and at once after a start; the new session is in the database, sealed, before the renewal returns; key, secret and session are in no log, error or printed value.
  - `TestRenewOneAtATime`: `Keep`, a fetch and `Complete` at the same moment make one renewal, and the session stored last is the newest; a renewal that returns after `Remove` or after a new sign-in changes nothing.
  - `TestStopWaits`: a renewal under way when the context ends is still stored, and `Wait` returns after it.
  - `TestSessionEnds`: `ErrRefused` gives `ended` at once, without another try (Saxo switches off apps that go on after errors; a 429 waits for the next round); `ErrOffline` keeps trying every minute until `RefreshUntil`, then `ended`; an answer lost on the way ends with `ended` at the next renewal, not in a loop.
  - `TestReturn`: a wrong, used, expired or foreign state gives one text, "Deze aanmelding is verlopen of ongeldig. Begin opnieuw."; posting the same code twice leaves the link `on`; signing in again works from `ended`.
  - `TestReadOnly`: no Go file of `internal/saxo` holds `/trade/` and the client sends only `GET`, besides `POST` to the sign-in host.
  - Routes: the rows of the privacy suite; saving in demo mode is refused; the bank link's tests still pass after the move.
- [x] **Step 2: Run** `cd server && go test ./internal/saxo ./internal/oauthstate ./internal/banklink -count=1` and `go test ./internal/server -run 'TestBroker|TestEveryRoute|TestPrivacy' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement.** One mutex per link around every renewal, sign-in and removal; the update after a renewal says `WHERE id = ? AND renewed_at IS ?` with the value it started from. The call and the write run on `context.WithoutCancel` with 8 seconds, so stopping does not cut them; `main.go` calls `Wait` after `stopJobs` and before the database closes. `Keep` looks every minute, outside `jobs` (one slow job there may take 10 minutes). `Remove` empties the three sealed columns and keeps the row with state `off`, so linking again finds the account.
- [x] **Step 4: Run** the same commands and `go test -race ./internal/saxo -count=1`. Expected: PASS.
- [x] **Step 5: Commit** `saxo: sign in once and keep the session, read-only`.

### Task 18: purchases and sales from Saxo

**From Task 17:** ask `Service.Session` again before every page, for it is not known whether an old access token still works after a renewal. Keep a session in an exported field only, else printing shows it. `GET /api/broker/saxo` still lacks `lastFetch`, `fetching`, `fetchError` and `skipped`; migration 0034 has their columns. The API host needs its own constant and goes through `send`. Saving another key or unlinking leaves `history_from`, `last_fetch`, `fetch_*` and `skipped` as they are: decide here what another Saxo user on the same account needs.

**Files:**
- Create: `server/internal/saxo/fetch.go`
- Modify: `server/internal/saxo/client.go`, `server/internal/ledger/positions.go`, `server/internal/server/positions.go`, `prices.go`, `privacy_test.go`, `server/cmd/saldo/main.go`, `docs/api.md`
- Test: `server/internal/saxo/fetch_test.go`

**Interfaces:**
- Consumes: Tasks 12, 13 and 17.
- Produces:
  - In `ledger`: `type BrokerTrade struct { ID, Ref, Name, Ticker, Exchange, Type, AccountCurrency, Date string; Sell bool; Quantity, Price, Amount int64 }` (`Ref` is Saxo's number with the type; `Amount` the booked euro amount in cents); `type BrokerPosition struct { Ref, Name, Ticker, Exchange, Type string; Quantity int64 }`; `type BrokerData struct { From string; Trades []BrokerTrade; Positions []BrokerPosition }` (`From` is the first day asked, "" on the first fetch).
  - `func (s *Service) Fetch(ctx, viewer int64, now time.Time) error` and `Nightly(ctx, now) error`, job `saxo`, registered before `prices`; `Complete` starts a fetch in the background.
  - `func (s *Store) ApplyBroker(ctx context.Context, user int64, b BrokerData, now time.Time) (account int64, err error)`: everything of one fetch in one transaction, `history_from`, `last_fetch` and `skipped` included.
  - `PUT /api/positions/{id}/price` (`{isin}`, or `{}` to accept the proposal); `GET /api/prices/lookup?position=` gives the proposal, or `404`.
  - On the Saxo account `POST …/trades` takes only `{positionId, date, amount}` and makes the line for the present difference; `PATCH /api/trades/{id}` takes only `costs`, and `amount` for the lines "Beginstand" and "Verschil".

- [x] **Step 1: Write the failing tests:**
  - First fetch: one account "Saxo" of type investment, tracking `positions`, source `manual`; a position per ETF; buying 10 for a booked € 918,37 in dollars gives own money 91837.
  - The same fetch twice changes nothing. Inside the week of overlap a changed amount is taken over and a trade that is gone is removed; typed costs stay; outside it nothing changes.
  - History too short: 200 held and 100 bought in it gives "Beginstand" of 100 on `history_from`; bought before and since sold completely gives one too, so no sale is refused; a trade from before `history_from` in a later fetch is ignored.
  - The price of "Beginstand" is the closing price of that day, else of the first trade after it, else the first closing price known; it is worked out again when a price is linked; an amount the owner typed stays, and its gain is in "all" only.
  - Without a linked price: value equals own money, `priced` false. After linking: a year of prices, and the growth appears.
  - Saxo counts 120 and Saldo 60: `brokerQuantity` 120, nothing changes by itself; "Verschil toevoegen" with 0 adds 60 pieces and growth stays right; 60 instead of 120 makes a sale; without a difference it is refused; any other typed trade is `Invalid("Aankopen op deze rekening komen van Saxo.")`.
  - An option is skipped and its name is in `skipped`; the same ETF on two exchanges is two positions.
  - After weeks signed out, a fetch asks from the last successful one, minus 7 days. A fetch that fails halfway leaves the account as it was and `last_fetch` too.
  - Linking again after unlinking uses the same account; with typed trades on it `Login` is `409` "Op deze rekening staan 3 aankopen die je zelf intikte. Saxo vervangt ze." until `replaceTyped` is true. Between the two, purchases can be typed on it. Deleting the account deletes the link.
- [x] **Step 2: Run** `cd server && go test ./internal/saxo ./internal/ledger -run 'TestFetch|TestBroker|TestDifference|TestRelink' -count=1`. Expected: FAIL.
- [x] **Step 3: Implement.** `history_from` is the date of the oldest trade of the first fetch, or that day itself without trades. The size of "Beginstand" is the larger of (held now − bought + sold) and the deepest shortage on any day, made once, at the first fetch. The proposal searches the price service by Saxo's ticker and takes a listing in euro on the matching exchange; the map of exchanges and the list of types come from the trial's table (g). The nightly round uses the hour and the tries of `prices.Nightly`.
- [x] **Step 4: Run** the same command, `go test ./internal/prices ./internal/wealth -count=1`, and the route tests `-run 'TestTrade|TestPositions|TestEveryRoute|TestPrivacy'`. Expected: PASS.
- [x] **Step 5: Commit** `saxo: purchases and sales arrive by themselves, and every difference is shown`.

**Outcome, 30 December 2026: done on the server**, tried with an imitated Saxo only. `docs/api.md` ("Positions", "Saxo") says how it works. Where it differs from the text above, and why:

- **The price per piece** is the booked euro amount divided by the pieces, for every trade: right for a purchase in dollars, without another call. An account in another currency uses the euro amount booked for the client; without any the row is skipped and named.
- **"Beginstand" only with evidence** that Saxo's report is too short: something was bought before it begins, or the first trade is a sale. Never with signs of a split, for its pieces and its price would then be of two sizes: a total that is wrong while the pieces agree. It shows as a difference then.
- **A difference** is posted with its number of pieces (`{positionId, quantity, date, amount}`), so an amount never lands on other pieces than the owner saw. What was paid is never a price: the line gets the price of its day, as a "Beginstand", and the gain from before counts in "Alles" only.
- **A purchase of the last 3 days** that is not in Saxo's report yet does not count yet: the report is made once a day. **A trade that is gone** stays while Saxo still counts its pieces. **A sale for € 0** on its own, such as a merger, is not taken over.
- Linking a price again keeps the closes that are there when the listing is the same: a free key gives no more than a year.
- Also changed: migration 0034 (`fetch_tried_at`, `positions.broker_symbol`, no `fetch_day`) and 0033 (no `costs_typed`). A local database with a real link has to be made anew.

**Known limits:** a history that is too short together with a split in the last year that is not in the report puts "6 mnd" and "1 jaar" off, never the value of today, own money or "Alles". A history that is too short with a split in it that gives no sign (the pieces were not traded since, or some were sold as well) still gets a "Beginstand" of the wrong amount: own money and growth are then wrong while the pieces agree, until the owner types what they paid. After a sale a difference can show for a day.

### Task 19: Saxo on the screens

**Built on 30 December 2026** in two parts (`fd183f4` link and sign in, `38bca6e` prices, differences and lines), reviewed as one, its eight small points put right in `3a25b9f`. Looked at in a browser with an imitated Saxo, 375 px and 1280 px, light and dark. Step 6 is the owner's and waits. What was decided on the way:
- No new field on a position: from Saxo is one with a `brokerQuantity`, or with a line that was not typed. An estimate is a "Beginstand" whose amount is its pieces × its price; typed exactly like that, it still says "geschat". The totals are right either way.
- The web asks for the proposal of a price on every opening. The server remembers it for an hour without a call, so what `PUT {}` links is what was on screen.
- A "Beginstand" never proposes 0 as what was paid: that would make all of it a gain.
- Signed out of Saldo when Saxo sends you back: code and state wait in the address of the sign-in page, as with the bank. They work once, for 15 minutes, and only with the secret on the server.
- Not seen yet: the real Saxo and price service, a real phone, and the app installed on an iPhone (whether the button comes free when Saxo opens on top of it).

**From Task 17:** the return page posts too when Saxo sends `error=` in place of a code. `PUT` can take about 30 seconds and `DELETE` and the callback some seconds, so the buttons say that they are busy. `accountId` is also there with `state` null. Deleting the Saxo account takes the link, key and session along: the text has to say so.

**From Task 18:**
- After the return page `fetching` is true: ask `GET /api/broker/saxo` again until it is not; `accountId` is null until the first good fetch. `skipped` names what was left out.
- A difference is `brokerQuantity` that is not null and not `quantity`. Post it with its sign as it was shown; on `409 conflict` read the positions again. The form asks first what it was: "splitsing of gratis stukken" (amount 0, the day of the split) or "gekocht of overgebracht" (what was paid, the day they came in; before the split when Saxo gave one). Just sold: the difference can go away by itself the next day. The line can be deleted and made again.
- A "Beginstand" is an estimate: say so on its line, and ask what was really paid. That also puts right the one case in which it can be wrong without a sign (see the known limits of Task 18).
- `price` is 0 for a split, for free pieces and for what went away: never show it as "€ 0 per stuk".
- "Nog geen koers": `GET /api/prices/lookup?position=`, show it, then `PUT /api/positions/{id}/price` with `{}`; on `404` the field for the ISIN. A wrong choice is put right by linking another ISIN.
- What Saxo booked holds costs and tax already: say so beside the field for costs, or they count twice.
- Linking again: `409 typed_trades` is a question; after a yes post `{"replaceTyped": true}`.
- A position does not say that it is from Saxo, nor that an amount was typed: add a field when a screen needs it.
- When the owner links their own account (step 6), look in the log at how the first fetch went. Not seen at Saxo yet: the answer for a year without trades, `$top` with `$skip`, a sale, and that the price service finds an ETF by Saxo's ticker.

**Files:**
- Create: `web/src/pages/Saxo.tsx` (`SaxoSection`, `SaxoTerug`)
- Modify: `web/src/App.tsx` (route `instellingen/saxo/terug`, before `instellingen/:section?`), `Instellingen.tsx`, `AddAccount.tsx`, `RekeningBelegging.tsx`, `Rekening.tsx` (`DeleteManual`), `web/src/lib/types.ts`, `api.ts`, `web/src/test/helpers.tsx`
- Test: `web/src/pages/Saxo.test.tsx`, `web/src/pages/RekeningBelegging.test.tsx`

**Interfaces:**
- Consumes: the routes of Tasks 17 and 18.
- Produces: `api.saxo`, `saveSaxo`, `removeSaxo`, `saxoLogin`, `saxoCallback`, `linkPrice`, `addDifference`.

- [x] **Step 1: Write the failing tests:** the section shows the return address with a copy button, takes key and secret and never shows them again, and says "Saldo kan alleen lezen en nooit iets kopen of verkopen."; the return page posts the code once (also under StrictMode), cleans the address, and opens the account; a reload says the attempt expired and links to the section; `ended` shows "Saxo vraagt om je opnieuw aan te melden" on the account and in Instellingen, with the button; "Nog geen koers" offers the proposal, or a field for the ISIN; "Saxo telt 120 stuks, Saldo 60" has "Verschil toevoegen" with the amount paid (0 for a split or free shares) and the date; the account has no "Aankoop toevoegen" and only costs can be edited; the 409 on linking again asks first; deleting the account says the link with Saxo goes too.
- [x] **Step 2: Run** `cd web && npx vitest run src/pages/Saxo.test.tsx src/pages/RekeningBelegging.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement**, in the style of the Enable Banking section and `BankTerug`.
- [x] **Step 4: Run** `npm run typecheck` and the same tests with `src/pages/Instellingen.test.tsx`. Expected: PASS.
- [x] **Step 5: Commit** `web: link Saxo, sign in again, and settle what differs`.
- [ ] **Step 6: The owner links their own account** on a test installation and compares pieces and amounts per ETF with Saxo. **Review point: Tasks 17 to 19, with a security look at the session.**

---

# Part E: finish

### Task 20: demo, export and docs

**Order, 26 December 2026:** the owner asked for this task before Part D, without Saxo. The fake Saxo in the demo, and Saxo in DOCS, `docs/security-baseline.md` and `docs/architecture.md`, follow after Task 19 and stay open here.

**Built on 27 December 2026, without Saxo:** the demo's savings and investments are a step of their own (`demo.SeedInvestments`), as `demo.Seed` is pinned by tests in many packages. Saxo followed on 30 December 2026 (Step 7).

**Files:**
- Modify: `server/internal/demo/demo.go`, `server/cmd/saldo/main.go`, `server/internal/server/export.go`, `saldo/DOCS.md`, `docs/security-baseline.md`, `docs/architecture.md`, `docs/api.md`, `docs/local-testing.md`, `plan/README.md`, `plan/v2.0-investments/` (rewritten to these parts; INV-1 to INV-3 replaced), `analysis/concepts/account.md`, `scope.md`, `internal-transfer.md`, `app-shell.md`
- Create: `analysis/concepts/investment.md`
- Test: `server/internal/demo/demo_test.go`, `server/internal/server/export_test.go`

- [x] **Step 1: Write the failing tests:** the demo has an investment with three invented ETFs, one of them sold, a fund, and interest on "Spaarrekening", with a fake price service and a fake Saxo; the network is never used. The export's part "accounts" holds `ownIn`, `positions` and `trades`, in both formats, of the viewer's own accounts only.
- [x] **Step 2: Run** `cd server && go test ./internal/demo -count=1` and `go test ./internal/server -run TestExport -count=1`. Expected: FAIL.
- [x] **Step 3: Implement** both.
- [x] **Step 4: Write the docs.** DOCS: getting a price key, requesting the Saxo app (the guide of Task 2), what leaves your network, "de winst in Saldo is niet je belastbare meerwaarde", what to do after a split. Security baseline: the two services, their fixed hosts, the key in the address and how it stays out of logs, read-only, the sealed session.
- [x] **Step 5: Run** the same commands. Expected: PASS.
- [x] **Step 6: Commit** `demo, export and docs for savings and investments`.
- [x] **Step 7, after Task 19: Saxo.** *(Built 30 December 2026. Signing in works in the demo, as linking a bank does; the key there is the demo's own and cannot be changed. The export needed no new code.)* A fake Saxo in the demo; Saxo in DOCS (requesting the app, what leaves your network), `docs/security-baseline.md` (fixed hosts, read-only, the sealed session; a row of its own for what a backup holds, for the row on prices accepts it because that key "opens no bank and no broker"; what stays in the database file after unlinking), `docs/architecture.md`, `docs/local-testing.md` and the export if it brings new fields.

### Task 21: the full run and the version

- [x] **Step 1: The Go gates:** `cd server && go build ./... && go vet ./... && test -z "$(gofmt -l .)"`, `go test -count=1 -skip 'TestTransferDetectionSpeed|TestReportMonthsSpeed' ./...`, then the two speed tests alone. Run the race shards as `ci.yml` does. Expected: all PASS.
- [x] **Step 2: The web gates:** `cd web && npm run typecheck && npm test && npm run build && npm audit --audit-level=high`. Expected: all PASS.
- [x] **Step 3: An upgrade:** start this version on a copy of a 1.4.4 database. Expected: the migrations run, a copy stands in `backups`, the old savings rows say "rente onbekend", no amount typed before has changed.
- [x] **Step 4: Look at it** on 375 px and 1280 px, light and dark, with the keyboard only: every new screen against its board. Note what was not checked (Safari on an iPhone, Firefox).
- [x] **Step 5: The version** (`analysis.md` 13.7): 2.0.0 in `saldo/config.yaml`, `server/cmd/saldo/main.go`, `web/package.json` and `web/package-lock.json`; `## 2.0.0` in `saldo/CHANGELOG.md`, which says to take a Home Assistant backup first (migrations 0032 to 0034), that the balance of a savings account with an IBAN now follows the transfers, that old interest is unknown until you tap a row, that Vermogen stands under Meer on a phone, and that the add-on may take 30 seconds to stop; the status in `plan/README.md` and `plan/v2.0-investments/README.md`.
- [x] **Step 6: Commit** `version 2.0.0: savings and investments, with real growth`, then the review of the whole branch. Pushing and merging wait for the owner.

**What came out (30 December 2026):**
- The race shards were not run here (no C compiler on this computer): they run in CI after a push.
- The upgrade was tried on a database that 1.4.4 made with demo data and typed savings balances. Migrations 0032 to 0034 ran, all 46 old tables stayed the same, and 1.4.4 still answers the same on the copy in `backups`. With 60.000 transactions the start took 0,7 s.
- Vermogen stands in the bar of a phone, not under Meer (step 5): the owner chose that on 30 December.
- The review of the whole branch found one wrong sum: selling pieces Saldo never saw bought counted as growth. Now the growth of that ETF stands still from that day on (`Holding.Short`). It also found that "7 50" was read as € 750.
- Not checked: a real Saxo account and a night with a real price key in the app, a real phone, Safari on an iPhone, Firefox.

## Decided here, not in the spec

- While building Part C (26 December 2026):
  - A trade for € 0 (a split) counts from the first closing price on or after its day; until then the position is worth what it was. That is why no screen works out pieces × price: the server gives every amount.
  - A position without any price counts at what was paid and says so; it is "deels onbekend" while it holds pieces.
  - A free key follows at most 18 ETFs and shares: 20 calls a day, one per ETF, and adding a new one takes two. The nightly round does not stop at 18, because a paid key has no such limit. Koersen says so; Task 20 puts it in DOCS.
  - One ETF the service refuses stops no other. `users.price_tried_at` and `positions.answered_at` in migration 0033 keep the order fair.
  - When saving gets no answer, the form says to look in the list first. There is no request id against a double purchase.
  - Rekening says "+€ … groei sinds het begin" on top and the day of the price per ETF, instead of the board's "ingelegd" and the hour of the last round.
  - For Task 17: in the owner's trial "Invalid or unknown client_id" was the key of the test app, not an outage. Another project did see it for a weekend with a good key. So a link that worked before keeps its key and tries again; a new key is refused with the reason.
  - For Task 19: with an unpriced Saxo position the growth card points to "Geschiedenis", which this page does not have, and the header must say "deels onbekend".
  - Before release: the owner saves a wrong and a right key and lets one night pass. A local database that ran an earlier 0033 of this branch must be made anew.
- While building Part B: growth that is only partly known says "deels onbekend" and shows no percentage. `wealth.Line` has `Unknown(from)`, the routes answer `unknown` (over the period) and `totalUnknown` (since the beginning). A position is never unknown, except a "Beginstand" without what was paid (Tasks 10 and 18).
- A fund whose first "Zelf ingelegd" was left empty says "groei onbekend"; the first amount of savings stays own money and has no field for it in the web.
- "Zelf ingelegd" over a period counts an account that began inside it from 0; under "Alles" the sentence is "sinds het begin". Under Gedeeld, and when every account shown is shared, it says "Samen ingelegd".
- The growth answer carries `today`: the update form follows the day of the server, also in an app that stayed open past midnight.
- Own money saved earlier is lowered to what Saldo recognises only when it gives a loss and the recognised sum leaves no interest.
- For the owner to decide: a member with "Bewerken" may update a shared savings balance on the server, but the web shows the form to the manager only, as before 2.0.
- For Task 20: `docs/local-testing.md` and `docs/phone-check.md` still say five tabs; `docs/local-testing.md` and some pages of `analysis/` quote texts that Task 9 changed.
- Trials written on 25 December 2026; the one of prices passed on 26 December, the one of Saxo the same day, with the owner's own account: `proef-koersen.ps1`, `proef-saxo.ps1`, `saxo-app-aanvragen.md`, with the sources per fact in `task-1-2-report.md`. The used renewal token is tried last, and the years go back until two in a row are empty.
- "Verschil toevoegen" uses `POST /api/accounts/{id}/trades`; the price proposal for a Saxo position uses the lookup route. No extra routes.
- When neither a closing price of the first day nor a later trade exists, "Beginstand" takes the first closing price known.
- "Geen nieuwe koers sinds …" appears after 6 days, so a long weekend stays quiet.
- A price key is checked with a search for one fixed, well-known ISIN (one call).
- After weeks without a connection the nightly call reaches back to the last stored price, not only 7 days.
- `timeout: 30` in `saldo/config.yaml`, so Home Assistant gives a session renewal time to finish.
- "1.250" pieces is refused as unclear instead of guessed.

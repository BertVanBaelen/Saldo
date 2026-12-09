# 1.1 Receivables (Vorderingen) - implementation plan

Status: **built locally on 9 December 2026, under final review and test; not released.** Written 9 December 2026 on branch `v1.0-release`. It covers CLAIM-1 to CLAIM-4 of [README.md](README.md). It does not cover CLAIM-5/6 (sharing text, payment QR) or the Throw Deck. The binding decisions are those of the README ("Confirmed by the user", "Decisions of 9 December 2026" and the builder's calls). This plan does not reopen them. Where the README left a gap, the choice is marked **CALL:** with a one-line reason; the user may overrule any CALL.

No local export of the design was available while writing. The UI below follows the README's description of the design ("The receivables design shows ...") and existing Saldo patterns.

## 0. Principles in one place

1. **Bank rows stay untouched.** `transactions.amount`, the date and the counterparty are never rewritten. Cash balance, balance history (`planning.BalanceOn`, `PastBalances`, `bookedAmounts`) and the forecast's `bal` keep using full bank amounts.
2. **One financial rule.** Every place that classifies money reads a per-transaction **delta** from the receivable tables:
   - anchor: `+owed - forgiven`
   - repayment: `-linked`
   
   No second classification exists anywhere.
3. **Derived, never stored.** Remaining amounts are always computed from shares, links and settlements, in integer cents. No balance column exists.
4. **Proposals are derived on read.** Only links (manual or automatic) and rejections ("Nee") are stored. The unique keys plus the in-transaction sum checks make re-sync and re-run idempotent.
5. **Permissions follow the anchor's account.** Members read; editors (`account_access.permission = 'edit'`) manage. The checks reuse `accessOf(...).edit()` from `ledger/manage.go`.

## 1. Data model - migration `0026_receivables.sql`

The migration is additive only: new tables, plus two `ALTER TABLE users ADD COLUMN` (like 0019). Style follows `0020_contributors.sql`: a comment header per table, integer cents, `TEXT` timestamps with the same `strftime` default. `PRAGMA foreign_keys(1)` is on (`db.go`).

```sql
-- People per account (CLAIM-2): no global address book, contact data optional, a distinct id even without it.
CREATE TABLE receivable_people (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    name       TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    phone      TEXT    CHECK (phone IS NULL OR length(phone) BETWEEN 6 AND 20),
    email      TEXT    CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX receivable_people_account ON receivable_people (account_id);

-- One receivable per booked outgoing transaction (the anchor). split_mode/payer_included only re-open the editor as it was saved.
CREATE TABLE receivables (
    id             INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions (id) ON DELETE CASCADE,
    split_mode     TEXT    NOT NULL CHECK (split_mode IN ('equal', 'custom')),
    payer_included INTEGER NOT NULL DEFAULT 0 CHECK (payer_included IN (0, 1)),
    created_by     INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- What one person owes on one receivable. person_id has no ON DELETE: NO ACTION is checked at the end of the statement,
-- so an account delete cascades cleanly, while deleting a person who still has a share fails (Go checks first, friendly text).
CREATE TABLE receivable_shares (
    id            INTEGER PRIMARY KEY,
    receivable_id INTEGER NOT NULL REFERENCES receivables (id) ON DELETE CASCADE,
    person_id     INTEGER NOT NULL REFERENCES receivable_people (id),
    amount        INTEGER NOT NULL CHECK (amount > 0),
    UNIQUE (receivable_id, person_id)
);
CREATE INDEX receivable_shares_person ON receivable_shares (person_id);

-- Cents of a booked incoming transaction allocated to a share. Unique per pair: a re-run can never add the same pair twice.
CREATE TABLE receivable_links (
    id             INTEGER PRIMARY KEY,
    share_id       INTEGER NOT NULL REFERENCES receivable_shares (id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
    amount         INTEGER NOT NULL CHECK (amount > 0),
    source         TEXT    NOT NULL CHECK (source IN ('auto', 'manual')),
    created_by     INTEGER REFERENCES users (id) ON DELETE SET NULL,  -- NULL for auto
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (share_id, transaction_id)
);
CREATE INDEX receivable_links_transaction ON receivable_links (transaction_id);

-- Closes a share's remainder without a bank row: paid (cash, "Markeer als betaald") or forgiven ("Kwijtschelden").
-- amount = the remainder at that moment. At most one per share; deleting the row undoes it.
CREATE TABLE receivable_settlements (
    share_id   INTEGER PRIMARY KEY REFERENCES receivable_shares (id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL CHECK (kind IN ('paid', 'forgiven')),
    amount     INTEGER NOT NULL CHECK (amount > 0),
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Sender IBANs learned from a confirmed link (normalised as accounts.iban; masked in every answer).
-- person_id NULL = the IBAN was confirmed for two different people: never automatic again.
CREATE TABLE receivable_senders (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    iban       TEXT    NOT NULL,
    person_id  INTEGER REFERENCES receivable_people (id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (account_id, iban)
);

-- "Nee" on a proposal, and every undone link: this pair is never proposed or auto-linked again.
CREATE TABLE receivable_rejections (
    share_id       INTEGER NOT NULL REFERENCES receivable_shares (id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (share_id, transaction_id)
);

-- The weekly reminder (CLAIM-4), per user: ISO weekday 1 = maandag .. 7 = zondag, quarter-hour time.
ALTER TABLE users ADD COLUMN receivable_reminder_day INTEGER NOT NULL DEFAULT 1
    CHECK (receivable_reminder_day BETWEEN 1 AND 7);
ALTER TABLE users ADD COLUMN receivable_reminder_time TEXT NOT NULL DEFAULT '09:00'
    CHECK (receivable_reminder_time GLOB '[0-2][0-9]:[0-5][0-9]');
```

**CALL:** the reminder setting is per user, in `users` columns, defaulting to Monday 09:00. Each editor receives their own digest, and quiet hours and channels are already per user. A per-account setting would force one moment on every editor.

**CALL:** no `account_id` on `receivables`. The account always comes from the anchor transaction, so the two can never disagree.

### Lifecycle and cascades

| Event | Effect |
|---|---|
| Anchor transaction deleted (CSV `Undo` in `ledger/undo.go`, account deletion) | The receivable, its shares, links, settlements and rejections cascade. `UndoPreview` gains a `receivables` count, so the undo dialog can warn ("2 voorschotten verdwijnen mee"). |
| Repayment transaction deleted | Its links and rejections cascade. The share's remainder grows again, because it is derived. |
| Pending bank row replaced (`StoreFetch`, `insert.go:192`) | Not affected: pending rows can be neither anchors nor repayments. `checkImported` and `checkReference` only skip rows; they never delete booked rows. |
| Person deleted | Refused (`409`) while they have a share. Their learned senders cascade. |
| Account deleted | Everything cascades through `accounts` (people and senders directly; receivables through the anchor). |
| Category archive, merge, move or delete (`ledger/categories.go`) | **No receivable table references a category.** The anchor keeps whatever category the existing lifecycle gives it, and the delta follows the row into the new top, into `none`, or into income/saving after a conversion. Nothing needs to change in `categories.go`. |
| Backup and restore | `db.Backup` is `VACUUM INTO`, and the Home Assistant encrypted backup copies the whole database, so the new tables ride along. The migration test (below) proves that a pre-0026 database migrates, gets a `before-0026` backup, and keeps its rows. |

### Derivation (integer cents; `A = |anchor.amount|`)

Per share `s`:
- `linked(s) = Σ receivable_links.amount WHERE share_id = s`
- `paid(s) = settlement.amount if kind = 'paid' else 0`
- `forgiven(s) = settlement.amount if kind = 'forgiven' else 0`
- `outstanding(s) = s.amount - linked(s) - paid(s) - forgiven(s)`. The write paths keep it `>= 0` (§2).
- `state(s)`:
  - `open` if `outstanding > 0`;
  - otherwise `forgiven` / `paid` if a settlement exists;
  - otherwise `repaid`.

Per receivable `r`:
- `owed(r) = Σ s.amount`, with `owed <= A`
- `ownShare(r) = A - owed(r)`, which may be 0
- `forgiven(r) = Σ forgiven(s)`
- `ownExpense(r) = ownShare(r) + forgiven(r)`
- `outstanding(r) = Σ outstanding(s)`

Report delta per transaction (`recvDelta`):
- anchor: `owed(r) - forgiven(r)` (positive)
- incoming row: `-Σ links from that row` (negative)
- `adjustedAmount = amount + delta`
  - anchor: `-ownExpense`, booked on the **anchor's original date**, so forgiveness restates past months by construction
  - incoming row: `amount - linked`; the unlinked rest stays ordinary income

**Equal division** (`split_mode = 'equal'`) of `R` cents among the people in the order the user listed them:
- payer excluded: `n = people`, `R` = the repayable amount the user entered (default `A`), `ownShare = A - R`;
- payer included: `n = people + 1`, `R = A`, and the payer is position `n` (last);
- `base = R / n` and `rem = R % n`; positions `1..rem` get `base + 1`.

The payer, last, therefore never receives a remainder cent. Shares are stored in list order (insertion = `id` order). For example, EUR 50.00 split among 3 friends with the payer included gives 12.50 each, and the payer keeps 12.50. EUR 10.00 split among 3 without the payer gives 3.34, 3.33, 3.33.

**Custom division:** each share > 0, and `Σ <= A`. The editor shows "Jouw deel" as `A - Σ`. When the mode is `equal`, the server recomputes `EqualShares` and refuses a mismatch.

## 2. Ledger layer - `server/internal/ledger/receivables.go` (new), plus small edits

The functions use the package's conventions: viewer first, `apperr.Invalid` with a Dutch text, `apperr.ErrNotFound` for a hidden account or id, `apperr.ErrForbidden` without edit rights, and `apperr.Conflict` for state clashes. Every write runs in one `BeginTx`, and the matching re-run (§3) happens inside that same transaction.

```go
type Person struct { ID, AccountID int64; Name string; Phone, Email *string; Senders []PersonSender; Shares int }
type PersonSender struct { ID int64; IBAN string } // MaskIBAN
type PersonInput struct { Name string; Phone, Email *string }

func (s *Store) People(ctx context.Context, viewer, account int64) ([]Person, error)              // read: any member
func (s *Store) AddPerson(ctx context.Context, viewer, account int64, in PersonInput) (Person, error)
func (s *Store) UpdatePerson(ctx context.Context, viewer, account, person int64, in PersonInput) (Person, error)
func (s *Store) RemovePerson(ctx context.Context, viewer, account, person int64) error         // Conflict while shares exist
func (s *Store) ForgetSender(ctx context.Context, viewer, account, sender int64) error

type ShareInput struct { PersonID, Amount int64 }
type ReceivableInput struct { Mode string; PayerIncluded bool; Shares []ShareInput }
type Receivable struct {
    ID, TransactionID, AccountID int64; BookingDate, Counterparty string; Amount int64 // the anchor as booked
    Mode string; PayerIncluded bool
    Owed, OwnShare, OwnExpense, Linked, Paid, Forgiven, Outstanding int64
    Shares []Share; CanEdit bool
}
type Share struct {
    ID int64; Person PersonRef; Amount, Linked, Paid, Forgiven, Outstanding int64; State string
    Settlement *Settlement; Links []Link
}
type Link struct { ID, TransactionID int64; BookingDate, Counterparty string; Amount int64; Source string }
type ReceivableQuery struct { Scope string; AccountID int64; Open bool }

func (s *Store) Receivables(ctx context.Context, viewer int64, q ReceivableQuery) ([]Receivable, error)
func (s *Store) ReceivableOf(ctx context.Context, viewer, txID int64) (Receivable, error)
func (s *Store) SetReceivable(ctx context.Context, viewer, txID int64, in ReceivableInput) (Receivable, error)
func (s *Store) RemoveReceivable(ctx context.Context, viewer, txID int64) error
func (s *Store) Settle(ctx context.Context, viewer, shareID int64, kind string) (Receivable, error)    // paid | forgiven
func (s *Store) Unsettle(ctx context.Context, viewer, shareID int64) (Receivable, error)
func (s *Store) Link(ctx context.Context, viewer, incomingTx int64, parts []LinkInput) ([]Receivable, error)
func (s *Store) Unlink(ctx context.Context, viewer, linkID int64) (Receivable, error)
func (s *Store) Reject(ctx context.Context, viewer, shareID, incomingTx int64) error
func (s *Store) RepaymentCandidates(ctx context.Context, viewer, shareID int64) ([]Candidate, error)
func (s *Store) Proposals(ctx context.Context, viewer int64, scope string, account int64) ([]Proposal, error)
func EqualShares(total int64, n int) []int64 // pure, see §1
type LinkInput struct { ShareID, Amount int64 }
```

### Validation and errors (`SetReceivable`)

Read the anchor with a variant of `editable` (`categorise.go`) that also returns the account type. A hidden row is `404`; read rights only is `403`. Then refuse each of the following:

| Check | Dutch text |
|---|---|
| `status = 'pending'` | "Een voorschot kan pas als de bank de transactie boekt." |
| `amount >= 0` | "Alleen een uitgave kan een voorschot zijn." |
| The account type is not `current` (**CALL:** reports and forecast only cover current accounts) | "Kies een uitgave op een betaalrekening." |
| A split exists (README call) | "Maak eerst de splitsing ongedaan." |
| The row has links as a repayment | "Deze transactie is al een terugbetaling." |
| `Shares` is empty, or has more than 20 entries | "Kies 1 tot 20 personen." |
| A duplicate person, or a person of another account | "Kies personen van deze rekening." |
| An amount `<= 0`, or `Σ > A` | "De delen zijn samen meer dan het bedrag." |
| `Mode = equal` and the shares differ from `EqualShares` | "De verdeling klopt niet. Laad opnieuw." |

On a replace (the receivable exists):
- a share that has links or a settlement cannot be removed: "Ontkoppel eerst de terugbetaling van <naam>.";
- its amount may not drop below `linked + paid + forgiven`: "<naam> betaalde al <bedrag> terug.";
- upsert by `(receivable_id, person_id)`, delete the removed shares, keep the ids of those that stay (their links survive).

**`RemoveReceivable`:** a `409` while any link exists ("Ontkoppel eerst de terugbetalingen."); settlements and rejections go with it.

### Settle, forgive and undo

- `Settle(kind)` requires `outstanding > 0` and no settlement on the share. It inserts `amount = outstanding`.
  - **paid** is not expense and not income. It invents no bank row.
  - **forgiven** becomes own expense on the anchor's date (the delta drops by that amount).
- `Unsettle` deletes the settlement row, and the remainder reopens.
- Linking to a share that has a settlement is refused: "Maak eerst 'betaald' of 'kwijtgescholden' ongedaan." This keeps a settled share from being changed silently.

### Link and undo

`Link(incomingTx, parts)`:
- The incoming row must be:
  - booked, `amount > 0`, not split;
  - on a current account the viewer **edits**;
  - not a contribution row;
  - from a sender IBAN that is not a Saldo account IBAN;
  - on the **same account** as each target share's anchor.
- The checks for the contribution row and the Saldo IBAN are account-level: `counterparty_iban IN (SELECT iban FROM accounts)`, and on a shared account `contribution_senders`/`contributors` hold that IBAN for the account. The texts are "Een overschrijving tussen eigen rekeningen is geen terugbetaling." and "Deze betaling telt als bijdrage."
- A row on another account gets "Kies een betaling op dezelfde rekening als de uitgave." (**CALL:** same account only in 1.1. A cross-account link would show the anchor account's people to the members of the other account, and change its income because of a receivable they cannot see; that breaks "people are per account".)
- Each share must be open and unsettled, the viewer must edit its anchor's account, and the incoming date must be `>=` the anchor date.
- In the transaction:
  - `Σ existing links of the row + Σ parts <= row.amount`;
  - per share, `part <= outstanding`;
  - otherwise `409` "Dit bedrag is al gekoppeld." This is the double-allocation guard.
- An `INSERT` conflict on `(share_id, transaction_id)` adds to that link's amount: `UPDATE ... SET amount = amount + ?`, under the same checks.
- A manual link learns the sender (§3) and inserts `source = 'manual'`.

`Unlink(linkID)` deletes the link **and** inserts a rejection for that pair. Otherwise the next sync would auto-link the same cents again. The learned sender stays. `ForgetSender` is the explicit way to drop it.

`Reject` ("Nee") inserts the rejection only.

### Edits elsewhere

- **`ledger/categorise.go` `SetSplit`:** refuse on an anchor, or on a row with links: "Een voorschot of terugbetaling kan je niet splitsen."
- **`ledger/transactions.go`:**
  - `Transaction` gains `Receivable *TxReceivable` (anchor: `{owed, ownExpense, outstanding}`) and `Repayment *TxRepayment` (incoming: `{linked, people []string}`). Both are filled in one extra query per page, in the style of `splits()`. This changes the export's `transactions.csv` header; document it.
  - `uncategorisedCond` adds two exclusions: an incoming row whose links cover it fully, and an anchor with `ownExpense = 0`. Correlated `NOT EXISTS`/`SUM` subqueries are cheap here, because they run only on rows that are already uncategorised. `UncategorisedCount`, `UncategorisedSince` (the daily "te categoriseren" digest) and the Transacties filter all inherit this.
- **`ledger/undo.go` `UndoPreview`:** add `Receivables int` (anchors in the batch), plus repayment links whose row is in the batch.

## 3. Matching - `server/internal/ledger/receivable_match.go` (new)

```go
// MatchRepayments writes the automatic links of one account. It is account-level only (no viewer, no transfer_overrides),
// and idempotent: it re-reads links and rejections in tx, so running it twice adds nothing.
func MatchRepayments(ctx context.Context, tx *sql.Tx, account int64) (int, error)
// learnSender records iban -> person for account after a confirmed link; a different existing person sets person_id NULL.
func learnSender(ctx context.Context, tx *sql.Tx, account int64, iban string, person int64) error
```

### Call sites, each inside the existing write transaction before `Commit`

- `banklink/sync.go` after `ledger.StoreFetch`, for `src.account`.
- The CSV import (`ledger/imports.go`), per batch account, after its rows are inserted.
- `SetReceivable`, `Link` (after learning) and `Unsettle`, for the touched account(s).

### Eligible incoming row `t` for account `X` (account-level facts only)

- `t.account_id = X`, `status = 'booked'`, `amount > 0`, no split
- `counterparty_iban` non-empty, and not in `accounts.iban`
- not a contribution IBAN of `X`
- `amount - Σ links(t) > 0`
- `booking_date >= <anchor date>`, and within 180 days of it (**CALL:** older money is not a plausible repayment)

### Automatic link (all must hold; the README's call made exact)

1. `receivable_senders(X, iban)` exists with `person_id` NOT NULL.
2. That person has **exactly one** open, unsettled share whose anchor is on `X`, dated `<= t.booking_date`.
3. The row has **no links yet**, and `t.amount <= outstanding(share)`.
4. No rejection exists for `(share, t)`.
5. **Duplicate guard:** no other row on `X` from the same IBAN with the same amount, dated within 3 days, is already linked to that share.

A bank re-sending one payment under a new id therefore becomes a proposal, not a second link. When all hold, the whole `t.amount` is inserted with `source = 'auto'`.

### Proposals (derived on read, never stored)

`Proposals` lists pairs `(t, share)` over the viewer's **editable** accounts, with `t` eligible as above but allowing partial links, and with no rejection. The evidence must be one of:

| Evidence | Example |
|---|---|
| (a) The sender is learned for the share's person, but the auto rule failed | — |
| (b) `t.amount` equals the share's outstanding | — |
| (c) `t.amount` equals the sum of the person's open shares | combined |
| (d) A word of the person's name (at least 3 letters, case and accents folded with the existing `dutch.go` helpers) occurs in `counterparty_name` | — |

They are ranked (a) > (c) > (b) > (d), with ties going to the oldest anchor. At most 1 proposal is made per incoming row (its best target set), and at most 20 in total. The suggested link amounts are:
- for (c), oldest-first across the person's shares, up to each share's outstanding;
- otherwise `min(remaining(t), outstanding(share))`.

The sheet shows the remainder that stays income.

### Decision table

| Case | Result |
|---|---|
| Learned IBAN, one open share, amount `<=` outstanding | **auto** link of the full amount |
| Learned IBAN, amount `<` outstanding (partial) | **auto** (partial allowed by the README's call); remainder stays open |
| Learned IBAN, amount `>` outstanding (overpayment) | **proposal**: link `outstanding`; "€ x blijft inkomen" |
| Learned IBAN, two open shares of that person (two identical candidates, combined payment) | **proposal**: oldest first; the user may change the target |
| Two people's identical shares, the IBAN learned for neither | **proposal** per evidence (b) or (d), never auto |
| Shared sender IBAN (confirmed for person A, then manually for B) | `person_id` set to NULL; from then on **proposal only** |
| Missing IBAN (cash deposit, some imports) | not eligible for auto; **proposal** only via (b) or (d); manual pick always possible |
| Sender is an own Saldo account, or a contribution sender | **none**; manual link refused |
| Repayment arrived on another account than the anchor | **none** in 1.1; manual link refused (same-account CALL) |
| Duplicate sync (same booked row again) | dedupe keeps the transaction id, `UNIQUE (share_id, transaction_id)` plus the sum check means **nothing** happens |
| Same payment re-sent with a new id | duplicate guard rule 5 gives a **proposal**, not auto |
| Link undone by the user | rejection stored; never auto or proposed again for that pair |
| Pending incoming row | **none** until booked |

### Sender learning

On every **confirmed** link (a manual pick, or "Ja, koppelen") of a row with an IBAN, `learnSender` runs:
- a new IBAN gets `person`;
- the same person: no-op;
- another person: `person_id = NULL`.

Auto links never learn: the IBAN is already known.

## 4. Reports, forecast and export - every classification point

### 4a. One SQL change: `ledger/reports.go` `reportParts`

Add a materialised CTE before `parts`, and join it:

```sql
, recv_adj AS MATERIALIZED (
    SELECT tx_id, SUM(delta) AS delta FROM (
        SELECT r.transaction_id AS tx_id, SUM(s.amount) - COALESCE(SUM(st.amount) FILTER (WHERE st.kind = 'forgiven'), 0) AS delta
        FROM receivables r JOIN receivable_shares s ON s.receivable_id = r.id
        LEFT JOIN receivable_settlements st ON st.share_id = s.id GROUP BY r.transaction_id
        UNION ALL
        SELECT transaction_id, -SUM(amount) FROM receivable_links GROUP BY transaction_id
    ) GROUP BY tx_id
)
-- in parts:
--   COALESCE(sp.amount, tx.amount + COALESCE(ra.delta, 0)) AS amount
--   LEFT JOIN recv_adj ra ON ra.tx_id = tx.id
--   WHERE tx.status = 'booked' AND NOT (sp.id IS NULL AND ra.delta IS NOT NULL AND tx.amount + ra.delta = 0)
```

The zero-part exclusion matters: without it `reportBucket` would put a 0 row in `income`, and the drill-down would list fully repaid rows. The CTE takes no parameters, so argument order is unchanged everywhere `reportBase` is used. It is a join, not a correlated subquery, so `transfer_perf_test.go` must stay green.

This covers, with no further edits:

| Consumer | Path |
|---|---|
| `GET /api/reports/months` | `ReportMonths`, `reportRows` |
| `ReportRange`, `GET /api/reports/receipt` (`receipt.Build`, totals only) | `reportRows` |
| `GET /api/reports/budgets` (`server/reports_budgets.go`) and `planning/budget_reference.go` (Overzicht references, budget averages) | `ReportMonths` |
| `GET /api/reports/balances` (`reports_balances.go`): its income/expense parts | `ReportMonths` (balances themselves are snapshots plus full amounts) |
| Overzicht drill-down / Transacties `?categorie=` | `reportDrillDown`, which uses `parts` |
| Week/month overview notifications (`notify/overview.go`, through `receipt.Build`) | `ReportRange` |
| Start spending (web), Overzicht sheets (web) | the report API |

### 4b. Forecast - `planning/forecast_load.go` and `forecast_project.go`

- `fcQueryRows` gains a last column, `COALESCE(ra.delta, 0)`, from the same `recv_adj` expression restricted to `t.account_id = ?`. Name it `fcRecvAdj`; it is account-level, so it is allowed under `TestForecastLoaderReadsNoUserData`. Add it to `forecastQueries`.
- `FactPart` gains `Receivable bool`.
- In `loadRows`, for a non-split row with `delta != 0`:
  - the category part becomes `amount + delta`, dropped when 0;
  - append `FactPart{Amount: -delta, Receivable: true}` (Category 0, not Variable, not Saving).
  
  The parts still sum to `r.Amount`.
- In `Project`'s month chain (the `switch` near line 646), add a new first case: `case p.Receivable: mo.Out -= p.Amount`.
  - The advanced cash counts as money out.
  - A linked repayment lowers `Out`; it is never `Income`.
  - `Start + Income - Out - Saved == End` holds.
- Rule 7 (variable spending) already skips non-Variable parts. So the average now sees only own expense, and a repayment categorised in an expense category no longer lowers spending.
- `planning/suggest.go` `SuggestCategories` skips `p.Receivable`.
- Nothing projects expected repayments. Outstanding money therefore never raises the forecast before receipt.

### 4c. Places checked and deliberately unchanged

| Place | Why unchanged |
|---|---|
| `planning/history.go` `bookedAmounts`, `BalanceOn`, `PastBalances`, account balances | cash on full `r.Amount` (principle 1) |
| `planning/detect_load.go` (recurring detection) | a friend's repayment rarely forms a monthly series, and the user can ignore a suggestion (**CALL:** no change) |
| `ledger/contributions.go` `AccountContributions`, `notify/contrib.go` | contribution rows cannot be linked (§2), so no cent is counted twice |
| `categorise/*` (rules, suggestions) and `ledger/suggestions.go` | categories of the bank row are unchanged; the delta is category-agnostic |
| `notify/planning.go` warnings | go through `Forecast`, so they get 4b automatically |
| `ledger/duplicates.go` | compares raw rows |

### 4d. Export - `server/internal/server/export.go`

- Add `"receivables"` to `exportParts`, after `budgets`. It writes three arrays:
  - `receivablePeople`: `People` per visible account; phone and e-mail are included (the viewer's own data); sender IBANs are masked.
  - `receivables`: `Receivables(ctx, viewer, {Scope: "alles"})` with the derived figures. The CSV keeps nested `shares` as one JSON cell, like `splits`.
  - `receivableLinks`: flat; one row per link with share, person, incoming transaction id, amount, source and date.
- Update `docs/api.md` "Export": the parts list, the arrays, and the new `receivable`/`repayment` columns of `transactions.csv`.
- `TestExportIsPerViewer` (privacy suite) gains the new part.

## 5. HTTP API - `server/internal/server/receivables.go` (new), registered in `server.go`

The routes keep the conventions of the existing handlers: JSON content type, 64 KiB, unknown fields refused ("De gegevens kloppen niet."), and the cross-origin refusal. Amounts are in cents.

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/accounts/{id}/receivable-people` | — | `{ "people": [{ "id", "name", "phone", "email", "shares", "senders": [{ "id", "iban": "BE•• •••• •••• 1234" }] }] }` |
| `POST /api/accounts/{id}/receivable-people` | `{ "name", "phone"?, "email"? }` | `201` with the person |
| `PATCH /api/accounts/{id}/receivable-people/{personId}` | same, partial | the person |
| `DELETE /api/accounts/{id}/receivable-people/{personId}` | — | `204`; `409` "<naam> heeft nog een voorschot." |
| `DELETE /api/accounts/{id}/receivable-people/{personId}/senders/{senderId}` | — | `204` |
| `GET /api/receivables?scope=&account=&state=open\|all` | — | `{ "receivables": [Receivable], "proposals": [Proposal], "totals": { "outstanding", "owed", "linked" } }` |
| `GET /api/transactions/{id}/receivable` | — | `Receivable`, or `404` |
| `PUT /api/transactions/{id}/receivable` | `{ "mode": "equal"\|"custom", "payerIncluded": bool, "shares": [{ "personId", "amount" }] }` | `Receivable` |
| `DELETE /api/transactions/{id}/receivable` | — | `204` / `409` |
| `PUT /api/receivable-shares/{id}/settlement` | `{ "kind": "paid"\|"forgiven" }` | `Receivable` |
| `DELETE /api/receivable-shares/{id}/settlement` | — | `Receivable` |
| `GET /api/receivable-shares/{id}/candidates` | — | `{ "items": [{ "transactionId", "accountId", "bookingDate", "counterparty", "amount", "remaining" }] }`: the 30 newest eligible incoming rows of the anchor's account |
| `POST /api/receivable-links` | `{ "transactionId", "links": [{ "shareId", "amount" }] }` | `{ "receivables": [Receivable] }` |
| `DELETE /api/receivable-links/{id}` | — | `Receivable` |
| `POST /api/receivable-rejections` | `{ "transactionId", "shareId" }` | `204` |

The JSON shapes:
- `Receivable`: `{ "id", "transactionId", "accountId", "bookingDate", "counterparty", "amount", "mode", "payerIncluded", "owed", "ownShare", "ownExpense", "linked", "paid", "forgiven", "outstanding", "canEdit", "shares": [{ "id", "person": { "id", "name" }, "amount", "linked", "paid", "forgiven", "outstanding", "state": "open"|"repaid"|"paid"|"forgiven", "links": [{ "id", "transactionId", "bookingDate", "counterparty", "amount", "source": "auto"|"manual" }] }] }`
- `Proposal`: `{ "transactionId", "accountId", "bookingDate", "counterparty", "amount", "remaining", "evidence": "sender"|"combined"|"amount"|"name", "links": [{ "shareId", "receivableId", "person": {...}, "amount" }], "rest" }`, where `rest` is what stays income.
- `GET /api/transactions` rows gain `"receivable": { "owed", "ownExpense", "outstanding" } | null` and `"repayment": { "linked", "people": ["Anna"] } | null`.
- `GET`/`PUT /api/notifications` gain `"receivableReminder": { "day": 1-7, "time": "HH:MM" }`. The time must be a quarter hour (the scheduler runs every 15 minutes): "Kies een tijdstip per kwartier." Day outside 1-7: "Kies een dag van de week." These validate in `notify.UpdateSettings` with the rest, all or nothing.

Errors are the usual set: `400 invalid` with the texts of §2, `401`, `403 forbidden` (read rights, or a cross-origin request), `404 not_found` (hidden or unknown), `409 conflict`, `413`, `415`.

**`docs/api.md`:**
- Add a new section `## Receivables (1.1)` before `## Reports`. It holds the routes, shapes, the derivation formulas of §1, the matching rules and decision table of §3, and the note that sender IBANs are never returned in full.
- Update `GET /api/transactions` (new fields), `Notifications` ("all twelve", type `receivables`, the reminder fields), `Undo` (`receivables` count) and `Export`.

## 6. Weekly reminder - `server/internal/notify/receivables.go` (new)

- **Type:** `TypeReceivables = "receivables"` in `types.go`, in group `transacties` after `cat`.
  - Name "Openstaande vorderingen".
  - Subline "Elke week op de dag en het uur die je kiest, zolang er geld openstaat".
  - Dot `--green`, push on, e-mail off (as `cat`).
  - Update the pins in `types_test.go` and the docs' "eleven".
- **Trigger:** registered in `triggers()` after `digest`: `{"receivables", s.baselineReceivables, s.Receivables}`. The baseline is a no-op apart from the marker; no receivable exists before 0026.
- **Recipients:** the users who hold `account_access.permission = 'edit'` on a current account with at least one open share. The query uses the derivation of §1, through a ledger helper:

  ```go
  func (s *Store) OpenReceivablesFor(ctx context.Context, user int64) ([]Receivable, error)
  ```

  This is `Receivables` restricted to accounts the user edits, with open shares only. Read-only members get nothing.
- **Due:** this follows the `ovKind.latest(now)` pattern of `notify/overview.go`. For each recipient, `due` = the **latest** moment `day` at `time` (Brussels) at or before `now`, which may fall in last week. `monday` = the Monday of that due's week.
  - `Expires = due + EventExpiry`. A due late on Sunday (inside quiet hours, `[22:00, 07:00)`) or a restart is therefore still delivered on Monday morning, and is never lost.
  - The quiet-hours hold of `Deliver` applies to push as for every type. A held push is sent by a later run with the then-current figures.
  - **Skip:** once both channel rows (sent or suppressed) exist for the user and key, the trigger skips that user. It uses the count check of `Digest`, so it does not rebuild the mail every 15 minutes for the rest of the week.
- **Dedupe:** `Key = "receivables:" + monday`, so one log row per user, channel and week.
  - It is not sent twice in a week, even if the user moves the time later.
  - It repeats next week, because the key is new.
  - It stops when settled: with no open shares at evaluation, no message is built.
  - `Account = 0`. The trigger itself re-checks edit permission right before building, because `Deliver` checks access, not edit.
- **Push (privacy as 0.9.2: count and total, never friends' names on the lock screen):**
  - `DetailFull`: title "Nog € 65,00 open", body "Bij 3 personen · tik om te bekijken"
  - `DetailGeneric`: title "Openstaande vorderingen", body `Line`
  - Tag `receivables`, URL `/vorderingen`
  - Add the case to `text.go` `Payload`, with a `Text.Count` and `Text.Amount`.
- **E-mail:** subject "Nog € 65,00 open bij 3 personen". The body lists one line per person ("Anna · € 20,00 · Restaurant De Gans, 2 december"), grouped per account when there is more than one, plus a button "Open Vorderingen".
  - It is built like `digestMessage`, through the existing `mail` templates.
  - Footer: "Saldo stuurt zelf niets naar deze personen."
- **Settings:** `notify.Settings` gains `ReminderDay int` and `ReminderTime string`; `LoadSettings` and `UpdateSettings` read and write the two `users` columns. Channels stay the per-type chips in Meldingen.

## 7. Web (`web/src`, Dutch texts, phone and desktop)

### Shared pieces

- **`lib/types.ts`:** `Receivable`, `ReceivableShare`, `ReceivableLink`, `ReceivablePerson`, `RepaymentProposal`, `RepaymentCandidate`, and the `Transaction.receivable`/`repayment` fields.
- **`lib/api.ts`:** one client function per route of §5, named after the existing style: `receivables`, `receivableOf`, `saveReceivable`, `removeReceivable`, `settleShare`, `unsettleShare`, `linkRepayment`, `unlinkRepayment`, `rejectProposal`, `repaymentCandidates`, `receivablePeople`, `addReceivablePerson`, `updateReceivablePerson`, `removeReceivablePerson`, `forgetReceivableSender`.
- **`lib/receivables.ts`** (pure, no React): `equalShares(totalCents, n)` (the same rule as `EqualShares`), `divisionPreview(...)` → rows plus `+1 ct` markers, `ownShare`, `byPerson(receivables)` (the per-person view), `progress(r)`, `stateLabel`.

### Screen "Vorderingen" - `pages/Vorderingen.tsx` + `Vorderingen.css`

Route `vorderingen` in `App.tsx`, inside `Shell`. In `app/nav.ts`, `ScreenId` `'vorderingen'` gets icon `people`, `side: 'main'` (desktop sidebar, after Planning) and `tabParent: 'meer'`. It is not in the phone tab bar. A `Meer.tsx` row reads "Vorderingen", with sub "Nog € 65 open bij 3 personen" or "Geld voorgeschoten aan anderen".

- **Header:** `useTitle('Vorderingen')`, `ScopeSwitch`, and a "Personen" button that opens the people sheet.
- **Summary card:**
  - "Nog open" with the total.
  - A bar with `role="progressbar"` (`aria-valuenow` = linked + paid, `aria-valuemax` = owed, `aria-valuetext` "€ 15 van € 80 terug").
  - The line "€ 15,00 van € 80,00 terugbetaald".
- **Proposals** (when present) under "Mogelijke terugbetalingen". Each card is a `role="group"`:
  - "Anna stuurde € 15,00 op 4 december"
  - the target "voor Restaurant De Gans" and, when relevant, "€ 5,00 blijft inkomen"
  - buttons "Ja, koppelen" / "Nee", plus "Ander voorschot…" (opens the candidate targets)
  - After "Ja", a toast "Gekoppeld" with "Ongedaan maken" (calls `unlinkRepayment`).
- **Controls:** a `SegmentedControl`, "Per uitgave" | "Per persoon", and filter chips "Open" | "Alles" (default Open, kept in `?weergave=` and `?filter=`).
- **Per uitgave row:** avatar of the counterparty (reuse `Avatar`), counterparty, date, "€ 40,00 voorgeschoten · € 25,00 open", a thin progress bar, and the state chip "Terugbetaald" / "Kwijtgescholden" when closed.
- **Per persoon row:** name, "€ 25,00 open · 2 uitgaven". Tapping it filters the list to that person, under a chip "Anna ✕".
- **Empty state** (`EmptyState`):
  - title "Nog geen vorderingen"
  - text "Open een uitgave in Transacties en kies 'Geld voorgeschoten' om bij te houden wie je nog iets terug moet betalen."
  - Open filter, all settled: "Alles is terugbetaald".
- **Loading, errors and offline:** `SkelList`, `ErrorState` with retry, and `OfflineHint` on every action. Actions use `aria-disabled` while offline (the existing pattern).

### Detail sheet (`Sheet` on phone; `variant="panel"` on desktop, as Transacties)

- **Header:** counterparty and date, with the amount "€ 50,00 betaald".
- **Lines:**
  - "Jouw deel € 10,00 · telt als uitgave"
  - when there are forgiven shares: "Kwijtgescholden € 5,00 · telt ook als uitgave op 2 december"
- **Per share:** name, amount, the state chip "Open € 15,00" / "Terugbetaald" / "Betaald (contant)" / "Kwijtgescholden". The linked payments are listed as "€ 10,00 · 4 dec · automatisch gekoppeld", with "Ontkoppelen". The actions (editors only):
  - "Koppel een betaling" opens a `ResponsivePicker` over `repaymentCandidates`, followed by an amount confirm.
  - "Markeer als betaald": confirm sheet "Er komt geen banktransactie bij. Het openstaande bedrag van € 15,00 telt niet als uitgave."
  - "Kwijtschelden": confirm "€ 15,00 telt dan als jouw uitgave op 2 december. Eerdere maanden en gemiddelden passen zich aan."
  - "Ongedaan maken" on a settled share.
- **Footer:** "Voorschot aanpassen" (opens `AdvanceEditor`), "Voorschot verwijderen" (only without links), and "Bekijk transactie" (`/transacties?…` deep link).
- **Read-only members** see everything without the buttons, plus the `chip--readonly` "Alleen lezen".

### People sheet - `components/ReceivablePeopleSheet.tsx`

- The account is fixed: the selected account, or a `Select` of the editable current accounts.
- It lists the people. Edit uses a name field, "Telefoon (optioneel)" and "E-mail (optioneel)".
- "Bekende rekeningen" shows masked IBANs, each with "Vergeten".
- "Persoon verwijderen" is disabled with the hint "Heeft nog een voorschot" while shares exist.
- Text: "Deze personen zijn enkel zichtbaar voor wie toegang heeft tot <rekening>. Saldo stuurt hen niets."

### Entry from `pages/TransactieDetail.tsx`

- **Button "Geld voorgeschoten"** (`data-key="advance"`). It shows when the row is outgoing, on a current account, `acc.permission === 'edit'`, not split, and has no `t.receivable`.
  - Pending: shown with `aria-disabled` and the help "Een voorschot kan pas als de bank de transactie boekt.", the same pattern as `PENDING_SPLIT`.
  - Split: the help "Maak eerst de splitsing ongedaan."
- **Anchor note:** an anchor shows a `tx-note` with "€ 40,00 voorgeschoten · € 25,00 open · jouw deel € 10,00" and a link "Bekijk in Vorderingen" to `/vorderingen?uitgave=<id>`. The Splitsen button is hidden there.
- **Repayment note:** a repayment row shows "Terugbetaling van Anna · € 15,00 · telt niet als inkomen".
- **`components/AdvanceEditor.tsx`** (new; `Sheet`, a panel on desktop):
  - People chips with a checkbox list of the account's people, plus "Persoon toevoegen" (inline name field; phone and e-mail can be added later in Personen).
  - `SegmentedControl` "Gelijk verdelen" | "Zelf invullen".
  - Equal: a `Switch` "Ik betaal ook een deel", and `AmountInput` "Voorgeschoten bedrag" (default the full amount, hidden when the switch is on).
  - Custom: an `AmountInput` per person, with "Nog te verdelen € x" (it turns `--neg` when over).
  - Preview list: "Anna € 3,34 (+1 ct)", "Bram € 3,33", …, and the line "Jouw deel € 0,00 · telt als uitgave".
  - "Opslaan" (`AsyncButton`). Server errors go to `FormError`, with the texts of §2. Save is disabled when nobody is chosen or the sum is too high.
  - Focus: the first field on open, and back to the opening button on close (the existing `Sheet` behaviour).
- **Lists:** `pages/Transacties.tsx` rows show a small chip "Voorschot" or "Terugbetaling" next to the category line. `pages/OverzichtSheet.tsx` transaction rows show a muted "Eigen deel € 10,00" under the full amount when `t.receivable`, so the drill-down total and the rows reconcile.

### Instellingen - `pages/Instellingen.tsx`

- Add a section `{ id: 'vorderingen', group: 'jij', title: 'Vorderingen', icon: 'people', intro: 'Wanneer Saldo je herinnert aan geld dat nog openstaat.' }`.
- Content:
  - `Select` "Dag" (maandag…zondag) and `Select` "Tijdstip" (00:00…23:45, per kwartier). Each saves on change through `saveNotifications({ receivableReminder })`, with the existing save pill.
  - Help text: "Saldo stuurt je elke week één overzicht zolang iemand je nog iets moet terugbetalen. Of dat via push of e-mail komt, kies je in Meldingen." with a link to `/meldingen`.
- Meldingen needs no code change: the new type arrives in `GET /api/notifications` `types`.

### Accessibility and layout

- Every amount uses `eur()` and the `mono` class; colours use the existing tokens.
- The progress bars carry text equivalents.
- The chips are buttons with `aria-pressed`, and the segmented control is the `ui/SegmentedControl` (React Aria).
- Lists are `ul` with real buttons. Sheets have `labelledBy`.
- On desktop, Vorderingen uses the Transacties two-column layout (list plus panel). On phone it is a single column with sheets.
- Lazy loading is not needed: the page uses the light components only.

## 8. Phases

Sizes: S (at most half a day for an agent), M (about 1 day), L (about 2 days). Each phase leaves the tree compiling, with its own light tests green (`go test ./internal/<pkg>/...` or `npx vitest run <files>`). The **one full test run** (`go test ./...`, `npm run build`, `npx vitest run`) happens only in 1.1-11.

### Order

```
1.1-1 ─┬─► 1.1-2 ─┬─► 1.1-3 (matching) ─┐
       │          └─► 1.1-6 (reminder) ─┼─► 1.1-5 (HTTP+docs+export) ─► 1.1-8, 1.1-9, 1.1-10 ─► 1.1-11
       ├─► 1.1-4 (reports/forecast) ────┘
       └─► 1.1-7 (web lib) ─────────────────────────────────────────► (feeds 1.1-8, 1.1-9, 1.1-10)
```

1.1-4 needs only 1.1-1: its tests insert receivable rows with direct SQL. 1.1-7 needs only 1.1-1, because the API contract is fixed in §5. 1.1-8 takes `AdvanceEditor` from 1.1-9 for its "Voorschot aanpassen" button: build 1.1-9 first, or wire that button as the last step of 1.1-8.

| ID | Size | Content | Files | Acceptance | Review |
|---|---|---|---|---|---|
| **1.1-1** | S | Migration 0026 exactly as §1 | `server/internal/db/migrations/0026_receivables.sql`, `server/internal/db/receivables_migration_test.go` (copy of `budget_extra_migration_test.go`) | Pre-0026 DB migrates; `applied == [26]`; one `before-0026` backup; existing rows untouched; CHECK/UNIQUE refuse a 0 share, a duplicate link pair, a second settlement and a bad reminder time; deleting a person with a share fails; deleting the account cascades everything; `TestMigrationsApplyToEmptyDatabaseAndAreIdempotent` green | — |
| **1.1-2** | L | Ledger core: people CRUD, `SetReceivable`/`RemoveReceivable`, derivation (`Receivables`, `ReceivableOf`, `OpenReceivablesFor`), `Settle`/`Unsettle`, `Link`/`Unlink`/`Reject`, `RepaymentCandidates`, `EqualShares`, the `SetSplit` guard, `Transaction.Receivable`/`Repayment`, `uncategorisedCond` exclusions, `UndoPreview.Receivables` | `ledger/receivables.go` (new), `ledger/categorise.go`, `ledger/transactions.go`, `ledger/undo.go`, `ledger/receivables_test.go` (new) | Table-driven tests: `EqualShares` (50,00/3+payer; 10,00/3; 1 ct/2); derivation for the README case (pay 50, owe 40, link 15, link 25 → outstanding 0, ownExpense 10); forgive 15 of 25 → ownExpense 25; paid → ownExpense unchanged; double `Link` of the same cents → 409; read member → 403; pending, split and incoming anchors refused; unlink stores a rejection | **Opus** |
| **1.1-3** | M | `MatchRepayments`, `learnSender`, `Proposals`, call sites in `banklink/sync.go`, `ledger/imports.go` and the 1.1-2 writes | `ledger/receivable_match.go` (new), `banklink/sync.go`, `ledger/imports.go`, `ledger/receivable_match_test.go` (new) | One table-driven test over the §3 decision table (each row a case, using fake IBANs `BE00 0000 …` built from `NormalizeIBAN` test helpers), plus: running `MatchRepayments` twice adds 0; a re-synced identical fetch adds 0 links (via an existing `banklink` fake-provider test pattern) | **Opus** |
| **1.1-4** | M | `recv_adj` in `reportParts` with the zero-part exclusion; forecast `fcRecvAdj`, `FactPart.Receivable`, `loadRows` split, month-chain case, `SuggestCategories` skip | `ledger/reports.go`, `planning/forecast_load.go`, `planning/forecast_project.go`, `planning/suggest.go`, tests in `ledger/reports_receivables_test.go` and `planning/forecast_test.go` | Report tests insert receivable rows with direct SQL, so they do not wait for 1.1-2: the month of the anchor shows expense 10 (not 50); the repayment month shows income 0 (not 15); forgiving restates the anchor month; the drill-down `income-none` does not list a fully linked row; the category drill-down lists the anchor when `ownExpense > 0`, and does **not** list a fully advanced anchor (own share 0, nothing forgiven), by design of the zero-part rule; `ReportRange` equals `ReportMonths`; the forecast keeps `Start+Income-Out-Saved==End`, its variable average uses 10, and the balance line is unchanged; `transfer_perf_test` still passes | **Opus** |
| **1.1-5** | M | HTTP handlers and routes of §5; `docs/api.md` sections; export part `receivables`; privacy suite entry | `server/receivables.go` (new), `server/server.go`, `server/export.go`, `server/receivables_test.go` (new), `server/privacy_test.go`, `docs/api.md` | One handler test per route group (200, 400 Dutch text, 403 read member, 404 other user's account); export JSON contains the three arrays and masked IBANs; `TestExportIsPerViewer` green | — |
| **1.1-6** | M | Reminder: type, trigger, settings fields, push/mail text | `notify/types.go`, `notify/types_test.go`, `notify/receivables.go` (new), `notify/notify.go` (`triggers`), `notify/settings.go`, `notify/text.go`, `server/notifications.go` (JSON fields), `notify/receivables_test.go` (new), `docs/api.md` Notifications | With the harness in `harness_test.go`: due on the chosen day and time, not before; once per week across 4 runs; again the next week; nothing when all is settled; a read-only member gets nothing; an expired catch-up after Sunday is dropped; push text has no person names | — |
| **1.1-7** | S | Web types, API client, `lib/receivables.ts` | `web/src/lib/types.ts`, `lib/api.ts`, `lib/receivables.ts`, `lib/receivables.test.ts` | `equalShares` matches the Go cases; `byPerson` groups; `divisionPreview` marks +1 ct | — |
| **1.1-8** | L | Vorderingen page, detail sheet, proposals, people sheet, nav and Meer row | `pages/Vorderingen.tsx`/`.css` (new), `components/ReceivablePeopleSheet.tsx` (new), `App.tsx`, `app/nav.ts`, `pages/Meer.tsx`, `pages/Vorderingen.test.tsx` (new) | Two tests: list with Open/Alles and Per persoon on a mocked API; "Ja, koppelen" calls `linkRepayment` and "Nee" calls `rejectProposal`; read-only shows no actions | — |
| **1.1-9** | M | TransactieDetail entry, `AdvanceEditor`, anchor/repayment notes, Transacties chip, OverzichtSheet "Eigen deel" | `components/AdvanceEditor.tsx` (new), `pages/TransactieDetail.tsx`, `pages/Transacties.tsx`, `pages/OverzichtSheet.tsx`, `components/AdvanceEditor.test.tsx` (new), one case in `TransactieDetail.test.tsx` | Editor test: equal 10,00 over 3 shows 3,34/3,33/3,33 and "Jouw deel" (switch off, amount 10,00 of 12,00 → 2,00); custom over-sum blocks Opslaan; pending row shows the disabled button with help | — |
| **1.1-10** | S | Instellingen "Vorderingen" section | `pages/Instellingen.tsx`, `Instellingen.css`, one case in `Instellingen.test.tsx` | Changing the day sends `{ receivableReminder: { day, time } }`; shows the saved state | — |
| **1.1-11** | M | Demo data, local test notes, the one full run, final review | `server/internal/demo/demo.go` (fake people "Anna", "Bram", "Chris", one receivable with a partial auto link, one proposal), `docs/local-testing.md` (a short "Vorderingen" check list), `plan/v1.1-receivables-and-planning/README.md` status line | `go test ./...`, `npm run build`, `npx vitest run` all green; a fake-data browser check of the README acceptance cases at phone and desktop width | **Opus** over the whole diff (money paths: 1.1-2/3/4) |

**Sequential:** 1.1-1 first. Then 1.1-2, 1.1-4 and 1.1-7 run **in parallel**. After 1.1-2, 1.1-3 and 1.1-6 run in parallel. Each touches different files; the only shared file is `docs/api.md`, and 1.1-5 and 1.1-6 append separate sections to it, so 1.1-6 should merge after 1.1-5 or rebase. 1.1-7 runs in parallel with all the server work. 1.1-8, 1.1-9 and 1.1-10 run in parallel once 1.1-5 is merged (for real API calls in the browser check), except for the `AdvanceEditor` hand-off noted above.

### Acceptance cases (from the README) and where they are proven

| Case | Phase |
|---|---|
| Partial and full advance, payer included or excluded, equal and unequal division, indivisible cents | 1.1-2, 1.1-7, 1.1-9 |
| Several people without contact data, multiple accounts, personal/shared/read-only | 1.1-2, 1.1-5, 1.1-8 |
| Partial repayment, two identical candidates, unknown sender, duplicate sync, reversed link, cents already allocated | 1.1-3 (decision-table test), 1.1-2 |
| No forecast cash before receipt; repayment never income | 1.1-4 |
| Weekly reminder repeats in a new week, never twice in a week, stops when settled | 1.1-6 |
| Category lifecycle and consistent forecast, report and export figures | 1.1-4, 1.1-5, 1.1-11 |
| Migration and backup | 1.1-1 |
| No real contacts in fixtures | all (see §9) |

## 9. Risks, open questions, fixtures

### Risks

- **Report SQL is the one money path.** A wrong sign in `recv_adj` silently misstates every screen. Mitigations: the 1.1-4 tests compare against the README's table, `ReportRange` must equal `ReportMonths`, and an Opus review.
- **Performance of `reportBase`.** The extra materialised CTE is small (one row per receivable or link), but `transfer_perf_test.go` must be run in 1.1-4, not only at the end.
- **Shared-account editors.** Two editors may link at the same moment. SQLite serialises writers, and the in-transaction sum check plus `UNIQUE` keep this safe. The loser gets "Dit bedrag is al gekoppeld."
- **Export header change.** New `transactions.csv` columns can break a user's spreadsheet macros. They are documented in the docs and the changelog.
- **Automatic links can be wrong despite the rules** (for example a friend's IBAN used by a partner). Every link shows "automatisch gekoppeld" with "Ontkoppelen", and undoing it is permanent for that pair.

### Open questions for the user (product only)

1. Should "Markeer als betaald" also accept a **partial** cash amount, or always settle the full remainder? (**CALL:** the remainder only, per the README call; a partial cash amount would need a free amount and is easy to add later.)
2. Should the weekly reminder include receivables created **this week**, or only those at least 7 days old? (**CALL:** every open share; the user can ignore a fresh one.)
3. May the reminder push name the people on the lock screen? (**CALL:** no, only count and total, as the 0.9.2 privacy rule for amounts.)

### Fixtures and demo data

- Use only invented names (Anna, Bram, Chris, Dirk) and IBANs that cannot belong to anyone. Build them from a zero bank code that never validates as a real account, such as `BE00 0000 0000 0000`-style values in tests, and the existing fake-provider IBANs in demo.
- No phone numbers or e-mail addresses other than `@example.com` / `+32 000 00 00 00`.
- Never copy anything from the design export (`Saldo - ontwerp.html`): its demo recipient, IBAN or QR may be personal and stays out of the repository.
- Demo mode (`internal/demo`) gets one partially repaid receivable and one proposal, so the screen can be shown without a bank.

### All CALLs in this plan

- Reminder settings per user in `users`, default Monday 09:00, quarter-hour steps; due = the latest chosen moment, expiry 3 days later.
- No `account_id` on `receivables`; the account comes from the anchor.
- Anchors only on current accounts.
- Links (manual, automatic and proposals) only within the anchor's own account.
- Contribution rows and own-account transfers cannot be repayments.
- Auto window of 180 days after the anchor.
- Undoing a link stores a rejection; senders are kept until forgotten.
- A shared IBAN is marked ambiguous, not refused.
- Remainder cents go to the people in list order, never to the payer.
- Recurring detection is unchanged.
- Push without names.
- Settle always takes the full remainder.
- Fully linked repayments and anchors with no own expense leave the "te categoriseren" count.

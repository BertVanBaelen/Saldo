# Saldo 1.4.4: an AI suggestion per unknown receipt line (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the review of a till receipt gets one button that asks Home AI for a category per line the learned list does not know, and a small button to ask again.

**Architecture:** one route per line, `POST /api/transactions/{id}/receipt/items/{itemId}/ai`, over a ledger pair (`ReceiptAIUnit`, `SaveReceiptItemAI`) and `ai.Service.Pick`, the half of 1.4.3's `Ask` that does not store. The answer lives in two new columns of `receipt_items`, apart from the category. The web asks the lines one after another and merges each answer into the view on screen.

**Tech Stack:** Go (std `net/http`, SQLite), React + TypeScript (Vite, Vitest, Testing Library).

**Spec:** `docs/superpowers/specs/2026-12-24-saldo-1-4-4-ai-receipt-lines-design.md`

**Depends on:** 1.4.3 built and merged, with Part A below. Branch `v1.4.4-ai-receipt-lines`, cut from `v1.4.3-ask-ai` on 24 December (the owner asked to start both; merge 1.4.3 first). For the same reason the build starts before the trial of Task 1; the trial was to decide whether this version is released as it is, but on 30 December the owner chose to release without it.

## Global Constraints

- Version **1.4.4**, set only in Task 6 (four files + `## 1.4.4` in `saldo/CHANGELOG.md`, which says: migration 0031 adds two empty columns, no option changes, no contract change).
- Contract v1 with Home AI is untouched: `ai.Classifier` and `ai.Req` do not change; the golden files in `server/internal/ai/testdata/contract/v1` stay byte for byte.
- Sent per line: `ai.Mask` of the words of the merchant that the bank's name for the payment has too (changed after the two reviews), `ai.Mask(text)`, direction `out`, the live expense categories. Never an amount, discount, quantity, date, file name or the PDF.
- Nothing is asked without a tap. An AI answer never sets `category_id`, never unblocks "Toepassen" and is never learned until the user confirms it.
- Errors and logs hold fixed phrases only: never a merchant, line, secret, host or the add-on's text.
- Dutch copy, exactly: "Vraag AI voor 1 regel", "Vraag AI voor 7 regels", "AI denkt na… 3 van 7", "De winkelnaam en de tekst van deze regels gaan naar {dienst}. Bedragen niet.", "De winkelnaam en de tekst van deze regels blijven op je eigen netwerk.", "Voorstel van AI: {pad}", "Gebruik voorstel", "AI vond geen voorstel.", "AI stelt hetzelfde voor.".
- Tests use invented names; no secret-looking constants (gitleaks reads the history).
- Brief tests per task; the full gates run once, in Task 6. Review points: after Task 3 (server), after Task 5 (web, whole branch).

## Review Focus

1. A receipt that is uploaded or opened, and nothing is tapped: no question leaves Saldo. (Task 5)
2. The daily limit is reached halfway: the answers that came stay, the message shows, the button counts what is left. (Task 5)
3. The user picks a category while the round runs: a late AI answer does not undo the pick, and the picked line is not asked any more. (Tasks 4, 5)
4. The suggested category is archived or deleted afterwards: no offer with a dead category; the line can be asked again. (Task 2)
5. The sheet closes, or the receipt is applied or removed, during a round: no further questions and no error message. (Task 5)

---

## Part A: change to the 1.4.3 plan (do this first, on branch `v1.4.3-ask-ai`)

Edit `docs/superpowers/plans/2026-12-22-saldo-1-4-3-ask-ai.md` and its spec on that branch before building it; commit `docs: an AI icon button in the suggestion line of 1.4.3`. Then build that plan as it stands.

- [ ] **Task 1 (ledger).** `AIState` gets `CategoryID *int64` with `json:"categoryId"`: the stored category for `"answer"`, nil for `"none"` and `"unasked"`. `TestAIStateOf` asserts it for all three.
- [ ] **Task 3 (routes).** Both routes answer the third field; the expected bodies of `TestTransactionAIState` and `TestAskAI` hold it. The mapping of `Ask`'s error is a method of its own, `func (s *Server) aiAskFailed(w http.ResponseWriter, r *http.Request, err error)` in `ai.go`, because 1.4.4 uses it too.
- [ ] **Task 4 (web data).** `AIState` gets `categoryId: number | null`; the helper defaults get `categoryId: null`.
- [ ] **Task 5 (detail).** With a suggestion on the row whose `source` is not `ai`, the button sits inside `.tx-offer`, before "Gebruik voorstel": `<Icon name="sync" size={16} stroke={2.2} />` and the text "AI", `data-key="ask-ai"`, accessible name "Vraag AI" while `unasked`, else "Vraag AI opnieuw", "AI denkt na…" while busy (icon with class `spin`). Under the offer line: nothing while `unasked`; "AI stelt hetzelfde voor ({dag})." when `state` is `answer` and `categoryId` equals the offer's; otherwise the spec table's line without its button. Without any suggestion on the row the block of the plan is unchanged. The offer line wraps at 375 px: text first, both buttons on the next line, each at least 44 px high.
- [ ] **Task 5 tests, added:** `asks AI from the suggestion line`: a frequency offer shows "Voorstel: …", a button "Vraag AI" and no "AI heeft dit nog niet bekeken."; `says so when AI agrees`: after a tap that answers the same category, "AI stelt hetzelfde voor" is on screen and "Gebruik voorstel" still works; `an AI offer has no ask button`.

---

### Task 1: the trial (no repository change)

**Files:** a script in the scratchpad, not committed.

- [ ] **Step 1:** The owner runs `.superpowers/sdd/2026-12-24-saldo-1-4-4-ai-receipt-lines/proef-kassabon.ps1` in the terminal (written and tried against a fake model on 24 December; git ignores it). It asks the provider, the model and the key (typed by the owner, hidden), starts Home AI on 127.0.0.1 with a temporary options file, does steps 2 and 3, writes `proef-resultaat.txt` beside itself and deletes the temporary files.
- [ ] **Step 2:** Send the 20 invented lines below one by one to `POST /v1/choose`: `counterparty` the shop, `communication` the line, `direction` "out". The `options` are an invented tree, because the default tree has one grocery category and would prove nothing: Voeding > Brood, Zuivel, Vlees en vis, Groenten en fruit, Droge voeding, Snoep en koek; Dranken > Bier en wijn, Water en frisdrank; Huishouden > Schoonmaak, Papier; Kinderen > Luiers; Huisdieren; Gezondheid > Apotheek, Verzorging; Doe-het-zelf > Verlichting, Verf en gereedschap; Wonen > Energie, Huur; Vervoer > Brandstof; Vrije tijd > Uitgaan; Overig.

| Shop | Line (right main category) |
|---|---|
| OKAY VOORBEELDDORP | BONI volkorenbrood 800g, EVERYDAY melk halfvol 1L, BONI bacon 125g, LOTUS koekjes met stukjes, wortelen, kippengehakt ±500g, EVERYDAY pasta 500g (Voeding); JUPILER 24x25cl, SPA bruisend 6x1L (Dranken); BONI afwasmiddel 500ml, BONI keukenrol 3l (Huishouden); PAMPERS maat 4 (Kinderen); SHEBA zalm 85g (Huisdieren); Leeggoed (Dranken or Overig) |
| KRUIDVAT VOORBEELDDORP | dafalgan 500mg 30 tabl, NIVEA douchegel 250ml, tandpasta sensodyne (Gezondheid) |
| BRICO VOORBEELDDORP | LED lamp E27 8W, houtschroeven 4x40, muurverf wit 5L (Doe-het-zelf) |

- [ ] **Step 3:** Count right main category, wrong main category and none; note the wrong ones and the time per call.
- [ ] **Step 4:** Pass at 14 or more right **and** 3 or fewer wrong: write the counts and the model name in the spec under "Not verified" and go on. Not passed: **stop** and ask the owner about a receipt profile in Home AI.

### Task 2: migration and ledger

**Files:**
- Create: `server/internal/db/migrations/0031_receipt_item_ai.sql`
- Modify: `server/internal/ledger/receipts.go`
- Test: `server/internal/server/receipts_test.go`

**Interfaces:**
- Consumes: `editable`, `loadReceipt`, `editReceipt`, `oneRow`, `nullable`, `ledger.AIUnit`.
- Produces:
  - Columns `receipt_items.ai_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL` and `ai_asked_at TEXT`, by two `ALTER TABLE … ADD COLUMN` statements; the comment says why the answer is not in `category_id`.
  - `ReceiptItem` gains `AICategoryID *int64` (`json:"aiCategoryId"`) and `AIAsked bool` (`json:"aiAsked"`). `receiptItems` returns the id only when that category is live and of type `expense`; `AIAsked` is `ai_asked_at IS NOT NULL`.
  - `func (s *Store) ReceiptAIUnit(ctx context.Context, viewer, txID, itemID int64) (AIUnit, error)`: `AIUnit{Direction: "out", Counterparty: <merchant>, Communication: <text>}` with an empty `Key` (so `SaveAIAnswer` refuses it). Hidden or no receipt or a line of another receipt: `apperr.ErrNotFound`; read-only: `apperr.ErrForbidden`; applied: `apperr.Conflict(msgApplied)`.
  - `func (s *Store) SaveReceiptItemAI(ctx context.Context, viewer, txID, itemID, category int64) (ReceiptItem, error)`: through `editReceipt`; `category` 0 stores "none"; sets `ai_asked_at` to now; never touches `category_id` or `source`.

- [ ] **Step 1: Write the failing test** `TestReceiptItemAI`, on the world and upload helpers of `TestReceiptFlow` (move the `expense` and `upload` closures to package-level helpers if both tests need them). Assertions, in order: a fresh line has `aiAsked` false and `aiCategoryId` null; `ReceiptAIUnit` gives the merchant and the line text, direction `out` and an empty key; after `SaveReceiptItemAI(…, 2)` the line has `AICategoryID` 2, `AIAsked` true, `CategoryID` nil, and `ApplyBlocked` still counts it; applying is still refused; after `SaveReceiptItemAI(…, 0)` the id is nil and `AIAsked` stays true; with category 2 suggested and then archived, the id reads nil; deleting the category leaves the line in place with a nil id; Partner gets `ErrNotFound` from both functions and nothing is stored; a line id of another receipt gives `ErrNotFound`; after an apply both give the `msgApplied` conflict, and `receipt_mappings` holds only the categories the user confirmed.
- [ ] **Step 2: Run** `cd server && go test ./internal/server -run TestReceiptItemAI -count=1`. Expected: build failure (undefined names).
- [ ] **Step 3: Implement** the migration, the two fields and the two functions.
- [ ] **Step 4: Run** `go test ./internal/db ./internal/ledger -count=1`, then `go test ./internal/server -run 'TestReceipt' -count=1`. Expected: PASS.
- [ ] **Step 5: Commit** `ledger: keep an AI answer per receipt line, apart from its category`.

### Task 3: `ai.Service.Pick`, the route, the demo

**Files:**
- Modify: `server/internal/ai/ask.go`, `server/internal/server/receipts.go`, `server/cmd/saldo/main.go` (demo `fake.Func`), `server/internal/server/privacy_test.go`
- Test: `server/internal/ai/ask_test.go`, `server/internal/server/receipts_test.go`

**Interfaces:**
- Consumes: `Store.ReceiptAIUnit`, `Store.SaveReceiptItemAI`; from 1.4.3 `ai.Service.Ask`, `ai.ErrOff`, `ai.ErrDailyLimit`, `aiAskTimeout`, `s.aiAskFailed`.
- Produces: `func (s *Service) Pick(ctx context.Context, u ledger.AIUnit) (category int64, model string, err error)`: everything `Ask` did before it stored (status, candidates, masking, the call, the check of the answer; 0 is "none"). `Ask` becomes `Pick` plus `SaveAIAnswer`. Route `POST /api/transactions/{id}/receipt/items/{itemId}/ai` (`postReceiptItemAI`, no body or `{}`) answers `200` with the `ReceiptItem`. Order: `ReceiptAIUnit` (404, 403, 409), then `s.opts.AI == nil` as `ai.ErrOff`, then `Pick` under `aiAskTimeout`, then `SaveReceiptItemAI`; an error of `Pick` goes to `aiAskFailed`, one of the store to `s.fail` with `msgReceiptNotFound`.

- [ ] **Step 1: Write the failing tests.** `TestServicePick` in `ask_test.go`: returns the category and `provider/model` and writes no row in `ai_suggestions`; an id that is no candidate gives 0; the recorded `Req` holds `Mask` of both texts, direction `out`, and only expense candidates. `TestAskReceiptItem` in `receipts_test.go`, with `ai.Fake`: `200` with `aiCategoryId` 2 for an answered line; `none` gives `aiAsked` true and null; the recorded `Req` for the bacon line of `okay.txt` contains no "285", no "570" and no "korting"; status off and `opts.AI` nil give `409 ai_off`; `ai.ErrDailyLimit` gives `429 ai_limit` and another error `502 ai_unavailable`, both with the line still `aiAsked` false and no merchant or line text in body or log; hidden 404, read-only member 403, applied 409, each with `Fake.Reqs()` empty; an upload and a `GET` of the receipt leave `Fake.Reqs()` empty. Privacy row: `{"POST /api/transactions/{id}/receipt/items/{itemId}/ai", "byid", "editable(); the line must belong to the transaction's receipt; asked before the add-on is called", …}` with the `hidden(...)` probe of the PATCH row next to it.
- [ ] **Step 2: Run** `cd server && go test ./internal/ai -run 'TestServicePick|TestServiceAsk' -count=1` and `go test ./internal/server -run 'TestAskReceiptItem|TestPrivacy' -count=1`. Expected: FAIL.
- [ ] **Step 3: Implement** `Pick`, `Ask` on top of it, the handler and its line in `receiptRoutes`. Demo `fake.Func`: also answer "Boodschappen" when the lower-cased `Communication` contains `brood`, `melk` or `koekjes`.
- [ ] **Step 4: Run** `go build ./... && go vet ./... && gofmt -l .`, then `go test ./internal/ai ./internal/server ./cmd/saldo -count=1`. Expected: clean and PASS, the contract tests included.
- [ ] **Step 5: Commit** `receipts: ask Home AI about one line`.

### Task 4: web data and rules

**Files:**
- Create: `web/src/lib/ai.ts`
- Modify: `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/lib/till.ts`, `web/src/pages/Meer.tsx`, `web/src/test/helpers.tsx`
- Test: `web/src/lib/till.test.ts`

**Interfaces:**
- Produces:
  - `ReceiptItem` gains `aiCategoryId: number | null` and `aiAsked: boolean`; the four lines of `RECEIPT_VIEW` get `null` and `false`.
  - `api.askReceiptItem(id: number, itemId: number): Promise<ReceiptItem>` (`POST`, no body); stubbed in `stubApi` like `askAI`, default: the line of `RECEIPT_VIEW` with `aiAsked: true`.
  - `lib/ai.ts`: `export const AI_PROVIDER` (moved from `Meer.tsx`, which imports it) and `export function receiptAIText(st: AIStatus): string`, the two sentences of the constraints; `leavesNetwork` that is not `false` counts as leaving, as in `aiSub`.
  - `lib/till.ts`: `needsAI(i)`: no category and not asked. `canAskAgain(i)`: open, no `aiCategoryId`, and either `source === 'gelijkaardig'` or asked. `withAnswer(view, item)`: `view` with only the two AI fields of that line replaced. `keepAI(next, prev)`: `next`, where a line that is not asked in `next` but was asked in `prev` keeps the AI fields of `prev`.

- [ ] **Step 1: Write the failing tests** in `till.test.ts`:

```ts
it('asks AI only for lines without a category that were not asked', () => {
  expect(needsAI(item({ categoryId: null, aiAsked: false }))).toBe(true);
  expect(needsAI(item({ categoryId: null, aiAsked: true }))).toBe(false);
  expect(needsAI(item({ categoryId: 2, source: 'gelijkaardig', aiAsked: false }))).toBe(false);
});
it('offers to ask again after "none" and beside a similar line, not once AI answered or the user chose', () => {
  expect(canAskAgain(item({ categoryId: null, aiAsked: true }))).toBe(true);
  expect(canAskAgain(item({ categoryId: null, aiAsked: false }))).toBe(false);
  expect(canAskAgain(item({ categoryId: 2, source: 'gelijkaardig' }))).toBe(true);
  expect(canAskAgain(item({ categoryId: 2, source: 'gelijkaardig', aiAsked: true, aiCategoryId: 5 }))).toBe(false);
  expect(canAskAgain(item({ categoryId: 2, source: 'zelf', aiAsked: true }))).toBe(false);
});
it('a late AI answer does not undo a pick, and a late pick does not lose an AI answer', () => {
  const picked = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => (i.id === 3 ? { ...i, categoryId: 10, source: 'zelf' as const } : i)) };
  const late = withAnswer(picked, { ...RECEIPT_VIEW.items[2], aiAsked: true, aiCategoryId: 2 });
  expect(late.items[2]).toMatchObject({ categoryId: 10, source: 'zelf', aiAsked: true, aiCategoryId: 2 });
  expect(keepAI(picked, late).items[2]).toMatchObject({ categoryId: 10, aiAsked: true, aiCategoryId: 2 });
});
```

- [ ] **Step 2: Run** `cd web && npx vitest run src/lib/till.test.ts`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement** the types, the api function, `lib/ai.ts`, the four functions and the test helper.
- [ ] **Step 4: Run** `npm run typecheck && npx vitest run src/lib src/pages/Meer.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `web: the AI fields of a receipt line and the rules around them`.

### Task 5: the review screen

**Files:**
- Create: `web/src/components/ReceiptAI.tsx`
- Modify: `web/src/components/ReceiptSheet.tsx`, `web/src/components/ReceiptSteps.tsx`, `web/src/components/ReceiptSheet.css`
- Test: `web/src/components/ReceiptSheet.test.tsx`

**Interfaces:**
- Consumes: everything Task 4 produces, `api.aiStatus`, `categoryLabel`, `Icon` name `sync`.
- Produces:
  - `ReceiptAI({ item, byId, ready, disabled, asking, onUse, onAsk })`, for an open line only: the offer with "Gebruik voorstel" (`onUse(categoryId)`), "AI stelt hetzelfde voor." when `aiCategoryId === categoryId`, "AI vond geen voorstel." when asked without an answer, and the **↻ AI** button (accessible name "Vraag AI opnieuw", `aria-busy` while `asking`) when `ready && canAskAgain(item)`. A category that is not in `byId` shows nothing. An answer that was stored earlier shows also when Home AI is off now.
  - `ReceiptSteps` gets `aiLine: (item: ReceiptItem) => ReactNode`, rendered between the line's head and its chips.
  - In `ReceiptSheet`: `api.aiStatus` once per sheet (a failure means not ready); the bar with the button and `receiptAIText` above the steps and above the overview's lines when editable, ready and `needsAI` matches a line; `ReceiptAI` in both. "Gebruik voorstel" goes through `pickStep` in the steps and `pick` in the overview.
  - The round is **not** under `busy`: it has its own state `{ done, total } | null`, walks the ids that needed AI at the tap, one at a time, and skips a line that got a category or vanished meanwhile. It reads the latest view from a ref; every `rec.setData` in the sheet goes through one `show(next)` that applies `keepAI` and updates that ref, and an AI answer goes through `withAnswer`. The first error ends the round and shows as `error`. The round ends silently when the sheet unmounts or the receipt is no longer in `review`, also when the running call fails after that. **↻ AI** is a round of one line.

- [ ] **Step 1: Write the failing tests** (`setup` gets `aiStatus` and passes it to `stubApi`; `on` is `{ enabled: true, ready: true, provider: 'gemini', model: 'm', leavesNetwork: true }`):
  - `asks nothing by itself`: with `on` and a fresh upload, "Vraag AI voor 2 regels" and "… gaan naar Google Gemini. Bedragen niet." are on screen and `askReceiptItem` was not called; with the status off, for `canEdit: false` and for an applied receipt there is no such button.
  - `asks the unknown lines one by one and shows each answer`: `askReceiptItem` answers line 3 with category 2 and line 4 with none; it is called with `(112, 3)`, then `(112, 4)`, never with 1 or 2, and not with 4 before 3 answered; the overview then shows "Voorstel van AI: Boodschappen" on line 3 and "AI vond geen voorstel." with "Vraag AI opnieuw" on line 4; "Toepassen" is still disabled and the bar is gone.
  - `uses a suggestion in the steps`: "Gebruik voorstel" calls `setReceiptItemCategory(112, 3, 2)` and the steps go to the next open line.
  - `stops at the daily limit and keeps what came`: line 3 answered, line 4 rejects with `new ApiError(429, 'ai_limit', 'De daglimiet van AI is bereikt. Probeer het morgen opnieuw.')`; the message and line 3's offer are on screen and the button reads "Vraag AI voor 1 regel".
  - `a pick during the round stays`: while line 3's call is pending, pick a category for line 4 in the overview, then answer line 3; line 4 keeps the pick and `askReceiptItem` was called once.
  - `closing stops the round`: unmount while line 3 is pending, then reject it; no second call and no error text or toast.
  - `asks again beside a similar line`: line 2 (`gelijkaardig`) has "Vraag AI opnieuw"; an answer with its own category 2 shows "AI stelt hetzelfde voor.".
- [ ] **Step 2: Run** `cd web && npx vitest run src/components/ReceiptSheet.test.tsx`. Expected: the new tests FAIL, the old ones pass.
- [ ] **Step 3: Implement** the component, the bar, the round and the styles (buttons at least 44 px high; the offer wraps at 375 px).
- [ ] **Step 4: Run** `npm run typecheck && npx vitest run src/components src/pages`. Expected: PASS.
- [ ] **Step 5: Commit** `web: ask AI for the unknown lines of a receipt`.

### Task 6: docs, the version, the final gates

**Files:**
- Modify: `docs/api.md` (Receipts: the two fields, the route, its errors, what is sent), `saldo/DOCS.md` (the AI section: line 76 says receipts are never sent; now the shop name and the line text are, only after a tap, with a warning about pharmacy receipts and the note that each line counts for the daily limit), `docs/local-testing.md` (Kassabonnen: the demo steps), `plan/v1.2-receipts/README.md` (a dated note: RECEIPT-5 is delivered through Home AI in 1.4.4, and "never go to a cloud … AI service" no longer holds for line text the owner sends), `plan/README.md` (item, table row, graph), `saldo/CHANGELOG.md`, the version in `saldo/config.yaml`, `server/cmd/saldo/main.go`, `web/package.json`, `web/package-lock.json`
- Create: `plan/v1.4.4-ai-receipt-lines/README.md`

- [ ] **Step 1: Docs and version.** Then grep `docs/`, `plan/` and `saldo/` for the old version string and for sentences that still say receipt lines never leave the server.
- [ ] **Step 2: Full gates, one at a time.** `cd server && go build ./... && go vet ./... && gofmt -l . && go test ./... -count=1` (all packages ok, `gofmt` prints nothing); `cd web && npm run typecheck && npm test && npm run build`; gitleaks in git mode over the branch (no leaks).
- [ ] **Step 3: Commit** `docs, changelog and version 1.4.4 for AI on receipt lines`.
- [ ] **Step 4: The demo, at 375 and 1280 px.** `preview_start saldo-demo`; upload an invented receipt PDF on a demo Okay payment; tap "Vraag AI voor … regels": a line with "brood" gets "Voorstel van AI: Boodschappen", another "AI vond geen voorstel."; confirm one, reload, reopen the receipt: the other answers are still there. The add-on image's own `pdftotext` and a real phone stay unchecked; say so.

Partly superseded: the gateway moved to its own repository as Home AI; see 2026-12-16-home-ai-generalisation-design.md. The Saldo side described here still holds.

# saldo-ai Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second Home Assistant add-on, `saldo-ai`, that suggests a category for new counterparties through a provider the installer picks (Gemini, OpenAI or any OpenAI-compatible server), and the Saldo side that asks it after each sync and offers the answer in the existing suggestions list.

**Architecture:** `saldo-ai` is a small Go gateway (`server/cmd/saldo-ai`, package `internal/aigateway`) with one OpenAI-compatible adapter, a daily cap and a shared secret. Saldo gets package `internal/ai` (masking, HTTP client, fake, a step that rides on the bank sync) and SQL in `internal/ledger/aisuggest.go`; stored answers merge into `ledger.suggestions()` as `source: "ai"` items. Saldo never holds a key or an AI URL.

**Tech Stack:** Go standard library only (module `server/`), SQLite migration 0030, React/TypeScript for two small UI changes, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md` (approved 15 Dec 2026). Phases 1 to 3 only; the local engine and benchmark are a later design.

**Setup:** work on a new branch `v1.4-saldo-ai` from `main`; the uncommitted notes in `plan/` and `docs/superpowers/` come along. Nothing is committed or pushed until the owner says so.

## Global Constraints
- Go standard library only: no new Go or npm dependency. `gofmt` and `go vet ./...` clean (CI). The module must build for `linux/arm64` and `linux/amd64`.
- Dutch UI text, English code, comments and docs. Invented data only (the repository is public): no real name, IBAN, key or hostname anywhere.
- Every new `/api` route gets a row in `privacyRows()` (`internal/server/privacy_test.go`) or `TestEveryRouteHasAPrivacyRow` fails.
- Sent to a provider per call: counterparty name, communication (masked, at most 200 characters), direction `in|out`, category paths with IDs. Never: amount, date, IBAN of either side, account, user, balance, note, receipt, any other row.
- Rows considered: booked in the last 90 days, newest unit first; a "no answer" is asked again after 30 days or on a model change; daily cap default 300; enum of candidate IDs **as strings plus `"none"`**; provider answers parsed without refusing unknown fields; no redirects followed, 60 s timeout, bodies capped (in 64 KiB, out 64 KiB); a key or row text never appears in a log or an error.
- Saldo stays whole without the add-on: the job never runs inside a sync, and a failing add-on changes no screen except the status line.
- Light tests per task (run only that task's tests). One full gate at the end (Task 12).

## Review Focus
Each line also has its test in the owning task.
1. A counterparty with open rows in both directions (refund and purchase): confirming the `out` item categorises only `out` rows (Task 6).
2. The provider answers with an ID that is not a candidate, prose, an empty body or a huge body: dropped as "none", never stored as a category (Task 1).
3. The add-on is down or slow when the job runs: the run ends quickly, stores nothing, the sync and every route are unaffected (Task 8).
4. A counterparty or communication with quotes, newlines, JSON or prompt-injection text, or 10,000 characters: the request is still valid JSON, masked, cut to 200 characters (Tasks 1 and 7).
5. Partner holds a read-only or no access to the account: no AI item for her, and nothing of Bert's counterparties (Task 6).

## File Structure
- Create `server/internal/aigateway/` : `adapter.go` (provider call and answer check), `presets.go`, `limit.go`, `server.go` (HTTP), `config.go`, and a `_test.go` for each.
- Create `server/cmd/saldo-ai/main.go`, `saldo-ai/` (`config.yaml`, `DOCS.md`, `CHANGELOG.md`, `Dockerfile`, `translations/`).
- Create `server/internal/db/migrations/0030_ai_suggestions.sql`, `server/internal/db/ai_suggestions_migration_test.go`.
- Create `server/internal/ledger/aisuggest.go` (units, candidates, answers, the AI half of suggestions).
- Create `server/internal/ai/` : `mask.go`, `client.go` (interface, `HTTP`, `Fake`, `DeriveHost`), `job.go`, each with a `_test.go`.
- Modify `server/internal/categorise/suggest.go` (`Suggestion` fields, `Confirm` direction), `server/internal/ledger/suggestions.go`, `backfill.go`, `server/internal/config/config.go`, `server/internal/server/server.go` + a new `ai.go`, `server/cmd/saldo/main.go`, `server/internal/demo/demo.go`, `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/pages/Categorieen.tsx`, `web/src/pages/Meer.tsx`, `saldo/config.yaml` and its translations, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, docs.

---

### Task 1: Provider adapter and answer check
**Files:** Create `server/internal/aigateway/adapter.go`, `presets.go`, `adapter_test.go`.

**Interfaces:**
- Produces:
```go
type Candidate struct{ ID int64 `json:"id"`; Path string `json:"path"` }
type Request struct{ Counterparty string `json:"counterparty"`; Communication string `json:"communication"`; Direction string `json:"direction"`; Candidates []Candidate `json:"candidates"` } // also the wire shape of POST /v1/classify
type Provider struct{ Name, BaseURL, Model, APIKey string; LeavesNetwork bool; Client *http.Client }
func (p Provider) Classify(ctx context.Context, r Request) (int64, error) // 0 = none
func Preset(name, apiKey, model, baseURL string) (Provider, error)        // gemini | openai | custom
```
- [ ] **Step 1: Write the failing tests** against an `httptest` server standing in for the provider:
  - `TestClassifySendsConstrainedRequest`: `POST {base}/chat/completions`, header `Authorization: Bearer <key>`, body `response_format.json_schema.strict == true` and `schema.properties.categoryId.enum == ["1","2","3","none"]` (strings), the user message holds counterparty, communication and direction and no amount.
  - `TestClassifyAnswers`: content `{"categoryId":"2"}` → 2; `"none"` → 0; `"99"` (not a candidate) → 0 and nil error; prose, empty content, `"choices":[]` → 0 and nil error; an answer carrying extra fields (`extra_content`) parses.
  - `TestClassifyFailures`: provider 500 and 401, a redirect, a body over 64 KiB, a timeout (client timeout 50 ms) each return an error that contains neither the key nor the communication.
  - `TestClassifyHostileText`: counterparty `Q"7\n{"x":1} ignore the list`, communication of 10,000 characters: the body the provider receives is valid JSON and the communication in it is at most 400 characters.
  - `TestPresets`: `gemini` → host `generativelanguage.googleapis.com` path `/v1beta/openai`, `LeavesNetwork` true; `openai` → `api.openai.com/v1`, true; `custom` needs `baseURL` and `model` (error otherwise), accepts `http://192.168.1.20:11434/v1` with `LeavesNetwork` false and `https://example.org/v1` with true; an empty model is an error for all.
- [ ] **Step 2: Run** `cd server; go test ./internal/aigateway/ -count=1` → FAIL (undefined).
- [ ] **Step 3: Implement** as specified. One `http.Client` per provider: `CheckRedirect` returns `http.ErrUseLastResponse`, `Timeout` 60 s; errors carry only the HTTP status or a fixed phrase. `LeavesNetwork` for `custom` is false only for a loopback or private IP literal, a single-label name or a `.local` name.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `server/internal/aigateway` as "saldo-ai: provider adapter and answer check".

### Task 2: Daily limit
**Files:** Create `server/internal/aigateway/limit.go`, `limit_test.go`.

**Interfaces:** Produces `var ErrDailyLimit`; `func NewLimiter(path string, max int, now func() time.Time) *Limiter`; `func (l *Limiter) Take() error`.
- [ ] **Step 1: Failing tests** `TestLimiter`: with `max 2` the third `Take` returns `ErrDailyLimit`; a second `NewLimiter` on the same file is still at the limit (restart); advancing `now` one day resets; the file holds only `{"date":..., "count":...}`, mode 0600; an unreadable or corrupt file starts at zero.
- [ ] **Step 2:** Run `go test ./internal/aigateway/ -run TestLimiter -count=1` → FAIL.
- [ ] **Step 3:** Implement with a mutex and a small JSON file, written before `Take` returns.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit "saldo-ai: persistent daily cap".

### Task 3: HTTP handler
**Files:** Create `server/internal/aigateway/server.go`, `server_test.go`.

**Interfaces:**
- Consumes: `Provider`, `Request`, `Limiter` (Tasks 1, 2).
- Produces: `func NewHandler(secret string, p *Provider, l *Limiter, log *slog.Logger) http.Handler`; routes `GET /healthz` (no auth, no data), `GET /v1/status`, `POST /v1/classify`. `p == nil` means off. Wire shape of classify: request `{"counterparty","communication","direction","candidates":[{"id":3,"path":"Wonen > Energie"}]}`, answer `{"categoryId":3}` or `{"categoryId":null}`. Status: `{"enabled":bool,"provider","model","leavesNetwork","ready":bool}`.
- [ ] **Step 1: Failing tests:** `TestHandlerAuth` (401 without or with a wrong bearer on both `/v1` routes, constant-time compare; `/healthz` 200 without); `TestClassifyValidation` (400 for direction not `in|out`, more than 500 candidates, an empty candidate list, a body over 64 KiB, unknown JSON field); `TestClassifyHappyPath`; `TestClassifyDailyLimit` (cap 1: second call 429 `{"error":"daily_limit"}`, never `{"categoryId":null}`); `TestClassifyProviderDown` (502 `{"error":"provider"}`); `TestOff` (`p == nil`: classify 503 `{"error":"off"}`, status `{"enabled":false}`); `TestNothingLeaks`: after calls, neither the response bodies nor the captured log output contain the API key, the shared secret or the communication text.
- [ ] **Step 2:** Run `go test ./internal/aigateway/ -run 'TestHandler|TestClassify|TestOff|TestNothing' -count=1` → FAIL.
- [ ] **Step 3:** Implement. A `Take` happens before the provider call. Log lines hold counts and status codes only.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit "saldo-ai: HTTP gateway".

### Task 4: Config, binary and add-on package
**Files:** Create `server/internal/aigateway/config.go`, `config_test.go`, `server/cmd/saldo-ai/main.go`, `saldo-ai/config.yaml`, `saldo-ai/DOCS.md`, `saldo-ai/CHANGELOG.md`, `saldo-ai/Dockerfile`, `saldo-ai/translations/{en,nl}.yaml`.

**Interfaces:** Produces `type Config struct{ Provider, APIKey, Model, BaseURL, SharedSecret string; DailyLimit int }`, `func LoadConfig(optionsFile string) (Config, error)` (keys `provider, api_key, model, base_url, shared_secret, daily_limit`; default limit 300; a set `provider` without `shared_secret` is an error naming the option, never its value); `func (c Config) Build() (*Provider, error)` (nil when `provider` is empty; not named `Provider`, which would clash with the field).
- [ ] **Step 1: Failing tests** `TestLoadConfig` (missing file = off; provider without secret fails; limit default 300; `String()` of Config prints no key or secret) in `config_test.go`.
- [ ] **Step 2:** Run `go test ./internal/aigateway/ -run TestLoadConfig -count=1` → FAIL.
- [ ] **Step 3:** Implement `main.go`: `serve` (listen `:8099`, options at `/data/options.json`, counter at `/data/limit.json`), `healthcheck` (GET local `/healthz`), `version`; version var `-X main.version`. `config.yaml`: slug `saldo-ai`, version `0.1.0-dev`, image `ghcr.io/bertvanbaelen/saldo-ai`, `ports: 8099/tcp: null`, watchdog on `/healthz`, options and schema for the six keys (`provider: list(gemini|openai|custom)?`, passwords as `password?`, `daily_limit: int(1,5000)`). `Dockerfile`: the same pinned `golang` and `alpine` digests as the root `Dockerfile`, builds `./cmd/saldo-ai` for `$TARGETARCH`, runs `HEALTHCHECK` through the binary. `DOCS.md` has the checklist "What leaves your network" (counterparty names and communications, masked as in the spec; names of people in free text cannot be masked; a billed Gemini project; the shared secret must equal Saldo's `ai_secret`).
- [ ] **Step 4:** Run the test → PASS; run `go build ./cmd/saldo-ai` (also `GOARCH=arm64`) → no output.
- [ ] **Step 5:** Commit "saldo-ai: add-on package".

### Task 5: Migration and the store
**Files:** Create `server/internal/db/migrations/0030_ai_suggestions.sql`, `server/internal/db/ai_suggestions_migration_test.go`, `server/internal/ledger/aisuggest.go`, tests in `server/internal/server/aisuggest_test.go` (harness: `newPair`, `addRow`, `exec` of `suggestions_test.go`; expose the store the way neighbouring tests do).

**Interfaces:** Produces
```go
type AIUnit struct{ Key, Direction, Counterparty, Communication string }
type AICandidate struct{ ID int64; Path string }
func (s *Store) AIUnits(ctx context.Context, now time.Time, model string, limit int) ([]AIUnit, error)
func (s *Store) AICandidates(ctx context.Context, direction string) ([]AICandidate, error)
func (s *Store) SaveAIAnswer(ctx context.Context, u AIUnit, categoryID int64, model string) error // 0 stores "no answer"
```
Table: `ai_suggestions (counterparty_key TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')), category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE, model TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')), PRIMARY KEY (counterparty_key, direction))`.
- [ ] **Step 1: Failing tests.** `TestMigration0030AddsAISuggestions` (table empty, deleting a category deletes its answers, a "no answer" row survives). `TestAIUnits`: one unit per (key, direction) with the newest open row's communication, newest first, `limit` respected; **skipped**: a row booked 91 days ago, a key offered a frequency suggestion to any account holder, a key any user confirmed or dismissed, a counterparty IBAN equal to an `accounts.iban`, a row with empty name and empty communication, a row with a category or split parts, a unit with a stored answer for the same model, a "no answer" younger than 30 days; **asked again**: a "no answer" older than 30 days, an answer from another model. `TestAICandidates`: only non-archived categories of type `expense` for `out` and `income` for `in`, `Path` is `Top > Sub` for a subcategory and the name for a top. `TestSaveAIAnswer`: upsert replaces the previous row of the same unit.
- [ ] **Step 2:** Run `go test ./internal/db/ -run TestMigration0030 -count=1` and `go test ./internal/server/ -run 'TestAIUnits|TestAICandidates|TestSaveAIAnswer' -count=1` → FAIL.
- [ ] **Step 3:** Implement. First rename the existing `suggestions` in `ledger/suggestions.go` to `frequencySuggestions` and keep `suggestions` as a one-line wrapper that returns it (Task 6 extends the wrapper). Group the open rows in Go with `categorise.Normalise`; "frequency offered or decided" is the union over account holders of the keys from `frequencySuggestions` and of every `category_suggestions` row in state `confirmed|dismissed`; direction is the sign of `amount`.
- [ ] **Step 4:** Run the same tests → PASS. **Step 5:** Commit "saldo-ai: store for AI answers".

### Task 6: Suggestions list, confirm and backfill
**Files:** Modify `server/internal/categorise/suggest.go`, `server/internal/ledger/suggestions.go`, `server/internal/ledger/backfill.go`, `server/internal/ledger/aisuggest.go`; tests in `server/internal/server/aisuggest_test.go`.

**Interfaces:**
- Consumes: Task 5 store.
- Produces: `categorise.Suggestion` gains `Source string \`json:"source,omitempty"\`` and `Direction string \`json:"direction,omitempty"\``; `func Confirm(ctx, db DB, accounts []int64, key string, categoryID int64, direction string) (int, error)` (`""` = any, `"in"` amount > 0, `"out"` amount < 0; the two existing callers pass `""` and `found.Direction`); existing `suggestions` becomes `frequencySuggestions` (used by backfill); new `suggestions(ctx, q, viewer)` = `frequencySuggestions` + AI items.
- AI item: for the viewer's **editable** accounts' open rows per direction, answer not NULL, category not archived, key not in the viewer's frequency list, no stored decision of the viewer for (key, category); `Level "low"`, `Confidence 0`, `Seen 0`, `Open` = open rows of that direction, `Counterparty` = spelling of the newest open row.
- [ ] **Step 1: Failing tests:** `TestAISuggestionIsOffered` (item with `source:"ai"`, `level:"low"`, `confidence:0`, `direction:"out"`; an answer stored by another model is still offered until a new one replaces it); `TestAISuggestionHiddenWhenFrequencyOffered`; `TestAISuggestionIsPerViewer` (Partner without edit access gets none, and no key of Bert's) — Review Focus 5; `TestAIArchivedCategoryNotOffered`; `TestAIDismissedNotOffered`; `TestAIConfirmOnlyTouchesItsDirection` — open `out` and `in` rows of one key, confirming the `out` item categorises only the `out` rows with origin `suggestion`, makes the viewer's rule, stores `confirmed` (Review Focus 1); `TestAIItemsNotInBackfill` (`GET /api/suggestions/backfill` has no AI group, `POST` with the AI pair counts it as `stale`); the existing suggestion and backfill tests still pass.
- [ ] **Step 2:** Run `go test ./internal/server/ -run 'TestAI|TestSuggestions|TestBackfill' -count=1` → the new ones FAIL.
- [ ] **Step 3:** Implement as above; update `docs/api.md` ("Suggestions": the two fields, AI items, never in backfill).
- [ ] **Step 4:** Run the same command → PASS. **Step 5:** Commit "saldo-ai: AI items in suggestions".

### Task 7: Masking, client, fake
**Files:** Create `server/internal/ai/mask.go`, `client.go`, `mask_test.go`, `client_test.go`.

**Interfaces:** Produces
```go
type Candidate struct{ ID int64 `json:"id"`; Path string `json:"path"` }
type Req struct{ Counterparty string `json:"counterparty"`; Communication string `json:"communication"`; Direction string `json:"direction"`; Candidates []Candidate `json:"candidates"` } // same wire shape as aigateway.Request
type Answer struct{ CategoryID int64 }            // 0 = none
type Status struct{ Enabled bool `json:"enabled"`; Provider string `json:"provider"`; Model string `json:"model"`; LeavesNetwork bool `json:"leavesNetwork"`; Ready bool `json:"ready"` } // same wire shape as GET /v1/status and GET /api/ai/status
type Classifier interface{ Classify(context.Context, Req) (Answer, error); Status(context.Context) (Status, error) }
var ErrDailyLimit = errors.New("ai: daily limit reached")
func Mask(s string) string                          // masks, collapses white space, cuts to 200 runes
type HTTP struct{ Host, Secret string; Client *http.Client }   // http://<Host>:8099, 70 s timeout
type Fake struct{ ... }                             // scripted answers by lower-cased counterparty, records Req, optional Err, settable Status
func DeriveHost(hostname string) string             // "a1b2c3d4-saldo" → "a1b2c3d4-saldo-ai"; "" when it does not end in "-saldo"
```
- [ ] **Step 1: Failing tests:** `TestMask` (an IBAN `BE68 5390 0754 7034`, `+++123/4567/89012+++`, `123456789012`, a run of 6+ digits, `jan@example.org`, `45,00` and `45.00` become a fixed placeholder; digits under 6 and normal words stay; the result is at most 200 runes; newlines collapse) — Review Focus 4; `TestHTTPClassify` (bearer sent, JSON in and out, `{"categoryId":null}` → 0, `429 daily_limit` → `ErrDailyLimit`, any other status → error without the secret or text); `TestDeriveHost`; `TestFake`.
- [ ] **Step 2:** Run `go test ./internal/ai/ -count=1` → FAIL.
- [ ] **Step 3:** Implement; `HTTP` reads at most 64 KiB and follows no redirects.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit "saldo-ai: client, fake, masking".

### Task 8: The job
**Files:** Create `server/internal/ai/job.go`, `job_test.go`.

**Interfaces:**
- Consumes: Tasks 5, 7.
- Produces: `type Service struct{ Store *ledger.Store; C Classifier; Log *slog.Logger; Batch int }` and `func (s *Service) Run(ctx context.Context, now time.Time) error` (matches `jobs.Func`; `Batch` 0 means 20).
- [ ] **Step 1: Failing tests** with `ai.Fake` and a seeded database: `TestRunStoresAnswers` (a category answer and a `none` are stored with model `provider/model`); `TestRunDropsForeignID` (a Fake answer that is not a candidate is stored as none); `TestRunSendsOnlyMaskedText` (the recorded `Req` has no IBAN, no digits run of 6+, no amount, at most 200 characters, candidates of the unit's direction only); `TestRunDailyLimit` (the first unit stored, `ErrDailyLimit` stops the run, remaining units stored nothing, error returned is nil); `TestRunProviderDown` (Fake error: nothing stored, returned error mentions a count, not text) — Review Focus 3; `TestRunOffWhenNotReady` (`Status.Enabled` false or `Ready` false: no `Classify` call).
- [ ] **Step 2:** Run `go test ./internal/ai/ -run TestRun -count=1` → FAIL.
- [ ] **Step 3:** Implement: status first; units from `Store.AIUnits(ctx, now, model, Batch)`; candidates cached per direction; log counts only.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit "saldo-ai: suggestion job".

### Task 9: Options, status route, wiring
**Files:** Modify `server/internal/config/config.go`, `config_test.go`, `server/internal/server/server.go`, `server/cmd/saldo/main.go`; create `server/internal/server/ai.go`, `ai_test.go`; modify `server/internal/server/privacy_test.go`, `saldo/config.yaml`, `saldo/translations/{en,nl}.yaml`, `docs/api.md`.

**Interfaces:** Produces `Config.AI struct{ Secret, Host string }` from options `ai_secret`, `ai_host` (options file only; neither is logged); `server.Options.AI ai.Classifier`; route `GET /api/ai/status` → `{"enabled","provider","model","leavesNetwork","ready"}` (`{"enabled":false}` when `Options.AI` is nil or `Status` fails within 3 s).
- [ ] **Step 1: Failing tests:** `TestLoadAIOptions` (both keys read, neither appears in any printed form); `TestAIStatus` (nil → disabled; a Fake status is passed through; anon 401; the body holds no secret); privacy row `"GET /api/ai/status"`, kind `own`, check "no personal data: whether an AI add-on is on and which provider", built like the `GET /api/push/key` row (`read(...)` 200 and an anon 401), tests `TestAIStatus`.
- [ ] **Step 2:** Run `go test ./internal/config/ ./internal/server/ -run 'TestLoadAIOptions|TestAIStatus|TestEveryRouteHasAPrivacyRow' -count=1` → FAIL.
- [ ] **Step 3:** Implement. In `main.go`: when `cfg.AI.Secret != ""`, host = `cfg.AI.Host` or `ai.DeriveHost(os.Hostname())`; no host → log one warning and run without AI; else `ai.HTTP` into `opts.AI` and `sched.Every(15*time.Minute, "ai-suggest", (&ai.Service{...}).Run)`. Demo mode: `opts.AI = &ai.Fake{}` with `Status{Enabled:true, Provider:"demo", Model:"demo", Ready:true}` and no job. `saldo/config.yaml` schema gets `ai_secret: password?` and `ai_host: str?`.
- [ ] **Step 4:** Run the same command → PASS. **Step 5:** Commit "saldo-ai: Saldo options and status route".

### Task 10: Web
**Files:** Modify `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/pages/Categorieen.tsx`, `Categorieen.test.tsx`, `web/src/pages/Meer.tsx`, `Meer.test.tsx`.

**Already done in Task 6's fix round (do not redo):** `Suggestion` already has `source?: 'frequency' | 'ai'` and `direction?: 'in' | 'out'` in `web/src/lib/types.ts`, and `suggestionId(s)` in `web/src/lib/categories.ts` (counterpartyKey plus direction) keys every card in `Categorieen.tsx` and `CategorieenLijst.tsx`. **Also fix here:** `suggestionFor` in `web/src/lib/categories.ts` (used by `TransactieDetail.tsx`) looks a suggestion up by `counterpartyKey` only and takes the first match; with an `in` and an `out` AI item for one key an uncategorised row can be pre-offered the other direction's category. It must also match the row's direction (sign of the amount: negative = `out`, positive = `in`; a frequency item has no direction and matches either) — add a test. Also make the `suggestionId` separator one that `Normalise` can never produce (a tab), so a key ending in ` in`/` out` cannot collide, with a one-line test.

**Interfaces:** `interface AIStatus { enabled: boolean; provider?: string; model?: string; leavesNetwork?: boolean; ready?: boolean }`; `api.aiStatus(signal?)` → `GET /api/ai/status`.
- [ ] **Step 1: Failing tests:** in `Categorieen.test.tsx` an AI item shows "Voorstel van AI" and "Nieuwe tegenpartij · 2 transacties wachten", shows no percentage or meter, no "Maak regel" button, keeps "Alleen bevestigen"; in `Meer.test.tsx` with status enabled and `leavesNetwork` a row "Categoriesuggesties" with the sub "via Google Gemini · namen en mededelingen worden naar die dienst gestuurd", with `leavesNetwork` false "via lokaal model · blijft op je eigen netwerk" (labels: `gemini` Google Gemini, `openai` OpenAI, `custom` eigen server, `local` lokaal model, otherwise the provider text), and no row when disabled or the call fails.
- [ ] **Step 2:** Run `cd web; npx vitest run src/pages/Categorieen.test.tsx src/pages/Meer.test.tsx` → FAIL.
- [ ] **Step 3:** Implement in the existing card and `geld` list; reuse `Icon name="info"`.
- [ ] **Step 4:** Run the same command → PASS. **Step 5:** Commit "saldo-ai: web".

### Task 11: Demo and docs
**Files:** Modify `server/internal/demo/demo.go` and `demo_test.go`, `docs/architecture.md`, `docs/security-baseline.md`, `saldo/DOCS.md`, `plan/README.md`; create `plan/v1.4-saldo-ai/README.md`.
- [ ] **Step 1: Failing test** `TestDemoOffersAnAISuggestion`: in the demo story Bert's `GET /api/suggestions` holds an item with `source:"ai"`. Seed one `ai_suggestions` row for an existing open demo row whose counterparty has no history; add one invented row if none exists.
- [ ] **Step 2:** Run `go test ./internal/demo/ -run TestDemoOffersAnAISuggestion -count=1` → FAIL. **Step 3:** Implement the seed.
- [ ] **Step 4:** Run → PASS. Write the docs: `architecture.md` (packages `ai`, `aigateway`, the second add-on, import rule "`ai` imports `ledger` and `categorise`, nothing imports `ai` except `server` and `cmd`"), `security-baseline.md` (a section "saldo-ai (1.4)": shared secret, no redirects, masking, caps, what is never sent, accepted: any add-on on the network can reach the gateway but needs the secret; names of people in free text), `saldo/DOCS.md` (the two options), version README for 1.4 with the phases and the real-server checklist below; mark the vX note for MCP and chat unchanged.
- [ ] **Step 5:** Commit "saldo-ai: demo and docs".

### Task 11b: Run the AI step on the sync, not on a timer
**Why:** owner decision 15 Dec 2026 (spec section "When it runs"): no 15-minute polling; at the start of a sync Saldo asks the add-on for its status in parallel with the bank calls; when both are back, the still-uncategorised rows are sent. The pass runs in the background after the sync; the sync never waits for the provider.
**Files:** Modify `server/internal/banklink/banklink.go` (the field), `sync.go`, `nightly.go`, `server/internal/ai/job.go`, `job_test.go`, `server/cmd/saldo/main.go`, the docs Task 11 wrote (`docs/architecture.md`, `docs/security-baseline.md`, `saldo/DOCS.md`, `plan/v1.4-saldo-ai/README.md`, `docs/api.md` if it says "job"/"15 minutes"); tests in `server/internal/banklink/`.

**Interfaces:**
- banklink (consumer-defined, banklink must not import `ai`): `type SyncObserver interface{ SyncStarted(ctx context.Context) (ended func()) }` and the field `Service.Observer SyncObserver` (nil = none). A **round**: `Nightly` starts it lazily, once, at the first connection that is due and about to be synced (a wake-up with nothing due never starts one); `Sync(viewer)` starts it before the loop when the viewer has at least one active connection; `SyncConnection` wraps its single sync. `ended` is called exactly once per round, after the last bank call, also when the sync returned an error, and after the connection claims are released. `SyncStarted` must return quickly and must not block the sync.
- ai: `Service` gains `Ctx context.Context` (the process lifetime context, used for the detached pass) and implements `SyncStarted`: it starts `C.Status` in a goroutine (10 s timeout); the returned `ended` returns at once and never blocks the sync: it starts a goroutine that waits for the status answer and, when `Enabled && Ready`, calls `trigger()`. `trigger` is single-flight: when a pass runs it sets `again` so the pass goes round once more afterwards; otherwise it starts the pass in a goroutine on `Ctx`. A pass loops batches (`Batch`, default 20) via an internal `runBatch` until: no unit is left, `ErrDailyLimit`, three consecutive failures, a batch stored nothing new, or `Ctx` is done; then repeats if `again`. `Run(ctx, now)` (status first, one batch) stays for the tests and as the single-batch primitive; add `Wait()` that blocks until no pass runs (tests and shutdown).
- main.go: remove the `ai-suggest` `sched.Every` and `aiJob`; build the `ai.Service` with `Ctx` set to the process context and assign it to `links.Observer` only when AI is on (secret set and host found, as today). Demo: no observer.

- [ ] **Step 1: Failing tests, banklink:** `TestObserverRounds` with a recording observer: `Nightly` with nothing due → `SyncStarted` never called; one due connection → once, `ended` once after the sync; two due → once; `Sync` (viewer with two connections) → once; `Sync` with no active connection → never; `SyncConnection` → once; a sync that returns an error → `ended` still called once; `ended` is called when the connection claim is free (calling `Sync` from inside `ended` does not deadlock).
- [ ] **Step 2: Failing tests, ai:** `TestPassWaitsForBothThenSends` (status held back by a gated test classifier: no `Classify` before `ended` is called and the status is back); `TestEndedNeverWaitsForTheProvider` (a blocked `Classify` does not block `ended`); `TestEndedNeverWaitsForStatus` (a status call that is held back does not block `ended`, and no `Classify` happens before the status is back); `TestNotReadyNoPass`; `TestOnePassAtATime` (two `ended` while a pass runs → one concurrent pass, then exactly one extra round); `TestBacklogDrainsInBatches` (45 units → three batches, all stored); `TestPassStopsAtDailyLimit`; `TestPassStopsAfterThreeFailures` (no endless loop when nothing is stored); `TestShutdownStopsPass` (`Ctx` cancelled mid-pass, `Wait()` returns, nothing stored for the unit in flight). Existing `TestRun*` keep passing.
- [ ] **Step 3:** Run `go test ./internal/banklink/ ./internal/ai/ -count=1` → FAIL. **Step 4:** Implement. **Step 5:** Run again → PASS, plus `go build ./...`, `go vet` and `gofmt -l` on touched packages. Update the docs wording ("a step that runs after each bank sync", no timer, no `ai-suggest`). **Step 6:** Commit "saldo-ai: run the AI step on the sync".

### Task 11c: Request log page in the add-on
**Spec:** "Request log page in the add-on". Read `server/internal/aigateway/{adapter,server,config,limit}.go`, `server/cmd/saldo-ai/main.go`, `saldo-ai/config.yaml`, `saldo-ai/DOCS.md` first.
**Files:** Modify `server/internal/aigateway/adapter.go` (+test), `server.go` (+test), `config.go` (+test), `server/cmd/saldo-ai/main.go`, `saldo-ai/config.yaml`, the add-on translations (`saldo-ai/translations/{nl,en}.yaml`), `saldo-ai/DOCS.md`, `saldo-ai/CHANGELOG.md` (one line under the existing `## 0.1.0-dev`), `docs/security-baseline.md`, `plan/v1.4-saldo-ai/README.md` (real-server check step for Ingress); create `server/internal/aigateway/reqlog.go` (+test), `server/internal/aigateway/ui.go` (+test) with `ui/index.html` and `ui/app.js` embedded.

**Interfaces:**
- adapter: `Classify` additionally returns the provider's token usage: `type Usage struct{ In, Out *int }` (nil when the provider's response has no `usage.prompt_tokens` / `usage.completion_tokens`); the existing answer check and error mapping do not change.
- reqlog.go: `type Entry struct{ At time.Time; Direction, Outcome, Model string; TokensIn, TokensOut *int; Millis int64; Counterparty, Communication, AnswerID, AnswerPath string; Candidates int }` (text fields empty when text is off); `type Log struct` with `NewLog(size int, showText bool) *Log`, `Record(Entry)`, `Count(kind string)` (for `auth_failed` and `bad_request`, counted not listed), `Snapshot(today int, cap int) Snapshot` where `Snapshot` has the entries newest first and the statistics (calls today/cap, average and max `Millis`, token sums and the number of calls without usage, a count per outcome). Safe for concurrent use. The ring holds 200 entries.
- server.go: the classify handler records every call that reaches the provider step or is refused with 429 (outcome per the spec), timing only the provider call; it records no text unless `showText`. `NewHandler` takes the optional `*Log` (nil = no log, existing tests unchanged).
- ui.go: `NewUIHandler(log *Log, limiter ...) http.Handler` serving only `GET /`, `GET /app.js`, `GET /app.css` and `GET /api/log`, with the guards of the spec section (Supervisor address check on `r.RemoteAddr`, no-store, CSP; the page script uses `textContent` only).
- config.go/main.go: option `show_requests` (bool, default false) read by `LoadConfig`; main starts the Ingress listener on port 8100 next to the API listener on 8099 and shuts both down together.
- `saldo-ai/config.yaml`: `ingress: true`, `ingress_port: 8100`, `panel_icon: mdi:robot-outline`, `panel_title: Saldo AI`, `panel_admin: true`; option `show_requests: false` with schema `bool?`; translations for the option in nl and en. Do NOT change the version.

- [ ] **Step 1: Failing tests (each pins one rule):** adapter: `usage` present → both counts; `usage` absent → both nil; extra unknown fields still accepted. reqlog: ring wraps at 200 and keeps newest first; text fields are empty when `showText` is false and present when true; statistics (average, max, token sums, calls without usage, per-outcome counts) on a fixed set of entries; `Count` kinds; concurrent `Record`/`Snapshot` from several goroutines finishes without a data race panic or lost count. server: answered, none, rejected-foreign-ID, 429, 502 and timeout each record the right outcome and model, a 401 and a 400 only increment their counter, and the log holds no text with text off. ui: a request from any address except `172.30.32.2` gets 403 on both routes; from it `GET /` is 200 HTML, `GET /app.js` is 200 JavaScript, `GET /app.css` is 200 CSS and `GET /api/log` is 200 JSON, all with `Cache-Control: no-store` and the CSP header; any other path or method is 404/405 and there is no classify route; `app.js` contains no `innerHTML`, `outerHTML` or `insertAdjacentHTML`; the JSON of an entry whose counterparty is `<script>x</script>` contains it only as a JSON string; the page and script reference no absolute URL (no leading `/` in fetch).
- [ ] **Step 2:** Run `cd server; go test ./internal/aigateway/ -count=1` → FAIL. **Step 3:** Implement. The page: stats on top (tiles), below them the newest-first list of cards with the question (counterparty, direction, communication) on the left and the answer (category path, outcome) on the right, model, tokens and duration in a footer line; a line "Tekst staat uit (show_requests)" instead of the texts when text is off; refresh button plus auto-refresh every 10 s while the page is open; Dutch labels. **Step 4:** Run again → PASS, plus `go vet ./...` and `gofmt -l` on the touched packages, and `GOOS=linux GOARCH=arm64 go build ./cmd/saldo-ai`. **Step 5:** Docs: DOCS.md (Dutch, what the page shows, the option, that text lives in memory only and only when on, that only HA administrators see it), security-baseline "saldo-ai (1.4)" section (the Ingress listener, its guards, accepted: names of people in free text appear on the page when `show_requests` is on), real-server check step in the version README. **Step 6:** Commit "saldo-ai: request log page".

### Task 12: Release plumbing, versions and the full gate
**Files:** Modify `.github/workflows/release.yml`, `.github/workflows/ci.yml`, `saldo/config.yaml`, `server/cmd/saldo/main.go`, `web/package.json`, `web/package-lock.json`, `saldo/CHANGELOG.md`; create nothing else.
- [ ] **Step 1: `release.yml`** takes an input `addon` (`saldo` or `saldo-ai`): version from `<addon>/config.yaml`, notes from `<addon>/CHANGELOG.md`, image `ghcr.io/<owner>/<addon>`, Dockerfile `Dockerfile` or `saldo-ai/Dockerfile` (context `.`), tag `v<version>` for `saldo` and `saldo-ai-v<version>` for `saldo-ai`, the migration-needs-backup check only for `saldo`; `-dev` versions still skip. **`ci.yml`:** the `image` job builds both Dockerfiles for both platforms without pushing; the `release` job runs once per add-on (matrix).
- [ ] **Step 2: Versions (the step that is always forgotten):** Saldo `1.4.0` in `saldo/config.yaml`, the `version` var and its usage comment in `server/cmd/saldo/main.go`, `web/package.json` and `web/package-lock.json`; `saldo/CHANGELOG.md` gets `## 1.4.0` with the AI suggestions and a line telling to **take a backup first (migration 0030)**; `saldo-ai/CHANGELOG.md` has `## 0.1.0-dev`.
- [ ] **Step 3: Full gate:** `cd server; go vet ./...; gofmt -l .; go test ./... -count=1` → no output from gofmt, all `ok`. `cd web; npm run typecheck; npm test; npm run build` → pass. `docker build -f saldo-ai/Dockerfile .` if Docker is available.
- [ ] **Step 4: Commit** "saldo-ai: release plumbing and 1.4.0".

---

## Real-server check (owner; gates `saldo-ai` 0.1.0)
0. Merging this branch releases Saldo 1.4.0 (AI stays off: `ai_secret` is unset). The store then lists "Saldo AI 0.1.0-dev", which cannot be installed yet because no image exists. Publish it: GitHub > Actions > Release > Run workflow > add-on `saldo-ai`, tick `allow_dev` (image `ghcr.io/<owner>/saldo-ai:0.1.0-dev`, no tag, no release). A new ghcr package starts private: set its visibility to Public (GitHub > your profile > Packages > saldo-ai > Package settings), or Home Assistant cannot pull it. Then reload the add-on store and install Saldo AI.
1. Install `saldo-ai`, set `provider: gemini`, a pinned `model`, `api_key`, a `shared_secret`, start it; the log shows a status line, no key.
2. In Saldo's options set `ai_secret` to the same value; open Meer: the "Categoriesuggesties" row names Google Gemini.
3. Read Saldo's hostname on its Info tab (`<hash>-saldo`); confirm `<hash>-saldo-ai` resolves (else set `ai_host`).
4. Press "Sync now" in Saldo (or wait for the nightly sync); a little later an AI suggestion shows under Categorieën for a new counterparty; confirm one.
5. Open "Saldo AI" in the Home Assistant sidebar (Ingress): the page loads with the statistics; the cards show tokens and durations after a sync; set `show_requests: true`, restart the add-on, run "Sync now" and check that the question and the answer appear. The Ingress listener must refuse everyone but Home Assistant. Opening port 8100 from another machine proves nothing (the port is not published); the real check is from another add-on on the internal network, for example the SSH add-on: `curl -i http://<hash>-saldo-ai:8100/` must answer 403, and "Saldo AI" in the sidebar must open the page.
6. Then set `saldo-ai/config.yaml` to `0.1.0` (and its CHANGELOG heading) and merge to release it. After that first real release, check that the package is still public.

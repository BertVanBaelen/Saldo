# Saldo side of home-ai Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This is **plan B of two** and runs **after** plan A ([2026-12-16-home-ai-gateway.md](2026-12-16-home-ai-gateway.md)): it needs the golden files of contract v1 that plan A's Task 2 and Task 4 produce.

**Goal:** Make Saldo a client of the separate `home-ai` add-on: Saldo speaks contract v1 (`/v1/choose`), `ai_host` becomes required, the test coupling to the gateway code disappears, the gateway code and its add-on folder leave this repository, and every document and string names `home-ai`.

**Architecture:** The domain types `ai.Req`, `ai.Candidate` and `ai.Answer` stay as the job uses them; only `ai.HTTP` (the wire edge) changes: it encodes a `Req` as `{fields, options}` with decimal string ids and decodes `{choice}`. The tests replay the contract's golden files, copied into this repository, instead of importing the gateway.

**Tech Stack:** Go 1.27, React/TypeScript (strings only), GitHub Actions (restore the single-add-on files), Markdown.

**Spec:** `docs/superpowers/specs/2026-12-16-home-ai-generalisation-design.md` and the contract at `D:/Data/BV10538/code/home-ai/docs/contract-v1.md` with its golden files in `D:/Data/BV10538/code/home-ai/contract/v1/`.

**Working copy:** this repository, branch `v1.4-saldo-ai`.

## Global Constraints

- Contract v1 exactly as in `home-ai/docs/contract-v1.md`: `POST /v1/choose` body `{"fields":{"counterparty","communication","direction"},"options":[{"id":"<decimal>","label":"<path>"}]}`; answer `{"choice":"<id>"}` or `{"choice":null}`; `GET /v1/status` with `contract` equal to `1`; errors `{"error":"<code>"}`; `429 daily_limit` is `ai.ErrDailyLimit` and stores nothing.
- Saldo keeps its domain types (`ai.Req`, `ai.Candidate{ID int64, Path string}`, `ai.Answer{CategoryID int64}`, `ai.Classifier`, `ai.Fake`) and the job's behaviour. Nothing about masking, the 90 days, the 300 calls, the units, the suggestion list or the confirm route changes.
- Option ids are the decimal form of the category id (`strconv.FormatInt(id, 10)`); an answer id is accepted only if it parses as a base-10 int64 **and** equals the decimal form of an offered id (so `07`, `+7`, `7.0` and ` 7` are refused).
- `ai_host` is a bare host name or IPv4 address: labels of `a-z`, `0-9` and `-` (not starting or ending with `-`) separated by dots, at most 253 characters in total, no scheme, port, path, space or underscore. Empty or invalid means the AI is off with one warning at start; Saldo still starts.
- The gateway speaks another contract version (`contract` not `1`) is an error that reaches Saldo's log as the existing "ai: add-on status unavailable" warning: fixed phrase, no host, no secret, no body.
- The secret never appears in an error, a log line, `%v` or JSON of any Saldo type (the redaction methods of `ai.HTTP` and `config.AI` stay).
- Documentation: Dutch only in `saldo/DOCS.md` and `saldo/translations/nl.yaml`; everything else English. Saldo's version stays `1.4.0`; nothing here releases anything, and nothing is pushed.
- Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Id round trip** (Task 1): ids `0`, negative, `9223372036854775807`, an answer of `"7x"`, `"07"`, `""`, `7` (a number, not a string) and an id that was not offered: all `errUnreadable`, never stored.
2. **`ai_host` input** (Task 1): `http://x`, `x:8099`, `x/y`, `x y`, `x_y`, `-x`, a 254-character name, an IPv6 literal: AI off with the warning; a plain name, a dotted name and an IPv4 address: on.
3. **A gateway of another contract version, or an old 0.1.0-dev one** (Task 1): status without `contract` or with `2` is an error and not "ready"; unknown extra fields in a good status are ignored.
4. **A leftover reference to the removed code** (Task 2): the build, vet and the whole suite pass with the gateway gone; no workflow or document still points at `saldo-ai/` or `aigateway`.
5. **Docs that still promise the old shape** (Task 3): the install instructions must name the second repository and `ai_host`; nothing may say the host is derived.

---

### Task 1: Saldo's client speaks contract v1; `ai_host` is required

**Files:**
- Create: `server/internal/ai/testdata/contract/v1/*.json` (copies of the golden files from the `home-ai` working copy), `server/internal/ai/testdata/contract/v1/CONTRACT` (one line: `contract 1, copied from BertVanBaelen/home-ai at <commit sha>`), `server/internal/ai/contract_test.go`, `server/internal/ai/host.go`, `server/internal/ai/host_test.go`.
- Modify: `server/internal/ai/client.go`, `client_test.go`, `mask_test.go`, `server/cmd/saldo/main.go`, `server/internal/config/config.go`, `config_test.go`, and every Go comment or log string in `server/internal` and `server/cmd/saldo` that names the add-on `saldo-ai` (comments and strings only).
- Delete: `DeriveHost` and `TestDeriveHost`.

**Interfaces:**
- Consumes (plan A): the golden case format of its Task 2 (`name`, `method`, `path`, `auth`, `request`, `rawRequest`, `provider`, `state`, `status`, `response`).
- Produces:

```go
// client.go
type Status struct { Contract int `json:"contract"`; Enabled bool; Provider, Model string; LeavesNetwork, Ready bool }   // json tags as today plus contract
var errIncompatible = errors.New("ai: add-on speaks another contract version")
func encodeChoose(r Req) ([]byte, error)        // the exact body of POST /v1/choose; used by HTTP.Classify and by mask_test.go
func (h HTTP) Classify(ctx context.Context, r Req) (Answer, error)   // POST /v1/choose
func (h HTTP) Status(ctx context.Context) (Status, error)            // GET /v1/status; Contract != 1 is errIncompatible
// host.go
func ValidHost(s string) bool                   // the ai_host rule of the Global Constraints
```

- [ ] **Step 1: Copy the golden files** from `D:/Data/BV10538/code/home-ai/contract/v1/` into `server/internal/ai/testdata/contract/v1/` with the `CONTRACT` note (the home-ai commit sha from `git -C D:/Data/BV10538/code/home-ai rev-parse --short HEAD`).
- [ ] **Step 2: Write failing tests.** (a) `contract_test.go`: for every golden case with `auth: "client"` and a path under `/v1/`: an `httptest` server replays the case's `status` and `response` after checking the method, the path, the header `Authorization: Bearer <test secret>` and, for `choose_*` and `err_*` cases that carry a `request`, that the body the client sent is JSON-equal to the case's `request` (the test builds the `Req` by mapping the case's fields and options back: id string to `int64`, label to `Path`). Expectations: `status_ready` gives a `Status` with `Contract 1`, `Ready true`; `status_off` gives `Enabled false`; `choose_answered` gives that category id; `choose_none`, `choose_answer_not_offered` and `choose_hostile_text` give `Answer{}` with no error; `err_daily_limit` is `errors.Is(err, ErrDailyLimit)`; every other error case is an error whose text holds neither the secret nor the response body. (b) `client_test.go`: the old classify-shaped tests are rewritten for `/v1/choose` (method, path, host and port 8099, headers, body size cap, redirect refusal, timeouts, the 64 KiB answer cap); id round trip table (Review Focus 1); a status without `contract` and one with `contract: 2` give `errIncompatible`; a status with extra unknown fields is fine; the `HTTP` redaction tests stay. The end-to-end test against the gateway code (`TestHTTPAgainstTheGateway`) is **deleted** together with the `aigateway` import. (c) `mask_test.go`: the test that checks the masked text inside the JSON sent to the add-on uses `encodeChoose`. (d) `host_test.go`: the table of Review Focus 2. (e) `main.go` is exercised through the existing way tests cover it; if there is none, move the host decision into a small function `aiHost(cfg config.AI) (string, bool)` and test it: valid host gives it back; empty or invalid gives false. Run them: FAIL.
- [ ] **Step 3: Implement.** `Classify` builds the body with `encodeChoose` (field order and names as in the contract; `direction` as given by `Req.Direction`), calls `/v1/choose`, decodes `{"choice": …}` with the strictness of the Global Constraints, keeps `{"choice":null}` as `Answer{}`, and keeps the existing `ErrDailyLimit` handling. Remove `DeriveHost`. `main.go`: `ai_host` empty or `!ValidHost` means: one warning ("ai_secret is set, but ai_host is missing or is not a host name: AI suggestions are off; enter the host name of the Home AI add-on as ai_host (the Home AI page shows it)") and no AI step. `config.AI` comments say the host is required. Replace `saldo-ai` by `home-ai` in comments and log strings (`"AI suggestions are on: the home-ai add-on is asked after each bank sync"`).
- [ ] **Step 4: Run** `go build ./...`, `go vet ./...`, `gofmt -l .` and `go test ./internal/ai/ ./internal/config/ ./cmd/... -count=1`: PASS and clean. (The gateway package still exists in this repository until Task 2; nothing imports it any more.)
- [ ] **Step 5: Commit:** `saldo: speak contract v1 to the home-ai add-on; ai_host is required`.

---

### Task 2: Remove the gateway from this repository; restore the single-add-on pipeline

**Files:**
- Delete: `saldo-ai/`, `server/internal/aigateway/`, `server/cmd/saldo-ai/`.
- Modify: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`.

**Interfaces:**
- Consumes: Task 1 (nothing imports `aigateway` any more).
- Produces: a repository whose pipeline is the one on `main` unless the branch changed it for a reason other than `saldo-ai`.

- [ ] **Step 1: Inspect** `git diff main..HEAD -- .github` and list every hunk with its reason. A hunk exists only for `saldo-ai` when it adds the second add-on (matrix, `addon` input, `allow_dev`, tag prefix `saldo-ai-v`, `--latest=false`, the saldo-ai build step, the dependabot entry, concurrency per add-on, `--match 'v[0-9]*'` in `git describe`). Put the list in the report.
- [ ] **Step 2: Restore.** For each of the three files take the `main` version (`git show main:<path>`), then re-apply any hunk that has another reason (say which). Expected: all three equal `main`.
- [ ] **Step 3: Delete** the three paths with `git rm -r`.
- [ ] **Step 4: Verify.** `go build ./...`, `go vet ./...`, `gofmt -l .`, `go test ./... -count=1` pass from `server/`; the three workflow and dependabot files parse as YAML and `git diff main..HEAD -- .github` is empty (or only the justified hunks); `git grep -n "aigateway"` finds nothing in `server/`; `git grep -n "saldo-ai"` outside `docs/`, `plan/`, `analysis.md`, `saldo/` and `web/` finds nothing.
- [ ] **Step 5: Commit:** `remove the saldo-ai gateway and restore the single-add-on pipeline; it lives in BertVanBaelen/home-ai`.

---

### Task 3: Documentation, translations and strings

**Files (find each by content; the list is from a `grep` of the word `saldo-ai`):** `saldo/DOCS.md` (Dutch), `saldo/CHANGELOG.md` (the 1.4.0 entry), `saldo/config.yaml` (comments on `ai_secret` and `ai_host`), `saldo/translations/nl.yaml` and `en.yaml`, `analysis.md` (13.7 and the AI mentions), `docs/api.md`, `docs/architecture.md`, `docs/security-baseline.md` (the "saldo-ai (1.4)" section), `docs/local-testing.md` if it names the add-on, `plan/README.md`, `plan/v1.4-saldo-ai/README.md`, `plan/vX-later/README.md`, `web/src/lib/api.ts`, `types.ts`, `categories.test.ts`, `pages/Categorieen.tsx`, `Categorieen.test.tsx`, `Meer.tsx`, `Meer.test.tsx` (strings and comments only), and the comment in `server/internal/db/migrations/0030_ai_suggestions.sql` only if it names the add-on (comment text only; no statement changes).

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: documents that say, in this order, what a Saldo installer must do: add the second repository `https://github.com/BertVanBaelen/home-ai` in Home Assistant, install Home AI, choose a provider and key there, add a client entry (`name`, `secret` of at least 16 characters, profile `saldo-categorise`), enter the same secret as Saldo's `ai_secret` and Home AI's host name as `ai_host`.

- [ ] **Step 1: `saldo/DOCS.md`** (Dutch): rewrite the AI section for the above: what Saldo sends (unchanged), what it never sends (unchanged), that Home AI is a separate add-on in a separate repository, the installer's responsibility, `ai_host` required and where to read it (the Home AI page header and its start-up log line), troubleshooting by symptom including the new log line "ai: add-on status unavailable" (wrong secret, wrong host, add-on stopped, another contract version), the known limits as they are today. No sentence may say the host is derived.
- [ ] **Step 2: Translations and config comments:** `ai_secret` ("must equal the secret of the Saldo entry in Home AI's clients") and `ai_host` ("host name of the Home AI add-on; required when ai_secret is set") in Dutch and English.
- [ ] **Step 3: `saldo/CHANGELOG.md` (1.4.0):** the AI line says suggestions come from the separate Home AI add-on (`BertVanBaelen/home-ai`); the backup line for migration 0030 stays.
- [ ] **Step 4: Architecture and security.** `docs/architecture.md` and `docs/security-baseline.md`: the data flow is Saldo to the Home AI add-on (separate repository) to the provider; Saldo holds no provider key; the gateway's own guarantees now live in `home-ai/docs/contract-v1.md` (link by name, not by local path); the rows that listed the gateway's code, its pipeline and its Ingress page move to a sentence pointing there; Saldo's side (masking, what is sent, per-viewer read path, the `ai_host` rule, the status warning) stays complete. `analysis.md` 13.7 describes one add-on again; the AI paragraphs name Home AI.
- [ ] **Step 5: `plan/` folders.** `plan/v1.4-saldo-ai/README.md`: a decision "D-home-ai: the gateway moved to its own repository (16 December 2026)", the status table updated (1.4-3 done on the Saldo side), the owner's real-server checklist replaced by a pointer to `home-ai/docs/real-server-check.md` plus the Saldo-side steps (set `ai_host`, `ai_secret`, watch a sync, confirm a suggestion); `plan/README.md` and `plan/vX-later/README.md` use the new name.
- [ ] **Step 6: Old design history.** At the top of `docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md` and `docs/superpowers/plans/2026-12-15-saldo-ai-addon.md` add one line each: "Partly superseded: the gateway moved to its own repository as Home AI; see 2026-12-16-home-ai-generalisation-design.md. The Saldo side described here still holds." Do not edit anything else in them.
- [ ] **Step 7: Strings in code and web.** Replace `saldo-ai` by `home-ai` in the web files and Go comments listed above where the text names the add-on; update the matching tests' expected strings; **no behaviour changes**.
- [ ] **Step 8: Verify.** `git grep -n "saldo-ai"` finds only the two old history documents of Step 6, the 2026-12-16 specs and plans (which explain the rename), and `plan/` history lines that say the gateway "was called saldo-ai"; `git grep -n -i "derive"` finds nothing about the host; the full Go gate (`go build`, `go vet`, `gofmt -l`, `go test ./... -count=1` from `server/`) and the web gate (`npm run typecheck`, `npm test`, `npm run build` from `web/`) pass; the report lists the greps' output.
- [ ] **Step 9: Commit:** `docs and strings: the AI add-on is Home AI in its own repository`.

---

## Self-review (done by the planner)

- **Spec coverage.** Test decoupling (Task 1, golden files; the import is gone); `ai_host` required and the derivation removed (Task 1); contract v1 on Saldo's side (Task 1); removal of the code and the add-on folder and the restored pipeline (Task 2); every document, translation and string (Task 3). The spike, the first push and the real-server check are the owner's.
- **Type consistency.** `encodeChoose`, `errIncompatible`, `ValidHost`, `Status.Contract` and `aiHost` are defined in Task 1 and only used there or in Task 3's wording; the domain types are untouched.
- **Proportion.** Saldo's behaviour does not change; the plan is edge code, tests, removal and wording.

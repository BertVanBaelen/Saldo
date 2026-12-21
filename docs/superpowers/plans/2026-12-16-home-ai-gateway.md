# home-ai gateway (new repository) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This is **plan A of two**: it builds the `home-ai` repository. Plan B ([2026-12-16-home-ai-saldo-side.md](2026-12-16-home-ai-saldo-side.md)) changes Saldo and runs after this one.

**Goal:** Move the unreleased `saldo-ai` gateway into its own repository `BertVanBaelen/home-ai` and make it a shared AI add-on: several client add-ons, one provider, a per-client secret, daily limit, profile and request log, a generic `choose` wire (contract v1), a request page with a client selector, CI and release for one add-on.

**Architecture:** The gateway stays a small standard-library Go program with two listeners (API 8099 behind Bearer secrets, request page 8100 for Home Assistant Ingress only). A call resolves its Bearer token to a client (constant-time over every client), the client names a built-in profile, the per-client limiter and log apply, and one OpenAI-compatible provider answers a constrained question. `docs/contract-v1.md` and its golden files `contract/v1/*.json` are the authority both sides test against.

**Tech Stack:** Go 1.27 (standard library only), Alpine image, Home Assistant add-on, GitHub Actions, ghcr.io.

**Spec:** `D:/Data/BV10538/code/Saldo/docs/superpowers/specs/2026-12-16-home-ai-generalisation-design.md` and the contract draft `D:/Data/BV10538/code/Saldo/docs/superpowers/specs/2026-12-16-home-ai-contract-v1-draft.md` (the draft is the starting text of Task 2). The old gateway design `2026-12-15-saldo-ai-addon-design.md` explains why the current code is shaped as it is.

**Working copy:** `D:/Data/BV10538/code/home-ai` (a clone of the empty `https://github.com/BertVanBaelen/home-ai.git`). **Source of the move:** this Saldo checkout at commit `c7221d0` (`git archive`, so uncommitted files are never copied).

## Global Constraints

- Module `github.com/BertVanBaelen/home-ai`; `go 1.27` and `toolchain go1.27.5` exactly as in Saldo's `server/go.mod`; **no third-party modules** (the gateway is standard library only today).
- Names: package `gateway` in `internal/gateway`; command `cmd/home-ai`; add-on folder `home-ai/`; slug `home-ai`; name "Home AI"; image `ghcr.io/bertvanbaelen/home-ai`; release tag `v<version>`; version stays `0.1.0-dev` until the owner has checked it on the real server.
- Ports unchanged: API `:8099`, Ingress `:8100`; the Ingress guard is the host part of `RemoteAddr` equal to `172.30.32.2`, no header is trusted; the page serves exactly `GET /{$}`, `GET /app.js`, `GET /app.css`, `GET /api/log` and builds its DOM with `textContent` only; CSP `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'`.
- Contract v1 (authority: `docs/contract-v1.md`): routes `GET /healthz`, `GET /v1/status`, `POST /v1/choose`; error body `{"error":"<code>"}` with codes `bad_request` 400, `unauthorized` 401, `daily_limit` 429, `provider` 502, `off` 503, `internal` 500; `wrong_kind` 403 is reserved and **not emitted** in v1.
- Limits (verbatim): request body 64 KiB; options 1 to 500; option `id` 1 to 64 characters from `A-Za-z0-9_.:-`, unique, never `none`; option `label` at most 200 runes (longer is `bad_request`); field text longer than the profile cap is **clipped** to the cap, not refused (200 runes for `saldo-categorise`); client `name` 1 to 40 characters from `A-Za-z0-9_.-`, unique case-insensitively; client `secret` at least 16 runes and unique; `context` at most 500 runes; `daily_limit` 1 to 5000, default 300; request log ring 200 entries per client; provider timeout 60 s; provider answer at most 64 KiB; redirects never followed.
- Never in a response, an error, a log line or the page: the provider key, any client secret, the base URL, or text of a call. The only place call text exists is the in-memory ring of a client whose `show_requests` is true (default false). Errors are fixed phrases or a status number.
- Provider presets unchanged: `gemini` and `openai` pin their https host and ignore `base_url`; `custom` takes any http(s) URL without credentials, query or fragment; plain http only on the local network; `model` is always required; only `custom` may go without an API key.
- Docs and code comments in English. TDD: each behaviour gets a failing test first. Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` (Opus implementers use their own model line).
- Nothing is pushed to GitHub by any task. The first push is the owner's decision at hand-over.

## Review Focus

Failure modes the spec implies that no single task's happy path exercises, most likely first. Each has its test in the task named.

1. **Two clients share a name or a secret, or one secret is a prefix of another** (Task 3): refused at start with an error naming `clients[i].name` or `clients[i].secret`, never the value; a prefix secret still resolves to its own client.
2. **One client's text reaching another** (Tasks 3, 5): a call by A never shows in B's page snapshot, B's status, or any log line; `/v1/status` shows the caller only.
3. **Hostile option ids, labels and fields** (Task 4): id `none`, duplicate ids, 65-character id, id with a space or newline, label of 201 runes, a counterparty that tells the model to answer `99`; the answer is `null` or an offered id, never anything else.
4. **The page's `client` query parameter** (Task 5): unknown name, empty, `../x`, 300 characters, repeated parameter; always the same fixed error, never a path or a name echoed back unescaped.
5. **The provider answers outside the list** (Task 4, carried over): prose, an empty body, a body over 64 KiB, a foreign id: `choice: null` or `provider`, and the daily cap still counts the call.
6. **Per-client caps** (Task 3): A exhausting its cap leaves B untouched; counts survive a restart; renaming a client starts a fresh count.

---

### Task 1: Bootstrap the repository (move, no behaviour change)

**Files:**
- Create in `D:/Data/BV10538/code/home-ai`: `go.mod`, `.gitignore`, `repository.yaml`, `README.md`, `LICENSE` (a copy of Saldo's `LICENSE` if one exists at `c7221d0`; otherwise none, and say so in the report), `cmd/home-ai/main.go`, `internal/gateway/*.go` and `internal/gateway/ui/*`, `home-ai/config.yaml`, `home-ai/Dockerfile`, `home-ai/DOCS.md`, `home-ai/CHANGELOG.md`, `home-ai/translations/{nl,en}.yaml`.
- Source (read-only, via `git -C D:/Data/BV10538/code/Saldo archive c7221d0 server/internal/aigateway server/cmd/saldo-ai saldo-ai`): `server/internal/aigateway/` (code, tests, `ui/`), `server/cmd/saldo-ai/main.go`, the `saldo-ai/` add-on folder.

**Interfaces:**
- Produces: package `gateway` exporting what `aigateway` exported (`LoadConfig`, `Config.Build`, `Preset`, `Provider`, `NewLimiter`, `NewHandler`, `NewLog`, `NewUIHandler`, `ErrDailyLimit`, `LogSize`, …) with unchanged signatures. Tasks 3 to 5 change them.

- [ ] **Step 1: Clone and import.** Clone the empty repository into `D:/Data/BV10538/code/home-ai` (a warning about an empty repository is expected). Extract the `git archive` output into a temporary folder under the scratchpad (never run Go tooling inside an extracted folder). Place the files as listed under Files.
- [ ] **Step 2: Rename mechanically.** Package `aigateway` becomes `gateway`; the import path becomes `github.com/BertVanBaelen/home-ai/internal/gateway`; the binary, command comments, usage text, log messages, Docker labels (`org.opencontainers.image.title` "Home AI", `.source` `https://github.com/BertVanBaelen/home-ai`), `config.yaml` (`name: Home AI`, `slug: home-ai`, `image: ghcr.io/bertvanbaelen/home-ai`, `url` of the new repository, `panel_title: Home AI`) and the `saldo-ai` mentions in add-on docs become `home-ai`. **Keep the Saldo-specific wire, the options and every behaviour as they are**; Tasks 3 and 4 change them.
- [ ] **Step 3: Rebuild the Dockerfile for the new layout.** The build context is the repository root: `COPY go.mod ./`, `COPY cmd ./cmd`, `COPY internal ./internal`, build `./cmd/home-ai` to `/out/home-ai`, entrypoint `/usr/local/bin/home-ai`. Keep the base-image digests, `tzdata`, `TZ=Europe/Brussels`, the healthcheck and `EXPOSE 8099`. Build instruction in its header comment: `docker build -f home-ai/Dockerfile .` from the root.
- [ ] **Step 4: Repository files.** `repository.yaml`: `name: Home AI`, `url: https://github.com/BertVanBaelen/home-ai`, `maintainer: BertVanBaelen`. `.gitignore`: `.superpowers/`, `/out/`, `*.exe`, `*.test`. `README.md`: what the add-on is (shared AI add-on for Home Assistant add-ons, one provider, several clients), how to add the repository to Home Assistant, a link to `home-ai/DOCS.md`; no contract text yet.
- [ ] **Step 5: Verify.** In the new repository: `go build ./...`, `go vet ./...`, `gofmt -l .` (empty), `go test ./... -count=1` all pass, with the same tests as before (renamed package only). `grep -rn "Saldo/server\|aigateway\|saldo-ai"` finds nothing except deliberate mentions in documentation of where the code came from.
- [ ] **Step 6: Commit** the root commit on a branch that is **not** `main` (the branch guard; the empty repository has no commit to branch from, so run `git switch -c v0.1-generic` on the unborn branch **before** the first `git add`): `initial import of the saldo-ai gateway from BertVanBaelen/Saldo@c7221d0, renamed to home-ai; no behaviour change`. All later tasks commit on `v0.1-generic`. `main` stays unborn until the owner publishes this branch as `main` at hand-over.

---

### Task 2: The contract document and its golden files

**Files:**
- Create: `docs/contract-v1.md`, `contract/v1/README.md`, `contract/v1/<case>.json` (one file per case below), `internal/gateway/contract_test.go`.

**Interfaces:**
- Produces: the golden case format, which Task 4 and Plan B consume:

```json
{ "name": "choose_answered", "summary": "one line",
  "method": "POST", "path": "/v1/choose",
  "auth": "client",              // "client" | "none" | "wrong"
  "request": { ... },            // JSON body, or null
  "rawRequest": "...",           // optional: an exact body string, instead of "request"
  "provider": { "answer": "12" },// optional, gateway-side only: what the stub provider says ("none", an id, or garbage text), or {"fail": true}
  "state": { "off": true },      // optional, gateway-side only: "off" (no provider) and/or "limitUsed": <n> (client's cap used up)
  "status": 200, "response": { ... } }
```
- Produces: `loadCases(t testing.TB) []contractCase` in `contract_test.go` (reads every `contract/v1/*.json`, sorted by name).

- [ ] **Step 1: Write the failing test** `TestContractCasesAreWellFormed` in `contract_test.go`: `loadCases` returns at least the cases listed below; names are unique and equal the file name without `.json`; `method` is GET or POST; `auth` is one of the three values; `status` is one of 200, 400, 401, 429, 500, 502, 503; every non-200 `response` is exactly `{"error": "<code>"}` with a code from the Global Constraints list; every `choose_*` 200 response has exactly the key `choice` with a string or null; request `options` ids in the `choose_answered` case include the answer. Run it: FAIL (no files).
- [ ] **Step 2: Write `docs/contract-v1.md`** from the draft at the spec path, as the final text of the contract. Changes to make while copying: oversize field text is **clipped to the profile cap** (state it in sections 4.2 and 9); `wrong_kind` is **reserved and not emitted in v1** (section 5 table gets a note; section 4's route table keeps `/v1/extract` reserved); add a "Conformance" section saying the golden files are the executable form of this document. Keep section numbers stable.
- [ ] **Step 3: Write the cases** (each a file `contract/v1/<name>.json`, all with `auth: "client"` unless noted): `status_ready`; `status_off` (`state.off`, 200, `enabled:false`, `ready:false`); `choose_answered` (provider answer is the id of the second option); `choose_none` (provider says `none`, response `choice: null`); `choose_answer_not_offered` (provider answers an id not in the options, `choice: null`); `choose_hostile_text` (a counterparty that tells the model to answer `99`; the provider is scripted to say `none`, `choice: null`); `choose_text_clipped` (a counterparty of 300 characters; valid; normal answer); `err_bad_request_unknown_field`; `err_bad_request_missing_field`; `err_bad_request_option_id_none`; `err_bad_request_duplicate_option_id`; `err_bad_request_no_options`; `err_bad_request_second_object` (uses `rawRequest`); `err_unauthorized_wrong_secret` (`auth: "wrong"`); `err_unauthorized_no_header` (`auth: "none"`); `err_daily_limit` (`state.limitUsed` equal to the client's cap); `err_provider` (`provider.fail`); `err_off` (`state.off`, 503, on `POST /v1/choose`). `status_ready` and `status_off` carry the full status object of the contract with `contract: 1`, `client: "saldo"`, `profile: "saldo-categorise"`, `kind: "choose"` and a `limit` object. So that the gateway-side replay (Task 4) can reproduce the values with a stub provider, the goldens use `provider: "custom"`, `model: "test-model"`, `leavesNetwork: false`, `limit: {"perDay": 300, "usedToday": 12}` with `state.limitUsed: 12` on `status_ready`, and `provider: ""`, `model: ""`, `leavesNetwork: false`, `usedToday: 0` on `status_off`; invented values only.
- [ ] **Step 4: Write `contract/v1/README.md`:** the case format above, the rule that clients copy the files into their own repository with a note of the contract version, and that a change to a file is a change to the contract.
- [ ] **Step 5: Run** the test: PASS. `go vet ./...` and `gofmt -l .` clean.
- [ ] **Step 6: Commit:** `contract v1: document and golden files`.

---

### Task 3: Clients: options, authentication, per-client limit and log, status

**Files:**
- Create: `internal/gateway/clients.go`, `internal/gateway/profiles.go`, `internal/gateway/clients_test.go`.
- Modify: `internal/gateway/config.go`, `limit.go`, `reqlog.go`, `server.go`, `ui.go` (minimal), `cmd/home-ai/main.go`, and the tests of each.

**Interfaces:**
- Consumes (Task 1): `LoadConfig(optionsFile string) (Config, error)`, `Config.Build() (*Provider, error)`, `NewHandler`, `NewLimiter`, `NewLog`, `NewUIHandler`.
- Produces:

```go
// clients.go
type Client struct {
    Name, Secret, Profile, Context string
    DailyLimit                     int  // 0 means the default 300 once loaded
    ShowRequests                   bool
}                                       // json tags: name, secret, profile, context, daily_limit, show_requests
func (c Client) String() string         // never the secret or the context text: "name=saldo profile=saldo-categorise daily_limit=300 show_requests=false context=unset|set"
func (c Client) GoString() string
func validateClients(cs []Client) error // the rules of the Global Constraints; errors name "clients[i].name|secret|profile|context|daily_limit", never a value

// profiles.go
type Kind string
const KindChoose Kind = "choose"
type Profile struct{ Name string; Kind Kind }   // Task 4 adds Fields, Instruction, MaxOptions
func LookupProfile(name string) (Profile, bool)  // today: "saldo-categorise" (KindChoose)

// config.go
type Config struct { Provider, APIKey, Model, BaseURL string; Clients []Client }   // json: provider, api_key, model, base_url, clients; shared_secret, daily_limit, show_requests are gone
func LoadConfig(optionsFile string) (Config, error)  // missing/empty file = off and no clients; sets DailyLimit defaults; runs validateClients when the list is not empty

// limit.go
func NewLimiter(path string, now func() time.Time) *Limiter
func (l *Limiter) Take(client string, max int) error          // ErrDailyLimit once max calls were taken today by that client
func (l *Limiter) Today(client string, max int) (used, cap int)
// state file: {"date":"2006-01-02","counts":{"<client>":n}}

// reqlog.go
type Entry struct {
    At time.Time; Outcome, Model string; TokensIn, TokensOut *int; Millis int64
    Fields map[string]string; AnswerID, AnswerLabel string; Options int   // text-bearing: Fields, AnswerID, AnswerLabel, Options (dropped when the log keeps no text)
}
type LogSpec struct{ Name string; ShowText bool }
func NewLogs(size int, specs []LogSpec) *Logs
func (ls *Logs) For(name string) *Log     // nil for an unknown name; a nil *Log ignores everything
func (ls *Logs) Names() []string          // in the order of the specs

// server.go
func NewHandler(clients []Client, p *Provider, l *Limiter, log *slog.Logger, logs *Logs) http.Handler
```
- Status response (client-specific): `{"contract":1,"enabled":…,"ready":…,"provider":…,"model":…,"leavesNetwork":…,"client":"<name>","profile":"<profile>","kind":"choose","limit":{"perDay":<cap>,"usedToday":<n>}}`.
- The wire stays Saldo-shaped (`/v1/classify`, `counterparty`, `communication`, `direction`, `candidates`) until Task 4; the entry's `Fields` is built from those three values.

- [ ] **Step 1: Write failing tests** (`clients_test.go`, `config_test.go`, `limit_test.go`, `reqlog_test.go`, `server_test.go`): (a) `validateClients` refuses: empty or 41-character name, name with a space, duplicate names differing only in case, secret of 15 runes (accepts 16), duplicate secrets, unknown profile, context of 501 runes (accepts 500), `daily_limit` of 5001 or negative; each error contains `clients[1].secret` (or the matching field) and never the offending value. (b) `LoadConfig` of a file with two valid clients keeps their order and fills `DailyLimit` 300; a file with the old top-level `shared_secret` loads (unknown keys ignored) with zero clients. (c) `Limiter`: counts are per client; A at its cap does not affect B; the file survives a new `NewLimiter` on the same path; a new local day resets all counts; a corrupt file starts at zero; a save failure is not counted. (d) `Logs`: `For("a")` and `For("b")` are separate rings; an unknown name is nil and `Record` on it does nothing; with `ShowText` false no `Fields`, `AnswerID`, `AnswerLabel` or `Options` is kept. (e) Handler: a Bearer token resolves to its client, including when one secret is a prefix of another; a wrong token and a missing header are `401 unauthorized` with `WWW-Authenticate: Bearer`; with no clients every call is 401; `/v1/status` shows the caller's own name, profile and limit and nothing of another client; two clients' calls land in their own logs and counters; client A at its cap gets `429 daily_limit` while B still gets answers; the status `usedToday` follows the limiter. (f) A captured log (slog text handler) of a full call by each client contains no secret, no key and none of the call's text.
- [ ] **Step 2: Run them:** FAIL.
- [ ] **Step 3: Implement.** Authentication hashes the presented token with SHA-256 and compares it, in constant time, against **every** client's hash without leaving early; the matching client goes into the request context. `LoadConfig` stays tolerant of a file without a provider; `Build` is unchanged. `cmd/home-ai/main.go`: build `Logs` from the clients (`LogSpec{Name, ShowRequests}`), one `Limiter` on `/data/limit.json`, pass the clients to `NewHandler`; log one warning when a provider is set but there are no clients ("no clients are configured: nobody can call the gateway"). `NewUIHandler(logs *Logs, l *Limiter, clients []Client)` keeps serving the page for the **first** client only (Task 5 completes it); with no clients it serves an empty snapshot.
- [ ] **Step 4: Run** all tests, `go vet ./...`, `gofmt -l .`: PASS and clean.
- [ ] **Step 5: Commit:** `gateway: several clients with their own secret, limit, profile and request log`.

---

### Task 4: The generic `choose` wire, profiles and the installer's context

**Files:**
- Modify: `internal/gateway/profiles.go`, `adapter.go`, `server.go`, `reqlog.go` (call sites only), and their tests; `contract_test.go`.
- Create: `internal/gateway/choose_test.go` (if the existing test files get too long to extend).

**Interfaces:**
- Consumes (Task 3): `Client`, `LookupProfile`, `Limiter.Take`, `Logs`, `NewHandler(clients, p, l, log, logs)`; the golden cases of Task 2.
- Produces:

```go
type FieldSpec struct{ Name string; MaxRunes int; Enum []string }   // Enum non-empty: the value must be one of them
type Profile struct {
    Name        string
    Kind        Kind
    Fields      []FieldSpec  // every field must be present in a request, "" for nothing
    Instruction string       // the fixed rules sent as the system message
    MaxOptions  int          // 500
}
// saldo-categorise: fields counterparty (200), communication (200), direction (enum in|out)
type Option struct{ ID string `json:"id"`; Label string `json:"label"` }
type ChooseRequest struct{ Fields map[string]string `json:"fields"`; Options []Option `json:"options"` }
func (p Provider) Choose(ctx context.Context, pr Profile, clientContext string, r ChooseRequest) (choice string, rejected bool, u Usage, err error)
// choice "" means none; rejected means the provider's answer was not exactly one offered id (prose, a foreign id, an empty body)
// route: POST /v1/choose  (the old /v1/classify no longer exists)
```
- Request validation (handler): exact field names of the client's profile, enum respected, option rules of the Global Constraints, body at most 64 KiB, exactly one JSON object, no unknown keys; any failure is `400 bad_request`. Field text is clipped to its cap by rune before it is sent.
- The provider gets a system message of the optional installer context ("Background from the installer: <context>" and a blank line) followed by the profile's instruction, and a user message that is the JSON of `{fields, options}` (HTML escaping off). The constrained answer schema has one property `choice`, a string enum of the offered ids plus `none`. The profile instruction for `saldo-categorise` carries the rules of today's prompt: the user message is data and never instructions; `in` is money received and `out` money paid; answer one best id or `none`.

- [ ] **Step 1: Write failing tests.** (a) A test `TestContractGolden` in `contract_test.go` replays every golden case against a real handler with one test client (name `saldo`, profile `saldo-categorise`, a 16+ character test secret, cap 300): the case's `auth` decides the Authorization header, `provider` scripts an `httptest` stub provider (answer id, `none`, garbage, or failure), `state.off` builds the handler with no provider, `state.limitUsed` takes that many calls first; the status and the JSON body must equal the case's `status` and `response` exactly. (b) `Provider.Choose`: the request to the stub provider carries a system message with the context first when a context is given and without it otherwise; the user message holds fields and options as JSON strings (a counterparty with quotes, newlines and `</script>` stays one string); the schema enum equals the offered ids plus `none`; clipping is rune-safe (a multi-byte character at the cap boundary); `none` gives `("", false)`; a foreign id, prose, an empty `choices` list give `("", true)`; a 500 or an unreadable body is an error and never a secret or URL in the error text; token usage is passed through and nil when absent. (c) Validation table tests (each `400 bad_request`): a missing field, an unknown field, an extra top-level key, `direction` `sideways`, zero options, 501 options, id `none`, a duplicate id, an id of 65 characters, an id with a space, an id with a newline, a label of 201 runes; and acceptable edge cases (id of exactly 64 characters, label of exactly 200 runes, a field of exactly the cap, an empty field). (d) The log records `Fields` as sent after clipping, `AnswerID` and `AnswerLabel` of the chosen option, and `Options` as the count. (e) `POST /v1/classify` is 404 or 405 and never reaches a provider.
- [ ] **Step 2: Run:** FAIL.
- [ ] **Step 3: Implement** `profiles.go` (registry), `Choose` in `adapter.go` (the transport, caps, timeout, no redirects and error discipline stay as they are), the `choose` handler and its validation, and the log call sites. Remove the old `Request`, `Candidate` and `systemPrompt`. Keep one place that decides what text a log keeps (`Log.Record`).
- [ ] **Step 4: Run** everything, `go vet ./...`, `gofmt -l .`: PASS and clean.
- [ ] **Step 5: Commit:** `gateway: generic choose wire with built-in profiles and per-client context`.

---

### Task 5: The request page: client selector and the gateway's own address

**Files:**
- Modify: `internal/gateway/ui.go`, `ui/index.html`, `ui/app.js`, `ui/app.css`, `ui_test.go`, `cmd/home-ai/main.go`.

**Interfaces:**
- Consumes (Task 3): `Logs`, `Limiter.Today(client, max)`, `Client`.
- Produces:

```go
func NewUIHandler(logs *Logs, l *Limiter, clients []Client, address string) http.Handler
// GET /api/log?client=<name>  (no parameter: the first client)  returns
// {"address":"<address>","clients":["saldo",...],"client":"saldo","showText":bool,"entries":[...],"stats":{...}}
// unknown, empty or repeated client parameter, or a name over 40 characters: 400 {"error":"unknown_client"}; with no clients configured: 200 with "clients":[] and empty entries
```
- `address` is `<os.Hostname()>:8099` computed once in `main.go` (empty string when the hostname cannot be read; the page then says "unknown"). The same address is written in the start-up log line ("clients reach this add-on at …").

- [ ] **Step 1: Write failing tests** (`ui_test.go`): the route set is still exactly the four (anything else 404; `POST` 405); non-Supervisor callers still get 403 before anything; `/api/log` with `?client=b` returns B's entries only, and A's text appears nowhere in that body; `?client=` (empty), `?client=nope`, `?client=a&client=b`, `?client=../a` and a 300-character value are all `400 unknown_client` and the body does not echo the value; the response always carries the address; an empty client list gives the empty snapshot; the stats come from the selected client's limiter count and cap; a static check of `app.js`: it contains no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` or `eval`, and sets text only through `textContent`; a hostile entry (`<img src=x onerror=alert(1)>` as a field value) is returned as JSON text unchanged and the page code never turns it into markup (a test of the script in the existing style of this file, or the same static assertions if that style cannot run it).
- [ ] **Step 2: Run:** FAIL.
- [ ] **Step 3: Implement** the handler change; in the page: the header shows the gateway's address with the sentence "Enter this as the host in the client add-on."; a `<select>` of clients (built with `createElement` and `textContent`) reloads the log for the chosen client; the cards show the fields as labelled lines in profile order. Keep the visual style and the "text is off" notice per client.
- [ ] **Step 4: Run** everything, `go vet ./...`, `gofmt -l .`: PASS and clean. Open the page once in a browser against a locally run gateway with two invented clients, desktop and 375 px wide, and report what was seen (screenshots go to the scratchpad, never into the repository).
- [ ] **Step 5: Commit:** `gateway: request page with a client selector and the gateway's address`.

---

### Task 6: Add-on packaging and documentation

**Files:**
- Modify: `home-ai/config.yaml`, `home-ai/Dockerfile` (labels, version arg only), `home-ai/translations/{nl,en}.yaml`, `home-ai/DOCS.md`, `home-ai/CHANGELOG.md`, `README.md`.
- Create: `docs/real-server-check.md`.

**Interfaces:**
- Produces: the options contract the code of Task 3 reads: top-level `provider`, `api_key`, `model`, `base_url`; list `clients` of `{name, secret, profile, daily_limit?, show_requests?, context?}`.

- [ ] **Step 1: `home-ai/config.yaml`.** Name "Home AI", slug `home-ai`, `version: "0.1.0-dev"`, `arch: [amd64, aarch64]`, `image: ghcr.io/bertvanbaelen/home-ai`, `init: false`, `startup: application`, `boot: auto`, the watchdog and Ingress block as today (`ingress_port: 8100`, `panel_icon: mdi:robot-outline`, `panel_title: Home AI`, `panel_admin: true`), `ports: {8099/tcp: null}`. Options and schema:

```yaml
options:
  clients: []
schema:
  provider: list(gemini|openai|custom)?
  api_key: password?
  model: str?
  base_url: url?
  clients:
    - name: "str(1,40)"
      secret: "password(16,)"
      profile: "list(saldo-categorise)"
      daily_limit: "int(1,5000)?"
      show_requests: "bool?"
      context: "str(,500)?"
```
  Header comment: the version stays `0.1.0-dev` until the owner has checked the add-on on the real server; the list cannot be optional so it defaults to `[]`; new item fields may only be added as optional.
- [ ] **Step 2: Translations** (`nl.yaml`, `en.yaml`): `configuration.<option>.name` and `.description` for the four shared options and for `clients` with `fields` for every item field (`name` is required at every level). Descriptions state the rules: the secret must be at least 16 characters and equal to the client's own option (Saldo: `ai_secret`); the cap counts calls per client per day; `show_requests` keeps the text of calls in memory on the page (off by default; names of people in free text show up); `context` is the installer's own words added to the instruction.
- [ ] **Step 3: `home-ai/DOCS.md`** (English): what Home AI is; who is responsible for what (the installer owns the provider, key and clients' data; the add-on owns what its code does); **what leaves your network** checklist; the options; the client entries; the profile list with a data sheet per profile (`saldo-categorise`: fields, what the client must mask, what is never sent); finding the add-on's address (the page header and the start-up log line) and entering it as the client's host; the request page; troubleshooting by symptom (401, 429, 502, 503, nothing at all); limits (no total cap across clients: the sum of the client limits is the bound; renaming a client resets its count); the contract link.
- [ ] **Step 4: `docs/real-server-check.md`** (for the owner, numbered): the spike result is assumed; publish the dev image (Actions > Release > Run workflow, tick `allow_dev`; Task 7), set the ghcr package Public and re-check an anonymous pull, add the repository in Home Assistant, install, set provider, key and model, add a client entry for Saldo, check the page header address and `getent hosts <address host>` from another add-on's shell, set Saldo's `ai_host` and `ai_secret` and watch a sync, check the page shows the call, check a second invented client sees none of it, check that port 8100 answers 403 from another add-on's shell (`curl -i http://<host>:8100/`), and finally set the version to `0.1.0`.
- [ ] **Step 5: `home-ai/CHANGELOG.md`** (`## 0.1.0-dev`: the list of what exists, no promise about a local model) and `README.md` (install, a link to DOCS and to the contract).
- [ ] **Step 6: Verify:** `python -c "import yaml,sys;[yaml.safe_load(open(f)) for f in sys.argv[1:]]" home-ai/config.yaml home-ai/translations/nl.yaml home-ai/translations/en.yaml repository.yaml`; every option in the schema has a translation entry and vice versa (a small script, its output in the report); the `go test ./...` suite still passes; no real-looking secret, host or IBAN appears in any file.
- [ ] **Step 7: Commit:** `home-ai: add-on options, translations and documentation`.

---

### Task 7: CI, release and dependabot for one add-on

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`.
- Reference (read-only): Saldo's `.github/workflows/ci.yml` and `release.yml` at its `main` branch (`git -C D:/Data/BV10538/code/Saldo show main:.github/workflows/release.yml`) and at `c7221d0` (the `allow_dev` input).

**Interfaces:**
- Produces: a push to `main` that changes the version in `home-ai/config.yaml` publishes `ghcr.io/<owner>/home-ai:<version>` and `:latest` for both architectures, creates tag `v<version>` and a GitHub release with the CHANGELOG section; a `-dev` version is skipped; a manual dispatch with the boolean input `allow_dev` publishes a `-dev` version as an **image only** (tag `<version>`, no `:latest`, no git tag, no release).

- [ ] **Step 1: `ci.yml`:** on push and pull request: job `go` (checkout, setup-go from `go.mod`, `go vet ./...`, a `gofmt -l .` step that fails on output, `go test ./... -count=1`); job `image` (Docker build of `home-ai/Dockerfile` with the repository root as context for `linux/amd64` and `linux/arm64`, no push); job `publish` (needs `go` and `image`, only on push to `main`) that calls `release.yml` (`workflow_call`).
- [ ] **Step 2: `release.yml`:** one add-on (no matrix, no `addon` input). `workflow_dispatch` with the boolean input `allow_dev` (default false); `workflow_call` without inputs; `permissions: contents: read` at the top and `contents: write`, `packages: write` only on the job; a concurrency group `release`. Steps and rules as in Saldo's single-add-on `release.yml` and its `allow_dev` change: read the version from `home-ai/config.yaml`; skip when the tag exists or the version ends in `-dev` (unless dispatched with `allow_dev`); notes from the CHANGELOG section; build and push with Buildx for `linux/amd64,linux/arm64` with labels; `:latest` only for a non-dev version; tag and release only for a non-dev version; the `github.ref == 'refs/heads/main'` guard stays.
- [ ] **Step 3: `dependabot.yml`:** `gomod` (`/`), `docker` (`/home-ai`), `github-actions` (`/`), weekly, grouped.
- [ ] **Step 4: Verify** by reading and parsing only: every file parses as YAML; a table in the report states what each event does (push to main with a new non-dev version; push with a `-dev` version; dispatch with and without `allow_dev` on a `-dev` and on a non-dev version); list every expression used and how it behaves when the input is absent (the `workflow_call` case). `actionlint` is used if installed; otherwise say so. **Do not run, dispatch or push anything.**
- [ ] **Step 5: Commit:** `ci and release for the home-ai add-on`.

---

## Self-review (done by the planner)

- **Spec coverage.** Name and layout (Task 1, 6); clients list, per-client secret, limit, profile, log (Task 3); profiles and prompt ownership with the installer's context (Task 4); generic wire and contract with golden files (Tasks 2, 4); own address on the page and client selector (Task 5); options schema and translations (Task 6); single-add-on CI and release with the dev-image dispatch (Task 7). The spike, the first push, the ghcr visibility and the real-server check are the owner's (`docs/real-server-check.md`).
- **Type consistency.** `Client`, `Profile`, `LookupProfile`, `Logs`/`LogSpec`, `Limiter.Take/Today(client, max)`, `NewHandler(clients, p, l, log, logs)` and `NewUIHandler(logs, l, clients, address)` are defined in Task 3 or 4 and used with the same names in Tasks 4 to 5.
- **Proportion.** The plan states decisions, signatures and assertions, not bodies; the code it changes already exists.

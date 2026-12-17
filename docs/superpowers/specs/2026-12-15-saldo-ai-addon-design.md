Partly superseded: the gateway moved to its own repository as Home AI; see 2026-12-16-home-ai-generalisation-design.md. The Saldo side described here still holds.

# saldo-ai · a second add-on that suggests categories

Written 15 Dec 2026 on `main` at `b7971dc` (1.3.0 released), after the brainstorm of 10 to 15 Dec. It builds on the deferred local model of 1.2 ([plan/v1.2-receipts](../../../plan/v1.2-receipts/README.md), RECEIPT-5) and reverses one decision of that plan on purpose (below). MCP and a chat are parked in [plan/vX-later](../../../plan/vX-later/README.md).

## Intent
A first-time counterparty has no history, so today's suggestions (rules, then the most-chosen category of a counterparty seen at least twice) say nothing about it. An AI model that reads the counterparty and the communication can suggest a category for those rows. The owner wants it as a **separate add-on** that can run a **local model or a cloud model** (Gemini, OpenAI, or any OpenAI-compatible server), switched in one place.

## User decisions (15 Dec 2026)
- A separate add-on, `saldo-ai`, next to Saldo.
- Local or cloud is a switch. Gemini, OpenAI and Qwen are the models named.
- **One switch for the whole add-on, for everyone**, shared account members included.
- The AI runs as a fallback after every sync, on rows still without a category after rules and the frequency suggestion. It only suggests; the user confirms.
- **The installer owns the add-on's configuration** (provider, key, URL, the provider's terms, what that provider does with the text). The developer owns what the code does (below).
- Approach 2: the gateway first, the local engine in a second step.

## Decision reversed
Plan 1.2, decision 13 and the non-goals: "no arbitrary AI endpoint, no hosted LLM, no user-supplied cloud key". For `saldo-ai` the user decided otherwise. What stays: **Saldo itself holds no AI key and reaches no AI provider; its only AI traffic is the fixed classify and status call to the add-on, with the shared secret.** Saldo does not check the host the installer enters in `ai_host` (the installer owns that, an accepted entry). Only `saldo-ai` has a provider key and internet access, and it is off until the installer picks a provider.

## Goals, non-goals, anti-goals
**Goals**
1. After a sync, a suggestion appears for open rows whose counterparty has no rule and no frequency suggestion; the user confirms or dismisses it in the existing suggestions list.
2. Switch provider by changing add-on options only: `gemini`, `openai`, `custom` (any OpenAI-compatible server), later `local` (a bundled engine).
3. Saldo works exactly as before when the add-on is absent, off, down or slow.
4. The household can see which provider is active and whether text leaves the network.

**Non-goals**
- A chat or an MCP server (parked), classifying receipt lines (the same contract would serve it later), creating categories, training or fine-tuning, OCR, an AI answer applied without a tap, a per-account or per-user switch.

**Anti-goals** (a failure even if it works)
- An amount, IBAN, account, user name, balance or full row leaves the house unasked.
- A suggestion changes a transaction, rule or budget without the user's confirmation.
- A slow, failing or absent add-on slows or fails the bank sync or any screen.
- A key, or the text of a row, ends up in a log or an error message.

## Constraints
Ponytail: smallest change that fully works; Go standard library only (no new dependency); integer cents; Dutch UI text, English code and docs; invented data only (public repository). Every new route follows the privacy suite. Light tests per step, one full gate at the end. CPU only (the home server: i5-1235U, 16 GB, no GPU, x86_64; arm64 must also build).

## Approaches considered
1. **Everything in one image, local engine from day one.** One thing to install, but a multi-GB image for cloud-only users, `llama.cpp` built for two architectures before the first suggestion exists, and a model chosen before any measurement.
2. **Gateway first, local engine as step two in the same add-on (chosen).** The gateway is needed in every option, is small, and works with a cloud provider on day one. `local` later is only a base URL that points at the bundled engine.
3. **Gateway only, local model always external (user runs Ollama).** Least work; "local" then means the user installs something else. Does not fit a local-first add-on.

## How it works
```text
Saldo (a step that rides on each bank sync, see "When it runs")
  keys = distinct counterparties of open rows with no rule, no frequency suggestion, no stored AI answer
  -> POST http://<saldo-ai host>/v1/classify   (Bearer shared secret)
       { counterparty, communication (<=200 chars, masked), direction in|out,
         candidates: [ { id, path: "Wonen > Energie" } ] }
  <- { categoryId | null }                      (validated against candidates in both places)
  store per key in ai_suggestions (account- and user-free)
GET /api/suggestions = frequency suggestions + AI items for the viewer's own open rows
  AI item: level "low", source "ai", no percentage; confirm/dismiss reuse the existing routes
saldo-ai
  provider adapter (OpenAI-compatible; one config per preset) -> constrained answer -> validate -> return
```

### The Saldo side (my calls unless noted)
- **Unit is (counterparty key, direction)**: the existing normalised key plus `in` or `out` from the sign of the row, with the newest open row's communication as context. Candidates are the non-archived categories of the matching `type` (`income` for `in`, `expense` for `out`; categories have that column), so a refund and a purchase at one counterparty get separate answers and an answer never offers a category of the wrong type. One answer per unit keeps confirm, dismiss and the list unchanged. Known limit: a generic counterparty (a payment service) can mean different things; the frequency suggestion has the same limit.
- **Stored** in a new table `ai_suggestions (counterparty_key, direction, category_id nullable, model, created_at)`, unique on (key, direction); `model` is `provider/model`. A stored answer is final for that model. When the installer changes provider or model, a unit with open rows is asked again and the new answer replaces the old one (the old one stays shown until then). A "no answer" is stored too, so it is not asked every sync, and is asked again after 30 days or on a model change. Category delete and merge follow the existing cascade rules. No user column: a stored answer is reachable only through the viewer's own open rows, so nobody sees another user's counterparty.
- **Confirm** uses the existing route and `categorise.Assign` with origin `suggestion`, so no new origin value and no table rebuild; it also makes the viewer's rule as today. AI items are **not** part of the history backfill (`/api/suggestions/backfill`): applying AI guesses in bulk is what we avoid.
- **Status**: `GET /api/ai/status` returns `{enabled, provider, model, leavesNetwork, ready}` to every signed-in user. Meer shows one line, for example "Categoriesuggesties via Google Gemini: namen en mededelingen worden naar Google gestuurd".
- **Finding the add-on**: the host is `<repo hash>-saldo-ai`, derived from Saldo's own hostname (same repository, same hash). To verify on the real server; fallback is one Saldo option holding that hostname, not a free URL.
- **Failure**: the AI step never delays or fails a sync (it runs after the sync, in the background); timeouts, batches of 20; an unreachable add-on is logged as a count and tried again at the next sync.

### When it runs (owner decision, 15 Dec 2026: no timer, no polling)
Superseded in the build: Tasks 8 and 9 first shipped a 15-minute job (`ai-suggest`); the owner asked for the step to ride on the bank sync instead (Task 11b).
- **A round of syncing is the trigger.** A round starts when a bank sync really starts: a connection is due in the nightly catch-up, the user presses "Sync now", or the first sync after linking a bank. The nightly catch-up job itself wakes every 10 minutes but does nothing unless a connection is due; a wake-up with nothing due never starts the AI step.
- **At the start of the round**, Saldo asks the add-on for its status in parallel with the bank calls, so the sync loses no time and Saldo knows early whether the add-on is on and ready.
- **When both are back** (the round's bank sync has finished and the status answered) and the add-on is enabled and ready, the rows still uncategorised after the rules are sent. This pass runs in the background after the sync result is known: the sync, its status and the "Sync now" button never wait for the provider. It also runs when the sync ended with an error (rows from earlier syncs may still be open), but not on shutdown.
- **One pass at a time.** A round that ends while a pass is running makes the pass go round once more afterwards, so rows of a second sync are not missed.
- **A pass works in batches of 20 until nothing is left**: no unit left, the add-on answers `daily_limit` (429), three calls in a row fail, a batch stores nothing new, or Saldo shuts down. A first activation with a 90-day backlog is therefore handled in one pass, spread over days by the daily cap.
- **Not covered, by decision**: rows added by a file import wait for the next sync; switching AI on or creating the first category of a type does nothing until the next sync ("Sync now" does it).
- Demo mode and tests use an `ai.Fake`, like the fake bank and `push.Fake`.

### Request log page in the add-on (owner decision, 15 Dec 2026)
A small page in Home Assistant that shows which question went to which model, what came back, and how many tokens and how much time it took. One question and one answer per card (every call stands alone; there is no conversation history).
- **Where:** a second listener in `saldo-ai` for Home Assistant Ingress (`ingress: true`, `ingress_port: 8100`, `panel_title: Saldo AI`, `panel_admin: true`), so only Home Assistant administrators see it. Static page embedded in the binary (`go:embed`), plain HTML and JavaScript, no build step. It serves `GET /` (the page), `GET /app.js` (its script), `GET /app.css` (its styles; the CSP forbids inline styles) and `GET /api/log` (JSON) and nothing else.
- **Guards (my calls; the add-on is the developer's responsibility):** the Ingress listener accepts only the Supervisor's address (`172.30.32.2`) and answers 403 to every other caller; it has no classify route; the classify API stays on port 8099 behind the shared secret; responses carry `Cache-Control: no-store` and a CSP of `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'`; the page builds every piece of text with `textContent` and never `innerHTML`, because counterparty and communication text can be written by strangers; all URLs in the page are relative (Ingress serves it under a base path).
- **What is kept:** the last 200 calls in memory only (a ring), never on disk and never in the log output. An entry holds time, direction, outcome (`answered`, `none`, `rejected` for an answer that was not a candidate ID, `daily_limit`, `provider_error`, `timeout`), model (`provider/model`), tokens in and out when the provider reports them (otherwise absent, shown as a dash) and the duration of the provider call. Only when the option `show_requests` is on (default off) an entry also holds the counterparty, the communication (both as Saldo sent them, so already masked, each cut at 200 characters), the number of candidates and the answer with its category path.
- **Statistics (always on, contain no text):** calls today against the daily cap, average and slowest duration, total tokens (and how many calls had no usage figure), and a count per outcome, all since the add-on started (the daily count comes from the limiter's file). Failed authentications and invalid requests are counted, not listed.
- **Documentation consequence:** "logs no keys or row text" stays true for the log output; `DOCS.md` and `security-baseline.md` add "keeps masked text in memory only, and only when `show_requests` is on".
- **Not covered:** the page cannot be tested against a real Ingress here; the Supervisor address and base-path behaviour go into the real-server check.

### What is asked, and what is sent (calls made after the builder check)
**Which rows.** The job runs after the rules of the sync have run, and does not depend on a viewer. A unit is asked when all hold: it has open rows (no category, no split part) on any account; there is no stored answer for the current model; and no holder of those accounts is already offered a frequency suggestion for the key by `categorise.Suggest`, or has confirmed or dismissed one (a key the user just rejected is not asked again). Skipped before any call: rows with neither a counterparty name nor a communication, and rows whose counterparty IBAN is the IBAN of an account in Saldo (an own-account transfer, nothing to classify). At read time a frequency item for a key wins and its AI item is hidden.

**Backlog and cost.** *Decided by the owner (15 Dec 2026):* rows booked in the last 90 days only, newest unit first, at most 300 calls a day. When the add-on's daily cap is hit it answers `429` with `daily_limit`, never `null`; Saldo stops the run, stores nothing for those units and continues the next day. The cap counter is a small file in the add-on's own `/data` (a date and a count, no row content), so a restart does not reset it.

**Sent per call.** The counterparty name and the communication, each masked with the same rules and cut to 200 characters; masked are: IBANs, Belgian structured communications (`+++123/4567/89012+++` and the 12-digit forms), any run of 6 or more digits (card, account and reference numbers), e-mail addresses, and amounts written like `45,00`; the direction (`in` or `out`); the category paths with their IDs. **Never sent:** the amount, date, IBAN of either side, account, user, balance, note, receipt or any other row. Names of people inside a counterparty or in free text cannot be masked reliably; DOCS.md says so as part of what leaves the network.

### The add-on side
- Options: `provider` (`gemini`, `openai`, `custom`; `local` in step 2), `api_key` (password), `model`, `base_url` (`custom` only), `shared_secret` (password), `daily_limit` (default 300 calls, a cost stop).
- One OpenAI-compatible adapter (`POST {base}/chat/completions` with a JSON-schema `response_format` whose only field is an enum of the candidate IDs **as strings** plus `"none"`: Gemini's schema subset documents enums for strings only, and `none` lets the model abstain instead of being forced to guess). Presets pin the host (`gemini`: Google's OpenAI-compatible endpoint, `openai`: api.openai.com), https only; `custom` takes any URL the installer types, http allowed for a LAN server. A native Gemini adapter is written only if the compatible endpoint fails the test.
- **Safety net is our check, not the provider's**: any answer that is not one of the candidate IDs is dropped. Constrained output only improves accuracy. The model has no tools; the text of a row is data in a fixed prompt, so a hostile communication can at worst produce a wrong suggestion that waits for a tap.
- No redirects followed, 60 s timeout, body caps in and out, constant-time secret compare, no database, nothing stored, logs hold counts only.
- Listens on the add-on network, no published port.

### Who owns what
| Installer (documented in the add-on's DOCS.md as "what leaves your network") | Developer (code) |
|---|---|
| provider, key, model, URL, the provider's terms and retention, a billed Gemini project (free-tier terms differ), who is told | what is sent, that it is off by default, the shared secret between the two add-ons, answer validation, no logging of keys or text, the status line, the daily cap, sync never depends on the add-on |

## Phases and size
A project. This plan covers phases 1 to 3: Saldo 1.4.0 and `saldo-ai` 0.1.0 (2 M, 1 S). Phase 4 (L, `saldo-ai` 0.2.0 with `local`) gets its own design after 0.1.0 has run on real data, because the model is chosen on that data.

**Release gate (my call).** `saldo-ai` stays `0.1.0-dev` (the release policy's way to merge without releasing) until the owner has checked it on the real server: the derived hostname, and one real suggestion through Gemini or OpenAI with a billed key. The native Gemini adapter is a contingent step, written only if the compatible endpoint fails its test. The Saldo option that holds the add-on hostname exists from day one.
1. **Gateway add-on** (M): `saldo-ai/` folder (config, DOCS, CHANGELOG, Dockerfile), `server/cmd/saldo-ai` in the existing Go module, adapter, presets, validation, daily cap, tests with an `httptest` provider.
2. **Saldo side** (M): `ai` client and fake, migration, job after sync, merge into suggestions, status route and Meer line, privacy and demo rows, docs (`api.md`, `architecture.md`, `security-baseline.md`).
3. **Release plumbing** (S): `release.yml` and CI per add-on with independent versions, `ghcr.io/<owner>/saldo-ai`, the four version files and the CHANGELOG of both add-ons.
4. **Later, own design: local engine and benchmark** (L): `llama.cpp` in the image, model baked in or fetched at first start with a pinned hash, excluded from backups; a Saldo subcommand that asks the gateway to guess the category of the owner's own already-categorised rows and prints the hit rate per model, running locally and writing nothing, so the model is chosen on real data. How and where it runs (inside the add-on host or on a dev machine with a restored backup) and whether it may ever call a cloud model are decided in that design; it never bypasses the add-on's switch.

## To verify (named, not assumed)
Hostname derivation on the real server; that the official `llama.cpp` server image has an arm64 variant; that `backup_exclude` works for a model in `/data`; the benchmark itself.

**Verified on 15 Dec 2026** (run by the owner on the Home Assistant server, invented data, one billed-or-not key not checked): Gemini's OpenAI-compatible endpoint accepts the strict JSON-schema `response_format` with a string enum plus `none`. A clear case ("Bakkerij", out, three categories) answered `1`; a row whose communication tried to override the list, and a meaningless row, both answered `none`; all three HTTP 200 with about 70 prompt tokens and 6 answer tokens per call. So the native adapter is unlikely. This shows the behaviour, not a hard guarantee: the add-on's own check of the answer stays. Notes for the builder:
- The response carries extra fields (`extra_content` with a `thought_signature`), so provider answers are parsed without refusing unknown fields.
- The model name `gemini-flash-lite-latest` is a moving alias. The default for the `model` option is a pinned name, because an alias changes the model silently under the "ask again on a model change" rule.
- Not tested: whether the key's project has billing (the free-tier terms differ), OpenAI, and `custom`.

## Left to the builder
Prompt wording, JSON field names, Dutch UI wording, batch size and retry timing, the exact option names, how `leavesNetwork` is decided for `custom`, which categories are candidates per direction, the model files and default model.

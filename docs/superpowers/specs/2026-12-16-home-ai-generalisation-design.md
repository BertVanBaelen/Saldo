# Generalising saldo-ai into a shared AI add-on (working title `home-ai`)

**Status:** research and proposal, dated 16 December 2026. Nothing is built, nothing is committed. The owner has answered the four decisions (see "Decisions"); this document awaits their approval before a build plan is written. The wire is drafted in [the contract](2026-12-16-home-ai-contract-v1-draft.md).

Evidence tags: **[code]** read in this repository; **[HA docs]** and **[Supervisor]** read on 16 December 2026 from the Home Assistant contributor documentation and the Supervisor source on `main`, not pinned to the Supervisor release on the owner's server. **VERIFIED** means a primary source says it; **UNVERIFIED** means inferred or only checkable on a real installation.

## Intent

Several of the owner's add-ons should be able to ask one AI add-on for help. The provider, its key, its model and the request page are shared; each calling application has its own secret, its own daily limit and its own log view; one application's content never reaches another. The add-on offers fixed kinds of task with a checked answer, never a free chat relay. Masking sensitive text stays the caller's job, so the add-on must state what it expects of callers. `saldo-ai` is at `0.1.0-dev` and unreleased, so renaming is as cheap now as it will ever be.

**Non-goals:** a free-prompt relay; per-client providers or keys; the local `llama.cpp` model (still phase 4, unchanged); MCP or a chatbot (parked in `plan/vX-later/`); building anything before approval.

**Anti-goals** (a failure even if it works): a leaked client secret turning into free use of the paid key for arbitrary text; any path by which client A reads client B's content; a design that silently stops working when the add-on moves to another repository.

## What the research found

### 1. Coupling and the split into its own module — easy, and it is one test

- **[code] `internal/aigateway` and `cmd/saldo-ai` import nothing from Saldo.** A scan of their imports finds no Saldo package and no third-party package: the gateway is standard library only. The only line that names the module is `cmd/saldo-ai/main.go:23`, which imports `aigateway` itself.
- **[code] Saldo's production code does not import the gateway either.** The only importer outside the gateway is `server/internal/ai/client_test.go:22`. It is the end-to-end test `TestHTTPAgainstTheGateway` (lines ~337-380: a real gateway handler behind a stub provider answers the real client) and a comment at line 83 that the client's wire type is "field for field" the gateway's `Request`. So the contract is written twice (`ai.Req`/`Status` and `aigateway.Request`) and that one test keeps the copies equal.
- **What a move needs:** a new `go.mod` (`go 1.27`, no dependencies), the three embedded UI files (`index.html`, `app.js`, `app.css`) travel with `ui.go`, a Dockerfile whose context is the new repository root instead of `server/`, and the `cmd/` rename. Mentions of Saldo inside the gateway are only strings: the package comment, two error messages naming `ai_secret`, a log comment and the binary name.
- **How to cut the test.** Replace the import with the contract's golden files ([contract §12](2026-12-16-home-ai-contract-v1-draft.md)): Saldo's client tests decode and encode against the golden JSON using a small hand-written `httptest` stub; the gateway's tests run the same files through the real handler. Rejected alternatives: pulling the gateway module into Saldo's tests (keeps the coupling, needs a published module), and running the gateway image in Saldo's CI (heavy, slow, and a Docker dependency in a unit test). A manual "real-server check" stays the integration test across the two add-ons.

### 2. The gateway's address — the derivation cannot survive a second repository

- **[code]** Saldo derives the host from its own hostname: `<hash>-saldo` → `<hash>-saldo-ai` (`server/internal/ai/client.go:204-211`, `DeriveHost`), with `ai_host` as an override.
- **VERIFIED [Supervisor] [HA docs]:** an add-on's hostname is `<repository-id>-<slug>` with `_` turned into `-`. The repository id is the first 8 hex characters of the SHA-1 of the lowercased repository URL string (a `#branch` counts; only `.strip()` is applied: no trailing-slash or `.git` normalisation). Only `local-` (local add-ons folder) and `core-` (official repository) are fixed prefixes. A different repository URL gives a different hash, so the trick works only while both add-ons share one repository.
- **VERIFIED:** there is no alias a gateway can declare for a hash-free name; `services:` is a closed list (`mqtt`, `mysql`); `discovery:` messages can be read only by Home Assistant Core; there is no "depends on add-on X" key; app-to-app traffic needs no permission ("There is no permission involved", communication guide).
- **VERIFIED:** the only discovery a plain add-on could do is to call the Supervisor API: that needs `hassio_api: true` (role `default`), then `GET /supervisor/info`, whose `addons` list is marked deprecated, then `GET /addons/<slug>/info` for `hostname` and `state`. `GET /addons` (the proper list) needs the `manager` role. The `default` role also reads the `/info` of every other add-on, host and network. The TCP form of the token API is on a deprecation path (`SUPERVISOR_API_TCP_DEFAULT` carries a comment that it will flip).
- **Options:** (a) `ai_host` required, no derivation; (b) derivation while the repositories match, `ai_host` otherwise (works today, fails silently-ish at the move); (c) discovery through the Supervisor API (needs `hassio_api` on Saldo, the add-on with the most sensitive data, plus a deprecated field).
- **Proposal (my call):** (a). The installer enters the gateway's hostname once. To make that easy the gateway prints its own address in its start-up log line and at the top of its Ingress page (the hostname a container reports for itself, **UNVERIFIED** that it equals the DNS name other add-ons resolve; Saldo's current derivation already relies on the same assumption). A convenience that works until the day of the move is the trap this research is meant to avoid.
- **To verify on the server:** that `getent hosts <hash>-<slug>` resolves from the Saldo add-on's shell; that `os.Hostname()` inside the gateway container is that name; where the Home Assistant UI shows the hostname (the Supervisor API's `info` returns it; the UI label is **UNVERIFIED**).

### 3. A list of clients in the add-on options — supported, with three catches

- **VERIFIED [HA docs][Supervisor]:** options may be "a list of values, a list of mappings, or a mapping"; a list cannot contain another list directly. Item fields may use `str(min,max)`, `password(16,)`, `int(1,)`, `bool`, `list(a|b)` and `?`. The schema list must have exactly one element.
- **Proposed syntax (valid by the regex and the validators):**

```yaml
options:
  clients: []
schema:
  clients:
    - name: "str(1,40)"
      secret: "password(16,)"
      profile: "list(saldo-categorise)"
      daily_limit: "int(1,5000)?"
      show_requests: "bool?"
      context: "str(,500)?"
```

- **Catch 1 — the list itself cannot be optional** (`?` does not apply to a list of mappings) **and defaults are replaced wholesale.** So the default must be `clients: []`, and the gateway treats an empty list as "off". An optional item field is simply absent; `null` is invalid.
- **Catch 2 — the Supervisor checks no uniqueness.** Duplicate names or secrets pass. The gateway must refuse to start on them with an error that names the option, never the value. Unknown item keys are dropped with a warning.
- **Catch 3 — the Configuration tab's rendering is UNVERIFIED.** The Supervisor emits a `multiple` node with one typed sub-field per item field and marks the password as `format: password`; whether the frontend shows add/remove rows, masks the password and shows nested translations is frontend code that was not read. A 20-minute spike on the server settles it: a local add-on (`/addons/home-ai-spike/`, no `image:`, so it builds on the device) with this schema and a stub Dockerfile.
- **Translations (VERIFIED):** `translations/<lang>.yaml`, `configuration.clients.name`, `.description` and `.fields.<field>.name` (`name` is required at every level). No index or `items` level.
- **Changing the list:** Home Assistant validates on save, applies it only at the next start of the add-on, and does not notify it. Options are written in clear to `/data/options.json` and returned in clear to Core, the add-on itself and add-ons with the manager or admin role: the same as today's `shared_secret` and `api_key`. Add item fields later only as optional (`?`); a new required field would block the update (summary-based, **likely**). Invalid options at save are rejected with a Supervisor message; the exact text and whether it echoes a short secret is **UNVERIFIED**.

### 4. What a separate repository costs

- **VERIFIED [HA docs]:** `repository.yaml` (only `name` required) at the root, one add-on per folder, a user adds each repository by URL under Settings > Apps > Install app > Repositories; several repositories are normal. Two repositories means **two addresses for the user**, and Saldo cannot declare a dependency, so its own documentation and a status line ("the AI add-on is not reachable") are the only guidance.
- **VERIFIED:** the repository id is the hash of the URL string; "keep the URL stable once people use it". Renaming the GitHub repository or the branch changes every hostname in it, so with `ai_host` an installer would have to retype it.
- **VERIFIED:** a new ghcr package is private by default; linking it to a public repository (`org.opencontainers.image.source`, or a push with `GITHUB_TOKEN`) inherits permissions but **not** visibility. "Set the package to Public after the first push" stays a manual step per repository.
- **Pipelines:** the new repository needs its own CI and release (a copy of today's, minus the per-add-on matrix); this repository loses the `saldo-ai` matrix entry, the `allow_dev` input, the `saldo-ai-v` tag prefix, the dependabot entry and the CI build step. This repository becomes a one-add-on repository again. A plain `docker buildx` workflow is acceptable to the docs (labels `io.hass.version`, `io.hass.arch`, `io.hass.type`; push the tag equal to `version` before bumping it); the recommended builder actions are optional.
- **Slug change after release:** the installed id is `{repository}_{slug}`, so a new slug is a new add-on (settings and `/data` stay behind; outcome **UNVERIFIED**, the docs have no rename statement). Changing only `name` is not part of the id.

### 5. The contract

Drafted in [home-ai-contract-v1-draft.md](2026-12-16-home-ai-contract-v1-draft.md): routes, versioning, per-client secrets and identity, status, `choose`, error codes, limits, profiles, the obligations of callers (masking, only the profile's fields, untrusted answers, showing `leavesNetwork`) and the promises of the gateway (no content on disk or in logs, no cross-client flow, fixed answer shapes). It renames `/v1/classify` to `/v1/choose` and makes the wire generic (`fields` + `options` with string ids), with a mapping table from today's shape.

### 6. Who owns the prompt

| | Add-on owns it (profiles) | Caller owns it |
|---|---|---|
| Open relay to the paid key | no: a stolen secret can only run its own profile, with capped fields and a fixed answer shape | yes: any holder of a secret can send any instruction |
| Safety of the answer | fixed by the profile's schema | only as good as the caller's prompt |
| New application | small gateway release (a profile) | no release |
| Where the sensitive instructions live | one place, reviewable | in every client |
| Fit with "per-application base prompt" | a profile per application, plus an optional installer-written `context` per client | native |

**Recommendation: the add-on owns the prompt.** A profile per application (built in, chosen by the installer in the client's entry, not by the caller) gives each application its own base prompt; the optional `context` text lets the installer add words of their own without a release. What it costs if wrong: a second application needs a gateway release before it can run (hours, not days, and the installer is the same person today); and a profile written for the wrong needs means a later contract minor. The alternative's cost if wrong is the paid key.

### 7. Migration path

Nothing is released: no `saldo-ai` tag exists locally, the image was never pushed, and the branch is not pushed. So nobody has the add-on installed and no slug change can strand a user (the owner should confirm they never installed a manual build).

**Needed before the first release, whichever approach is chosen** (these are the irreversible ones; everything else is additive later):

1. **Final name:** folder, `slug`, `name`, `image`, the release tag prefix, the binary, the Docker labels, the translations, DOCS and CHANGELOG, the workflow matrix and dependabot entries, Saldo's documentation and log strings.
2. **Options:** `clients` list replaces `shared_secret` and the single `daily_limit` (the log switch becomes per client; provider, key, model and base URL stay shared).
3. **Wire:** `/v1/choose`, `fields` + `options` with string ids, the extended status, per-client counters (the counter file is keyed by client name).
4. **Saldo's client:** the new path and shapes, `ai_host` required, `DeriveHost` removed, the unit tests moved to golden files.
5. **The test coupling** cut ([section 1](#1-coupling-and-the-split-into-its-own-module--easy-and-it-is-one-test)).
6. **The gateway's own checks:** duplicate client names or secrets refused at start; one request ring per client; the page gets a client selector and shows its own address.

## Approaches

| | A. Move now | B. Release, extract later | C. Generalise in place, move when a second client exists (recommended) |
|---|---|---|---|
| What happens now | new repository, its CI and release, cross-repository tests, the generic gateway | `saldo-ai` 0.1.0 and Saldo 1.4.0 ship as built | rename and the six items above, in this repository; a hard package boundary and golden-file tests |
| Cost now | the most: C plus the repository, two pipelines, a second ghcr package, two real-server unknowns at once (cross-repository hostname, list UI) | none | one mechanical rename plus roughly the size of the gateway tasks already built (clients list, generic wire, per-client counters and log) |
| Cost to the installer | two repository addresses and two packages made public | one | one; two only on the day of the move |
| Risk | Saldo 1.4.0 ships pointing at an add-on in a repository not yet public, or waits for it | the move later is a breaking change: new slug = new add-on, key and options re-entered, `ai_host` changed, wire renamed; it grows with every installer | the design is generic before a second client proves it (mitigated: one kind, one profile, nothing speculative beyond the schema) |
| If it turns out wrong | the repository split was early: merging back is as much work as the move | the cost of a breaking migration, paid by every user of 0.1.x | if the owner never splits: nothing lost; if the generic wire proves wrong: a `/v2/` next to `/v1/` |

**Recommendation: C.** The irreversible choices (name, option shape, wire, secrets) are the ones that are cheap now and costly after a release; the physical move is mechanical afterwards (the gateway has no Saldo import, so it is a path filter plus a new `go.mod`) and costs the user a second repository address only once there is a reason. Doing the move before the server checks (hostname across repositories, list UI, Gemini, Ingress) doubles the unknowns. The trigger to move: a second client exists, or the owner wants separate ownership.

**Move checklist (for later):** `git filter-repo` on `server/internal/aigateway`, `server/cmd/<binary>` and the add-on folder into the new repository with a `go.mod`; `repository.yaml`; copy the release workflow (drop the matrix); set the ghcr package public after the first push; remove the matrix entry, `allow_dev`, dependabot entry and CI build step here; every client sets `ai_host` to the new `<hash>-<slug>`.

## Decisions (answered by the owner, 16 December 2026)

1. **Name: `home-ai`** (slug `home-ai`, image `ghcr.io/bertvanbaelen/home-ai`, tag prefix `home-ai-v`, panel title "Home AI").
2. **Repository: approach A, move now, into its own repository.** My recommendation was C; the owner chose A and accepts the costs listed under "Plan under approach A".
3. **Prompt: the add-on owns it** (built-in profiles chosen by the installer, plus the installer's optional `context` text).
4. **Timing: before Saldo 1.4.0 is merged,** on this branch, as its own build plan.

**My calls, for the owner to check:** `ai_host` required and no derivation (section 2); per-client `show_requests` (default off) and a per-client in-memory ring; string option ids and the generic `fields`/`options` wire; only kind `choose` and profile `saldo-categorise` in v1, `extract` reserved; per-client limits only, no total cap; one provider, key and model for all clients; versioning by path with additive changes inside v1; golden files for the contract tests; no builder-check subagent on this document because it is a decision document, the build design comes after the choices.

## Plan under approach A (the owner's choice)

**Cheapest order.** Front-load the unknowns, then move, then clean up:

0. **Spike on the real server (about 20 minutes, before any bulk work).** A throwaway local add-on (`/addons/home-ai-spike/`, no `image:`) with the `clients` schema and a stub that prints `os.Hostname()` and answers `/healthz`. It shows how the Configuration tab renders the list (rows or YAML editor, masked passwords, nested translations), whether `local-home-ai-spike` resolves from Saldo's add-on shell, and whether the container's own hostname equals that name. Both unknowns of approach A (list UI, cross-repository name resolution; a local add-on is a different "repository" with a different prefix) are settled before the move.
1. **Saldo side, in this repository:** the client for the generic wire (`/v1/choose`, `fields` and `options`, string ids, extended status), `ai_host` required, `DeriveHost` removed, client tests on golden files instead of the `aigateway` import, documentation and log strings that name the add-on `home-ai` and link its repository.
2. **New repository `BertVanBaelen/home-ai` (the owner creates it empty and public; creating a repository and any push are outward-facing actions I do not take unasked).** The gateway moves there with a new `go.mod`; it becomes generic: the `clients` list, profiles, per-client counters and request log, a client selector and its own address on the page, the contract and its golden files, CI and release for one add-on (with the manual dev-image dispatch kept, so `0.1.0-dev` can be tested on the server), DOCS and CHANGELOG at `0.1.0-dev`. History is kept with `git filter-repo` when it is installed, otherwise the first commit says where the code came from (the builder's call).
3. **This repository, cleanup:** remove `saldo-ai/`, `server/internal/aigateway` and `server/cmd/saldo-ai`; restore `ci.yml`, `release.yml` and `dependabot.yml` to the single-add-on form they have on `main` wherever the branch changed them only for `saldo-ai` (the matrix, the `addon` and `allow_dev` inputs, the tag prefix, the build step); fix `docs/architecture.md`, `docs/security-baseline.md`, `saldo/DOCS.md`, `analysis.md` 13.7 and the 1.4 plan folder.
4. **Gates:** the full Go and web gate here; the same in the new repository; a fresh-reader review per task and a final review per repository, as on this branch.
5. **The owner:** create the repository, publish the first `home-ai:0.1.0-dev` image, set the ghcr package public, add the second repository in Home Assistant, install, and run the real-server check (it gates `home-ai 0.1.0`). Saldo 1.4.0 itself does not need `home-ai` released (the AI stays off without `ai_secret`), but its documentation links to the new repository, so that repository must exist and be public by the time 1.4.0 is merged.

**What approach A costs the owner (accepted):** two repository addresses for every installer who wants the AI; a second ghcr package to make public by hand; two pipelines to keep current; the contract copied into two repositories (golden files plus a version note; no automatic cross-repository check, an optional CI job could fetch the other side's files later); and a longer road to Saldo 1.4.0, because the gateway is rebuilt generically before the merge. **If it turns out wrong:** merging back into one repository is as much work as the move itself; there is no data to migrate because nothing was released.

**Build plan.** After the owner approves this document the build plan (tasks, tests, review focus) is written with the writing-plans skill and executed task by task with a review per task, as `saldo-ai` was.

## What could not be verified

- How the Configuration tab renders a list of objects, masks nested passwords and shows nested translations (frontend code not read; spike proposed).
- Cross-repository name resolution, and that the container's own hostname equals the DNS name other add-ons use (the current derivation already assumes it).
- Where the Home Assistant UI shows an add-on's hostname.
- That the Supervisor release on the owner's server matches `main` (all source was read from `main`).
- What a slug change leaves behind; what the Supervisor does when the `version` tag has no image (no documented fallback to a local build).
- Whether Supervisor error text echoes a rejected secret value.
- Maximum size of the options or number of list items (none found, none documented).
- Anonymous pull of a new ghcr package from a second repository, and the `GITHUB_TOKEN` namespace caveat.
- Gemini, OpenAI and `custom` behaviour for any profile but the current one; a future `extract`.
- Carried over from the branch: the `release.yml` expressions (including the empty last line of `tags:`) were checked by reading only; the owner's real-server check of 0.1.0-dev is still open.

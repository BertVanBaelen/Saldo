# Version 1.4 · AI category suggestions (saldo-ai)

**After this version you can** install a second add-on, `saldo-ai`, that suggests a category for a counterparty Saldo has not seen before, through a provider you choose: Gemini, OpenAI or any OpenAI-compatible server (one on your own network keeps the text at home). After each bank sync the suggestion appears in the existing suggestions list as a "Voorstel van AI", and you confirm or dismiss it with a tap. Meer shows one line with the provider and whether names and communications leave your network. Saldo works exactly as before when the add-on is absent, off, down or slow.

Status: **built on branch `v1.4-saldo-ai`** (15 December 2026), with the Saldo side (`server/internal/ai`, `ledger/aisuggest.go`, migration 0030, `GET /api/ai/status`, the options `ai_secret` and `ai_host`), the gateway add-on (`server/cmd/saldo-ai`, `server/internal/aigateway`, `saldo-ai/`), the web changes and the demo story. **Release gate:** `saldo-ai` stays `0.1.0-dev` (the release policy's way to merge without releasing) until the owner has done the [real-server check](#real-server-check-owner-gates-saldo-ai-010) below. Saldo's own `1.4.0` follows the usual release rules (migration 0030 is additive, but take a backup first).

Design: [docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md](../../docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md). Plan: [docs/superpowers/plans/2026-12-15-saldo-ai-addon.md](../../docs/superpowers/plans/2026-12-15-saldo-ai-addon.md). Roadmap: [../README.md](../README.md). MCP and a chatbot are parked in [vX-later](../vX-later/README.md), unchanged.

## Why
A first-time counterparty has no history, so the suggestions of 0.4 (rules, then the category chosen most often for a counterparty seen at least twice) say nothing about it. A model that reads the counterparty and the communication can. The owner wants it as a **separate add-on** with a switch between a local and a cloud model. This reverses one decision of [1.2](../v1.2-receipts/README.md) on purpose (no hosted LLM, no user-supplied key): for `saldo-ai` the owner decided otherwise. What stays: **Saldo itself accepts no AI URL, holds no AI key and sends nothing to any provider; its only outbound AI traffic goes to the add-on, at the hostname the installer typed (`ai_host`) or the derived add-on host.** Saldo does not check what that host is: a mistyped or public hostname would receive the shared secret and the masked text, an entry of the installer and accepted ([security baseline](../../docs/security-baseline.md)). Only `saldo-ai` has a key and internet access, and it is off until the installer picks a provider.

## Features
| Id | Feature | Phase |
|---|---|---|
| AI-1 | The `saldo-ai` add-on: one OpenAI-compatible adapter with presets (`gemini`, `openai`, `custom`), a shared secret, a daily cap, and an answer that is only ever one of the offered categories or none | 1.4-1 |
| AI-2 | A step after each bank sync asks about new counterparties; the answer is stored per counterparty and direction and shown as an AI item in the existing suggestions list, confirmed or dismissed like any other | 1.4-2 |
| AI-3 | A status line on Meer: which provider is active and whether text leaves the network | 1.4-2 |
| AI-4 | A local engine (`llama.cpp` with a Qwen model) and a benchmark on the owner's own categorised rows | 1.4-4 (not built) |

## Phases
| Phase | Title | Size | Features | Status |
|---|---|---|---|---|
| 1.4-1 | Gateway add-on: `saldo-ai/` (config, DOCS, CHANGELOG, Dockerfile), `server/cmd/saldo-ai`, adapter, presets, validation, daily cap, tests with an `httptest` provider | M | AI-1 | built |
| 1.4-2 | Saldo side: `internal/ai` (masking, client, fake, the step), `ledger/aisuggest.go`, migration 0030, options and status route, the web card and the Meer line, privacy rows, the demo story, docs | M | AI-2, AI-3 | built |
| 1.4-3 | Release plumbing: `release.yml` and CI per add-on with independent versions, `ghcr.io/<owner>/saldo-ai`, the version files and the CHANGELOG of both add-ons | S | – | built (`release.yml` and CI per add-on, Saldo 1.4.0, `saldo-ai` 0.1.0-dev); left: the real-server check, then `saldo-ai` 0.1.0 |
| 1.4-4 | Local engine and benchmark: `local` as a fourth provider that points at a bundled engine; the model is chosen on real data | L | AI-4 | **not built**, its own design after 0.1.0 has run on real data |

Sizes: **2 M · 1 S** now, plus 1 L later.

**Phase 4 is not built.** "Local" today means a `custom` provider that points at an OpenAI-compatible server on the owner's network (for example Ollama), nothing bundled. The model for a bundled engine is chosen on real data, so that design waits until `saldo-ai` 0.1.0 has run.

## How it works
- **When and what.** A step that runs after each bank sync, only when `ai_secret` is set. A **unit** is a counterparty (the normalised key) plus a direction (`in` or `out`, from the sign of the amount). The step picks units from open rows (no category, no split part, amount not 0) booked in the last 90 days, newest first, in batches of at most 20. It skips own-account transfers, rows without a counterparty name, units whose counterparty has a frequency suggestion or any confirmed or dismissed decision, and units already answered by the current model. A "no answer" is asked again after 30 days; a direction without any candidate category stores "no answer" without a call; a model change asks again and the new answer replaces the old one.
- **Sent per question.** The counterparty and the communication, masked in Saldo (IBANs, structured communications, e-mail addresses, runs of 6 or more digits even with separators, amounts including `750,-`) and cut to 200 characters; the direction; the candidate category paths with their IDs. **Never** the amount, the date, the IBAN of either side, the account, the user, the balance, a note or a receipt. Masking over-masks on purpose (a date, a house number with a postal code). **Names of people inside free text cannot be masked reliably.**
- **The add-on.** A shared secret of at least 16 characters (the same text in both add-ons), compared in constant time; no redirects; a 60 s provider timeout; body caps; a daily cap (default 300, a counter in the add-on's own `/data`); answers limited to the candidate IDs or none. It has no database access and logs no key and no row text. `model` has no default and is required once a provider is chosen. A small page in the Home Assistant sidebar (Ingress, port 8100, administrators only) shows the last 200 calls with model, answer, tokens and duration; their text only with `show_requests`, in memory only.
- **Stored and shown.** One answer per (counterparty key, direction) in `ai_suggestions`, with no user or account column. `GET /api/suggestions` adds AI items (`source: "ai"`, level `low`, no percentage) for the viewer's own open rows on accounts they may edit; a frequency suggestion for the same counterparty wins. Confirm and dismiss use the existing routes; confirming an AI item categorises only the rows of its direction. AI items are not part of the history backfill.
- **Demo.** Demo mode and the tests use `ai.Fake`; the demo status says provider `demo`, and one invented counterparty (Brasserie De Gouden Leeuw) carries a stored AI answer so the card shows without an add-on.

Where it is written down: [docs/architecture.md](../../docs/architecture.md), [docs/security-baseline.md](../../docs/security-baseline.md) ("saldo-ai (1.4)"), [docs/api.md](../../docs/api.md) (suggestions and `GET /api/ai/status`), [saldo/DOCS.md](../../saldo/DOCS.md) (the two options) and [saldo-ai/DOCS.md](../../saldo-ai/DOCS.md) (what leaves your network).

## Decisions
| # | Decision | Who |
|---|---|---|
| D1 | A separate add-on, `saldo-ai`, next to Saldo | user, 15 Dec 2026 |
| D2 | Local or cloud is a switch; Gemini, OpenAI and Qwen are the models named | user |
| D3 | One switch for the whole add-on, for everyone, shared account members included | user |
| D4 | The AI only suggests, after a sync, for rows still without a category after the rules and the frequency suggestion; the user confirms | user |
| D5 | The installer owns the add-on's configuration (provider, key, URL, the provider's terms); the developer owns what the code does | user |
| D6 | Gateway first, the local engine in a second step | user |
| D7 | Rows booked in the last 90 days only, newest unit first, at most 300 calls a day | owner, 15 Dec 2026 |
| D8 | `saldo-ai` stays `0.1.0-dev` until the real-server check is done | developer's call |
| D9 | An internal-only MCP that the add-on calls was considered and not chosen ([vX-later](../vX-later/README.md)) | user, with the reasons written down |

## Known limits
1. **A confirmed AI suggestion makes a rule without a direction, and the rule engine does not check the category type against the sign.** After confirming an **income** suggestion, a later purchase from that counterparty can land in an income category. A manual rule has the same limit today.
2. **One decision hides both directions.** Dismissing or confirming either direction of a counterparty hides the other direction from AI questions, and a dismissal holds for every model.
3. **A big backlog takes time.** On a first activation with a big backlog the step may need days: the add-on answers at most 300 questions a day (its daily cap, one question per unit), so a big backlog is worked off over several days.
4. **A missing add-on is quiet.** With `ai_secret` set but the add-on missing, or the two secrets different, Saldo shows no AI row and no error in the app. The reason is one warning per sync round in Saldo's own log ("ai: add-on status unavailable"): it tells a wrong secret (status 401) from an unreachable add-on.
5. **No bundled local model yet.** The local engine (`llama.cpp` with Qwen) and the benchmark are phase 4 and not built; "local" means a `custom` provider on the owner's network. MCP and a chatbot are parked in [vX-later](../vX-later/README.md).
6. **Failed sign-ins on the add-on's port are not throttled.** Accepted: the secret has at least 16 characters. Also accepted: any add-on on Home Assistant's network can reach the gateway, but it needs the secret ([security baseline](../../docs/security-baseline.md)).
7. **People's names in free text** cannot be masked reliably; the add-on's documentation says so under "What leaves your network".

## Non-goals
A chat or an MCP server; classifying receipt lines (the same contract could serve it later); creating categories; training or fine-tuning; OCR; an AI answer applied without a tap; a per-account or per-user switch.

## Working agreement
As in 1.2 and 1.3: brief tests per step, **one full run at the end**; the plan, `docs/` and the CHANGELOGs kept current as the scope changes; the ponytail rule (smallest change that fully works, no new dependency: Go standard library only); Dutch UI text, English code and docs; invented data only (the repository is public).

## Real-server check (owner, gates `saldo-ai` 0.1.0)
Nothing below can be tested without the real Home Assistant server and a provider key.
0. Merging this branch releases Saldo 1.4.0 (AI stays off: `ai_secret` is unset). The store then lists "Saldo AI 0.1.0-dev", which cannot be installed yet because no image exists. Publish it: GitHub > Actions > Release > Run workflow > add-on `saldo-ai`, tick `allow_dev` (image `ghcr.io/<owner>/saldo-ai:0.1.0-dev`, no tag, no release). A new ghcr package starts private: set its visibility to Public (GitHub > your profile > Packages > saldo-ai > Package settings), or Home Assistant cannot pull it. Then reload the add-on store and install Saldo AI.
1. Install `saldo-ai`, set `provider: gemini`, a pinned `model` (not a `-latest` alias), `api_key` and a `shared_secret` of at least 16 characters, start it; the log shows a status line and no key. Also watch that Home Assistant accepts the option schema `password(16,)?`: it was checked against the Supervisor source (`RE_SCHEMA_ELEMENT` in `supervisor/apps/options.py`: both bounds optional, the trailing `?` optional) and is still to be seen working here (a shorter secret is refused when you save).
2. In Saldo's options set `ai_secret` to the same value (and restart Saldo); open Meer: the "Categoriesuggesties" row names Google Gemini.
3. Read Saldo's hostname on its Info tab (`<hash>-saldo`); confirm that `<hash>-saldo-ai` resolves (else set `ai_host`).
4. Press "Sync now" in Saldo (or wait for the nightly sync); a little later an AI suggestion shows under Categorieën for a new counterparty; confirm one.
5. Open "Saldo AI" in the Home Assistant sidebar (Ingress): the page loads with the statistics; the cards show tokens and durations after a sync; set `show_requests: true`, restart the add-on, run "Sync now" and check that the question and the answer appear. The Ingress listener must refuse everyone but Home Assistant. Opening port 8100 from another machine proves nothing (the port is not published); the real check is from another add-on on the internal network, for example the SSH add-on: `curl -i http://<hash>-saldo-ai:8100/` must answer 403, and "Saldo AI" in the sidebar must open the page.
6. Then set `saldo-ai/config.yaml` to `0.1.0` (and its CHANGELOG heading) and merge to release it. After that first real release, check that the package is still public.

Verified earlier on 15 Dec 2026 by the owner on the Home Assistant server (invented data; whether the key's project had billing was not checked): Gemini's OpenAI-compatible endpoint accepts the strict JSON-schema `response_format` with a string enum plus `none`. Not tested: whether the key's project has billing (the free-tier terms differ), OpenAI, and `custom`.

## Concepts
category, categorisation-rule, transaction, user-and-visibility, shared-account, app-shell.

# Version 1.4 · AI category suggestions (Home AI)

**After this version you can** install a second add-on, **Home AI** (its own repository, `https://github.com/BertVanBaelen/home-ai`), that suggests a category for a counterparty Saldo has not seen before, through a provider you choose: Gemini, OpenAI or any OpenAI-compatible server (one on your own network keeps the text at home). After each bank sync the suggestion appears in the existing suggestions list as a "Voorstel van AI", and you confirm or dismiss it with a tap. Meer shows one line with the provider and whether names and communications leave your network. Saldo works exactly as before when the add-on is absent, off, down or slow.

Status: **built on branch `v1.4-saldo-ai`** (15 December 2026), with the Saldo side (`server/internal/ai`, `ledger/aisuggest.go`, migration 0030, `GET /api/ai/status`, the options `ai_secret` and `ai_host`), the web changes and the demo story. The gateway add-on was first built here as `saldo-ai`; on 16 December 2026 it moved to its own repository as the generic add-on Home AI (decision D-home-ai below), and Saldo became its first client, speaking contract v1. **Release gate:** Saldo's own `1.4.0` follows the usual release rules (migration 0030 is additive, but take a backup first), and nothing in this repository releases Home AI: it stays `0.1.0-dev` in its own repository until the owner has done its real-server check ([below](#real-server-check-owner-gates-home-ai-010)).

Design: [docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md](../../docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md), partly superseded by [docs/superpowers/specs/2026-12-16-home-ai-generalisation-design.md](../../docs/superpowers/specs/2026-12-16-home-ai-generalisation-design.md) (the gateway moved to Home AI). Plan: [docs/superpowers/plans/2026-12-15-saldo-ai-addon.md](../../docs/superpowers/plans/2026-12-15-saldo-ai-addon.md) and, for the Saldo side of the move, [docs/superpowers/plans/2026-12-16-home-ai-saldo-side.md](../../docs/superpowers/plans/2026-12-16-home-ai-saldo-side.md). Roadmap: [../README.md](../README.md). MCP and a chatbot are parked in [vX-later](../vX-later/README.md), unchanged.

## Why
A first-time counterparty has no history, so the suggestions of 0.4 (rules, then the category chosen most often for a counterparty seen at least twice) say nothing about it. A model that reads the counterparty and the communication can. The owner wants it as a **separate add-on** with a switch between a local and a cloud model. This reverses one decision of [1.2](../v1.2-receipts/README.md) on purpose (no hosted LLM, no user-supplied key): for the AI add-on the owner decided otherwise. What stays: **Saldo itself accepts no AI URL, holds no AI key and sends nothing to any provider; its only outbound AI traffic goes to the add-on, at the host name the installer typed (`ai_host`, required: lower case, no port, no scheme; nothing is worked out from Saldo's own host name).** Saldo checks no more than the form of that host name: a mistyped or public host name would receive the secret and the masked text, an entry of the installer and accepted ([security baseline](../../docs/security-baseline.md)). Only Home AI has a key and internet access, and it is off until the installer picks a provider.

## Features
| Id | Feature | Phase |
|---|---|---|
| AI-1 | The AI add-on (first `saldo-ai`, now Home AI in its own repository): one OpenAI-compatible adapter with presets (`gemini`, `openai`, `custom`), a secret and a daily limit per client, and an answer that is only ever one of the offered categories or none | 1.4-1 |
| AI-2 | A step after each bank sync asks about new counterparties; the answer is stored per counterparty and direction and shown as an AI item in the existing suggestions list, confirmed or dismissed like any other | 1.4-2 |
| AI-3 | A status line on Meer: which provider is active and whether text leaves the network | 1.4-2 |
| AI-4 | A local engine (`llama.cpp` with a Qwen model) and a benchmark on the owner's own categorised rows | 1.4-4 (not built) |

## Phases
| Phase | Title | Size | Features | Status |
|---|---|---|---|---|
| 1.4-1 | Gateway add-on: adapter, presets, validation, daily cap, tests with an `httptest` provider. Built here as `saldo-ai` (15 Dec); **moved to `BertVanBaelen/home-ai`** and made generic there (16 Dec, D-home-ai): clients list, profiles, contract v1 | M | AI-1 | moved; built there as Home AI `0.1.0-dev` |
| 1.4-2 | Saldo side: `internal/ai` (masking, client, fake, the step), `ledger/aisuggest.go`, migration 0030, options and status route, the web card and the Meer line, privacy rows, the demo story, docs; since D-home-ai the client speaks contract v1 (`/v1/choose`, `/v1/status`), `ai_host` is required and the tests replay copies of the contract's golden files | M | AI-2, AI-3 | built |
| 1.4-3 | Release plumbing: first `release.yml` and CI per add-on; since D-home-ai this repository releases one add-on again (`release.yml`, CI and Dependabot as on `main`), Saldo 1.4.0, and Home AI has its own pipeline in its repository | S | – | done on the Saldo side (Saldo 1.4.0); left: Home AI's real-server check, then Home AI 0.1.0 in its repository |
| 1.4-4 | Local engine and benchmark: `local` as a fourth provider that points at a bundled engine; the model is chosen on real data | L | AI-4 | **not built**, its own design after 0.1.0 has run on real data |

Sizes: **2 M · 1 S** now, plus 1 L later.

**Phase 4 is not built.** "Local" today means a `custom` provider that points at an OpenAI-compatible server on the owner's network (for example Ollama), nothing bundled. The model for a bundled engine is chosen on real data, so that design waits until Home AI 0.1.0 has run.

## How it works
- **When and what.** A step that runs after each bank sync, only when `ai_secret` is set. A **unit** is a counterparty (the normalised key) plus a direction (`in` or `out`, from the sign of the amount). The step picks units from open rows (no category, no split part, amount not 0) booked in the last 90 days, newest first, in batches of at most 20. It skips own-account transfers, rows without a counterparty name, units whose counterparty has a frequency suggestion or any confirmed or dismissed decision, and units already answered by the current model. A "no answer" is asked again after 30 days; a direction without any candidate category stores "no answer" without a call; a model change asks again and the new answer replaces the old one.
- **Sent per question.** The counterparty and the communication, masked in Saldo (IBANs, structured communications, e-mail addresses, runs of 6 or more digits even with separators, amounts including `750,-`) and cut to 200 characters; the direction; the candidate category paths with their IDs. **Never** the amount, the date, the IBAN of either side, the account, the user, the balance, a note or a receipt. Masking over-masks on purpose (a date, a house number with a postal code). **Names of people inside free text cannot be masked reliably.**
- **The add-on (Home AI, its own repository).** One entry per client in its `clients` option: a `name`, a `secret` of at least 16 characters (the same text as Saldo's `ai_secret`) and the profile `saldo-categorise`, plus an optional `daily_limit` (default 300, 1 to 5000). It compares the secret in constant time, follows no redirect, gives its provider 60 s, caps the bodies, answers only a candidate id or none, has no database access and logs no key and no row text. Its request page (Ingress, administrators only) shows the last 200 calls per client; their text only with `show_requests`, in memory only. All of it is written down in the Home AI repository: `DOCS.md` and `docs/contract-v1.md`. Saldo reaches it at `http://<ai_host>:8099` with `POST /v1/choose` (the category ids as decimal strings) and `GET /v1/status`.
- **Stored and shown.** One answer per (counterparty key, direction) in `ai_suggestions`, with no user or account column. `GET /api/suggestions` adds AI items (`source: "ai"`, level `low`, no percentage) for the viewer's own open rows on accounts they may edit; a frequency suggestion for the same counterparty wins (since 1.4.3 only when it has the same category). Confirm and dismiss use the existing routes; confirming an AI item categorises only the rows of its direction. AI items are not part of the history backfill.
- **Demo.** Demo mode and the tests use `ai.Fake`; the demo status says provider `demo`, and one invented counterparty (Brasserie De Gouden Leeuw) carries a stored AI answer so the card shows without an add-on.

Where it is written down: [docs/architecture.md](../../docs/architecture.md), [docs/security-baseline.md](../../docs/security-baseline.md) ("Home AI (1.4)"), [docs/api.md](../../docs/api.md) (suggestions and `GET /api/ai/status`), [saldo/DOCS.md](../../saldo/DOCS.md) (setting it up, the two options and troubleshooting) and, in the Home AI repository, `DOCS.md` (what leaves your network) and `docs/contract-v1.md`.

## Decisions
| # | Decision | Who |
|---|---|---|
| D1 | A separate add-on next to Saldo (first built here as `saldo-ai`, since D-home-ai in its own repository as Home AI) | user, 15 Dec 2026 |
| D2 | Local or cloud is a switch; Gemini, OpenAI and Qwen are the models named | user |
| D3 | One switch for the whole add-on, for everyone, shared account members included | user |
| D4 | The AI only suggests, after a sync, for rows still without a category after the rules and the frequency suggestion; the user confirms | user |
| D5 | The installer owns the add-on's configuration (provider, key, URL, the provider's terms); the developer owns what the code does | user |
| D6 | Gateway first, the local engine in a second step | user |
| D7 | Rows booked in the last 90 days only, newest unit first, at most 300 calls a day (Home AI's default limit for a client) | owner, 15 Dec 2026 |
| D8 | The AI add-on stays `0.1.0-dev` (now Home AI, in its own repository) until its real-server check is done | developer's call |
| D9 | An internal-only MCP that the add-on calls was considered and not chosen ([vX-later](../vX-later/README.md)) | user, with the reasons written down |
| D-home-ai | **The gateway moved to its own repository (16 December 2026):** `BertVanBaelen/home-ai`, the generic add-on Home AI (name `home-ai`), which Saldo uses as its first client. The wire is contract v1 (`POST /v1/choose`, `GET /v1/status`); `ai_host` is required and nothing is worked out from Saldo's own host name, because the host name depends on the repository an add-on is installed from; the provider, key and model live in Home AI only; each client has its own secret, profile and daily limit there. This repository went back to one add-on. The gateway was called `saldo-ai` until then. Design: [2026-12-16-home-ai-generalisation-design.md](../../docs/superpowers/specs/2026-12-16-home-ai-generalisation-design.md) | owner, 16 Dec 2026 |

## Known limits
1. **A confirmed AI suggestion makes a rule (since 1.4.1 only when the box "Ook een regel maken voor …" is ticked) without a direction, and the rule engine does not check the category type against the sign.** After confirming an **income** suggestion, a later purchase from that counterparty can land in an income category. A manual rule has the same limit today.
2. **One decision hides both directions.** Dismissing or confirming either direction of a counterparty hides the other direction from AI questions, and a dismissal holds for every model.
3. **A big backlog takes time.** On a first activation with a big backlog the step may need days: Home AI answers at most `daily_limit` questions a day for the Saldo client (default 300, one question per unit, set by the installer in Home AI), so a big backlog is worked off over several days.
4. **A missing add-on is quiet.** With `ai_secret` set but the add-on missing, the host name wrong, the two secrets different or the add-on speaking another contract version, Saldo shows no AI row and no error in the app. The reason is one warning per sync round in Saldo's own log ("ai: add-on status unavailable"): it tells a wrong secret (status 401) from an unreachable add-on and from another contract version. A wrong `ai_host` form (capitals, a port, a scheme, a trailing dot) or an empty one is one warning at start, and the AI step stays off.
5. **No bundled local model yet.** The local engine (`llama.cpp` with Qwen) and the benchmark are phase 4 and not built; "local" means a `custom` provider on the owner's network. MCP and a chatbot are parked in [vX-later](../vX-later/README.md).
6. **Failed sign-ins on Home AI's port are not throttled** (Home AI's own accepted limit: the secret has at least 16 characters). Also accepted: any add-on on Home Assistant's network can reach Home AI, but it needs a client secret ([security baseline](../../docs/security-baseline.md)).
7. **People's names in free text** cannot be masked reliably; `saldo/DOCS.md` and the Home AI documentation say so, the latter under "What leaves your network".

## Non-goals
A chat or an MCP server; classifying receipt lines (the same contract could serve it later); creating categories; training or fine-tuning; OCR; an AI answer applied without a tap; a per-account or per-user switch.

## Working agreement
As in 1.2 and 1.3: brief tests per step, **one full run at the end**; the plan, `docs/` and the CHANGELOGs kept current as the scope changes; the ponytail rule (smallest change that fully works, no new dependency: Go standard library only); Dutch UI text, English code and docs; invented data only (the repository is public).

## Real-server check (owner, gates Home AI 0.1.0)
Nothing below can be tested without the real Home Assistant server and a provider key. **Home AI's own check is in its repository: `docs/real-server-check.md`** (publishing its dev image, making the package public, adding the repository in Home Assistant, the provider and key, the client entry, the Configuration tab, finding the host name, its page, a second client, port 8100, the release). Do that first; it ends with Saldo connected. The Saldo-side steps:
0. Merging this branch releases Saldo 1.4.0 (AI stays off: `ai_secret` is unset). Saldo's documentation links to `https://github.com/BertVanBaelen/home-ai`, so that repository must exist and be public by then.
1. With Home AI started (its page and log line show the host name only then), set in Saldo's options `ai_host` to that host name, as it is (lower case, no port, no scheme, no trailing dot: Saldo adds port 8099 itself) and `ai_secret` to the secret of the Saldo entry in Home AI's `clients`; restart Saldo. A wrong form is one warning in Saldo's log at start ("ai_secret is set, but ai_host is missing or is not a host name in lower case ...") and the AI stays off.
2. Open Meer: the "Categoriesuggesties" row names the provider (for Gemini: Google Gemini). If it does not, Saldo's **Log** tab says why ("ai: add-on status unavailable" with a reason; see "When something is wrong" in `saldo/DOCS.md`).
3. Press "Sync now" in Saldo (or wait for the nightly sync); a little later an AI suggestion shows under Categorieën for a new counterparty; confirm one. On Home AI's page, with the client `saldo` selected, the call is listed with model, tokens and duration (text only with `show_requests`).
4. Write down what differs from the documents, in particular whether the host name Home AI shows is the one Saldo reaches (this decides whether `ai_host` as documented works), then release Home AI 0.1.0 from its own repository (step 12 of its check).

Verified earlier on 15 Dec 2026 by the owner on the Home Assistant server (invented data; whether the key's project had billing was not checked): Gemini's OpenAI-compatible endpoint accepts the strict JSON-schema `response_format` with a string enum plus `none`. Not tested: whether the key's project has billing (the free-tier terms differ), OpenAI, and `custom`.

## Concepts
category, categorisation-rule, transaction, user-and-visibility, shared-account, app-shell.

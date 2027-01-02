# Saldo roadmap

Saldo is built in versions. Each version adds a set of **features** that you can use when it is done; each version is split into **phases**, one file per phase. Phase ids are `<version>-<n>` (for example **0.3-2**) and are used in the knowledge base ([`../analysis/`](../analysis/README.md)) to link concepts and screens to the work. Every phase has a **size**: S, M or L (below); there are no dates (decision of 3 Nov 2026).

## Order
Set on 3 Nov 2026 (analysis 10 and 11), extended on 30 Nov 2026 with local receipts before investments, and revised by the user on 8 Dec 2026:
1. **Design first** (0.1): the mockup is frozen as the design reference (3 Nov 2026). No more screens in plain HTML/JS: everything else is built in the React app against the Go server.
2. **The real bank connection first** (0.2): it is the base of the app. Saldo runs on the public domain from day one, so sign-in with trusted devices, hardening and a written security baseline come before the first real link, in the same version.
3. **Daily bank sync** (0.3), then **categorisation** (0.4).
4. **The Bilance import before planning** (0.5): the bank API gives about 90 days of history, the forecast needs 12+ months for quarterly and yearly items.
5. **Shared accounts** (0.6), **overview** (0.7), **planning** (0.8), **notifications** (0.9), each followed where needed by an improvements version with what using it showed (0.5.1, 0.8.1, 0.9.1 and 0.9.2: budgets as totals, averages without spikes, one category picker, category management), before the release gate.
6. **Release gate** (1.0): export, full security review, backup and restore, documentation.
7. **Receivables, Throw Deck and monthly budget extras** (1.1): track money advanced to others and its repayment, categorise quickly, and plan an extra amount for one selected month. BUDGET-1 is implemented locally, not released; receivables and Throw Deck remain in analysis.
8. **Local receipt intelligence** (1.2, moved from 1.1): private PDF storage, line-item extraction, learned mappings and local-model fallback. The existing receipt scope is unchanged.
9. **App features and clearer transfers** (1.3, built 10 Dec 2026, version 1.3.0 set): switch Overzicht, Planning and Vorderingen on or off per user (off means off: tab, Start widgets, notifications, page), choose them at the first sign-in, a Vorderingen widget on Start, and plain wording for what a transfer between your own accounts does. Small, and independent of the receipts.
10. **AI category suggestions** (1.4, built 15 Dec 2026): a second add-on, **Home AI** (its own repository, `BertVanBaelen/home-ai`; the gateway was called `saldo-ai` until 16 Dec 2026), suggests a category for a new counterparty through a provider the installer picks; Saldo asks after each bank sync and the user confirms. The local engine and benchmark are a later phase, MCP and a chatbot stay parked in [vX](vX-later/README.md).
11. **Suggestions where you work** (1.4.1, built 22 Dec 2026, version 1.4.1 set): a small improvements version after using 1.4.0 with the owner's four requests. Confirming a suggestion makes a rule only when a box is ticked, the suggestion shows on the uncategorised transaction (list row and detail, one button to use it) and Opslaan stays in view in the detail; the guide for adding a client to Home AI is designed and planned in the `home-ai` repository, not here. No migration. To verify in the demo and on a real phone: see [v1.4.1-improvements](v1.4.1-improvements/README.md).
12. **Import run fix** (1.4.2, 22 Dec 2026, version 1.4.2 set): a rare bug found through a flaky test in CI. An import of one file over several accounts could be split into two runs when the clock moved to the next second between two batches, so the history showed two runs and "Alles ongedaan maken" removed only part of the file. An import now reads its creation time once. No migration. See [v1.4.2-import-run-fix](v1.4.2-import-run-fix/README.md).
13. **Vraag AI** (1.4.3, built 24 Dec 2026, version 1.4.3 set): an uncategorised transaction says what Home AI did for it and has a button to ask it now, also beside a suggestion of Saldo itself. No migration. See [v1.4.3-ask-ai](v1.4.3-ask-ai/README.md).
14. **AI on receipt lines** (1.4.4, built 24 Dec 2026, version 1.4.4 set): the review of a till receipt asks Home AI about the lines Saldo does not know, on a tap. Migration 0031. See [v1.4.4-ai-receipt-lines](v1.4.4-ai-receipt-lines/README.md).
15. **Savings and investments** (2.0, built 25 to 30 Dec 2026, version 2.0.0 set): what you save and invest and how much of it is growth, on the page Vermogen, with closing prices every night and a read-only link with Saxo. All six main tabs stand in the bar of a phone. Migrations 0032 to 0034. See [v2.0-investments](v2.0-investments/README.md).

```mermaid
flowchart LR
  v01[0.1 Mockup] --> v02[0.2 Foundation and first bank link]
  v02 --> v03[0.3 Bank sync] --> v04[0.4 Categorisation] --> v05[0.5 Bilance import]
  v05 --> v06[0.6 Shared accounts] --> v07[0.7 Overview] --> v08[0.8 Planning] --> v09[0.9 Notifications] --> v10[1.0 Release]
  v10 --> v11[1.1 Receivables, Throw Deck and budget extras] --> v12[1.2 Local receipts] --> v13[1.3 App features and clearer transfers] --> v14[1.4 AI category suggestions] --> v141[1.4.1 Suggestions on the transaction] --> v142[1.4.2 Import run fix] --> v143[1.4.3 Vraag AI] --> v144[1.4.4 AI on receipt lines] --> v20[2.0 Savings and investments]
```

## Versions at a glance

| Version | Name | After this version you can … | Analysis | Size | Status |
|---|---|---|---|---|---|
| [0.1](v0.1-mockup/README.md) | Mockup | click through the screens with demo data: the frozen design reference | 12, 13.6 | done | done |
| [0.2](v0.2-foundation/README.md) | Foundation and first bank link | install the add-on, sign in on your domain on trusted devices, and see your real Argenta accounts and transactions | S1, M0, 6, 7 | 1 S · 3 M · 2 L | built, to verify |
| [0.3](v0.3-bank-sync/README.md) | Bank sync | rely on a nightly sync without duplicates, consent reminders, Transacties, Rekeningen, manual accounts and a CSV import | M1 | 1 S · 4 M · 1 L | released (0.3.0), verifying |
| [0.4](v0.4-categorisation/README.md) | Categorisation | have rules categorise transactions and fix the rest in a tap | M2 | 1 S · 3 M | released (0.4.0), verifying |
| [0.5](v0.5-bilance-import/README.md) | Bilance import | bring in your full Bilance history, mapped to your categories, without duplicates | S2, M6 | 2 S · 4 M | released (0.5.0), verifying |
| [0.5.1](v0.5.1-category-look/README.md) | Category look and picker | pick your own emoji and colours for categories, find a category in two taps, and a failed account of a bank link says why (sync hardened, live cause unconfirmed) | - | 1 S · 3 M | released (0.5.1), verifying |
| [0.6](v0.6-shared-accounts/README.md) | Shared accounts | share the joint account with Partner, each seeing only your own accounts | M3 | 2 S · 2 M · 1 L | released (0.6.0), verifying |
| [0.7](v0.7-overview/README.md) | Overview | see income, spending and savings per period, per account and category | M4 | 3 S · 2 M | released (0.7.0), verifying |
| [0.8](v0.8-planning/README.md) | Planning | know how each coming month ends for each account, and how much is free to spend; savings categories, shared accounts by invitation, Overzicht sheets | M5 | 7 M · 3 L | released (0.8.0), verifying |
| [0.8.1](v0.8.1-improvements/README.md) | Improvements | month result and lowest point, stacked uit bar, budgets and balance on Overzicht, breakdown sheets, one Planning instellen screen, contributors without Saldo | M5 | 3 S · 4 M · 2 L | released (0.8.1), verifying |
| [0.9](v0.9-notifications/README.md) | Notifications | get push (Android and iPhone) and e-mail warnings before an account goes into its buffer or below zero, and about bank links, joins, contributions and new devices, and a week and month receipt | 4.4, 4.9 | 1 S · 5 M · 3 L | released (0.9.0, 25 Nov 2026), verifying (the real phones and mail clients are open, 0.9-5; refined 18 and 23 Nov 2026) |
| [0.9.1](v0.9.1-improvements/README.md) | Improvements | open a subcategory of Overzicht in its own sheet, see the running month, quarter and year beside the complete ones, give recurring costs a category and set each budget as the total per month (Vast + Extra = Totaal), warned when it is below the fixed costs or the 6-month average | M4, M5 | 2 S · 4 M | released (0.9.1, 25 Nov 2026), verifying |
| [0.9.2](v0.9.2-improvements/README.md) | Improvements | see on Start the lowest balance of each coming month and how much to top up, be warned on Budgetten when a recurring cost is not counted in its budget, trust that one exceptional month no longer pulls up every average, pick a category with one field and a drawer or popover, and manage the category tree with a menu per category (move, copy, merge, archive, delete), archived categories as a filter, the rules on the category's own page and a notice to the others when you merge or delete | M4, M5 | 3 S · 9 M · 1 L | released (0.9.2, 2 Dec 2026), verifying |
| [1.0](v1.0-release/README.md) | Release | run Saldo with a full security review, tested backups and an export | 13.4 | 3 S · 1 M | ready as 1.0.0, releases when merged to main |
| [1.1](v1.1-receivables-and-planning/README.md) | Receivables, Throw Deck and monthly budget extras | record who owes part of a transaction, track repayments and weekly reminders, categorise quickly, and increase a budget for one selected month | user decisions, 8 Dec 2026 | remaining work to size | BUDGET-1 implemented locally; remaining features in analysis |
| [1.2](v1.2-receipts/README.md) | Local receipts and line categorisation | attach a PDF receipt, extract and categorise its lines locally, learn corrections and apply a reviewed split to the transaction | – | 1 S · 4 M · 1 L | built, version 1.2.0 set on branch `v1.2-receipts` (10 Dec 2026), released on merge to `main` |
| [1.3](v1.3-app-features-and-transfers/README.md) | App features and clearer transfers | switch Overzicht, Planning and Vorderingen on or off (off means off everywhere), choose them at your first sign-in, see a Vorderingen widget on Start, and read plainly what a transfer between your own accounts does | user request, 10 Dec 2026 | 4 S · 1 M | built, version 1.3.0 set |
| [1.4](v1.4-saldo-ai/README.md) | AI category suggestions (Home AI) | get a category suggested for a new counterparty by an AI provider you choose (Gemini, OpenAI or a server of your own), through a second add-on in its own repository, and confirm it with a tap; Saldo works as before without the add-on | user request, 15 Dec 2026 | 2 M · 1 S, later 1 L | built on branch `v1.4-saldo-ai`; the gateway moved to `BertVanBaelen/home-ai` on 16 Dec 2026; Home AI stays `0.1.0-dev` there until its real-server check |
| [1.4.1](v1.4.1-improvements/README.md) | Improvements | confirm a suggestion without making a rule unless you tick "Ook een regel maken", see the suggestion on an uncategorised transaction in the list and in its detail and use it with one button, and keep Opslaan in view while the detail scrolls (phone sheet, desktop panel, split editor) | user requests, 22 Dec 2026 | 6 S · 1 M | merged to `main` as PR #45 (22 Dec 2026), version 1.4.1; to verify on a real phone |
| [1.4.2](v1.4.2-import-run-fix/README.md) | Fix | one file imported over several accounts is always one run, so undoing the run removes the whole file | a flaky CI test, 22 Dec 2026 | 1 S | merged to `main` as PR #46 (30 Dec 2026), version 1.4.2 |
| [1.4.3](v1.4.3-ask-ai/README.md) | Vraag AI | see on an uncategorised transaction whether AI looked at it and what it found, and ask it now with one button, also when Saldo already suggests a category itself | user requests, 22 and 24 Dec 2026 | 5 S · 1 M | merged to `main` as PR #47 (30 Dec 2026), version 1.4.3 |
| [1.4.4](v1.4.4-ai-receipt-lines/README.md) | AI on receipt lines | get a suggestion from AI for every line of a till receipt that Saldo does not know, with one tap per receipt | user request, 24 Dec 2026 (RECEIPT-5 of 1.2) | 4 S · 1 M | merged to `main` as PR #48 (30 Dec 2026), version 1.4.4; the trial with a real model was not done, the owner tries it on their own receipts |
| [2.0](v2.0-investments/README.md) | Savings and investments | see what you save and invest and how much of it is growth, with a closing price every night for ETFs and shares | design of 25 Dec 2026 | 3 S · 5 M · 1 L | built on branch `v2.0-savings-and-investments`, version 2.0.0 set (30 Dec 2026); released on merge to `main`; the owner's own Saxo account in the app still to try |
| [vX](vX-later/README.md) | Later, not scheduled | ask an outside AI about your budget through a read-only MCP server; chat with your budget inside Saldo | user request, 15 Dec 2026 | to size | parked, analysis notes only |

**Sizes** are relative effort, not dates: **S** = a few days of focused work, **M** = about a week, **L** = about two weeks or more. They help to pick the next phase and to see which versions are heavy (0.2 and 0.8).

**Real data:** from 0.2-6 on, Saldo holds your real bank data on the live add-on. The fake bank provider serves the demo story for tests and local development only; CI never calls a real bank. Nothing real is ever committed: the repository is public.

## Current next steps (8 Dec 2026)

- **1.0:** the [Android notification fix](v1.0-release/bugs/BUG-week-history-notification.md) is implemented locally and awaits a physical-phone retest after deployment. The reported icon cause is not yet confirmed on the device.
- **1.1:** BUDGET-1 is implemented locally; finish its visual/device release checks. Continue the [receivables and Throw Deck analysis](v1.1-receivables-and-planning/README.md): net-own-expense accounting and certainty-based automatic repayment matching are confirmed, but lifecycle edge cases and the deck interaction still need decisions before their implementation plans.
- **1.2 (10 Dec 2026):** 1.1.0 is released. Receipts are built on branch `v1.2-receipts` (version 1.2.0 set) as the **learned-list version, without a model** (PDF text with `pdftotext`, discounts, rest line, review, split, learned list); the local model (RECEIPT-5), the transaction suggestion (RECEIPT-3) and a screen for the learned list are deferred. Still to check on the real add-on: Poppler's `-raw` output on the user's tickets, opening the PDF on a phone, and a sample from other shops. See [v1.2-receipts](v1.2-receipts/README.md). Investments remain in 2.0.
- **1.3 (10 Dec 2026):** built on branch `v1.3-app-features` (version 1.3.0 set; reviewed once at the end; nothing committed yet when this was written); 1.2 is merged and released (v1.2.0). Five phases: Onderdelen, the setting for features on or off and the tab order (1.3-1, migration 0029); clearer transfer wording (1.3-2, strings only); off means off, i.e. notifications and in-page controls (1.3-3); the first-sign-in choice (1.3-4); a Vorderingen widget on Start (1.3-5). Decided by the user: features on or off, "fully off", the first-sign-in step, the widget, relabel-only for transfers. The user approved the whole analysis on 10 Dec 2026, including the proposals (D6 to D13, O2 and O3 of the version README: which features are switchable, one list on the server, the name "Onderdelen", existing users seeing the step once, the Dutch wording). Only O1 stays open: whether the planning type "Overschrijving" should go. See [v1.3-app-features-and-transfers](v1.3-app-features-and-transfers/README.md).
- **1.4 (15 Dec 2026):** built on branch `v1.4-saldo-ai` (phases 1 and 2 of the [AI add-on design](../docs/superpowers/specs/2026-12-15-saldo-ai-addon-design.md); the release plumbing and version numbers are the last step). On 16 Dec 2026 the gateway moved to its own repository as Home AI (see decision D-home-ai in the version README), so this repository releases one add-on again. The owner must still do the **real-server check** that gates Home AI 0.1.0 (the host name Home AI shows, the list of clients in its Configuration tab, one real suggestion through a billed key): the list is `docs/real-server-check.md` in the Home AI repository, and the Saldo-side steps are in the [version README](v1.4-saldo-ai/README.md#real-server-check-owner-gates-home-ai-010), with the known limits. The local engine and benchmark (phase 4) are not built. See [v1.4-saldo-ai](v1.4-saldo-ai/README.md).

## Historical next steps (10 Nov 2026)
Written 10 Nov 2026, after 0.3.0 was released. The order is the one set on 3 Nov; this section says what to do now, which phases come next and what each needs, and what 0.3 left behind. No dates, as before.

### Now: verify 0.3 while 0.4 starts
| # | Check | Holds up |
|---|---|---|
| 1 | Two weeks of nightly syncs without duplicates on the live add-on | closing 0.3 |
| 2 | A real consent expiry, with the reminders at 14 and 3 days. It only happens when the first real consent runs out, so it can take months. **Proposal:** close 0.3 on check 1 and keep this as a standing check that holds nothing up. | nothing (proposal) |
| 3 | The first import from a real Argenta export, and the Referentie comparison ([0.3-6, to verify with real data](v0.3-bank-sync/06-csv-import.md#to-verify-with-real-data)) | the 0.5 import phases |
| 4 | Click through Start, Transacties, Rekeningen and Importeren on both phones: the account page and the import wizard were only checked by tests and a demo API | closing 0.3 |
| 5 | A Home Assistant backup before installing 0.3.0 (migrations 0003 and 0004; 0003 merges older duplicate balances of the same day) | installing |

Done: CI passed on main for 0.3.0 (including `go test -race` and `govulncheck`, which the development machine cannot run: no `gcc`), and the release workflow published the image and the tag `v0.3.0`.

### The next phases
Sizes are in the version READMEs. "Needs" lists the phases that must be done first; anything not listed can start now.

**0.4 · Categorisation** (CAT-1 to CAT-6): [version README](v0.4-categorisation/README.md)
| Phase | Title | Size | Needs |
|---|---|---|---|
| [0.4-1](v0.4-categorisation/01-category-tree.md) | Category tree | S | 0.3-3 (done): start here |
| [0.4-2](v0.4-categorisation/02-rules-engine.md) | Rules engine | M | 0.4-1 |
| [0.4-3](v0.4-categorisation/03-categorise-in-transacties.md) | Categorise in Transacties (change, "apply to similar", notes, split) | M | 0.4-2 |
| [0.4-4](v0.4-categorisation/04-categories-and-rules-screen.md) | Categorieën en regels screen | M | 0.4-3 |

**0.5 · Bilance import** (PLAT-1, IMP-1 to IMP-5): [version README](v0.5-bilance-import/README.md)
| Phase | Title | Size | Needs |
|---|---|---|---|
| [0.5-1](v0.5-bilance-import/01-spike-bilance-csv.md) | Spike S2 · Bilance CSV | S | nothing: do it now, in parallel with 0.4 (it needs the header and a few anonymised rows of your real Bilance export) |
| [0.5-2](v0.5-bilance-import/02-import-wizard.md) | Import wizard and Bilance preset | M | 0.3-6 (done), 0.5-1 |
| [0.5-3](v0.5-bilance-import/03-category-mapping.md) | Category mapping | M | 0.5-2, 0.4-1 |
| [0.5-4](v0.5-bilance-import/04-overlap-and-duplicates.md) | Overlap and duplicates | M | 0.5-2 |
| [0.5-5](v0.5-bilance-import/05-batches-and-undo.md) | Batches and undo | S | 0.5-4 |
| [0.5-6](v0.5-bilance-import/06-learning-and-backfill.md) | Learning and backfill | M | 0.5-3, 0.4-4 |

**0.6 · Shared accounts** (SHARE-1 to SHARE-6): [version README](v0.6-shared-accounts/README.md)
| Phase | Title | Size | Needs |
|---|---|---|---|
| [0.6-1](v0.6-shared-accounts/01-membership-and-lifecycle.md) | Membership and lifecycle | L | 0.3-1, 0.3-4 (done) |
| [0.6-2](v0.6-shared-accounts/02-privacy.md) | Privacy suite for every endpoint | M | 0.6-1 |
| [0.6-3](v0.6-shared-accounts/03-transfers-and-saved.md) | Transfer detection and saved | M | 0.6-2 |
| [0.6-4](v0.6-shared-accounts/04-scope-and-sums.md) | Scope filter and sums | S | 0.6-3 |
| [0.6-5](v0.6-shared-accounts/05-contributions.md) | Contributions | S | 0.6-4 |

The phases of 0.6 depend on 0.3 only, and nothing in 0.4 or 0.5 depends on 0.6. So the order is a choice, not a technical limit: if Partner should be using Saldo sooner, 0.6 can go before 0.4 and 0.5 without breaking anything. After that: **0.7 Overview** (5 phases), **0.8 Planning** (10 phases, re-cut on 18 Nov 2026: three phase-0 user requests (saving categories, shared flag and invitations, Overzicht sheets), then data, detection and the engine, then the screen in three parts; the heaviest with 3 L, and it needs the 12+ months of history from 0.5), **0.9 Notifications** (5 phases), **1.0 Release** (4 phases); see the table above.

### Carried over from 0.3
Each item is also written in the phase file that will do it, under "Carried over from 0.3".

| Item | Goes to |
|---|---|
| Fuzzy duplicates (booking date ±1 day, similar counterparty); 0.3 only skips exact matches | [0.5-4](v0.5-bilance-import/04-overlap-and-duplicates.md) |
| **Conflict:** 0.5-4 suggests an import cutoff at the first synced date, which would block importing the rows after a failed sync, the very fallback 0.3-6 was built for. Offer the cutoff only for Bilance files, never for the generic CSV. | [0.5-4](v0.5-bilance-import/04-overlap-and-duplicates.md) |
| Manual override of delimiter, encoding, date format and decimal separator (shown in the mockup, cut from 0.3-6) | [0.5-2](v0.5-bilance-import/02-import-wizard.md) |
| `import_batches` and the history list already exist, and a re-import already adds nothing: 0.5-5 shrinks to undo. Deleting a batch also deletes the categories set on its rows, so say so in the confirmation. | [0.5-5](v0.5-bilance-import/05-batches-and-undo.md) |
| A `Referentie` mapping field (only if the real check shows it equals the sync's `external_id`) and `Beschrijving` as a fallback for an empty `Mededeling` | [0.5-2](v0.5-bilance-import/02-import-wizard.md), after check 3 |
| The "Overschrijvingen naar deze rekening" card on a manual account | [0.6-3](v0.6-shared-accounts/03-transfers-and-saved.md) |
| The Start hero and the forecast block link to Planning | [0.8-4](v0.8-planning/04-forecast-api-and-start.md) |

Small items, to do when the area is touched: `ValidIBAN` does not check the length per country; the empty-body message of `PATCH /api/accounts/{id}` does not mention the IBAN; `Munt` written as "€" is refused (accept it only if a real export shows it); the sync toast reads "Gesynchroniseerd" because the server sends no count of new transactions; a booked CSV row and its pending sync twin both count in the Transacties total until the next sync clears the pending one; the web app has no lint step; `plan/v0.1-mockup/07-missing-designs.md` still lists Importeren as never opened in a browser.

### Proposed working agreement
- **Real data first.** The first 0.3-6 preset was a guess and was wrong (the real Argenta header has `Boekdatum`, a `Referentie` and a `Munt` column), and the delimiter and the row formats are still unverified. Spike S2 comes before the Bilance wizard for the same reason, and every version README would get a "To verify with real data" list like 0.3-6 has.

## Release policy
- From 0.2 on, every version ends with a tagged add-on release `0.N.0`: CI builds the multi-arch images (amd64, aarch64), pushes them to `ghcr.io`, and Home Assistant offers the update from the repository URL. Fixes in between are `0.N.x`.
- The release is triggered by the `version` in `saldo/config.yaml` on main: once CI passes there, the release workflow publishes the image, tags `v<version>` and takes the notes from `saldo/CHANGELOG.md`. Merging work without releasing needs a `-dev` suffix on the version (0.3.0 was released before its exit criteria were met).
- A database backup is taken before every update that migrates the schema (Home Assistant backup, encrypted).
- The second add-on, Home AI (1.4), is not released from this repository: it has its own repository (`BertVanBaelen/home-ai`), version and release workflow, and stays `0.1.0-dev` there until the owner has checked it on the real server.
- Version 0.1 (the mockup) is not an add-on; it is served by `finance-mockup/serve.ps1`.
- 1.0.0 follows the full security review (1.0-2) and the restore test (1.0-3).

## Features per version
Feature ids are stable; phase files list the features they deliver. **[S]** = should, **[C]** = could (analysis 4). The improvements versions (0.5.1, 0.8.1, 0.9.1, 0.9.2, 1.4.1, 1.4.3, 1.4.4) keep their own feature table in their version README, with ids `IMP-1` and up that are per version (0.5's `IMP-1` to `IMP-5` below are the Bilance import), so they are not repeated here.

### 0.1 · Mockup
| Id | Feature | Phase |
|---|---|---|
| UI-1 | Design system: colours, type, components, icons, light and dark | 0.1-1 |
| UI-2 | Clickable Start, Transacties, Overzicht, Planning, Rekeningen, Meer, Meldingen | 0.1-1 … 0.1-4 |
| UI-3 | E-mail templates and push notification previews | 0.1-5 |
| UI-6 | The decisions of 3 Nov 2026 in the mockup: independent accounts, sums as information, demo states | 0.1-6 |
| UI-4 | Designs for sign-in, bank linking, account detail, categories, import, settings and the remaining states (partly; the rest in the React app) | 0.1-7 |
| UI-5 | Frozen mockup as the design reference | 0.1-8 |

### 0.2 · Foundation and first bank link
| Id | Feature | Phase |
|---|---|---|
| PLAT-1 | Verified bank API facts (spike S1) | 0.2-1 |
| PLAT-2 | Home Assistant add-on: Go server, SQLite, migrations, health, logs, CI, images on GHCR | 0.2-2 |
| PLAT-3 | Web app (PWA) on Android and iPhone: shell, navigation, Dutch UI, light and dark | 0.2-3 |
| ACC-1 | Sign in with e-mail, password and an 8-digit e-mail code | 0.2-4 |
| ACC-2 | First-admin setup link, invite users, admin reset link, admin recovery | 0.2-4 |
| ACC-3 | Log in with Home Assistant, still followed by the e-mail code [C] | 0.2-4 |
| ACC-4 | Trusted devices with a device list, and a new-device e-mail (push from 0.9-2) | 0.2-4 |
| SEC-0 | Security baseline and public access before the first real bank link | 0.2-5 |
| BANK-1 | Enable Banking setup per user (application id and private key) | 0.2-6 |
| BANK-2 | Link Argenta, choose accounts, re-authorise; Bankkoppelingen screen | 0.2-6 |
| PLAT-4 | Fake bank provider with the demo story, for tests and local development | 0.2-6 |

### 0.3 · Bank sync
| Id | Feature | Phase |
|---|---|---|
| BANK-3 | Nightly sync and "Sync now", bank balances, pending transactions, no duplicates | 0.3-1 |
| BANK-4 | Consent and sync status, reminders in the app and by e-mail (14 and 3 days) | 0.3-2 |
| TX-2 | Transacties: list by day, search, filters, detail | 0.3-3 |
| ACCT-1 | Rekeningen and account detail: name, colour and buffer per account; manual accounts and balances | 0.3-4 |
| ACCT-2 | Start: balance now per account, accounts, sync and bank alerts | 0.3-5 |
| TX-1 | CSV import (generic, Argenta export) | 0.3-6 |

### 0.4 · Categorisation
| Id | Feature | Phase |
|---|---|---|
| CAT-1 | One shared category tree with a Dutch default set | 0.4-1 |
| CAT-2 | Rules on counterparty, communication and amount, with priorities | 0.4-2 |
| CAT-3 | Change a category, "apply to similar and create a rule", notes | 0.4-3 |
| CAT-4 | Split a transaction over categories [S] | 0.4-3 |
| CAT-5 | Categorieën en regels screen with suggestions to confirm | 0.4-4 |
| CAT-6 | Category icons | 0.4-1, 0.4-4 |

### 0.5 · Bilance import
| Id | Feature | Phase |
|---|---|---|
| PLAT-1 | Verified Bilance file layout (spike S2) | 0.5-1 |
| IMP-1 | Import wizard with a saved Bilance preset | 0.5-2 |
| IMP-2 | Category mapping: map, create, merge or leave, saved per source | 0.5-3 |
| IMP-3 | Import cutoff and probable duplicates | 0.5-4 |
| IMP-4 | Import batches with undo | 0.5-5 |
| IMP-5 | Learned category suggestions and backfill | 0.5-6 |

### 0.6 · Shared accounts
| Id | Feature | Phase |
|---|---|---|
| SHARE-1 | Join a shared account by IBAN; manager and members with Lezen or Bewerken | 0.6-1 |
| SHARE-2 | Fallback bank sources, leave, manager hand-over, remove a link, delete a user | 0.6-1 |
| SHARE-3 | Privacy: every figure comes from your own accounts only (tested on every endpoint) | 0.6-2 |
| SHARE-4 | Internal transfers left out, transfers to savings shown as saved, "is / is not a transfer" [S] | 0.6-3 |
| SHARE-5 | Scope switch Alles · Persoonlijk · Gedeeld as a filter, sums as information only | 0.6-4 |
| SHARE-6 | Contributions to the shared account | 0.6-5 |

### 0.7 · Overview
| Id | Feature | Phase |
|---|---|---|
| OVER-1 | Income, expenses and saved per month, quarter, year or custom range, per account and as a sum | 0.7-1, 0.7-3, 0.7-4 |
| OVER-2 | Category breakdown with share, trend and drill-down to transactions | 0.7-1, 0.7-2, 0.7-3 |
| OVER-3 | Start: spending this month and contributions | 0.7-5 (contributions built in 0.6-5) |

### 0.8 · Planning
| Id | Feature | Phase |
|---|---|---|
| PLAN-0 | Saving categories and the Gespaard drill-down; declare an account shared and invite people; Overzicht bottom sheets | 0.8-0a, 0.8-0b, 0.8-0c |
| PLAN-1 | Recurring items detected from history and confirmed by you, or added by hand | 0.8-1, 0.8-2, 0.8-7 |
| PLAN-2 | Budgets per account and category, or the average of past months | 0.8-1, 0.8-3, 0.8-6 |
| PLAN-3 | Plan a one-off expense or income from the calendar | 0.8-1, 0.8-5, 0.8-7 |
| PLAN-4 | Forecast per account: months (3 to 24) and daily balance, buffer and red states | 0.8-3, 0.8-4 |
| PLAN-5 | Free to spend per account and month | 0.8-3, 0.8-6 |
| PLAN-6 | Planning screen with five tabs; forecast and warnings on Start | 0.8-4, 0.8-5, 0.8-6, 0.8-7 |

### 0.9 · Notifications
| Id | Feature | Phase |
|---|---|---|
| NOTIF-1 | Every e-mail: the ten of the design plus the variants and types the design lacks, each with a plain-text part, checked in three mail clients | 0.9-1 |
| NOTIF-2 | Push notifications on the installed app, on Android and iPhone, own sender, with the lock-screen spike | 0.9-2 |
| NOTIF-3 | Notification core and the planning warnings: red and buffer per account, once per account, month and state, re-arm, quiet hours, silent first run | 0.9-3 |
| NOTIF-3b | Bank (also to a shared account's manager), member joined, invitation, contribution missing, to categorise, new device | 0.9-3b |
| NOTIF-4 | Meldingen settings: per type and channel, look-ahead, quiet hours, test notification | 0.9-4 |
| NOTIF-5 | Lock screen without amounts and the whole chain checked on both phones, release | 0.9-5 |
| NOTIF-6 | Week and month overview as a receipt: data, the page with Kokonut UI's Receipt Printer, two opt-in notifications | 0.9-3c, 0.9-3d, 0.9-3e |

### 1.0 · Release
| Id | Feature | Phase |
|---|---|---|
| DATA-1 | Export your data to CSV and JSON [S] | 1.0-1 |
| SEC-1 | Full security review | 1.0-2 |
| REL-1 | Backup, restore and migration routine | 1.0-3 |
| REL-2 | Add-on release 1.0.0 with documentation | 1.0-4 |

### 1.1 · Receivables, Throw Deck and monthly budget extras
Scope confirmed on 8 Dec 2026; the [analysis](v1.1-receivables-and-planning/README.md) separates user decisions, design references and proposals. Phase IDs and sizes follow the approved design.

| Id | Feature | Status |
|---|---|---|
| CLAIM-1 | Mark all or part of a paid transaction as advanced to other people; equal or unequal allocation | analysis in progress |
| CLAIM-2 | Account-scoped people with optional phone and e-mail; multiple people without contact details | analysis in progress |
| CLAIM-3 | Check incoming repayments automatically; book a unique certain match, ask for confirmation otherwise | analysis in progress |
| CLAIM-4 | Weekly reminder while money is still owed | analysis in progress |
| DECK-1 | Throw Deck: fast transaction categorisation using the existing category picker | analysis in progress |
| BUDGET-1 | An extra amount above the normal budget for one selected month, without changing other months' budgets | implemented locally; visual/device checks remain, not released |
| CLAIM-5 | Share a repayment request by e-mail, WhatsApp or SMS when contact details exist [C] | nice to have; not a release gate |
| CLAIM-6 | Payment QR code [C] | nice to have; not a release gate |

### 1.2 · Local receipts and line categorisation
| Id | Feature | Phase |
|---|---|---|
| RECEIPT-1 | Private PDF receipt upload, storage, viewing and removal under an account/transaction | 1.2-2 |
| RECEIPT-2 | Local selectable-text extraction and conservative line/amount parsing | 1.2-3 |
| RECEIPT-3 | Explicit/confirmed transaction matching by amount, date and merchant (deferred: a receipt is uploaded from its transaction) | 1.2-4 |
| RECEIPT-4 | User-specific fixed list that learns from confirmations and corrections (built, no model) | 1.2-4 |
| RECEIPT-5 | Small local model fallback with constrained category IDs and calibrated confidence (deferred, after a month of use) | 1.2-5 |
| RECEIPT-6 | Reconciled category grouping, discounts and a rest line, applied as a normal transaction split (built) | 1.2-5 |

### 1.3 · App features and clearer transfers
| Id | Feature | Phase |
|---|---|---|
| FEAT-1 | Switch Overzicht, Planning and Vorderingen on or off per user and order the tabs; an off feature leaves the tab bar, the sidebar and Start and its page says it is off | 1.3-1 |
| FEAT-2 | Off means off: the notifications of an off feature stop and its controls inside other pages are hidden; nothing is deleted and no number changes | 1.3-3 |
| FEAT-3 | The first sign-in asks which features to start with, each with a short explanation | 1.3-4 |
| START-1 | A Vorderingen widget on Start: what is still owed, by whom, and repayments to confirm | 1.3-5 |
| XFER-1 | Plain wording for a transfer between your own accounts on a transaction, in Overzicht and in Categorieën, with no change to the numbers | 1.3-2 |

### 1.4 · AI category suggestions
| Id | Feature | Phase |
|---|---|---|
| AI-1 | The Home AI add-on (its own repository; first built here as `saldo-ai`): OpenAI-compatible adapter with presets (`gemini`, `openai`, `custom`), one secret and daily limit per client, answers limited to the offered categories | 1.4-1 |
| AI-2 | A step after each bank sync asks about new counterparties; the answer is an AI item in the suggestions list, confirmed or dismissed like any other | 1.4-2 |
| AI-3 | A status line on Meer: which provider is active and whether text leaves the network | 1.4-2 |
| AI-4 | Local engine (`llama.cpp` with a Qwen model) and a benchmark on the owner's own rows (not built) | 1.4-4 |

### 2.0 · Savings and investments
| Id | Feature | Phase |
|---|---|---|
| SAVE-1 | Interest of a savings account apart from what you put in; its balance follows the transfers Saldo recognises | 2.0-1 |
| SAVE-2 | A fund by its total value, with its growth | 2.0-1 |
| WEALTH-1 | The page Vermogen, a main tab, and the card "Sparen en beleggen" on Start | 2.0-2 |
| PRICE-1 | A key for prices per user (EODHD) and closing prices every night | 2.0-3 |
| INVEST-1 | ETFs and shares per purchase and sale, by ISIN | 2.0-4 |
| INVEST-2 | Purchases and sales from Saxo | 2.0-6, 2.0-7 |

## Concepts per version
From the "Concepts" row of every phase file (2.0 from its design). Version 1.1 is being analysed and is not listed here until its phase files are approved; the former receipt column is now 1.2. Versions 1.3 and 1.4 are not listed either.

<!-- concept-matrix -->
| Concept | 0.1 | 0.2 | 0.3 | 0.4 | 0.5 | 0.6 | 0.7 | 0.8 | 0.9 | 1.0 | 1.2 | 2.0 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| [account](../analysis/concepts/account.md) | ● | ● | ● |  |  | ● |  |  | ● | ● | ● | ● |
| [app-shell](../analysis/concepts/app-shell.md) | ● | ● |  |  |  |  |  |  | ● |  | ● | ● |
| [authentication](../analysis/concepts/authentication.md) | ● | ● |  |  |  |  |  |  | ● | ● | ● |  |
| [bank-connection](../analysis/concepts/bank-connection.md) | ● | ● | ● |  |  | ● |  |  | ● | ● |  |  |
| [budget](../analysis/concepts/budget.md) | ● |  |  |  |  |  |  | ● | ● |  |  |  |
| [buffer-and-states](../analysis/concepts/buffer-and-states.md) | ● |  | ● |  |  | ● |  | ● | ● |  |  |  |
| [categorisation-rule](../analysis/concepts/categorisation-rule.md) | ● |  |  | ● | ● | ● |  |  | ● |  | ● |  |
| [category](../analysis/concepts/category.md) | ● |  |  | ● | ● |  | ● | ● |  |  | ● |  |
| [demo-data](../analysis/concepts/demo-data.md) | ● | ● |  |  |  |  |  |  |  |  |  | ● |
| [design-system](../analysis/concepts/design-system.md) | ● | ● |  |  |  |  |  |  | ● |  | ● |  |
| [forecast](../analysis/concepts/forecast.md) | ● |  |  |  |  |  |  | ● | ● |  |  |  |
| [import](../analysis/concepts/import.md) | ● |  | ● |  | ● |  |  |  |  |  | ● |  |
| [internal-transfer](../analysis/concepts/internal-transfer.md) | ● |  |  |  |  | ● | ● | ● |  |  |  | ● |
| [investment](../analysis/concepts/investment.md) |  |  |  |  |  |  |  |  |  |  |  | ● |
| [money-and-format](../analysis/concepts/money-and-format.md) | ● | ● |  |  |  |  |  |  |  |  | ● |  |
| [notification](../analysis/concepts/notification.md) | ● | ● | ● |  |  |  |  |  | ● |  |  |  |
| [period-overview](../analysis/concepts/period-overview.md) | ● |  |  |  |  |  | ● | ● | ● |  |  |  |
| [planned-item](../analysis/concepts/planned-item.md) | ● |  |  |  |  |  |  | ● |  |  |  |  |
| [recurring-item](../analysis/concepts/recurring-item.md) | ● |  |  |  |  |  |  | ● |  |  |  |  |
| [scope](../analysis/concepts/scope.md) | ● |  | ● |  |  | ● | ● | ● |  |  | ● | ● |
| [shared-account](../analysis/concepts/shared-account.md) | ● | ● |  |  |  | ● | ● | ● | ● |  | ● |  |
| [transaction](../analysis/concepts/transaction.md) | ● | ● | ● | ● | ● | ● |  |  |  |  | ● |  |
| [user-and-visibility](../analysis/concepts/user-and-visibility.md) | ● | ● |  |  |  | ● |  |  | ● | ● | ● |  |
<!-- /concept-matrix -->

## Toolchain note
The development machine has no Node.js, Go or Python (checked 3 Nov 2026). Version 0.1 is plain HTML, CSS and JavaScript without a build step. Version 0.2 needs Go and Node installed, with the organisation proxy set for `go` and `npm` (analysis 13.5). Real bank data never lives on the development machine.
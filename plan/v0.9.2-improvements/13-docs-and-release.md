# 0.9.2-13 · Documentation, roadmap and release checklist

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | documents built (rules 1 to 6); rules 7 to 9 and the release are the lead's, open |
| Size | S |
| Features | IMP-1 … IMP-5 (documentation of all) |
| Concepts | [budget](../../analysis/concepts/budget.md), [category](../../analysis/concepts/category.md), [forecast](../../analysis/concepts/forecast.md), [recurring-item](../../analysis/concepts/recurring-item.md), [categorisation-rule](../../analysis/concepts/categorisation-rule.md), [notification](../../analysis/concepts/notification.md) |
| Screens | [start](../../analysis/screens/start.md), [categorieen](../../analysis/screens/categorieen.md), [planning](../../analysis/screens/planning.md), [overzicht](../../analysis/screens/overzicht.md), [transacties](../../analysis/screens/transacties.md) |
| Depends on | every other phase of 0.9.2 (merged and verified) |
| Who | Sonnet (documents), the lead (version, release, walk-through) |
| Files | `saldo/CHANGELOG.md`, `docs/api.md`, `docs/local-testing.md`, `docs/third-party-ui.md`, `plan/README.md`, `plan/v0.9.1-improvements/README.md` (status), `plan/v1.0-release/frontend-reuse-kokonut-review.md` (one wrong line), `plan/v1.2-receipts/04-transaction-match-and-learning.md` and `05-local-model-review-and-apply.md` (one dependency note each), root `README.md`, `server/internal/server/privacy_test.go`, the analysis files above |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

Receipt references below were renumbered from 1.1 to 1.2 on 8 Dec 2026. The historical 0.9.2 tasks are otherwise unchanged.

## Goal
Close 0.9.2 the way 0.9.1 was closed: the CHANGELOG, the API and testing docs, the analysis files and the roadmap say what the code now does, and the release checklist is run. Phases 1 to 12 each name their own docs; this phase collects what no single phase owns and checks nothing was forgotten.

## What exists (read 30 Nov 2026)
- `plan/README.md` still lists **0.9.1 as "planned (written 25 Nov 2026)"** although the code, the CHANGELOG (`saldo/CHANGELOG.md`, `## 0.9.1`) and `saldo/config.yaml` (`version: "0.9.1"`) say it is released (commit `3a4f19c`); `plan/v0.9.1-improvements/README.md` says "planned … Nothing is built" too. Fix both to "released (0.9.1), verifying".
- `plan/v1.0-release/frontend-reuse-kokonut-review.md:335` says the current category picker has "search … creation flow"; it has neither (0.5.1 decision 6 left search and recents out). Correct that line; the new picker (phases 4 and 5) adds search.
- `docs/third-party-ui.md:41`: the Receipt Printer is the only Kokonut exception. Phases 4 and 5 add one line (Smooth Drawer and Swipe Tabs: idea only, no code); this phase checks it is there.
- 1.2 (local receipts) depends on the category work: 1.2-4's "mapping lifecycle when a category is deleted, merged or changed in type" must treat **archive** like a change in type, and 1.2-5's constrained local model may pick only categories whose archived flag is false (`plan/v1.2-receipts/04-transaction-match-and-learning.md:27`, `05-local-model-review-and-apply.md:17`). The review row's category control should reuse the new picker field.

## Rules
0. **Notes for 1.0 and 1.2** (review findings 7 and 22): `plan/v1.0-release/01-export.md` (the export needs the `archived` flag and a decision on `category_notices`), `plan/v1.0-release/backend-security-review.md` D6 (`:232-240`: delete, archive and merge now change **other users'** rules and budgets, also on accounts the actor cannot see), and the `0010_category_tint.sql:8` shortcut ("table rebuild in 1.0-3": any rebuild of `categories` must now carry `archived_at` and the partial unique index) is written into `plan/v1.0-release/03-backup-and-restore.md`, next to the 1.2 notes below.
1. **CHANGELOG** `## 0.9.2`: one line per feature in the user's words (IMP-1 … IMP-5), then "Take a Home Assistant backup before updating" (migrations 0023 and 0024), what changes for existing users (merge and delete now behave as the dialog says; an archived category is gone from the picker; the average ignores a spike; the category picker is a field with a drawer), the known limits of every phase, and the API list.
2. **`docs/api.md`**: "Forecast" (`high`; `capped` per budget entry), "Reports" (`capped` on the reference), "Categories" (archive and unarchive, merge, move with budget summing, delete with a target for a branch, `PUT /api/categories/order`, the `archived` flag, the name clash answer, which stays the `400` "unique" refusal of today, `server/categories.go`/`ledger/categories.go:233-235`), "Rules" (`applied`), the notice's route(s). Each route and message exactly as the code answers.
3. **`docs/local-testing.md`**: a section "Improvements (0.9.2)": each phase's "Done when" and the exit criteria of the README.
4. **`server/internal/server/privacy_test.go`**: a row for **every new route** (the test enforces it, `:1239`): a hidden account `404`, a read-only member `403` where the route writes, the counts of dialogs come from the viewer's own transactions only, no notice text carries a count or another user's account name.
5. **Analysis files** (never `finance-mockup/`): `screens/start.md` (low, high, top-up), `screens/categorieen.md` (the new list, menu, dialogs, detail, archived filter), `screens/planning.md` (the "niet toegewezen" warning, the spike note), `screens/overzicht.md` (the spike note), `screens/transacties.md` (the category field and drawer), `concepts/category.md` (archive, merge, move, delete), `concepts/budget.md` (a merged budget adds up; the spike cap), `concepts/forecast.md`, `concepts/recurring-item.md` (the cap on the "gemiddelde" rule), `concepts/notification.md` (the category notice).
6. **Roadmap** (`plan/README.md`): the 0.9.1 row to "released (0.9.1), verifying", a 0.9.2 row (name "Improvements", what you can do after it, the sizes `3 S · 9 M · 1 L`, status), the 0.9.2 entries in "Order" and "Versions at a glance", the features table (IMP ids are per version, as in 0.9.1) and the concept matrix if a phase adds a concept; the root `README.md` version table likewise. Keep 1.0 and the receipt scope as they are; add the two dependency notes above to the receipt phase files (now 1.2, one sentence each).
7. **Version**: `0.9.2-dev` is set on the branch during the phases in `saldo/config.yaml`, `server/cmd/saldo/main.go` (`version` and the ldflags comment), `web/package.json` and `web/package-lock.json`; the lead checks the health example in `docs/api.md`. The bare `0.9.2` **only when the user says so**, in the same files.
8. **Walk-through**: the lead runs the README's exit criteria on the demo and on a copy of the real database (migrations 0023 and 0024 against a database created by the 0.9.1 code), and the real-data check of phase 3.
9. **Nothing forgotten**: the lead reads the 0.9.2 README's "Not in 0.9.2" list against the roadmap one last time, and every item that is deferred is written under the version that will do it or in a phase file's "Carried over". On 8 Dec 2026 the user assigned receivables, Throw Deck and monthly budget extras to 1.1 and moved receipts to 1.2; no 0.9.3 is scheduled.

## Steps
1. **Sonnet**: rules 1 to 6 (documents and the privacy rows; the phases' own doc lines are checked, not rewritten).
2. **Lead**: rules 7 to 9 and the release (CI green on main, then the user's say-so for the bare version).

## Done when
The roadmap, the CHANGELOG, `docs/api.md`, `docs/local-testing.md` and the analysis files describe 0.9.2 as built, the wrong 0.9.1 and Kokonut statements are fixed, the receipt dependency notes are in (now 1.2), every new route has a privacy row, and the lead has walked through the exit criteria.

# Version 1.4.1 · Suggestions where you work

**After this version you can** confirm a suggestion in Categorieën → Suggesties without making a rule (the rule is a box you tick, "Ook een regel maken voor …"); see the suggestion on an uncategorised transaction itself, in the list and in its detail, marked "AI" when it came from Home AI, and use it for that one transaction with one button ("Gebruik voorstel"); and press "Opslaan" in the transaction detail without scrolling down to it first (phone sheet, desktop panel and split editor).

Status: **built, to verify** on the local branch `v1.4.1-transaction-suggestions` (22 December 2026, version 1.4.1 set; nothing is pushed or merged, and it releases when merged to `main` after the owner's say-so). Built from the owner's four requests of 22 December 2026 after using 1.4.0 on the real server ("de basis werkt"); the fourth (a guide for adding a client to Home AI) is designed and planned in the `home-ai` repository and is not part of this version's Saldo work. No migration, no new option, no change to Home AI or to contract v1, so no backup note. Roadmap: [../README.md](../README.md).

Design: [docs/superpowers/specs/2026-12-22-saldo-1-4-1-design.md](../../docs/superpowers/specs/2026-12-22-saldo-1-4-1-design.md). Plan: [docs/superpowers/plans/2026-12-22-saldo-1-4-1.md](../../docs/superpowers/plans/2026-12-22-saldo-1-4-1.md).

## Features
| Id | Feature | Phase |
|---|---|---|
| IMP-1 | A rule only by choice: `POST /api/suggestions/confirm` takes `createRule` (default false); without it the waiting rows are categorised, no rule is made and **no decision is stored**; a box "Ook een regel maken voor …" on every Suggesties card and in the board strip (reworded "Voorgestelde categorieën", "Bevestig voorstel voor …") | 1.4.1-1, 1.4.1-2 |
| IMP-2 | The suggestion on the transaction: the list row ("Voorstel · …" on the phone, a dashed chip on desktop, an "AI" mark for Home AI) and the detail ("Voorstel van AI: …" or "Voorstel: …" with "Gebruik voorstel", one transaction, no rule) | 1.4.1-3, 1.4.1-4 |
| IMP-3 | Opslaan always in view in the transaction detail: a sticky bar in the phone sheet, the desktop panel and the split editor | 1.4.1-5 |

## Phases
| Phase | Title | Size | Features | Commit | Status |
|---|---|---|---|---|---|
| 1.4.1-1 | Server: the flag `createRule`, no decision without a rule, the backfill ignores the field, `docs/api.md` | S | IMP-1 | `00fa3ee` | built, to verify |
| 1.4.1-2 | Suggesties tab and board strip: the box, the strip reworded, the toast without a rule | M | IMP-1 | `719b146` | built, to verify |
| 1.4.1-3 | The suggestion on the list row (`offerFor`, the "AI" mark, the phone line, the desktop chip) | S | IMP-2 | `180da0a` | built, to verify |
| 1.4.1-4 | The suggestion in the detail: the labelled line and "Gebruik voorstel" | S | IMP-2 | `9558375` | built, to verify |
| 1.4.1-5 | Opslaan in view: the `.tx-bar` wrapper, panel padding, `scroll-padding-bottom`, the "recent" carry-over of 1.4.1-4 | S | IMP-3 | `33a8751` | built, to verify |
| 1.4.1-6 | Documentation, CHANGELOG and version 1.4.1 | S | all | the commit that adds this file | built |
| 1.4.1-7 | The full Go and web runs, the whole-branch review and the demo check at phone and desktop width | S | all | – | open (controller, then the owner) |

Sizes: **6 S · 1 M**. Built one phase after another by subagents, one writer at a time in the working tree, with one review after 1.4.1-1 and -2 (approved, three minor findings deferred), one after -3 to -5 and a whole-branch review at the end (1.4.1-7).

## Decisions
| # | Decision | Who |
|---|---|---|
| D1 | A suggestion on the transaction, in the list and in the detail, not one card per transaction in the Suggesties tab (that stays per counterparty) | owner (option A), 22 Dec 2026 |
| D2 | The rule is a checkbox on the card, unticked, not two buttons and not a setting; the same pattern the transaction detail has ("Toepassen op vergelijkbare en regel maken") | developer's call, accepted with the design |
| D3 | **Confirming without a rule stores no decision.** The frequency list and the AI step both skip every counterparty with a stored decision, so a stored `confirmed` would leave the next row of that counterparty uncategorised with no suggestion, ever. Without a rule the suggestion goes away because no row waits, and a later row is offered it again. With a rule, and on dismiss, the decision is stored as before. Same shape as the history backfill | developer's ruling in the design |
| D4 | The box is per suggestion (the set of ticked `suggestionId`s lives in the page's state, shared by the tab and the strip), starts unticked, is cleared when that suggestion is decided and whenever the list is read again, and is on AI cards too | built in 1.4.1-2 |
| D5 | The toast without a rule is "N transacties naar {categorie}" (the existing branch of the toast); with the box the 1.4.0 texts and the link "Regel openen". The Regels tab is only read again when a rule was made | built in 1.4.1-2 |
| D6 | The backfill reads and ignores a `createRule` field on a pair (`SuggestionInput` is its map key and gained a field); documented in `docs/api.md` and tested | ruling R6, accepted by the review |
| D7 | The list row says "Voorstel · {whole path}" on the phone and a dashed chip "Voorstel: {name}" on desktop, an AI offer with a small "AI" mark; the helper `offerFor` returns the suggestion (with its source; the unused wrapper `suggestionFor` was removed in the final wave). An offer needs a live category and, for an AI item, the row's direction, and is not shown on a categorised row, a transfer without a category, a split or a row of an account the viewer may only read (as in the detail). The desktop chip carries the whole path as its `title`. While the suggestions load, or when they fail, the row says "Niet gecategoriseerd" as before | built in 1.4.1-3 |
| D8 | "Gebruik voorstel" calls the existing `pick`, so it is a plain pick of one transaction (origin `manual`): it neither confirms the suggestion nor makes a rule nor ticks the box below. `pick` got an optional second argument for the toast "Suggestie bevestigd · {path}", and, like the old pill, it adds the category to the recents of the device. The old dashed pill and the drawer's chip for an uncategorised row are gone: one offer, one control | built in 1.4.1-4 and -5 |
| D9 | **Sticky was measured, not assumed.** The spec said a sticky offset ignores the container's padding. In Chromium it does not: the offset is taken from the scroll container's content edge (padding 0, 30 and 60 px gave gaps of 10, 40 and 70 px for `bottom: 10px`). So the bar uses `bottom: 0` with no `env()` of its own; the sheet's own `30px + env(safe-area-inset-bottom)` clears the home bar and the bar does not jump when it sticks. The padding must sit on the scroll container, so the panel's 28 px moved from `.tx-panel-inner` to `.tx-panel`. The bar is a wrapper `.tx-bar` (a disabled button is dimmed with `opacity`, which would show the scrolled content through a shadow on the button itself) with a surface shadow that fills the padding strip; the split editor's `.tx-btns` carries the same class. `scroll-padding-bottom` keeps a focused field above the bar (WCAG 2.2 "Focus Not Obscured"). The spec (section 3) and the plan text were corrected | built and measured in 1.4.1-5 |
| D10 | The CSS guard test reads `Transacties.css` from disk (`readFileSync`): with `css: false` in vitest a `?raw` import is empty. It pins the existence of the rules, not the layout (jsdom has none); it is brittle on purpose (ruling R3) | built in 1.4.1-5 |
| D11 | The Home AI guide is documentation in the `home-ai` repository; Home AI stays `0.1.0-dev` until the owner releases 0.1.0 after the real-server check. The CHANGELOG has one line about it, as a pointer | design, section 4 |

## Not verified
Said plainly, because none of it can be seen in jsdom and the desktop could not be looked at in the running app:
- **Safari on an iPhone.** The bar was measured in Chromium (phone 375 × 812 and desktop 1280 × 800) on a static copy of the real `tokens.css`, `components.css` and `Transacties.css` and the real DOM shape, not in the running app. If WebKit does not take the container's padding into account the bar would sit on the home indicator. The engine-independent fallback (zero the container's bottom padding for the detail and give `.tx-bar` its own `padding-bottom: calc(30px + env(safe-area-inset-bottom))`) is not built.
- **Firefox.** Not tried.
- **The on-screen keyboard** over the note field: no JavaScript handles it. On iOS Safari and current Android Chrome the keyboard resizes only the visual viewport, so the sticky bar sits behind the keyboard, not over the field. A browser that resizes the layout viewport would put the bar just above the keyboard and it could cover the field's lower edge (the 96 px `scroll-padding-bottom` helps). Check the note field with the keyboard open on a real phone.
- **The layout of the offer block** in the phone sheet and the desktop panel with a long category path, and the **list row with a long path** next to the amount (the text is cut with an ellipsis, the "AI" mark stays whole, the amount stays in view); the strip row at 375 px with the compact box, and the card's box next to the three buttons. All of these are checked in the demo at phone and desktop width in 1.4.1-7 and recorded there as checked or not; before that they are not seen.
- **The sheet's height on a short phone** with a long detail: the bar and the padding strip together take about 100 to 130 px of the 92 vh sheet (iPhone SE size).
- Nothing of 1.4.1 has run on the real Home Assistant server.
- The whole Go and web suites run once, at the end (1.4.1-7); each phase ran its own tests only.

## Known and left
Deliberately deferred, not solved in 1.4.1:
1. **A ticked box with a counterparty name that rule text cannot hold** (cleaning it changes its normalised form) gives `rule: null`. The toast then reads like a confirm without a rule ("N transacties naar …"), yet the decision `confirmed` is stored, so the suggestion never comes back. It is rare and follows the plan ("with a rule … the decision is stored as today"). A later fix: store the decision only when a rule exists, and say "geen regel gemaakt".
2. **The strip's Bevestigen has an `aria-label` that lacks the visible word.** "Bevestig voorstel voor X" does not contain "Bevestigen" (WCAG 2.5.3, label in name); 1.4.0's "Regel maken voor X" had the same gap. Next time: "Bevestigen: voorstel voor X".
3. **The blank strip under the stuck bar is ink only.** The 28 to 30 px strip below the sticky "Opslaan" bar shows nothing, but a control scrolling through it is invisible and still takes clicks (measured at scrollTop 40 on desktop), and "Splitsing ongedaan maken" has no confirm step, so a stray click there undoes a split. A `.tx-bar::after` hit-catcher was proposed but not measured.
4. **Safari/iPhone, Firefox and the on-screen keyboard remain unverified.** The demo check of 1.4.1 covers Chromium only (see "Not verified").

## Not in 1.4.1
No automatic applying of a suggestion; one card per transaction in the Suggesties tab; a setting for the rule choice; a new AI call, a prompt change or a change to contract v1; a rebuild of Home AI; the on-screen-keyboard handling of the sticky bar; a bundled local model (still [1.4](../v1.4-saldo-ai/README.md), phase 4).

## Where it is written down
`docs/api.md` ("POST /api/suggestions/confirm", the AI source paragraph, the backfill), `analysis/screens/categorieen.md` (Suggesties and the strip), `analysis/screens/transacties.md` (the row, the detail, Opslaan), `analysis/concepts/categorisation-rule.md`, `docs/local-testing.md` ("Suggestions on the transaction (1.4.1)" and the Suggesties steps of 0.4), `saldo/DOCS.md` (the AI paragraph) and `saldo/CHANGELOG.md` (1.4.1).

## Exit criteria (the owner, in the demo; today 2026-11-18 in the demo, signed in as Bert)
- **IMP-1.** On Suggesties a card has an unticked box "Ook een regel maken voor …". Bevestigen with it unticked toasts "N transacties naar …", the tab Regels gets no rule and the suggestion comes back for a later row of that counterparty; with it ticked the toast says "Regel gemaakt: …" with "Regel openen". Ticking one card leaves the others; a confirm of a card that is gone shows the server message once and reloads the list.
- **IMP-2.** Brasserie De Gouden Leeuw (the AI row of the demo) says "Voorstel · Vrije tijd › Uitgaan" with "AI" in the list on a phone and the chip "Voorstel: Uitgaan" on desktop; its detail says "Voorstel van AI: Vrije tijd › Uitgaan" and "Gebruik voorstel" categorises only that transaction (toast "Suggestie bevestigd · …"); a categorised row, a transfer and a split row show no offer; an `out` offer is not shown on a refund `in`.
- **IMP-3.** "Opslaan" stays in view while the detail scrolls in the phone sheet (375 px), the desktop panel and the split editor, and does not hide a focused field; **checked or not checked** is written in `docs/local-testing.md` and here, with Safari/iPhone, Firefox and the keyboard named as not verified until someone tries them.
- The full gate is green: `go test ./...`, `npm run typecheck`, `npm test`, `npm run build`.

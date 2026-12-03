# Third-party UI code

The Planning screens (0.8-5, 0.8-6, 0.8-7) use a few controls that were copied into `web/src/ui/` and restyled with Saldo's tokens. The plan and the user's decision are in [plan/v0.8-planning/05a-ui-libraries.md](../plan/v0.8-planning/05a-ui-libraries.md). Existing screens do not use them. The overview receipt page (0.9-3d) adds one more: Kokonut UI's Receipt Printer ([plan/v0.9-notifications/03d-overview-receipt-screen.md](../plan/v0.9-notifications/03d-overview-receipt-screen.md)).

## What was checked (18 Nov 2026)

| Library | How it installs | Free or paid | Licence |
|---|---|---|---|
| [Untitled UI React](https://github.com/untitleduico/react) | CLI `npx untitledui@latest init` / `add <component>`, or manual copy from the GitHub repository. Needs `react-aria-components`, `tailwindcss` 4.3, `tailwind-merge`, `tailwindcss-animate`, `tailwindcss-react-aria-components` and `@untitledui/icons` | The README says the MIT licence covers only what is in the open-source repository; Untitled UI React PRO is separate, under its own licence. Rule here: **only code from the public repository is copied**, nothing from the PRO tier or the website's PRO pages | MIT, Copyright (c) 2025 Untitled UI |
| [Kokonut UI](https://github.com/kokonut-labs/kokonutui) | shadcn/ui registry (`components.json` with `"@kokonutui": "https://kokonutui.com/r/{name}.json"`, no token), needs Tailwind v4, `motion`, `lucide-react` and the `cn` helper | Not checked whether a paid tier exists; the files used are in the public MIT repository: `smooth-tab.tsx` for an idea (no code, 0.8-5a) and `receipt-printer.tsx`, copied and adapted (0.9-3d) | MIT, Copyright (c) 2025 kokonutUI (each file also says `@license: MIT`) |
| [React Aria Components](https://react-spectrum.adobe.com/react-aria/) 1.22 (Adobe) | npm | free | Apache-2.0 |

**Route taken.** No CLI and no `components.json`: both CLIs write unprefixed classes and their own colour palette into fixed folders, and every class had to be rewritten for Saldo's tokens and the `tw:` prefix anyway. The controls were copied by hand from the GitHub sources, reduced to what Saldo needs and restyled. Not installed: `tailwind-merge`/`clsx` (a 1-line `cx` in `web/src/ui/cx.ts`), `tailwindcss-animate`, `tailwindcss-react-aria-components` (Tailwind v4 has `data-*` variants), `@untitledui/icons` and `lucide-react` (inline SVG chevrons), `motion` (the one motion touch is a CSS transition).

**Kokonut.** In 0.8-5a no Kokonut code was copied. Its tab component (`smooth-tab.tsx`) is 642 lines of swipe tabs on `motion`; only its idea, one indicator that slides to the selected tab, is used, as a CSS `transform` transition in `Tabs.tsx`. No number transition was added (optional in the plan): the candidates (`dynamic-text.tsx`, 1013 lines, rolls digits among other text effects; `split-flap-text.tsx`; `metric-card.tsx`) are large decorative effects and were not adopted; a later step can revisit this. In 0.9-3d one Kokonut file was copied and adapted, the Receipt Printer, for the overview receipt page only (see the table below); it imports only React and `cn`, so no package was added. Smooth Drawer and Swipe Tabs (the category selector, 0.9.2-4 and 0.9.2-5): idea only, no code and no new package; the drawer is Saldo's own `Sheet`, the tabs React Aria's, the swipe a few lines of pointer code.

## Packages

| Package | Version | Where | Why |
|---|---|---|---|
| `react-aria-components` | 1.22.1 | dependency | the behaviour and accessibility of the controls (Apache-2.0) |
| `@internationalized/date` | 3.12.4 | dependency | ISO date ↔ calendar date for the date picker (Apache-2.0; already a dependency of the above) |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | dev | builds the `tw:` utilities (MIT) |
| `@react-aria/optimize-locales-plugin` | 2.1.0 | dev | drops React Aria's strings for other languages from the bundle (keeps nl-NL and en-US; Apache-2.0) |

## How the styling is scoped

`web/src/ui/ui.css` imports only Tailwind's theme and utilities (no preflight, so no global reset) with the prefix `tw` (`tw:flex`), so no utility can match a class of the existing CSS. The utilities are not in a cascade layer: the existing CSS is unlayered, and an unlayered rule like `button { color: inherit }` would otherwise beat every layered utility. The colours, fonts, radii and the shadow are Saldo's tokens through `@theme inline`, so the light/dark switch of `tokens.css` works without a second switch; the default Tailwind palette is cleared. `ui.css` is imported by `web/src/ui/index.ts` only, so it ships with the screens that use the controls. `web/src/ui/ui.test.tsx` checks the compiled CSS. Reduced motion: the global rule in `tokens.css` already turns transitions off, and the classes add `motion-reduce:transition-none`.

## Vendored components

| File | Source | Licence | Copied | Changed |
|---|---|---|---|---|
| `web/src/ui/Tabs.tsx` | Untitled UI `components/application/tabs/tabs.tsx`; indicator idea from Kokonut `components/kokonutui/smooth-tab.tsx` | MIT (both) | 18 Nov 2026 | one style (underline), sliding green indicator, 44 px tabs, automatic keyboard activation; `Tab` passes `aria-label` and `data-key` on (1.0: Categorieën and Planning instellen use it too, the latter restyled as a segmented pill) |
| `web/src/ui/Input.tsx` (`Input`, `AmountInput`) | Untitled UI `components/base/input/input.tsx`, `label.tsx`, `hint-text.tsx` | MIT | 18 Nov 2026 | label, hint, error; the amount field is a string field with `€`, mono font, `inputMode="decimal"` |
| `web/src/ui/Select.tsx` | Untitled UI `components/base/select/select-native.tsx` | MIT | 18 Nov 2026 | native select, 44 px, inline chevron |
| `web/src/ui/Switch.tsx` | Untitled UI `components/base/toggle/toggle.tsx` | MIT | 18 Nov 2026 | one size, 44 px row |
| `web/src/ui/SegmentedControl.tsx` | Untitled UI `components/base/button-group/button-group.tsx` | MIT | 18 Nov 2026 | Saldo's segmented pill, single choice that cannot be emptied |
| `web/src/ui/DatePicker.tsx` (`DatePicker`, `Calendar`) | Untitled UI `components/application/date-picker/date-picker.tsx`, `calendar.tsx`, `cell.tsx` | MIT | 18 Nov 2026 | ISO strings in and out, nl-BE (Monday first), closes on select, 44 px days, today in Europe/Brussels |
| `web/src/ui/Badge.tsx` | Untitled UI `components/base/badges/badges.tsx` | MIT | 18 Nov 2026 | five tones on Saldo's tokens |
| `web/src/ui/ReceiptPrinter.tsx` | Kokonut UI `components/kokonutui/receipt-printer.tsx`, from `https://kokonutui.com/r/receipt-printer.json` (v1.0.0, 2026-10-14, Dorian Baffier; upstream file sha256 `e42fea7b144056f76567b51eca9f0c92cf660b5d9e72630329dfa4f8361340a3`) | MIT | 23 Nov 2026 | `cx` instead of `@/lib/utils`, named export, no `"use client"`; every class `tw:`-prefixed on Saldo's tokens, no `dark:` and no zinc palette, the paper light in both themes (ink `#27272A`); the body is `children` (no hard-coded receipt, items, tax or `toFixed`; the caller formats cents) and the paper's `aria-label` a prop; the card's height follows the paper (a `ResizeObserver` feeds the simulation's `measure`), paper width `min(20rem, 100% - 3rem)` placed by the transform alone; long receipts feed several lines per stop (about 3 s for 45 lines, never 4); touch: `touch-action: pan-y` on the paper so a finger scrolls the page, the pull from a grab strip at its lower edge (`touch-action: none`) or the mouse anywhere; a visible "Scheur af" button besides the sr-only one (WCAG 2.5.1); Dutch strings; guards for missing `matchMedia`, `IntersectionObserver`, `ResizeObserver`, `Element.animate`. This extends the 0.8-5a decision by name, for the overview receipt page only (user request 23 Nov 2026): it does not open the door to other Kokonut components or to existing screens |
| `web/src/components/EmptyState.tsx` (`StackedCards`) | Kokonut UI `components/kokonutui/stacked-empty-state.tsx` (FB-06 Stacked Empty State), from `https://kokonutui.com/r/stacked-empty-state.json` (v1.0.0, 2026-11-28; registry file sha256 `3241994bd917136b2d0c0928d071be95bd090e13aa0d759ea3247ea871a8e160`) | MIT | 3 Dec 2026 | the drawing only (three cards, one in front on two fanned ones, the front one dashed with an icon tile, three overlapping dots and two lines); the component's text, props and demo buttons are replaced by Saldo's `EmptyState` frame (title, description, steps, actions, note; a compact variant without the drawing); the icon is Saldo's `Icon` (a name) instead of a `lucide-react` component, so no package was added; every class `tw:`-prefixed on Saldo's tokens, `cx` instead of `@/lib/utils`, no `dark:` and no zinc or blue palette (the tokens flip with the theme); the back cards carry Saldo's pictures, an account (a violet dot) and a category (a warm tile), the front tile is the green of the app with three account-colour dots; the fan is the resting state and hover only spreads it a little more, so a phone loses nothing (Tailwind's `hover:` is hover-capable devices only) and the movement is `motion-safe`. Not used: FB-04 Empty State (tied to project creation). The generic `state-card` stays for the error and not-built screens |

**Ideas adapted without copied code (1.0).** These follow a Kokonut UI component's behaviour; no source was copied, no package added.
- **FB-01 Promise Toast** (`https://kokonutui.com/docs/feedback/promise-toast`) → the toast state in `web/src/app/AppContext.tsx` and its rendering in `Shell.tsx`: a toast is `running`, `success` or `error`, a running one (the sync) has a spinner and stays until it is finished, Retry (a failed sync start) and Undo are its action. Not taken: the fan-out stack; a phone shows one toast, a desktop at most three in a plain column. The `role="status"` announcement stays in `Shell`, the 3 px progress line stays as the fallback.
- **FB-03 Save Status** (`https://kokonutui.com/docs/feedback/save-status`) → the status pill on the transaction detail (`TransactieDetail.tsx`, `.save-pill`): Niet opgeslagen, Opslaan…, Opgeslagen, Offline, fed by `useMutationGuard` and the unsaved note. Not taken: autosave and offline queuing; saving stays the Opslaan button.
- **NV-03 Swipe Tabs** (`https://kokonutui.com/docs/navigation/smooth-tab`) → `TabSwipe` in `web/src/ui/Tabs.tsx`, around Planning's Kalender, Maanden and Budget panels only (never the five primary routes): a horizontal touch swipe of 60 px or more selects the adjacent tab through React Aria's own selection, so the hash, the keyboard and the focus behave as before. Not taken: `motion` and the sliding content; nothing animates, so reduced motion needs no other path.

**Meldingen (0.9-4).** The Meldingen screen uses `Switch` (the channels and Stille uren) and `SegmentedControl` (Hoe ver vooruit kijken, selected segment green as on Planning's horizon). Its push and e-mail chips are not vendored code: they are React Aria's `ToggleButton` (`react-aria-components`, already a dependency, Apache-2.0) in `web/src/pages/MeldingenChip.tsx`, restyled with Saldo's tokens in `Meldingen.css` (`.ml-chip`). No new package, no copied source. The one fixed chip (the e-mail of a new device, always sent) is a plain `<button aria-pressed aria-disabled>` as in the mockup, so it stays reachable by keyboard.

## Licence texts

### Untitled UI React

```
MIT License

Copyright (c) 2025 Untitled UI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Kokonut UI

```
MIT License

Copyright (c) 2025 kokonutUI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

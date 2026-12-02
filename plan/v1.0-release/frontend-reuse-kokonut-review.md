# Frontend reuse and Kokonut component review

_Reviewed 30 November 2026 against `main` at `3d5e857`, filed for the 1.0 release._

## Scope

Read the React 19/Vite app under `web/src`, with emphasis on:

- the shared shell, sheets, controls and feedback;
- duplicated UI across account, category, planning, import and settings screens;
- the existing vendored controls in `web/src/ui`;
- whether public Kokonut UI components can replace an existing Saldo primitive without changing financial meaning, privacy rules or accessibility.

This is a component-extraction review, not a proposal to make the app depend on Kokonut at runtime. The existing policy in `docs/third-party-ui.md` remains the safer route: copy only public MIT source, restyle it on Saldo tokens, keep the `tw:` CSS prefix and document the source.

## Executive summary

Saldo already has a useful foundation: `Sheet`, `ScopeSwitch`, `ErrorState`, `SkelList`, `Tabs`, `Input`, `AmountInput`, `Select`, `Switch`, `SegmentedControl` and `Badge`.

The largest maintenance and interaction problems are not missing widgets. They are duplicated compositions built above those widgets:

1. 17 page files render the shared `Sheet`, while each page recreates a close button, header and action/footer layout.
2. 13 page files render their own save/request error line, with at least 28 occurrences.
3. Offline wording and icons are repeated across 24 source/test files.
4. At least three separate tab implementations exist, in addition to segmented controls that represent the same selection model.
5. Overzicht and Transacties each implement a desktop popover/phone-sheet switch.
6. Four different empty-state patterns are used for accounts, transactions, bank connections and categories.

Extracting these compositions would improve consistency more than replacing the existing visual design.

## High-value extractions

### 1. Modal primitives: `SheetFrame`, `SheetHeader` and `SheetActions`

**Priority: P0**

**Evidence**

- `web/src/components/Sheet.tsx` owns modal focus, Escape, backdrop close, exit animation and focus restoration.
- `web/src/pages/Instellingen.tsx`, `PlanningParts.tsx`, `OverzichtPickers.tsx` and `OverzichtSheet.tsx` each define their own sheet header.
- Close controls are hand-built in `CategorieenEditors.tsx`, `OverzichtPickers.tsx`, `OverzichtSheet.tsx`, `Rekeningen.tsx` and `TransactieDetail.tsx`.
- Repeated caller styles include `rk-close`, `tx-close`, `ct-close`, `ov-close`, `in-close`, `pi-close` and `im-close`.

**Extract**

In `web/src/components`:

```text
SheetFrame
  SheetHeader
    lead/icon (optional)
    title
    subtitle (optional)
    close action
  SheetBody
  SheetActions
```

`SheetHeader` should always use `SheetX` so an animated close cannot bypass the shared exit path. It should accept:

```ts
type SheetHeaderProps = {
  id?: string;
  title: string;
  description?: ReactNode;
  lead?: ReactNode;
  busy?: boolean;
  onClose?: () => void;
};
```

`SheetActions` should own action order, primary/secondary/one-action layouts, and mobile bottom-safe spacing. Pages keep business-specific buttons and labels.

**Kokonut fit**

- Use the drag/snap ideas from [NV-06 Smooth Drawer](https://kokonutui.com/docs/navigation/smooth-drawer) inside the existing `Sheet` primitive.
- Do **not** copy the checkout content, delivery selector, totals or button.
- Add a dependency only if the extracted pointer behaviour cannot be implemented safely with the current CSS animation. Test scroll-vs-drag on long forms before enabling grip drag.

**Expected result**

One close pattern, one header hierarchy, one motion path and no page-specific close-button regressions.

### 2. Form feedback: `FormError`, `OfflineHint` and `FormActions`

**Priority: P0**

**Evidence**

- 28 save/request error render sites use several classes: `rk-save-err`, `ct-form-err`, `ct-err`, `pi-err`, `pl-err`, `bk-error` and `in-error`.
- Offline save wording is repeated in `AddAccount`, `Bankkoppelingen`, `Bijdragen`, `CategorieenEditors`, `Instellingen`, `PlanningItemForm`, `PlanningEenmalig`, `Rekening`, `Rekeningen` and `RekeningUitnodigen`.
- `role="alert"`, icon placement, spacing and retry semantics differ.
- Save buttons independently render `Opslaan…` and busy state in many screens.

**Extract**

- `FormError`: one red inline alert with optional `id` and `aria-describedby` hook.
- `OfflineHint`: takes the blocked action, for example `action="Opslaan"` or `action="Koppelen"`.
- `AsyncButton`: loading text, `aria-busy`, disabled rules and no duplicate-submit visual state.
- `FormActions`: cancel/back plus primary action, with `one` and `mobileStack` variants.

**Kokonut fit**

- Adapt the state model from [FB-03 Save Status](https://kokonutui.com/docs/feedback/save-status) for `Editing`, `Saving`, `Saved` and `Offline`.
- Do not copy its autosave editor or simulated offline queue. Saldo uses explicit save actions and currently refuses writes while offline.
- Adapt only the status strip/icon/text transition and feed it real request state.

### 3. A shared selection overlay: `ResponsivePicker`

**Priority: P1**

**Evidence**

Both Transacties and Overzicht choose between:

- a desktop popover anchored to a trigger;
- a bottom sheet on phones;
- focus restoration to the trigger;
- an option list with selected state and close handling.

Relevant implementations:

- `web/src/pages/Transacties.tsx`: `Popover`, `DropKind`, option groups and phone `Sheet`;
- `web/src/pages/OverzichtPickers.tsx`: `Popover`, `Panel`, `PanelHead` and phone `Sheet`.

The shared custom Select in `web/src/components/Select.tsx` also implements portal placement, scroll-following and focus restoration independently.

**Extract**

A primitive with:

```ts
type ResponsivePickerProps = {
  open: boolean;
  anchor: HTMLElement | null;
  label: string;
  onClose: () => void;
  children: ReactNode;
  sheetClassName?: string;
  popoverClassName?: string;
};
```

It should own `useIsDesktop`, placement, outside clicks, Escape and focus restoration. The `children` remain domain-specific option rows.

Do not immediately merge `components/Select` with `ui/Select`: one is an accessible custom combobox with rich rows; the other intentionally uses the phone-native `<select>`. They can share placement primitives, not the interaction contract.

**Kokonut fit**

No direct Kokonut replacement is needed. The closest components are drawers and menus, but the domain-specific filtering and native `<select>` behaviour are more valuable than a visual replacement.

### 4. One tab and segmented-control system

**Priority: P1**

**Evidence**

- Planning uses `web/src/ui/Tabs.tsx`.
- Categorieën has its own `role="tablist"` and keyboard handling.
- Planning Instellen has another tab list and keyboard handling.
- Overzicht period controls and many page-level filters implement visually similar single-select button groups.
- `SegmentedControl` already handles a single React Aria selection in Planning and Meldingen.

**Extract**

Standardise the API:

- `Tabs` + `Tab` for content panes tied to URL/search state;
- `SegmentedControl` for compact mutually exclusive values;
- `FilterChips` for multi-step or horizontally scrolling filters.

Move Categorieën and Planning Instellen onto `Tabs` unless their layout requires a distinct component. Keep the bottom navigation as routes; it is not a tab panel.

**Kokonut fit**

- [NV-03 Swipe Tabs](https://kokonutui.com/docs/navigation/smooth-tab) is a useful source for drag tracking and a shared moving indicator.
- Saldo already uses the component's indicator idea in `ui/Tabs.tsx`.
- Add swipe only to adjacent in-page content panes. Do not swipe-switch the five primary routes because that can conflict with browser back gestures and creates incorrect URL semantics.
- Preserve React Aria keyboard and focus behaviour; do not replace it with raw pointer-only code.

### 5. Unified empty state

**Priority: P1**

**Evidence**

Separate empty-state implementations exist in:

- `web/src/pages/Bankkoppelingen.tsx`: `SetupFirst` and `Empty`;
- `web/src/pages/Rekeningen.tsx`: `Empty`;
- `web/src/pages/Categorieen.tsx`: `EmptyCard`;
- `web/src/pages/Transacties.tsx`: empty list/card and action;
- `web/src/styles/app.css`: generic `state-card`;
- `web/src/pages/Start.tsx`: no-account and forecast states.

They differ in icon, spacing, action count, text width and animation.

**Extract**

```text
EmptyState
  visual (optional icon/illustration)
  title
  description
  actions (primary + secondary)
  note (optional)
  facts/steps (optional)
```

Provide compact and full variants. A category sub-list should use the compact variant; a first-run account/bank screen should use the full variant.

**Kokonut fit**

- [FB-06 Stacked Empty State](https://kokonutui.com/docs/feedback/stacked-empty-state) is lightweight, server-renderable and uses plain CSS for a subtle card spread.
- [FB-04 Empty State](https://kokonutui.com/docs/feedback/empty-state) is too tied to project creation and morphing state.
- Adapt FB-06's composition only: illustrated cards, title, description and actions. Replace its social-post artwork and blue accent with Saldo's account/category imagery and tokens.
- Do not use hover as the only cue; the first-run meaning must remain clear without the motion.

### 6. Inline notice/alert component

**Priority: P1**

**Evidence**

Repeated icon + title + text patterns include:

- `Notice` and `Fact` in `Bankkoppelingen.tsx`;
- `Note` and `Notice`-like blocks in `Instellingen.tsx`, `Categorieen.tsx` and `PushCard.tsx`;
- a generic Start alert card;
- per-form warnings with different local CSS.

**Extract**

`InlineNotice` with `tone`, `icon`, `title`, `description`, optional action and dismiss callback. Keep urgent financial alerts structurally separate from quiet informational notes.

**Kokonut fit**

- [FB-02 Inline Alert](https://kokonutui.com/docs/feedback/inline-alert) has useful failed/retrying/passed state transitions.
- Use it only for genuinely stateful work such as bank checks or restore/import validation.
- Ordinary buffer warnings should remain the simpler static Saldo alert; the Kokonut version has unnecessary deployment-oriented UI and motion for those.

### 7. Toast and background task state

**Priority: P1**

**Evidence**

- `AppContext` exposes one `current` toast and one action.
- `Shell` renders the single toast.
- Sync, save, undo and error flows all flatten to a string, so a long-running action cannot move from running to success/error.
- The top progress line is a separate global primitive and has no label in view.

**Extract**

Extend the toast state before replacing its presentation:

```ts
type TaskStatus = 'running' | 'success' | 'error';
type TaskToast = {
  id: number;
  status: TaskStatus;
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
};
```

Support one visible toast on phones and a small stack on desktop. Keep screen-reader status announcements in the same owner.

**Kokonut fit**

- Adapt [FB-01 Promise Toast](https://kokonutui.com/docs/feedback/promise-toast) for loading/success/error, Retry and Undo.
- Do not copy its fan-out stack for phones.
- [NV-09 Status Island](https://kokonutui.com/docs/navigation/status-island) is worth a prototype for bank sync and long CSV imports, but should be a neutral pill above the tab bar, not a platform-branded Dynamic Island clone.

### 8. Mutation guard hook

**Priority: P2**

**Evidence**

- `CategorieenEditors.tsx` has a `useBusy` hook that uses a ref to reject duplicate requests.
- `TransactieDetail.tsx` repeats the same ref/boolean/finally pattern.
- Many other forms set `busy` directly without a ref, so a second click in the same tick can race state updates.

**Extract**

`useMutationGuard`:

```ts
const [busy, run] = useMutationGuard();
await run(() => api.save(...));
```

It must clear in `finally`, return the task result, and never swallow errors. Callers still decide their error and success UI.

**Kokonut fit**

None. This is business-flow infrastructure, not a visual component.

### 9. Page header and account identity

**Priority: P2**

**Evidence**

Start, Overzicht and Planning each compose:

- title;
- optional date/subtitle;
- `ScopeSwitch`;
- action area;
- phone avatar/profile link.

Account identity is also represented by several local `Avatar`, `AccIcon`, `RowLead` and account-colour helpers.

**Extract**

- `AppPageHeader` for title, description, scope, tools and profile.
- A shared `AccountMark` primitive around account colour/icon/initial. Keep transaction and category avatars separate because their semantics differ.
- Reuse the existing `Badge` for status, not new page-local chip classes.

**Kokonut fit**

- [CD-18 Account Card](https://kokonutui.com/docs/cards/account-card) is for a connected social account. Its platform badge, followers and posting activity do not match bank accounts.
- The card framing can inform consistency, but it should not be copied into Saldo.

## Components not to replace

| Existing Saldo component | Why to keep it |
|---|---|
| `ReceiptPrinter` | It is already a Saldo-adapted Kokonut component with touch pull, reduced motion, haptics and test coverage. Replacing it would lose specialised receipt behaviour. |
| `DatePicker` / `Calendar` | React Aria supplies locale, keyboard and date correctness. Kokonut does not offer a clear financial-form improvement here. |
| `PasswordInput` | It is small, integrated with password rules and avoids adding a dependency for a conventional control. |
| `CategoryPicker` | It contains grouped categories, income/expense and saving rules, and budget mode (top categories only). It had no search or creation flow in 0.9.1 (0.5.1 left them out); the picker of 0.9.2 (`CategoryPicker` panel, `CategoryField`, `CategoryDrawer`) adds search, recents and suggestions, still without creation. Generic command menus would hide domain behaviour. |
| `PlanningChart` / `BalanceLine` | They encode integer-cent and forecast/buffer semantics. Decorative chart components should not replace those calculations. |
| `Start` balance cards and alerts | Their content is more important than motion; Kokonut metric/spending cards would risk turning warnings into decoration. |

## Kokonut adoption matrix

| Kokonut component | Existing target | Action |
|---|---|---|
| [NV-06 Smooth Drawer](https://kokonutui.com/docs/navigation/smooth-drawer) | `components/Sheet.tsx` | Extract behaviour only; validate drag/scroll and dependency cost. |
| [NV-03 Swipe Tabs](https://kokonutui.com/docs/navigation/smooth-tab) | `ui/Tabs.tsx` and in-page tab lists | Selectively add swipe while retaining React Aria and URL state. |
| [FB-01 Promise Toast](https://kokonutui.com/docs/feedback/promise-toast) | `AppContext.tsx` and `Shell.tsx` | Adapt task state, one phone toast, Retry/Undo. |
| [NV-09 Status Island](https://kokonutui.com/docs/navigation/status-island) | Sync/import progress | Prototype a neutral pill; keep the existing progress line as fallback. |
| [FB-03 Save Status](https://kokonutui.com/docs/feedback/save-status) | Forms and transaction detail | Use the status pill/state transition, not autosave/offline queuing. |
| [FB-06 Stacked Empty State](https://kokonutui.com/docs/feedback/stacked-empty-state) | Bank/account/first-run empty screens | Adapt composition and restyle artwork to Saldo. |
| [FB-02 Inline Alert](https://kokonutui.com/docs/feedback/inline-alert) | Stateful checks and import validation | Consider only for checks that visibly move from failing to passing. |
| [CD-13 Metric Card](https://kokonutui.com/docs/cards/metric-card) | Optional Overzicht drilldown | Use as an interaction reference, not a replacement for core KPI/report components. |
| [CD-15 Spending Ring](https://kokonutui.com/docs/cards/spending-ring) | Optional Overzicht category drilldown | Prototype later; preserve keyboard access, cents and Dutch labels. |

## Recommended sequence

1. Extract `SheetHeader`, `SheetActions`, `FormError`, `OfflineHint` and `AsyncButton`; migrate one account sheet and one planning sheet first.
2. Add `ResponsivePicker`; migrate the Overzicht account/range pickers and one Transacties dropdown.
3. Move Categorieën and Planning Instellen onto the shared tab system.
4. Consolidate empty states, starting with Bankkoppelingen and Rekeningen.
5. Upgrade toast state and add Promise Toast-style loading/success/error behaviour.
6. Add grip-only drag to `Sheet` after long-form scroll testing.
7. Adapt one FB-06 empty state and one NV-03 swipe-tab interaction.
8. Only then consider decorative metric/ring components.

## Acceptance checks

- All existing sheet focus, Escape, backdrop and reduced-motion tests still pass.
- No extraction changes route URLs, form semantics, account scope or integer-cent values.
- Phone controls never rely on hover.
- Text in form values remains selectable where copy is useful; action rows do not start text selection.
- Every asynchronous action has `aria-busy`, one request guard and a visible error path.
- `prefers-reduced-motion` produces a non-animated equivalent for each adopted interaction.
- Public Kokonut source, licence and exact adaptations are recorded in `docs/third-party-ui.md`.
- Added component dependencies are measured in the production bundle and do not add Motion merely for static decoration.

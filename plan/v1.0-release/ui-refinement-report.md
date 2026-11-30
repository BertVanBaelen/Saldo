# Saldo UI refinement report

_Browser review, 30 November 2026, filed for the 1.0 release._

## Test scope

- Pulled `origin/main` through the organisation proxy from Windows Internet Settings. The branch was already up to date at `3d5e857`.
- Ran Saldo 0.9.1 in demo mode at `http://localhost:5180`.
- Tested Start, Transacties, Overzicht and Planning in an 819 × 959 Chromium web view, including a transaction bottom sheet.
- This test confirms web behaviour, not the final iPhone/Android installed-PWA behaviour. A physical phone pass is still required before calling the mobile work done.

## Main findings

### 1. Tabs do not perform a full page refresh, but they look like one

**Priority: P0**

The browser document stayed alive while switching between all primary tabs:

- A JavaScript marker persisted across navigation.
- `performance` reported one document navigation for the entire session.
- The URL and active tab changed through React Router.

The refresh feeling has other causes:

- Every destination route unmounts and remounts its page.
- The shell calls `window.scrollTo(0, 0)` for every pathname change.
- Pages refetch their own data instead of reusing a screen snapshot.
- Search, filters and expanded state are not retained when leaving a tab.
- Start, Transacties, Overzicht and Planning start separate entry animations. The transition is a replacement, not a continuous hand-off.
- Planning and Meldingen are lazy chunks, so their first open can briefly expose a loading screen.

**Refinement**

1. Preserve each primary tab's scroll position and route state. Add a tab-aware scroll cache to `web/src/components/Shell.tsx`; only reset scroll for explicit deep links and new record pages.
2. Keep primary tab pages mounted, or cache their page data and immediately show stale data while revalidating.
3. Keep the tab bar visually fixed and unchanged while the content switches. Animate only the active content inside the shell.
4. Replace the staggered full-content entrance with one short content transition, about 160-220 ms, respecting `prefers-reduced-motion`.
5. Preload the Planning and Meldingen route chunks during the app's idle time, after the Start screen is interactive.

### 2. Native blue tap highlight is still active

**Priority: P0**

Computed styles on the bottom tabs and transaction rows showed the browser default tap highlight:

```text
-webkit-tap-highlight-color: rgba(0, 0, 0, 0.18)
```

On real mobile browsers that marker can appear blue, grey or translucent depending on the platform. It sits above the design and immediately makes a web interaction feel unpolished.

**Refinement**

In `web/src/styles/components.css`, suppress the native highlight only on designed interactive surfaces:

```css
button,
a,
[role="button"],
[role="tab"],
.row,
.tx-row {
  -webkit-tap-highlight-color: transparent;
}
```

Do not remove keyboard focus. The existing green `:focus-visible` outline should remain.

Add a visible pressed state instead:

- 90-120 ms background tint for rows, cards and tab buttons;
- `scale(0.98)` for compact buttons and icons;
- no press transform on large lists or financial charts.

Apply the state centrally in `components.css`, then add specialised row/card states only where the page needs them.

### 3. Text selection is enabled on interactive content

**Priority: P0**

The test measured `user-select: auto` on transaction rows, tab links and row text. A touch or long press can therefore select a label instead of activating the whole control.

**Refinement**

Disable selection and the iOS callout only where the whole element is an action:

```css
button,
.tab,
.row,
.tx-row,
a.card,
[role="tab"],
[role="button"] {
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
```

Keep selection available for:

- notes, account numbers and copyable identifiers;
- descriptions and report text;
- read-only form values where selection is useful.

The existing explicit `user-select: all` for copy fields in `web/src/pages/Instellingen.css` should override the app-control rule.

### 4. Press feedback is almost absent

**Priority: P1**

The codebase has very little `:active` styling. Hover styles exist for desktop and some state transitions exist, but a finger tap has no tactile confirmation before the route or sheet opens.

**Refinement**

- Add one shared 100-120 ms pressed treatment in `components.css`.
- Make the selected tab pill transition with the current route instead of only changing its background after the route commits.
- For destructive and save actions, use colour plus a brief scale; keep motion under 2 px and around 100 ms.
- Add optional `navigator.vibrate(8)` to completed primary actions only, with a safe capability check. Avoid vibration for navigation.

### 5. The sheet feels animated, but not draggable

**Priority: P1**

Opening the transaction detail used the shared `Sheet` and played a 450 ms slide from the bottom. Focus moved to Close, the body was locked, and the sheet respected safe-area padding. Those foundations are good.

The missing mobile behaviour is:

- no drag-to-dismiss;
- no velocity-based settling;
- no reduced/expanded detent;
- only backdrop or Close can dismiss;
- closing waits for a 250 ms animation.

The 450 ms open is a little long for a frequently used transaction sheet.

**Refinement**

- Shorten normal sheet entry to 280-320 ms and keep exit near 180-220 ms.
- Keep a focus-managed, accessible fallback for every sheet.
- Add pointer/velocity dismissal to the common primitive in `web/src/components/Sheet.tsx`, rather than duplicating it across the 17 current sheet call sites.
- Require a non-destructive test for accidental vertical scrolling inside long forms before enabling drag on the whole sheet. The grip is the safe drag target.

### 6. Motion is inconsistent between screens

**Priority: P2**

There is good motion in charts, overview bars, toasts and sheets, but no shared page-transition model. Some screens fade, some rise, and some content appears without transition. The top-level tab bar only changes the pill colour.

**Refinement**

Define three motion roles in the existing tokens:

1. **Navigation:** 180-220 ms fade/translate for the content container only.
2. **Feedback:** 100-140 ms pressed, selection and save state.
3. **Overlay:** 280-320 ms sheet in, 180-220 ms out, with drag tracking.

Avoid independently animated hero cards, large balances and decorative particles. Financial figures should update quietly unless the interaction specifically deserves attention.

## Kokonut UI shortlist

Kokonut UI's public components are MIT-licensed. The repository already vendors Kokonut's Receipt Printer in `web/src/ui/ReceiptPrinter.tsx`, and uses the indicator idea from Swipe Tabs in `web/src/ui/Tabs.tsx`. Reuse should follow that established approach: copy only the needed free component, restyle every class to Saldo tokens with the `tw:` prefix, and do not pull Pro code.

| Component | Use | Replace / insert here | Recommendation |
|---|---|---|---|
| [NV-06 Smooth Drawer](https://kokonutui.com/docs/navigation/smooth-drawer) | Drag, snap points and velocity-aware sheet behaviour | Behaviour in `web/src/components/Sheet.tsx`; all phone uses in Transacties, Overzicht, Planning, Rekeningen, Categorieën and Instellingen | **Adopt the primitive behaviour, not the checkout UI.** It provides the right native-sheet interaction model. It adds Vaul and Motion, so test bundle size and accessibility before vendor work. |
| [NV-03 Swipe Tabs](https://kokonutui.com/docs/navigation/smooth-tab) | Swipeable panes with a moving indicator | Internal tabs: `web/src/ui/Tabs.tsx`, Planning Kalender/Maanden/Budget, Categorieën/Regels, period controls in Overzicht | **Adopt selectively.** Do not replace the five primary routes in `Shell.tsx`; preserve router URLs and the fixed bottom tab bar. The repo already copied the indicator idea, so the next step is controlled swipe behaviour, not more dependencies. |
| [FB-01 Promise Toast](https://kokonutui.com/docs/feedback/promise-toast) | Loading-to-success/error state, Retry and Undo | `toast()` in `web/src/app/AppContext.tsx` and the renderer in `web/src/components/Shell.tsx`; sync, import, category saves and undo | **Adapt.** Keep one toast on phones instead of the full stack/fan-out. Use the state machine and retry/undo model without decorative stacking. |
| [NV-09 Status Island](https://kokonutui.com/docs/navigation/status-island) | Compact, persistent background-work status | Current 3 px `.progress` in `Shell.tsx` and sync/import progress messages | **Prototype only.** Good for multi-step bank sync and CSV import, but the Dynamic Island metaphor can feel platform-specific. A neutral pill above the tab bar is the safer cross-platform direction. |
| [FB-06 Stacked Empty State](https://kokonutui.com/docs/feedback/stacked-empty-state) | Lightweight illustrated empty state with no client JavaScript | Empty Start, no bank link in `Bankkoppelingen.tsx`, empty transaction results, Meldingen, and Categorieën sub-states | **Adopt the layout pattern.** Remove the project/social-platform illustration details and use Saldo account/notification SVGs. |
| [FB-03 Save Status](https://kokonutui.com/docs/feedback/save-status) | Editing/Saving/Saved feedback | Transaction note/category sheets, `PlanningItemForm.tsx`, planning setup and Instellingen profile forms | **Use the status pill only.** Do not adopt its demo autosave or offline queue; Saldo currently has deliberate explicit saves and its own offline rules. |
| [CD-13 Metric Card](https://kokonutui.com/docs/cards/metric-card) | Interactive metric with a morphed line and period selection | Optional replacement for one card inside `Overzicht.tsx` or a future Start forecast detail | **Do not replace the main financial summary yet.** Good as an interaction reference for scrub/range charts. The current financial meaning and integer-cent precision must be preserved. |
| [CD-15 Spending Ring](https://kokonutui.com/docs/cards/spending-ring) | Interactive spending-category breakdown | Optional detail visualisation in `Overzicht.tsx`; not the existing Saldo now/forecast cards | **Consider for one overview drilldown.** It adds motion and touch interaction to a useful task, unlike a decorative ring on Start. Must support keyboard, Dutch labels, Saldo category colours and cent values. |
| [CD-12 Receipt Printer](https://kokonutui.com/docs/cards/receipt-printer) | Receipt pull interaction | Already used in `web/src/ui/ReceiptPrinter.tsx` for `OverzichtBon.tsx` | **Keep.** It is the clearest existing native-like touch moment; reuse its low-level haptics and reduced-motion pattern only. |

### Kokonut components not recommended for Saldo now

| Component | Reason |
|---|---|
| [FB-02 Inline Alert](https://kokonutui.com/docs/feedback/inline-alert) | Its content is tied to a deployment/checklist model and has substantial motion for a simple financial alert. Adapt the retry idea only if a failing check genuinely has multiple steps. |
| [IN-10 Amount Pad](https://kokonutui.com/docs/inputs/amount-pad) | It is designed for sending money, while Saldo records planning and manual values. Its English decimal formatting and dedicated send flow conflict with Belgian euro input and the current compact forms. |
| [BT-15 Save Button](https://kokonutui.com/docs/buttons/save-button) | It is a bookmark/collection interaction, not a save action. The metaphor would be misleading. |
| [CD-08 Notification Stack](https://kokonutui.com/docs/cards/notification-stack) | Start alerts are actionable financial notices; fanning and stacking them can obscure severity and age. Keep the list and improve individual enter/dismiss motion. |

## Installed-PWA polish

- Add an `active`/selected interaction layer for all app controls.
- Disable callouts and selection only inside controls, not across all reading content.
- Prevent page overscroll from exposing browser chrome in standalone mode, but preserve scrollable sheets and lists.
- Keep the bottom bar above `env(safe-area-inset-bottom)`; the current implementation already accounts for this.
- Verify both dark and light standalone theme colours and status-bar contrast on a physical iPhone and Android device.
- Add haptics only to completed actions and the receipt interaction; do not vibrate for every tap.
- Test `display-mode: standalone`, cold start, offline reopen, tab switching after a cold resume, and an OS-level back gesture.

## Suggested implementation order

1. Global tap/selection/pressed-state CSS.
2. Tab scroll and state restoration.
3. Short, consistent route transition and route-chunk preloading.
4. Promise-toast state model plus clearer sync progress.
5. Drag behaviour for the shared sheet primitive.
6. One real Kokonut adaptation for a high-value empty state.
7. Physical Android and iPhone installed-PWA pass.

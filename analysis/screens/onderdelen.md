# Onderdelen (features and tab order)

Analysis: 12 ("Navigation") · Design: none (derived from Profiel en beheer and Meldingen) · Concepts: [app-shell](../concepts/app-shell.md), [user-and-visibility](../concepts/user-and-visibility.md) · Phases: [1.3-1](../../plan/v1.3-app-features-and-transfers/01-onderdelen.md)

## Layout (phone, < 1024 px)
- Back chevron (22, stroke 2.4) to Profiel en beheer, title "Onderdelen" 26/600. Page gap 16. Reached from Profiel en beheer › App › Onderdelen; the tab bar marks no tab.
- Intro line (14 muted): "Kies wat je gebruikt en sleep om de volgorde van de tabs te wijzigen."
- Section **IN GEBRUIK** (label 13/600 uppercase): one list card (Profiel en beheer's card, padding 0 16 0 4) with the tabs that are on, in the user's saved order. Start and Transacties are always here. Each row (min-height 64, dividers between rows), left to right:
  - the **drag handle**: a 44×44 button with a three-lines icon (`drag`), muted, `aria-label` such as "Verplaats Planning";
  - the tab's icon in a 34 px tile (radius 10, `--soft` / `--greenText`);
  - the name (15/500) with a one-line explanation (13 muted; the one copy in `app/features.ts`), or "Altijd aan" for Start and Transacties;
  - a switch on the right (`FeatureSwitch`: a native checkbox with `role="switch"`). Start and Transacties: on and disabled.
- Section **UITGESCHAKELD**, only while at least one feature is off, with the sub line "Tab, widgets en meldingen staan uit." (13 muted): a plain list card with the off features (Overzicht, Planning, Vorderingen) in their stored order. Rows as above but without a handle (an equal 44 px spacer keeps the text in line), the tile and text dimmed to 55 %, the switch off. Not draggable.
- Under the sections: the ghost button "Standaard herstellen", which writes the default list (today's order, nothing off).

## Behaviour
- **Order.** Only the IN GEBRUIK list reorders. It is a React Aria `GridList` with drag and drop: drag a row with the mouse, or drag the handle by touch; with the keyboard, Enter or Space on the handle starts a drag, the arrows pick the place and Enter drops it (Escape cancels). React Aria announces the steps (Dutch strings). A green line marks where the row lands; the dragged row fades to 40 %. The stored `order` keeps all five ids: a drop rewrites the slots of the tabs in use and leaves the slots of the off features alone, so switching one on again puts it back where it was.
- **Switches.** Switching a feature off moves its row to UITGESCHAKELD; switching it on moves it back to its stored slot. The focus follows the row to its switch in the new section, and a status line announces "Planning staat uit" / "Planning staat aan".
- **Saving.** Every change is saved at once with the whole list (`PUT /api/me/preferences`, `tabs`), one save after the other, like the theme. While offline every control (handles, switches, the reset button) is disabled, in line with the offline banner.

## Desktop (≥ 1024 px, derived)
Not designed. A Beheer item in the sidebar (after Meldingen) and a link row in Profiel en beheer. Same content in a centred column, max 640 px, page gap 18, title 28/600, no back chevron.

## Code notes
A lazy route (its own chunk, like Meldingen), so React Aria's drag and drop stays out of the main bundle; the chunk is preloaded when the app is idle.

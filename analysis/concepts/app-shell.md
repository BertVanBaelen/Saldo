# App shell and navigation

Analysis: 12 ("Navigation") · Design: every Telefoon-* and Desktop-* board · Code: `finance-mockup/js/shell.js` · Phases: [0.1-1](../../plan/v0.1-mockup/01-foundation-and-start.md), [0.1-4](../../plan/v0.1-mockup/04-rekeningen-meer-meldingen.md), [0.1-6](../../plan/v0.1-mockup/06-decisions-in-the-mockup.md), [0.2-3](../../plan/v0.2-foundation/03-web-app-shell.md), [2.0](../../plan/v2.0-investments/README.md)

## Phone (< 1024 px)
- Bottom tab bar, 84 px (padding 8 8 22), `--surface`, top border: the main tabs that are on, in the order the user chose (1.3). With everything on six: **Start · Transacties · Overzicht · Planning · Vorderingen · Vermogen** (2.0). **There is no tab Meer any more** (owner, 30 Dec 2026): its page, now called **Profiel en beheer** (`/meer`), opens from the 44 px profile avatar at the top right of every main tab, which already led there.
- Tab: 22 px icon in a 56×30 pill, label 12. Active: pill `--soft`, colour `--greenText`, weight 600, `aria-current="page"`.
- Page header: title 26/600 left, actions right (44 px buttons). Sub pages (Meldingen, Onderdelen, Rekeningen) show a back chevron to Profiel en beheer.
- Content padding 16 20 24, gap 14.
- Beheer items live under **Profiel en beheer**, with Meldingen, Onderdelen and Weergave. That page and its sub pages mark no tab as current.

## Desktop (≥ 1024 px)
- Left sidebar 232 px, `--surface`, right border, padding 20 14 14:
  - Logo (32 px icon + "Saldo" 22/600 in `--greenText`).
  - Main nav: Start, Transacties (count badge "8"), Overzicht, Planning, Vorderingen, Vermogen (2.0) (from 1.3 in the user's order, without the features switched off). Items 44 px, radius 10, 15/500; active `--soft` / `--greenText` / 600.
  - Group label "BEHEER": Rekeningen, Bankkoppelingen (warn dot, red when a sync failed), Categorieën, Importeren, Meldingen, Onderdelen, Instellingen (Meldingen added 3 Nov 2026, Onderdelen in 1.3).
  - User at the bottom: avatar, name, role.
- Main: padding 26 32 32, gap 18. Header: title 28/600 with the date under it ("Woensdag 18 november"), scope switch and sync button on the right.

## Profiel en beheer and Weergave on desktop
It is also a desktop page (centred column), reached from the sidebar user block, which is then marked current. The account detail page marks Rekeningen current.

## Pages without navigation
Sign-in pages (`<body data-shell="none">` in the mockup) have no sidebar or tab bar: a centred column of at most 440 px with the logo.

## Offline
The PWA caches only the app shell, never financial data in the service worker. When the connection drops, a banner sits on top of every page ("Je bent offline. Je ziet de gegevens van vandaag 08:12. Wijzigen kan weer zodra je verbinding hebt.") and saving is disabled.

## Mockup demo states
Meer has a mockup-only section "Mockup · toestand" to switch the demo state; `?demo=` and `?scope=` in the URL do the same ([demo-data](demo-data.md#demo-states)). Weergave has three values, Systeem · Licht · Donker, saved per viewer (`saldo.theme`).

## Features and tab order (1.3)
[1.3-1](../../plan/v1.3-app-features-and-transfers/01-onderdelen.md): each user switches the optional features Overzicht, Planning, Vorderingen and Vermogen (2.0) on or off and orders the tabs (Start moves but stays, Transacties is always on), on the phone bar and the sidebar's main group. The choice is stored per user on the server (`users.nav_tabs`, served as `preferences.tabs`; `NULL` until the first sign-in choice, [1.3-4](../../plan/v1.3-app-features-and-transfers/04-first-login-picker.md)) and edited on the Onderdelen screen (route `/onderdelen`, a Beheer item reached from Profiel en beheer › App and the sidebar; [Onderdelen](../screens/onderdelen.md)). An off feature is off everywhere: its tab, its Start widgets and alerts, and its page, which says "staat uit" with a way back; its notifications follow in [1.3-3](../../plan/v1.3-app-features-and-transfers/03-off-means-off.md) (planned).

## Icons (24 grid, stroke)
Start = house · Transacties = list with dots · Overzicht = bar chart · Planning = calendar · Rekeningen = card · Bankkoppelingen = link · Categorieën = tag · Importeren = upload · Instellingen = sliders · Meldingen = bell · Weergave = moon · Vermogen = coins. Added for the new screens: edit, trash, arrows, split, transfer, shield, laptop, download, file, key, user-plus, external, bank, cloud-off, info, eye, filter (`js/icons.js`).

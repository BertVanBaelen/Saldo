# Inloggen and Code

Analysis: 7, 12 (screen 1) · Design: to design · Concepts: [authentication](../concepts/authentication.md), [user-and-visibility](../concepts/user-and-visibility.md) · Phases: [0.1-7](../../plan/v0.1-mockup/07-missing-designs.md), [0.1-8](../../plan/v0.1-mockup/08-review-and-freeze.md), [0.2-4](../../plan/v0.2-foundation/04-sign-in-users-mail.md)

## Content to design
- Sign-in: email and password. No "forgot password" link, no registration.
- Code: 8-digit email code (10 minutes, 5 attempts), resend with rate limit.
- First-admin setup from the one-time link in the add-on log.
- Accept an invitation and choose a password. Choose a new password from a reset link.
- Optional "Inloggen met Home Assistant".

## After the first sign-in (1.3-4, [first-login picker](../../plan/v1.3-app-features-and-transfers/04-first-login-picker.md))
- Sign-in itself does not change: it goes to `?terug=` or Start. The choice comes after it, inside the app: while the viewer has never saved a tab list (`preferences.tabs` is `null` in `GET /api/me`), `AppRoutes` shows `FirstRun` instead of the routes. The address does not change, so a deep link (`?terug=`, a push link) opens its page right after "Doorgaan".
- A bare page (no tab bar, no sidebar), a centred column of at most 440 px. Heading "Welkom bij Saldo" (it takes focus on open), "Kies wat je wilt gebruiken. Later wijzigen kan bij Onderdelen. Op je telefoon tik je daarvoor rechtsboven op je profiel.", "Altijd aan: Start en Transacties.", then one switch per feature (Overzicht, Planning, Vorderingen, Vermogen) with its explanation from `app/features.ts`, the same copy as Profiel en beheer › Onderdelen, and a 48 px "Doorgaan".
- All of them start ticked. "Doorgaan" saves `{order: <default>, disabled: [<unticked>]}` through `PUT /api/me/preferences`, like Onderdelen, and the app opens at once.
- Offline "Doorgaan" is disabled and the line "Je bent offline. Kies zodra je weer verbinding hebt." shows. A failed save is toasted and not rolled back, as for the theme: the choice works for this visit and the page returns on the next load.
- Per person, not per device: a second phone does not ask again. Existing users see it once after the update (they have `NULL` too). A saved list, the default one included, never shows it, and "Standaard herstellen" in Onderdelen writes the default list, so it never brings the page back. The demo users are seeded with the default list, so demo mode never shows it.
- It comes before the "Welkom bij Saldo" card of an empty Start (see [start](start.md)).

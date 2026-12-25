# Design source (copy)

A read-only copy of the design canvas **Saldo – ontwerp** (claude.ai artifact `229ab1bc-5450-46f8-b1f7-66f0ef7192b1`, version 1793727013-3100, downloaded 3 Nov 2026). Each `project/*.dc.html` is one artboard; `project/canvas.json` lists them with their page (Overzicht, Schermen, E-mails en meldingen).

These files are the reference for the mockup in [`../finance-mockup/`](../finance-mockup/README.md); what they define is written down per screen in [`../analysis/screens/`](../analysis/README.md#screens). Do not edit them here: change the canvas, download it again, and update the screen files.

An export of the canvas page "Overzicht" (*Saldo – ontwerp.html*, 3 Nov 2026) was checked against this copy: its three boards (Saldo · stijl, Start licht en donker, app-icoon) are identical to `Main`, `Saldo-Start` and `Saldo-Icoon` here. Screens that the canvas does not have (sign-in, bank linking, account detail, categories, import, settings and the states) were designed directly in the mockup, in the canvas style; the mockup is their reference.

| Board | Screen file |
|---|---|
| Main, Saldo-Icoon, Saldo-Start | [design-system](../analysis/concepts/design-system.md), [start](../analysis/screens/start.md) |
| Telefoon-Start, Desktop-Start | [start](../analysis/screens/start.md) |
| Telefoon-Transacties, Desktop-Transacties | [transacties](../analysis/screens/transacties.md) |
| Telefoon-Overzicht, Desktop-Overzicht | [overzicht](../analysis/screens/overzicht.md) |
| Telefoon-Planning, Desktop-Planning | [planning](../analysis/screens/planning.md) |
| Telefoon-Rekeningen, Desktop-Rekeningen | [rekeningen](../analysis/screens/rekeningen.md) |
| Telefoon-Meer | [meer](../analysis/screens/meer.md) |
| Telefoon-Meldingen | [meldingen](../analysis/screens/meldingen.md) |
| E-mail-Berichten | [emails](../analysis/screens/emails.md) |
| Meldingen-Android, Meldingen-Icoon | [pushmeldingen](../analysis/screens/pushmeldingen.md) |

`project/sparen-en-beleggen/` is a copy of a second canvas, **Saldo – sparen en beleggen** (artifact `d673bb6a-400c-407d-b0ee-283d4d0e3fc8`, version 1798192492-9580, downloaded 25 Dec 2026): seven boards for savings and investments (2.0), with invented figures. Without its `saldo-app.css`, which is only the built stylesheet of Saldo 1.4.4. Where a board and the [design document](../docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md) differ, the document wins.

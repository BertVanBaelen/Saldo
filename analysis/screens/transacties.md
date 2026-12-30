# Transacties

Analysis: 12 (screen 3), 4.2, 4.3 · Design: Telefoon-Transacties, Desktop-Transacties · Mockup: `finance-mockup/transacties.html` · Concepts: [transaction](../concepts/transaction.md), [category](../concepts/category.md), [categorisation-rule](../concepts/categorisation-rule.md), [internal-transfer](../concepts/internal-transfer.md), [scope](../concepts/scope.md), [shared-account](../concepts/shared-account.md) · Phases: [0.1-2](../../plan/v0.1-mockup/02-transacties-and-overzicht.md), [0.1-7](../../plan/v0.1-mockup/07-missing-designs.md), [0.1-8](../../plan/v0.1-mockup/08-review-and-freeze.md), [0.2-6](../../plan/v0.2-foundation/06-first-bank-link.md), [0.3-3](../../plan/v0.3-bank-sync/03-transacties.md), [0.4-3](../../plan/v0.4-categorisation/03-categorise-in-transacties.md), [0.6-3](../../plan/v0.6-shared-accounts/03-transfers-and-saved.md), [0.6-4](../../plan/v0.6-shared-accounts/04-scope-and-sums.md), [0.7-2](../../plan/v0.7-overview/02-transacties-drill-down.md), [1.4.1](../../plan/v1.4.1-improvements/README.md)

## Content
- List grouped by day, an account label on every row.
- Search and filter chips: account, category, period, "Niet gecategoriseerd".
- An uncategorised row that has a suggestion shows it on the row (1.4.1).
- Detail sheet: the suggestion with a button "Gebruik voorstel" (1.4.1), category field with a drawer or popover (0.9.2-5), "apply to similar and create a rule", split, mark as transfer, note, "Opslaan" always in view (1.4.1). Edit controls hidden for read-only members.

## Design status
List, labels and category sheet are designed. Split, transfer, note and rule are to design (0.1-6).

## Design notes
From Telefoon-Transacties and Desktop-Transacties. Mockup: `finance-mockup/transacties.html`, `js/screens/transacties.js`, `css/screens/transacties.css`.

### Layout
- **Phone** (< 1024 px), top to bottom: title "Transacties" (26/600) with the avatar "B" → Profiel en beheer; search field; scope switch (full width, with icons); a horizontally scrolling chip row; day groups; "Oudere transacties laden" (full-width button). No sync button.
- **Desktop** (≥ 1024 px): the page fills the viewport height. A fixed header (padding 24 32 16, bottom border): title (28/600) left, search (360 px) right; second row: a **compact scope switch** (30 px buttons, 13/600, no icons, radius 9 in a 12 px frame) followed by the chips. Below, the list scrolls on its own (padding 16 24 24 32) next to a **380 px detail panel** (surface, left border) that is always open; it starts on Colruyt Laagste Prijzen.

### Search and chips
- Search placeholder "Zoek op naam, bedrag of mededeling", aria-label "Zoeken in transacties", 44 px, search icon inside.
- Chips (36 px pills, 1 px `--line`, padding 0 12): **"Niet gecategoriseerd"** (600, count pill `--soft`/`--greenText`; pressed: green fill, count pill `--onGreen`/`--green`), "Alle rekeningen ▾", "November ▾" (desktop "November 2026 ▾"), "Categorie ▾". Only the first one does something on the boards; the dropdowns are not designed yet.
- The count is the demo "8 te categoriseren" minus the rows you categorised in this session; the desktop sidebar badge follows it.
- `?filter=niet-gecategoriseerd` (from the Start alert) opens with the chip pressed. While it is on, "Oudere transacties laden" is hidden.
- Drill-down from Overzicht (0.7-2): `?categorie=<id>|geen|naar-gedeeld|naar-eigen` (a top category includes its subcategories and split parts; transfers never match a category; "geen" is the report's "Niet gecategoriseerd" row, "naar-gedeeld" / "naar-eigen" follow the selection rule of [internal-transfer](../concepts/internal-transfer.md); any other value is ignored) and `?periode=2026-10|2026-K2|2026|2026-01..2026-10` next to the fixed choices (chips "Oktober 2026", "K2 2026", "2026", "jan – okt 2026"; the range form is what Overzicht sends for a column that is not a whole calendar period, such as "2026 · tot oktober"; a backwards range or a year before 1900 is ignored); `categorie` and `filter=niet-gecategoriseerd` exclude each other, "Wis filters" removes both. The category dropdown lists the "Uitgaven" top categories, then "Niet gecategoriseerd" with its count (the mockup also has "Inkomsten"; left out in 0.7 because the drill-down only knows the report's expense keys and income is one total); the chip shows the chosen name ("Naar gedeelde rekening" / "Naar eigen rekening" with a violet / grey dot for the pseudo rows, which only links reach). With a category and a savings or investment account picked, the list is empty ("Geen transacties", the server answers 200 with no rows).

### List
- Day groups, newest first, heading "Vandaag · woensdag 18 november", "Gisteren · dinsdag 17 november", then "Maandag · 16 november" (14/600, the part after the dot 400 muted; desktop 13 px, indented 12).
- Phone row (card radius 20, padding 2 14, divider lines): 40 px avatar (initial on the category pastel; dashed muted "?" when uncategorised) · name 15/500 (ellipsis) over **account label** + category name (an uncategorised row with an offer: "Voorstel · {full path}", see below) · amount Mono 15/500 right, with the dashed "In behandeling" chip (11/600) under a pending amount.
- Desktop row (card radius 16, padding 4; rows radius 12, min 52 px; grid 36 px · 1fr · 140 px · 110 px): avatar · name (+ "In behandeling" chip next to it) over account label + account name ("Zichtrekening") · category chip (pastel; uncategorised: dashed muted "Niet gecategoriseerd", or the dashed offer chip "Voorstel: {name}", see below) · amount. The selected row has `--soft` background and `aria-pressed="true"`.
- **The suggestion on the row** (1.4.1, not on the boards): an uncategorised row (not a transfer, not a split, not on an account you may only read: the detail offers nothing there either) whose counterparty has an entry in `GET /api/suggestions` (the page fetches it once) shows it instead of only "Niet gecategoriseerd": on the phone "Voorstel · Vrije tijd › Uitgaan" in the sub line (the whole path; the text is cut with an ellipsis when it is long, so the amount stays in view), on desktop the dashed chip "Voorstel: Uitgaan" in the category column (the category's own name, cut with an ellipsis; its `title` is the whole path). An offer from Home AI carries a small "AI" mark after it. The match is the detail's (`offerFor`: the counterparty normalised, and for an AI item the row's direction: an `out` offer never shows on a refund `in` of the same counterparty), and it needs a live category (an archived or deleted one gives no offer). Loading, a failure and an empty answer mean "Niet gecategoriseerd" as before, never an error. A screen reader reads the offer once on the row's button ("Voorstel van AI: …" or "Voorstel: …"); the visible text and the chip are hidden from it. The row is one button and nothing in it is clickable on its own: the offer is used in the detail.
- **Account label**: 11/600, padding 1×7, "Persoonlijk" (`--soft`/`--greenText`) or "Gedeeld" (`--sharedSoft`/`--sharedText`).
- Amount colour: expense `--neg`, income `--text` with "+", pending `--muted`, internal transfer `--text` (not an expense).
- Scope filters the rows: Persoonlijk = Zichtrekening, Gedeeld = Gedeelde rekening.
- "Oudere transacties laden": 44 px, surface, `--greenText` 15/600 (desktop centred). Shows a shimmer skeleton for 0.8 s (phone: two avatar rows; desktop: two bars; colours `--skel`/`--skel2`), then adds Vrijdag 13 and Donderdag 12 november.

### Detail (phone bottom sheet "Transactie bewerken" · desktop side panel)
- Head: 44 px avatar, name 17/600, account label + account name; phone adds a round 44 px close button (`--bg`).
- Amount Mono 36 (desktop 34) in the row colour, status pill "Geboekt" / "In behandeling" (`--bg`, muted 13/600).
- Facts (96 px label column, 14 px): "Datum" ("woensdag 18 november 2026"), "Mededeling", "Categorie" (600).
- Pending: muted note "Nog in behandeling. Telt mee in de totalen zodra de bank ze boekt."
- Internal transfer to savings: green note "Overschrijving naar je spaarrekening of belegging. Telt als gespaard, niet als uitgave." and **no** category field. The server allows a category on a transfer (decision of 10 Nov 2026), but the field stays hidden for a transfer without a category until 0.6-3 designs it.
- Otherwise a **category field** under the label "Categorie" (0.9.2-5, design "Categorie kiezen" option B): a 62 px button with the current category (icon, name, its main category or "Hoofdcategorie", "Wijzig"), or "Kies een categorie" / "Nog niet gecategoriseerd" and "Kies" when there is none. It opens a **drawer** on the phone (a sheet above the detail, fixed height) and a **popover** under the field on desktop (vertical tabs; Esc closes only the popover): search, "Voorgesteld en recent" (at most 4 chips: the category a suggestion gave this row, only for a row that a suggestion categorised, then the recents of this device; an uncategorised row's offer is the line between the label and the field, next bullet, not a chip), one tab per main category with its subcategories as tiles ("Geen subcategorie" picks the main category itself), a "Soort" switch (Uitgaven / Inkomsten; the row's sign decides where it opens). Picking applies at once to the row and the count, closes the drawer and puts focus back on the field; offline or while a save runs a pick only toasts and the drawer stays open. A category that has been archived (0.9.2-6) shows "Gearchiveerd · kies een andere" on the field's second line and is not offered.
- **The suggestion** (1.4.1; the dashed "Voorstel" pill of 0.9.2 is gone for an uncategorised row), at most one, between the label "Categorie" and the field: for an uncategorised row the entry of `GET /api/suggestions` for its counterparty (the page fetches it once; loading, a failure and an empty answer mean nothing is shown, never an error; for an AI item only the one of the row's direction; it needs a live category) as a dashed green box with the text "Voorstel van AI: Vrije tijd › Uitgaan" (a Home AI item) or "Voorstel: Boodschappen" (a frequency item), the whole path of a subcategory, and a button "Gebruik voorstel" (44 px; the text is tied to the button for screen readers). The button is a plain pick, exactly as picking the category in the drawer: it sets the category on **this transaction only**, at once (origin `manual`, so "Zelf gekozen"), with the toast "Suggestie bevestigd · Vrije tijd › Uitgaan", and puts the category among the recents of this device. It does not confirm the suggestion (no decision is stored) and makes no rule, and it never ticks the box below; that box stays the way to include the other rows and a rule. Once the row has a category the box is gone. A categorised row ignores the list (a row whose origin is `suggestion` has its own category as the marked chip in the drawer). Offline or while a save runs the button looks disabled and a press only toasts why; a read-only member gets neither the text nor the button. No counts ("9×") anywhere.
- **What AI did, and Vraag AI** (1.4.3), only while Home AI is on and ready, on an uncategorised row the viewer may edit, that is no transfer and has no AI suggestion. Without any suggestion: a muted 13 px line with a text button (44 px): "AI heeft dit nog niet bekeken." + **Vraag AI**, "AI vond geen voorstel (22 dec)." or "AI stelde Boodschappen voor (22 dec)." (a category the user refused before) + **Vraag AI opnieuw**. With a suggestion that is not from AI: a button **↻ AI** in the dashed box, before "Gebruik voorstel" (accessible name "Vraag AI" or "Vraag AI opnieuw"); the line stands under the box only once AI was asked, with "AI stelt hetzelfde voor (22 dec)." when it chose the same category and "AI stelde Wonen › Energie voor (22 dec)." when it chose another: Saldo's own suggestion stays first. At 375 px the text of the box comes first and both buttons stand on the line below. While AI is asked the button reads "AI denkt na…" (in the box: the icon turns) and the rest of the detail stays usable. An answer of now replaces the box by "Voorstel van AI: …", in this detail only, and the focus goes from the button to "Gebruik voorstel"; a failure only toasts the server's sentence.
- **Split parts**: the button of a part ("Categorie van deel N: Wonen › Energie") opens the same drawer, titled "Categorie van deel N", without suggestions or "Geen categorie" (a part cannot lose its category).
- Checkbox "Toepassen op vergelijkbare en regel maken" with "Ook 14 andere transacties van Colruyt Laagste Prijzen krijgen deze categorie." (or "Nieuwe transacties van … krijgen deze categorie." when there are none). Unchecked each time a transaction is opened.
- Two outline buttons "Splitsen" and "Niet meetellen in Overzicht" (1.3-2; "Wel meetellen" when the row is a transfer, plus "Terug naar automatisch" after a hand mark; toasts "Telt niet meer mee in Overzicht" / "Telt weer mee" / "Weer automatisch"). Not designed further; the mockup shows a toast.
- "Notitie" field, placeholder "Bijvoorbeeld: verjaardagscadeau".
- "Opslaan" (48 px, radius 14, green), always in view (1.4.1): it is the last element of the detail and sticks to the bottom of the scrolling sheet (phone) or panel (desktop), on a solid surface that hides what scrolls under it, so it never needs a scroll down to reach. Its wrapper `.tx-bar` is sticky (`bottom: 0`, measured from the scroll container's content edge); the container's own bottom padding (the sheet's 30 px plus the phone's safe area, the panel's 28 px) keeps it clear of the home bar and does not move it when it sticks, and a focused field scrolls clear of it. The split editor's two buttons (Annuleren and Opslaan, `tx-btns`) stick the same way. Toast "Opgeslagen", or "Regel gemaakt · 14 andere bijgewerkt" with the checkbox on. The phone sheet closes on save; the desktop panel stays. Not verified: Safari on an iPhone, Firefox, and the on-screen keyboard over the note field (see the [1.4.1 README](../../plan/v1.4.1-improvements/README.md)).
- Phone sheet: radius 28 top, padding 10 20 30, slides up 300 ms, backdrop closes it. Desktop panel slides in from the right (14 px, 260 ms) when another row is chosen.

### Demo rows (18 Nov 2026)
| Day | Counterparty | Account | Amount | Category | Notes |
|---|---|---|---|---|---|
| 18 | Bol.com | Zicht | −€ 24,99 | – | pending, "Bestelling 4471-2210" |
| 18 | Colruyt Laagste Prijzen | Gedeeld | −€ 86,42 | Boodschappen | 14 similar |
| 17 | TotalEnergies | Zicht | −€ 62,10 | Vervoer | |
| 17 | Spotify | Zicht | −€ 11,99 | Abonnementen | |
| 17 | Bakkerij De Graankorrel | Zicht | −€ 8,40 | – | |
| 16 | Naar spaarrekening | Zicht | −€ 200,00 | Gespaard | internal transfer |
| 16 | CM Ziekenfonds | Zicht | +€ 18,50 | Terugbetaling | income |
| 16 | Delhaize | Gedeeld | −€ 54,37 | Boodschappen | |
| 15 | Kinepolis | Zicht | −€ 24,00 | Vrije tijd | |
| 15 | Frituur 't Pleintje | Zicht | −€ 14,50 | – | Payconiq |
| 14 | Decathlon | Zicht | −€ 42,90 | Vrije tijd | |
| 14 | NMBS | Zicht | −€ 19,60 | Vervoer | |
| 13 | Albert Heijn | Gedeeld | −€ 32,14 | Boodschappen | older |
| 13 | Apotheek Van Damme | Zicht | −€ 18,35 | – | older |
| 12 | Netflix | Zicht | −€ 13,99 | Abonnementen | older |
| 12 | Carrefour Express | Gedeeld | −€ 22,65 | Boodschappen | older |

### Mockup additions (not on the boards)
- Search filters live on name, communication, amount and category; an empty result shows "Geen transacties gevonden".
- The dropdown chips, "Splitsen" and "Is een overschrijving" show a toast "… wordt nog ontworpen".
- The note is kept per transaction for the session. Escape closes the sheet; crossing the breakpoint turns an open sheet into the side panel.

### Not designed yet (0.1-6)
Dropdown contents (account, period, category), split, mark as transfer / not a transfer, the rule editor, read-only member (no edit controls), empty list.

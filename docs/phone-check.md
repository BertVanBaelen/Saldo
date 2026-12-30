# Phone check (1.0)

What only a real phone can prove. Run it on the Android phone and on the iPhone, with Saldo installed from the browser (Android: browser menu, Install; iPhone: Share, Zet op beginscherm) on the live add-on, after a Home Assistant backup. Each line is one check and what you should see; note the phone, the date and anything that differs.

## App and navigation
- [ ] **Cold start of the installed app:** opens full screen without browser bars, shows the Saldo logo briefly, then Start with your figures; no white flash in dark mode.
- [ ] **Offline reopen:** airplane mode, close the app fully, open it again: the app shell opens and says you are offline ("Je bent offline"); no financial data appears that was not loaded in this session; back online, Opnieuw proberen loads Start.
- [ ] **Tab switching after a cold resume:** scroll down on Transacties, switch to Overzicht and back: Transacties is at the same place with the same filters; leave the app in the background for an hour (or until the OS kills it), reopen and switch tabs: no error, each tab shows its figures at once and then refreshes.
- [ ] **Deep links open at the top:** a transaction or account page, and a link from Overzicht to Transacties, open at the top of the page, not at a remembered position.
- [ ] **The OS back gesture** (Android back, iPhone edge swipe): goes back one page inside Saldo; from Start it leaves the app. With a sheet open, note what it does (closes the sheet or leaves the page); either way no typed data is saved half and nothing breaks.
- [ ] **Status bar in both schemes:** with the phone in light and in dark mode, the status bar matches the app's background (theme colour) and its icons stay readable; the same after switching Weergave in Profiel en beheer.
- [ ] **Six main tabs:** with everything switched on, the bar shows Start, Transacties, Overzicht, Planning, Vorderingen and Vermogen, and no label is cut off or touches the next. Your profile at the top right of each of them opens Profiel en beheer. There, in Onderdelen, drag Vermogen up one place with a finger: it moves in the bar too.
- [ ] **Planning swipe:** on Planning, a horizontal swipe over Kalender, Maanden or Budget moves to the next or previous tab and the hash follows; a vertical scroll never switches tabs; the main tabs in the tab bar never react to a swipe.

## Touch and feedback
- [ ] **Haptics:** a save that succeeds on a button that shows "Opslaan…" while it runs gives one short vibration on Android; the iPhone gives none and nothing breaks.
- [ ] **No tap highlight or selection:** tapping rows, tabs and buttons shows the app's own pressed state, no grey or blue browser flash; a long press on a row selects no text and opens no callout; the copy fields (an IBAN, a link) still select.
- [ ] **Sheet drag against scroll on the long forms** (a planning item, a category, an account's edit sheet): scrolling the form scrolls the form, never closes the sheet; dragging the grip down follows the finger and closes on a long or fast pull, a short pull settles back; while a save runs the sheet does not close.
- [ ] **Toasts:** Nu synchroniseren shows "Synchroniseren…" with a spinner, then "Gesynchroniseerd" (or the failure); one toast at a time, above the tab bar, not under the home indicator.

## Savings and investments (2.0)
- [ ] **The keyboard of the amounts:** "Zelf gestort sinds …" (Saldo bijwerken) opens a keyboard with a minus, for a withdrawal; "Aantal" and "Prijs per stuk" (Aankoop) open the number pad and take its comma.
- [ ] **The chart** on Vermogen and on the page of an account: the two lines, the amounts at the right and the first and last date are readable in light and in dark mode, and nothing is cut off.
- [ ] **Long names:** an ETF with a long name keeps its value in view, and its closed and open row fit without scrolling sideways.
- [ ] **The key for prices** (Instellingen → Koersen): paste it from the EODHD page with the phone's own paste; the browser does not offer to save it as a password.

## Export
- [ ] **Download on the iPhone (installed app):** Instellingen → Gegevens, CSV: the zip downloads (or the share sheet offers to save it) and opens in Bestanden with one `.csv` per part; JSON: the file downloads and opens. Note what the installed app does; if it cannot download, check the same in Safari.
- [ ] **Download on Android:** both formats land in Downloads; the CSV opens in a spreadsheet app with the columns split on `;`.

## Notifications and e-mail (open since 0.9-5)
- [ ] **Lock screen:** with the phone's default notification privacy (Android lock-screen setting, iPhone Show Previews), a Saldo push shows only generic text such as "Planning: actie nodig" or "Bankkoppeling verloopt binnenkort": no amounts, no account names.
- [ ] **Push end to end:** the test notification in Meldingen arrives with the Saldo icon; tapping a push opens the app on the right screen; a signed-out device receives nothing.
- [ ] **Mail clients:** the e-mails (new device, planning warning, the week and month overview with its receipt block) read correctly in the three mail clients of 0.9-1, light and dark, with working links.

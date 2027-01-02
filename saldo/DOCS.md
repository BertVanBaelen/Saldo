# Saldo

Saldo answers one question: *will I have enough money at the end of each coming month, and how much is left or short?* It syncs your bank accounts, categorises your transactions and plans the coming months, and everything stays on your own Home Assistant.

## Installation
1. In Home Assistant, go to **Settings → Add-ons → Add-on store → ⋮ → Repositories** and add `https://github.com/BertVanBaelen/Saldo`.
2. Fill in the **Configuration** tab: `public_url` and the mail server (`smtp_*`). Saldo sends every sign-in code by e-mail, so without a mail server nobody can sign in.
3. Start Saldo and expose it on your own domain with the **Cloudflared** add-on (service `http://<saldo-hostname>:8080`).
4. Open the **Log** tab. On the first start, while there is no account yet, Saldo writes a one-time link there: `<public_url>/setup/…`. Open it within an hour to create the first admin. Every restart writes a new link; the old one stops working.
5. Invite others from Instellingen → Gebruikers. There is no self-registration and no "forgot password" link: an admin sends a reset link instead.
6. Everyone who links a bank sets up their own Enable Banking app, see "Enable Banking" below.

## Public access
Saldo holds your bank data on a public address, so set this up before you link a bank.

- **Cloudflared route.** In the Cloudflared add-on, add a host for Saldo, for example `saldo.example.com` with service `http://<saldo-hostname>:8080`. The hostname is on Saldo's **Info** tab (something like `a1b2c3d4-saldo`). Saldo publishes no port on your network; only Cloudflared reaches it. Let Cloudflare redirect http to https ("Always Use HTTPS").
- **`public_url`.** Set it to the exact address you open, with `https://`, for example `https://saldo.example.com`. Saldo uses it for the links in e-mails and the bank redirect, accepts sign-in requests from that origin, marks the sign-in cookie `Secure` and sends `Strict-Transport-Security`. Without it nobody can be invited and no bank can be linked.
- **Backups must be encrypted.** The key that encrypts your bank credentials sits in the same backup as the database, see "Backups and recovery".
- **Mail.** Fill in `smtp_host`, `smtp_port`, `smtp_security` (STARTTLS or TLS; the server certificate is checked), `smtp_user`, `smtp_password` and `smtp_from`. Use a mail account with its own two-step sign-in: the code by e-mail is the second factor.
- **First admin.** On the first start Saldo writes a one-time link `<public_url>/setup/…` to the **Log** tab, valid for an hour; a restart writes a new one. Open it, choose your name, address and password.
- **Admin recovery.** Locked out as the only admin? Turn `admin_recovery` on, restart, use the link in the log within an hour, then turn it off and restart again.

### Deployment checklist
Go through it before you link a real bank, and again after you change the address or the proxy.
1. **HTTPS only.** Open `http://<your address>`: it must redirect to https. Saldo itself speaks plain http to Cloudflared and relies on it for TLS.
2. **`public_url` is exact:** the https address you open, without a path or a trailing slash. In the browser's developer tools the `saldo_device` cookie is `Secure`, `HttpOnly` and `SameSite=Strict`, and answers carry `Strict-Transport-Security`.
3. **The port is not published.** Leave the host port of 8080 empty in the add-on's network settings. From another device on your network, `http://<home-assistant-address>:8080` must not answer.
4. **`SALDO_MAIL_LOG` is not set.** It is a development switch (an environment variable, not an add-on option) that writes sign-in codes and links to the log instead of mailing them.
5. **`admin_recovery` is off** (the default). Turn it on only to get back in, and off again right after.
6. **External TLS and headers check** on the address (for example SSL Labs and securityheaders.com): grade A, no plain-http access.
7. **Encrypted backups and a restore test.** See "Backups and recovery".

## Enable Banking
Saldo reads your bank through Enable Banking, with an app of your own. Everyone who links a bank does this once, for their own accounts; it is free and takes about ten minutes.
1. Create an app at <https://enablebanking.com/> and choose "Restricted production" (your own accounts, not commercial).
2. Register `<public_url>/bankkoppelingen/terug` as the redirect URL of the app. Instellingen → Enable Banking shows the exact address with a copy button.
3. Download the app's private key and enter it, with the application ID, under Instellingen → Enable Banking. Saldo tests the key before it saves it and stores it encrypted; it is never shown again.
4. Link your bank under Bankkoppelingen and approve at the bank. A consent lasts up to 180 days; Saldo warns you before it ends, and you approve again under Bankkoppelingen.

## Signing in
You sign in with your e-mail address and password, then with an 8-digit code that Saldo e-mails you (valid 10 minutes, works once). The device or browser is then trusted and stays signed in until you sign it out, change your password, or do not use it for 90 days. Every new device sends you the e-mail "Nieuw toestel aangemeld". Instellingen → Toestellen lists your devices.

## Saldo on your phone
Saldo is a web app you can install; it then opens like any other app, and push notifications need the installed app.
- **Android.** Open your Saldo address in Chrome, open the browser menu (⋮) and choose **Install app** (on some versions **Add to Home screen**).
- **iPhone.** Open it in Safari, tap **Share**, choose **Zet op beginscherm** and open Saldo from the home screen. Push on an iPhone needs iOS 16.4 or newer and the app opened from the home screen. The installed app is a new device for Saldo: you sign in once more and get the e-mail "Nieuw toestel aangemeld" about your own phone.

## Notifications
Saldo tells you by push on your phone and by e-mail when an account heads into its buffer or below zero, when a bank link is about to expire or stops, when someone joins or invites you and when a new device signs in. A missing contribution to a shared account and the week and month overviews stay off until you switch them on. **Meldingen** sets, per type, whether it comes by push and by e-mail, the quiet hours (22:00 to 07:00: a push waits) and how far ahead the planning warns (1, 3 or 6 months).
- **Push is per device.** Switch **Pushmeldingen** on for each phone or laptop and try **Stuur een testmelding**. It needs `public_url` with `https://`; without it the switch stays away.
- **E-mail is per person**, through the mail server of the add-on. The mail about a new device always goes out.
- A push names the account and the key amount. Whether a locked screen shows it is the phone's own setting (Android's lock-screen notifications, the iPhone's Show Previews).

## Savings and investments
The page **Vermogen** shows what you save and invest, together and per account, and how much it grew over 6 months, over 1 year or since the beginning. On a phone it is a tab like the others; everything that is no tab stands behind your profile, at the top right of every tab (**Profiel en beheer**). There, Onderdelen changes the order of the tabs. Savings and investments never count as available money in Planning.

**Growth is the value minus the money you put in yourself.** A deposit is not growth. When Saldo does not know where an amount came from, it counts it as your own money and says that the interest or growth is unknown.

Add an account under **Rekeningen → Rekening toevoegen → Handmatige rekening** and choose "Spaarrekening" or "Belegging". An investment is kept "Per ETF of aandeel" or by its "Totale waarde"; that choice cannot be changed later.

### A savings account
- **Updating it.** On the page of the account, "Saldo bijwerken" asks for the balance and for "Zelf gestort sinds …": how much of it you put in yourself, with a minus for a withdrawal. The rest is interest, and the form says so before you save ("Dat geeft € 36,00 rente.").
- **With its IBAN it follows your transfers.** Saldo recognises transfers between this account and your other accounts, adds them to the balance until your next update ("Geschat · 2 overschrijvingen sinds 2 okt") and fills them in as your own money. The interest it cannot see: type the balance now and then, also right after an update to 2.0 when the last balance you typed is old: it can jump. A transfer that your bank books after the day you typed is added too, so when the balance you typed already held it, it counts twice until you type the next one. Take it out of "Zelf gestort" then.
- **"rente onbekend"** means that nobody filled in what you put in, so the whole rise counts as your own money. That is also the case for balances you typed before 2.0. Tap the row under "Geschiedenis" and fill it in. The first balance always counts as your own money.

### A fund by its total value
For a pension fund, or anything Saldo finds no price for. Type its value today and what you put in until now ("Zelf ingelegd"), then use "Waarde bijwerken" whenever you get a new statement. Leave "Zelf ingelegd" empty when you do not know it: the growth is then "groei onbekend".

### ETFs and shares
Type each purchase and sale once (with an account at Saxo they can come in by themselves, see "Saxo" below): the ISIN, the date, the number of pieces, the price and the costs (with the stock-exchange tax). Saldo fetches the closing price every night and shows what every position is worth and earned since you bought it. Costs count as money you put in.

It works by ISIN and with prices in euro only. When Saldo says "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde.", add a second account with "Totale waarde" for it. Saldo does not know dividends paid out in cash or crypto, cannot read purchases from a file, and an investment cannot be shared.

**A free key.** The prices come from [EODHD](https://eodhd.com), with a key of your own:
1. Open Instellingen → Koersen, press "EODHD openen" and make a free account there.
2. Copy the key from your dashboard at EODHD, where it is called "API token".
3. Paste it under "Plak je sleutel" and press "Opslaan en testen". Saldo tests it first, stores it encrypted and never shows it again.

Everyone who uses Saldo needs their own key: the terms of EODHD forbid sharing one. A free key allows 20 calls a day. Every ETF or share takes one a night and adding a new one takes two, so a free key follows **up to 18 ETFs or shares**.

**When prices come.** Every night after 04:00 (Belgian time), if the add-on runs; otherwise as soon as it runs again. You see the closing price of the last trading day, never one of today. Instellingen → Koersen and the page of the investment say how it went:

| Message | What it means, and what to do |
|---|---|
| "Koersen opgehaald op …" | The last night went well. After a weekend or a holiday there is nothing newer, and that is no error. |
| "Je hebt geen sleutel voor koersen" | No new prices until you fill in a key. The prices you have stay. |
| "De koersdienst weigert je sleutel" | The key is wrong or no longer valid. Copy it again from your dashboard and use "Sleutel vervangen". |
| "Daglimiet bereikt" | The calls of the day are used up. The rest comes the next night, the oldest price first. |
| "De koersdienst was niet bereikbaar" | No connection. Saldo tries at most three times a night, then the next night again. |
| "Geen nieuwe koers sinds …" | More than six days without a new closing price, for whatever reason. The value rests on the last price known. |

**After a split** the price drops overnight and Saldo does not know why, so the value drops too until you add the new pieces. Press "Aankoop", choose the ETF, take the day of the split as the date, the **extra** pieces as the number (10 pieces that became 20: type 10), and 0 for the price and the costs. When you got fewer pieces instead, add a "Verkoop" of the pieces that went, also at 0. Neither counts as growth or loss.

**The profit in Saldo is not your taxable gain** (*de winst in Saldo is niet je belastbare meerwaarde*). The tax rules count it in their own way, so take the figures for a tax return from your bank or broker.

### Saxo
With an investment account at Saxo your purchases and sales come in by themselves, every night after 04:00. **Saldo can only read there: it never buys or sells anything.** You sign in on Saxo's own page, so Saldo never sees your password. Everyone links their own account, with an app of their own at Saxo: a key and a secret by which Saxo knows your Saldo.

**Before you start.** The app is free. You must be a client of Saxo itself, not through another firm, with money on the account. Saldo needs its `public_url` (see "Public access"), and a key for prices as above, because Saxo gives no prices. Do it without a VPN: Saxo may refuse one.

**Request the app at Saxo.** Saxo wants a round in its test environment (SIM) first. Its pages are in English and a button may have another name by now.
1. Make a free [test account](https://www.developer.saxo/accounts/sim/signup). Your normal sign-in does not work there.
2. Open [the page with your apps](https://www.developer.saxo/openapi/appmanagement) and make an app. Grant type: **Code**. Trading: **off**. Redirect URL: the address that stands in Saldo under Instellingen → Saxo, `<public_url>/instellingen/saxo/terug`, on one line and without a slash at the end.
3. On the same page open **Live Apps**, connect your real account and press **Request LIVE app**. Fill in the same. Trading off cannot be changed later, so this app can never place an order.
4. The page of the live app must say **NOT enabled for trading**. If it does not, do not use that app.

**Link it in Saldo.**
1. Open Instellingen → Saxo and paste the App Key and the App Secret of the **live** app; those of the test app are different and do not work. "Opslaan en testen" asks Saxo whether it knows them. Saldo stores them encrypted and never shows them again.
2. Press "Aanmelden bij Saxo" and sign in there. Back in Saldo your purchases and sales come in, the first time in at most a few minutes, on a new account "Saxo".
3. Open that account and press "Koers kiezen" once for each ETF or share. Saldo proposes a price where it can; compare the name and the exchange with Saxo. Otherwise type the ISIN. Until then it counts for what you paid, without growth; pieces from before what Saxo passes on can count for € 0 until you choose a price or type the amount.

**What comes in.** Purchases and sales of shares, ETFs and funds, for the amount in euro that Saxo booked: costs and stock-exchange tax are in it, also for a purchase in dollars. Did you pay costs apart? Tap the purchase and add them. Other trades and positions, such as options or pieces moved from another broker, stand under "Niet overgenomen", by name. Dividends and cash are not read. Saxo makes its list once a day, so a purchase can come a day later, and after a sale you can see a difference for a day.

| Message | What it means, and what to do |
|---|---|
| "Saxo telt 25 stuks, Saldo 10" | Saxo has another number of pieces, for instance after a split or when you moved pieces from another broker. Saldo changes nothing by itself: press "Verschil toevoegen" and say what it was. You can delete that line again. When you sold pieces that Saldo never saw you buy, the growth of that ETF stands still and says "deels onbekend" or "groei onbekend" until you do, with the day of that sale or one before it. |
| "Beginstand … geschat" | What Saxo passes on does not go back to your first purchase. Saldo puts the older pieces on one line with an estimate. Press "Betaald bedrag invullen" and type what you really paid; without it your growth since the beginning is an estimate too. |
| "Saxo vraagt om je opnieuw aan te melden" | The session ended. Nothing is lost: after signing in Saldo fetches what you missed. |
| "Saxo was niet bereikbaar" | Saldo tries again by itself. Saxo does maintenance at weekends. |
| "Dit is de sleutel van je testapp. …" | Copy the key and the secret of the live app instead. |
| "Saxo kent deze sleutel niet. …" | Copy the App Key again. For a live app that was approved: try again after the weekend. |

**Staying signed in.** A session at Saxo lasts about an hour and Saldo renews it every 10 minutes. When the add-on is off for longer, or Saxo cannot be reached for that long, you sign in again.

**A split from before what Saxo passes on** can make your own money and growth wrong without a message. Compare the pieces and the amount of each ETF with Saxo once, after linking.

**Stopping.** "Ontkoppelen" wipes your key, secret and session from Saldo; the account stays, and from then on you type new purchases yourself. Linking again goes on with the same account, and Saldo asks before it replaces what you typed. Deleting the account removes the link too. At Saxo you withdraw the access of the app in the trading platform: Account → Other → Application Access → Remove. Do that too when somebody else could have opened a backup of Saldo: with the session in a fresh one they can read, not trade, at Saxo.

### What leaves your network
Savings accounts and funds kept by their total value ask nothing of anyone. The rest goes over https, and only for someone who saved a key:
- **To EODHD** (`eodhd.com`): your key for prices, the ISIN, ticker or exchange code of each ETF or share, and your server's internet address. So EODHD can see which ones belong to your key. **Never** how many pieces you have, an amount, a date of purchase, an account or a name.
- **To Saxo** (`logonvalidation.net` and `gateway.saxobank.com`), when you link it: your App Key and App Secret, the session, the address of your Saldo, your client number at Saxo and the period Saldo asks about, and your server's internet address. A key that Saxo does not know is also tried in its test environment, without the secret. Nothing of what else is in Saldo: no other account, transaction or ETF.

Not checked yet: a whole night with a real key for prices, and the link with a real account at Saxo, on a real Home Assistant server.

## Export of your data
Instellingen → Gegevens downloads your own data: choose what to include (accounts and balances, transactions, categories, rules, recurring items, planned items, budgets, receivables) and a format. **CSV** is a zip with one file per kind of data, with `;` as separator, which opens correctly in a Belgian Excel; **JSON** is one file. It holds only the accounts you can see, with IBANs masked as in the app. The part "Rekeningen en saldi" also has the saldo history of manual accounts with what you put in yourself, and your positions, purchases and sales.

All numbers are whole, in the CSV too: an amount is in cents, a price per piece in hundredths of a cent (€ 104,25 is `1042500`) and a number of pieces in millionths (57,5 pieces is `57500000`).

It does not hold the closing prices, your sign-in data, your devices, push subscriptions, the Enable Banking key, the key for prices, your key, secret and session at Saxo, or the files you imported. Each export is written to Saldo's audit log (what was exported, never the content).

## AI category suggestions (optional)
Saldo can suggest a category for a counterparty it has not seen before: one with no rule and no earlier choices to learn from. A second add-on, **Home AI**, does the asking. Home AI is a separate add-on in a separate repository, `https://github.com/BertVanBaelen/home-ai`, not part of this one: it passes the question to the AI provider **you** choose (Gemini, OpenAI or any OpenAI-compatible server, also one on your own network). It is optional and **off by default**: while `ai_secret` is empty Saldo does not contact it and logs nothing about it. Saldo itself never holds an AI key or the address of a provider: it only knows a secret and the host name of Home AI, and it does not check what `ai_host` names, so type it with care: whatever host it names receives the secret and the masked questions.

**Who is responsible for what.** You, the installer, own the provider, the key and the model (all set in Home AI), the provider's terms, the list of clients in Home AI and the decision that masked text may leave your network. Saldo owns what it sends (see "How it works"), that nothing is applied without your tap, and that its log never holds the secret, the host or the text of a row. What Home AI promises (no text of a call on disk or in its log, a daily limit per client, no key in any answer) is in its own **Documentation** tab and in its contract, `docs/contract-v1.md` in the Home AI repository.

### Setting it up
Do these in this order.
1. **Add the second repository and install Home AI.** In Home Assistant, go to **Settings → Add-ons → Add-on store → ⋮ → Repositories**, add `https://github.com/BertVanBaelen/home-ai` and install **Home AI**.
2. **Choose a provider and a key in Home AI.** In its **Configuration** tab fill in `provider`, `api_key` and `model`. Read "What leaves your network" in its **Documentation** tab first: you choose the provider and accept its terms. Home AI is off until it has a provider, and it answers nobody until it has a client.
3. **Add a client entry for Saldo** to `clients` in Home AI: `name` (for example `saldo`), `secret` (a long random text of at least 16 characters, used for Saldo only) and `profile` `saldo-categorise`. Optionally set `daily_limit` there, the most questions Saldo may ask a day (default 300, 1 to 5000). The **Configuration** tab may show `clients` as rows or as a YAML editor (which one is not yet verified on a real server); both save the same list.
4. **Start Home AI and copy its host name.** Home Assistant applies options only when an add-on starts, so start it (restart it after every change). Home AI then shows its own host name in the header of its page (**Home AI** in the sidebar, next to "Adres van deze gateway") and in the line `clients reach this add-on at` in its **Log** tab. Copy it from there, as it is (see `ai_host` below).
5. **Enter it in Saldo, then restart Saldo.** In Saldo's options set `ai_secret` to the same secret as in step 3 and `ai_host` to the host name from step 4. The two secrets must be equal.
6. Open **Profiel en beheer**: the line "Categoriesuggesties" names the provider and says whether names and communications leave your network.

**`ai_host`** is required once `ai_secret` is set. Saldo uses what you type; it does not work the host name out for you. Home AI shows its host name once it has started (step 4): copy it from its page or its log, as it is. It must be a bare host name: **lower case only** (`a-z`, `0-9`, `-` and dots), **no `http://`, no port, no trailing dot**, no path, space or underscore. An IPv4 address also works. Home AI's port is fixed (8099) and Saldo adds it itself, so never type it. The host name depends on the repository Home AI was installed from, so it cannot be worked out by hand. That the name Home AI shows is the one other add-ons can reach has not yet been verified on a real Home Assistant server; if Saldo cannot reach Home AI, see "When something is wrong".

How it works:
- After each bank sync, a step asks about new counterparties: rows without a category booked in the last 90 days, newest first, asked in batches of at most 20, one question per counterparty and direction. Own-account transfers, rows without a counterparty name, counterparties Saldo can already guess from your earlier choices and counterparties you dismissed, or confirmed with a rule, before are left out. An answer is asked again after 30 days when Home AI had none, or when you change the provider or model.
- The answer shows under **Categorieën** as "Voorstel van AI", with "Nieuwe tegenpartij" and without a percentage. You confirm or dismiss it; **nothing is applied without your tap.** Confirming categorises the waiting rows of that counterparty in the same direction only (a refund stays when you confirm a purchase). Since 1.4.1 confirming makes no rule by itself: tick "Ook een regel maken voor …" on the card if you also want a rule for the counterparty, and note that such a rule does not look at whether money comes in or goes out. Without the rule, the suggestion comes back for a later transaction of that counterparty. The suggestion also shows on the uncategorised transaction itself, in the list and in its detail ("Voorstel van AI", with a button "Gebruik voorstel" that categorises that one transaction).
- **Ask it yourself (1.4.3).** Open an uncategorised transaction: when it has no AI suggestion, the detail says what AI did ("AI heeft dit nog niet bekeken.", "AI vond geen voorstel (22 dec).") with a button **Vraag AI**. When Saldo suggests a category itself, a small button **↻ AI** sits beside "Gebruik voorstel". Both ask Home AI about this counterparty now, also when the transaction is older than 90 days. The answer shows as "Voorstel van AI" and is applied only when you press "Gebruik voorstel". Saldo's own suggestion stays first everywhere else: the list, Suggesties and the next time you open the transaction, where a line says what AI chose ("AI stelde Wonen › Energie voor (22 dec)."). Each press is one question of the daily limit and sends the same as below.
- **Till receipts (1.4.4).** While you review a receipt (kassabon), the button **Vraag AI voor 7 regels** asks Home AI about the lines Saldo does not know, one question per line, and says beside it whether the text leaves your network. Nothing is asked without that tap. Each line then shows "Voorstel van AI: …" with "Gebruik voorstel", or "AI vond geen voorstel." with **↻ AI** to ask again; a line with a "gelijkaardig" category has ↻ AI too. A suggestion counts only after "Gebruik voorstel"; once you press "Toepassen", Saldo knows the line and needs no AI for it on a next receipt. Sent per line: its text and the shop name (only the words your bank gives for the payment too), never an amount, a discount, the date or the PDF. **A receipt can say more than a payment does**: a line of a pharmacy is about your health, and a shop can print a name (of who helped you) inside a line. A receipt in the name of a friend you paid back sends that name, because your bank gives it too. With a provider outside your network, do not tap the button on such a receipt. Every line counts for the daily limit (default 300).
- Sent per question about a transaction: the counterparty name and the communication (both at most 200 characters, with IBANs, structured communications, numbers of six or more digits, e-mail addresses and amounts masked), whether the money came in or went out, and the category names (as "Parent > Child") with their numeric ids. **Never** the amount, date, IBAN of either side, account, user, balance, note or receipt. Home AI does not mask: Saldo does it before anything leaves. Home AI passes on exactly this to your provider, together with its own fixed instruction and the `context` text you may have set for the Saldo client. The masking holds back more than strictly needed (a date or a house number with a postal code goes too), but **names of people cannot be masked**: a counterparty or a free text can hold one, and it leaves your network as written when the provider is not on your own network.
- The daily limit is Home AI's, set per client by you. When it is used up Saldo stops for the day, stores nothing for the questions it did not ask and goes on tomorrow, so a big backlog takes several days.
- Saldo works exactly as before when Home AI is missing, off or down. With `ai_secret` set but Home AI not reached, or the two secrets different, Profiel en beheer simply shows no "Categoriesuggesties" line and no error is shown in the app. The reason is in Saldo's own **Log** tab.

### When something is wrong
Look in Saldo's **Log** tab first. One warning is written per sync round, so run **Nu synchroniseren** (Bankkoppelingen) to get a fresh line.
- **At start: `ai_secret is set, but ai_host is missing or is not a host name in lower case`.** `ai_host` is empty or not a bare host name: capitals, `http://`, a port, a trailing dot, a space or an underscore. AI stays off and Saldo starts normally. Copy the host name from Home AI's page or log (see above), enter it as `ai_host` and restart Saldo.
- **`ai: add-on status unavailable` with `ai: add-on unreachable`.** Saldo does not reach Home AI: Home AI is stopped, or `ai_host` is not its host name. Start Home AI and compare `ai_host` with the host name on its page and in its log, character for character. If Home AI's **Log** tab shows no request at all while Saldo syncs, the name is wrong or does not resolve.
- **Home AI's page shows "onbekend" instead of a host name.** Home AI could not read its own host name, so there is nothing to copy. Follow step 6 of "Installation" in Home AI's own **Documentation** tab, which gives the pattern the name follows; enter the name you find as `ai_host` and restart Saldo.
- **`ai: add-on status unavailable` with `ai: add-on returned status 401`.** Home AI refuses the secret: `ai_secret` is not the `secret` of the Saldo entry in Home AI's `clients`, or that entry is missing. Make them equal and restart both add-ons. Home AI's page counts the failed sign-ins.
- **`ai: add-on status unavailable` with `ai: add-on speaks another contract version` or `ai: add-on answer unreadable`.** What answers on that host is not a Home AI that speaks contract v1 (the version this Saldo speaks): another add-on, or a Home AI that is too old or too new. Update whichever of the two is behind.
- **`ai: add-on status unavailable` with `ai: add-on timed out` or `returned status` and another number.** Home AI answers slowly or failed; its **Log** tab names the cause.
- **The line "Categoriesuggesties" shows but no suggestion appears.** There may be nothing to ask about (no uncategorised row of the last 90 days that qualifies), or Saldo asks after the next bank sync. Saldo writes one line `ai suggestions` per batch with counts (`units`, `stored`, `none`, `failed`) and, when it ended early, `stopped`: `daily limit` (Home AI's limit for the Saldo client is used up; raise `daily_limit` in Home AI and restart it, or wait for tomorrow) or `failures` (three questions in a row failed: Home AI's page and **Log** tab say why, for example a wrong provider key, which Home AI reports as `502`).
- **No warning in Saldo's log, but no "Categoriesuggesties" line either.** Home AI runs but reports itself as off because no `provider` is chosen: choose one in its **Configuration** tab and restart it.
- **Home AI stops right after it starts.** Its own **Log** tab says which option is wrong (for example a missing `api_key`, or a client name that is used twice).

Known limits: the host name Home AI shows and the **Configuration** tab's list of clients are not yet checked on a real Home Assistant server, and neither is a first real suggestion through a billed key (the real-server check is in the Home AI repository). A "no answer" is asked again after 30 days; there is no bundled local model (a `custom` provider on your own network keeps the text at home).

## Options
| Option | Meaning |
|---|---|
| `public_url` | The address you open Saldo on, for example `https://saldo.example.com`. Used in e-mails and for the bank redirect. |
| `log_level` | `debug`, `info` (default), `warn` or `error`. |
| `smtp_host` | The mail server, for example `smtp.example.com`. |
| `smtp_port` | Empty uses 587 for STARTTLS and 465 for TLS. |
| `smtp_security` | `starttls` (default) or `tls`. Saldo never sends mail unencrypted. |
| `smtp_user`, `smtp_password` | Your account at the mail server; often an app password. |
| `smtp_from` | The sender, for example `Saldo <saldo@example.com>`. Empty uses `smtp_user`. |
| `admin_recovery` | Off by default. When on, every start writes a link to choose a new password for the first admin to the log (valid 1 hour), with a warning. Use it only when you are locked out, and turn it off right after: anyone who can read the log can use the link. |
| `ai_secret` | Optional. The secret shared with the Home AI add-on: a long random text of at least 16 characters, equal to the `secret` of the Saldo entry in Home AI's `clients`. Empty (the default) keeps AI suggestions off and nothing is sent anywhere. Like every option it sits in `options.json`, so it is in your (encrypted) backups. Never written to the log. |
| `ai_host` | Required when `ai_secret` is set. The host name of the Home AI add-on, as its page and its start-up log line show it: lower case only (`a-z`, `0-9`, `-` and dots), no `http://`, no port (Saldo adds 8099 itself), no trailing dot. Empty or not a host name: AI stays off and the log says so once at start. |

## Backups and recovery
Home Assistant backs up Saldo with the add-on stopped (a cold backup), so the database is never copied mid-write. Everything Saldo keeps is in the add-on's `/data` folder, and so in that backup:
- `saldo.db`, the database;
- `secret.key`, the key that encrypts your bank credentials, everyone's key for prices and everyone's link with Saxo. It sits in the same backup as the database, so **encrypt your Home Assistant backups**: only an encrypted backup keeps both safe;
- `options.json`, the add-on options as Home Assistant wrote them;
- `backups/`, the last five copies of the database that Saldo made before an update changed it.

### Restore test
Do this once, on a test system (a second Home Assistant, a virtual machine or a spare device), never over your live Saldo. Home Assistant renames its backup screens between releases, so the steps say what to do, not where to tap.
1. Take an encrypted backup that includes Saldo.
2. On the test system, restore the Saldo add-on from the encrypted backup and start it.
3. It starts: the **Log** tab says Saldo is listening and shows no error.
4. You can sign in: the code arrives by e-mail.
5. Your rows show: Rekeningen and Transacties list your accounts and transactions.
6. The Enable Banking key is there: Instellingen → Enable Banking shows your app as set up, not "Nog niet ingesteld". The same for Instellingen → Koersen, when you use it. Instellingen → Saxo, when you use it, shows "Aangemeld" or "Meld je opnieuw aan", not "Nog niet ingesteld". A copy restored within the hour can go on with your session at Saxo, next to your own Saldo or in its place: remove it soon (step 8).
7. A sync runs: Bankkoppelingen → Nu synchroniseren finishes without an error.
8. Remove the test copy. It has your `public_url`, your mail settings and your bank link, so it can send e-mail and ask your bank for data.

### When something is lost
- **The key.** A database restored without `secret.key` cannot open the stored bank key: store the Enable Banking key again under Instellingen and re-authorise the link at Bankkoppelingen. The keys for prices cannot be opened either: everyone fills in their own again under Instellingen → Koersen. The same for Saxo: fill in the App Key and App Secret again under Instellingen → Saxo and sign in.
- **Lapsed consents.** A bank consent lasts up to 180 days. After a restore from an old backup or a long stop it may have ended: re-authorise under Bankkoppelingen. A bank only returns so much history; if Saldo was off for longer than that, fill the gap with the CSV import (Profiel en beheer → Importeren).
- **Locked out as the only admin.** See "Admin recovery" under "Public access".

## Updating
1. Read the entry of the new version in the **Changelog** tab: it says what changes for you and whether the update changes the database. An update that does always tells you to take a backup first (the release fails without that line).
2. Take a backup of Saldo (encrypted, see above); Home Assistant can do it as part of the update.
3. Update the add-on. On start Saldo first copies the database to `/data/backups` (the last five stay), then applies the database changes, each in its own transaction, so a failed one leaves nothing half done. The database only moves forward: to go back, restore the backup of step 2.

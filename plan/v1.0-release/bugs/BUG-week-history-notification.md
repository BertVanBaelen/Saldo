# BUG: Weekhistoriek-notificatie opent Android-PWA niet; verkeerd statusicoon

## Related planfiles

- [1.0-release](../README.md)
- [Web push](../../v0.9-notifications/02-web-push.md)
- [Week- en maandoverzichten](../../v0.9-notifications/03e-week-and-month-overview-notifications.md)

## Description

- Android, geïnstalleerde Saldo-PWA.
- Tik op weekoverzicht/historiek-notificatie: app komt niet naar voorgrond.
- Open app handmatig: bestemming staat wel open.
- Statusbalk toont generieke bel in plaats van Saldo-icoon.
- Verwacht: tik opent juiste overzicht op voorgrond; herkenbaar Saldo-statusicoon.
- Gebruiker/rol, browserversie en regressiedatum onbekend. Nog geen toestelreproductie.

## Root cause

- Keten gecontroleerd: `notify.overviewMessage` → `sendPush` → JSON `push.Payload` → `web/sw/sw.js` → `AppRoutes` → `OverzichtBon`. Week-/maand-URL en `scope=alles` kloppen. Geen routerfix nodig.
- `openTarget` negeert de `WindowClient` uit `clients.openWindow`. Daardoor ontbreekt expliciete `focus()` op het geopende/hergebruikte venster. Android Chrome kan hier de bestaande PWA hergebruiken ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Clients/openWindow)). Tests simuleren dat contract; vóór fix falen vier week-/maandgevallen plus wachten op focus.
- Badge bestaat en klopt: `badge-96.png`, 96×96, transparante witte Saldo-portemonnee; geen bel. De notificatie geeft alleen een netwerkpad door. Onbereikbare badge kan het standaardicoon verklaren; dat dit op het gemelde toestel gebeurde is nog niet bewezen.
- Alleen shellcache toevoegen is onvoldoende: Chromium laadt notificatiebeelden vanuit de workercontext ([NotificationResourcesLoader](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/notifications/notification_resources_loader.cc)); die heeft geen controlerende worker ([WebServiceWorkerFetchContextImpl](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/service_worker/web_service_worker_fetch_context_impl.cc), `GetControllerServiceWorkerMode`). Dus geen eigen fetch-handler voor de badge. Eerste cachevoorstel verworpen; bestaande badge bij build als data-URL opnemen. CSP laat `img-src data:` al toe.
- Bestaande 35 worker-tests slagen. Geen Android-toestel beschikbaar: native voorgrondgedrag en de gemelde bel blijven te hertesten.

## Fix

Geïmplementeerd; toestelbevestiging nog nodig:

- `openWindow`-resultaat expliciet focussen en afwachten binnen `waitUntil`; `null` blijft toegestaan.
- Bestaande badge-PNG als data-URL in de gebouwde worker opnemen, ook meenemen in buildhash. Geen netwerk nodig voor statusicoon; geen nieuw ontwerp of assets. Grote tone-iconen ongewijzigd.
- Bestaande vensterkeuze, navigatiefallback, same-origin-beperking, deeplinks en pushprivacy behouden.
- Worker-tests draaien nu de echte buildhook. Vier week-/maandgevallen, wachten op focus en de ingebouwde PNG getest. Zes regressiegevallen rood vóór hun fix, groen erna.
- Bestaande Go-test `TestOverviewPushAtDetailFull` uitgebreid: weekpush houdt exacte bestemming inclusief `scope=alles`. Backendproductiecode ongewijzigd.

### Gewijzigde bestanden

- `web/sw/sw.js`
- `web/sw-plugin.ts`
- `web/sw/sw.test.ts`
- `server/internal/notify/overview_test.go`
- `plan/v1.0-release/bugs/BUG-week-history-notification.md`
- `plan/v0.9-notifications/02-web-push.md` — alleen bugverwijzing.
- `plan/v0.9-notifications/03e-week-and-month-overview-notifications.md` — alleen bugverwijzing.

### Verificatie — 8 december 2026

- Vanuit `web`: `npm test -- sw/sw.test.ts src/lib/push.test.ts src/pages/OverzichtBon.test.tsx` — 153 geslaagd.
- Vanuit `web`: `npm test` — 70 bestanden, 1620 tests geslaagd.
- Vanuit `web`: `npm run build` en `npm run typecheck` — geslaagd. Vite meldt chunk >500 kB en plugintiming; niet aangepast.
- Gebouwde `dist/sw.js` uitgevoerd; badge-data-URL gedecodeerd: bytegelijk aan bestaande PNG, 96×96, alpha aanwezig.
- Vanuit `server`: `gofmt -d internal/notify/overview_test.go` — geen verschil.
- Vanuit `server`: `go test ./internal/notify -run 'TestOverview' -count=1` — geblokkeerd vóór tests: download `modernc.org/sqlite v1.64.0` via `proxy.golang.org` time-out. Offline controle met tijdelijke `GOPROXY=off` bevestigt ontbrekende module. Nieuwe Go-assert dus nog niet uitgevoerd.
- `git diff --check` — geen whitespacefouten; Git waarschuwt alleen over CRLF/LF in bestaand `sw-plugin.ts`.
- Bestaande graph gebruikt; versieverschil 0.9.108/0.9.112 niet aangepast. Geen branchwissel, commit, staging, push, PR, dependencies of releaseversies gewijzigd. Gelijktijdige README-/receiptplanwijzigingen van eigenaar ongemoeid.

### Android-hertest

Aanvulling bij verificatie, 8 december 2026: de ontbrekende Go-modules konden alsnog worden geladen via de bestaande Windows-proxy, uitsluitend ingesteld voor het Go-proces. `go test ./internal/planning ./internal/notify -run '^(TestBudgetFor|TestOverviewPushAtDetailFull)$' -count=1` slaagde; de nieuwe backendassert is daarmee uitgevoerd. Geen dependencyversie of globale proxyinstelling gewijzigd. De eerdere downloadblokkade hierboven is historisch, geen huidige blokkade.

- Nieuwe build uitrollen; geïnstalleerde PWA online openen zodat worker bijwerkt.
- Nieuwe testmelding: Saldo-portemonnee in statusbalk. Oude meldingen behouden hun oude beelden.
- Nieuwe week-/maandmelding aanklikken met app op achtergrond en na sluiten: juiste bon op voorgrond, juiste periode en scope.
- Nog fout? Exact toestel, Android-/browserversie, screenshot van bel en toestand app melden.
- Geen fysiek Android getest. Netwerkafhankelijkheid weggehaald; oorzaak van de bel op het gemelde toestel nog niet rechtstreeks bewezen.

## Status

retesting

# Security baseline (phase 0.2-5)

The check of analysis 7 before the first real bank link (analysis 9, risks 13 and 20). Reviewed on 5 November 2026 against branch `v0.2-finish` with phases 0.2-4 and 0.2-6 merged. The full review follows in 1.0-2.

Result per item: **ok** (checked, nothing to change), **fixed** (in this phase, commit `ab3d903` unless stated), **accepted** (with the reason), **1.0-2** (deferred to the full review), **user** (needs the user, see the checklist in `saldo/DOCS.md`).

## Access and privacy
| Item | Result |
|---|---|
| Every `/api` route needs a viewer, except health, login, verify, redeem and token lookup (`requireViewer`, `isPublic`) | ok; `TestOutsideDemoModeEverythingButHealthIs401` covers every route |
| Every financial query is scoped to the viewer through `account_access` or `user_id` (all of `ledger/` and `banklink/` read) | ok. Connections and Enable Banking settings by `user_id`; accounts, members, sync state, transactions, transfer detection and the uncategorised count by `account_access`; the sync runs only on connections listed for the viewer |
| Object-level checks on `{id}` routes: accounts, devices, connections answer 404 for someone else's object, the same as for a missing one | ok |
| Users and invitations are admin-only (403 for others); an admin sees every user by design | ok |
| Privacy sweep: user B calls every data endpoint of `docs/api.md`, also with user A's ids, and sees none of A's names, IBANs, amounts, counterparties, devices or transfers | fixed: `TestPrivacySweep` (next to the demo-based `TestPrivacyEndpoints`) |
| Linking an IBAN that another user already linked shows that it exists (masked) | accepted: only a holder can authorise the account at the bank (analysis 6.3) |
| Demo mode acts as Bert without signing in | accepted: environment variable only, not an add-on option, refused on a real database |

## Sign-in
| Item | Result |
|---|---|
| argon2id (64 MiB, t=2, p=2), at most two hashes at a time, constant-time compare | ok |
| No account enumeration: same answer and the same argon2 work for an unknown address, a wrong password and a user over the code limit; the code mail goes out in the background | ok |
| Code: 8 digits from `crypto/rand`, hashed together with the challenge, 10 minutes, 5 attempts, single use, newest code only; verify runs in one `BEGIN IMMEDIATE` transaction, so two verifies cannot both win | ok |
| Device, setup, invitation and reset tokens: 32 random bytes, stored as SHA-256, single use, re-checked inside the redeeming transaction | ok |
| Rate limits per IP, per address, per user (codes, wrong current password, bank links) | ok; in memory, a restart resets them (accepted) |
| Client IP: `CF-Connecting-IP` is believed from a loopback peer or one on the Supervisor's add-on network (`172.30.32.0/23`) only, not from every private address | fixed (1.0-2, D1): `trustedPeer`, `TestClientIP`. The subnet is hard-coded (an option if Saldo runs outside Home Assistant). Accepted: another add-on on that network can still fake the per-IP dimension of the rate limit, but the per-address and per-user limits still hold |
| Device cookie `Secure` behind Cloudflared, which reaches Saldo over plain http | fixed: `Secure` with an https `public_url`, or when a trusted peer says the edge was https (`X-Forwarded-Proto`, `CF-Visitor`); a public peer cannot claim it. `TestDeviceCookieSecureBehindProxy` |
| `HttpOnly`, `SameSite=Strict`, 90 days idle, password change and reset sign out the other devices | ok |
| Sign-in links in the request log (`/setup/…`, `/uitnodiging/…`, `/nieuw-wachtwoord/…`, `/api/auth/token/…`): anyone who can read the add-on log could use them | fixed: `logPath` leaves the token out. `TestTokensNotLogged` |
| Setup link and admin-recovery link written to the log on purpose | accepted (analysis 7); recovery is off by default and warns loudly |
| Mail log mode (`SALDO_MAIL_LOG`) writes codes to the log | accepted: development only, warned at start |

## Browser
| Item | Result |
|---|---|
| CSRF: `http.CrossOriginProtection` on every unsafe request (logout and the bank callback included), with the public URL as trusted origin; JSON content type required. Behind Cloudflared the Host header is the public host and browsers send `Sec-Fetch-Site`; the installed PWA is same-origin | ok; `TestCrossOriginPostIsRefused` |
| CSP: built `dist/index.html` loads only `/theme-init.js`, `/assets/*.js` and `.css`, fonts from `/assets`; no inline script, no other origin. Matches `default-src 'self'` | ok; `style-src 'unsafe-inline'` accepted (React style attributes) |
| Other headers: `nosniff`, `X-Frame-Options DENY`, `frame-ancestors 'none'`, `Referrer-Policy same-origin`, COOP, Permissions-Policy | ok |
| HSTS | fixed: `max-age=31536000` with an https `public_url`; `includeSubDomains` left out (other services on the domain). `TestHSTS` |
| Cache: API and `/healthz` `no-store`; `index.html`, `sw.js`, manifest `no-cache`; hashed assets immutable; the service worker never caches `/api` | ok |
| Public route `GET /mail/<file>` (0.9-1): the logo and two account icons of the e-mails, three static PNGs embedded in the binary and looked up by exact file name, no session and no data (mail clients fetch without cookies); everything else under `/mail/` is a `404`, never a listing, a file system path or the web app. `public, max-age=86400`, `nosniff` | ok; `TestMailImagesAreServedWithoutASession`, `TestMailImagesServeNothingElse`, privacy row `GET /mail/` |
| XSS sinks: no `dangerouslySetInnerHTML`, `innerHTML` or `eval` in the web app; mails use `html/template` | ok |
| Open redirect via `?terug=` | fixed (hardening): a backslash is refused, as browsers read it as a slash; React Router already refused to leave the origin. Test in `Inloggen.test.tsx` |
| Bank code and `state` travel in the URL of the return page, and in `?terug=` when the user returns signed out | accepted: the query is never logged, `Referrer-Policy same-origin`, the page clears its URL, the state works once, for that viewer only, for 15 minutes |

## Bank link
| Item | Result |
|---|---|
| `state`: 32 random bytes, kept hashed in memory, bound to viewer and connection, 15 minutes, spent by any attempt, compared in constant time, one generic answer | ok; `TestBankCallbackRejectsStates`. A restart loses pending consents (accepted) |
| Private key and session id sealed with AES-256-GCM, key file `0600` in a `0700` folder apart from the database; never returned, never logged; provider errors carry only a status and a code | ok; leak checks in `bank_test.go` |
| Lost `secret.key` (database restored without it) | fixed: linking asks to store the key again instead of answering 500; the sync marks the connection `credentials`. `TestBankLinkWithUnreadableKey` |
| Two users linking the same new IBAN at once | fixed (defensive): the insert is conflict-safe and yields the `exists` skip. `BEGIN IMMEDIATE` already serialised the two transactions, so the 500 was not reachable in practice. `TestConcurrentLinkSameIBAN` |
| SSRF: the outbound hosts are the fixed Enable Banking API, the configured SMTP server and (0.9-2) the push services. The bank redirect URL comes from `public_url` (demo mode: the request's host, sent only to the fake bank). A push endpoint is a URL the browser supplies, so it is checked when stored and again before every send: `https` only, port 443, host on the allowlist (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`, whole labels only), at most 2048 characters, no userinfo; the push client has its own transport (no proxy from the environment), its dialer refuses loopback, private, link-local, unspecified, CGNAT and NAT64 addresses after DNS resolution (no DNS rebinding), follows no redirects, gives up after 15 s and reads at most 4 KB of an answer. Demo mode and CI use the fake sender | ok; `internal/push/guard_test.go`, `web_test.go` |
| The detached 5-minute context of link and sync | ok: it starts only after a valid state (callback) or the 15-minute cooldown (sync); link is limited to 10 per user per hour |
| Logs: no full IBANs (only counts and connection ids), no amounts | ok |

## Web Push (0.9-2)
| Item | Result |
|---|---|
| VAPID key pair: made on first start (also in demo mode), kept in the database (`push_keys`, one row); the private key sealed with the secret box (AES-256-GCM, the `secret.key` file apart from the database), the public key plain (every browser gets it). Losing or replacing `secret.key` (or a pair that does not match itself) makes a new pair at the next start and deletes every subscription in the same transaction, since they were made with the old public key; the app re-subscribes when it is next opened (self-healing, 0.9-2 step 5) | ok; `TestLoadOrCreateKeys` |
| A subscription belongs to one device of one user (`device_id NOT NULL`, cascade on the device and the user). Signing out (one device, the others, logout, password change, password reset) deletes the subscriptions in the revoke's transaction; the 90-day idle limit is no revoke, so the hourly `push-prune` job removes subscriptions of idle, revoked or missing devices; a `404`/`410` from the push service deletes it | ok; `TestSignOutDeletesPushSubscriptions`, `TestSignedOutDeviceGetsNoPush`, `TestPasswordResetRemovesPush`, `TestDeleteAndPrune`, `TestMigration0018RebuildsPushSubscriptions` |
| Subscribe and test are bound to the session's device: no route takes a device or subscription id. An endpoint another user holds is re-bound by delete-then-insert (only that browser knows it; that user's pushes stop going there, the caller's pushes are encrypted to the caller's own keys). At most 10 subscriptions per user, at most 5 test pushes per user per hour | ok; privacy rows in `privacy_test.go`, `TestPushCap`, `TestPushSubscriptionAndTestPush` |
| Payload: end-to-end encrypted (RFC 8291), but shown on the lock screen; the test push is generic. What other pushes may say is decided by the lock-screen spike (0.9-2 step 8, `notify.Detail`) | open until the spike |

## saldo-ai (1.4)
The optional second add-on that suggests a category for a counterparty through a provider the installer picks (design: [superpowers/specs/2026-12-15-saldo-ai-addon-design.md](superpowers/specs/2026-12-15-saldo-ai-addon-design.md); behaviour: [architecture.md](architecture.md); installer's side: [`../saldo-ai/DOCS.md`](../saldo-ai/DOCS.md)). The installer owns the provider, key, model, URL and the provider's terms; the code owns what is sent, that it is off by default, the shared secret, the answer check, the logs, the cap and the status line.

| Item | Result |
|---|---|
| Saldo holds no provider key and no AI URL, and has no outbound AI traffic of its own: it knows a shared secret (`ai_secret`) and the add-on's hostname (`ai_host`, or derived from its own), both add-on options (no environment variable, no request value), and sends only to `http://<host>:8099`. Neither option is printed, logged or marshalled | ok; `TestLoadAIOptions`. The provider key and URL live only in the options of `saldo-ai`, which is **off until a provider is chosen**: a fresh install sends nothing anywhere |
| Shared secret: both add-ons use the same text of at least 16 characters (`password(16,)?` in the schema of both; the add-on checks it again at start and, once a provider is chosen, refuses to run with a shorter one; Saldo does not re-check `ai_secret`, the schema does). The add-on takes it as a bearer token on `GET /v1/status` and `POST /v1/classify`; both sides are hashed first and compared in constant time, so neither length nor content shows in the time; without a configured secret nobody gets in. `GET /healthz` answers `{"status":"ok"}` and nothing else | ok; `TestHandlerAuth`. The schema syntax `password(16,)?` is **to be confirmed on the real server** |
| Failed authentication on the add-on's port is not throttled (nothing is stored per caller) | accepted: the length of the secret is the mitigation (16 characters or more from a password generator, not a word) |
| Reach: the add-on's port 8099 is not published on the host (`ports: 8099/tcp: null`); it listens on Home Assistant's internal network, where every add-on can reach every port | accepted: any add-on on that network can reach the gateway, but it needs the secret (the same network as the accepted `CF-Connecting-IP` limit under Sign-in) |
| Saldo and the add-on speak plain http on that network, so the secret travels in clear there | accepted: the same boundary as Cloudflared reaching Saldo; the traffic never leaves the Home Assistant host's own network |
| What is sent to the provider, per question: the counterparty name as the bank gave it, the communication, the direction (`in` or `out`), the candidate category paths with their IDs. The text is masked **in Saldo before it leaves** (`ai.Mask`) and cut to 200 characters: IBANs, Belgian structured communications (`+++123/4567/89012+++` and the 12-digit forms), e-mail addresses, any run of 6 or more digits however it is grouped (spaces, dots, slashes, dashes) and amounts (`45,00`, `1.234,56`, `750,-`, `€ 45`, `45 EUR`) become `[…]`; control characters become spaces and invisible format characters are dropped. It over-masks on purpose (a date in digits, a house number with a postal code go too) | ok; `TestMask`, `TestMaskCounterparty`, `TestMaskCutsAtTwoHundredRunes`, `TestMaskHostileTextStaysText`, `TestMaskStaysFastOnHostileInput` (RE2: linear time, no text of a bank can slow it), `TestRunSendsOnlyMaskedText` |
| **Never sent:** the amount, the date, the IBAN of either side, the account, the user, the balance, a note, a receipt, any other row. A question holds one unit (counterparty and direction); the candidate list is the live categories of the type of that direction | ok; `TestRunSendsOnlyMaskedText`, `TestClassifySendsConstrainedRequest` |
| Names of people inside a counterparty or in free text cannot be masked reliably (a counterparty can be a person; a communication can hold a name or an address) | accepted: said plainly in the add-on's documentation, under "What leaves your network", which the installer goes through before choosing a provider. A server on the installer's own network (`custom`) keeps the text there |
| Provider: `gemini` and `openai` pin their https host (the `base_url` is ignored); `custom` takes any http(s) URL without credentials, query or fragment, and plain http only for a loopback or private address, a name without a dot or a `.local` name, else the add-on refuses to start (the key and the text would cross the internet in clear). No redirect is followed (add-on and Saldo), the add-on gives its provider 60 s and Saldo gives the add-on 70 s | ok; `TestPresets`, `TestClassifyFailures`, `TestHTTPFollowsNoRedirects`. What the provider keeps, reads or trains on is the installer's choice and is in the add-on's documentation |
| Bodies are capped: a question at most 64 KiB (unknown fields refused, one object only, at most 500 candidates of at most 200 characters, a unique positive ID each), a provider's answer and the add-on's answer at most 64 KiB; provider answers are parsed without refusing unknown fields (Gemini adds some) | ok; `TestClassifyValidation`, `TestClassifyAnswers`, `TestClassifyFailures` |
| The answer is checked twice: the add-on asks the provider for a JSON-schema enum of the candidate IDs as strings plus `"none"` and drops anything that is not exactly one of them; Saldo drops it again, so an ID that is no candidate of the unit (prose, an empty or huge body, a foreign ID) is never stored as a category. The model has no tools and the row text is data in one fixed prompt: a hostile communication can at most produce a wrong suggestion that waits for a tap. **Nothing is applied without a confirmation**; confirming categorises only the open rows of that direction and makes the viewer's rule | ok; `TestClassifyAnswers`, `TestRunDropsForeignID`, `TestClassifyHostileText`, `TestAIConfirmOnlyTouchesItsDirection` |
| Caps: the add-on's daily cap (default 300, 1 to 5000, a counter of date and count in `/data/limit.json` that survives a restart; at the cap it answers `429 daily_limit`, never `null`, and Saldo ends the step and stores nothing for the units not asked); Saldo asks in batches of at most 20 units, three failed calls in a row end the step, and a "no answer" is asked again after 30 days | ok; `TestLimiter`, `TestClassifyDailyLimit`, `TestRunDailyLimit`, `TestRunStopsAfterThreeFailuresInARow` |
| Logs and errors never hold a key, the secret, a host or the text of a row: the add-on logs its start line (provider, model), then the path, the status and a candidate count; Saldo logs counts; every error is a fixed phrase or a status number (a provider may echo what it was sent) | ok; `TestConfigStringHidesSecrets`, `TestRunStatusErrorIsAFixedPhrase` |
| The add-on has no database and no access to Saldo's data, knows no user and keeps nothing but the daily counter | ok |
| Who sees an answer: `ai_suggestions` (migration 0030) is keyed by counterparty and direction and has no user or account column; an answer reaches only the viewer's own open rows on accounts they may **edit**, so Partner sees nothing of Bert's counterparties and a read-only member sees nothing at all. AI items are never part of the history backfill | ok; `TestAISuggestionIsPerViewer`, `TestAIItemsNotInBackfill`, `TestMigration0030AddsAISuggestions` |
| `GET /api/ai/status` (every signed-in user; `{enabled, provider, model, leavesNetwork, ready}`, nothing personal; 3 s wait; no add-on, a failing, slow or refusing one answers `{"enabled": false}`) | ok; `TestAIStatus`, a privacy row. A failing add-on is not an error screen: the status line is the only thing that notices |
| Real server: the derived hostname (`<hash>-saldo-ai`), the schema `password(16,)?` on both add-ons, and one real suggestion through a billed Gemini or OpenAI key | **open** until the owner has done the real-server check of [plan/v1.4-saldo-ai](../plan/v1.4-saldo-ai/README.md); `saldo-ai` stays `0.1.0-dev` until then |

## Server and operation
| Item | Result |
|---|---|
| Request bodies at most 64 KiB, unknown fields refused; provider answers read up to 32 MiB | ok |
| Timeouts: `ReadHeaderTimeout` 10 s, `ReadTimeout` 30 s, `WriteTimeout` 60 s (bank calls extend their own), `IdleTimeout` 120 s; SMTP 30 s; Enable Banking 60 s | ok |
| SMTP: STARTTLS or TLS only, certificate checked (`ServerName`, TLS 1.2+); subjects Q-encoded, addresses parsed, names without control characters | ok |
| Dockerfile: multi-stage, static binary, `ca-certificates` and `tzdata` only, healthcheck | ok. Runs as root: accepted for a Home Assistant add-on (`/data` is root-owned, the Supervisor sandboxes the container); 1.0-2. The `node`, `golang` and `alpine` base images are pinned by digest (the multi-arch index; Dependabot's `docker` ecosystem keeps them current) |
| CI: actions pinned by commit, `persist-credentials: false`, read-only token, gitleaks on the full history | ok. The gitleaks download is checked against its published sha256, pinned in `ci.yml` |
| `govulncheck ./...` | fixed: 14 standard-library findings in Go 1.27.0 (`net/http`, `html/template`, `crypto/tls`, `crypto/x509`, ...); `go.mod` now asks for toolchain 1.27.3, then 0 findings |
| `npm audit --audit-level=high` | ok: 0 vulnerabilities on 3 Dec 2026. This is the blocking CI check, for every dependency: what ships (React, the router, the fonts) and the build and test tools |
| UI libraries of the Planning screens (0.8-5a): `react-aria-components` 1.22 and `@internationalized/date` (Apache-2.0, shipped), `tailwindcss` 4.3 + `@tailwindcss/vite` + `@react-aria/optimize-locales-plugin` (build only); components copied from Untitled UI React and Kokonut UI (MIT), see [third-party-ui.md](third-party-ui.md) | ok: `npm audit --omit=dev` 0 vulnerabilities on 18 Nov 2026 (the build-only locales plugin joins the known `picomatch` chain below through `unplugin`); CSP unchanged (React Aria positions popovers with inline `style` attributes, covered by `style-src 'unsafe-inline'`; no inline script) |
| Receipts (1.2): the upload is checked (editor, booked expense, no receipt yet) before its body is read, is capped at 10 MB and must start with `%PDF-`; stored under a random name (`<state dir>/receipts`, 0700/0600, never the uploaded name); read by `pdftotext` through an argument list (no shell) with a 20 s timeout, 10 pages, 1 MiB of output and one document at a time; served with `Cache-Control: no-store` through the transaction's own access check; logs name a file key, never text | ok: `TestReceiptFlow` and a privacy row per route. Accepted: a hostile PDF is parsed by Poppler as root inside the add-on (as the rest of Saldo); the upload limit is per user, 40 an hour |
| Receipt match and share (1.2): `POST /api/receipts/match` reads a PDF **without keeping it** (a temporary file in the receipt folder, removed before the answer is written) and lists only booked, receipt-free expenses of **accounts the viewer may edit** with exactly the ticket's amount, so it says nothing about another user's data (not even a count); it shares the upload limit of 40 an hour. On Android the service worker keeps a shared PDF in its own Cache API entry (`saldo-share`) only until the Kassabon page takes it out and deletes it (the next share replaces it); the worker never sends it to the network and no route serves it | ok: `TestReceiptMatch` (a mutation of the permission check fails it), a privacy row (Partner uploading Bert's exact total gets `[]`), `sw/sw.test.ts`. Accepted: a share that is never opened leaves its PDF in the browser's cache of that device until the next share or until the site data is cleared |
| Audit log has no screen yet | 1.0-2 (planned with Instellingen) |

## Known advisories in build and test tools
**Resolved on 3 Dec 2026.** The one advisory of this kind, `picomatch` ReDoS (GHSA-fc5q-39xc-vjpf, CVSS 7.5, availability only; found 17 Nov 2026 while releasing 0.6.0, reached through `vite`, `vitest`, `tinyglobby` and `fdir`), is patched: `package-lock.json` has `picomatch` 4.0.7 and the full `npm audit` is clean.
- **It never shipped.** `picomatch` is installed only in the `web` stage of the Dockerfile (`node:26-alpine`) while `npm run build` runs on the build machine. The final image is `alpine:3` with the Go binary and `web/dist` only: no Node.js, no `node_modules`.
- **How CI treats it now.** The one blocking step is the full `npm audit --audit-level=high` (every dependency, the build and test tools included); the warn-only step is gone. A new high advisory anywhere stops the release until it is patched or accepted here with a reason.

## Needs the user
1. Cloudflared route to the add-on and `public_url` set to the https address (`saldo/DOCS.md`, "Public access").
2. Home Assistant backups encrypted, and a restore test of the empty add-on from such a backup.
3. On the real domain: the cookie is `Secure`, `Strict-Transport-Security` is sent, an external TLS and headers check passes, plain http redirects to https.
4. The redirect URL `<public_url>/bankkoppelingen/terug` registered in the Enable Banking application.
5. SMTP through an account with its own two-step sign-in (risk 6).

## Go / no-go for the first real bank link
**Go**, once these are closed:
- the fixes of this phase are merged and running on the add-on (a build from Go 1.27.3 or later);
- items 1 to 4 of "Needs the user" are done and checked on the real domain.

Nothing found in this review blocks real data after that. The items marked 1.0-2 do not expose data in the household setup Saldo targets; they wait for the full review before 1.0.

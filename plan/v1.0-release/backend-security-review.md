# Backend security review

_Read-only penetration test completed 30 November 2026 against `main` at `3d5e857`, filed for the 1.0 release._

## Executive result

**No confirmed security vulnerability was found.**

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| — | — | — | — | No confirmed Critical, High, Medium or Low vulnerability | — |

The items in the defense-in-depth section are deployment, operational or hardening concerns. They do not currently provide a demonstrated attacker-controlled exploitation path.

No source files were changed during the review.

## Scope

The review covered the Go backend, HTTP/API routing, authentication, sessions, authorization, privacy scoping, SQLite access, input validation, CSV import, bank integration, Web Push, SMTP, security middleware, static serving, deployment configuration and the relevant frontend boundaries.

### Public attack surface

- `GET /api/health` and `/healthz`
- sign-in and verification under `/api/auth`
- one-time setup, invitation and password-reset token routes
- public application/static assets
- the three fixed mail images under `/mail/`
- the web-app fallback

The route allowlist and authentication middleware are in `server/internal/server/middleware.go`. The complete route graph and middleware composition are in `server/internal/server/server.go`.

### Authenticated attack surface

- profile, password, preferences and trusted devices
- admin-only user and invitation management
- accounts, members, invitations, contributions and sharing
- transactions, splits, categories, rules and suggestions
- imports, mappings and undo
- reports, receipts, planning and forecasting
- bank credentials, consent callbacks, connections and synchronization
- notifications and push subscriptions

There is no inbound webhook endpoint. Web Push is outbound. There is no production file-download/export endpoint yet; reports and receipts are JSON/API responses, and CSV is currently an input format.

## Confirmed findings

### Authentication and sessions

No bypass, fixation, token reuse or practical session theft path was identified.

- Passwords use Argon2id with bounded parallel hashing (`server/internal/auth/password.go`).
- Login challenges and device tokens use random data and SHA-256 token storage.
- Login codes are challenge-bound, time-limited, attempt-limited and single-use (`server/internal/auth/login.go`).
- Setup, invitation and password-reset tokens are revalidated and spent in the same database transaction (`server/internal/auth/tokens.go`).
- Session lookup checks token hash, revocation and the 90-day idle window (`server/internal/auth/devices.go`).
- Password changes, resets and device revocation also remove related push subscriptions.
- Device cookies are `HttpOnly`, `SameSite=Strict`, limited to 90 days and `Secure` when Saldo detects the intended HTTPS deployment (`server/internal/server/signin.go`).

The tests cover unknown-user parity, one-time codes, revoked/expired sessions and cross-user device operations.

### Authorization and privacy

No cross-user privacy failure or IDOR was reproduced.

Financial reads and writes are scoped through `account_access`, the viewer's user ID, or a viewer-derived account list. Notable examples:

- account permission resolution: `server/internal/ledger/manage.go`
- transaction visibility and transfer detection: `server/internal/ledger/transactions.go`
- transaction writes: `server/internal/ledger/categorise.go`
- import and undo: `server/internal/ledger/imports.go` and `server/internal/ledger/undo.go`
- reports: `server/internal/ledger/reports.go`
- planning: `server/internal/ledger/planning.go`
- admin-only operations: `server/internal/server/account.go`

The server's privacy suite contains a route-by-route inventory, checks that each registered route has a privacy rule, and uses cross-user sentinel names, IBANs, amounts, notes, transactions, devices and balances. No endpoint returned another viewer's sentinel data.

### CSRF and browser protection

No practical CSRF path was identified.

- Go `CrossOriginProtection` wraps all routes, including logout, bank callback and multipart imports.
- The public URL is the additional trusted origin.
- JSON mutation endpoints require `application/json`, preventing a normal cross-origin form POST from matching the API.
- The app emits no permissive CORS policy.
- The device cookie uses `SameSite=Strict`.

Focused tests reject cross-origin sign-in and authenticated mutations.

### SQL injection and dynamic queries

No attacker-controlled SQL fragment was found.

User values are passed as parameters. Dynamic query construction is limited to fixed fragments, controlled constants and integer ID lists derived from database/account authorization. SQLite `LIKE` search text is escaped before binding in `server/internal/ledger/transactions.go`.

### Import and upload handling

No upload path to arbitrary file write, path traversal or unsafe parser sink was identified.

Controls include:

- a 20 MiB upload limit;
- a 100,000-row limit;
- request/body limits;
- a single permitted file field;
- unknown-field rejection;
- stripped/control-safe filename metadata;
- account visibility and edit checks;
- transactional import/undo.

The multipart handling is in `server/internal/server/imports.go`; parsing limits are in `server/internal/importers/importers.go`; authorization and atomic storage are in `server/internal/ledger/imports.go`.

Uploads are not written to the filesystem. They are parsed in memory and represented by database rows.

### Bank integration

No SSRF or open-redirect path through the bank provider configuration was identified.

- The Enable Banking API host and HTTPS scheme are fixed.
- The frontend cannot configure an arbitrary API host.
- The bank consent state is random, hashed, viewer-bound, connection-bound, one-use and valid for 15 minutes.
- Credentials and provider session IDs are sealed with AES-256-GCM.
- The secret key file is created with restrictive permissions.

The relevant code is under `server/internal/bank/enablebanking`, `server/internal/banklink` and `server/internal/secrets`.

### Web Push SSRF protection

No SSRF or DNS-rebinding bypass was found.

Push endpoints are supplied by the browser and therefore receive strong validation:

- HTTPS only;
- port 443 only;
- known push-service hosts only;
- no user info or fragments;
- endpoint length and key validation;
- loopback, private, link-local, unspecified, CGNAT and NAT64 destination rejection after DNS resolution;
- no environment proxy;
- redirects disabled;
- TLS 1.2 minimum;
- 15-second timeout;
- bounded response body.

The guard and dedicated transport are in `server/internal/push/guard.go` and `server/internal/push/web.go`. Tests include host tricks, port changes and private/IPv6/NAT64 destinations.

### Security headers, mail and XSS

No confirmed XSS sink or header bypass was identified.

- CSP, frame denial, COOP, `nosniff`, referrer policy, HSTS and permissions policy are applied centrally.
- Mail HTML is rendered with `html/template`.
- SMTP requires TLS/STARTTLS and verifies the server certificate.
- The service worker never caches `/api` or `/healthz`.
- Notification click targets are restricted to this Saldo origin.
- The reviewed React code has no `dangerouslySetInnerHTML`, `eval` or equivalent raw HTML rendering.

`json.Encoder.SetEscapeHTML(false)` is used for JSON responses. The response content type remains `application/json`; it is not itself a browser XSS sink in the reviewed application.

## Defense-in-depth observations

These are recommended improvements, not exploitable vulnerabilities under the intended deployment.

### D1 — Trusted forwarding headers are accepted from every private peer

**Severity if misconfigured: 🟡 MEDIUM**

`server/internal/server/signin.go` accepts forwarding headers from private and loopback peers:

- `CF-Connecting-IP`
- `X-Forwarded-Proto`
- `CF-Visitor`

An attacker already on the Home Assistant/private network could spoof a source IP and evade the per-IP dimension of the in-memory rate limiter. Email/user limits still apply, and this does not bypass authentication.

**Recommendation**

Trust only the configured Cloudflared/proxy address or a narrowly controlled tunnel network. Prefer an exact allowlist over the full RFC1918 range.

### D2 — TLS and cookie security depend on the intended proxy topology

**Severity if misdeployed: 🟡 MEDIUM**

The Go server listens with plain HTTP and expects an HTTPS reverse proxy. The Home Assistant add-on does not directly publish its backend port, so this matches the intended topology.

If port 8080 is exposed directly or `public_url` is configured with HTTP, transport confidentiality and the cookie's `Secure` guarantee are lost.

**Recommendation**

Deploy only behind trusted HTTPS termination. Verify the public port is not reachable directly and confirm `public_url` exactly matches the external HTTPS origin.

### D3 — Explicit development and recovery modes put sensitive values in logs

**Severity when enabled in production: 🟡 MEDIUM**

- setup/admin recovery links are intentionally logged in the explicit recovery flow;
- `SALDO_MAIL_LOG=1` logs mail and sign-in codes;
- demo mode bypasses sign-in.

These modes are warned, opt-in and demo mode refuses an existing real database. They remain operationally sensitive.

**Recommendation**

Keep `SALDO_MAIL_LOG` off in production, disable `admin_recovery` immediately after use and treat add-on logs as authentication-sensitive.

### D4 — Rate-limit state is in memory

**Severity: ⚪ LOW**

Login IP/email, password, bank link and test-push limits reset after a process restart.

Randomness, expiring single-use login codes and per-token constraints still limit abuse, so this is hardening rather than an authentication bypass.

**Recommendation**

Persist or synchronize only the limits that must survive restarts and replicas. This is most relevant if Saldo is placed behind multiple independently restarting instances.

### D5 — Build and container supply chain can be tightened

**Severity: ⚪ LOW**

- Docker stages use mutable official image tags.
- The runtime runs as root, accepted for the Home Assistant add-on model.
- GitHub Actions are commit-pinned.
- The downloaded gitleaks release is version-pinned but not checksum-verified.

No dependency or build artifact showed a confirmed compromise.

**Recommendation**

Digest-pin container images, verify the gitleaks download checksum and evaluate a non-root add-on runtime if Home Assistant permissions allow it.

### D6 — Categories are deliberately shared between users

**Severity: ⚪ LOW**

Any authenticated user can create, edit or remove categories in the shared category tree. This can affect other users' categorization but is an explicit documented product decision, not an authorization defect.

**Since 0.9.2 the effect is wider (0.9.2-6, -7, -9):** delete deletes **every user's** rules, budgets and suggestions of the category (private user rules and budgets on accounts the actor cannot see included), archive pauses them for everyone, and a merge moves every user's rules and adds budgets on every account. No response counts these rows and the dialogs say "ook regels en budgetten van anderen" without numbers; a merge or delete sends every other user an in-app notice with names only (the actor's name only to someone who shares an account with them, else "Iemand"), archive sends none. Review these effects together with the recommendation below.

**Recommendation**

Revisit only if future deployments should separate category administration or require per-user category trees.

## Investigated false leads

### Login return path and external redirects

The login helper rejects external `terug=` destinations. A local URL-parser probe considered tab, newline and backslash normalization cases. React Router's navigation guard continued to reject external navigation, so no open redirect was reproduced.

### Full IBANs in local storage

Full IBANs can exist in provider data and the local database where the connected account requires them. The API masks user-facing IBANs, and the cross-user privacy suite verifies that full IBANs are not emitted to another viewer.

### Requests without browser `Origin`

The CSRF middleware intentionally permits non-browser requests without a browser origin assertion. This is compatible with the API's JSON content-type requirement and `SameSite=Strict` session cookie. No practical browser CSRF path was reproduced.

### Bank authorization redirect

The browser redirect destination comes from the fixed HTTPS Enable Banking integration. It is not an arbitrary operator- or request-controlled host.

### Web Push endpoint rebinding

Changing where a stored subscription sends requires the browser endpoint and valid replacement encryption material. The endpoint behaves as a capability, while currently emitted notification text remains generic.

## Safe local tests

Only local fixtures and fake bank/push providers were used. No real bank, SMTP, Cloudflare or push credentials were contacted.

```text
go test ./...
```

Full Go suite passed.

```text
go vet ./...
```

No findings.

```text
go test ./internal/server \
  -run 'Test(Privacy|CrossOrigin|DeviceCookie|Bank|Import|Push|OutsideDemo|EveryRoute|Sessions)' \
  -count=1
```

Selected security/privacy suite passed.

```text
npm test -- --run \
  src/pages/Inloggen.test.tsx \
  src/lib/api.test.ts \
  src/pages/Bankkoppelingen.test.tsx
```

65 frontend boundary tests passed.

```text
go mod verify
```

All modules verified.

```text
npm audit --omit=dev --audit-level=high --offline
```

No shipped-dependency vulnerabilities were reported.

Go race tests could not run because the available Windows environment has no GCC/C compiler required by `-race`.

## Deployment verification checklist

- [ ] Deploy only behind trusted HTTPS termination.
- [ ] Keep `public_url` exactly equal to the external HTTPS origin.
- [ ] Confirm the Saldo port is not directly published to an untrusted network.
- [ ] Allow forwarding-header injection only from the intended Cloudflared/proxy peer.
- [ ] Keep `SALDO_MAIL_LOG` disabled.
- [ ] Keep `admin_recovery` disabled outside active recovery.
- [ ] Encrypt Home Assistant backups and restore-test both the database and secret key.
- [ ] Confirm new-device and password-reset notifications reach the intended user.
- [ ] Test TLS, HSTS and the externally visible security headers on the real domain.
- [ ] Run current `govulncheck` and dependency advisory checks in connected CI/release infrastructure.
- [ ] Consider image digest pinning, CI download checksums and a non-root runtime.
- [ ] Re-run the privacy sentinel suite whenever routes or account-sharing behavior changes.

## Limitations

- No live Enable Banking account, SMTP server, Cloudflare tunnel or push service was contacted.
- No real financial credentials, SMTP credentials or production cookies were used.
- Browser TLS and proxy behavior were not assessed against a deployed public instance.
- Home Assistant Supervisor networking and container sandbox behavior were reviewed from configuration rather than exercised live.
- Race-enabled Go tests could not run without a C compiler.
- A fully current offline Go vulnerability enumeration was unavailable; module verification, `go vet`, the complete local suite and CI configuration were reviewed.
- No upstream answer, patch or implementation source was used.

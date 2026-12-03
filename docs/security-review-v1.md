# Security review for 1.0 (phase 1.0-2)

Written 3 Dec 2026 against branch `v1.0-release`, on top of the baseline of 0.2-5 ([security-baseline.md](security-baseline.md)). Result per finding: **fixed**, **accepted** (with the reason) or **open** (needs you).

## Inputs
- The backend penetration test of 30 Nov 2026 at `3d5e857` ([plan/v1.0-release/backend-security-review.md](../plan/v1.0-release/backend-security-review.md)): no confirmed vulnerability, six defense-in-depth notes (D1 to D6).
- The baseline rows marked 1.0-2.
- What 1.0 adds: the export route, the proxy-trust change, pinned images and checksums, and the web changes (shared sheet and form components, a client cache, toasts, a tab-state memory).

## Checks run for this review
| Check | Result |
|---|---|
| `gofmt -l`, `go vet ./...` | clean |
| `go test ./...` (CI's plain run, speed tests skipped) | all 22 packages pass, the privacy suite with its new `GET /api/export` row and `TestExportIsPerViewer` included |
| web `tsc`, `vitest run`, `npm run build` | clean; 1606 tests pass (one test of the old suite waited too short for the new `AsyncButton` and was fixed); startup JavaScript unchanged against 0.9.2 (about 296 kB gzipped, 298 kB before) |
| `npm audit --audit-level=high`, all dependencies | 0 vulnerabilities (`picomatch` is patched at 4.0.7) |
| Raw HTML and `eval` sinks in `web/src` | none (`dangerouslySetInnerHTML`, `innerHTML`, `insertAdjacentHTML`, `eval`, `new Function`) |
| Personal data in tracked files | IBAN-shaped strings are the registry's example IBANs and zero-padded inventions; the e-mail addresses are `example` and invented ones |
| `govulncheck`, the gitleaks scan of the full history, the race run | **not run here**: they run in CI on every push (no gcc and no connected CI on this machine, nothing is pushed yet). The first CI run on this branch has to be green. |

## Findings of the penetration test
| # | Finding | Result | Why, and where |
|---|---|---|---|
| D1 | Forwarding headers (`CF-Connecting-IP`, `X-Forwarded-Proto`, `CF-Visitor`) believed from every private peer | **fixed** | `trustedPeer` in `server/internal/server/signin.go` believes loopback and the Supervisor's add-on network `172.30.32.0/23` only; the table tests follow. Residual, accepted: another add-on on that network could still fake the per-IP rate-limit key; the per-address and per-user limits still hold and nothing is bypassed. The subnet is hard-coded (`shortcut:` comment): outside Home Assistant it would need an option. |
| D2 | TLS and the `Secure` cookie depend on the proxy topology | **fixed** (hardened) and documented | The startup warning for a `public_url` that is not https now also says the cookie is then not `Secure`. A container cannot check its own exposure, so the deployment checklist in `saldo/DOCS.md` (HTTPS only, `public_url` exact, port not published, external TLS and header check) is the control. |
| D3 | Recovery and development modes put sensitive values in the log | **accepted** | `admin_recovery` is off by default and warns at every start; `SALDO_MAIL_LOG` is an environment variable, not an add-on option; demo mode is environment only and refuses a real database. The checklist says to turn recovery off right after use and to treat the log as sensitive. |
| D4 | Rate-limit state is in memory | **accepted** | One instance; the state resets only when the process restarts, which a remote attacker cannot cause. Login codes are 8 digits, bound to their challenge, valid 10 minutes, single use and limited to 5 attempts; the per-address and per-user limits apply on top. Persisting would add a table for no remote gain. |
| D5 | Mutable image tags, a gitleaks download without a checksum, a root runtime | **fixed**, except the root runtime (**accepted**) | `Dockerfile` pins `node`, `golang` and `alpine` by their multi-arch index digest and Dependabot's docker ecosystem keeps them current; the gitleaks download is checked against its published sha256 in `ci.yml`; Actions were already pinned by commit. Root: a Home Assistant add-on runs as root under the Supervisor's sandbox, `/data` is root-owned and no host port is published. The digests were fetched and verified by hashing the served indexes, but no image has been built with them yet: the first CI image build confirms them. |
| D6 | Categories are shared between users | **accepted** | A product decision for one household of two (analysis 11). Since 0.9.2: delete removes every user's rules, budgets and suggestions on the category, archive pauses them for everyone, merge moves rules and adds budgets. The dialogs say so ("ook regels en budgetten van anderen") without numbers; merge and delete send the others an in-app notice with names only (the actor's name only to someone who shares an account with them, else "Iemand"); archive sends none. Revisit before Saldo hosts more than one household. |

## Baseline rows that waited for this review
| Row | Result |
|---|---|
| `alpine:3` not pinned; the gitleaks download without a checksum | **fixed** (D5) |
| Runs as root | **accepted** (D5) |
| Full `npm audit` only warns | **fixed**: one blocking step; the advisory is patched |
| The audit log has no screen | **accepted**: the log records sign-in events, devices, account, category and import events and now every export (format and part names, never content). It has no screen and no API; only someone with the database can read it. Revisit if a household wants to read its log. |
| `0010_category_tint.sql`: "table rebuild in 1.0-3" | **accepted**: the migration runner applies each migration in a transaction with foreign keys on, so `DROP TABLE categories` would cascade-delete rules, splits, budgets and mappings. The `tint` column stays; the comments say so. |

## New in 1.0, reviewed
- **Export (`GET /api/export`).** Every part is read through the store method behind its list endpoint, so scoping and IBAN masking are the existing ones and nothing is scoped again. `format` and `parts` are allowlisted (400 otherwise) and nothing from the request reaches a file name or a path. The response is an attachment with `no-store` (the central header middleware). The audit line carries format and part names only. CSV cells that start with `=`, `+`, `-` or `@` (or tab or CR) get a leading `'` so Excel never runs a counterparty or a note as a formula; numbers are never touched. The privacy suite covers it: the other user's sentinels are absent in both formats, a user without accounts gets valid header-only files. It is a `GET` whose only side effect is an audit line; the cookie is `SameSite=Strict`, so a cross-site navigation carries no session and no CSRF path exists. Accepted: a stolen session can export in one go what it could read screen by screen, now with an audit line; the export is built in memory (`shortcut:` comment), fine for household volumes.
- **Client cache (`useAsync` with a key).** A module-level map in the page's memory, never in storage; the service worker still never caches `/api`. Keys carry the scope, an answer is stored under the key of its own request, and `AppProvider` clears the map when the user changes or the app unmounts (sign-out).
- **Web changes in general.** No new route, no new dependency, no new outbound host, no raw HTML; the FB-06 drawing is copied into the repository (public MIT source, recorded in `third-party-ui.md`), nothing loads at run time, so the CSP is unchanged.
- **Release workflow.** The new backup rule only reads the changelog and the git history; permissions and secrets are unchanged.

## Not reviewed
Anything live: TLS and headers on the real domain, the real Enable Banking and mail flows, Home Assistant's Supervisor networking (the subnet of D1 is taken from the project's own test fixtures, not from Home Assistant's documentation), and the Docker build with the pinned digests.

## Open for you
1. The deployment checklist in `saldo/DOCS.md` on your real address, and confirm that the new-device and password-reset e-mails reach you.
2. The restore test of an encrypted Home Assistant backup (`saldo/DOCS.md`, "Restore test").
3. The real-phone and mail-client checks of 0.9-5 (which this review formally follows) and [phone-check.md](phone-check.md).
4. After you push: a green CI run on this branch, including `govulncheck`, the secret scan, the race run and the image build.

## When to run this again
Whenever a route or the account-sharing rules change (the privacy suite fails by itself when a route has no row), when an outbound host is added, and when a dependency is bumped (`npm audit`, `govulncheck`).

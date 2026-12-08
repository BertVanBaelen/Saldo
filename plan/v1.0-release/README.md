# Version 1.0 · Release

**After this version you can** run Saldo at home with confidence: a full security review behind it, a tested backup and restore, an export of all your data, and documentation to install it again from scratch.

Status: **ready as 1.0.0** on branch `v1.0-release` (3 Dec 2026), verifying; it releases when merged to main. Analysis: 13.4 quality gates. Roadmap: [../README.md](../README.md). Design: [2026-12-03-v1.0-release-design.md](../../docs/superpowers/specs/2026-12-03-v1.0-release-design.md), plan: [2026-12-03-v1.0-release.md](../../docs/superpowers/plans/2026-12-03-v1.0-release.md), review: [security-review-v1.md](../../docs/security-review-v1.md).

Since 3 Nov 2026 the real bank data is in use from version 0.2 (after the security baseline), so this version no longer holds the first real sync.

## Follow-up bug (8 Dec 2026)

[Android notification: week history stays in the background and the status-bar icon is wrong](bugs/BUG-week-history-notification.md). A foregrounding fix and an embedded-badge change are implemented locally; physical Android retesting remains open. This does not establish that a release containing the changes has been published.

## Features
| Id | Feature |
|---|---|
| DATA-1 | Export your data to CSV and JSON [S] |
| SEC-1 | Full security review |
| REL-1 | Backup, restore and migration routine |
| REL-2 | Add-on release 1.0.0 with documentation |

## Phases
| Phase | Title | Size | Features | Status |
|---|---|---|---|---|
| [1.0-1](01-export.md) | Export | S | DATA-1 | built, to verify |
| [1.0-2](02-security-review.md) | Full security review | M | SEC-1 | written, fixes built |
| [1.0-3](03-backup-and-restore.md) | Backup, restore and migration routine | S | REL-1 | written; restore test open (yours) |
| [1.0-4](04-release.md) | Release 1.0.0 | S | REL-2 | built; 1.0.0 releases when merged to main |

## Concepts
user-and-visibility, authentication, account, bank-connection.

## Exit criteria
Both of you use Saldo daily on real data, the review is written, and a restore from an HA backup has been tested.
## Built beyond the four phases (3 Dec 2026)
The three reports filed for 1.0 are done as well, in the smallest form that meets their acceptance checks: press, selection and tap states; one sheet header and action row; one form-error, offline-hint and mutation guard; one responsive picker; common tabs; one empty state and one notice; toasts with a running state; sheet drag; per-tab scroll and last location with a stale-while-revalidate cache and one route fade; one page header and account mark; a swipe on Planning's tabs; the Gegevens screen. See the [design](../../docs/superpowers/specs/2026-12-03-v1.0-release-design.md) for what was left out on purpose (the reports' "prototype only" items, an audit-log screen, a rebuild of `categories`, a proxy option).

## Open for the owner
1. The restore test of an encrypted Home Assistant backup ([saldo/DOCS.md](../../saldo/DOCS.md), "Restore test").
2. The physical-phone pass ([docs/phone-check.md](../../docs/phone-check.md)), the lock-screen and mail-client checks of 0.9-5, and both of you using Saldo daily.
3. After you push: a green CI run, including `govulncheck`, the secret scan, the race run and the image build with the pinned digests.
4. The go is given: the version is `1.0.0`. Merging to `main` makes the release workflow publish the image and the tag `v1.0.0` once CI passes there.

# 1.0-1 · Export

| | |
|---|---|
| Version | [1.0 Release](README.md) |
| Status | built (1.0.0-dev), to verify |
| Size | S |
| Features | DATA-1 |
| Concepts | [user-and-visibility](../../analysis/concepts/user-and-visibility.md), [account](../../analysis/concepts/account.md) |
| Screens | [instellingen](../../analysis/screens/instellingen.md) |
| Analysis | 4.7 |
| Depends on | [0.6-2](../v0.6-shared-accounts/02-privacy.md) |

## Goal
Your data is never locked in.

## Steps
1. Export accounts, transactions, categories, rules, recurring and planned items to CSV and JSON (Instellingen → Gegevens).
2. Only the viewer's own accounts; audited.
3. Note from 0.9.2 ([0.9.2-6](../v0.9.2-improvements/06-category-archive.md), [0.9.2-9](../v0.9.2-improvements/09-category-notice.md)): the category export carries the `archived` flag (`GET /api/categories`), so a restore or a re-import keeps a category archived; decide whether `category_notices` (in-app notices, 60 days, names only) is exported (proposal: no, it is transient) and say so in the format description.

## Done when
An export contains everything you can see and nothing you cannot (covered by the privacy tests).
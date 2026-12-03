# 1.0-3 · Backup, restore and migration routine

| | |
|---|---|
| Version | [1.0 Release](README.md) |
| Status | routine and documentation written (1.0.0-dev); the restore test is open, yours |
| Size | S |
| Features | REL-1 |
| Concepts | [bank-connection](../../analysis/concepts/bank-connection.md), [account](../../analysis/concepts/account.md) |
| Analysis | 7 (reliability), 13.4 |
| Depends on | [1.0-2](02-security-review.md) |

## Goal
Never lose the data you have been building up since 0.2.

## Steps
1. Restore a full encrypted Home Assistant backup on a test system and check that Saldo starts, decrypts its secrets and syncs.
2. Backup before every migration, as a release rule in the release workflow and in `DOCS.md`.
3. Write down the recovery steps (lost encryption key, lapsed consents, admin recovery).
4. Note from 0.9.2 ([0.9.2-6](../v0.9.2-improvements/06-category-archive.md)): `migrations/0010_category_tint.sql` says a rebuild of `categories` (to widen the `colour` CHECK) is "table rebuild in 1.0-3". Any such rebuild must now also carry the nullable `archived_at` column (0023) and the **partial** unique index `categories_name` (`COALESCE(parent_id, 0), name COLLATE NOCASE WHERE archived_at IS NULL`), and must keep foreign keys from cascade-deleting rules, splits, budgets and mappings; `category_notices` (0024) has no foreign key to `categories`.

## Done when
A restore from backup has been tested and the routine is documented.
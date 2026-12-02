-- Category archive (0.9.2-6): archived_at is NULL for a live category, else the time it was archived (UTC, RFC 3339
-- with a fixed nine-digit fraction, so the stamps sort as text and two archives never share one). Archiving a top
-- writes the same stamp on the top and on its live subcategories; restoring the top restores exactly the rows of its
-- branch that carry that stamp. A live category never has an archived parent. Written by ledger (categories.go).
-- Additive: only a nullable column, no table rebuild (a rebuild with foreign keys on would cascade-delete rules, splits,
-- budgets and mappings, see 0010); every existing row stays live. Dropping and recreating an index is not a rebuild:
-- the name index becomes partial, so a live category may take the name an archived one still holds.
ALTER TABLE categories ADD COLUMN archived_at TEXT;
DROP INDEX categories_name;
CREATE UNIQUE INDEX categories_name ON categories (COALESCE(parent_id, 0), name COLLATE NOCASE) WHERE archived_at IS NULL;

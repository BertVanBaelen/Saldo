-- Till receipts (1.2, RECEIPT-1 to RECEIPT-6): a shop's PDF receipt on one booked outgoing transaction, its lines read
-- locally, a category per line, and a learned list per user. Additive only: new tables; no bank row is rewritten.
-- Design: docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md. Access is the transaction's: nobody reaches
-- a receipt except through a transaction they can see, so the tables carry no account or user column of their own
-- (uploaded_by is for the record). Money is integer cents.

-- One receipt per transaction. file_key names the PDF below the state directory (receipts/<file_key>.pdf); it is
-- random, never derived from the uploaded name. A cascade delete (a transaction or account is removed) leaves the file
-- behind; the server sweeps files without a row at start-up.
CREATE TABLE receipts (
    id               INTEGER PRIMARY KEY,
    transaction_id   INTEGER NOT NULL UNIQUE REFERENCES transactions (id) ON DELETE CASCADE,
    uploaded_by      INTEGER REFERENCES users (id) ON DELETE SET NULL,
    file_key         TEXT    NOT NULL UNIQUE,
    file_name        TEXT    NOT NULL,
    sha256           TEXT    NOT NULL,
    size_bytes       INTEGER NOT NULL CHECK (size_bytes > 0),
    merchant         TEXT    NOT NULL DEFAULT '',
    receipt_date     TEXT,
    total_cents      INTEGER,
    warnings         TEXT    NOT NULL DEFAULT '[]',   -- JSON array of Dutch sentences
    rest_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL,
    state            TEXT    NOT NULL DEFAULT 'review' CHECK (state IN ('review', 'applied')),
    created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    applied_at       TEXT
);

-- A product line as printed. cents is the printed amount, discount_cents the promotions printed under it (zero or
-- negative): what was paid for the line is the sum, and the line's category covers its discount. norm is the text the
-- learned list compares (till.Norm). source says where category_id came from; NULL with no category.
CREATE TABLE receipt_items (
    id             INTEGER PRIMARY KEY,
    receipt_id     INTEGER NOT NULL REFERENCES receipts (id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    text           TEXT    NOT NULL,
    norm           TEXT    NOT NULL,
    cents          INTEGER NOT NULL,
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents <= 0),
    discount_text  TEXT    NOT NULL DEFAULT '',
    category_id    INTEGER REFERENCES categories (id) ON DELETE SET NULL,
    source         TEXT    CHECK (source IN ('geleerd', 'gelijkaardig', 'zelf')),
    UNIQUE (receipt_id, position)
);

-- The learned list, private to the user who confirmed a line (a shared account's receipt learns for whoever applies
-- it). merchant_key is the chain (till.MerchantKey), pattern the normalised line. A category that is deleted takes its
-- mappings with it; a merge re-points them; an archived or retyped category simply stops matching (the lookup joins
-- categories), and matches again when restored.
CREATE TABLE receipt_mappings (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    merchant_key  TEXT    NOT NULL,
    pattern       TEXT    NOT NULL,
    category_id   INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
    confirmations INTEGER NOT NULL DEFAULT 1,
    last_used_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (user_id, merchant_key, pattern)
);
CREATE INDEX receipt_mappings_user ON receipt_mappings (user_id, last_used_at DESC);

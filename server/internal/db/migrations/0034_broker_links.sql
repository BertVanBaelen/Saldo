-- The link with the broker Saxo (2.0): one per user, gone with the user, and with its account. account_id is empty until
-- the first fetch makes the account. The app's key and secret and the session are sealed with the secret box; session_until
-- is when the session can no longer be renewed and renewed_at when it was made (UTC). state: new (a key, not signed in),
-- on, ended (sign in again), off (unlinked: nothing sealed is left, and linking again finds the account). history_from is
-- the first day of what Saxo gave and last_fetch the last good fetch (UTC); fetch_tries and fetch_tried_at are how often this
-- night was tried and when last (UTC), so the wait before the next try survives a restart; fetch_error is empty or offline;
-- skipped names what Saldo left out, a JSON list. positions.broker_symbol is what Saxo calls an ETF or share, as ABCD:xams.
-- AUTOINCREMENT: a renewal that was under way for a deleted link must not write in the next one. Additive: no row is rewritten.
CREATE TABLE broker_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    account_id INTEGER UNIQUE REFERENCES accounts (id) ON DELETE CASCADE,
    app_key_enc BLOB, app_secret_enc BLOB, session_enc BLOB,
    session_until TEXT, renewed_at TEXT,
    state TEXT NOT NULL CHECK (state IN ('new', 'on', 'ended', 'off')),
    history_from TEXT, last_fetch TEXT,
    fetch_tries INTEGER NOT NULL DEFAULT 0, fetch_tried_at TEXT, fetch_error TEXT,
    skipped TEXT NOT NULL DEFAULT '[]'
);
ALTER TABLE positions ADD COLUMN broker_symbol TEXT;

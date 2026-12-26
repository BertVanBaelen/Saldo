-- Investments per ETF or share (2.0). price_key_enc is the user's own key for the price service, sealed with the
-- secret box; price_day and price_outcome are the last nightly round: its night and how it went (ok, key, limit, offline);
-- price_tries and price_tried_at are how often this night was tried and when last (UTC), so the wait before the next try
-- survives a restart. positions.answered_at is when the price service last answered for it (UTC), so another try asks only
-- the others. Positions, trades and prices hang under the account and go with it; no price is shared between accounts.
-- AUTOINCREMENT: a screen that still shows a deleted one must not write in the next one. Additive: no row is rewritten.
ALTER TABLE users ADD COLUMN price_key_enc BLOB;
ALTER TABLE users ADD COLUMN price_day TEXT;
ALTER TABLE users ADD COLUMN price_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN price_tried_at TEXT;
ALTER TABLE users ADD COLUMN price_outcome TEXT;

CREATE TABLE positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    isin TEXT, code TEXT, name TEXT NOT NULL,       -- isin and code are empty while no price is linked
    broker_ref TEXT, broker_quantity INTEGER,       -- Saxo's own number, and what Saxo counts (Part D)
    answered_at TEXT,
    UNIQUE (account_id, broker_ref)
);
CREATE UNIQUE INDEX positions_isin ON positions (account_id, isin) WHERE broker_ref IS NULL;

CREATE TABLE trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    position_id INTEGER NOT NULL REFERENCES positions (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('buy', 'sell')),
    date TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0), -- millionths
    price INTEGER NOT NULL CHECK (price >= 0),      -- hundredths of a cent
    amount INTEGER NOT NULL CHECK (amount >= 0),    -- cents in euro, without costs
    costs INTEGER NOT NULL DEFAULT 0 CHECK (costs >= 0),
    origin TEXT NOT NULL DEFAULT 'typed' CHECK (origin IN ('typed', 'saxo', 'opening', 'difference')),
    costs_typed INTEGER NOT NULL DEFAULT 0, amount_typed INTEGER NOT NULL DEFAULT 0,
    broker_ref TEXT,
    UNIQUE (position_id, broker_ref)
);

CREATE TABLE prices (
    position_id INTEGER NOT NULL REFERENCES positions (id) ON DELETE CASCADE,
    date TEXT NOT NULL, price INTEGER NOT NULL CHECK (price > 0),
    PRIMARY KEY (position_id, date)
) WITHOUT ROWID;

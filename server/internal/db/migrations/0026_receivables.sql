-- Receivables / Vorderingen (1.1, CLAIM-1 to CLAIM-4): money advanced for other people and paid back later.
-- Additive only: new tables, plus two columns on users (like 0019). Bank rows are never rewritten: an
-- advance is a receivable on an outgoing booked transaction (the anchor), a repayment is a link from an
-- incoming booked transaction to one share. Remaining amounts are derived from shares, links and
-- settlements in integer cents; no balance column exists.

-- People per account (CLAIM-2): no global address book, contact data optional, a distinct id even without it.
CREATE TABLE receivable_people (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    name       TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    phone      TEXT    CHECK (phone IS NULL OR length(phone) BETWEEN 6 AND 20),
    email      TEXT    CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX receivable_people_account ON receivable_people (account_id);

-- One receivable per booked outgoing transaction (the anchor). split_mode/payer_included only re-open the editor as it was saved.
CREATE TABLE receivables (
    id             INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions (id) ON DELETE CASCADE,
    split_mode     TEXT    NOT NULL CHECK (split_mode IN ('equal', 'custom')),
    payer_included INTEGER NOT NULL DEFAULT 0 CHECK (payer_included IN (0, 1)),
    created_by     INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- What one person owes on one receivable. person_id has no ON DELETE: NO ACTION is checked at the end of the statement,
-- so an account delete cascades cleanly, while deleting a person who still has a share fails (Go checks first, friendly text).
CREATE TABLE receivable_shares (
    id            INTEGER PRIMARY KEY,
    receivable_id INTEGER NOT NULL REFERENCES receivables (id) ON DELETE CASCADE,
    person_id     INTEGER NOT NULL REFERENCES receivable_people (id),
    amount        INTEGER NOT NULL CHECK (amount > 0),
    UNIQUE (receivable_id, person_id)
);
CREATE INDEX receivable_shares_person ON receivable_shares (person_id);

-- Cents of a booked incoming transaction allocated to a share. Unique per pair: a re-run can never add the same pair twice.
CREATE TABLE receivable_links (
    id             INTEGER PRIMARY KEY,
    share_id       INTEGER NOT NULL REFERENCES receivable_shares (id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
    amount         INTEGER NOT NULL CHECK (amount > 0),
    source         TEXT    NOT NULL CHECK (source IN ('auto', 'manual')),
    created_by     INTEGER REFERENCES users (id) ON DELETE SET NULL,  -- NULL for auto
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (share_id, transaction_id)
);
CREATE INDEX receivable_links_transaction ON receivable_links (transaction_id);

-- Closes a share's remainder without a bank row: paid (cash, "Markeer als betaald") or forgiven ("Kwijtschelden").
-- amount = the remainder at that moment. At most one per share; deleting the row undoes it.
CREATE TABLE receivable_settlements (
    share_id   INTEGER PRIMARY KEY REFERENCES receivable_shares (id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL CHECK (kind IN ('paid', 'forgiven')),
    amount     INTEGER NOT NULL CHECK (amount > 0),
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Sender IBANs learned from a confirmed link (normalised as accounts.iban; masked in every answer).
-- person_id NULL = the IBAN was confirmed for two different people: never automatic again.
CREATE TABLE receivable_senders (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    iban       TEXT    NOT NULL,
    person_id  INTEGER REFERENCES receivable_people (id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (account_id, iban)
);

-- "Nee" on a proposal, and every undone link: this pair is never proposed or auto-linked again.
CREATE TABLE receivable_rejections (
    share_id       INTEGER NOT NULL REFERENCES receivable_shares (id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (share_id, transaction_id)
);

-- The weekly reminder (CLAIM-4), per user: ISO weekday 1 = maandag .. 7 = zondag, quarter-hour time.
ALTER TABLE users ADD COLUMN receivable_reminder_day INTEGER NOT NULL DEFAULT 1
    CHECK (receivable_reminder_day BETWEEN 1 AND 7);
ALTER TABLE users ADD COLUMN receivable_reminder_time TEXT NOT NULL DEFAULT '09:00'
    CHECK (receivable_reminder_time GLOB '[0-2][0-9]:[0-5][0-9]');

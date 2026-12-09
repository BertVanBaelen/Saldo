-- A separate delta preserves ordinary from-month budget history.
CREATE TABLE budget_extras (
    account_id  INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
    month       TEXT    NOT NULL,
    amount      INTEGER NOT NULL CHECK (amount > 0),
    PRIMARY KEY (account_id, category_id, month)
);

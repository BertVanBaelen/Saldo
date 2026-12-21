-- saldo-ai (1.4): the add-on's answer per unit (normalised counterparty key, direction). category_id NULL is a
-- "no answer", asked again after 30 days; model is "provider/model", an answer is final for that model. No user or
-- account column: an answer is reached only through the viewer's own open rows. Additive: no row is rewritten.
CREATE TABLE ai_suggestions (
    counterparty_key TEXT NOT NULL,
    direction        TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    category_id      INTEGER REFERENCES categories (id) ON DELETE CASCADE,
    model            TEXT NOT NULL,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (counterparty_key, direction)
);

-- A category delete cascades into this table: without an index that scans it (like the other foreign keys).
CREATE INDEX ai_suggestions_category ON ai_suggestions (category_id);

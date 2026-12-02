-- Category notices (0.9.2-9): when someone merges or deletes a category (the tree is global), every other user gets
-- one row, written in the same transaction as the change, shown on Start until read. Written and read by ledger
-- (category_notices.go). Additive: a new table, no existing row or foreign key touched (unlike a rebuild, see 0010).
--   user_id    the user the notice is for; deleting that user removes it
--   actor_id   who did it; NULL once that user is deleted
--   actor_name the actor's display name at the event; shown only to a viewer who shares an account with the actor,
--              else "Iemand"
--   action     merged or deleted
--   name       the category's name before it went (no foreign key: the category is gone)
--   into_name  the category that took over (merge, or delete with a target); NULL for a delete to nothing
--   created_at when (UTC, RFC 3339); rows older than 60 days are deleted at the next notice
--   read_at    when the user dismissed it, NULL while unread
CREATE TABLE category_notices (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    actor_id   INTEGER REFERENCES users (id) ON DELETE SET NULL,
    actor_name TEXT    NOT NULL,
    action     TEXT    NOT NULL CHECK (action IN ('merged', 'deleted')),
    name       TEXT    NOT NULL,
    into_name  TEXT,
    created_at TEXT    NOT NULL,
    read_at    TEXT
);
CREATE INDEX category_notices_user ON category_notices (user_id, read_at);

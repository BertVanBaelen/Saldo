-- What Home AI said about a receipt line (1.4.4). It stands apart from category_id on purpose: an answer is a suggestion,
-- so the line still blocks "Toepassen" and teaches nothing until the user chooses it. ai_asked_at is set by every
-- answer, also "none" (then ai_category_id is NULL).
ALTER TABLE receipt_items ADD COLUMN ai_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL;
ALTER TABLE receipt_items ADD COLUMN ai_asked_at TEXT;

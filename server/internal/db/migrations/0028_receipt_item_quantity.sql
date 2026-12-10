-- Identical lines of a till receipt (one product scanned twice) are one item with a
-- quantity; cents and discount_cents are the totals of all of them.
ALTER TABLE receipt_items ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1);

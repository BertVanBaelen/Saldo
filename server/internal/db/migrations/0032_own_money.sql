-- Savings and investments (2.0). tracking says how an investment is kept: per ETF or share, or by its total value; NULL
-- for every other type. own_in is what the owner put in themselves since the previous balance (on the first one: up to
-- and including its day), NULL is unknown. Additive: no row is rewritten.
ALTER TABLE accounts ADD COLUMN tracking TEXT CHECK (tracking IN ('positions', 'total'));
ALTER TABLE balance_snapshots ADD COLUMN own_in INTEGER;

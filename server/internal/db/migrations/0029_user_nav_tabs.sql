-- The user's tab list (1.3-1): JSON {"order": [...], "disabled": [...]}, written and checked by package users. NULL
-- until the user chooses, which is how the first sign-in knows to ask. Additive: no row is rewritten, no CHECK (the
-- application reads unreadable text as NULL).
ALTER TABLE users ADD COLUMN nav_tabs TEXT;

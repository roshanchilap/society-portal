-- Migration 0035: Permanent Marathi display name on users for official Marathi letters
ALTER TABLE users ADD COLUMN name_mr TEXT;

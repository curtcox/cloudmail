-- Card-number redaction (PLAN §8): how many numbers were replaced in a stored message, and where
-- the unredacted original is kept when the admin chose to keep it.
ALTER TABLE messages ADD COLUMN redacted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN original_key TEXT;

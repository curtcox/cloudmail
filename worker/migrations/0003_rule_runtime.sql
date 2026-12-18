-- Rule runtime state: confirmed destinations for irreversible actions, counters for monitors,
-- and an undo marker on traces.
ALTER TABLE rules ADD COLUMN confirmed_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE rules ADD COLUMN matches INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rules ADD COLUMN errors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rules ADD COLUMN last_matched_at INTEGER;
ALTER TABLE traces ADD COLUMN undone INTEGER NOT NULL DEFAULT 0;

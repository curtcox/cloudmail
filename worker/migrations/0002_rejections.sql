-- Mail refused at SMTP time, so admins can answer "why didn't it arrive?" (kept 30 days).
CREATE TABLE rejections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  sender TEXT NOT NULL,
  reason TEXT NOT NULL,          -- no_recipient | too_large | blocked | throttled
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX rejections_at ON rejections (at DESC);

ALTER TABLE users ADD COLUMN avatar_key TEXT;

CREATE TABLE IF NOT EXISTS complaint_reads (
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  complaint_id TEXT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_complaint_read ON complaint_reads(society_id, complaint_id, user_id);

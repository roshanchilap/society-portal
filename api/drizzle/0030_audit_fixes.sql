-- Migration 0030: Notice audience invitees, unique payment proof key, and versioned immutable letter PDFs

CREATE TABLE IF NOT EXISTS notice_invitees (
  id TEXT PRIMARY KEY,
  notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notice_invitee_pair
  ON notice_invitees (notice_id, user_id);

CREATE INDEX IF NOT EXISTS idx_notice_invitees_society_notice
  ON notice_invitees (society_id, notice_id);

-- Prevent reusing the same uploaded payment screenshot across active payments
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_society_proof
  ON payments (society_id, proof_key)
  WHERE proof_key IS NOT NULL AND status != 'rejected';

-- Immutable versioned PDFs on issued letters
ALTER TABLE document_requests ADD COLUMN pdf_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE document_requests ADD COLUMN pdf_sha256 TEXT;
ALTER TABLE document_requests ADD COLUMN pdf_history_json TEXT NOT NULL DEFAULT '[]';

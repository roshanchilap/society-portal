-- Migration 0029: Society document requests, letterhead letters & atomic reference sequences
CREATE TABLE IF NOT EXISTS letter_sequences (
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (society_id, year)
);

CREATE TABLE IF NOT EXISTS document_requests (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT REFERENCES flats(id) ON DELETE SET NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  doc_type TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  reason TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending_review',
  dues_paise_at_review INTEGER,
  dues_override_reason TEXT,
  review_note TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  rejected_by TEXT REFERENCES users(id),
  rejected_at TEXT,
  reject_reason TEXT,
  reference_no TEXT,
  issued_at TEXT,
  letter_snapshot_json TEXT,
  pdf_key TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_req_society_ref
  ON document_requests (society_id, reference_no)
  WHERE reference_no IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_doc_req_society_status
  ON document_requests (society_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_doc_req_society_user
  ON document_requests (society_id, requested_by, created_at);

-- Migration 0033: Public QR verification token + legacy PDF integrity status
ALTER TABLE document_requests ADD COLUMN verify_token TEXT;
ALTER TABLE document_requests ADD COLUMN pdf_integrity_status TEXT;
ALTER TABLE document_requests ADD COLUMN legacy_verified_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_req_verify_token
  ON document_requests(verify_token)
  WHERE verify_token IS NOT NULL;

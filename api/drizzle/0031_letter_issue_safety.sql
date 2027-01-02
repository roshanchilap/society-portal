-- Migration 0031: Two-step reserved reference number, snapshot hash binding & PDF page count
ALTER TABLE document_requests ADD COLUMN reserved_ref_no TEXT;
ALTER TABLE document_requests ADD COLUMN snapshot_sha256 TEXT;
ALTER TABLE document_requests ADD COLUMN pdf_page_count INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_req_society_reserved_ref
  ON document_requests (society_id, reserved_ref_no)
  WHERE reserved_ref_no IS NOT NULL;

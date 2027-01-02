-- Migration 0032: Approval record metadata + backfill legacy approved letters with PDF
ALTER TABLE document_requests ADD COLUMN approved_by_name TEXT;
ALTER TABLE document_requests ADD COLUMN approved_by_role TEXT;

-- Backfill legacy approved rows that already have a stored PDF so they show 'issued'
UPDATE document_requests
SET
  status = 'issued',
  pdf_version = CASE WHEN COALESCE(pdf_version, 0) = 0 THEN 1 ELSE pdf_version END,
  reserved_ref_no = COALESCE(reserved_ref_no, reference_no),
  issued_at = COALESCE(issued_at, approved_at, updated_at),
  approved_by_name = COALESCE(
    approved_by_name,
    (SELECT name FROM users WHERE users.id = document_requests.approved_by)
  ),
  approved_by_role = CASE
    WHEN approved_by IS NOT NULL AND approved_by_role IS NULL THEN 'chairman'
    ELSE approved_by_role
  END
WHERE status = 'approved' AND pdf_key IS NOT NULL;

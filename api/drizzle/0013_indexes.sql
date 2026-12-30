-- Composite & query-specific indexes to minimize D1 rows read and avoid full table scans

CREATE INDEX IF NOT EXISTS idx_bills_society_status_period ON bills (society_id, status, period);
CREATE INDEX IF NOT EXISTS idx_bills_society_flat_status ON bills (society_id, flat_id, status);

CREATE INDEX IF NOT EXISTS idx_payments_society_created ON payments (society_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_society_flat_created ON payments (society_id, flat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_society_utr ON payments (society_id, utr);

CREATE INDEX IF NOT EXISTS idx_alloc_society_bill ON payment_allocations (society_id, bill_id);

CREATE INDEX IF NOT EXISTS idx_complaints_society_updated ON complaints (society_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_complaints_society_flat_updated ON complaints (society_id, flat_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_notices_society_pin_pub ON notices (society_id, pinned, published_at);
CREATE INDEX IF NOT EXISTS idx_notice_reads_society_user ON notice_reads (society_id, user_id);

CREATE INDEX IF NOT EXISTS idx_expenses_society_date ON expenses (society_id, expense_date, created_at);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at);

CREATE INDEX IF NOT EXISTS idx_support_society_created ON support_tickets (society_id, created_at);

CREATE INDEX IF NOT EXISTS idx_members_user ON society_members (user_id);

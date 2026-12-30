-- Cleanup operational/test data for the 'demo' society on D1.
-- Keeps: societies, buildings, flats, users, society_members, ownership_history,
--        tenant_history, charge_heads, society_contacts.
-- Resets: flats.advance_paise = 0.
-- Usage (from society-cloudflare/api):
--   npx wrangler d1 execute society-db --remote --file=scripts/cleanup-demo.sql

DELETE FROM payment_allocations WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM billing_adjustments WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM bank_transactions   WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM bank_imports        WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM payer_mappings      WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM payments            WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM bill_items          WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM bills               WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM month_closings      WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM slip_counters       WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

DELETE FROM expenses            WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM vendors             WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

DELETE FROM notice_reads        WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM notices             WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

DELETE FROM complaint_reads     WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM complaint_updates   WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM complaints          WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

DELETE FROM meetings            WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM invites             WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

DELETE FROM support_messages    WHERE ticket_id IN (
  SELECT id FROM support_tickets WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo')
);
DELETE FROM support_tickets     WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');
DELETE FROM audit_log           WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

UPDATE flats SET advance_paise = 0 WHERE society_id = (SELECT id FROM societies WHERE slug = 'demo');

-- Migration 0034: Backfill missing active ownership_history rows for existing flat owners
-- Picks at most one primary owner per flat (prefers is_primary = 1, earliest valid_from).
-- Never touches tenants, family members, or flats that already have an active ownership_history row.
INSERT INTO ownership_history (id, society_id, flat_id, user_id, start_date, end_date, note)
SELECT
  lower(hex(randomblob(16))),
  sm.society_id,
  sm.flat_id,
  sm.user_id,
  COALESCE(NULLIF(substr(sm.valid_from, 1, 10), ''), date('now')),
  NULL,
  'Backfilled from active owner membership'
FROM society_members sm
INNER JOIN flats f ON f.id = sm.flat_id AND f.society_id = sm.society_id AND f.deleted_at IS NULL
WHERE sm.flat_id IS NOT NULL
  AND (sm.role = 'owner' OR sm.is_primary = 1)
  AND sm.role NOT IN ('tenant', 'family')
  AND sm.id = (
    SELECT sm2.id
    FROM society_members sm2
    WHERE sm2.society_id = sm.society_id
      AND sm2.flat_id = sm.flat_id
      AND (sm2.role = 'owner' OR sm2.is_primary = 1)
      AND sm2.role NOT IN ('tenant', 'family')
    ORDER BY sm2.is_primary DESC, sm2.valid_from ASC, sm2.id ASC
    LIMIT 1
  )
  AND NOT EXISTS (
    SELECT 1 FROM ownership_history oh
    WHERE oh.society_id = sm.society_id
      AND oh.flat_id = sm.flat_id
      AND oh.end_date IS NULL
  );

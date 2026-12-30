ALTER TABLE bills ADD COLUMN advance_applied_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN penalty_applied_at TEXT;

CREATE TABLE IF NOT EXISTS month_closings (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'proposed',
  totals_json TEXT NOT NULL,
  flat_snapshots_json TEXT NOT NULL,
  proposed_by TEXT NOT NULL REFERENCES users(id),
  proposed_at TEXT NOT NULL,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  reopened_by TEXT REFERENCES users(id),
  reopened_at TEXT,
  reopen_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_month_closings_period_version
  ON month_closings(society_id, period, version);
CREATE INDEX IF NOT EXISTS idx_month_closings_society_period
  ON month_closings(society_id, period, status);

CREATE TABLE IF NOT EXISTS billing_adjustments (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT REFERENCES flats(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  target_period TEXT,
  open_period TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  proposed_by TEXT NOT NULL REFERENCES users(id),
  proposed_at TEXT NOT NULL,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_billing_adj_society
  ON billing_adjustments(society_id, status, open_period);

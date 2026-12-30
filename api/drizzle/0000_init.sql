CREATE TABLE IF NOT EXISTS societies (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  registration_no TEXT,
  upi_id TEXT,
  plan TEXT NOT NULL DEFAULT 'starter',
  status TEXT NOT NULL DEFAULT 'active',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buildings (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_buildings_society ON buildings(society_id);

CREATE TABLE IF NOT EXISTS flats (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  building_id TEXT REFERENCES buildings(id) ON DELETE SET NULL,
  flat_no TEXT NOT NULL,
  floor INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT '2BHK',
  area_sqft INTEGER NOT NULL DEFAULT 0,
  parking_slots INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'occupied',
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_flats_society_no ON flats(society_id, building_id, flat_no);
CREATE INDEX IF NOT EXISTS idx_flats_society ON flats(society_id);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  mobile TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS society_members (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  flat_id TEXT REFERENCES flats(id) ON DELETE SET NULL,
  role TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  directory_opt_in INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_member_society_user ON society_members(society_id, user_id);
CREATE INDEX IF NOT EXISTS idx_members_society_flat ON society_members(society_id, flat_id);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT REFERENCES flats(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_by TEXT REFERENCES users(id),
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_society_code ON invites(society_id, code_hash);

CREATE TABLE IF NOT EXISTS charge_heads (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  basis TEXT NOT NULL DEFAULT 'equal',
  default_amount_paise INTEGER NOT NULL DEFAULT 0,
  fund TEXT NOT NULL DEFAULT 'general',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_charge_heads_society ON charge_heads(society_id);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT NOT NULL REFERENCES flats(id) ON DELETE RESTRICT,
  period TEXT NOT NULL,
  bill_no TEXT NOT NULL,
  total_paise INTEGER NOT NULL,
  arrears_paise INTEGER NOT NULL DEFAULT 0,
  interest_paise INTEGER NOT NULL DEFAULT 0,
  paid_paise INTEGER NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bills_society_flat_period ON bills(society_id, flat_id, period);
CREATE INDEX IF NOT EXISTS idx_bills_society_period ON bills(society_id, period);

CREATE TABLE IF NOT EXISTS bill_items (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  charge_head_id TEXT REFERENCES charge_heads(id),
  description TEXT NOT NULL,
  amount_paise INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bill_items_society_bill ON bill_items(society_id, bill_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT NOT NULL REFERENCES flats(id) ON DELETE RESTRICT,
  bill_id TEXT REFERENCES bills(id) ON DELETE SET NULL,
  amount_paise INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'upi',
  utr TEXT,
  status TEXT NOT NULL DEFAULT 'submitted',
  submitted_by TEXT NOT NULL REFERENCES users(id),
  verified_by TEXT REFERENCES users(id),
  verified_at TEXT,
  receipt_no TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_society_status ON payments(society_id, status);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alloc_society_payment ON payment_allocations(society_id, payment_id);

CREATE TABLE IF NOT EXISTS slip_counters (
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_slip_counter_society_year ON slip_counters(society_id, year);

CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  audience TEXT NOT NULL DEFAULT 'all',
  pinned INTEGER NOT NULL DEFAULT 0,
  published_by TEXT NOT NULL REFERENCES users(id),
  published_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notices_society_pub ON notices(society_id, published_at);

CREATE TABLE IF NOT EXISTS notice_reads (
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notice_read ON notice_reads(society_id, notice_id, user_id);

CREATE TABLE IF NOT EXISTS complaints (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT REFERENCES flats(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to TEXT REFERENCES users(id),
  rating INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_complaints_society_status ON complaints(society_id, status);

CREATE TABLE IF NOT EXISTS complaint_updates (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  complaint_id TEXT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL,
  status_change TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_complaint_updates_society ON complaint_updates(society_id, complaint_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  society_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  diff_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_society_created ON audit_log(society_id, created_at);

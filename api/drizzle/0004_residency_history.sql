CREATE TABLE IF NOT EXISTS ownership_history (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT NOT NULL REFERENCES flats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  start_date TEXT NOT NULL,
  end_date TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_ownership_flat ON ownership_history(society_id, flat_id);

CREATE TABLE IF NOT EXISTS tenant_history (
  id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  flat_id TEXT NOT NULL REFERENCES flats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  start_date TEXT NOT NULL,
  end_date TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_tenant_flat ON tenant_history(society_id, flat_id);

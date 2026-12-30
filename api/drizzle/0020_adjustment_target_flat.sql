-- Support flat-to-flat advance transfers and period-accurate advance ledger tracking
ALTER TABLE billing_adjustments ADD COLUMN target_flat_id TEXT REFERENCES flats(id) ON DELETE SET NULL;
ALTER TABLE billing_adjustments ADD COLUMN advance_delta_paise INTEGER NOT NULL DEFAULT 0;

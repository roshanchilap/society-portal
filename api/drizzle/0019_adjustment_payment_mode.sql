-- Track bank vs cash payment mode on billing adjustments (reversals & advance refunds)
ALTER TABLE billing_adjustments ADD COLUMN payment_mode TEXT NOT NULL DEFAULT 'bank';

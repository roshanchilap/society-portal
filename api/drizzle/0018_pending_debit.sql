-- Store pending reversal debits when no open-period bill exists yet
ALTER TABLE flats ADD COLUMN pending_debit_paise INTEGER NOT NULL DEFAULT 0;

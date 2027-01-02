-- Pre-fill DUMMY bilingual letterhead settings for the 'demo' society.
-- Uses json_set + COALESCE(json_extract(...)) so re-running NEVER wipes existing
-- logo/watermark/seal/signature uploads or other settings_json fields.
-- Usage (from society-cloudflare/api):
--   npx wrangler d1 execute society-db --remote --file=scripts/seed-demo-letterhead.sql

UPDATE societies
SET settings_json = json_set(
  COALESCE(NULLIF(trim(settings_json), ''), '{}'),
  '$.letterhead',
  json_object(
    'nameEn', 'Demo Heights Co-Op. Housing Society Ltd.',
    'nameMr', 'डेमो हाइट्स को.ऑप.हौसिंग सोसायटी लि.',
    'regNoEn', 'DEMO / HSG / (T.C.) / 9999 / JTR / Year 2025-2026',
    'regNoMr', 'डेमो / एच.एस.जी. / (टी.सी.) / ९९९९ / जे.टी.आर. / वर्ष २०२५-२०२६',
    'addressEn', 'Plot No. 1, Sector 1, Sample Nagar, Navi Mumbai-400001.',
    'addressMr', 'प्लॉट क्र. १, सेक्टर १, सॅम्पल नगर, नवी मुंबई-४००००१.',
    'email', 'demo-office@example.com',
    'phone', '022-00000000',
    'refPrefix', 'DHCHS',
    'logoKey', json_extract(COALESCE(NULLIF(trim(settings_json), ''), '{}'), '$.letterhead.logoKey'),
    'watermarkKey', json_extract(COALESCE(NULLIF(trim(settings_json), ''), '{}'), '$.letterhead.watermarkKey'),
    'sealKey', json_extract(COALESCE(NULLIF(trim(settings_json), ''), '{}'), '$.letterhead.sealKey'),
    'signatures', COALESCE(json_extract(COALESCE(NULLIF(trim(settings_json), ''), '{}'), '$.letterhead.signatures'), json('{}'))
  )
)
WHERE slug = 'demo';

-- Pre-fill bilingual letterhead settings for the 'demo' society (Sai Pooja CHS).
-- Uses json_set so existing penaltyMode, bankDetails, csvColumnMapping, etc. are preserved.
-- Usage (from society-cloudflare/api):
--   npx wrangler d1 execute society-db --remote --file=scripts/seed-demo-letterhead.sql
--
-- Note: Upload building logo, watermark, society seal, and signatures via
--   Committee -> Letterhead Settings (after deploying migration 0029 + API + web).

UPDATE societies
SET settings_json = json_set(
  COALESCE(NULLIF(trim(settings_json), ''), '{}'),
  '$.letterhead',
  json('{
    "nameEn": "Sai Pooja Co-Op. Housing Society Ltd.",
    "nameMr": "साई पुजा को.ऑप.हौसिंग सोसायटी लि.",
    "regNoEn": "N.B.O.M. / CIDCO / HSG / (T.C.) / 9632 / JTR / Year 2022-2023",
    "regNoMr": "एन.बी.ओ.एम./सिडको/एच.एस.जी./(टी.सी.)/१६३२/जे.टी.आर./वर्ष २०२२-२०२३",
    "addressEn": "Plot No. 24, Sector 3, Karanjade, Panvel-410 206, Navi Mumbai.",
    "addressMr": "प्लॉट नं. २४, सेक्टर ३, करंजाडे, पनवेल-४१०२०६, नवी मुंबई",
    "email": "saipoojasoc@gmail.com",
    "phone": "",
    "refPrefix": "SPCHS",
    "logoKey": null,
    "watermarkKey": null,
    "sealKey": null,
    "signatures": {}
  }')
)
WHERE slug = 'demo';

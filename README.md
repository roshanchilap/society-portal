# Housing Society Management Portal

A full-stack, multi-tenant cooperative housing society management portal built for Indian housing societies on Cloudflare's free/edge stack.

## Tech Stack
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Zustand (`society-cloudflare/web`) — deployed on **Cloudflare Pages**
- **Backend:** Hono, TypeScript (`society-cloudflare/api`) — deployed on **Cloudflare Workers**
- **Database:** Cloudflare **D1** (SQLite) with **Drizzle ORM**
- **File Storage:** Cloudflare **R2** (protected per-society & per-resource access)
- **Notifications:** Web Push (VAPID) + Service Worker

---

## Core Features
- **Multi-Tenant & Role-Based Access Control (RBAC):**
  - Strict `society_id` isolation across all queries and R2 files.
  - Roles: `superadmin`, `chairman`, `secretary`, `treasurer`, `committee`, `manager`, `owner`, `tenant`, `family`, `guard`, `staff`.
- **Flats, Members & Committee:**
  - Bulk Flats + Members import (Excel tab-separated or CSV) with auto-generated one-time passwords (`mustChangePassword`).
  - Ownership transfer & tenant residency history (with auto-expiry).
  - Phone privacy opt-in (`directoryOptIn`), Chairman-controlled committee promotion/step-down.
- **Billing, Receipts & Penalties:**
  - Configurable charge heads (`equal`, `per_sqft`, `fixed`) and penalty rules (`fixed_monthly`, `percent_monthly`, `none`).
  - Partial payments, overpayments (`advancePaise` auto-applied to future bills), oldest-first allocation, and printable itemized receipts (`RCPT-YYYY-NNNNN`).
  - Daily IST scheduled cron for post-due-date penalties and 1st-of-month auto-billing; waiver reasons required; filter-aware CSV & PDF bill exports.
- **Bank Statement Auto-Reconciliation:**
  - Browser-side CSV parsing, saved column mappings, duplicate-line hashing, exact-UTR / learned-payer matching, bulk approve with self-verification guard, and pre-approval rollback.
- **Month Closing & Opening Balances:**
  - Maker-checker Month Close (`propose` → `approve` / `reject` / `cancel`), versioned reopen & recalculate, Opening / Go-Live Balances import, Bank & Cash balance tracking, and open-month audited reversals/adjustments.
- **Expenses, Notices, Complaints, Meetings & Audit:**
  - Maker-checker expenses (`Bank` / `Cash` mode) with R2 receipt photos, expiring notices with `Seen` tracking, live-polling complaint chat, meeting minutes, important contacts, and CSV/PDF Society Audit Log.
- **Security:**
  - PBKDF2-SHA256 password hashing, HS256 JWTs with `tokenVersion` revocation, forced temporary password change, brute-force lockout (`429`), optional TOTP 2FA with backup codes, and strict CORS/CSP headers.

---

## Project Structure
```text
society-cloudflare/
├── api/          # Hono Worker, Drizzle schema & D1 migrations, tests
└── web/          # React + Vite + Tailwind SPA
```

---

## Local Setup & Commands

### Backend (`society-cloudflare/api`)
```powershell
cd society-cloudflare/api
npm install
npm run db:migrate:local
npm run typecheck
npm test
npm run dev
```

### Frontend (`society-cloudflare/web`)
```powershell
cd society-cloudflare/web
npm install
npm run build
npm run dev
```

### Production Deploy

Use the enforced-order script from the repo root (backup → preflight → migrate → API → web):

```powershell
.\deploy.ps1
```

Manual equivalent — **order matters, never deploy API code before migrations**
(new code selects new columns and will 500; old code after migration is safe):

```powershell
cd api
npx wrangler d1 export society-db --remote --output backup.sql   # 1. backup
node scripts/preflight-migrations.mjs --remote                   # 2. preflight (add --fix to dedupe matched-expense links)
npm run db:migrate:remote                                        # 3. migrations
npm run deploy                                                   # 4. API, immediately after

cd ../web
npm run build                                                    # 5. web
npx wrangler pages deploy dist --project-name=srtech-society --branch=main
```

If preflight reports duplicate UTRs, clean them first (reject/reverse the duplicate
payment, unmatch the duplicate bank txn) and rerun preflight until clean.

# Housing Society Management System — Progress Tracker

**Stack:** React + Vite + TypeScript (Cloudflare Pages) · Hono + TypeScript (Cloudflare Workers) · Cloudflare D1 (SQLite + Drizzle ORM) · Cloudflare R2 (`society-files`) · Web Push (VAPID)  
**Design Rule:** Single D1 database with `society_id` on every tenant & child table; PBKDF2-SHA256 for Workers 10ms CPU limit; ₹0/month free-tier target.

---

## Status Legend
- `[x]` Done
- `[-]` In Progress / Scaffolded (needs wiring or polish)
- `[ ]` Pending

---

## 1. Foundation & Architecture
- [x] Monorepo structure (`api/` Worker + `web/` Pages SPA)
- [x] D1 Drizzle schema (`societies`, `buildings`, `flats`, `users`, `society_members`, `invites`, `charge_heads`, `bills`, `bill_items`, `payments`, `payment_allocations`, `slip_counters`, `notices`, `notice_reads`, `complaints`, `complaint_updates`, `audit_log`)
- [x] Initial SQL migration (`api/drizzle/0000_init.sql`)
- [x] Workers-native WebCrypto auth (`PBKDF2-SHA256` password hashing + `HS256` JWT)
- [x] Role-based separation: Chairman/Secretary manage society info, flats, members, committee, notices, meetings, & full backup; Chairman/Treasurer manage billing generation, penalty rules, payment verification, & bank reconciliation
- [x] Local D1 seed script (1 test society, sample flats, chairman login, sample charge heads)
- [x] Two-society tenant isolation automated test suite (`npm --prefix api run test:isolation`) & end-to-end flow tests (`npm --prefix api run test:flows`)

## 2. Pilot v1 — Core, Money & Daily Value
### Auth & Onboarding
- [x] `POST /api/auth/login` (mobile + password + societySlug)
- [x] `POST /api/auth/accept-invite` (resident joins via invite code)
- [x] `GET /api/auth/me` (live session hydration)
- [x] Superadmin society onboarding, Chairman recovery, suspend/activate, & JSON export (`0005_superadmin.sql`, `/superadmin`)
- [x] Superadmin 2FA (TOTP authenticator with scannable QR code + 8 backup recovery codes), IP+account login rate-limiting (5 failed attempts -> 15m lock), & `token_version` session revocation on password reset (`0009_security_audit.sql`, `0010_bank_reconciliation.sql`)
- [ ] Committee 2FA UI in Profile (for Chairman & Treasurer) & Cloudflare Turnstile verification on login

### Flats & Members
- [x] `GET /api/flats` & `POST /api/flats` (wings/buildings optional) + Bulk CSV import (`POST /api/flats/import`)
- [x] `POST /api/flats/:id/invite` (generate invite code for owner/tenant)
- [x] Ownership transfer / Flat sale (`POST /api/flats/:id/transfer` + `ownership_history` + old owner revocation) & tenant move-out auto-expiry (`0004_residency_history.sql`)
- [x] Central Members Directory (`/members`) with Add / Edit (name, 10-digit Indian mobile, flat, role, password reset) & Delete (`directory.ts`) + 10-digit Indian mobile validation across all forms

### Maintenance Billing & UPI Receipts
- [x] `GET/POST/PATCH /api/billing/charge-heads` (equal / per_sqft / fixed + inline edit & active toggle UI)
- [x] `POST /api/billing/generate` (idempotent monthly bill generation + automatic arrears carry-forward & late penalty rules: fixed monthly / % interest / manual adjust)
- [x] `GET /api/billing/bills` (committee sees all; resident sees own flat only)
- [x] `POST /api/billing/payments` (resident submits 12-digit numeric UPI UTR + editable partial/full amount)
- [x] `POST /api/billing/payments/:id/verify` (chairman/treasurer approves/rejects + atomic slip number + clear self-flat vs self-submitter block messages + charge-head receipt breakup)
- [x] Defaulter report (`GET /api/billing/defaulters`) + CSV export & Paid Maintenance CSV/PDF export (committee-only)
- [x] Cron Trigger for monthly auto-billing (`30 18 * * *` UTC = 00:00 IST on 1st of month, guarded by `autoBillingEnabled` setting) + Duplicate UTR rejection + Self-verification block + Human-readable `audit_log` across billing, payments, reconciliation, expenses, notices, complaints, & members (`GET /api/directory/audit-log`, `GET /api/superadmin/audit-log`)

### Notices & Complaints
- [x] `GET/POST/DELETE /api/notices` (single-row notice + `notice_reads` + committee Seen/Unseen list + `expiresAt` auto-archive, auto-unpin & Bell cleanup; `0012_notice_expiry.sql`)
- [x] `GET/POST/DELETE /api/complaints` & `POST /api/complaints/:id/updates` (flat/creator/committee scoped + `complaint_reads` Seen/Unseen indicators + resident close/withdraw & committee delete)
- [x] R2 photo upload with automatic browser-side image compression + before/after Lightbox preview (`ImageUploadField`, `ProtectedImage`) for complaints, notices, expenses, & vendors (`POST /api/files/upload`, `GET /api/files/view/*`)

### Frontend (`web/`)
- [x] Vite + React + TypeScript + Tailwind v4 setup + `/api` dev proxy + `_redirects`
- [x] `authStore` (hydrates from `/api/auth/me`, safe base64url handling) & real role-based `ProtectedRoute`
- [x] Core pages: Refreshed Login, Dashboard, Flats, Billing & Payments, Notices, Complaints, Meetings, & 404 Not Found page + global `ConfirmModal` on all delete actions
- [x] **UI/UX Polish Pass:** Modern layout, dark sidebar + mobile/tablet slide-over drawer + mobile bottom tab bar, Light/Dark theme toggle, Notification Bell inbox, global Toast notifications, responsive card/table views, semantic status badges, empty/loading states
- [x] Important Contacts (`/contacts`) & Society Committee Directory (`/committee`) pages (`0002_contacts.sql`)
- [x] User Profile (`/profile`) with name, password change, & auto-compressed avatar upload (`0003_profile_reads.sql`)
- [x] Billing summary strip, period/status/flat filters, & pagination (`BillingPage`)
- [x] Printable receipt modal (`@media print`)
- [x] WhatsApp share links (`wa.me`) on bills, defaulter reminders, and notices
- [x] PWA manifest, custom PNG/SVG icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`), & service worker (`manifest.webmanifest`, `sw.js`)
- [x] Mobile-friendly bottom-sheet/modal forms across Flats, Expenses, Notices, Complaints, Contacts, Members, & Committee + full dark mode input polish + mobile input auto-zoom prevention (`16px`), equal-height Billing summary cards, mobile Billing/Defaulters cards, aligned disabled Delete button on Members Directory, & reliable mobile Notification mark-read
- [x] Modern Complaints split-pane inbox & WhatsApp-style chat-bubble UI (3s live polling, optimistic send, auto-scroll, full-screen mobile chat sheet)
- [x] English / Marathi (`EN / मराठी`) header toggle & translations (`langStore.ts`, `translations.ts`, `StatusBadge`)
- [x] Society Info banner, Edit modal, & Society Audit Log modal on Committee page (`GET/PATCH /api/directory/society`, `GET /api/directory/audit-log`)
- [x] Society-wise Audit Log modal & per-society filter on Superadmin console (`GET /api/superadmin/audit-log?societyId=`)

## 3. Pilot v1.1 — After 1 Billing Cycle Live
- [ ] Gate & Visitor passes (guard mobile-first screen, focus/visibility refresh)
- [x] Expenses & Vendor approvals (maker-checker: proposer cannot self-approve, can cancel own `proposed` expense; `0006_expenses.sql`)
- [ ] Amenity booking & Resident polls
- [x] CSV/Excel accountant exports & full society data export pack (`/expenses` + `/billing`)
- [x] Web Push (VAPID) notifications (`0007_push_subscriptions.sql`, pure WebCrypto sender, `sw.js` push handler, Profile & Bell opt-in)

## 4. Phase 2 — Scale & Compliance
- [x] Bank-statement CSV auto-reconciliation, oldest-bill-first allocation, overpayment advance carry-forward, learned payer mappings, rejected-payment reset, & pre-approval batch rollback (`0010_bank_reconciliation.sql`, `/api/billing/reconciliation`, `ReconciliationTab`)
- [x] Meetings (AGM/SGM minutes & resolutions) (`0008_meetings_support.sql`, `/api/meetings`, `/meetings`)
- [ ] Statutory registers & compliance calendar
- [x] Superadmin console (plan limits, usage counters, live support ticket chat) (`0008_meetings_support.sql`, `0011_support_chat_expenses_photo.sql`, `SupportChatModal`)

## 5. Deployment Checklist
- [x] `wrangler d1 create society-db` & update `api/wrangler.toml`
- [x] `wrangler secret put JWT_SECRET`, `VAPID_PUBLIC_KEY`, & `VAPID_PRIVATE_KEY`
- [x] `wrangler r2 bucket create society-files`
- [x] `wrangler d1 migrations apply society-db --remote` (`0000`–`0012`)
- [ ] **Pre-Launch Gate:** Opening balances / advance credit sign-off, dummy society full money-cycle rehearsal on deployed URLs, & fresh D1 restore drill from backup
- [x] `wrangler deploy` (API Worker — `society-api.srtechservices.workers.dev`)
- [x] Cloudflare Pages deploy for `web/` (`srtech-society.pages.dev`)

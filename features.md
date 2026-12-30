# Housing Society Management System — Features Overview

A multi-tenant Housing Society Portal built on Cloudflare's free-tier stack (**React + Vite + TypeScript** on Cloudflare Pages, **Hono + TypeScript** on Cloudflare Workers, **Cloudflare D1** with Drizzle ORM, **Cloudflare R2** for media, and **Web Push VAPID**).

---

## 1. Multi-Tenant Architecture & Security
- **Strict Society Isolation:** Single D1 database with `society_id` scoping on every tenant and child table; cross-society resource access returns `404` / `403`.
- **Role-Based Access Control (RBAC):** Supports `superadmin`, `chairman`, `secretary`, `treasurer`, `committee`, `manager`, `owner`, `tenant`, `family`, `guard`, `staff`, and `auditor`:
  - **Chairman / Secretary:** Society settings/UPI, Flats & CSV import, Members & Committee role management, Notices, Meetings, and Full Society Backup Pack.
  - **Chairman / Treasurer:** Billing generation, charge heads, penalty rules, payment verification, bank reconciliation, defaulters, and paid reports.
  - **Committee (`Chairman`, `Secretary`, `Treasurer`):** Complaints & Expenses (maker-checker).
- **Authentication & Session Security:**
  - `PBKDF2-SHA256` password hashing + `HS256` JWT tokens (Workers WebCrypto).
  - IP + account login rate-limiting (5 failed attempts → 15-minute lock).
  - `token_version` session revocation on password reset so old tokens are immediately invalidated.
  - **Superadmin 2FA:** TOTP authenticator setup with QR code and 8 single-use backup recovery codes.
- **Audit Logging:** Every sensitive action (billing, payment verification, reconciliation, flat transfers, member edits/deletes, expenses, logins) is recorded in `audit_log` and viewable in:
  - **Committee Audit Log** (`/committee` → Audit Log modal, paginated).
  - **Platform Audit Log** (`/superadmin` → Platform Audit Log modal with per-society filter, paginated).

---

## 2. Superadmin Console (`/superadmin`)
- **Society Onboarding & Management:** Create societies with initial Chairman + first flat, configure plans (`starter`, `growth`, `large`) with flat/member usage counters, and suspend/activate societies.
- **Chairman Recovery:** Select an existing chairman or create a replacement chairman with instant password reset.
- **Full Society JSON Export:** One-click export of a society's flats, members, bills, payments, notices, and complaints.
- **Live Support Inbox:** Two-way ticket chat (`SupportChatModal`) between society committees and platform superadmin.

---

## 3. Flats, Residency & Members Directory
- **Flats & Wings Management (`/flats`):**
  - Create flats with wing/building, floor, BHK type, area (sq.ft.), and parking slots.
  - **Bulk CSV Import** for onboarding multiple flats at once.
  - **Invite Codes:** Generate role-scoped invite codes for owners/tenants to self-register (`/accept-invite`).
  - **Ownership Transfer / Flat Sale:** Transfer flat ownership with `ownership_history` tracking and automatic revocation of the previous owner's access.
  - **Tenant Move-Out Expiry:** `tenant_history` and `validTo` auto-expiry.
- **Central Members Directory (`/members`):**
  - Paginated, searchable directory with role filters (`All`, `Owners`, `Tenants`, `Committee`, `Family`) and member profile avatars.
  - **10-Digit Indian Mobile Validation** across all member, contact, and onboarding forms.
  - Committee management (`Chairman`, `Secretary`, `Treasurer`): add members, edit name/mobile/flat/role, reset passwords, and remove members (with confirmation modal).
  - Privacy controls: resident phone numbers are visible to committee/managers or when opted-in (`directoryOptIn`).
- **Society Committee & Info (`/committee`):**
  - Society details banner (address, city, registration no., UPI ID) editable by office bearers.
  - Committee directory with profile photos and direct call links.
  - Platform Support ticket submission & live chat.
- **Important Contacts (`/contacts`):**
  - Emergency & service contacts (plumber, electrician, security, hospital, etc.) with 10-digit mobile validation.
  - Committee members can delete their own added contacts; office bearers can manage all.

---

## 4. Maintenance Billing, Payments & Reconciliation (`/billing`)
- **Charge Heads:** Configurable maintenance heads (`equal`, `per_sqft`, or `fixed` basis) with inline editing and active/inactive toggles.
- **Automated & Manual Bill Generation:**
  - Idempotent monthly bill generation per period (`YYYY-MM`).
  - Automatic arrears carry-forward and configurable late penalty rules (`none`, `fixed_monthly`, `percent_monthly`), due date mode, and grace days.
  - **Scheduled Cron Trigger:** Runs daily at `18:30 UTC` (`00:00 IST`) and auto-generates bills on the 1st of the month when `autoBillingEnabled` is enabled.
- **Resident Payment Submission & Verification:**
  - Residents view their flat's bills, pay via society UPI / bank / cheque / cash, and submit an editable partial/full amount with a 12-digit numeric UPI UTR.
  - **Treasurer / Chairman Verification:** Approve or reject payments with atomic sequential receipt/slip numbers (`slip_counters`), charge-head receipt breakup, oldest-bill-first allocation, partial payment tracking, and overpayment advance carry-forward (`advancePaise`).
  - **Safety Guards:** Duplicate UTR rejection and distinct self-flat vs self-submitter verification blocks.
- **Printable Receipts & WhatsApp Reminders:**
  - Print-ready receipt modal (`@media print`).
  - One-click WhatsApp share links (`wa.me`) for bills and defaulter reminders.
- **Defaulter Report & Accountant Exports:**
  - Real-time defaulter summary with CSV export.
  - **Paid Maintenance Export:** Month-wise paid flat details in both **CSV** and **PDF** (`PaidReportModal`).
- **Bank-Statement Auto-Reconciliation (`ReconciliationTab`):**
  - Browser-side CSV parsing (quoted narrations, Dr/Cr or signed amounts, Indian number formats, `DD/MM/YYYY`, `DD-MM-YYYY`, `YYYY-MM-DD`).
  - Saved per-society column mapping and duplicate-row protection via `line_hash`.
  - Confidence-based matching (`exact` UTR match, `high` learned `payer_mappings`, `medium` flat/name match) with review queue, bulk approval, manual assignment, ignore reasons, and pre-approval batch rollback.

---

## 5. Expenses & Vendor Approvals (`/expenses`)
- **Vendor Directory:** Maintain society vendors (category, mobile, GSTIN, optional photo/card).
- **Maker-Checker Expense Workflow:**
  - Any committee member can propose an expense with date, amount, category, vendor, note, and compressed receipt photo (and cancel their own `proposed` expense before review).
  - Another office bearer (`Chairman`, `Secretary`, or `Treasurer` — never the proposer) must approve/reject and mark paid.
  - Accountant CSV export of expenses.

---

## 6. Notices, Complaints & Meetings
- **Notices (`/notices`):**
  - Publish notices with category (`general`, `meeting`, `urgent`), audience targeting (`all`, `owners`, `tenants`), pinning, optional photo/circular attachment, and optional **Valid Until (`expiresAt`)** date.
  - **Auto-Archive & Auto-Unpin:** Expired notices move automatically to the `Archived` filter and stop counting as unread in the Notification Bell.
  - **Read Receipts:** Track `Seen X/Y` counts and committee `Seen` / `Unseen` member lists; edit and delete with confirmation modal; WhatsApp share for committee.
- **Complaints & Helpdesk (`/complaints`):**
  - Flat-scoped or common-area complaints with compressed photo upload, edit support, resident close/withdraw, and committee delete with confirmation modal.
  - **Modern Split-Pane & WhatsApp-Style Chat:** 3-second visibility-aware live polling, optimistic message sending, status updates (`open`, `in_progress`, `resolved`), and `Seen` / `Unseen` indicators.
- **Meetings & Resolutions (`/meetings`):**
  - Schedule AGM, SGM, or Committee meetings and record attendance, agenda, Minutes of Meeting (MoM), and passed resolutions.
  - Share meeting summaries via WhatsApp; edit and delete with confirmation modal.

---

## 7. Notifications, Media, PWA & UI/UX
- **Notification Bell & Web Push (VAPID):**
  - In-app Notification Bell inbox aggregating unread notices, unpaid flat bills, pending payment verifications, and open complaints, with individual and mark-all-read sync.
  - **Web Push Notifications:** Pure WebCrypto VAPID sender + service worker (`sw.js`) lock-screen notifications for new bills, verified payments, urgent notices, and complaint updates.
- **Media Uploads & Previews:**
  - Browser-side automatic image compression before uploading to Cloudflare R2.
  - Authenticated image proxy (`/api/files/view/*`) and `ProtectedImage` lightbox preview across complaints, notices, expenses, vendors, and user profile avatars.
- **User Profile (`/profile`):**
  - Update name, 10-digit mobile number, password, and profile avatar.
- **Bilingual UI (`EN / मराठी`):**
  - Header language switcher translating core navigation, status badges, and primary screens between English and Marathi.
- **Responsive Design, Dark Mode & PWA:**
  - Light/Dark theme toggle, mobile bottom navigation bar, mobile-friendly modal/sheet forms, `16px` mobile inputs to prevent iOS auto-zoom, global `ConfirmModal` for all destructive actions, 404 Not Found page, and installable PWA (`manifest.webmanifest`, custom icons, `sw.js`).

---

## 8. Performance & Resource Optimization
- **Database Indexing (`0013_indexes.sql`):** Composite SQLite/D1 indexes on hot query, filter, and sort columns across `bills`, `payments`, `payment_allocations`, `complaints`, `notices`, `notice_reads`, `expenses`, `audit_log`, `support_tickets`, and `society_members`.
- **Server-Side Pagination:** `page` + `limit` + `offset` with SQL-level `COUNT(*)` and filtering across Bills, Payments, Notices, Complaints, Expenses, Meetings, Members Directory, Committee Audit Log, and Superadmin Audit Log/Support.
- **Visibility-Aware Polling:** Live chat and notification polling automatically pauses when the browser tab is hidden and refreshes immediately when the user returns.
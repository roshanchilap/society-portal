import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const societies = sqliteTable("societies", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  address: text("address").notNull().default(""),
  city: text("city").notNull().default(""),
  registrationNo: text("registration_no"),
  upiId: text("upi_id"),
  plan: text("plan").notNull().default("starter"), // starter | growth | large
  status: text("status").notNull().default("active"), // trial | active | suspended
  settingsJson: text("settings_json").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
});

export const buildings = sqliteTable(
  "buildings",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
  },
  (t) => [index("idx_buildings_society").on(t.societyId)],
);

export const flats = sqliteTable(
  "flats",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    buildingId: text("building_id").references(() => buildings.id, {
      onDelete: "set null",
    }),
    flatNo: text("flat_no").notNull(),
    floor: integer("floor").notNull().default(0),
    type: text("type").notNull().default("2BHK"),
    areaSqft: integer("area_sqft").notNull().default(0),
    parkingSlots: integer("parking_slots").notNull().default(0),
    advancePaise: integer("advance_paise").notNull().default(0),
    pendingDebitPaise: integer("pending_debit_paise").notNull().default(0),
    status: text("status").notNull().default("occupied"), // occupied | vacant
    deletedAt: text("deleted_at"),
  },
  (t) => [
    uniqueIndex("uq_flats_society_no").on(t.societyId, t.buildingId, t.flatNo),
    index("idx_flats_society").on(t.societyId),
  ],
);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  mobile: text("mobile").notNull().unique(),
  name: text("name").notNull(),
  nameMr: text("name_mr"),
  passwordHash: text("password_hash").notNull(),
  avatarKey: text("avatar_key"),
  isSuperadmin: integer("is_superadmin", { mode: "boolean" }).notNull().default(false),
  tokenVersion: integer("token_version").notNull().default(1),
  totpSecret: text("totp_secret"),
  totpBackupCodesJson: text("totp_backup_codes_json"),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  status: text("status").notNull().default("active"), // active | disabled
  lastLoginAt: text("last_login_at"),
  createdAt: text("created_at").notNull(),
});

export const societyMembers = sqliteTable(
  "society_members",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    flatId: text("flat_id").references(() => flats.id, { onDelete: "set null" }),
    role: text("role").notNull(), // chairman|secretary|treasurer|committee|manager|owner|tenant|family|guard|staff|auditor
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    validFrom: text("valid_from").notNull(),
    validTo: text("valid_to"), // tenant auto-expiry
    directoryOptIn: integer("directory_opt_in", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (t) => [
    uniqueIndex("uq_member_society_user").on(t.societyId, t.userId),
    index("idx_members_society_flat").on(t.societyId, t.flatId),
  ],
);

export const invites = sqliteTable(
  "invites",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id").references(() => flats.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    role: text("role").notNull(),
    intendedMobile: text("intended_mobile"),
    expiresAt: text("expires_at").notNull(),
    usedBy: text("used_by").references(() => users.id),
    usedAt: text("used_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_invites_society_code").on(t.societyId, t.codeHash)],
);

export const chargeHeads = sqliteTable(
  "charge_heads",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    basis: text("basis").notNull().default("equal"), // equal | per_sqft | fixed
    defaultAmountPaise: integer("default_amount_paise").notNull().default(0),
    fund: text("fund").notNull().default("general"), // general | sinking | repair | reserve
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("idx_charge_heads_society").on(t.societyId)],
);

export const bills = sqliteTable(
  "bills",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id")
      .notNull()
      .references(() => flats.id, { onDelete: "restrict" }),
    period: text("period").notNull(), // YYYY-MM
    billNo: text("bill_no").notNull(),
    totalPaise: integer("total_paise").notNull(),
    arrearsPaise: integer("arrears_paise").notNull().default(0),
    interestPaise: integer("interest_paise").notNull().default(0),
    paidPaise: integer("paid_paise").notNull().default(0),
    advanceAppliedPaise: integer("advance_applied_paise").notNull().default(0),
    penaltyAppliedAt: text("penalty_applied_at"),
    dueDate: text("due_date").notNull(),
    status: text("status").notNull().default("issued"), // issued | part_paid | paid | overdue | cancelled
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_bills_society_flat_period").on(t.societyId, t.flatId, t.period),
    index("idx_bills_society_period").on(t.societyId, t.period),
  ],
);

export const billItems = sqliteTable(
  "bill_items",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    billId: text("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "cascade" }),
    chargeHeadId: text("charge_head_id").references(() => chargeHeads.id),
    description: text("description").notNull(),
    amountPaise: integer("amount_paise").notNull(),
  },
  (t) => [index("idx_bill_items_society_bill").on(t.societyId, t.billId)],
);

export const payments = sqliteTable(
  "payments",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id")
      .notNull()
      .references(() => flats.id, { onDelete: "restrict" }),
    billId: text("bill_id").references(() => bills.id, { onDelete: "set null" }),
    amountPaise: integer("amount_paise").notNull(),
    method: text("method").notNull().default("upi"), // upi | cash | cheque | bank
    utr: text("utr"),
    bankTxnDate: text("bank_txn_date"),
    status: text("status").notNull().default("submitted"), // submitted | verified | rejected
    proofKey: text("proof_key"),
    submittedBy: text("submitted_by")
      .notNull()
      .references(() => users.id),
    verifiedBy: text("verified_by").references(() => users.id),
    verifiedAt: text("verified_at"),
    receiptNo: text("receipt_no"),
    receiptSnapshotJson: text("receipt_snapshot_json"),
    note: text("note"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_payments_society_status").on(t.societyId, t.status),
    uniqueIndex("uq_payments_active_utr")
      .on(t.societyId, sql`lower(trim(${t.utr}))`)
      .where(sql`${t.utr} IS NOT NULL AND trim(${t.utr}) != '' AND ${t.status} IN ('submitted', 'verified')`),
  ],
);

export const paymentAllocations = sqliteTable(
  "payment_allocations",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    billId: text("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "cascade" }),
    amountPaise: integer("amount_paise").notNull(),
  },
  (t) => [index("idx_alloc_society_payment").on(t.societyId, t.paymentId)],
);

export const slipCounters = sqliteTable(
  "slip_counters",
  {
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    lastSeq: integer("last_seq").notNull().default(0),
  },
  (t) => [uniqueIndex("uq_slip_counter_society_year").on(t.societyId, t.year)],
);

export const notices = sqliteTable(
  "notices",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    category: text("category").notNull().default("general"), // general | meeting | urgent
    audience: text("audience").notNull().default("all"), // all | committee | owners | tenants
    attachmentKey: text("attachment_key"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    expiresAt: text("expires_at"),
    publishedBy: text("published_by")
      .notNull()
      .references(() => users.id),
    publishedAt: text("published_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [index("idx_notices_society_pub").on(t.societyId, t.publishedAt)],
);

export const noticeReads = sqliteTable(
  "notice_reads",
  {
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    noticeId: text("notice_id")
      .notNull()
      .references(() => notices.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: text("read_at").notNull(),
  },
  (t) => [uniqueIndex("uq_notice_read").on(t.societyId, t.noticeId, t.userId)],
);

export const noticeInvitees = sqliteTable(
  "notice_invitees",
  {
    id: text("id").primaryKey(),
    noticeId: text("notice_id")
      .notNull()
      .references(() => notices.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_notice_invitee_pair").on(t.noticeId, t.userId),
    index("idx_notice_invitees_society_notice").on(t.societyId, t.noticeId),
  ],
);

export const complaints = sqliteTable(
  "complaints",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id").references(() => flats.id, { onDelete: "set null" }),
    category: text("category").notNull().default("general"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    photoKey: text("photo_key"),
    status: text("status").notNull().default("open"), // open | assigned | in_progress | resolved | closed
    assignedTo: text("assigned_to").references(() => users.id),
    rating: integer("rating"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_complaints_society_status").on(t.societyId, t.status)],
);

export const complaintUpdates = sqliteTable(
  "complaint_updates",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    complaintId: text("complaint_id")
      .notNull()
      .references(() => complaints.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    note: text("note").notNull(),
    statusChange: text("status_change"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_complaint_updates_society").on(t.societyId, t.complaintId)],
);

export const complaintReads = sqliteTable(
  "complaint_reads",
  {
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    complaintId: text("complaint_id")
      .notNull()
      .references(() => complaints.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: text("read_at").notNull(),
  },
  (t) => [uniqueIndex("uq_complaint_read").on(t.societyId, t.complaintId, t.userId)],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    diffJson: text("diff_json"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_audit_society_created").on(t.societyId, t.createdAt)],
);

export const societyContacts = sqliteTable(
  "society_contacts",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category").notNull().default("utility"), // utility | emergency | vendor | medical
    phone: text("phone").notNull(),
    notes: text("notes"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_contacts_society").on(t.societyId)],
);

export const ownershipHistory = sqliteTable(
  "ownership_history",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id")
      .notNull()
      .references(() => flats.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    note: text("note"),
  },
  (t) => [index("idx_ownership_flat").on(t.societyId, t.flatId)],
);

export const tenantHistory = sqliteTable(
  "tenant_history",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id")
      .notNull()
      .references(() => flats.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    note: text("note"),
  },
  (t) => [index("idx_tenant_flat").on(t.societyId, t.flatId)],
);

export const vendors = sqliteTable(
  "vendors",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category").notNull().default("maintenance"),
    mobile: text("mobile"),
    gstin: text("gstin"),
    photoKey: text("photo_key"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_vendors_society").on(t.societyId)],
);

export const expenses = sqliteTable(
  "expenses",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    vendorId: text("vendor_id").references(() => vendors.id, { onDelete: "set null" }),
    category: text("category").notNull().default("maintenance"),
    title: text("title").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    expenseDate: text("expense_date").notNull(),
    paymentMode: text("payment_mode").notNull().default("bank"), // bank | cash
    status: text("status").notNull().default("proposed"), // proposed | approved | paid | rejected
    note: text("note"),
    receiptKey: text("receipt_key"),
    proposedBy: text("proposed_by")
      .notNull()
      .references(() => users.id),
    approvedBy: text("approved_by").references(() => users.id),
    approvedAt: text("approved_at"),
    paidAt: text("paid_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_expenses_society_status").on(t.societyId, t.status)],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_push_endpoint").on(t.endpoint),
    index("idx_push_society_user").on(t.societyId, t.userId),
  ],
);

export const meetings = sqliteTable(
  "meetings",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    meetingType: text("meeting_type").notNull().default("agm"), // agm | sgm | committee
    meetingDate: text("meeting_date").notNull(), // YYYY-MM-DD
    meetingTime: text("meeting_time"), // HH:MM (optional)
    location: text("location").notNull().default("Society Clubhouse"),
    status: text("status").notNull().default("scheduled"), // scheduled | completed | cancelled
    agenda: text("agenda").notNull().default(""),
    minutes: text("minutes").notNull().default(""),
    resolutions: text("resolutions").notNull().default(""),
    attendeesCount: integer("attendees_count").notNull().default(0),
    audience: text("audience").notNull().default("all"), // all | committee | selected
    publishMinutesToAll: integer("publish_minutes_to_all", { mode: "boolean" })
      .notNull()
      .default(false),
    attachmentKey: text("attachment_key"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_meetings_society_date").on(t.societyId, t.meetingDate)],
);

export const meetingInvitees = sqliteTable(
  "meeting_invitees",
  {
    id: text("id").primaryKey(),
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    rsvpStatus: text("rsvp_status"), // attending | not_attending | null
    seenAt: text("seen_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_meeting_invitees_meeting_user").on(t.meetingId, t.userId),
    index("idx_meeting_invitees_society_user").on(t.societyId, t.userId),
  ],
);

export const supportTickets = sqliteTable(
  "support_tickets",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    priority: text("priority").notNull().default("normal"), // normal | urgent
    status: text("status").notNull().default("open"), // open | in_progress | resolved
    adminReply: text("admin_reply"),
    repliedBy: text("replied_by").references(() => users.id),
    repliedAt: text("replied_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_support_status_created").on(t.status, t.createdAt)],
);

export const supportMessages = sqliteTable(
  "support_messages",
  {
    id: text("id").primaryKey(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
    senderId: text("sender_id")
      .notNull()
      .references(() => users.id),
    senderRole: text("sender_role").notNull().default("society"), // society | superadmin
    message: text("message").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_support_msg_ticket").on(t.ticketId, t.createdAt)],
);

export const loginAttempts = sqliteTable("login_attempts", {
  key: text("key").primaryKey(),
  attempts: integer("attempts").notNull().default(0),
  lockedUntil: text("locked_until"),
  updatedAt: text("updated_at").notNull(),
});

export const bankImports = sqliteTable(
  "bank_imports",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    fileName: text("file_name").notNull(),
    periodFrom: text("period_from").notNull(),
    periodTo: text("period_to").notNull(),
    rowsTotal: integer("rows_total").notNull().default(0),
    rowsNew: integer("rows_new").notNull().default(0),
    rowsDuplicate: integer("rows_duplicate").notNull().default(0),
    rowsMatched: integer("rows_matched").notNull().default(0),
    status: text("status").notNull().default("applied"), // applied | rolled_back
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_bank_imports_society").on(t.societyId, t.createdAt)],
);

export const bankTransactions = sqliteTable(
  "bank_transactions",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    importId: text("import_id")
      .notNull()
      .references(() => bankImports.id, { onDelete: "cascade" }),
    txnDate: text("txn_date").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    direction: text("direction").notNull().default("credit"), // credit | debit
    narration: text("narration").notNull(),
    utr: text("utr"),
    payerKey: text("payer_key"),
    lineHash: text("line_hash").notNull(),
    matchStatus: text("match_status").notNull().default("unmatched"), // unmatched | suggested | matched | ignored
    matchConfidence: text("match_confidence").notNull().default("none"), // exact | high | medium | none
    suggestedFlatId: text("suggested_flat_id").references(() => flats.id, {
      onDelete: "set null",
    }),
    suggestedPaymentId: text("suggested_payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    candidateFlatsJson: text("candidate_flats_json"),
    matchedFlatId: text("matched_flat_id").references(() => flats.id, { onDelete: "set null" }),
    matchedPaymentId: text("matched_payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    matchedExpenseId: text("matched_expense_id").references(() => expenses.id, {
      onDelete: "set null",
    }),
    // Expense state before debit match, restored exactly on unmatch (0026)
    matchedExpensePrevStatus: text("matched_expense_prev_status"),
    matchedExpensePrevPaidAt: text("matched_expense_prev_paid_at"),
    ignoreReason: text("ignore_reason"),
    matchedBy: text("matched_by").references(() => users.id),
    matchedAt: text("matched_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_bank_txn_hash").on(t.societyId, t.lineHash),
    index("idx_bank_txn_import").on(t.societyId, t.importId),
    index("idx_bank_txn_status").on(t.societyId, t.matchStatus),
    uniqueIndex("uq_bank_txn_matched_utr")
      .on(t.societyId, sql`lower(trim(${t.utr}))`)
      .where(sql`${t.utr} IS NOT NULL AND trim(${t.utr}) != '' AND ${t.matchStatus} = 'matched'`),
    uniqueIndex("uq_bank_txn_matched_expense")
      .on(t.societyId, t.matchedExpenseId)
      .where(sql`${t.matchedExpenseId} IS NOT NULL AND ${t.matchStatus} = 'matched'`),
  ],
);

export const payerMappings = sqliteTable(
  "payer_mappings",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    payerKey: text("payer_key").notNull(),
    flatId: text("flat_id")
      .notNull()
      .references(() => flats.id, { onDelete: "cascade" }),
    confirmedCount: integer("confirmed_count").notNull().default(1),
    lastSeenAt: text("last_seen_at").notNull(),
  },
  (t) => [uniqueIndex("uq_payer_mapping_flat").on(t.societyId, t.payerKey, t.flatId)],
);

export const monthClosings = sqliteTable(
  "month_closings",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    period: text("period").notNull(),
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("proposed"), // proposed | approved | superseded
    totalsJson: text("totals_json").notNull(),
    flatSnapshotsJson: text("flat_snapshots_json").notNull(),
    proposedBy: text("proposed_by")
      .notNull()
      .references(() => users.id),
    proposedAt: text("proposed_at").notNull(),
    approvedBy: text("approved_by").references(() => users.id),
    approvedAt: text("approved_at"),
    reopenedBy: text("reopened_by").references(() => users.id),
    reopenedAt: text("reopened_at"),
    reopenReason: text("reopen_reason"),
  },
  (t) => [
    uniqueIndex("uq_month_closings_period_version").on(t.societyId, t.period, t.version),
    index("idx_month_closings_society_period").on(t.societyId, t.period, t.status),
  ],
);

export const billingAdjustments = sqliteTable(
  "billing_adjustments",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id").references(() => flats.id, { onDelete: "set null" }),
    targetFlatId: text("target_flat_id").references(() => flats.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // advance_refund | advance_transfer | reversal | credit_adjustment | debit_adjustment
    targetPeriod: text("target_period"),
    openPeriod: text("open_period").notNull(),
    originalPaymentId: text("original_payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    amountPaise: integer("amount_paise").notNull(),
    advanceDeltaPaise: integer("advance_delta_paise").notNull().default(0),
    // Period whose bill generation consumed this pending debit; NULL = still pending (0026)
    pendingDebitAppliedPeriod: text("pending_debit_applied_period"),
    paymentMode: text("payment_mode").notNull().default("bank"), // bank | cash
    reason: text("reason").notNull(),
    status: text("status").notNull().default("proposed"), // proposed | approved | rejected
    proposedBy: text("proposed_by")
      .notNull()
      .references(() => users.id),
    proposedAt: text("proposed_at").notNull(),
    approvedBy: text("approved_by").references(() => users.id),
    approvedAt: text("approved_at"),
  },
  (t) => [index("idx_billing_adj_society").on(t.societyId, t.status, t.openPeriod)],
);

export const letterSequences = sqliteTable(
  "letter_sequences",
  {
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    lastSeq: integer("last_seq").notNull().default(0),
  },
  (t) => [uniqueIndex("uq_letter_seq_soc_year").on(t.societyId, t.year)],
);

export const documentRequests = sqliteTable(
  "document_requests",
  {
    id: text("id").primaryKey(),
    societyId: text("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    flatId: text("flat_id").references(() => flats.id, { onDelete: "set null" }),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    docType: text("doc_type").notNull(),
    language: text("language").notNull().default("en"), // en | mr
    reason: text("reason").notNull(),
    detailsJson: text("details_json").notNull().default("{}"),
    status: text("status").notNull().default("pending_review"), // pending_review | reviewed | approved | rejected | cancelled
    duesPaiseAtReview: integer("dues_paise_at_review"),
    duesOverrideReason: text("dues_override_reason"),
    reviewNote: text("review_note"),
    reviewedBy: text("reviewed_by").references(() => users.id),
    reviewedAt: text("reviewed_at"),
    approvedBy: text("approved_by").references(() => users.id),
    approvedByName: text("approved_by_name"),
    approvedByRole: text("approved_by_role"),
    approvedAt: text("approved_at"),
    rejectedBy: text("rejected_by").references(() => users.id),
    rejectedAt: text("rejected_at"),
    rejectReason: text("reject_reason"),
    referenceNo: text("reference_no"),
    reservedRefNo: text("reserved_ref_no"),
    snapshotSha256: text("snapshot_sha256"),
    issuedAt: text("issued_at"),
    letterSnapshotJson: text("letter_snapshot_json"),
    pdfKey: text("pdf_key"),
    pdfVersion: integer("pdf_version").notNull().default(0),
    pdfSha256: text("pdf_sha256"),
    pdfPageCount: integer("pdf_page_count"),
    pdfIntegrityStatus: text("pdf_integrity_status"), // verified | legacy_verified | pdf_missing
    legacyVerifiedAt: text("legacy_verified_at"),
    verifyToken: text("verify_token"),
    pdfHistoryJson: text("pdf_history_json").notNull().default("[]"),
    cancelledBy: text("cancelled_by").references(() => users.id),
    cancelledAt: text("cancelled_at"),
    cancelReason: text("cancel_reason"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_doc_req_society_ref")
      .on(t.societyId, t.referenceNo)
      .where(sql`${t.referenceNo} IS NOT NULL`),
    uniqueIndex("uq_doc_req_verify_token")
      .on(t.verifyToken)
      .where(sql`${t.verifyToken} IS NOT NULL`),
    index("idx_doc_req_society_status").on(t.societyId, t.status, t.createdAt),
    index("idx_doc_req_society_user").on(t.societyId, t.requestedBy, t.createdAt),
  ],
);

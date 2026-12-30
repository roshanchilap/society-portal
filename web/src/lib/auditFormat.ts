export interface AuditLogEntry {
  id: string;
  action: string;
  entity: string;
  entityId: string;
  diffJson: string | null;
  createdAt: string;
  actorName: string;
  actorRole?: string | null;
  societyName?: string | null;
}

const ACTION_LABELS: Record<string, string> = {
  "payment.submit": "Payment Submitted",
  "payment.verify": "Payment Verified",
  "payment.reject": "Payment Rejected",
  "payment.reverse": "Verified Payment Reversed",
  "billing.generate": "Monthly Bills Generated",
  "billing.cron_generate": "Auto Monthly Bills Generated",
  "billing.settings_update": "Penalty / Billing Settings Updated",
  "billing.penalty_add": "Late Penalty Added",
  "billing.penalty_auto": "Auto Late Penalty Applied",
  "billing.penalty_waive": "Penalty Waived",
  "billing.adjustment_propose": "Adjustment Proposed",
  "billing.adjustment_approve": "Adjustment Approved",
  "billing.adjustment_reject": "Adjustment Rejected",
  "billing.adjustment_cancel": "Adjustment Cancelled",
  "month_close.propose": "Month Close Proposed",
  "month_close.opening_propose": "Opening Balances Proposed",
  "month_close.approve": "Month Closed & Locked",
  "month_close.reject": "Month Close Rejected",
  "month_close.cancel": "Month Close Proposal Cancelled",
  "month_close.reopen": "Closed Month Reopened",
  "month_close.recalculate": "Closed Month Snapshot Recalculated",
  "reconciliation.import": "Bank Statement Imported",
  "reconciliation.approve": "Bank Match Approved",
  "reconciliation.ignore": "Bank Transaction Ignored",
  "reconciliation.rollback": "Bank Import Rolled Back",
  "expense.propose": "Expense Proposed",
  "expense.approve": "Expense Approved",
  "expense.reject": "Expense Rejected",
  "expense.paid": "Expense Marked Paid",
  "expense.cancel": "Expense Cancelled",
  "notice.publish": "Notice Published",
  "notice.update": "Notice Updated",
  "notice.delete": "Notice Deleted",
  "complaint.create": "Complaint Created",
  "complaint.update": "Complaint Edited",
  "complaint.status": "Complaint Status Updated",
  "complaint.reply": "Complaint Reply",
  "complaint.delete": "Complaint Deleted",
  "meeting.create": "Meeting Scheduled",
  "meeting.delete": "Meeting Deleted",
  "member.add": "Member Added",
  "member.update": "Member Updated",
  "member.delete": "Member Removed",
  "flat.create": "Flat Added",
  "flat.import": "Flats Bulk Imported",
  "flat.update": "Flat Updated",
  "flat.delete": "Flat Deleted",
  "flat.transfer": "Flat Ownership Transferred",
  "auth.login": "User Signed In",
  "auth.password_reset": "Password Reset",
  "auth.forgot_password_request": "Password Reset Requested",
  "society.create": "Society Onboarded",
  "society.suspend": "Society Suspended",
  "society.activate": "Society Activated",
  "society.plan_change": "Society Plan Changed",
  "society.delete": "Society Offboarded / Deleted",
};

function fmtRupees(paise: unknown): string | null {
  const n = Number(paise);
  if (!Number.isFinite(n)) return null;
  return `₹${(n / 100).toLocaleString("en-IN")}`;
}

export function formatAuditLog(log: AuditLogEntry): { title: string; summary: string } {
  const title = ACTION_LABELS[log.action] || log.action.replace(/[._]/g, " ");
  if (!log.diffJson) {
    return { title, summary: `${log.entity}` };
  }

  try {
    const diff = JSON.parse(log.diffJson) as Record<string, unknown>;
    const parts: string[] = [];
    if (diff.receiptNo) parts.push(`Receipt ${diff.receiptNo}`);
    if (diff.flatNo) parts.push(`Flat ${diff.flatNo}`);
    if (diff.period) parts.push(`Period ${diff.period}`);
    if (diff.generatedCount !== undefined) parts.push(`${diff.generatedCount} bill(s)`);
    if (diff.title) parts.push(`"${String(diff.title)}"`);
    if (diff.status) parts.push(`Status: ${String(diff.status).replace(/_/g, " ")}`);
    const amt = fmtRupees(diff.amountPaise);
    if (amt) parts.push(amt);
    const oldBal = fmtRupees(diff.oldBalancePaise);
    const newBal = fmtRupees(diff.newBalancePaise);
    if (oldBal && newBal) parts.push(`Balance: ${oldBal} → ${newBal}`);
    if (diff.utr) parts.push(`UTR ${diff.utr}`);
    if (diff.fileName) parts.push(`File: ${diff.fileName}`);
    if (diff.rowsNew !== undefined) parts.push(`${diff.rowsNew} new`);
    if (diff.rowsDuplicate) parts.push(`${diff.rowsDuplicate} duplicate(s)`);
    if (diff.name) parts.push(String(diff.name));
    if (diff.role) parts.push(`Role: ${diff.role}`);
    if (diff.reason) parts.push(`Reason: ${diff.reason}`);
    if (diff.note) parts.push(`Note: ${diff.note}`);

    return {
      title,
      summary: parts.length > 0 ? parts.join(" · ") : `${log.entity}`,
    };
  } catch {
    return { title, summary: log.entity };
  }
}

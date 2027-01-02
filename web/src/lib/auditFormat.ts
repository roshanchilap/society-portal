import { formatDate, getLocale } from "./format";
import { translateRole, translateStatus, type Lang } from "../store/langStore";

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

const ACTION_LABELS: Record<string, { en: string; mr: string }> = {
  "payment.submit": { en: "Payment Submitted", mr: "पेमेंट सादर केले" },
  "payment.verify": { en: "Payment Verified", mr: "पेमेंट मंजूर केले" },
  "payment.reject": { en: "Payment Rejected", mr: "पेमेंट नाकारले" },
  "payment.reverse": { en: "Verified Payment Reversed", mr: "मंजूर पेमेंट उलटवले" },
  "billing.generate": { en: "Monthly Bills Generated", mr: "मासिक बिले तयार केली" },
  "billing.skipped_month_override": { en: "Skipped-Month Bill Override", mr: "मागील महिना खुला असताना बिल तयार" },
  "billing.cron_generate": { en: "Auto Monthly Bills Generated", mr: "स्वयंचलित मासिक बिले तयार" },
  "billing.cron_skip": { en: "Auto Billing Skipped (Previous Month Open)", mr: "स्वयंचलित बिल वगळले (मागील महिना खुला)" },
  "billing.cron_gap": { en: "Auto Billing Gap — Close Months Sequentially", mr: "स्वयंचलित बिल अंतर — महिने क्रमाने बंद करा" },
  "billing.cron_error": { en: "Auto Billing Error", mr: "स्वयंचलित बिल त्रुटी" },
  "billing.settings_update": { en: "Penalty / Billing Settings Updated", mr: "दंड / बिलिंग नियम बदलले" },
  "billing.charge_head_create": { en: "Charge Head Added", mr: "शुल्क प्रकार जोडला" },
  "billing.charge_head_update": { en: "Charge Head Updated", mr: "शुल्क प्रकार बदलला" },
  "billing.charge_head_enable": { en: "Charge Head Enabled", mr: "शुल्क प्रकार सुरू केला" },
  "billing.charge_head_disable": { en: "Charge Head Disabled", mr: "शुल्क प्रकार बंद केला" },
  "billing.penalty_add": { en: "Late Penalty Added", mr: "विलंब दंड जोडला" },
  "billing.penalty_auto": { en: "Auto Late Penalty Applied", mr: "स्वयंचलित विलंब दंड लागू" },
  "billing.penalty_waive": { en: "Penalty Waived", mr: "दंड माफ केला" },
  "billing.adjustment_propose": { en: "Adjustment Proposed", mr: "दुरुस्ती प्रस्तावित केली" },
  "billing.adjustment_approve": { en: "Adjustment Approved", mr: "दुरुस्ती मंजूर केली" },
  "billing.adjustment_reject": { en: "Adjustment Rejected", mr: "दुरुस्ती नाकारली" },
  "billing.adjustment_cancel": { en: "Adjustment Cancelled", mr: "दुरुस्ती रद्द केली" },
  "month_close.propose": { en: "Month Close Proposed", mr: "महिना बंद प्रस्तावित" },
  "month_close.skipped_month_override": { en: "Skipped-Month Close Override", mr: "मागील महिना खुला असताना बंद प्रस्ताव" },
  "month_close.opening_propose": { en: "Opening Balances Proposed", mr: "प्रारंभिक शिल्लक प्रस्तावित" },
  "month_close.approve": { en: "Month Closed & Locked", mr: "महिना बंद व लॉक केला" },
  "month_close.reject": { en: "Month Close Rejected", mr: "महिना बंद नाकारले" },
  "month_close.cancel": { en: "Month Close Proposal Cancelled", mr: "महिना बंद प्रस्ताव रद्द" },
  "month_close.reopen": { en: "Closed Month Reopened", mr: "बंद महिना पुन्हा उघडला" },
  "month_close.recalculate": { en: "Closed Month Snapshot Recalculated", mr: "महिना आकडेवारी पुन्हा मोजली" },
  "reconciliation.import": { en: "Bank Statement Imported", mr: "बँक स्टेटमेंट आयात केले" },
  "reconciliation.mapping_update": { en: "Bank CSV Mapping Updated", mr: "बँक CSV मॅपिंग बदलले" },
  "reconciliation.approve": { en: "Bank Match Approved", mr: "बँक जुळवणी मंजूर" },
  "reconciliation.ignore": { en: "Bank Transaction Ignored", mr: "बँक व्यवहार दुर्लक्षित केला" },
  "reconciliation.unignore": { en: "Bank Transaction Restored", mr: "बँक व्यवहार पुन्हा सक्रिय केला" },
  "reconciliation.debit_match_expense": { en: "Bank Debit Matched to Expense", mr: "बँक खर्च जुळवला" },
  "reconciliation.debit_categorize": { en: "Bank Debit Categorized", mr: "बँक खर्च वर्गवारी केली" },
  "reconciliation.debit_unmatch": { en: "Bank Debit Unmatched", mr: "बँक खर्च जुळवणी काढली" },
  "reconciliation.rollback": { en: "Bank Import Rolled Back", mr: "बँक आयात मागे घेतले" },
  "vendor.create": { en: "Vendor Added", mr: "विक्रेता जोडला" },
  "expense.propose": { en: "Expense Proposed", mr: "खर्च प्रस्तावित केला" },
  "expense.approve": { en: "Expense Approved", mr: "खर्च मंजूर केला" },
  "expense.reject": { en: "Expense Rejected", mr: "खर्च नाकारला" },
  "expense.paid": { en: "Expense Marked Paid", mr: "खर्च भरला म्हणून नोंदवला" },
  "expense.cancel": { en: "Expense Cancelled", mr: "खर्च रद्द केला" },
  "notice.publish": { en: "Notice Published", mr: "सूचना प्रसिद्ध केली" },
  "notice.update": { en: "Notice Updated", mr: "सूचना बदलली" },
  "notice.delete": { en: "Notice Deleted", mr: "सूचना हटवली" },
  "complaint.create": { en: "Complaint Created", mr: "तक्रार नोंदवली" },
  "complaint.update": { en: "Complaint Edited", mr: "तक्रार सुधारली" },
  "complaint.status": { en: "Complaint Status Updated", mr: "तक्रारीची स्थिती बदलली" },
  "complaint.reply": { en: "Complaint Reply", mr: "तक्रारीवर उत्तर" },
  "complaint.delete": { en: "Complaint Deleted", mr: "तक्रार हटवली" },
  "meeting.create": { en: "Meeting Scheduled", mr: "सभा नियोजित केली" },
  "meeting.update": { en: "Meeting Updated", mr: "सभा माहिती बदलली" },
  "meeting.rsvp": { en: "Meeting RSVP", mr: "सभा उपस्थिती प्रतिसाद" },
  "meeting.reopen": { en: "Meeting Reopened", mr: "सभा पुन्हा उघडली" },
  "meeting.delete": { en: "Meeting Deleted", mr: "सभा हटवली" },
  "document.letterhead_update": { en: "Letterhead Settings Updated", mr: "लेटरहेड सेटिंग्ज बदलली" },
  "document.asset_upload": { en: "Letterhead / Seal / Signature Uploaded", mr: "लेटरहेड / शिक्का / स्वाक्षरी अपलोड" },
  "document.request_create": { en: "Document Request Submitted", mr: "कागदपत्र विनंती केली" },
  "document.request_review": { en: "Document Request Reviewed", mr: "कागदपत्र विनंती तपासली" },
  "document.approve": { en: "Official Letter Issued", mr: "अधिकृत पत्र जारी केले" },
  "document.pdf_upload": { en: "Letter PDF Saved", mr: "पत्र PDF जतन केले" },
  "document.pdf_regenerate": { en: "Letter PDF Regenerated", mr: "पत्र PDF पुन्हा तयार केले" },
  "document.reject": { en: "Document Request Rejected", mr: "कागदपत्र विनंती नाकारली" },
  "document.cancel": { en: "Issued Letter Cancelled", mr: "जारी केलेले पत्र रद्द केले" },
  "contact.create": { en: "Important Contact Added", mr: "महत्त्वाचा संपर्क जोडला" },
  "contact.update": { en: "Important Contact Updated", mr: "महत्त्वाचा संपर्क बदलला" },
  "contact.delete": { en: "Important Contact Deleted", mr: "महत्त्वाचा संपर्क हटवला" },
  "committee.assign": { en: "Committee Member Assigned", mr: "समिती सदस्य नियुक्त केला" },
  "committee.role_change": { en: "Committee Role Changed", mr: "समिती पद बदलले" },
  "society.update": { en: "Society Details Updated", mr: "संस्थेची माहिती बदलली" },
  "member.add": { en: "Member Added", mr: "सभासद जोडला" },
  "document.legacy_pdf_verified": { en: "Legacy Letter PDF Verified", mr: "जुन्या पत्राची PDF पडताळणी" },
  "document.legacy_pdf_missing": { en: "Legacy Letter PDF Missing", mr: "जुन्या पत्राची PDF गहाळ" },
  "document.request_update": { en: "Document Request Updated", mr: "कागदपत्र विनंती अद्ययावत" },
  "document.request_changes": { en: "Changes Requested on Document", mr: "कागदपत्र विनंतीत बदल सुचवले" },
  "member.update": { en: "Member Updated", mr: "सभासद माहिती बदलली" },
  "member.password_reset": { en: "Member Password Reset", mr: "सभासद पासवर्ड रीसेट" },
  "member.delete": { en: "Member Removed", mr: "सभासद काढला" },
  "flat.create": { en: "Flat Added", mr: "फ्लॅट जोडला" },
  "flat.import": { en: "Flats Bulk Imported", mr: "फ्लॅट्स एकत्र आयात केले" },
  "flat.update": { en: "Flat Updated", mr: "फ्लॅट माहिती बदलली" },
  "flat.delete": { en: "Flat Deleted", mr: "फ्लॅट हटवला" },
  "flat.invite_create": { en: "Invite Code Created", mr: "आमंत्रण कोड तयार केला" },
  "flat.transfer": { en: "Flat Ownership Transferred", mr: "फ्लॅट मालकी हस्तांतरित" },
  "flat.assign_resident": { en: "Resident Assigned to Flat", mr: "फ्लॅटला रहिवासी नेमला" },
  "flat.resident_remove": { en: "Resident Removed from Flat", mr: "फ्लॅटमधून रहिवासी काढला" },
  "flat.resident_update": { en: "Resident Tenure Updated", mr: "रहिवासी कालावधी बदलला" },
  "auth.login": { en: "User Signed In", mr: "लॉगिन केले" },
  "auth.accept_invite": { en: "Invite Accepted", mr: "आमंत्रण स्वीकारले" },
  "auth.profile_update": { en: "Profile Updated", mr: "प्रोफाइल माहिती बदलली" },
  "auth.password_change": { en: "Password Changed", mr: "पासवर्ड बदलला" },
  "auth.password_reset": { en: "Password Reset", mr: "पासवर्ड रीसेट केला" },
  "auth.forgot_password_request": { en: "Password Reset Requested", mr: "पासवर्ड रीसेट विनंती" },
  "auth.totp_enable": { en: "2FA Enabled", mr: "2FA सुरू केले" },
  "auth.totp_disable": { en: "2FA Disabled", mr: "2FA बंद केले" },
  "superadmin.chairman_recovery": { en: "Chairman Account Recovery", mr: "अध्यक्ष खाते पुनर्प्राप्ती" },
  "society.create": { en: "Society Onboarded", mr: "संस्था नोंदणी केली" },
  "society.suspend": { en: "Society Suspended", mr: "संस्था निलंबित केली" },
  "society.activate": { en: "Society Activated", mr: "संस्था सक्रिय केली" },
  "society.plan_change": { en: "Society Plan Changed", mr: "संस्था योजना बदलली" },
  "society.delete": { en: "Society Offboarded / Deleted", mr: "संस्था हटवली" },
};

function fmtRupees(paise: unknown, lang: Lang): string | null {
  const n = Number(paise);
  if (!Number.isFinite(n)) return null;
  return `₹${(n / 100).toLocaleString(getLocale(lang))}`;
}

export function formatAuditLog(
  log: AuditLogEntry,
  lang: Lang = "en",
): { title: string; summary: string } {
  const mapped = ACTION_LABELS[log.action];
  const title = mapped ? mapped[lang] : log.action.replace(/[._]/g, " ");
  if (!log.diffJson) {
    return { title, summary: `${log.entity}` };
  }

  try {
    const diff = JSON.parse(log.diffJson) as Record<string, unknown>;
    const parts: string[] = [];
    const isMr = lang === "mr";
    if (diff.receiptNo) parts.push(`${isMr ? "पावती" : "Receipt"} ${diff.receiptNo}`);
    if (diff.referenceNo) parts.push(`${isMr ? "संदर्भ" : "Ref"} ${diff.referenceNo}`);
    if (diff.flatNo) parts.push(`${isMr ? "फ्लॅट" : "Flat"} ${diff.flatNo}`);
    if (diff.period) parts.push(`${isMr ? "महिना" : "Period"} ${diff.period}`);
    if (diff.skippedPrevPeriod) {
      parts.push(
        `${isMr ? "वगळलेला महिना" : "Skipped"}: ${String(diff.skippedPrevPeriod)}`,
      );
    }
    if (diff.generatedCount !== undefined) {
      parts.push(isMr ? `${diff.generatedCount} बिले` : `${diff.generatedCount} bill(s)`);
    }
    if (diff.title) parts.push(`"${String(diff.title)}"`);
    if (diff.meetingDate) {
      const formattedMeetingDate = formatDate(String(diff.meetingDate), lang);
      const dt = diff.meetingTime
        ? `${formattedMeetingDate} ${String(diff.meetingTime)}`
        : formattedMeetingDate;
      parts.push(dt);
    }
    if (diff.audience) {
      const aud = String(diff.audience);
      const audLabel =
        aud === "committee"
          ? isMr ? "फक्त समिती" : "Committee only"
          : aud === "selected"
            ? isMr ? "निवडक सदस्य" : "Selected members"
            : isMr ? "सर्व सदस्य" : "All members";
      parts.push(audLabel);
    }
    if (diff.inviteeCount !== undefined && Number(diff.inviteeCount) > 0) {
      parts.push(isMr ? `${diff.inviteeCount} आमंत्रित` : `${diff.inviteeCount} invited`);
    }
    if (diff.minutesUpdated) {
      parts.push(isMr ? "इतिवृत्त/ठराव अद्ययावत" : "Minutes/resolutions updated");
    }
    if (diff.publishMinutesChanged) {
      parts.push(
        diff.publishMinutesToAll
          ? isMr ? "इतिवृत्त सर्वांसाठी प्रसिद्ध" : "Minutes published to all"
          : isMr ? "इतिवृत्त पुन्हा मर्यादित" : "Minutes restricted to audience",
      );
    }
    if (diff.rsvpStatus) {
      const rsvp = String(diff.rsvpStatus);
      parts.push(
        rsvp === "attending"
          ? isMr ? "उपस्थित" : "Attending"
          : isMr ? "अनुपस्थित" : "Not attending",
      );
    }
    if (diff.status) {
      parts.push(`${isMr ? "स्थिती" : "Status"}: ${translateStatus(String(diff.status), lang)}`);
    }
    if (diff.basis) {
      const b = String(diff.basis);
      const bLabel =
        b === "per_sqft"
          ? isMr ? "प्रति चौ.फूट" : "Per sq.ft"
          : b === "fixed"
            ? isMr ? "निश्चित" : "Fixed"
            : isMr ? "समान" : "Equal";
      parts.push(bLabel);
    }
    const amt = fmtRupees(diff.amountPaise, lang);
    if (amt) parts.push(amt);
    const oldBal = fmtRupees(diff.oldBalancePaise, lang);
    const newBal = fmtRupees(diff.newBalancePaise, lang);
    if (oldBal && newBal) {
      parts.push(`${isMr ? "शिल्लक" : "Balance"}: ${oldBal} → ${newBal}`);
    }
    if (diff.utr) parts.push(`UTR ${diff.utr}`);
    if (diff.fileName) parts.push(`${isMr ? "फाईल" : "File"}: ${diff.fileName}`);
    if (diff.rowsNew !== undefined) {
      parts.push(isMr ? `${diff.rowsNew} नवीन` : `${diff.rowsNew} new`);
    }
    if (diff.rowsDuplicate) {
      parts.push(isMr ? `${diff.rowsDuplicate} डुप्लिकेट` : `${diff.rowsDuplicate} duplicate(s)`);
    }
    if (diff.name) parts.push(String(diff.name));
    if (diff.oldRole && diff.role) {
      parts.push(
        `${isMr ? "पद" : "Role"}: ${translateRole(String(diff.oldRole), lang)} → ${translateRole(String(diff.role), lang)}`,
      );
    } else if (diff.role) {
      parts.push(`${isMr ? "पद" : "Role"}: ${translateRole(String(diff.role), lang)}`);
    }
    if (Array.isArray(diff.fields) && diff.fields.length > 0) {
      parts.push(`${isMr ? "बदल" : "Fields"}: ${diff.fields.map(String).join(", ")}`);
    }
    if (diff.createdNewUser) {
      parts.push(isMr ? "नवीन खाते तयार" : "New account created");
    }
    if (diff.reason) parts.push(`${isMr ? "कारण" : "Reason"}: ${diff.reason}`);
    if (diff.note) parts.push(`${isMr ? "नोंद" : "Note"}: ${diff.note}`);

    return {
      title,
      summary: parts.length > 0 ? parts.join(" · ") : `${log.entity}`,
    };
  } catch {
    return { title, summary: log.entity };
  }
}

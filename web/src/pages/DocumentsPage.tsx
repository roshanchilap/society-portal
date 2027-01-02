import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  Eye,
  FileBadge2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { apiRequest } from "../api/client";
import LetterheadView, { type LetterImageAssets, type LetterSnapshot } from "../components/LetterheadView";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { formatCurrency, formatDate, formatDateTime } from "../lib/format";
import {
  downloadLetterPdf,
  fetchProtectedAsDataUrl,
  generateLetterPdfBlob,
  generateVerifyQrDataUrl,
  uploadLetterPdf,
} from "../lib/letterPdf";
import { useScrollLock } from "../lib/useScrollLock";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { useLangStore } from "../store/langStore";
import { toast } from "../store/toastStore";

interface DocRequestRow {
  id: string;
  flatId: string | null;
  flatNo: string | null;
  requestedBy: string;
  requesterName: string;
  requesterNameMr?: string | null;
  docType: string;
  language: "en" | "mr";
  reason: string;
  detailsJson: string;
  status: "pending_review" | "changes_requested" | "reviewed" | "approved" | "issued" | "rejected" | "cancelled";
  duesPaiseAtReview: number | null;
  duesOverrideReason: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedByRole?: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectReason: string | null;
  referenceNo: string | null;
  reservedRefNo?: string | null;
  snapshotSha256?: string | null;
  issuedAt: string | null;
  letterSnapshotJson: string | null;
  pdfKey: string | null;
  pdfVersion?: number;
  pdfPageCount?: number | null;
  pdfSha256?: string | null;
  pdfIntegrityStatus?: "verified" | "legacy_verified" | "pdf_missing" | null;
  legacyVerifiedAt?: string | null;
  verifyToken?: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
}

interface FlatOption {
  id: string;
  flatNo: string;
}

const DOC_TYPE_LABELS: Record<string, { en: string; mr: string }> = {
  no_dues: { en: "No Dues Certificate", mr: "थकबाकी नसल्याचे प्रमाणपत्र" },
  noc_loan: { en: "NOC — Bank Loan", mr: "ना हरकत — बँक कर्ज" },
  noc_sale: { en: "NOC — Flat Sale / Transfer", mr: "ना हरकत — फ्लॅट विक्री" },
  noc_rent: { en: "NOC — Rent / Leave & License", mr: "ना हरकत — भाडेकरू" },
  residence_proof: { en: "Residence Proof Letter", mr: "निवासी पुरावा पत्र" },
  share_certificate_copy: { en: "Share Certificate Copy", mr: "शेअर प्रमाणपत्र प्रत" },
  parking_allotment: { en: "Parking Allotment Letter", mr: "पार्किंग वाटप पत्र" },
  maintenance_statement: { en: "Maintenance Statement", mr: "देखभाल शुल्क विवरण" },
  general: { en: "General Society Letter", mr: "सामान्य संस्था पत्र" },
  other: { en: "Other Document", mr: "इतर कागदपत्र" },
};

function statusLabel(status: string): { text: string; cls: string } {
  switch (status) {
    case "pending_review":
      return { text: "Pending Review", cls: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" };
    case "changes_requested":
      return { text: "Changes Requested", cls: "bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300" };
    case "reviewed":
      return { text: "Reviewed", cls: "bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" };
    case "approved":
      return { text: "Approved (Pending PDF)", cls: "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" };
    case "issued":
      return { text: "Issued", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" };
    case "rejected":
      return { text: "Rejected", cls: "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" };
    case "cancelled":
      return { text: "Cancelled", cls: "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300" };
    default:
      return { text: status, cls: "bg-slate-100 text-slate-600" };
  }
}

async function loadAssetsForSnapshot(
  snapshot: LetterSnapshot,
  strict = false,
): Promise<LetterImageAssets> {
  const lh = snapshot.letterhead;
  const [logoDataUrl, watermarkDataUrl, sealDataUrl, chairmanSigDataUrl, secretarySigDataUrl] =
    await Promise.all([
      fetchProtectedAsDataUrl(lh.logoKey),
      fetchProtectedAsDataUrl(lh.watermarkKey),
      fetchProtectedAsDataUrl(lh.sealKey),
      fetchProtectedAsDataUrl(lh.signatures?.chairman),
      fetchProtectedAsDataUrl(lh.signatures?.secretary),
    ]);
  if (strict) {
    const missing: string[] = [];
    if (lh.logoKey && !logoDataUrl) missing.push("building logo");
    if (lh.watermarkKey && !watermarkDataUrl) missing.push("watermark");
    if (lh.sealKey && !sealDataUrl) missing.push("society seal");
    if (lh.signatures?.chairman && !chairmanSigDataUrl) missing.push("Chairman signature");
    if (lh.signatures?.secretary && !secretarySigDataUrl) missing.push("Secretary signature");
    if (missing.length > 0) {
      throw new Error(
        `Configured letterhead image(s) failed to load: ${missing.join(", ")}. PDF generation blocked to avoid issuing an incomplete letter.`,
      );
    }
  }
  return { logoDataUrl, watermarkDataUrl, sealDataUrl, chairmanSigDataUrl, secretarySigDataUrl };
}

export default function DocumentsPage() {
  const { user, role } = useAuthStore();
  const lang = useLangStore((s) => s.lang);
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const isTenant = role === "tenant";
  const canReview = role === "chairman" || role === "secretary";

  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<DocRequestRow[]>([]);
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [flats, setFlats] = useState<FlatOption[]>([]);

  // New / Edit request modal
  const [showCreate, setShowCreate] = useState(false);
  const [editingReq, setEditingReq] = useState<DocRequestRow | null>(null);
  const [detailRow, setDetailRow] = useState<DocRequestRow | null>(null);
  const [docType, setDocType] = useState(isTenant ? "residence_proof" : "no_dues");
  const [reqLang, setReqLang] = useState<"en" | "mr">(lang === "mr" ? "mr" : "en");
  const [flatId, setFlatId] = useState("");
  const [reason, setReason] = useState("");
  const [bankName, setBankName] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [tenantName, setTenantName] = useState("");
  const [tenure, setTenure] = useState("");
  const [parkingSlot, setParkingSlot] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [vehicleType, setVehicleType] = useState("");
  const [shareCertNo, setShareCertNo] = useState("");
  const [statementPeriod, setStatementPeriod] = useState("");
  const [memberNameMr, setMemberNameMr] = useState("");
  const [customBody, setCustomBody] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const looksEnglishOnly = (val: string) => {
    const trimmed = val.trim();
    return trimmed.length >= 3 && /[A-Za-z]{3,}/.test(trimmed) && !/[\u0900-\u097F]/.test(trimmed);
  };

  // Review / Approve / Reject / Cancel modals
  const [reviewTarget, setReviewTarget] = useState<DocRequestRow | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewMemberNameMr, setReviewMemberNameMr] = useState("");
  const [reviewCustomBody, setReviewCustomBody] = useState("");
  const [reviewLiveDues, setReviewLiveDues] = useState<number | null>(null);

  const [approveTarget, setApproveTarget] = useState<DocRequestRow | null>(null);
  const [approveLiveDues, setApproveLiveDues] = useState<number | null>(null);
  const [duesOverrideReason, setDuesOverrideReason] = useState("");
  const [approveMemberNameMr, setApproveMemberNameMr] = useState("");
  const [approveCustomBody, setApproveCustomBody] = useState("");
  const [approving, setApproving] = useState(false);

  const [rejectTarget, setRejectTarget] = useState<DocRequestRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [cancelTarget, setCancelTarget] = useState<DocRequestRow | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [regenTarget, setRegenTarget] = useState<DocRequestRow | null>(null);
  const [regenReason, setRegenReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Preview / Print modal
  const [previewDoc, setPreviewDoc] = useState<{
    row: DocRequestRow;
    snapshot: LetterSnapshot;
    assets: LetterImageAssets;
  } | null>(null);
  const printRef = useRef<HTMLDivElement>(null);
  useScrollLock(Boolean(previewDoc));

  // Offscreen render target for Phase 2 PDF flattening on approval
  const [renderJob, setRenderJob] = useState<{
    docId: string;
    snapshot: LetterSnapshot;
    assets: LetterImageAssets;
    verifyToken?: string | null;
  } | null>(null);
  const offscreenRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(1);

  useEffect(() => {
    if (!previewDoc) return;
    const calc = () => setPreviewScale(Math.min(1, Math.max(0.36, (window.innerWidth - 40) / 794)));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewDoc(null);
    };
    calc();
    window.addEventListener("resize", calc);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", calc);
      window.removeEventListener("keydown", onKey);
    };
  }, [previewDoc]);

  async function loadRequests(targetPage = page, targetFilter = filter) {
    setLoading(true);
    try {
      const res = await apiRequest<{ requests: DocRequestRow[]; pagination?: PaginationMeta }>(
        `/documents?page=${targetPage}&limit=20&status=${targetFilter}`,
      );
      setRequests(res.requests);
      setPagination(res.pagination ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load document requests");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRequests(page, filter);
  }, [page, filter]);

  useEffect(() => {
    if (isCommittee) {
      apiRequest<{ flats: FlatOption[] }>("/flats")
        .then((r) => setFlats(r.flats))
        .catch(() => {});
    }
  }, [isCommittee]);

  async function flattenAndUploadPdf(
    docId: string,
    snapshot: LetterSnapshot,
    opts?: {
      regenerate?: boolean;
      reason?: string;
      snapshotSha256?: string | null;
      verifyToken?: string | null;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const assets = await loadAssetsForSnapshot(snapshot, true);
      const token = opts?.verifyToken ?? snapshot.verifyToken ?? null;
      if (!token) {
        return { ok: false, error: "QR could not be generated. Please retry." };
      }
      // Pre-generate QR deterministically BEFORE mounting offscreen renderer (never silently skip QR!)
      const qrDataUrl = await generateVerifyQrDataUrl(token);
      assets.qrDataUrl = qrDataUrl;

      await new Promise<void>((resolve) => {
        setRenderJob({ docId, snapshot, assets, verifyToken: token });
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      await new Promise((r) => setTimeout(r, 150));
      if (!offscreenRef.current) return { ok: false, error: "Renderer unavailable" };
      const { blob, pageCount } = await generateLetterPdfBlob(offscreenRef.current, {
        refNo: snapshot.referenceNo,
        snapshotSha256: opts?.snapshotSha256 ?? null,
        requireQr: true,
      });
      await uploadLetterPdf(docId, blob, snapshot.referenceNo, {
        ...opts,
        pageCount,
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "PDF generation failed";
      console.error("PDF generation failed:", err);
      return { ok: false, error: msg };
    } finally {
      setRenderJob(null);
    }
  }

  function resetRequestForm() {
    setEditingReq(null);
    setReason("");
    setBankName("");
    setBuyerName("");
    setTenantName("");
    setTenure("");
    setParkingSlot("");
    setVehicleNo("");
    setVehicleType("");
    setShareCertNo("");
    setStatementPeriod("");
    setMemberNameMr("");
    setCustomBody("");
  }

  function openEditRequest(row: DocRequestRow) {
    setDetailRow(null);
    setEditingReq(row);
    setDocType(row.docType);
    setReqLang(row.language === "mr" ? "mr" : "en");
    setReason(row.reason);
    try {
      const d = JSON.parse(row.detailsJson || "{}") as Record<string, string>;
      setBankName(d.bankName || "");
      setBuyerName(d.buyerName || "");
      setTenantName(d.tenantName || "");
      setTenure(d.tenure || "");
      setParkingSlot(d.parkingSlot || "");
      setVehicleNo(d.vehicleNo || "");
      setVehicleType(d.vehicleType || "");
      setShareCertNo(d.shareCertNo || "");
      setStatementPeriod(d.statementPeriod || "");
      setMemberNameMr(d.memberNameMr || row.requesterNameMr || "");
      setCustomBody(d.customBody || "");
    } catch {
      setMemberNameMr(row.requesterNameMr || "");
    }
    setShowCreate(true);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const details: Record<string, string> = {};
      if (docType === "noc_loan" && bankName.trim()) details.bankName = bankName.trim();
      if (docType === "noc_sale" && buyerName.trim()) details.buyerName = buyerName.trim();
      if (docType === "noc_rent") {
        if (tenantName.trim()) details.tenantName = tenantName.trim();
        if (tenure.trim()) details.tenure = tenure.trim();
      }
      if (docType === "parking_allotment") {
        if (parkingSlot.trim()) details.parkingSlot = parkingSlot.trim();
        if (vehicleNo.trim()) details.vehicleNo = vehicleNo.trim();
        if (vehicleType.trim()) details.vehicleType = vehicleType.trim();
      }
      if (docType === "share_certificate_copy" && shareCertNo.trim()) {
        details.shareCertNo = shareCertNo.trim();
      }
      if (docType === "maintenance_statement" && statementPeriod.trim()) {
        details.statementPeriod = statementPeriod.trim();
      }
      if (reqLang === "mr" && memberNameMr.trim()) {
        details.memberNameMr = memberNameMr.trim();
      }
      if ((docType === "general" || docType === "other") && customBody.trim()) {
        details.customBody = customBody.trim();
      }

      if (editingReq) {
        await apiRequest(`/documents/${editingReq.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            language: reqLang,
            reason,
            details,
          }),
        });
        toast.success("Request updated and resubmitted for review");
      } else {
        await apiRequest("/documents", {
          method: "POST",
          body: JSON.stringify({
            docType,
            language: reqLang,
            reason,
            ...(isCommittee && flatId ? { flatId } : {}),
            details,
          }),
        });
        toast.success("Document request submitted");
      }
      setShowCreate(false);
      resetRequestForm();
      setPage(1);
      await loadRequests(1, filter);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to submit request");
    } finally {
      setSubmitting(false);
    }
  }

  async function openReview(row: DocRequestRow) {
    setReviewTarget(row);
    setReviewNote(row.reviewNote || "");
    try {
      const parsed = JSON.parse(row.detailsJson || "{}") as { customBody?: string; memberNameMr?: string };
      setReviewCustomBody(parsed.customBody || "");
      setReviewMemberNameMr(parsed.memberNameMr || row.requesterNameMr || "");
    } catch {
      setReviewCustomBody("");
      setReviewMemberNameMr(row.requesterNameMr || "");
    }
    setReviewLiveDues(row.duesPaiseAtReview);
    try {
      const detail = await apiRequest<{ liveDuesPaise: number | null }>(`/documents/${row.id}`);
      if (detail.liveDuesPaise !== null) setReviewLiveDues(detail.liveDuesPaise);
    } catch {
      // keep snapshot dues
    }
  }

  async function handleSaveReview(e?: FormEvent, requestChanges = false) {
    e?.preventDefault();
    if (!reviewTarget) return;
    if (requestChanges && !reviewNote.trim()) {
      toast.error("Please add a note explaining what changes the member should make.");
      return;
    }
    setBusyId(reviewTarget.id);
    try {
      await apiRequest(`/documents/${reviewTarget.id}/review`, {
        method: "POST",
        body: JSON.stringify({
          reviewNote,
          ...(requestChanges ? { requestChanges: true } : {}),
          ...(reviewTarget.language === "mr"
            ? { details: { memberNameMr: reviewMemberNameMr.trim() } }
            : {}),
          ...(reviewTarget.docType === "general" || reviewTarget.docType === "other"
            ? { customBody: reviewCustomBody }
            : {}),
        }),
      });
      toast.success(requestChanges ? "Sent back to member for changes" : "Request marked as reviewed");
      setReviewTarget(null);
      setDetailRow(null);
      await loadRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to review request");
    } finally {
      setBusyId(null);
    }
  }

  async function openApprove(row: DocRequestRow) {
    setApproveTarget(row);
    setDuesOverrideReason("");
    try {
      const parsed = JSON.parse(row.detailsJson || "{}") as { customBody?: string; memberNameMr?: string };
      setApproveCustomBody(parsed.customBody || "");
      setApproveMemberNameMr(parsed.memberNameMr || row.requesterNameMr || "");
    } catch {
      setApproveCustomBody("");
      setApproveMemberNameMr(row.requesterNameMr || "");
    }
    setApproveLiveDues(row.duesPaiseAtReview);
    try {
      const detail = await apiRequest<{ liveDuesPaise: number | null }>(`/documents/${row.id}`);
      if (detail.liveDuesPaise !== null) setApproveLiveDues(detail.liveDuesPaise);
    } catch {
      // keep cached
    }
  }

  async function handleApprove(e: FormEvent) {
    e.preventDefault();
    if (!approveTarget || approving) return;
    setApproving(true);
    try {
      const res = await apiRequest<{ request: DocRequestRow }>(
        `/documents/${approveTarget.id}/approve`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(duesOverrideReason.trim() ? { duesOverrideReason: duesOverrideReason.trim() } : {}),
            ...(approveTarget.language === "mr" && approveMemberNameMr.trim()
              ? { memberNameMr: approveMemberNameMr.trim() }
              : {}),
            ...(approveCustomBody.trim() ? { customBody: approveCustomBody.trim() } : {}),
          }),
        },
      );
      let pdfRes: { ok: boolean; error?: string } = { ok: false };
      const displayRef = res.request.referenceNo || res.request.reservedRefNo || "";
      if (res.request.letterSnapshotJson) {
        const snap = JSON.parse(res.request.letterSnapshotJson) as LetterSnapshot;
        pdfRes = await flattenAndUploadPdf(res.request.id, snap, {
          snapshotSha256: res.request.snapshotSha256 ?? null,
          verifyToken: res.request.verifyToken ?? snap.verifyToken ?? null,
        });
      }
      if (pdfRes.ok) {
        toast.success(`Letter ${displayRef} issued & PDF saved`);
      } else {
        toast.error(
          pdfRes.error ||
            `Approved (ref ${displayRef} reserved), but PDF save failed — click "Save PDF" to retry without burning a new number.`,
        );
      }
      setApproveTarget(null);
      setDetailRow(null);
      await loadRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to approve request");
    } finally {
      setApproving(false);
    }
  }

  async function handleReject(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusyId(rejectTarget.id);
    try {
      await apiRequest(`/documents/${rejectTarget.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: rejectReason }),
      });
      toast.success("Request rejected");
      setRejectTarget(null);
      setDetailRow(null);
      setRejectReason("");
      await loadRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reject request");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelLetter(e: FormEvent) {
    e.preventDefault();
    if (!cancelTarget) return;
    setBusyId(cancelTarget.id);
    try {
      await apiRequest(`/documents/${cancelTarget.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: cancelReason }),
      });
      toast.success("Letter cancelled — reference number locked");
      setCancelTarget(null);
      setDetailRow(null);
      setCancelReason("");
      await loadRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel letter");
    } finally {
      setBusyId(null);
    }
  }

  async function openPreview(row: DocRequestRow) {
    if (!row.letterSnapshotJson) return;
    setBusyId(row.id);
    try {
      const snapshot = JSON.parse(row.letterSnapshotJson) as LetterSnapshot;
      const assets = await loadAssetsForSnapshot(snapshot);
      const token = row.verifyToken ?? snapshot.verifyToken ?? null;
      if (token) {
        try {
          assets.qrDataUrl = await generateVerifyQrDataUrl(token);
        } catch {
          // Preview can still show letter; PDF generation enforces QR strictly
        }
      }
      setPreviewDoc({ row, snapshot, assets });
    } catch {
      toast.error("Could not load letter preview");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRegeneratePdf(row: DocRequestRow, opts?: { regenerate?: boolean; reason?: string }) {
    if (!row.letterSnapshotJson) return;
    setBusyId(row.id);
    try {
      let activeRow = row;
      // For pre-0031/0033 legacy letters missing snapshotSha256 or verifyToken, backfill automatically for Chairman
      if (role === "chairman" && (!activeRow.snapshotSha256 || !activeRow.verifyToken)) {
        try {
          await apiRequest("/documents/admin/backfill-legacy-hashes", { method: "POST" });
        } catch {
          // Proceed to refetch single row (GET computes snapshotSha256 lazily even if R2 object is missing)
        }
        const refreshed = await apiRequest<{ request: DocRequestRow }>(`/documents/${row.id}`);
        if (refreshed?.request) activeRow = refreshed.request;
      }
      const snapshotJson = activeRow.letterSnapshotJson || row.letterSnapshotJson;
      const snapshot = JSON.parse(snapshotJson) as LetterSnapshot;
      if (!snapshot.referenceNo && (activeRow.referenceNo || activeRow.reservedRefNo)) {
        snapshot.referenceNo = (activeRow.referenceNo || activeRow.reservedRefNo)!;
      }
      const res = await flattenAndUploadPdf(activeRow.id, snapshot, {
        ...opts,
        snapshotSha256: activeRow.snapshotSha256 ?? null,
        verifyToken: activeRow.verifyToken ?? snapshot.verifyToken ?? null,
      });
      if (res.ok) {
        toast.success(opts?.regenerate ? "PDF regenerated as new version" : "PDF generated & saved to society storage");
        setRegenTarget(null);
        setRegenReason("");
        await loadRequests();
      } else {
        toast.error(res.error || "PDF generation failed — use Print / Save PDF instead");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "PDF generation failed — use Print / Save PDF instead");
    } finally {
      setBusyId(null);
    }
  }

  const approveDues = approveLiveDues ?? 0;
  const approveBlockedNoDues = approveTarget?.docType === "no_dues" && approveDues > 0;
  const approveNeedsOverride =
    (approveTarget?.docType === "noc_sale" || approveTarget?.docType === "noc_loan") &&
    approveDues > 0;

  const hasLegacyPending =
    role === "chairman" &&
    requests.some(
      (r) =>
        Boolean(r.pdfKey) &&
        (!r.pdfSha256 || !r.snapshotSha256 || !r.pdfIntegrityStatus || !r.verifyToken),
    );

  const legacyNeedsQrRows =
    role === "chairman"
      ? requests.filter(
          (r) =>
            r.pdfIntegrityStatus === "legacy_verified" &&
            r.status !== "cancelled" &&
            Boolean(r.letterSnapshotJson),
        )
      : [];

  async function handleBackfillLegacy() {
    setBusyId("__backfill__");
    try {
      const res = await apiRequest<{
        checked: number;
        verified: number;
        missing: number;
        tokensAdded: number;
      }>("/documents/admin/backfill-legacy-hashes", { method: "POST" });
      toast.success(
        `Checked ${res.checked}: ${res.verified} legacy-verified, ${res.missing} missing PDF${res.tokensAdded ? `, ${res.tokensAdded} QR tokens added` : ""}.`,
      );
      await loadRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Legacy backfill failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={lang === "mr" ? "कागदपत्र विनंत्या व पत्रे" : "Documents & Letters"}
        subtitle={
          isCommittee
            ? "Review requests, verify dues, and issue official letterhead PDFs"
            : "Request No Dues Certificates, NOCs, and society letters"
        }
        action={
          <button
            onClick={() => {
              resetRequestForm();
              setDocType(isTenant ? "residence_proof" : "no_dues");
              setReqLang(lang === "mr" ? "mr" : "en");
              setMemberNameMr(user?.nameMr || "");
              setShowCreate(true);
            }}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            New Request
          </button>
        }
      />

      <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
        {[
          ["all", "All"],
          ["pending_review", "Pending Review"],
          ["changes_requested", "Changes Requested"],
          ["reviewed", "Reviewed"],
          ["approved", "Pending PDF"],
          ["issued", "Issued"],
          ["rejected", "Rejected"],
          ["cancelled", "Cancelled"],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setFilter(key);
              setPage(1);
            }}
            className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition sm:py-1.5 ${
              filter === key
                ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
        {hasLegacyPending && (
          <button
            type="button"
            disabled={busyId === "__backfill__"}
            onClick={handleBackfillLegacy}
            className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100 disabled:opacity-60 sm:ml-auto sm:py-1.5 dark:bg-amber-500/15 dark:text-amber-200 dark:ring-amber-500/30"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyId === "__backfill__" ? "animate-spin" : ""}`} />
            Verify Legacy PDFs
          </button>
        )}
      </div>

      {legacyNeedsQrRows.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-3.5 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          <div className="text-xs font-bold">
            Legacy letters needing QR regeneration ({legacyNeedsQrRows.length})
          </div>
          <p className="mt-0.5 text-[11px] text-amber-800 dark:text-amber-200/80">
            These older PDFs have a verification token &amp; baseline hash, but do not have a printed QR code yet. Regenerate to add QR, verify URL, and new version while keeping old PDF history.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {legacyNeedsQrRows.map((lr) => (
              <button
                key={lr.id}
                type="button"
                disabled={busyId === lr.id}
                onClick={() => {
                  setRegenTarget(lr);
                  setRegenReason("Add QR verification code & verify URL to legacy letter");
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100 dark:bg-slate-900 dark:text-amber-200 dark:ring-amber-500/40"
              >
                <RefreshCw className="h-3 w-3" />
                <code className="font-mono">{lr.referenceNo || lr.id.slice(0, 8)}</code>
              </button>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <LoadingCards count={3} />
      ) : requests.length === 0 ? (
        <EmptyState
          icon={FileBadge2}
          title="No document requests yet"
          description="Submit a request for a No Dues Certificate, NOC, or Residence Proof letter."
        />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {requests.map((row) => {
              const st = statusLabel(row.status);
              const label = DOC_TYPE_LABELS[row.docType]?.[lang === "mr" ? "mr" : "en"] || row.docType;
              const refText = row.referenceNo || (isCommittee ? row.reservedRefNo : null);
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setDetailRow(row)}
                  className="group flex flex-col justify-between gap-3 rounded-2xl bg-white p-4 text-left shadow-xs ring-1 ring-slate-200/80 transition hover:bg-slate-50/70 hover:ring-indigo-300 dark:bg-slate-900 dark:ring-slate-800 dark:hover:bg-slate-800/70 dark:hover:ring-indigo-500/40"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="line-clamp-2 text-sm font-bold leading-snug text-slate-900 dark:text-white">
                        {label}
                      </span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                        {st.text}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {row.requesterName}
                      </span>
                      {row.flatNo && <span>· Flat {row.flatNo}</span>}
                      <span>· {formatDate(row.createdAt, lang)}</span>
                    </div>

                    <p className="line-clamp-2 text-xs text-slate-500 dark:text-slate-400">
                      {row.reason}
                    </p>

                    {row.reviewNote && (
                      <p className="line-clamp-1 rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-800 dark:bg-sky-500/10 dark:text-sky-300">
                        {row.status === "changes_requested" ? "Action needed: " : "Note: "}
                        {row.reviewNote}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {row.language === "mr" ? "मराठी" : "EN"}
                      </span>
                      {refText && (
                        <code className="rounded-md bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                          {refText}
                        </code>
                      )}
                      {row.pdfIntegrityStatus === "legacy_verified" && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                          Legacy
                        </span>
                      )}
                      {row.pdfIntegrityStatus === "pdf_missing" && (
                        <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-500/20 dark:text-rose-200">
                          PDF Missing
                        </span>
                      )}
                    </div>
                    <span className="font-semibold text-indigo-600 group-hover:underline dark:text-indigo-400">
                      Details →
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          <Pagination pagination={pagination} onPageChange={setPage} />
        </div>
      )}

      {/* Document Detail Modal (all metadata + role-gated actions) */}
      <Modal
        open={Boolean(detailRow)}
        onClose={() => setDetailRow(null)}
        title={
          detailRow
            ? DOC_TYPE_LABELS[detailRow.docType]?.[lang === "mr" ? "mr" : "en"] || detailRow.docType
            : ""
        }
        subtitle={
          detailRow
            ? `${detailRow.requesterName}${detailRow.flatNo ? ` · Flat ${detailRow.flatNo}` : ""} · ${formatDate(detailRow.createdAt, lang)}`
            : ""
        }
      >
        {detailRow && (() => {
          const row = detailRow;
          const st = statusLabel(row.status);
          const isOwnRequest = row.requestedBy === user?.id;
          const canEditRow =
            isOwnRequest &&
            (row.status === "pending_review" ||
              row.status === "changes_requested" ||
              row.status === "reviewed");
          const canApproveRow =
            (row.status === "pending_review" || row.status === "reviewed") &&
            !isOwnRequest &&
            role === "chairman";
          let parsedDetails: Record<string, string> = {};
          try {
            parsedDetails = JSON.parse(row.detailsJson || "{}") as Record<string, string>;
          } catch {
            parsedDetails = {};
          }
          const detailEntries = Object.entries(parsedDetails).filter(
            ([k, v]) => k !== "customBody" && v?.trim(),
          );
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${st.cls}`}>
                  {st.text}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {row.language === "mr" ? "मराठी" : "EN"}
                </span>
                {(row.referenceNo || (isCommittee && row.reservedRefNo)) && (
                  <code className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-xs font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                    {row.referenceNo || `Reserved: ${row.reservedRefNo}`}
                  </code>
                )}
                {row.pdfIntegrityStatus === "legacy_verified" && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                    Legacy Verified
                  </span>
                )}
                {row.pdfIntegrityStatus === "pdf_missing" && (
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:bg-rose-500/20 dark:text-rose-200">
                    PDF Missing
                  </span>
                )}
              </div>

              <div className="space-y-2 rounded-xl bg-slate-50 p-3.5 text-xs dark:bg-slate-800/60">
                <p className="text-slate-700 dark:text-slate-200">
                  <strong className="font-semibold">Purpose:</strong> {row.reason}
                </p>
                {detailEntries.map(([k, v]) => (
                  <p key={k} className="break-words text-slate-600 dark:text-slate-300">
                    <strong className="font-semibold capitalize">{k.replace(/([A-Z])/g, " $1")}:</strong> {v}
                  </p>
                ))}
                {row.duesPaiseAtReview !== null && (
                  <p>
                    <strong className="font-semibold text-slate-700 dark:text-slate-200">Dues at check: </strong>
                    <span
                      className={
                        row.duesPaiseAtReview > 0
                          ? "font-semibold text-rose-600 dark:text-rose-400"
                          : "font-semibold text-emerald-600 dark:text-emerald-400"
                      }
                    >
                      {row.duesPaiseAtReview > 0
                        ? `${formatCurrency(row.duesPaiseAtReview, lang)} pending`
                        : "₹0 (Clear)"}
                    </span>
                  </p>
                )}
              </div>

              {row.reviewNote && (
                <div
                  className={`rounded-xl p-3 text-xs ${
                    row.status === "changes_requested"
                      ? "bg-orange-50 text-orange-900 ring-1 ring-orange-200 dark:bg-orange-500/15 dark:text-orange-200 dark:ring-orange-500/30"
                      : "bg-sky-50 text-sky-900 dark:bg-sky-500/15 dark:text-sky-200"
                  }`}
                >
                  <p className="font-semibold">
                    {row.status === "changes_requested"
                      ? "Changes Requested by Committee:"
                      : "Review Note:"}
                  </p>
                  <p className="mt-0.5">{row.reviewNote}</p>
                </div>
              )}

              {row.approvedAt && (row.approvedByName || row.approvedBy) && (
                <p className="text-xs text-emerald-700 dark:text-emerald-300">
                  Approved by <strong className="font-semibold">{row.approvedByName || "Chairman"}</strong>
                  {row.approvedByRole ? ` (${row.approvedByRole})` : ""}
                  {" · "}
                  {formatDateTime(row.approvedAt, lang)}
                  {(row.referenceNo || row.reservedRefNo) && (
                    <> · Ref <code className="font-mono font-semibold">{row.referenceNo || row.reservedRefNo}</code></>
                  )}
                </p>
              )}
              {row.rejectReason && (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  Rejected: {row.rejectReason}
                </p>
              )}
              {row.cancelReason && (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  Cancelled: {row.cancelReason}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800 [&>a]:min-h-[38px] [&>button]:min-h-[38px]">
                {canEditRow && (
                  <button
                    type="button"
                    onClick={() => openEditRequest(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {row.status === "changes_requested" ? "Edit & Resubmit" : "Edit Request"}
                  </button>
                )}
                {canReview &&
                  (row.status === "pending_review" ||
                    row.status === "changes_requested" ||
                    row.status === "reviewed") && (
                  <button
                    type="button"
                    onClick={() => openReview(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 dark:bg-sky-500/15 dark:text-sky-300"
                  >
                    Review
                  </button>
                )}
                {canApproveRow && (
                  <button
                    type="button"
                    onClick={() => openApprove(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve &amp; Issue
                  </button>
                )}
                {canReview &&
                  !isOwnRequest &&
                  (row.status === "pending_review" ||
                    row.status === "changes_requested" ||
                    row.status === "reviewed") && (
                  <button
                    type="button"
                    onClick={() => setRejectTarget(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                )}
                {row.pdfKey && row.status !== "cancelled" && row.pdfIntegrityStatus !== "pdf_missing" && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadLetterPdf(row.id, row.referenceNo).catch((err) =>
                        toast.error(err instanceof Error ? err.message : "Download failed"),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download PDF
                  </button>
                )}
                {row.verifyToken && (row.status === "issued" || row.status === "cancelled") && (
                  <a
                    href={`/verify/${row.verifyToken}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Verify Link
                  </a>
                )}
                {row.letterSnapshotJson && (row.status === "issued" || isCommittee) && (
                  <button
                    type="button"
                    disabled={busyId === row.id}
                    onClick={() => openPreview(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {row.status === "cancelled" ? "View Cancelled" : "View / Print"}
                  </button>
                )}
                {(role === "chairman" ||
                  (row.approvedBy === user?.id &&
                    row.approvedByRole !== "chairman" &&
                    (role === "secretary" || role === "treasurer"))) &&
                  (row.status === "approved" || row.status === "issued") &&
                  !row.pdfKey &&
                  row.letterSnapshotJson && (
                  <button
                    type="button"
                    disabled={busyId === row.id}
                    onClick={() => handleRegeneratePdf(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busyId === row.id ? "animate-spin" : ""}`} />
                    Save PDF
                  </button>
                )}
                {role === "chairman" &&
                  (row.status === "approved" || row.status === "issued") &&
                  row.pdfKey &&
                  row.letterSnapshotJson && (
                  <button
                    type="button"
                    disabled={busyId === row.id}
                    onClick={() => {
                      setRegenTarget(row);
                      setRegenReason("");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Regenerate PDF
                  </button>
                )}
                {canReview && (row.status === "approved" || row.status === "issued") && (
                  <button
                    type="button"
                    onClick={() => setCancelTarget(row)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Create / Edit Request Modal */}
      <Modal
        open={showCreate}
        onClose={() => {
          setShowCreate(false);
          setEditingReq(null);
        }}
        title={editingReq ? "Edit & Resubmit Document Request" : "Request Society Document / Letter"}
        subtitle={
          editingReq
            ? "Update details and resubmit — status resets to Pending Review"
            : isTenant
              ? "Tenants can request Residence Proof letters only"
              : "Your request will be reviewed by Secretary and approved by Chairman"
        }
      >
        <form onSubmit={handleCreate} className="space-y-4">
          {editingReq?.reviewNote && (
            <div className="rounded-xl border border-orange-200 bg-orange-50 p-3 text-xs text-orange-900 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-200">
              <p className="font-semibold">Committee Note:</p>
              <p className="mt-0.5">{editingReq.reviewNote}</p>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Document Type</label>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value)}
                disabled={isTenant || Boolean(editingReq)}
                className={inputCls}
              >
                {Object.entries(DOC_TYPE_LABELS)
                  .filter(([k]) => !isTenant || k === "residence_proof")
                  .map(([k, v]) => (
                    <option key={k} value={k}>
                      {lang === "mr" ? v.mr : v.en}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Letter Language</label>
              <select
                value={reqLang}
                onChange={(e) => setReqLang(e.target.value as "en" | "mr")}
                className={inputCls}
              >
                <option value="en">English</option>
                <option value="mr">मराठी (Marathi)</option>
              </select>
            </div>
          </div>

          {reqLang === "mr" && (
            <div className="space-y-2.5">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="font-semibold">
                  तुम्ही मराठी पत्र निवडले आहे — कृपया कारण, नावे व इतर तपशील मराठीत (देवनागरीत) टाइप करा.
                </p>
                <p className="mt-0.5 text-[11px] opacity-90">
                  You selected a Marathi letter — please enter reason, names, and text in Marathi so the printed letterhead reads cleanly in Marathi.
                </p>
              </div>
              <div>
                <label className={labelCls}>सदस्याचे नाव मराठीत / Member Name in Marathi</label>
                <input
                  value={memberNameMr}
                  onChange={(e) => setMemberNameMr(e.target.value)}
                  placeholder="उदा. रोशन पाटील (प्रोफाइलमध्ये एकदाच सेव्ह करू शकता)"
                  className={inputCls}
                />
                {!memberNameMr.trim() && (
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    रिकामे ठेवल्यास प्रोफाइलमधील मराठी नाव (किंवा इंग्रजी नाव) वापरले जाईल.
                  </p>
                )}
              </div>
            </div>
          )}

          {isCommittee && (
            <div>
              <label className={labelCls}>Flat (Optional for general letters)</label>
              <select value={flatId} onChange={(e) => setFlatId(e.target.value)} className={inputCls}>
                <option value="">Use my flat / None</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    Flat {f.flatNo}
                  </option>
                ))}
              </select>
            </div>
          )}

          {docType === "noc_loan" && (
            <div>
              <label className={labelCls}>
                {reqLang === "mr" ? "बँक / वित्तीय संस्थेचे नाव (मराठीत)" : "Bank / Financial Institution Name"}
              </label>
              <input
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder={
                  reqLang === "mr"
                    ? "उदा. स्टेट बँक ऑफ इंडिया, पनवेल शाखा"
                    : "e.g. State Bank of India, Panvel Branch"
                }
                className={inputCls}
              />
            </div>
          )}

          {docType === "noc_sale" && (
            <div>
              <label className={labelCls}>
                {reqLang === "mr" ? "खरेदीदाराचे पूर्ण नाव (मराठीत)" : "Buyer / Transferee Name"}
              </label>
              <input
                value={buyerName}
                onChange={(e) => setBuyerName(e.target.value)}
                placeholder={reqLang === "mr" ? "उदा. राजेश पाटील" : "Full name of buyer"}
                className={inputCls}
              />
            </div>
          )}

          {docType === "noc_rent" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelCls}>
                  {reqLang === "mr" ? "भाडेकरूचे पूर्ण नाव (मराठीत)" : "Tenant / Licensee Name"}
                </label>
                <input
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  placeholder={reqLang === "mr" ? "उदा. अमित देशमुख" : "Tenant full name"}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>
                  {reqLang === "mr" ? "करार कालावधी (मराठीत)" : "Agreement Period"}
                </label>
                <input
                  value={tenure}
                  onChange={(e) => setTenure(e.target.value)}
                  placeholder={
                    reqLang === "mr"
                      ? "उदा. ११ महिने (फेब्रु–डिसें २०२७)"
                      : "e.g. 11 months (Feb–Dec 2027)"
                  }
                  className={inputCls}
                />
              </div>
            </div>
          )}

          {docType === "share_certificate_copy" && (
            <div>
              <label className={labelCls}>
                {reqLang === "mr" ? "शेअर प्रमाणपत्र क्र. (ऐच्छिक)" : "Share Certificate No. (Optional)"}
              </label>
              <input
                value={shareCertNo}
                onChange={(e) => setShareCertNo(e.target.value)}
                placeholder={reqLang === "mr" ? "उदा. १०४" : "e.g. 104"}
                className={inputCls}
              />
            </div>
          )}

          {docType === "parking_allotment" && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className={labelCls}>
                  {reqLang === "mr" ? "पार्किंग स्लॉट क्र." : "Parking Slot No."}
                </label>
                <input
                  value={parkingSlot}
                  onChange={(e) => setParkingSlot(e.target.value)}
                  placeholder={reqLang === "mr" ? "उदा. P-१२" : "e.g. P-12"}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>
                  {reqLang === "mr" ? "वाहन प्रकार" : "Vehicle Type"}
                </label>
                <select
                  value={vehicleType}
                  onChange={(e) => setVehicleType(e.target.value)}
                  className={inputCls}
                >
                  <option value="">{reqLang === "mr" ? "निवडा (ऐच्छिक)" : "Select (optional)"}</option>
                  <option value={reqLang === "mr" ? "दुचाकी" : "Two-wheeler"}>
                    {reqLang === "mr" ? "दुचाकी" : "Two-wheeler"}
                  </option>
                  <option value={reqLang === "mr" ? "चारचाकी" : "Four-wheeler"}>
                    {reqLang === "mr" ? "चारचाकी" : "Four-wheeler"}
                  </option>
                </select>
              </div>
              <div>
                <label className={labelCls}>
                  {reqLang === "mr" ? "वाहन क्र. (ऐच्छिक)" : "Vehicle No. (Optional)"}
                </label>
                <input
                  value={vehicleNo}
                  onChange={(e) => setVehicleNo(e.target.value)}
                  placeholder="MH 46 AB 1234"
                  className={inputCls}
                />
              </div>
            </div>
          )}

          {docType === "maintenance_statement" && (
            <div>
              <label className={labelCls}>
                {reqLang === "mr" ? "विवरण कालावधी (मराठीत, ऐच्छिक)" : "Statement Period (Optional)"}
              </label>
              <input
                value={statementPeriod}
                onChange={(e) => setStatementPeriod(e.target.value)}
                placeholder={
                  reqLang === "mr" ? "उदा. एप्रिल २०२६ ते डिसेंबर २०२६" : "e.g. Apr 2026 – Dec 2026"
                }
                className={inputCls}
              />
            </div>
          )}

          <div>
            <label className={labelCls}>
              {reqLang === "mr" ? "कारण / उद्देश (कृपया मराठीत लिहा) *" : "Reason / Purpose *"}
            </label>
            <textarea
              required
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                reqLang === "mr"
                  ? "उदा. गृहकर्ज प्रक्रियेसाठी / पासपोर्ट पडताळणीसाठी / बँक केवायसीसाठी"
                  : "e.g. Required for home loan processing / passport verification"
              }
              className={inputCls}
            />
            {reqLang === "mr" && looksEnglishOnly(reason) && (
              <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                हे इंग्रजीत लिहिलेले दिसत आहे — मराठी पत्रासाठी कृपया कारण मराठीत (देवनागरीत) टाइप करा.
              </p>
            )}
          </div>

          {(docType === "general" || docType === "other") && (
            <div>
              <label className={labelCls}>
                {reqLang === "mr"
                  ? "पत्राचा मजकूर (कृपया मराठीत लिहा, ऐच्छिक)"
                  : "Suggested Letter Text (Optional)"}
              </label>
              <textarea
                rows={4}
                value={customBody}
                onChange={(e) => setCustomBody(e.target.value)}
                placeholder={
                  reqLang === "mr"
                    ? "पत्राचा अचूक मजकूर मराठीत लिहा (सचिव/अध्यक्ष जारी करण्यापूर्वी सुधारू शकतात)"
                    : "Enter exact body text (Secretary/Chairman can edit before issuing)"
                }
                className={inputCls}
              />
              {reqLang === "mr" && looksEnglishOnly(customBody) && (
                <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  पत्राचा मजकूर इंग्रजीत दिसत आहे — मराठी पत्रासाठी कृपया तो मराठीत लिहा.
                </p>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {submitting
                ? "Submitting..."
                : editingReq
                  ? "Save & Resubmit"
                  : "Submit Request"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Review Modal */}
      <Modal
        open={Boolean(reviewTarget)}
        onClose={() => setReviewTarget(null)}
        title="Review Document Request"
        subtitle={
          reviewTarget
            ? `${DOC_TYPE_LABELS[reviewTarget.docType]?.en || reviewTarget.docType} · Flat ${reviewTarget.flatNo || "—"}`
            : ""
        }
      >
        <form onSubmit={handleSaveReview} className="space-y-4">
          {reviewLiveDues !== null && (
            <div
              className={`rounded-xl p-3 text-xs font-semibold ${
                reviewLiveDues > 0
                  ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                  : "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
              }`}
            >
              Live Dues Balance:{" "}
              {reviewLiveDues > 0
                ? `${formatCurrency(reviewLiveDues, lang)} pending`
                : "₹0 (No pending dues)"}
            </div>
          )}
          {reviewTarget?.language === "mr" && (
            <div>
              <label className={labelCls}>सदस्याचे नाव मराठीत / Member Name in Marathi</label>
              <input
                value={reviewMemberNameMr}
                onChange={(e) => setReviewMemberNameMr(e.target.value)}
                placeholder="उदा. रोशन पाटील"
                className={inputCls}
              />
              {(!reviewMemberNameMr.trim() || looksEnglishOnly(reviewMemberNameMr)) && (
                <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  मराठी पत्रासाठी सदस्याचे नाव देवनागरीत तपासा (अन्यथा इंग्रजी नाव छापले जाईल).
                </p>
              )}
            </div>
          )}
          <div>
            <label className={labelCls}>Secretary Review Note</label>
            <textarea
              rows={2}
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              placeholder="e.g. Verified records, ready for Chairman approval"
              className={inputCls}
            />
          </div>
          {reviewTarget && (reviewTarget.docType === "general" || reviewTarget.docType === "other") && (
            <div>
              <label className={labelCls}>
                {reviewTarget.language === "mr"
                  ? "पत्राचा मजकूर (मराठीत लिहा)"
                  : "Letter Body Text"}
              </label>
              <textarea
                rows={5}
                value={reviewCustomBody}
                onChange={(e) => setReviewCustomBody(e.target.value)}
                placeholder={
                  reviewTarget.language === "mr" ? "मराठी पत्राचा मजकूर मराठीत टाइप करा" : undefined
                }
                className={inputCls}
              />
              {reviewTarget.language === "mr" && looksEnglishOnly(reviewCustomBody) && (
                <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  हे इंग्रजीत लिहिलेले दिसत आहे — कृपया मराठी पत्रासाठी मजकूर मराठीत टाइप करा.
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setReviewTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => void handleSaveReview(undefined, true)}
              className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
            >
              Send Back for Changes
            </button>
            <button
              type="submit"
              disabled={Boolean(busyId)}
              className="rounded-xl bg-sky-600 px-5 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              Mark Reviewed
            </button>
          </div>
        </form>
      </Modal>

      {/* Approve Modal */}
      <Modal
        open={Boolean(approveTarget)}
        onClose={() => setApproveTarget(null)}
        title="Approve & Issue Letterhead PDF"
        subtitle="Generates an atomic reference number, freezes the letter snapshot, and saves the PDF"
      >
        <form onSubmit={handleApprove} className="space-y-4">
          {approveTarget && (
            <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
              <p className="font-semibold text-slate-900 dark:text-white">
                {DOC_TYPE_LABELS[approveTarget.docType]?.en} ({approveTarget.language === "mr" ? "मराठी" : "English"})
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                {approveTarget.requesterName} · Flat {approveTarget.flatNo || "—"}
              </p>
              <p className="text-slate-500 dark:text-slate-400">Purpose: {approveTarget.reason}</p>
            </div>
          )}

          {approveBlockedNoDues && (
            <div className="flex items-start gap-2 rounded-xl bg-rose-50 p-3 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Blocked: No Dues Certificate cannot be issued while{" "}
                {formatCurrency(approveDues, lang)} is pending.
              </span>
            </div>
          )}

          {approveNeedsOverride && (
            <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
              <div className="flex items-start gap-2 font-semibold">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Warning: This flat has {formatCurrency(approveDues, lang)} pending dues. Enter a
                  reason to approve this NOC with dues pending.
                </span>
              </div>
              <input
                required
                value={duesOverrideReason}
                onChange={(e) => setDuesOverrideReason(e.target.value)}
                placeholder={
                  approveTarget?.language === "mr"
                    ? "उदा. बँक वितरणाच्या वेळी थकबाकी जमा केली जाईल (मराठीत लिहा)"
                    : "e.g. Dues will be cleared at bank disbursement / sale closing"
                }
                className={inputCls}
              />
              {approveTarget?.language === "mr" && looksEnglishOnly(duesOverrideReason) && (
                <p className="text-[11px] font-medium text-amber-900 dark:text-amber-200">
                  अपवाद कारण इंग्रजीत दिसत आहे — मराठी पत्रावर तेच छापले जाईल, कृपया मराठीत टाइप करा.
                </p>
              )}
            </div>
          )}

          {approveTarget?.language === "mr" && (
            <div>
              <label className={labelCls}>सदस्याचे नाव मराठीत / Member Name in Marathi</label>
              <input
                value={approveMemberNameMr}
                onChange={(e) => setApproveMemberNameMr(e.target.value)}
                placeholder="उदा. रोशन पाटील"
                className={inputCls}
              />
              {(!approveMemberNameMr.trim() || looksEnglishOnly(approveMemberNameMr)) && (
                <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  मराठी पत्रासाठी सदस्याचे नाव देवनागरीत तपासा (अन्यथा इंग्रजी नाव छापले जाईल).
                </p>
              )}
            </div>
          )}
          {approveTarget &&
            (approveTarget.docType === "general" || approveTarget.docType === "other") && (
              <div>
                <label className={labelCls}>
                  {approveTarget.language === "mr"
                    ? "अंतिम पत्राचा मजकूर (मराठीत)"
                    : "Final Letter Body"}
                </label>
                <textarea
                  rows={5}
                  value={approveCustomBody}
                  onChange={(e) => setApproveCustomBody(e.target.value)}
                  placeholder={
                    approveTarget.language === "mr" ? "मराठी पत्राचा अंतिम मजकूर मराठीत लिहा" : undefined
                  }
                  className={inputCls}
                />
                {approveTarget.language === "mr" && looksEnglishOnly(approveCustomBody) && (
                  <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    हे इंग्रजीत दिसत आहे — मराठी पत्रासाठी कृपया मजकूर मराठीत टाइप करा.
                  </p>
                )}
              </div>
            )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setApproveTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={approving || approveBlockedNoDues}
              className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {approving ? "Issuing & Saving PDF..." : "Approve & Issue PDF"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Reject Modal */}
      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="Reject Document Request"
      >
        <form onSubmit={handleReject} className="space-y-4">
          <div>
            <label className={labelCls}>Rejection Reason *</label>
            <textarea
              required
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why the request is rejected"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRejectTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={Boolean(busyId)}
              className="rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              Reject Request
            </button>
          </div>
        </form>
      </Modal>

      {/* Regenerate Issued PDF Modal (Chairman only) */}
      <Modal
        open={Boolean(regenTarget)}
        onClose={() => setRegenTarget(null)}
        title={`Regenerate PDF (${regenTarget?.referenceNo || ""})`}
        subtitle="Creates a new immutable version and preserves the previous PDF hash & version in audit history"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (regenTarget) void handleRegeneratePdf(regenTarget, { regenerate: true, reason: regenReason });
          }}
          className="space-y-4"
        >
          <div>
            <label className={labelCls}>Regeneration Reason *</label>
            <textarea
              required
              rows={3}
              value={regenReason}
              onChange={(e) => setRegenReason(e.target.value)}
              placeholder="e.g. Updated building logo / corrected signature scan"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRegenTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={Boolean(busyId)}
              className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              Regenerate New Version
            </button>
          </div>
        </form>
      </Modal>

      {/* Cancel Issued Letter Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel Letter ${cancelTarget?.referenceNo || ""}`}
        subtitle="Cancelled reference numbers are locked permanently and can never be reused"
      >
        <form onSubmit={handleCancelLetter} className="space-y-4">
          <div>
            <label className={labelCls}>Cancellation Reason *</label>
            <textarea
              required
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="e.g. Incorrect bank branch name; re-issue under new reference"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={Boolean(busyId)}
              className="rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              Confirm Cancel
            </button>
          </div>
        </form>
      </Modal>

      {/* Full A4 Preview / Print Portal (responsive scaled preview + exact A4 print) */}
      {previewDoc &&
        createPortal(
          <div className="letter-preview-overlay fixed inset-0 z-50 overflow-y-auto bg-slate-950/75 p-3 sm:p-5">
            <div className="mx-auto flex max-w-[840px] flex-col items-center gap-3 print:max-w-none print:gap-0">
              <div className="no-print sticky top-0 z-20 flex w-full flex-wrap items-center justify-between gap-2 rounded-2xl bg-white/95 p-3 shadow-lg backdrop-blur">
                <div className="flex items-center gap-2 text-xs">
                  <StatusBadge
                    status={
                      previewDoc.row.status === "issued" || previewDoc.row.status === "approved"
                        ? "paid"
                        : previewDoc.row.status
                    }
                  />
                  <code className="font-mono font-bold text-slate-800">
                    {previewDoc.snapshot.referenceNo}
                  </code>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {previewDoc.row.pdfKey && previewDoc.row.status !== "cancelled" && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadLetterPdf(previewDoc.row.id, previewDoc.snapshot.referenceNo).catch(
                          (err) => toast.error(err instanceof Error ? err.message : "Download failed"),
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download PDF
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print / Save PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewDoc(null)}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                    aria-label="Close preview"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>
              <div
                className="letter-preview-scaler flex w-full justify-center print:block"
                style={
                  previewScale < 1
                    ? {
                        width: `${Math.round(794 * previewScale)}px`,
                        transform: `scale(${previewScale})`,
                        transformOrigin: "top center",
                        marginBottom: `-${Math.round(1123 * (1 - previewScale))}px`,
                      }
                    : undefined
                }
              >
                <div className="shadow-2xl print:shadow-none">
                  <LetterheadView
                    ref={printRef}
                    snapshot={previewDoc.snapshot}
                    assets={previewDoc.assets}
                    cancelled={previewDoc.row.status === "cancelled"}
                    cancelReason={previewDoc.row.cancelReason}
                    verifyToken={previewDoc.row.verifyToken}
                  />
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Offscreen A4 render container for Phase 2 browser PDF flattening */}
      {renderJob &&
        createPortal(
          <div
            style={{
              position: "fixed",
              left: "-10000px",
              top: 0,
              width: "794px",
              minWidth: "794px",
              maxWidth: "794px",
              zIndex: -1,
              pointerEvents: "none",
            }}
          >
            <LetterheadView
              ref={offscreenRef}
              snapshot={renderJob.snapshot}
              assets={renderJob.assets}
              verifyToken={renderJob.verifyToken}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}

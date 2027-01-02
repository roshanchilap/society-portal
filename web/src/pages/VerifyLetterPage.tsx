import { AlertTriangle, Ban, CheckCircle2, Clock, FileCheck2, Loader2, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { formatDateTime } from "../lib/format";
import { useLangStore } from "../store/langStore";

const BASE_URL = import.meta.env.VITE_API_URL || "/api";

interface VerificationData {
  societyNameEn: string;
  societyNameMr: string;
  regNoEn: string;
  regNoMr: string;
  referenceNo: string;
  docType: string;
  docTypeLabelEn: string;
  docTypeLabelMr: string;
  flatNo: string | null;
  requesterName: string;
  status: "approved" | "issued" | "cancelled";
  approvedByName: string;
  approvedByRole: string;
  approvedAt: string | null;
  issuedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  duesStatus: "clear" | "pending";
  duesOverrideReason: string | null;
  pdfVersion: number;
  pdfSha256: string | null;
  pdfPageCount: number | null;
  pdfIntegrityStatus: "verified" | "legacy_verified" | "pdf_missing" | null;
  legacyVerifiedAt: string | null;
}

export default function VerifyLetterPage() {
  const { token } = useParams<{ token: string }>();
  const lang = useLangStore((s) => s.lang);
  const isMr = lang === "mr";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<VerificationData | null>(null);

  useEffect(() => {
    if (!token) {
      setError(isMr ? "अवैध पडताळणी लिंक." : "Invalid verification link.");
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    fetch(`${BASE_URL}/public/documents/verify/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as {
          verification?: VerificationData;
          message?: string;
        };
        if (!res.ok || !json.verification) {
          throw new Error(json.message || (isMr ? "पत्र सापडले नाही." : "Verification record not found."));
        }
        return json.verification;
      })
      .then((v) => {
        if (alive) setData(v);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "Failed to verify");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [token, isMr]);

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
        <div className="mb-6 flex items-center gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
            <FileCheck2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold">
              {isMr ? "सोसायटी पत्र पडताळणी" : "Official Letter Verification"}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isMr ? "सार्वजनिक अधिकृत नोंद" : "Public authentic registry record"}
            </p>
          </div>
        </div>

        {loading && (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-slate-500">
            <Loader2 className="h-6 w-6 animate-spin" />
            <p className="text-sm">{isMr ? "पडताळणी सुरू आहे..." : "Verifying record..."}</p>
          </div>
        )}

        {!loading && error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="h-5 w-5" />
              {isMr ? "पडताळणी अयशस्वी" : "Verification Failed"}
            </div>
            <p className="mt-1 text-sm">{error}</p>
          </div>
        )}

        {!loading && data && (
          <div className="space-y-5">
            {data.status === "cancelled" ? (
              <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
                <div className="flex items-center gap-2 text-base font-bold">
                  <Ban className="h-5 w-5" />
                  {isMr ? "हे पत्र रद्द करण्यात आले आहे" : "CANCELLED — No Longer Valid"}
                </div>
                {data.cancelReason && (
                  <p className="mt-1 text-xs">
                    <strong>{isMr ? "कारण:" : "Reason:"}</strong> {data.cancelReason}
                  </p>
                )}
                {data.cancelledAt && (
                  <p className="mt-1 text-xs opacity-80">{formatDateTime(data.cancelledAt, lang)}</p>
                )}
              </div>
            ) : data.pdfIntegrityStatus === "pdf_missing" ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200">
                <div className="flex items-center gap-2 text-base font-bold">
                  <AlertTriangle className="h-5 w-5" />
                  {isMr ? "PDF फाइल गहाळ — पुन्हा जारी करणे आवश्यक" : "PDF Missing — Reissue Required"}
                </div>
              </div>
            ) : data.status === "issued" ? (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200">
                <div className="flex items-center gap-2 text-base font-bold">
                  <CheckCircle2 className="h-5 w-5" />
                  {isMr ? "अधिकृत व वैध पत्र" : "VERIFIED — Authentic Official Letter"}
                </div>
                {data.pdfIntegrityStatus === "legacy_verified" && (
                  <p className="mt-1 text-xs">
                    {isMr
                      ? `जुने पत्र (बॅकफिल पडताळणी: ${data.legacyVerifiedAt ? formatDateTime(data.legacyVerifiedAt, lang) : "—"})`
                      : `Legacy baseline verified on ${data.legacyVerifiedAt ? formatDateTime(data.legacyVerifiedAt, lang) : "—"}`}
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200">
                <div className="flex items-center gap-2 text-base font-bold">
                  <Clock className="h-5 w-5" />
                  {isMr ? "मंजूर (PDF प्रलंबित)" : "Approved (PDF Pending)"}
                </div>
              </div>
            )}

            <div className="space-y-1 text-center">
              <p className="text-base font-bold text-slate-900 dark:text-white">
                {isMr ? data.societyNameMr || data.societyNameEn : data.societyNameEn}
              </p>
              {(data.regNoEn || data.regNoMr) && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isMr ? data.regNoMr || data.regNoEn : data.regNoEn}
                </p>
              )}
            </div>

            <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
              <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "संदर्भ क्र." : "Reference No"}</dt>
                <dd className="break-all font-mono font-semibold sm:text-right">{data.referenceNo}</dd>
              </div>
              <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "पत्राचा प्रकार" : "Document Type"}</dt>
                <dd className="break-words font-medium sm:text-right">{isMr ? data.docTypeLabelMr : data.docTypeLabelEn}</dd>
              </div>
              <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "सदस्य" : "Member"}</dt>
                <dd className="break-words font-medium sm:text-right">{data.requesterName}</dd>
              </div>
              {data.flatNo && (
                <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                  <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "फ्लॅट क्र." : "Flat No"}</dt>
                  <dd className="font-semibold sm:text-right">{data.flatNo}</dd>
                </div>
              )}
              <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "मंजूरकर्ता" : "Approved By"}</dt>
                <dd className="sm:text-right">
                  <span className="font-medium">{data.approvedByName}</span>{" "}
                  <span className="text-xs text-slate-500">({data.approvedByRole})</span>
                </dd>
              </div>
              {data.approvedAt && (
                <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                  <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "मंजुरी वेळ" : "Approved At"}</dt>
                  <dd className="text-xs font-medium sm:text-right">{formatDateTime(data.approvedAt, lang)}</dd>
                </div>
              )}
              <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="text-xs text-slate-500 sm:text-sm dark:text-slate-400">{isMr ? "थकबाकी स्थिती" : "Dues Status at Approval"}</dt>
                <dd
                  className={
                    data.duesStatus === "clear"
                      ? "font-semibold text-emerald-600 dark:text-emerald-400"
                      : "font-semibold text-amber-600 dark:text-amber-400"
                  }
                >
                  {data.duesStatus === "clear"
                    ? isMr ? "निरंक (Clear)" : "Clear (₹0)"
                    : isMr ? "थकबाकी होती (Pending)" : "Pending Dues"}
                </dd>
              </div>
              {data.duesOverrideReason && (
                <div className="px-4 py-2.5">
                  <dt className="text-xs text-slate-500 dark:text-slate-400">
                    {isMr ? "अपवाद कारण" : "Override Reason"}
                  </dt>
                  <dd className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                    {data.duesOverrideReason}
                  </dd>
                </div>
              )}
              {data.pdfSha256 && (
                <div className="px-4 py-2.5">
                  <dt className="text-xs text-slate-500 dark:text-slate-400">
                    PDF SHA-256 {data.pdfVersion ? `(v${data.pdfVersion}${data.pdfPageCount ? ` · ${data.pdfPageCount}p` : ""})` : ""}
                  </dt>
                  <dd className="mt-0.5 break-all font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {data.pdfSha256}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}

import { Printer, X } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { formatDate, getLocale } from "../lib/format";
import { amountToWords, amountToWordsMr } from "../lib/numberToWords";
import { useScrollLock } from "../lib/useScrollLock";
import { useLangStore, useT } from "../store/langStore";

export interface ReceiptData {
  receiptNo: string;
  amountPaise: number;
  billTotalPaise?: number;
  billPaidPaise?: number;
  advanceAppliedPaise?: number;
  penaltyPaise?: number;
  balanceRemainingPaise?: number;
  method: string;
  utr: string | null;
  date: string;
  flatNo: string;
  ownerName: string;
  period: string | null;
  frozen?: boolean;
  items?: Array<{ description: string; amountPaise: number }>;
  society: {
    name: string;
    address: string;
    city: string;
    registrationNo: string | null;
  };
}

const PARTICULARS = [
  ["01.", "Maintenance Charge / देखभाल शुल्क"],
  ["02.", "Water Charges / पाणी पुरवठा वर्गणी"],
  ["03.", "Service Charges / सेवा वर्गणी"],
  ["04.", "Sinking Fund / आपत्कालीन निधी"],
  ["05.", "Interest / Penalty / व्याज / दंड"],
  ["06.", "Non-Occupancy Charges / गैरवस्ती सवलतीचे शुल्क"],
  ["07.", "Transfer Charges / हस्तांतरण शुल्क"],
  ["08.", "Transfer Fee / हस्तांतरण फी"],
  ["09.", "Entrance Fee / प्रवेश फी"],
  ["10.", "Electric Charges / वीजपुरवठा शुल्क"],
  ["11.", "Share Money / शेअर रक्कम"],
  ["12.", "Development Fund / विकास निधी"],
  ["13.", "Donation / देणगी"],
  ["14.", "Parking Charges / पार्किंग वर्गणी"],
  ["15.", "Other Charges / इतर शुल्क"],
] as const;

export default function ReceiptModal({
  receipt,
  onClose,
}: {
  receipt: ReceiptData;
  onClose: () => void;
}) {
  useScrollLock(true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const rupees = Math.floor(receipt.amountPaise / 100);
  const paise = String(receipt.amountPaise % 100).padStart(2, "0");
  const amountWords = lang === "mr" ? `${amountToWordsMr(rupees)} (${amountToWords(rupees)})` : amountToWords(rupees);

  const periodParts = (receipt.period ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^\d{4}-\d{2}$/.test(p));
  const monthLabel =
    periodParts.length > 0
      ? periodParts
          .map((p) =>
            new Date(`${p}-01T00:00:00Z`).toLocaleString(getLocale(lang), {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            }),
          )
          .join(", ")
      : new Date(receipt.date).toLocaleString(getLocale(lang), { month: "long", year: "numeric" });

  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-4 print:static print:overflow-visible print:bg-white print:p-[12mm]">
      <div className="mx-auto max-w-[740px] rounded-2xl bg-white p-5 shadow-2xl print:max-w-none print:rounded-none print:p-0 print:shadow-none">
        {/* Modal toolbar (hidden on print) */}
        <div className="no-print mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
          <span className="text-sm font-semibold text-slate-700">
            {t("billing.receipt")} — {receipt.receiptNo}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Printer className="h-3.5 w-3.5" />
              {t("common.print")}
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close receipt"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Classic Printable Receipt (matches old generateMaintenanceSlip layout) */}
        <div
          className="border border-black p-5 text-[14px] text-black"
          style={{ fontFamily: "'Noto Sans Devanagari', 'Inter', Arial, sans-serif" }}
        >
          <div className="text-center text-[20px] font-bold uppercase">
            {receipt.society.name}
          </div>
          <div className="mt-1 text-center text-[12px]">
            {receipt.society.registrationNo && (
              <>
                ({receipt.society.registrationNo})
                <br />
              </>
            )}
            {[receipt.society.address, receipt.society.city].filter(Boolean).join(", ")}
          </div>

          <div className="mt-4 flex items-center justify-between">
            <div>
              No. <b>{receipt.receiptNo}</b>
            </div>
            <div className="font-bold tracking-wide">RECEIPT</div>
            <div>
              Date: <b>{formatDate(receipt.date, lang)}</b>
            </div>
          </div>

          <div className="mt-4 space-y-1">
            <div>
              Received with thanks from Mr./Mrs. <b>{receipt.ownerName}</b>
            </div>
            <div className="flex items-center justify-between">
              <div>
                Flat No. <b>{receipt.flatNo}</b>
              </div>
              <div>
                Month <b>{monthLabel}</b>
              </div>
            </div>
          </div>

          <table className="mt-4 w-full border-collapse border border-black text-[13px]">
            <thead>
              <tr>
                <th className="w-14 border border-black px-1.5 py-1 text-center" rowSpan={2}>
                  Sr.
                  <br />
                  No.
                </th>
                <th className="border border-black px-2 py-1 text-left" rowSpan={2}>
                  Particulars
                </th>
                <th className="w-32 border border-black px-2 py-1 text-center" colSpan={2}>
                  Amount
                </th>
              </tr>
              <tr>
                <th className="w-20 border border-black px-1.5 py-0.5 text-center">Rs.</th>
                <th className="w-12 border border-black px-1.5 py-0.5 text-center">Ps.</th>
              </tr>
            </thead>
            <tbody>
              {receipt.items && receipt.items.length > 0 ? (
                receipt.items.map((item, idx) => {
                  const sign = item.amountPaise < 0 ? "-" : "";
                  const abs = Math.abs(item.amountPaise);
                  const r = Math.floor(abs / 100);
                  const p = String(abs % 100).padStart(2, "0");
                  return (
                    <tr key={`${item.description}-${idx}`}>
                      <td className="border border-black px-1.5 py-0.5 text-center">
                        {String(idx + 1).padStart(2, "0")}.
                      </td>
                      <td className="border border-black px-2 py-0.5">{item.description}</td>
                      <td className="border border-black px-2 py-0.5 text-right font-semibold">
                        {sign}{r}/-
                      </td>
                      <td className="border border-black px-2 py-0.5 text-right">{p}</td>
                    </tr>
                  );
                })
              ) : (
                PARTICULARS.map(([sr, label], idx) => (
                  <tr key={sr}>
                    <td className="border border-black px-1.5 py-0.5 text-center">{sr}</td>
                    <td className="border border-black px-2 py-0.5">{label}</td>
                    {idx === 0 && (
                      <>
                        <td
                          rowSpan={PARTICULARS.length}
                          className="border border-black px-2 py-1 text-right align-top font-semibold"
                        >
                          {rupees}/-
                        </td>
                        <td
                          rowSpan={PARTICULARS.length}
                          className="border border-black px-2 py-1 text-right align-top"
                        >
                          {paise}
                        </td>
                      </>
                    )}
                  </tr>
                ))
              )}
              <tr>
                <th colSpan={2} className="border border-black px-2 py-1 text-right">
                  TOTAL RECEIVED (THIS RECEIPT)
                </th>
                <th className="border border-black px-2 py-1 text-right">{rupees}/-</th>
                <th className="border border-black px-2 py-1 text-right">{paise}</th>
              </tr>
              {receipt.billTotalPaise !== undefined && (
                <>
                  <tr>
                    <td colSpan={2} className="border border-black px-2 py-0.5 text-right">
                      Total Bill Amount
                    </td>
                    <td className="border border-black px-2 py-0.5 text-right">
                      {Math.floor(receipt.billTotalPaise / 100)}/-
                    </td>
                    <td className="border border-black px-2 py-0.5 text-right">
                      {String(receipt.billTotalPaise % 100).padStart(2, "0")}
                    </td>
                  </tr>
                  {(receipt.advanceAppliedPaise ?? 0) > 0 && (
                    <tr>
                      <td colSpan={2} className="border border-black px-2 py-0.5 text-right">
                        Advance Credit Adjusted
                      </td>
                      <td className="border border-black px-2 py-0.5 text-right">
                        -{Math.floor((receipt.advanceAppliedPaise ?? 0) / 100)}/-
                      </td>
                      <td className="border border-black px-2 py-0.5 text-right">
                        {String((receipt.advanceAppliedPaise ?? 0) % 100).padStart(2, "0")}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <th colSpan={2} className="border border-black px-2 py-1 text-right">
                      BALANCE REMAINING
                    </th>
                    <th className="border border-black px-2 py-1 text-right">
                      {Math.floor((receipt.balanceRemainingPaise ?? 0) / 100)}/-
                    </th>
                    <th className="border border-black px-2 py-1 text-right">
                      {String((receipt.balanceRemainingPaise ?? 0) % 100).padStart(2, "0")}
                    </th>
                  </tr>
                </>
              )}
            </tbody>
          </table>

          <div className="mt-6">
            <div>
              Rupees: <b>{amountWords}</b>
              {receipt.utr && (
                <span className="ml-3 text-xs text-slate-700">
                  ({receipt.method.toUpperCase()} Ref: {receipt.utr})
                </span>
              )}
            </div>
            <div className="mt-12 flex items-center justify-between font-bold">
              <span>Chairman / Secretary / Treasurer</span>
              <span>Receiver</span>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

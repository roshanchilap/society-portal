import { Printer, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useScrollLock } from "../lib/useScrollLock";

export interface PaidReportRow {
  flatNo: string;
  period: string;
  billNo: string;
  totalPaise: number;
  arrearsPaise: number;
  interestPaise: number;
  paidPaise: number;
  status: string;
}

export default function PaidReportModal({
  societyName,
  periodLabel,
  filterLabel = "All",
  rows,
  onClose,
}: {
  societyName: string;
  periodLabel: string;
  filterLabel?: string;
  rows: PaidReportRow[];
  onClose: () => void;
}) {
  useScrollLock(true);
  const totalBilledPaise = rows.reduce((s, r) => s + r.totalPaise + r.arrearsPaise + r.interestPaise, 0);
  const totalCollectedPaise = rows.reduce((s, r) => s + r.paidPaise, 0);
  const totalPendingPaise = rows.reduce(
    (s, r) => s + Math.max(0, r.totalPaise + r.arrearsPaise + r.interestPaise - r.paidPaise),
    0,
  );

  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-4 print:static print:overflow-visible print:bg-white print:p-[12mm]">
      <div className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-2xl print:max-w-none print:rounded-none print:p-0 print:shadow-none">
        <div className="no-print mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
          <span className="text-sm font-semibold text-slate-700">
            Maintenance Bills Report — {filterLabel} ({periodLabel})
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Save PDF
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="text-slate-900">
          <div className="border-b border-slate-300 pb-3 text-center">
            <h2 className="text-lg font-bold uppercase">{societyName}</h2>
            <p className="text-xs text-slate-600">
              Maintenance Bills Report ({filterLabel}) — {periodLabel} · Generated{" "}
              {new Date().toLocaleDateString("en-IN")}
            </p>
          </div>

          <div className="mt-4 flex flex-wrap justify-between gap-2 text-xs font-semibold">
            <span>Flats: {rows.length}</span>
            <span>Total Billed: ₹{(totalBilledPaise / 100).toLocaleString("en-IN")}</span>
            <span>Collected: ₹{(totalCollectedPaise / 100).toLocaleString("en-IN")}</span>
            <span>Pending: ₹{(totalPendingPaise / 100).toLocaleString("en-IN")}</span>
          </div>

          <table className="mt-3 w-full border-collapse border border-slate-300 text-xs">
            <thead>
              <tr className="bg-slate-100">
                <th className="border border-slate-300 px-2.5 py-1.5 text-left">Flat</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-left">Month</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-left">Bill No</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-right">Base (₹)</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-right">Arrears/Pen.</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-right">Paid (₹)</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-right">Balance (₹)</th>
                <th className="border border-slate-300 px-2.5 py-1.5 text-center">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, idx) => {
                const due = Math.max(0, r.totalPaise + r.arrearsPaise + r.interestPaise - r.paidPaise);
                return (
                <tr key={`${r.billNo}-${idx}`}>
                  <td className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                    {r.flatNo}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5">{r.period}</td>
                  <td className="border border-slate-300 px-2.5 py-1.5">{r.billNo}</td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-right">
                    {(r.totalPaise / 100).toLocaleString("en-IN")}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-right">
                    {((r.arrearsPaise + r.interestPaise) / 100).toLocaleString("en-IN")}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-right font-semibold">
                    {(r.paidPaise / 100).toLocaleString("en-IN")}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-right font-semibold">
                    {(due / 100).toLocaleString("en-IN")}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-center capitalize">
                    {r.status.replace("_", " ")}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>,
    document.body,
  );
}

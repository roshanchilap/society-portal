import {
  Building2,
  Check,
  Copy,
  Download,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { digitsOnly10, INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { useAuthStore } from "../store/authStore";
import { useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Flat {
  id: string;
  flatNo: string;
  floor: number;
  type: string;
  areaSqft: number;
  status: string;
}

interface FlatMember {
  id: string;
  role: string;
  validFrom: string;
  validTo: string | null;
  name: string;
  mobile: string;
}

interface OwnershipRecord {
  id: string;
  name: string;
  startDate: string;
  endDate: string | null;
  note: string | null;
}

export default function FlatsPage() {
  const role = useAuthStore((s) => s.role);
  const canManageFlats = role === "chairman" || role === "secretary";
  const canDeleteFlat = role === "chairman";
  const t = useT();
  const [flats, setFlats] = useState<Flat[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [editingFlat, setEditingFlat] = useState<Flat | null>(null);
  const [deleteFlatTarget, setDeleteFlatTarget] = useState<Flat | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [csvText, setCsvText] = useState(
    "flatNo,floor,type,areaSqft,Member Name,Mobile Number\n101,1,1BHK,690,Mr. Amit S Karnik,9987763559",
  );
  const [importMsg, setImportMsg] = useState("");
  const [importResult, setImportResult] = useState<{
    importedCount: number;
    skippedCount: number;
    membersCreatedCount: number;
    membersSkipped: Array<{ flatNo: string; mobile: string; reason: string }>;
    credentials: Array<{ flatNo: string; name: string; mobile: string; tempPassword: string }>;
  } | null>(null);
  const [flatNo, setFlatNo] = useState("");
  const [floor, setFloor] = useState("1");
  const [type, setType] = useState("2BHK");
  const [areaSqft, setAreaSqft] = useState("850");
  const [flatStatus, setFlatStatus] = useState<"occupied" | "vacant">("occupied");
  const [inviteInfo, setInviteInfo] = useState<{ flat: string; code: string; role: string } | null>(
    null,
  );
  const [inviteTarget, setInviteTarget] = useState<{ flatId: string; flatLabel: string } | null>(
    null,
  );
  const [inviteRole, setInviteRole] = useState<"owner" | "tenant" | "family">("owner");
  const [inviteMobile, setInviteMobile] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  // Members modal
  const [activeFlat, setActiveFlat] = useState<Flat | null>(null);
  const [members, setMembers] = useState<FlatMember[]>([]);
  const [history, setHistory] = useState<OwnershipRecord[]>([]);
  const [modalTab, setModalTab] = useState<"residents" | "transfer">("residents");
  const [mName, setMName] = useState("");
  const [mMobile, setMMobile] = useState("");
  const [mRole, setMRole] = useState<"owner" | "tenant" | "family">("owner");
  const [mValidTo, setMValidTo] = useState("");

  // Transfer ownership state
  const [tName, setTName] = useState("");
  const [tMobile, setTMobile] = useState("");
  const [tInviteOnly, setTInviteOnly] = useState(false);
  const [moveOutTarget, setMoveOutTarget] = useState<FlatMember | null>(null);

  async function loadFlats() {
    const res = await apiRequest<{ flats: Flat[] }>("/flats");
    setFlats(res.flats);
    setLoading(false);
  }

  useEffect(() => {
    loadFlats().catch((err) => {
      setLoading(false);
      console.error(err);
    });
  }, []);

  async function openMembers(flat: Flat) {
    setActiveFlat(flat);
    setModalTab("residents");
    const res = await apiRequest<{
      members: FlatMember[];
      ownershipHistory?: OwnershipRecord[];
    }>(`/flats/${flat.id}/members`);
    setMembers(res.members);
    setHistory(res.ownershipHistory || []);
  }

  function openCreateFlat() {
    setEditingFlat(null);
    setFlatNo("");
    setFloor("1");
    setType("2BHK");
    setAreaSqft("850");
    setFlatStatus("occupied");
    setError("");
    setShowAdd(true);
    setShowImport(false);
  }

  function openEditFlat(f: Flat) {
    setEditingFlat(f);
    setFlatNo(f.flatNo);
    setFloor(String(f.floor ?? 0));
    setType(f.type || "2BHK");
    setAreaSqft(String(f.areaSqft ?? 0));
    setFlatStatus(f.status === "vacant" ? "vacant" : "occupied");
    setError("");
    setShowAdd(true);
  }

  async function handleAddFlat(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (editingFlat) {
        await apiRequest(`/flats/${editingFlat.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            flatNo,
            floor: Number(floor),
            type,
            areaSqft: Number(areaSqft),
            status: flatStatus,
          }),
        });
        toast.success(`Flat ${flatNo} updated`);
      } else {
        await apiRequest("/flats", {
          method: "POST",
          body: JSON.stringify({
            flatNo,
            floor: Number(floor),
            type,
            areaSqft: Number(areaSqft),
          }),
        });
        toast.success("Flat added");
      }
      setEditingFlat(null);
      setFlatNo("");
      setShowAdd(false);
      await loadFlats();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save flat";
      setError(msg);
      toast.error(msg);
    }
  }

  async function confirmDeleteFlat() {
    if (!deleteFlatTarget) return;
    try {
      await apiRequest(`/flats/${deleteFlatTarget.id}`, { method: "DELETE" });
      setFlats((prev) => prev.filter((f) => f.id !== deleteFlatTarget.id));
      toast.success(`Flat ${deleteFlatTarget.flatNo} deleted`);
      setDeleteFlatTarget(null);
      await loadFlats();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete flat");
    }
  }

  async function handleAssignMember(e: FormEvent) {
    e.preventDefault();
    if (!activeFlat) return;
    const normalized = normalizeIndianMobile(mMobile);
    if (!normalized) {
      toast.error(INVALID_MOBILE_MSG);
      return;
    }
    const res = await apiRequest<{ tempPassword?: string | null }>(`/flats/${activeFlat.id}/assign`, {
      method: "POST",
      body: JSON.stringify({
        name: mName,
        mobile: normalized,
        role: mRole,
        validTo: mRole === "tenant" && mValidTo ? mValidTo : null,
      }),
    });
    toast.success(
      res.tempPassword
        ? `Resident assigned — Temp password: ${res.tempPassword}`
        : "Resident assigned",
    );
    setMName("");
    setMMobile("");
    setMValidTo("");
    await openMembers(activeFlat);
  }

  async function confirmMoveOut() {
    if (!activeFlat || !moveOutTarget) return;
    await apiRequest(`/flats/${activeFlat.id}/members/${moveOutTarget.id}`, {
      method: "PATCH",
      body: JSON.stringify({ remove: true }),
    });
    toast.success("Resident moved out");
    setMoveOutTarget(null);
    await openMembers(activeFlat);
  }

  async function handleTransfer(e: FormEvent) {
    e.preventDefault();
    if (!activeFlat) return;
    let normalizedBuyer: string | null = null;
    if (!tInviteOnly || tMobile.trim()) {
      normalizedBuyer = normalizeIndianMobile(tMobile);
      if (!normalizedBuyer) {
        toast.error(INVALID_MOBILE_MSG);
        return;
      }
    }
    try {
      const res = await apiRequest<{ mode: string; code?: string }>(
        `/flats/${activeFlat.id}/transfer`,
        {
          method: "POST",
          body: JSON.stringify(
            tInviteOnly
              ? {
                  generateInvite: true,
                  ...(normalizedBuyer ? { newOwnerMobile: normalizedBuyer } : {}),
                }
              : { newOwnerName: tName, newOwnerMobile: normalizedBuyer },
          ),
        },
      );
      if (res.mode === "invite" && res.code) {
        setInviteInfo({ flat: activeFlat.flatNo, code: res.code, role: "owner" });
        toast.success("Old owner revoked & buyer invite generated");
      } else {
        toast.success(`Ownership transferred for Flat ${activeFlat.flatNo}`);
      }
      setTName("");
      setTMobile("");
      await openMembers(activeFlat);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Transfer failed");
    }
  }

  function handleInvite(flatId: string, flatLabel: string) {
    setInviteRole("owner");
    setInviteMobile("");
    setInviteTarget({ flatId, flatLabel });
  }

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    if (!inviteTarget) return;
    let normalized: string | undefined;
    if (inviteMobile.trim()) {
      const n = normalizeIndianMobile(inviteMobile);
      if (!n) {
        toast.error(INVALID_MOBILE_MSG);
        return;
      }
      normalized = n;
    }
    try {
      const res = await apiRequest<{ code: string; role: string }>(
        `/flats/${inviteTarget.flatId}/invite`,
        {
          method: "POST",
          body: JSON.stringify({
            role: inviteRole,
            ...(normalized ? { mobile: normalized } : {}),
          }),
        },
      );
      setInviteInfo({ flat: inviteTarget.flatLabel, code: res.code, role: res.role });
      setInviteTarget(null);
      setCopied(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create invite");
    }
  }

  async function handleImportCsv(e: FormEvent) {
    e.preventDefault();
    setError("");
    setImportMsg("");

    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const delimiter = lines[0].includes("\t") ? "\t" : ",";
    const splitRow = (line: string) => line.split(delimiter).map((s) => s.trim());

    const firstCols = splitRow(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
    const hasHeader = firstCols.some((h) => h.includes("flat"));

    const colIndex = {
      flatNo: firstCols.findIndex((h) => h === "flatno" || h === "flat" || h === "flatnumber"),
      floor: firstCols.findIndex((h) => h === "floor"),
      type: firstCols.findIndex((h) => h === "type" || h === "flattype" || h === "bhk"),
      areaSqft: firstCols.findIndex((h) => h === "areasqft" || h === "area" || h === "sqft"),
      memberName: firstCols.findIndex((h) => h === "membername" || h === "name" || h === "owner" || h === "ownername"),
      mobile: firstCols.findIndex((h) => h === "mobilenumber" || h === "mobile" || h === "phone" || h === "contact"),
    };

    const dataLines = hasHeader ? lines.slice(1) : lines;
    const rows = dataLines.map((line) => {
      const cols = splitRow(line);
      if (hasHeader) {
        return {
          flatNo: colIndex.flatNo >= 0 ? cols[colIndex.flatNo] || "" : cols[0] || "",
          floor: Number((colIndex.floor >= 0 ? cols[colIndex.floor] : cols[1]) || 0),
          type: (colIndex.type >= 0 ? cols[colIndex.type] : cols[2]) || "2BHK",
          areaSqft: Number((colIndex.areaSqft >= 0 ? cols[colIndex.areaSqft] : cols[3]) || 0),
          memberName: colIndex.memberName >= 0 ? cols[colIndex.memberName] || "" : "",
          mobile: colIndex.mobile >= 0 ? cols[colIndex.mobile] || "" : "",
        };
      }
      return {
        flatNo: cols[0] || "",
        floor: Number(cols[1] || 0),
        type: cols[2] || "2BHK",
        areaSqft: Number(cols[3] || 0),
        memberName: cols[4] || "",
        mobile: cols[5] || "",
      };
    });

    try {
      const res = await apiRequest<{
        importedCount: number;
        skippedCount: number;
        membersCreatedCount: number;
        membersSkipped: Array<{ flatNo: string; mobile: string; reason: string }>;
        credentials: Array<{ flatNo: string; name: string; mobile: string; tempPassword: string }>;
      }>("/flats/import", {
        method: "POST",
        body: JSON.stringify({ rows }),
      });
      setImportMsg(
        `Imported ${res.importedCount} flat(s), ${res.membersCreatedCount} member(s) created.`,
      );
      toast.success(
        `Imported ${res.importedCount} flat(s) & ${res.membersCreatedCount} member(s)`,
      );
      setShowImport(false);
      if (res.credentials.length > 0 || res.membersSkipped.length > 0) {
        setImportResult(res);
      }
      await loadFlats();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CSV import failed";
      setError(msg);
      toast.error(msg);
    }
  }

  function handleCsvFile(file: File | undefined) {
    if (!file) return;
    file.text().then(setCsvText).catch(console.error);
  }

  function copyInvite() {
    if (!inviteInfo) return;
    navigator.clipboard.writeText(inviteInfo.code);
    setCopied(true);
    toast.success("Invite code copied");
    setTimeout(() => setCopied(false), 2000);
  }

  const filtered = flats.filter(
    (f) =>
      f.flatNo.toLowerCase().includes(search.toLowerCase()) ||
      f.type.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("flats.title")}
        subtitle={loading ? "Loading flats..." : `${flats.length} flat(s) registered in your society`}
        action={
          canManageFlats && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => {
                  setShowImport(true);
                  setShowAdd(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800 dark:hover:bg-slate-800"
              >
                <Upload className="h-4 w-4" />
                {t("flats.importCsv")}
              </button>
              <button
                onClick={openCreateFlat}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                {t("flats.add")}
              </button>
            </div>
          )
        }
      />

      {inviteInfo && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:ring-emerald-500/30">
          <div>
            <p className="font-semibold">
              Invite Code for Flat {inviteInfo.flat} ({inviteInfo.role})
            </p>
            <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-300">
              Share this code with the resident so they can join via "Use Invite Code" on login.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <code className="rounded-lg bg-white px-3 py-1.5 font-mono text-base font-bold tracking-widest text-emerald-800 ring-1 ring-emerald-200 dark:bg-slate-900 dark:text-emerald-300 dark:ring-emerald-500/30">
              {inviteInfo.code}
            </code>
            <button
              onClick={copyInvite}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 ring-1 ring-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-500/30">
          {error}
        </div>
      )}

      {importMsg && (
        <div className="rounded-xl bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-800 ring-1 ring-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-indigo-500/30">
          {importMsg}
        </div>
      )}

      <Modal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Bulk Import Flats & Members"
        subtitle="Paste from Excel (tab-separated) or CSV. Headers like flatNo, areaSqft, floor, type, Member Name, Mobile Number are auto-detected."
      >
        <form onSubmit={handleImportCsv} className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Member Name &amp; Mobile are optional (creates Owner login).
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
              <Download className="h-3.5 w-3.5" />
              Upload .csv / .tsv
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                className="hidden"
                onChange={(e) => handleCsvFile(e.target.files?.[0])}
              />
            </label>
          </div>
          <textarea
            rows={7}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className={`${inputCls} font-mono text-xs`}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Import Flats &amp; Members
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(importResult)}
        onClose={() => setImportResult(null)}
        title="Import Complete"
        subtitle={
          importResult
            ? `${importResult.importedCount} flat(s) imported, ${importResult.membersCreatedCount} member(s) created`
            : ""
        }
        maxWidth="max-w-2xl"
      >
        {importResult && (
          <div className="space-y-4">
            {importResult.credentials.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    One-time temporary passwords (members must change on first login):
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const csv = [
                          "Flat,Name,Mobile,Temporary Password",
                          ...importResult.credentials.map(
                            (c) => `${c.flatNo},"${c.name}",${c.mobile},${c.tempPassword}`,
                          ),
                        ].join("\n");
                        navigator.clipboard.writeText(csv);
                        toast.success("Credentials copied");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const csv = [
                          "Flat,Name,Mobile,Temporary Password",
                          ...importResult.credentials.map(
                            (c) => `${c.flatNo},"${c.name}",${c.mobile},${c.tempPassword}`,
                          ),
                        ].join("\n");
                        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "member-temp-passwords.csv";
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download CSV
                    </button>
                  </div>
                </div>
                <div className="max-h-60 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                      <tr>
                        <th className="px-3 py-2">Flat</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Mobile</th>
                        <th className="px-3 py-2">Temp Password</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {importResult.credentials.map((c) => (
                        <tr key={`${c.flatNo}-${c.mobile}`}>
                          <td className="px-3 py-1.5 font-semibold">{c.flatNo}</td>
                          <td className="px-3 py-1.5">{c.name}</td>
                          <td className="px-3 py-1.5 font-mono">{c.mobile}</td>
                          <td className="px-3 py-1.5 font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                            {c.tempPassword}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {importResult.membersSkipped.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Skipped member rows ({importResult.membersSkipped.length}):
                </p>
                <div className="max-h-36 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-800/50">
                  {importResult.membersSkipped.map((s, idx) => (
                    <div key={`${s.flatNo}-${idx}`} className="py-0.5 text-slate-600 dark:text-slate-300">
                      <span className="font-semibold">Flat {s.flatNo}</span> ({s.mobile}): {s.reason}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setImportResult(null)}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={showAdd}
        onClose={() => setShowAdd(false)}
        title={editingFlat ? `Edit Flat ${editingFlat.flatNo}` : "Add New Flat"}
        subtitle={editingFlat ? "Update flat configuration and occupancy status" : "Register a flat in your society"}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleAddFlat} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Flat Number</label>
              <input
                required
                value={flatNo}
                onChange={(e) => setFlatNo(e.target.value)}
                placeholder="e.g. 104"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Floor</label>
              <select
                value={floor}
                onChange={(e) => setFloor(e.target.value)}
                className={inputCls}
              >
                <option value="0">Ground (0)</option>
                {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={String(n)}>
                    Floor {n}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Configuration</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className={inputCls}
              >
                {["1RK", "1BHK", "2BHK", "3BHK", "4BHK", "Penthouse", "Shop / Commercial", "Office"].map(
                  (opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ),
                )}
              </select>
            </div>
            <div>
              <label className={labelCls}>Area (sq ft)</label>
              <input
                type="number"
                value={areaSqft}
                onChange={(e) => setAreaSqft(e.target.value)}
                placeholder="850"
                className={inputCls}
              />
            </div>
            {editingFlat && (
              <div className="sm:col-span-2">
                <label className={labelCls}>Occupancy Status</label>
                <select
                  value={flatStatus}
                  onChange={(e) => setFlatStatus(e.target.value as "occupied" | "vacant")}
                  className={inputCls}
                >
                  <option value="occupied">Occupied</option>
                  <option value="vacant">Vacant</option>
                </select>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {editingFlat ? "Save Changes" : "Save Flat"}
            </button>
          </div>
        </form>
      </Modal>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("flats.searchPlaceholder")}
          className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-10 pr-4 text-sm shadow-2xs focus:border-indigo-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900"
        />
      </div>

      {loading ? (
        <LoadingCards count={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="No flats found"
          description="Add your society's flats or adjust your search filter."
        />
      ) : (
        <>
          <div className="grid gap-3 md:hidden">
            {filtered.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-bold text-slate-900 dark:text-white">
                      Flat {f.flatNo}
                    </span>
                    <StatusBadge status={f.status} />
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Floor {f.floor} · {f.type} · {f.areaSqft} sq ft
                  </p>
                </div>
                {canManageFlats && (
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => openMembers(f)}
                      className="rounded-xl bg-slate-100 p-2 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      title="Residents"
                    >
                      <UserCheck className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleInvite(f.id, f.flatNo)}
                      className="rounded-xl bg-indigo-50 p-2 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                      title="Generate Invite"
                    >
                      <UserPlus className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => openEditFlat(f)}
                      className="rounded-xl bg-slate-100 p-2 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      title="Edit Flat"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    {canDeleteFlat && (
                      <button
                        onClick={() => setDeleteFlatTarget(f)}
                        className="rounded-xl bg-rose-50 p-2 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400"
                        title="Delete Flat"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="hidden overflow-hidden rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3.5">Flat</th>
                  <th className="px-5 py-3.5">Floor</th>
                  <th className="px-5 py-3.5">Type</th>
                  <th className="px-5 py-3.5">Area</th>
                  <th className="px-5 py-3.5">Status</th>
                  {canManageFlats && <th className="px-5 py-3.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((f) => (
                  <tr key={f.id} className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                    <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                      {f.flatNo}
                    </td>
                    <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">{f.floor}</td>
                    <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">{f.type}</td>
                    <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">
                      {f.areaSqft} sq ft
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={f.status} />
                    </td>
                    {canManageFlats && (
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex gap-2">
                          <button
                            onClick={() => openMembers(f)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            Residents
                          </button>
                          <button
                            onClick={() => handleInvite(f.id, f.flatNo)}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300"
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                            Invite
                          </button>
                          <button
                            onClick={() => openEditFlat(f)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"
                            title="Edit Flat"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          {canDeleteFlat && (
                            <button
                              onClick={() => setDeleteFlatTarget(f)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                              title="Delete Flat"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Residents / Assignment / Transfer Modal */}
      {activeFlat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900 dark:ring-1 dark:ring-slate-800">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Flat {activeFlat.flatNo} — Residents & Ownership
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Manage current residents or transfer flat ownership on sale
                </p>
              </div>
              <button
                onClick={() => setActiveFlat(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setModalTab("residents")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  modalTab === "residents"
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                Residents ({members.length})
              </button>
              <button
                type="button"
                onClick={() => setModalTab("transfer")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  modalTab === "transfer"
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                Transfer Ownership (Sale)
              </button>
            </div>

            {modalTab === "residents" ? (
              <>
                <div className="mt-4 space-y-2">
                  {members.length === 0 ? (
                    <p className="text-xs text-slate-500">No residents assigned to this flat yet.</p>
                  ) : (
                    members.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm dark:bg-slate-800/70"
                      >
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-white">
                            {m.name}{" "}
                            <span className="ml-1 text-xs font-medium capitalize text-indigo-600 dark:text-indigo-400">
                              ({m.role})
                            </span>
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {m.mobile}
                            {m.validTo ? ` · Expires ${m.validTo.slice(0, 10)}` : ""}
                          </p>
                        </div>
                        <button
                          onClick={() => setMoveOutTarget(m)}
                          className="rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                        >
                          Move Out
                        </button>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={handleAssignMember}
                  className="mt-5 space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Assign Resident (One-time password generated)
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      required
                      value={mName}
                      onChange={(e) => setMName(e.target.value)}
                      placeholder="Full name"
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                    />
                    <input
                      required
                      inputMode="numeric"
                      maxLength={10}
                      value={mMobile}
                      onChange={(e) => setMMobile(digitsOnly10(e.target.value))}
                      placeholder="10-digit mobile"
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select
                      value={mRole}
                      onChange={(e) => setMRole(e.target.value as "owner" | "tenant" | "family")}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="owner">Owner</option>
                      <option value="tenant">Tenant</option>
                      <option value="family">Family Member</option>
                    </select>
                    {mRole === "tenant" && (
                      <input
                        type="date"
                        value={mValidTo}
                        onChange={(e) => setMValidTo(e.target.value)}
                        title="Move-out / expiry date"
                        className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                      />
                    )}
                  </div>
                  <button
                    type="submit"
                    className="w-full rounded-xl bg-indigo-600 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                  >
                    Assign to Flat {activeFlat.flatNo}
                  </button>
                </form>
              </>
            ) : (
              <div className="mt-4 space-y-4">
                <form onSubmit={handleTransfer} className="space-y-3">
                  <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                    Transferring ownership revokes the previous owner&apos;s access and preserves
                    any unpaid bills on Flat {activeFlat.flatNo}.
                  </div>

                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={tInviteOnly}
                      onChange={(e) => setTInviteOnly(e.target.checked)}
                    />
                    Generate a Buyer Invite Code instead (buyer sets their own password)
                  </label>

                  {tInviteOnly ? (
                    <div>
                      <label className={labelCls}>Buyer 10-digit Mobile (optional, binds invite)</label>
                      <input
                        inputMode="numeric"
                        maxLength={10}
                        value={tMobile}
                        onChange={(e) => setTMobile(digitsOnly10(e.target.value))}
                        placeholder="Optional: 9876543210"
                        className={inputCls}
                      />
                    </div>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <input
                        required
                        value={tName}
                        onChange={(e) => setTName(e.target.value)}
                        placeholder="New owner name"
                        className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                      />
                      <input
                        required
                        inputMode="numeric"
                        maxLength={10}
                        value={tMobile}
                        onChange={(e) => setTMobile(digitsOnly10(e.target.value))}
                        placeholder="New owner 10-digit mobile"
                        className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    className="w-full rounded-xl bg-rose-600 py-2 text-sm font-semibold text-white hover:bg-rose-700"
                  >
                    {tInviteOnly ? "Revoke Old Owner & Create Buyer Invite" : "Complete Transfer"}
                  </button>
                </form>

                {history.length > 0 && (
                  <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Ownership History
                    </p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {history.map((h) => (
                        <li
                          key={h.id}
                          className="flex justify-between rounded-lg bg-slate-50 px-3 py-1.5 dark:bg-slate-800/60"
                        >
                          <span className="font-medium text-slate-900 dark:text-white">
                            {h.name}
                          </span>
                          <span className="text-slate-500">
                            {h.startDate.slice(0, 10)} → {h.endDate ? h.endDate.slice(0, 10) : "Present"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <Modal
        open={Boolean(inviteTarget)}
        onClose={() => setInviteTarget(null)}
        title={inviteTarget ? `Generate Invite — Flat ${inviteTarget.flatLabel}` : "Generate Invite"}
        subtitle="Optionally bind the invite code to the intended resident's 10-digit mobile."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateInvite} className="space-y-4">
          <div>
            <label className={labelCls}>Role</label>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as "owner" | "tenant" | "family")}
              className={inputCls}
            >
              <option value="owner">Owner</option>
              <option value="tenant">Tenant</option>
              <option value="family">Family Member</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Intended 10-digit Mobile (optional)</label>
            <input
              inputMode="numeric"
              maxLength={10}
              value={inviteMobile}
              onChange={(e) => setInviteMobile(digitsOnly10(e.target.value))}
              placeholder="9876543210 (recommended)"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setInviteTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Generate Code
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(deleteFlatTarget)}
        title="Delete Flat?"
        description={`Delete Flat ${deleteFlatTarget?.flatNo}? Flats with existing bills, payments, or residents cannot be deleted.`}
        confirmLabel="Delete Flat"
        onConfirm={confirmDeleteFlat}
        onCancel={() => setDeleteFlatTarget(null)}
      />

      <Modal
        open={Boolean(inviteTarget)}
        onClose={() => setInviteTarget(null)}
        title={inviteTarget ? `Generate Invite — Flat ${inviteTarget.flatLabel}` : "Generate Invite"}
        subtitle="Optionally bind the invite code to the intended resident's 10-digit mobile."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateInvite} className="space-y-4">
          <div>
            <label className={labelCls}>Role</label>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as "owner" | "tenant" | "family")}
              className={inputCls}
            >
              <option value="owner">Owner</option>
              <option value="tenant">Tenant</option>
              <option value="family">Family Member</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Intended 10-digit Mobile (optional)</label>
            <input
              inputMode="numeric"
              maxLength={10}
              value={inviteMobile}
              onChange={(e) => setInviteMobile(digitsOnly10(e.target.value))}
              placeholder="9876543210 (recommended)"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setInviteTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Generate Code
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(moveOutTarget)}
        title="Move Out Resident?"
        description={`Remove ${moveOutTarget?.name} (${moveOutTarget?.role}) from Flat ${activeFlat?.flatNo}?`}
        confirmLabel="Confirm Move Out"
        onConfirm={confirmMoveOut}
        onCancel={() => setMoveOutTarget(null)}
      />
    </div>
  );
}

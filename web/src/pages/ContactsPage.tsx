import { Pencil, Phone, PhoneCall, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { digitsOnly10, INVALID_MOBILE_MSG } from "../lib/phone";
import { COMMITTEE_DIRECTORY_ROLES, COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Contact {
  id: string;
  name: string;
  category: string;
  phone: string;
  notes: string | null;
  createdBy?: string;
}

export default function ContactsPage() {
  const { user, role } = useAuthStore();
  const t = useT();
  const canAddContact = role ? COMMITTEE_DIRECTORY_ROLES.includes(role) : false;
  const isOfficeBearer = role ? COMMITTEE_ROLES.includes(role) : false;

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingContact, setEditingContact] = useState<Contact | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("utility");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);

  async function loadContacts() {
    const res = await apiRequest<{ contacts: Contact[] }>("/directory/contacts");
    setContacts(res.contacts);
    setLoading(false);
  }

  useEffect(() => {
    loadContacts().catch((err) => {
      setLoading(false);
      toast.error(err.message);
    });
  }, []);

  function openAddModal() {
    setEditingContact(null);
    setName("");
    setCategory("utility");
    setPhone("");
    setNotes("");
    setShowForm(true);
  }

  function openEditModal(c: Contact) {
    setEditingContact(c);
    setName(c.name);
    setCategory(c.category);
    setPhone(c.phone);
    setNotes(c.notes || "");
    setShowForm(true);
  }

  function closeFormModal() {
    setShowForm(false);
    setEditingContact(null);
  }

  async function handleSaveContact(e: FormEvent) {
    e.preventDefault();
    try {
      if (editingContact) {
        await apiRequest(`/directory/contacts/${editingContact.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name, category, phone, notes }),
        });
        toast.success("Contact updated");
      } else {
        await apiRequest("/directory/contacts", {
          method: "POST",
          body: JSON.stringify({ name, category, phone, notes }),
        });
        toast.success("Contact added");
      }
      setName("");
      setPhone("");
      setNotes("");
      closeFormModal();
      await loadContacts();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : editingContact
            ? "Failed to update contact"
            : "Failed to add contact",
      );
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/directory/contacts/${deleteTarget.id}`, { method: "DELETE" });
      toast.success("Contact removed");
      setDeleteTarget(null);
      await loadContacts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove contact");
    }
  }

  const filtered = contacts.filter(
    (c) =>
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      c.category.toLowerCase().includes(search.toLowerCase()) ||
      (c.notes || "").toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("contacts.title")}
        subtitle={t("contacts.subtitle")}
        action={
          canAddContact && (
            <button
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              {t("contacts.add")}
            </button>
          )
        }
      />

      <Modal
        open={canAddContact && showForm}
        onClose={closeFormModal}
        title={editingContact ? "Edit Important Contact" : "Add Important Contact"}
        subtitle="Utility, vendor, medical, or emergency number for residents"
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSaveContact} className="space-y-4">
          <div>
            <label className={labelCls}>Name / Service</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Raju Key Maker"
              className={inputCls}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputCls}
              >
                <option value="utility">Utility (Plumber, Key Maker)</option>
                <option value="vendor">Vendor (Water Tanker, Gas)</option>
                <option value="emergency">Emergency (Fire, Police, Lift)</option>
                <option value="medical">Medical / Ambulance</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Phone Number</label>
              <input
                required
                inputMode="numeric"
                maxLength={10}
                pattern="[0-9]{10}"
                title={INVALID_MOBILE_MSG}
                value={phone}
                onChange={(e) => setPhone(digitsOnly10(e.target.value))}
                placeholder="10-digit mobile"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Notes (optional)</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. 24x7 available"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeFormModal}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {editingContact ? "Update Contact" : "Save Contact"}
            </button>
          </div>
        </form>
      </Modal>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("contacts.searchPlaceholder")}
          className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-10 pr-4 text-sm text-slate-900 shadow-2xs placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-500"
        />
      </div>

      {loading ? (
        <LoadingCards count={3} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={PhoneCall}
          title="No contacts added yet"
          description="Committee members can add helpful society contacts like key makers, water tankers, and electricians."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((c) => (
            <div
              key={c.id}
              className="flex flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-slate-900 dark:text-white">{c.name}</h3>
                  <StatusBadge status={c.category} />
                </div>
                {c.notes && (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{c.notes}</p>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
                <a
                  href={`tel:${c.phone}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                >
                  <Phone className="h-3.5 w-3.5" />
                  {c.phone}
                </a>
                {(isOfficeBearer || c.createdBy === user?.id) && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => openEditModal(c)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"
                      title="Edit contact"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setDeleteTarget(c)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="Delete contact"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Contact?"
        description={`Remove "${deleteTarget?.name}" from Important Contacts? This cannot be undone.`}
        confirmLabel="Delete Contact"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

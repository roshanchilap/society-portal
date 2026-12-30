import { Send, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { useScrollLock } from "../lib/useScrollLock";
import { useAuthStore } from "../store/authStore";
import { toast } from "../store/toastStore";
import { StatusBadge } from "./ui";

interface SupportTicketDetail {
  id: string;
  subject: string;
  message: string;
  priority: string;
  status: "open" | "in_progress" | "resolved";
  createdAt: string;
}

interface SupportMsg {
  id: string;
  senderId: string;
  senderRole: "society" | "superadmin";
  senderName: string;
  message: string;
  createdAt: string;
}

export default function SupportChatModal({
  ticketId,
  mode,
  subtitle,
  onClose,
  onUpdated,
}: {
  ticketId: string | null;
  mode: "society" | "superadmin";
  subtitle?: string;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const user = useAuthStore((s) => s.user);
  const [ticket, setTicket] = useState<SupportTicketDetail | null>(null);
  const [messages, setMessages] = useState<SupportMsg[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const endRef = useRef<HTMLDivElement>(null);
  useScrollLock(Boolean(ticketId));
  const prevLen = useRef(0);

  const basePath = mode === "superadmin" ? "/superadmin/support" : "/directory/support";

  async function loadThread() {
    if (!ticketId) return;
    const res = await apiRequest<{ ticket: SupportTicketDetail; messages: SupportMsg[] }>(
      `${basePath}/${ticketId}/messages`,
    );
    setTicket(res.ticket);
    setMessages(res.messages);
  }

  useEffect(() => {
    if (!ticketId) return;
    prevLen.current = 0;
    loadThread().catch((err) => toast.error(err.message));
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        loadThread().catch(() => {});
      }
    }, 3000);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        loadThread().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ticketId, mode]);

  useEffect(() => {
    if (messages.length > prevLen.current) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    prevLen.current = messages.length;
  }, [messages.length]);

  useEffect(() => {
    if (!ticketId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ticketId, onClose]);

  async function handleQuickStatus(next: "open" | "in_progress" | "resolved") {
    if (!ticketId || mode !== "superadmin" || ticket?.status === next) return;
    try {
      await apiRequest(`${basePath}/${ticketId}/messages`, {
        method: "POST",
        body: JSON.stringify({ status: next }),
      });
      toast.success(`Ticket marked as ${next.replace("_", " ")}`);
      await loadThread();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update status");
    }
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!ticketId || !text.trim() || sending) return;
    const trimmed = text.trim();
    const optimistic: SupportMsg = {
      id: `opt-${Date.now()}`,
      senderId: user?.id || "",
      senderRole: mode,
      senderName: user?.name || "You",
      message: trimmed,
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, optimistic]);
    setText("");
    setSending(true);

    try {
      await apiRequest(`${basePath}/${ticketId}/messages`, {
        method: "POST",
        body: JSON.stringify({ message: trimmed }),
      });
      await loadThread();
      onUpdated?.();
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      setText(trimmed);
      toast.error(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
    }
  }

  if (!ticketId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 sm:h-[82vh] sm:rounded-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {ticket && <StatusBadge status={ticket.status} />}
              {ticket?.priority === "urgent" && <StatusBadge status="urgent" />}
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                Live
              </span>
            </div>
            <h3 className="mt-1.5 truncate text-base font-bold text-slate-900 dark:text-white">
              {ticket?.subject || "Support Ticket"}
            </h3>
            {subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Thread */}
        <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-4 dark:bg-slate-950/70 sm:px-6">
          {ticket && (
            <div className="rounded-2xl bg-white p-4 text-sm text-slate-700 shadow-2xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800">
              <p className="whitespace-pre-wrap leading-relaxed">{ticket.message}</p>
              <p className="mt-2 text-[11px] text-slate-400">
                Opened {new Date(ticket.createdAt).toLocaleString("en-IN")}
              </p>
            </div>
          )}

          {messages.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No messages yet. Write a reply below.
            </p>
          ) : (
            <div className="space-y-2.5 pt-1">
              {messages.map((m) => {
                const isMine = m.senderRole === mode;
                return (
                  <div key={m.id} className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}>
                    <div
                      className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm shadow-2xs ${
                        isMine
                          ? "rounded-br-xs bg-indigo-600 text-white"
                          : "rounded-bl-xs bg-white text-slate-800 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-700"
                      }`}
                    >
                      {!isMine && (
                        <p className="mb-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                          {m.senderName} ({m.senderRole === "superadmin" ? "Platform Admin" : "Society"})
                        </p>
                      )}
                      <p className="whitespace-pre-wrap leading-snug">{m.message}</p>
                      <p
                        className={`mt-1 text-right text-[10px] ${
                          isMine ? "text-indigo-100/90" : "text-slate-400"
                        }`}
                      >
                        {new Date(m.createdAt).toLocaleTimeString("en-IN", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Composer */}
        {ticket?.status === "resolved" ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs dark:border-slate-800 dark:bg-slate-900">
            <span className="font-medium text-slate-500 dark:text-slate-400">
              This ticket is resolved and locked for replies.
            </span>
            {mode === "superadmin" && (
              <button
                type="button"
                onClick={() => handleQuickStatus("open")}
                className="rounded-full bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Reopen Ticket
              </button>
            )}
          </div>
        ) : (
        <form
          onSubmit={handleSend}
          className="shrink-0 space-y-2.5 border-t border-slate-200 bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900 sm:px-5 sm:pb-3"
        >
          {mode === "superadmin" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["open", "Open"],
                  ["in_progress", "In Progress"],
                  ["resolved", "Resolved"],
                ] as const
              ).map(([val, label]) => {
                const active = ticket?.status === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => handleQuickStatus(val)}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              required
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write a reply..."
              className="min-w-0 flex-1 rounded-full border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={sending}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-indigo-600 px-4 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send</span>
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}

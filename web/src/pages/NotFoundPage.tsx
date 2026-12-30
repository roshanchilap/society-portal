import { ArrowLeft, FileQuestion } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuthStore } from "../store/authStore";

export default function NotFoundPage() {
  const { token, role } = useAuthStore();
  const homePath = !token ? "/login" : role === "superadmin" ? "/superadmin" : "/dashboard";

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 text-center dark:bg-slate-950">
      <div className="rounded-3xl bg-white p-8 shadow-sm ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:p-10">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
          <FileQuestion className="h-7 w-7" />
        </div>
        <p className="mt-4 text-xs font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400">
          404 · Page Not Found
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          This route doesn&apos;t exist
        </h1>
        <p className="mt-2 max-w-sm text-sm text-slate-500 dark:text-slate-400">
          The page you&apos;re looking for may have been moved or the URL is incorrect.
        </p>
        <Link
          to={homePath}
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700"
        >
          <ArrowLeft className="h-4 w-4" />
          {token ? "Back to Dashboard" : "Go to Login"}
        </Link>
      </div>
    </div>
  );
}

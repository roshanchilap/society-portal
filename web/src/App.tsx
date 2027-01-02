import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import ProtectedRoute from "./components/ProtectedRoute";
import BillingPage from "./pages/BillingPage";
import CommitteePage from "./pages/CommitteePage";
import ComplaintsPage from "./pages/ComplaintsPage";
import ContactsPage from "./pages/ContactsPage";
import DashboardPage from "./pages/DashboardPage";
import DocumentsPage from "./pages/DocumentsPage";
import ExpensesPage from "./pages/ExpensesPage";
import FlatsPage from "./pages/FlatsPage";
import LoginPage from "./pages/LoginPage";
import MeetingsPage from "./pages/MeetingsPage";
import NotFoundPage from "./pages/NotFoundPage";
import NoticesPage from "./pages/NoticesPage";
import ProfilePage from "./pages/ProfilePage";
import SuperadminPage from "./pages/SuperadminPage";
import SuperadminTicketsPage from "./pages/SuperadminTicketsPage";
import VerifyLetterPage from "./pages/VerifyLetterPage";
import { COMMITTEE_ROLES, useAuthStore } from "./store/authStore";
import { useThemeStore } from "./store/themeStore";

export default function App() {
  const restore = useAuthStore((s) => s.restore);
  const initTheme = useThemeStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
    restore();
  }, [initTheme, restore]);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/verify/:token" element={<VerifyLetterPage />} />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Layout>
                <DashboardPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/flats"
          element={
            <ProtectedRoute allowedRoles={COMMITTEE_ROLES}>
              <Layout>
                <FlatsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/billing"
          element={
            <ProtectedRoute
              allowedRoles={[
                "chairman",
                "secretary",
                "treasurer",
                "committee",
                "manager",
                "owner",
                "family",
                "auditor",
              ]}
            >
              <Layout>
                <BillingPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/expenses"
          element={
            <ProtectedRoute allowedRoles={COMMITTEE_ROLES}>
              <Layout>
                <ExpensesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/notices"
          element={
            <ProtectedRoute>
              <Layout>
                <NoticesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/complaints"
          element={
            <ProtectedRoute>
              <Layout>
                <ComplaintsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/contacts"
          element={
            <ProtectedRoute>
              <Layout>
                <ContactsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/members"
          element={<Navigate to="/committee?tab=members" replace />}
        />
        <Route
          path="/documents"
          element={
            <ProtectedRoute>
              <Layout>
                <DocumentsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/committee"
          element={
            <ProtectedRoute>
              <Layout>
                <CommitteePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/meetings"
          element={
            <ProtectedRoute
              allowedRoles={[
                "chairman",
                "secretary",
                "treasurer",
                "committee",
                "manager",
                "owner",
                "family",
                "auditor",
              ]}
            >
              <Layout>
                <MeetingsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/profile"
          element={
            <ProtectedRoute>
              <Layout>
                <ProfilePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/superadmin"
          element={
            <ProtectedRoute allowedRoles={["superadmin"]}>
              <Layout>
                <SuperadminPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/superadmin/tickets"
          element={
            <ProtectedRoute allowedRoles={["superadmin"]}>
              <Layout>
                <SuperadminTicketsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
}

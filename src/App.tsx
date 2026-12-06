import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router';
import { useTranslation } from 'react-i18next';
import LoginPage from './features/auth/LoginPage';
import ProfilePicker from './features/auth/ProfilePicker';
import RegisterPage from './features/auth/RegisterPage';
import WaitingPage from './features/auth/WaitingPage';
import TreePage from './features/tree/TreePage';
import DeclarePage from './features/declare/DeclarePage';
import CompleteFamily from './features/declare/CompleteFamily';
import NotificationsPage from './features/notifications/NotificationsPage';
import KinshipPage from './features/kinship/KinshipPage';
import SettingsPage from './features/settings/SettingsPage';
import AdminLayout from './features/admin/AdminLayout';
import PendingProfiles from './features/admin/PendingProfiles';
import Disputes from './features/admin/Disputes';
import StuckDeclarations from './features/admin/StuckDeclarations';
import MergeTool from './features/admin/MergeTool';
import MembersSearch from './features/admin/MembersSearch';
import { useSession } from './features/auth/useSession';
import SessionProvider from './features/auth/SessionProvider';
import SessionGate from './features/auth/SessionGate';
import JoinPage from './features/join/JoinPage';

export function AppRoutes() {
  const { t } = useTranslation();
  const { isAdmin, offline } = useSession();
  return (
    <>
      <nav className="app-nav">
        <NavLink to="/tree">{t('nav.tree')}</NavLink>
        <NavLink to="/family">{t('nav.family')}</NavLink>
        <NavLink to="/notifications">{t('nav.notifications')}</NavLink>
        <NavLink to="/settings">{t('nav.settings')}</NavLink>
        {isAdmin && <NavLink to="/admin">{t('nav.admin')}</NavLink>}
      </nav>
      {offline && (
        <p role="status" className="offline-banner">
          {t('session.offline')}
        </p>
      )}
      <Routes>
        <Route path="/" element={<Navigate to="/tree" replace />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profiles" element={<ProfilePicker />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/waiting" element={<WaitingPage />} />
        <Route path="/tree/:personId?" element={<TreePage />} />
        <Route path="/declare" element={<DeclarePage />} />
        <Route path="/family" element={<CompleteFamily />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/kinship/:personId" element={<KinshipPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<Navigate to="inscriptions" replace />} />
          <Route path="inscriptions" element={<PendingProfiles />} />
          <Route path="conflits" element={<Disputes />} />
          <Route path="bloquees" element={<StuckDeclarations />} />
          <Route path="fusion" element={<MergeTool />} />
          <Route path="membres" element={<MembersSearch />} />
        </Route>
        <Route path="/join/:token" element={<JoinPage />} />
      </Routes>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <SessionProvider>
        <SessionGate>
          <AppRoutes />
        </SessionGate>
      </SessionProvider>
    </BrowserRouter>
  );
}

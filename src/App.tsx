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
import AdminPage from './features/admin/AdminPage';
import SessionProvider from './features/auth/SessionProvider';
import SessionGate from './features/auth/SessionGate';
import JoinPage from './features/join/JoinPage';

export function AppRoutes() {
  const { t } = useTranslation();
  return (
    <>
      <nav className="app-nav">
        <NavLink to="/tree">{t('nav.tree')}</NavLink>
        <NavLink to="/family">{t('nav.family')}</NavLink>
        <NavLink to="/notifications">{t('nav.notifications')}</NavLink>
        <NavLink to="/settings">{t('nav.settings')}</NavLink>
      </nav>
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
        <Route path="/admin/*" element={<AdminPage />} />
        <Route path="/join/:token" element={<JoinPage />} />
      </Routes>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <SessionGate>
          <AppRoutes />
        </SessionGate>
      </SessionProvider>
    </BrowserRouter>
  );
}

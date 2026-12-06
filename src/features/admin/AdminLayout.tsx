import { Navigate, NavLink, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/useSession';

/** Console d'administration : réservée aux admins (les autres retournent à l'arbre). */
export default function AdminLayout() {
  const { t } = useTranslation();
  const { isAdmin } = useSession();
  if (!isAdmin) return <Navigate to="/tree" replace />;
  return (
    <main className="admin-page">
      <h1>{t('page.admin')}</h1>
      <nav className="seg admin-nav" aria-label={t('page.admin')}>
        <NavLink to="/admin/inscriptions">{t('admin.nav.registrations')}</NavLink>
        <NavLink to="/admin/conflits">{t('admin.nav.disputes')}</NavLink>
        <NavLink to="/admin/bloquees">{t('admin.nav.stuck')}</NavLink>
        <NavLink to="/admin/fusion">{t('admin.nav.merge')}</NavLink>
        <NavLink to="/admin/membres">{t('admin.nav.members')}</NavLink>
      </nav>
      <Outlet />
    </main>
  );
}

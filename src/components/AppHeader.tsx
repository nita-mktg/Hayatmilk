import { NavLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useSession } from '../features/auth/useSession';
import Brand from './Brand';

/** Bandeau collant marine : marque, profil actif et onglets (seulement avec un profil validé). */
export default function AppHeader() {
  const { t } = useTranslation();
  const { status, profile, isAdmin } = useSession();
  const ready = status === 'ready' && profile?.status === 'approved';
  return (
    <header className="top">
      <div className="top-in">
        <div className="top-row">
          <Brand />
          {ready && profile.display_name && <bdi className="who">{profile.display_name}</bdi>}
        </div>
        {ready && (
          <nav className="tabs" aria-label={t('nav.label')}>
            <NavLink to="/tree">{t('nav.tree')}</NavLink>
            <NavLink to="/family">{t('nav.family')}</NavLink>
            <NavLink to="/notifications">{t('nav.notifications')}</NavLink>
            <NavLink to="/settings">{t('nav.settings')}</NavLink>
            {isAdmin && <NavLink to="/admin">{t('nav.admin')}</NavLink>}
          </nav>
        )}
      </div>
    </header>
  );
}

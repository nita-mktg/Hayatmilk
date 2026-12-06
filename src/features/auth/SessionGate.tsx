import { useEffect, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useSession, type SessionStatus } from './useSession';

const PUBLIC_PREFIXES = ['/join/'];

/** Page où envoyer l'utilisateur, ou null s'il est déjà au bon endroit. */
export function redirectFor(status: SessionStatus, profileCount: number, path: string): string | null {
  if (PUBLIC_PREFIXES.some((p) => path.startsWith(p))) return null;
  switch (status) {
    case 'signed_out':
      return path === '/login' ? null : '/login';
    case 'choose_profile':
      if (profileCount === 0) return path === '/register' ? null : '/register';
      return path === '/profiles' || path === '/register' ? null : '/profiles';
    case 'pending':
    case 'rejected':
    case 'suspended':
      return path === '/waiting' || path === '/profiles' ? null : '/waiting';
    case 'ready':
      return path === '/login' || path === '/waiting' ? '/tree' : null;
  }
}

/** Redirige selon l'état de la session (signed_out → /login, choose_profile → /profiles, pending/rejected/suspended → /waiting). */
export default function SessionGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { status, profiles, loading, loadError, refresh } = useSession();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const target = loading || loadError ? null : redirectFor(status, profiles.length, pathname);

  useEffect(() => {
    if (target) void navigate(target, { replace: true });
  }, [target, navigate]);

  if (loading)
    return (
      <p role="status" className="splash">
        {t('app.loading')}
      </p>
    );
  if (loadError) {
    return (
      <main className="auth">
        <p role="alert" className="banner err">
          {t('session.load_error')}
        </p>
        <button type="button" className="btn" onClick={() => void refresh()}>
          {t('session.retry')}
        </button>
      </main>
    );
  }
  // Pas de rendu des pages protégées tant qu'une redirection est due.
  if (target) return null;
  return <>{children}</>;
}


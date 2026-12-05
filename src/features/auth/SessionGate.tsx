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
    case 'suspended':
      return path === '/waiting' || path === '/profiles' ? null : '/waiting';
    case 'ready':
      return path === '/login' || path === '/waiting' ? '/tree' : null;
  }
}

/** Redirige selon l'état de la session (signed_out → /login, choose_profile → /profiles, pending → /waiting). */
export default function SessionGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { status, profiles, loading } = useSession();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const target = loading ? null : redirectFor(status, profiles.length, pathname);

  useEffect(() => {
    if (target) void navigate(target, { replace: true });
  }, [target, navigate]);

  if (loading) return <p role="status">{t('app.loading')}</p>;
  return <>{children}</>;
}


import type { ReactNode } from 'react';
import Brand from './Brand';

/** Écrans hors session (connexion, choix du profil, inscription, attente) : carte centrée, marque en tête. */
export default function AuthShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="auth">
      <div className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>
        <Brand />
        {children}
      </div>
    </main>
  );
}

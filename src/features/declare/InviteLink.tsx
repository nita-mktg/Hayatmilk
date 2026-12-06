import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';

/** « Inviter cette personne » : lien /join/:token partagé (navigator.share), sinon copié. */
export default function InviteLink({ personId }: { personId: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function invite() {
    setBusy(true);
    setError(null);
    setCopied(null);
    try {
      const token = await rpc<string>('create_invitation', { p_person: personId });
      const url = `${window.location.origin}/join/${token}`;
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: t('invite.shareTitle'), url });
        } catch (e) {
          if ((e as Error).name !== 'AbortError') throw e; // partage annulé par l'utilisateur
        }
      } else {
        await navigator.clipboard?.writeText(url).catch(() => {});
        setCopied(url); // affiché aussi, à copier à la main si le presse-papiers est indisponible
      }
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="invite-link">
      <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void invite()}>
        {t('invite.button')}
      </button>
      {copied && (
        <p role="status">
          {t('invite.copied')} <bdi dir="ltr">{copied}</bdi>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

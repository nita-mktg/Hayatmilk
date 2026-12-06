import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { clearRpcCache, rpc, supabase } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';
import { useSession } from '../auth/useSession';

interface Props {
  profileId: string;
  personId: string;
}

/** Fichiers du bucket photos de la personne : suppression au mieux (le serveur ne touche pas à Storage). */
async function removePhotos(personId: string): Promise<void> {
  try {
    const bucket = supabase.storage.from('photos');
    const { data } = await bucket.list(personId);
    if (data?.length) await bucket.remove(data.map((f) => `${personId}/${f.name}`));
  } catch {
    /* sans effet : la fiche n'y fait plus référence */
  }
}

/** Télécharger mes données (JSON) et supprimer ce profil (double confirmation). */
export default function PrivacyActions({ profileId, personId }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { profiles, refresh, changeProfile, signOut } = useSession();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setError(null);
    try {
      const data = await rpc<unknown>('export_my_data', { p_person: personId });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'kelewey-mes-donnees.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorMessage(t, err));
    }
  }

  async function remove() {
    setError(null);
    setBusy(true);
    try {
      await removePhotos(personId);
      await rpc('delete_my_profile', { p_profile: profileId });
      clearRpcCache();
      if (profiles.some((p) => p.profile_id !== profileId)) {
        await refresh();
        changeProfile();
        navigate('/profiles');
      } else {
        await signOut();
        navigate('/login');
      }
    } catch (err) {
      setError(errorMessage(t, err));
      setBusy(false);
    }
  }

  return (
    <section className="panel danger-zone">
      <h2>{t('settings.privacy.title')}</h2>
      <div className="actions">
        <button type="button" className="btn ghost" onClick={() => void download()}>
          {t('settings.export')}
        </button>
        {step === 0 && (
          <button type="button" className="btn soft-bad" onClick={() => setStep(1)}>
            {t('settings.delete')}
          </button>
        )}
      </div>
      {step === 1 && (
        <div role="group" aria-label={t('settings.delete')} className="confirm-box">
          <p>{t('settings.delete.explain')}</p>
          <div className="actions">
            <button type="button" className="btn danger" onClick={() => setStep(2)}>
              {t('settings.delete.continue')}
            </button>
            <button type="button" className="btn outline" onClick={() => setStep(0)}>
              {t('settings.cancel')}
            </button>
          </div>
        </div>
      )}
      {step === 2 && (
        <div role="alertdialog" aria-label={t('settings.delete.confirm_title')} className="confirm-box">
          <p>{t('settings.delete.confirm_title')}</p>
          <div className="actions">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void remove()}>
              {t('settings.delete.confirm')}
            </button>
            <button type="button" className="btn outline" disabled={busy} onClick={() => setStep(0)}>
              {t('settings.cancel')}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

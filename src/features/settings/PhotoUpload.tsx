import { useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { resizeImage } from '../../lib/images';
import { rpc, supabase } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';

/** Photo de profil : redimensionnée (512 px, WebP), envoyée au bucket photos sous <person_id>/<uuid>.webp. */
export default function PhotoUpload({ personId }: { personId: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setSaved(false);
    setBusy(true);
    try {
      const blob = await resizeImage(file);
      const path = `${personId}/${crypto.randomUUID()}.webp`;
      const { error: upErr } = await supabase.storage.from('photos').upload(path, blob, { contentType: 'image/webp' });
      if (upErr) throw upErr;
      await rpc('update_person', { p_person: personId, p_fields: { photo_path: path } });
      setSaved(true);
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('settings.photo.title')}</h2>
      <label>
        {t('settings.photo.choose')}
        <input type="file" accept="image/*" disabled={busy} onChange={(e) => void pick(e)} />
      </label>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{t('settings.photo.saved')}</p>}
    </section>
  );
}

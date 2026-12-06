import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LANGS, setLanguage, type Lang } from '../../i18n';
import { rpc } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';
import { useSession } from '../auth/useSession';
import PhotoUpload from './PhotoUpload';
import PinForm from './PinForm';
import PrivacyActions from './PrivacyActions';
import PushSection from './PushSection';
import VisibilityForm, { type PrivateData, type Visibility } from './VisibilityForm';

interface Settings {
  visibility: Visibility;
  private: PrivateData;
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const { profile } = useSession();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const personId = profile?.person_id;
  useEffect(() => {
    if (!personId) return;
    let alive = true;
    rpc<Settings>('my_settings', { p_person: personId }).then(
      (s) => alive && setSettings(s),
      (e) => alive && setError(errorMessage(t, e)),
    );
    return () => {
      alive = false;
    };
  }, [personId, t]);

  async function changeLanguage(lang: Lang) {
    setLanguage(lang);
    try {
      await rpc('set_locale', { p_locale: lang });
    } catch (e) {
      setError(errorMessage(t, e));
    }
  }

  if (!profile) return null;
  return (
    <main>
      <h1>{t('page.settings')}</h1>
      <label>
        {t('settings.language')}
        <select value={i18n.language} onChange={(e) => void changeLanguage(e.target.value as Lang)}>
          {LANGS.map((l) => (
            <option key={l} value={l}>
              {t(`lang.${l}`)}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <PinForm profileId={profile.profile_id} hasPin={profile.has_pin} />
      {settings ? (
        <VisibilityForm personId={profile.person_id} visibility={settings.visibility} privateData={settings.private} />
      ) : (
        !error && <p>{t('app.loading')}</p>
      )}
      <PhotoUpload personId={profile.person_id} />
      <PushSection />
      <PrivacyActions profileId={profile.profile_id} personId={profile.person_id} />
    </main>
  );
}

import { useTranslation } from 'react-i18next';
import { useSession } from '../features/auth/useSession';
import { LANGS, setLanguage, type Lang } from '../i18n';
import { rpc } from '../lib/supabase';

/**
 * Choix de la langue ; chaque langue est écrite dans sa propre langue. Mémorisée dans le navigateur ;
 * enregistrée aussi sur le profil actif, même en attente de validation (erreurs ignorées).
 */
export default function LanguageSelect() {
  const { t, i18n } = useTranslation();
  const { profile } = useSession();
  return (
    <label>
      {t('settings.language')}
      <select
        value={i18n.language}
        onChange={(e) => {
          const lang = e.target.value as Lang;
          setLanguage(lang);
          if (profile) rpc('set_locale', { p_locale: lang }).catch(() => {});
        }}
      >
        {LANGS.map((l) => (
          <option key={l} value={l} lang={l}>
            {t(`lang.${l}`, { lng: l })}
          </option>
        ))}
      </select>
    </label>
  );
}

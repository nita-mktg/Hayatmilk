import { useTranslation } from 'react-i18next';
import { LANGS, setLanguage, type Lang } from '../i18n';

/** Choix de la langue ; chaque langue est écrite dans sa propre langue. */
export default function LanguageSelect({ onChange }: { onChange?: (lang: Lang) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <label>
      {t('settings.language')}
      <select
        value={i18n.language}
        onChange={(e) => {
          const lang = e.target.value as Lang;
          setLanguage(lang);
          onChange?.(lang);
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

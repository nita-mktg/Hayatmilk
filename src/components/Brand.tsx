import { useTranslation } from 'react-i18next';

/** Marque : tuile orange « K », nom de l'application et sous-titre. */
export default function Brand() {
  const { t } = useTranslation();
  return (
    <div className="brand">
      <span className="logo" aria-hidden="true">
        K
      </span>
      <span className="brand-text">
        <span className="brand-name">{t('app.name')}</span>
        <small className="brand-tagline">{t('app.tagline')}</small>
      </span>
    </div>
  );
}

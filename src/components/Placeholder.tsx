import { useTranslation } from 'react-i18next';

/** Page provisoire : titre traduit ; remplacée par les tâches suivantes. */
export default function Placeholder({ titleKey }: { titleKey: string }) {
  const { t } = useTranslation();
  return (
    <main>
      <h1>{t(titleKey)}</h1>
    </main>
  );
}

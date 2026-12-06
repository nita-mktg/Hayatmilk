import { useTranslation } from 'react-i18next';
import LanguageSelect from '../../components/LanguageSelect';
import { useSession } from './useSession';

export default function WaitingPage() {
  const { t } = useTranslation();
  const { status, changeProfile, signOut } = useSession();
  return (
    <main>
      <h1>{t('page.waiting')}</h1>
      <LanguageSelect />
      <p>{status === 'suspended' ? t('waiting.suspended') : status === 'rejected' ? t('waiting.rejected') : t('waiting.body')}</p>
      <button type="button" onClick={changeProfile}>
        {t('waiting.change')}
      </button>
      <button type="button" onClick={() => void signOut()}>
        {t('auth.sign_out')}
      </button>
    </main>
  );
}

import { useTranslation } from 'react-i18next';
import AuthShell from '../../components/AuthShell';
import LanguageSelect from '../../components/LanguageSelect';
import { useSession } from './useSession';

export default function WaitingPage() {
  const { t } = useTranslation();
  const { status, changeProfile, signOut } = useSession();
  return (
    <AuthShell>
      <h1>{t('page.waiting')}</h1>
      <LanguageSelect />
      <p className="banner">{status === 'suspended' ? t('waiting.suspended') : status === 'rejected' ? t('waiting.rejected') : t('waiting.body')}</p>
      <div className="actions">
        <button type="button" className="btn ghost" onClick={changeProfile}>
          {t('waiting.change')}
        </button>
        <button type="button" className="btn ghost" onClick={() => void signOut()}>
          {t('auth.sign_out')}
        </button>
      </div>
    </AuthShell>
  );
}

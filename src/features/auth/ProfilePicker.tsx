import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import AuthShell from '../../components/AuthShell';
import LanguageSelect from '../../components/LanguageSelect';
import { errorMessage } from './errorMessage';
import { useSession, type MyProfile } from './useSession';

const STATUS_CHIP: Record<MyProfile['status'], string> = { approved: 'good', pending: 'warn', rejected: 'bad', suspended: 'bad' };

function ProfileRow({ profile }: { profile: MyProfile }) {
  const { t } = useTranslation();
  const { selectProfile } = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function open(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await selectProfile(profile.profile_id, profile.has_pin ? pin : null);
    } catch (err) {
      setError(errorMessage(t, err));
    }
  }

  const name = profile.display_name ?? t('profiles.unnamed');
  return (
    <li className="profile-row">
      <form className="form" onSubmit={(e) => void open(e)}>
        <div className="profile-row-head">
          <bdi className="profile-name">{name}</bdi>{' '}
          <small className={`chip ${STATUS_CHIP[profile.status]}`}>{t(`profiles.status.${profile.status}`)}</small>
        </div>
        {profile.has_pin && (
          <label>
            {t('profiles.pin')}
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              aria-label={t('profiles.pin')}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn">{t('profiles.open')}</button>
      </form>
    </li>
  );
}

export default function ProfilePicker() {
  const { t } = useTranslation();
  const { profiles, signOut } = useSession();
  const navigate = useNavigate();
  return (
    <AuthShell>
      <h1>{t('page.profiles')}</h1>
      <LanguageSelect />
      <p className="muted">{t('profiles.intro')}</p>
      <ul className="profile-list">
        {profiles.map((p) => (
          <ProfileRow key={p.profile_id} profile={p} />
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn ghost" onClick={() => void navigate('/register')}>
          {t('profiles.add')}
        </button>
        <button type="button" className="btn ghost" onClick={() => void signOut()}>
          {t('auth.sign_out')}
        </button>
      </div>
    </AuthShell>
  );
}

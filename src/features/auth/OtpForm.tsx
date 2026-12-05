import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { errorMessage } from './errorMessage';
import { useSession } from './useSession';

export default function OtpForm({ phone, onBack }: { phone: string; onBack: () => void }) {
  const { t } = useTranslation();
  const { refresh } = useSession();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const { error: err } = await supabase.auth.verifyOtp({ phone, token: token.trim(), type: 'sms' });
    if (err) {
      setBusy(false);
      setError(errorMessage(t, err));
      return;
    }
    await refresh();
    setBusy(false);
  }

  return (
    <main>
      <h1>{t('page.login')}</h1>
      <form onSubmit={(e) => void verify(e)}>
        <p dir="ltr">{phone}</p>
        <label>
          {t('auth.otp.label')}
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          {t('auth.otp.verify')}
        </button>
        <button type="button" onClick={onBack}>
          {t('auth.otp.change_number')}
        </button>
      </form>
    </main>
  );
}

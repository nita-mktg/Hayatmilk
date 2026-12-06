import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import AuthShell from '../../components/AuthShell';
import { supabase } from '../../lib/supabase';
import { errorMessage } from './errorMessage';
import { useSession } from './useSession';

/** Saisie du code reçu par SMS (phone) ou par e-mail (email, version de test). */
export default function OtpForm({ phone, email, onBack }: { phone?: string; email?: string; onBack: () => void }) {
  const { t } = useTranslation();
  const { refresh } = useSession();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const { error: err } = email
      ? await supabase.auth.verifyOtp({ email, token: token.trim(), type: 'email' })
      : await supabase.auth.verifyOtp({ phone: phone ?? '', token: token.trim(), type: 'sms' });
    if (err) {
      setBusy(false);
      setError(errorMessage(t, err));
      return;
    }
    await refresh();
    setBusy(false);
  }

  return (
    <AuthShell>
      <h1>{t('page.login')}</h1>
      <form className="form" onSubmit={(e) => void verify(e)}>
        <p dir="ltr" className="otp-target">{email ?? phone}</p>
        <label>
          {t(email ? 'auth.email.otp_label' : 'auth.otp.label')}
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn block" disabled={busy}>
          {t('auth.otp.verify')}
        </button>
        <button type="button" className="btn ghost block" onClick={onBack}>
          {t(email ? 'auth.email.change' : 'auth.otp.change_number')}
        </button>
      </form>
    </AuthShell>
  );
}

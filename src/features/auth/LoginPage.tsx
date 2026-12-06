import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import LanguageSelect from '../../components/LanguageSelect';
import { supabase } from '../../lib/supabase';
import OtpForm from './OtpForm';
import { errorMessage } from './errorMessage';

export const COUNTRIES = [
  { code: 'ne', dial: '+227' },
  { code: 'ml', dial: '+223' },
  { code: 'dz', dial: '+213' },
  { code: 'ly', dial: '+218' },
  { code: 'bf', dial: '+226' },
  { code: 'fr', dial: '+33' },
] as const;
const OTHER = 'other';

/** Numéro E.164 depuis l'indicatif choisi et la saisie ; null si invalide. */
export function toE164(dial: string, input: string): string | null {
  const digits = input.replace(/[\s.\-()]/g, '');
  const phone = dial === OTHER ? digits : dial + digits.replace(/^0+/, '');
  return /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null;
}

export default function LoginPage() {
  const { t } = useTranslation();
  const [dial, setDial] = useState<string>(COUNTRIES[0].dial);
  const [input, setInput] = useState('');
  const [phone, setPhone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const full = toE164(dial, input);
    if (!full) {
      setError(t('auth.phone.invalid'));
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.signInWithOtp({ phone: full });
    setBusy(false);
    if (err) setError(errorMessage(t, err));
    else setPhone(full);
  }

  if (phone) return <OtpForm phone={phone} onBack={() => setPhone(null)} />;

  return (
    <main>
      <h1>{t('page.login')}</h1>
      <LanguageSelect />
      <form onSubmit={(e) => void send(e)} noValidate>
        <label>
          {t('auth.country.label')}
          <select value={dial} onChange={(e) => setDial(e.target.value)}>
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.dial}>
                {t(`auth.country.${c.code}`)}
              </option>
            ))}
            <option value={OTHER}>{t('auth.country.other')}</option>
          </select>
        </label>
        <label>
          {t('auth.phone.label')}
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            dir="ltr"
            placeholder={dial === OTHER ? '+' : undefined}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        {dial === OTHER && <p>{t('auth.phone.other_hint')}</p>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          {t('auth.send_code')}
        </button>
      </form>
    </main>
  );
}

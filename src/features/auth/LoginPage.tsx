import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import AuthShell from '../../components/AuthShell';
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

/** Mode de connexion : SMS (production) ou code par e-mail (VITE_AUTH_METHOD=email, version de test). */
export function authMethod(): 'phone' | 'email' {
  return import.meta.env.VITE_AUTH_METHOD === 'email' ? 'email' : 'phone';
}

/** Adresse e-mail normalisée ; null si invalide. */
export function toEmail(input: string): string | null {
  const v = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** Numéro E.164 depuis l'indicatif choisi et la saisie ; null si invalide. */
export function toE164(dial: string, input: string): string | null {
  const digits = input.replace(/[\s.\-()]/g, '');
  const phone = dial === OTHER ? digits : dial + digits.replace(/^0+/, '');
  return /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null;
}

export default function LoginPage() {
  return authMethod() === 'email' ? <EmailLogin /> : <PhoneLogin />;
}

function EmailLogin() {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const full = toEmail(input);
    if (!full) {
      setError(t('auth.email.invalid'));
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.signInWithOtp({ email: full });
    setBusy(false);
    if (err) setError(errorMessage(t, err));
    else setEmail(full);
  }

  if (email) return <OtpForm email={email} onBack={() => setEmail(null)} />;

  return (
    <AuthShell>
      <h1>{t('page.login')}</h1>
      <LanguageSelect />
      <form className="form" onSubmit={(e) => void send(e)} noValidate>
        <label>
          {t('auth.email.label')}
          <input
            type="email"
            inputMode="email"
            autoComplete="email"
            dir="ltr"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn block" disabled={busy}>
          {t('auth.email.send_code')}
        </button>
      </form>
    </AuthShell>
  );
}

function PhoneLogin() {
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
    <AuthShell>
      <h1>{t('page.login')}</h1>
      <LanguageSelect />
      <form className="form" onSubmit={(e) => void send(e)} noValidate>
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
        {dial === OTHER && <p className="muted small">{t('auth.phone.other_hint')}</p>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn block" disabled={busy}>
          {t('auth.send_code')}
        </button>
      </form>
    </AuthShell>
  );
}

import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import AuthShell from '../../components/AuthShell';
import LanguageSelect from '../../components/LanguageSelect';
import { KwError, rpc } from '../../lib/supabase';
import { clearInvitation, readInvitation } from '../join/invitation';
import { errorMessage } from './errorMessage';
import { useSession } from './useSession';

const SCRIPTS = ['latin', 'arabic', 'tifinagh'] as const;
type Script = (typeof SCRIPTS)[number];
type NameFields = Record<Script, { given: string; family: string }>;

const emptyNames = (): NameFields => ({
  latin: { given: '', family: '' },
  arabic: { given: '', family: '' },
  tifinagh: { given: '', family: '' },
});

export default function RegisterPage() {
  const { t, i18n } = useTranslation();
  const { selectProfile } = useSession();
  const [names, setNames] = useState<NameFields>(emptyNames);
  const [sex, setSex] = useState<'M' | 'F' | ''>('');
  const [birthYear, setBirthYear] = useState('');
  const [reg, setReg] = useState({ village: '', city: '', country: '', father_name: '', mother_name: '', recommender: '' });
  const [pin, setPin] = useState('');
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setName = (s: Script, k: 'given' | 'family', v: string) =>
    setNames((n) => ({ ...n, [s]: { ...n[s], [k]: v } }));
  const setReg1 = (k: keyof typeof reg, v: string) => setReg((r) => ({ ...r, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const p_names = SCRIPTS.filter((s) => names[s].given.trim()).map((s) => ({
      script: s,
      given_name: names[s].given.trim(),
      family_name: names[s].family.trim(),
    }));
    if (p_names.length === 0) return setError(t('register.names_required'));
    if (!sex) return setError(t('register.sex_required'));
    const year = Number(birthYear);
    const thisYear = new Date().getFullYear();
    if (!birthYear.trim() || !Number.isInteger(year) || year < 1900 || year > thisYear)
      return setError(t('register.birth_year_invalid'));
    if (thisYear - year < 18) return setError(errorMessage(t, new KwError('KW_UNDERAGE')));
    if (pin && !/^[0-9]{4,8}$/.test(pin)) return setError(t('register.pin_invalid'));
    if (!consent) return setError(t('register.consent_required'));

    const p_registration: Record<string, string> = {};
    for (const [k, v] of Object.entries(reg)) if (v.trim()) p_registration[k] = v.trim();

    const invitation = readInvitation();
    setBusy(true);
    try {
      const id = await rpc<string>('register_profile', {
        p_names,
        p_sex: sex,
        p_birth_year: year,
        p_registration,
        p_pin: pin || null,
        p_locale: i18n.language,
        ...(invitation ? { p_invitation: invitation } : {}),
      });
      clearInvitation();
      await selectProfile(id, pin || null); // le routeur mène alors à /waiting
    } catch (err) {
      if (invitation && err instanceof KwError && err.code === 'KW_INVALID') {
        // jeton utilisé ou inconnu : l'inscription reste possible sans lui
        clearInvitation();
        setError(t('register.invitation_invalid'));
        return;
      }
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const regField = (k: keyof typeof reg, label: string) => (
    <label key={k}>
      {label}
      <input value={reg[k]} onChange={(e) => setReg1(k, e.target.value)} />
    </label>
  );

  return (
    <AuthShell wide>
      <h1>{t('page.register')}</h1>
      <LanguageSelect />
      <form className="form" onSubmit={(e) => void submit(e)} noValidate>
        <fieldset>
          <legend>{t('register.names')}</legend>
          <p className="muted small">{t('register.names_hint')}</p>
          {SCRIPTS.map((s) => (
            <div key={s} className="row">
              <label>
                {t('register.given_name')} ({t(`register.script.${s}`)})
                <input
                  dir={s === 'latin' ? 'ltr' : 'auto'}
                  lang={s === 'arabic' ? 'ar' : s === 'tifinagh' ? 'tmh' : undefined}
                  value={names[s].given}
                  onChange={(e) => setName(s, 'given', e.target.value)}
                />
              </label>
              <label>
                {t('register.family_name')} ({t(`register.script.${s}`)})
                <input
                  dir={s === 'latin' ? 'ltr' : 'auto'}
                  lang={s === 'arabic' ? 'ar' : s === 'tifinagh' ? 'tmh' : undefined}
                  value={names[s].family}
                  onChange={(e) => setName(s, 'family', e.target.value)}
                />
              </label>
            </div>
          ))}
        </fieldset>
        <fieldset className="pills">
          <legend>{t('register.sex')}</legend>
          {(['M', 'F'] as const).map((v) => (
            <label key={v}>
              <input type="radio" name="sex" value={v} checked={sex === v} onChange={() => setSex(v)} />
              {t(`register.sex.${v}`)}
            </label>
          ))}
        </fieldset>
        <label>
          {t('register.birth_year')}
          <input type="number" inputMode="numeric" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} />
        </label>
        {regField('village', t('register.village'))}
        {regField('city', t('register.city'))}
        {regField('country', t('register.country'))}
        {regField('father_name', t('register.father_name'))}
        {regField('mother_name', t('register.mother_name'))}
        {regField('recommender', t('register.recommender'))}
        <label>
          {t('register.pin')}
          <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} />
        </label>
        <label>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          {t('consent.body')}
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn block" disabled={busy}>
          {t('register.submit')}
        </button>
      </form>
    </AuthShell>
  );
}

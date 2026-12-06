import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';
import { assertPinOk } from '../auth/pinResult';

/** Définir, changer ou retirer le PIN du profil (4 à 8 chiffres). */
export default function PinForm({ profileId, hasPin: initial }: { profileId: string; hasPin: boolean }) {
  const { t } = useTranslation();
  const [hasPin, setHasPin] = useState(initial);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function apply(newPin: string | null) {
    setError(null);
    setMessage(null);
    try {
      assertPinOk(await rpc('set_pin', { p_profile: profileId, p_current_pin: hasPin ? current : null, p_new_pin: newPin }));
      setHasPin(newPin !== null);
      setCurrent('');
      setNext('');
      setMessage(t(newPin === null ? 'settings.pin.removed' : 'settings.pin.saved'));
    } catch (err) {
      setError(errorMessage(t, err));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void apply(next);
  }

  return (
    <form className="panel" onSubmit={submit} noValidate>
      <fieldset>
        <legend>{t('settings.pin.title')}</legend>
        {hasPin && (
          <label>
            {t('settings.pin.current')}
            <input type="password" inputMode="numeric" autoComplete="off" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
        )}
        <label>
          {t('settings.pin.new')}
          <input type="password" inputMode="numeric" autoComplete="off" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <div className="actions">
          <button type="submit" disabled={!next}>
            {t('settings.pin.save')}
          </button>
          {hasPin && (
            <button type="button" className="btn ghost" onClick={() => void apply(null)}>
              {t('settings.pin.remove')}
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PushError, subscribeToPush } from '../../lib/push/subscribe';
import { errorMessage } from '../auth/errorMessage';

type State = 'idle' | 'enabled' | 'ios_install' | 'denied' | 'unsupported';

/** Active les notifications push (action de l'utilisateur) ; guide d'installation sur iPhone hors écran d'accueil. */
export default function PushSection() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string | null>(null);

  async function enable() {
    setError(null);
    try {
      await subscribeToPush();
      setState('enabled');
    } catch (err) {
      if (err instanceof PushError) setState(err.reason);
      else setError(errorMessage(t, err));
    }
  }

  return (
    <section className="panel">
      <h2>{t('settings.push.title')}</h2>
      {state === 'ios_install' ? (
        <div role="note">
          <strong>{t('settings.push.ios_title')}</strong>
          <p>{t('settings.push.ios_guide')}</p>
        </div>
      ) : (
        <button type="button" className="btn navy" onClick={() => void enable()} disabled={state === 'enabled'}>
          {t('settings.push.enable')}
        </button>
      )}
      {state === 'enabled' && <p role="status">{t('settings.push.enabled')}</p>}
      {state === 'denied' && <p role="alert">{t('settings.push.denied')}</p>}
      {state === 'unsupported' && <p role="alert">{t('settings.push.unsupported')}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

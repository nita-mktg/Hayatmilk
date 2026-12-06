import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorMessage } from '../auth/errorMessage';

/** Exécute une action serveur une seule fois à la fois (double clic) et garde son message d'erreur. */
export function useAdminAction() {
  const { t } = useTranslation();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, onDone?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone?.();
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return { run, busy, error };
}

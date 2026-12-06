import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/supabase';
import { errorMessage } from '../auth/errorMessage';

export const LEVELS = ['all', 'close', 'none'] as const;
export type Level = (typeof LEVELS)[number];
export const FIELDS = ['phone', 'birth_date', 'city', 'photos'] as const;
export type VisibilityField = (typeof FIELDS)[number];
export type Visibility = Record<VisibilityField, Level>;

export interface PrivateData {
  phone: string | null;
  birth_date: string | null;
  city: string | null;
  country: string | null;
}

interface Props {
  personId: string;
  visibility: Visibility;
  privateData: PrivateData;
}

const PRIVATE_FIELDS = ['phone', 'birth_date', 'city', 'country'] as const;

/** Visibilité champ par champ (all / close / none) et données privées de la personne. */
export default function VisibilityForm({ personId, visibility, privateData }: Props) {
  const { t } = useTranslation();
  const [levels, setLevels] = useState<Visibility>(visibility);
  const [values, setValues] = useState<Record<(typeof PRIVATE_FIELDS)[number], string>>({
    phone: privateData.phone ?? '',
    birth_date: privateData.birth_date ?? '',
    city: privateData.city ?? '',
    country: privateData.country ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    setBusy(true);
    try {
      await rpc('update_visibility', { p_person: personId, p_settings: levels });
      await rpc('update_private', {
        p_person: personId,
        p_fields: Object.fromEntries(PRIVATE_FIELDS.map((k) => [k, values[k].trim() || null])),
      });
      setSaved(true);
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={(e) => void save(e)} noValidate>
      <fieldset className="field-grid">
        <legend>{t('settings.visibility.title')}</legend>
        {FIELDS.map((f) => (
          <label key={f}>
            {t(`settings.field.${f}`)}
            <select value={levels[f]} onChange={(e) => setLevels((l) => ({ ...l, [f]: e.target.value as Level }))}>
              {LEVELS.map((lv) => (
                <option key={lv} value={lv}>
                  {t(`settings.level.${lv}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </fieldset>
      <fieldset className="field-grid">
        <legend>{t('settings.private.title')}</legend>
        {PRIVATE_FIELDS.map((f) => (
          <label key={f}>
            {t(`settings.field.${f}`)}
            <input
              type={f === 'birth_date' ? 'date' : f === 'phone' ? 'tel' : 'text'}
              dir={f === 'phone' || f === 'birth_date' ? 'ltr' : 'auto'}
              value={values[f]}
              onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))}
            />
          </label>
        ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{t('settings.saved')}</p>}
      <button type="submit" disabled={busy}>
        {t('settings.save')}
      </button>
    </form>
  );
}

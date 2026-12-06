import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { NewPerson } from '../../lib/relations/catalog';
import type { PersonNameRow } from '../../lib/tree/types';

const SCRIPTS = ['latin', 'arabic', 'tifinagh'] as const;
type Script = (typeof SCRIPTS)[number];
type NameFields = Record<Script, { given: string; family: string }>;

export interface PersonFormInitial {
  names?: PersonNameRow[];
  sex?: 'M' | 'F' | null;
  birth_year?: number | null;
  is_deceased?: boolean;
}

interface Props {
  initial?: PersonFormInitial;
  /** Sexe imposé (par la relation ou la fiche) : pas de choix proposé. */
  fixedSex?: 'M' | 'F' | null;
  submitLabel: string;
  busy?: boolean;
  onSubmit: (person: Required<NewPerson>) => void;
}

function initialNames(names: PersonNameRow[] = []): NameFields {
  const f = (s: Script) => {
    const n = names.find((x) => x.script === s);
    return { given: n?.given_name ?? '', family: n?.family_name ?? '' };
  };
  return { latin: f('latin'), arabic: f('arabic'), tifinagh: f('tifinagh') };
}

/** Noms (trois écritures), sexe, année de naissance, défunt : nouvelle fiche ou fiche à compléter. */
export default function NewPersonForm({ initial = {}, fixedSex = null, submitLabel, busy = false, onSubmit }: Props) {
  const { t } = useTranslation();
  const [names, setNames] = useState<NameFields>(() => initialNames(initial.names));
  const [sex, setSex] = useState<'M' | 'F' | ''>(fixedSex ?? initial.sex ?? '');
  const [birthYear, setBirthYear] = useState(initial.birth_year ? String(initial.birth_year) : '');
  const [deceased, setDeceased] = useState(initial.is_deceased ?? false);
  const [error, setError] = useState<string | null>(null);
  const sexGroup = useId();

  const setName = (s: Script, k: 'given' | 'family', v: string) =>
    setNames((n) => ({ ...n, [s]: { ...n[s], [k]: v } }));

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const list = SCRIPTS.filter((s) => names[s].given.trim()).map((s) => ({
      script: s,
      given_name: names[s].given.trim(),
      family_name: names[s].family.trim() || null,
    }));
    if (list.length === 0) return setError(t('register.names_required'));
    const finalSex = fixedSex ?? sex;
    if (!finalSex) return setError(t('person.sex_required'));
    let year: number | null = null;
    if (birthYear.trim()) {
      year = Number(birthYear);
      if (!Number.isInteger(year) || year < 1800 || year > new Date().getFullYear())
        return setError(t('register.birth_year_invalid'));
    }
    onSubmit({ names: list, sex: finalSex, birth_year: year, is_deceased: deceased });
  }

  return (
    <form className="form" onSubmit={submit} noValidate>
      <fieldset>
        <legend>{t('register.names')}</legend>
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
      {!fixedSex && (
        <fieldset className="pills">
          <legend>{t('register.sex')}</legend>
          {(['M', 'F'] as const).map((v) => (
            <label key={v}>
              <input type="radio" name={sexGroup} value={v} checked={sex === v} onChange={() => setSex(v)} />
              {t(`register.sex.${v}`)}
            </label>
          ))}
        </fieldset>
      )}
      <label>
        {t('person.birth_year_optional')}
        <input type="number" inputMode="numeric" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={deceased} onChange={(e) => setDeceased(e.target.checked)} />
        {t('person.deceased')}
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="btn" disabled={busy}>
        {submitLabel}
      </button>
    </form>
  );
}

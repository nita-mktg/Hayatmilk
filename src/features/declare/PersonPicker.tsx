import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { PersonCard } from '../../lib/tree/types';
import { errorMessage } from '../auth/errorMessage';

const DEBOUNCE_MS = 300;

interface Props {
  label: string;
  /** Sexe attendu : les fiches d'un autre sexe sont écartées. */
  sex?: 'M' | 'F' | null;
  exclude?: string[];
  onPick: (person: PersonCard) => void;
}

/** Recherche d'une fiche existante par nom (search_persons). */
export default function PersonPicker({ label, sex = null, exclude = [], onPick }: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PersonCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults(null);
      setError(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      rpc<PersonCard[]>('search_persons', { p_q: term, p_limit: 20 })
        .then((r) => {
          if (!live) return;
          setError(null);
          setResults(r);
        })
        .catch((e: unknown) => {
          if (!live) return;
          setResults(null);
          setError(errorMessage(t, e));
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, t]);

  const shown = results?.filter((p) => !exclude.includes(p.id) && (!sex || !p.sex || p.sex === sex));

  return (
    <div className="person-picker">
      <label>
        {label}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      {shown && (
        <ul>
          {shown.length === 0 && <li>{t('tree.noResults')}</li>}
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)}>
                <Name person={p} />
                {p.birth_year ? ` (${p.birth_year})` : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

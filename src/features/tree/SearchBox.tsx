import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { PersonCard } from '../../lib/tree/types';

const DEBOUNCE_MS = 300;

export default function SearchBox() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PersonCard[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults(null);
      setFailed(false);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      rpc<PersonCard[]>('search_persons', { p_q: term, p_limit: 20 })
        .then((r) => {
          if (!live) return;
          setFailed(false);
          setResults(r);
        })
        .catch(() => {
          if (!live) return;
          setResults(null);
          setFailed(true);
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  return (
    <div className="tree-search">
      <input
        type="search"
        value={q}
        aria-label={t('tree.search')}
        placeholder={t('tree.searchPlaceholder')}
        onChange={(e) => setQ(e.target.value)}
      />
      {failed && <p role="alert">{t('tree.searchError')}</p>}
      {results && (
        <ul className="tree-search-results">
          {results.length === 0 && <li>{t('tree.noResults')}</li>}
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  setResults(null);
                  navigate(`/tree/${p.id}`);
                }}
              >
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

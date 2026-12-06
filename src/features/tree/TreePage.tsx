import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useSession } from '../auth/useSession';
import { cachedRpc } from '../../lib/supabase';
import type { TreeWindow } from '../../lib/tree/types';
import { FAMILY_OFFERED_KEY } from '../declare/CompleteFamily';
import SearchBox from './SearchBox';
import TreeCanvas from './TreeCanvas';

const DEFAULT_DEPTH = 2;
const STEP = 2;
const MAX_DEPTH = 8;

export default function TreePage() {
  const { t, i18n } = useTranslation();
  const { personId } = useParams();
  const { profile } = useSession();
  const centerId = personId ?? profile?.person_id;
  const [depth, setDepth] = useState({ up: DEFAULT_DEPTH, down: DEFAULT_DEPTH });
  const [win, setWin] = useState<TreeWindow | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => setDepth({ up: DEFAULT_DEPTH, down: DEFAULT_DEPTH }), [centerId]);

  useEffect(() => {
    if (!centerId) return;
    let live = true;
    setFailed(false);
    cachedRpc<TreeWindow>('get_tree_window', { p_center: centerId, p_up: depth.up, p_down: depth.down })
      .then((w) => live && setWin(w))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [centerId, depth]);

  const grow = (k: 'up' | 'down') => setDepth((d) => ({ ...d, [k]: Math.min(MAX_DEPTH, d[k] + STEP) }));
  const dir = i18n.dir();
  // « Complétez votre famille » proposé tant que la page n'a pas été ouverte avec ce profil
  const offerFamily = !!profile && !localStorage.getItem(FAMILY_OFFERED_KEY + profile.profile_id);

  return (
    <main className="tree-page">
      <h1>{t('page.tree')}</h1>
      {offerFamily && (
        <p className="banner">
          <Link to="/family">{t('family.offer')}</Link>
        </p>
      )}
      <SearchBox />
      <div className="tree-stage">
        <button
          type="button"
          className="btn outline sm tree-more"
          onClick={() => grow('up')}
          disabled={depth.up >= MAX_DEPTH}
        >
          {t('tree.moreUp')}
        </button>
        {failed && <p role="alert">{t('tree.loadError')}</p>}
        {!win && !failed && centerId && <p className="muted">{t('tree.loading')}</p>}
        {win && centerId && <TreeCanvas win={win} centerId={centerId} dir={dir} />}
        <button
          type="button"
          className="btn outline sm tree-more"
          onClick={() => grow('down')}
          disabled={depth.down >= MAX_DEPTH}
        >
          {t('tree.moreDown')}
        </button>
      </div>
      <p className="muted small tree-hint">{t('tree.zoomHint')}</p>
    </main>
  );
}

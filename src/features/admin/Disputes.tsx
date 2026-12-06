import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import TreeCanvas from '../tree/TreeCanvas';
import { useAdminAction } from './useAdminAction';

interface Dispute {
  dispute_id: string;
  declaration: { id: string; relation_code: string; declarer: PersonCard; target: PersonCard };
  versions: {
    declarer: { person: PersonCard; relation_code: string };
    refuser: { person: PersonCard; reason: string | null };
  };
  created_at: string;
}

function Excerpt({ center }: { center: string }) {
  const { t, i18n } = useTranslation();
  const [win, setWin] = useState<TreeWindow | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    rpc<TreeWindow>('get_tree_window', { p_center: center, p_up: 1, p_down: 1 })
      .then((w) => live && setWin(w))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [center]);
  if (failed) return <p role="alert">{t('admin.dispute.excerptError')}</p>;
  if (!win) return <p role="status">{t('app.loading')}</p>;
  return <TreeCanvas win={win} centerId={center} dir={i18n.dir()} readOnly />;
}

function DisputeCard({ item, onResolved }: { item: Dispute; onResolved: () => void }) {
  const { t } = useTranslation();
  const { run, busy, error } = useAdminAction();
  const [uphold, setUphold] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const { declarer, refuser } = item.versions;
  const label = t(`relation.${declarer.relation_code}`, { defaultValue: declarer.relation_code });

  return (
    <li className="admin-card">
      <div className="admin-versions">
        <section>
          <h3>{t('admin.dispute.declarerVersion')}</h3>
          <p>
            <Name person={declarer.person} />
          </p>
          <p>
            {t('admin.dispute.declares', { label })} <Name person={item.declaration.target} />
          </p>
        </section>
        <section>
          <h3>{t('admin.dispute.refuserVersion')}</h3>
          <p>
            <Name person={refuser.person} />
          </p>
          <p>{refuser.reason ? t('admin.dispute.reason', { reason: refuser.reason }) : t('admin.dispute.noReason')}</p>
        </section>
      </div>
      <h3>{t('admin.dispute.excerpt')}</h3>
      <Excerpt center={item.declaration.declarer.id} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (uphold === null) return;
          void run(
            () => rpc('admin_resolve_dispute', { p_dispute: item.dispute_id, p_uphold: uphold, p_note: note.trim() || null }),
            onResolved,
          );
        }}
      >
        <fieldset className="pills">
          <legend>{t('admin.dispute.decision')}</legend>
          <label>
            <input type="radio" name={`d-${item.dispute_id}`} checked={uphold === true} onChange={() => setUphold(true)} />
            {t('admin.dispute.uphold')}
          </label>
          <label>
            <input type="radio" name={`d-${item.dispute_id}`} checked={uphold === false} onChange={() => setUphold(false)} />
            {t('admin.dispute.reject')}
          </label>
        </fieldset>
        <label>
          {t('admin.dispute.note')}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button type="submit" disabled={uphold === null || busy}>
          {t('admin.dispute.submit')}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

/** Conflits ouverts : les deux versions, un extrait d'arbre, décision et note (admin_resolve_dispute). */
export default function Disputes() {
  const { t } = useTranslation();
  const [items, setItems] = useState<Dispute[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    rpc<Dispute[]>('admin_open_disputes')
      .then((r) => live && setItems(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="admin-section">
      <h2>{t('admin.nav.disputes')}</h2>
      {failed && <p role="alert">{t('admin.loadError')}</p>}
      {!items && !failed && <p role="status">{t('app.loading')}</p>}
      {items?.length === 0 && <p>{t('admin.dispute.empty')}</p>}
      <ul className="admin-list">
        {items?.map((d) => (
          <DisputeCard key={d.dispute_id} item={d} onResolved={() => setItems((l) => l && l.filter((x) => x.dispute_id !== d.dispute_id))} />
        ))}
      </ul>
    </section>
  );
}

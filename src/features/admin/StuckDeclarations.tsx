import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { MiniCard } from '../notifications/RequestCard';
import ConfirmAction from './ConfirmAction';
import { useAdminAction } from './useAdminAction';

interface Stuck {
  declaration: {
    id: string;
    relation_code: string;
    declarer: MiniCard;
    target: MiniCard;
    created_at: string;
    accepted_by: MiniCard[];
  };
  /** Faux pour la déclaration de l'admin lui-même (R6). */
  can_decide: boolean;
  created_at: string;
}

function StuckCard({ item, onDecided }: { item: Stuck; onDecided: () => void }) {
  const { t } = useTranslation();
  const { run, busy, error } = useAdminAction();
  const { declaration: d } = item;
  const label = t(`relation.${d.relation_code}`, { defaultValue: d.relation_code });
  const decide = (confirm: boolean) =>
    void run(() => rpc('admin_decide_declaration', { p_declaration: d.id, p_confirm: confirm, p_note: null }), onDecided);

  return (
    <li className="admin-card">
      <p>
        <Name person={d.declarer} />
      </p>
      <p>
        {t('admin.dispute.declares', { label })} <Name person={d.target} />
      </p>
      {d.accepted_by.length > 0 && (
        <p>
          {t('admin.stuck.acceptedBy')}{' '}
          {d.accepted_by.map((p) => (
            <Name key={p.id} person={p} />
          ))}
        </p>
      )}
      {item.can_decide ? (
        <div className="admin-actions">
          <ConfirmAction
            label={t('admin.stuck.confirm')}
            question={t('admin.stuck.confirmQuestion')}
            disabled={busy}
            onConfirm={() => decide(true)}
          />
          <ConfirmAction
            label={t('admin.dispute.reject')}
            question={t('admin.stuck.rejectQuestion')}
            tone="danger"
            disabled={busy}
            onConfirm={() => decide(false)}
          />
        </div>
      ) : (
        <p className="muted small">{t('admin.stuck.own')}</p>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

/** Déclarations en attente sans personne pour les confirmer (admin_stuck_declarations). */
export default function StuckDeclarations() {
  const { t } = useTranslation();
  const [items, setItems] = useState<Stuck[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    rpc<Stuck[]>('admin_stuck_declarations')
      .then((r) => live && setItems(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="admin-section">
      <h2>{t('admin.nav.stuck')}</h2>
      <p className="muted">{t('admin.stuck.intro')}</p>
      {failed && <p role="alert">{t('admin.loadError')}</p>}
      {!items && !failed && <p role="status">{t('app.loading')}</p>}
      {items?.length === 0 && <p>{t('admin.stuck.empty')}</p>}
      <ul className="admin-list">
        {items?.map((s) => (
          <StuckCard
            key={s.declaration.id}
            item={s}
            onDecided={() => setItems((l) => l && l.filter((x) => x.declaration.id !== s.declaration.id))}
          />
        ))}
      </ul>
    </section>
  );
}

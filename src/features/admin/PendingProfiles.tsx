import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { PersonCard } from '../../lib/tree/types';
import ConfirmAction from './ConfirmAction';
import { useAdminAction } from './useAdminAction';

interface PendingProfile {
  profile_id: string;
  person: PersonCard;
  registration: Record<string, string> | null;
  phone: string | null;
  other_profiles_on_phone: number;
  similar: { person: PersonCard; score: number | null }[];
  created_at: string;
}

const HIDDEN_FIELDS = ['invited_person_id'];

function Pending({ item, onDecided }: { item: PendingProfile; onDecided: () => void }) {
  const { t } = useTranslation();
  const { run, busy, error } = useAdminAction();
  const decide = (approve: boolean, mergeInto: string | null = null) =>
    run(
      () => rpc('admin_decide_profile', { p_profile: item.profile_id, p_approve: approve, p_merge_into: mergeInto }),
      onDecided,
    );
  const fields = Object.entries(item.registration ?? {}).filter(([k, v]) => !HIDDEN_FIELDS.includes(k) && v);

  return (
    <li className="admin-card">
      <h2>
        <Name person={item.person} />
        {item.person.birth_year ? ` (${item.person.birth_year})` : ''}
      </h2>
      <p className="muted">{t('admin.reg.phone', { phone: item.phone ?? '—' })}</p>
      <p>
        <span className={item.other_profiles_on_phone > 0 ? 'chip warn' : 'chip'}>
          {t('admin.reg.otherProfiles', { count: item.other_profiles_on_phone })}
        </span>
      </p>
      {fields.length > 0 && (
        <dl>
          {fields.map(([k, v]) => (
            <div key={k}>
              <dt>{t(`register.${k}`, { defaultValue: k })}</dt>
              <dd>{String(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3>{t('admin.reg.similar')}</h3>
      {item.similar.length === 0 && <p className="muted small">{t('admin.reg.noSimilar')}</p>}
      <ul>
        {item.similar.map((s) => (
          <li key={s.person.id}>
            <Name person={s.person} />
            {s.person.birth_year ? ` (${s.person.birth_year})` : ''}{' '}
            <ConfirmAction
              label={t('admin.reg.approveAttach')}
              question={t('admin.reg.confirmAttach')}
              disabled={busy}
              onConfirm={() => void decide(true, s.person.id)}
            />
          </li>
        ))}
      </ul>
      <div className="admin-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void decide(true)}>
          {t('admin.reg.approve')}
        </button>
        <ConfirmAction
          label={t('admin.reg.refuse')}
          tone="danger"
          question={t('admin.reg.confirmRefuse')}
          disabled={busy}
          onConfirm={() => void decide(false)}
        />
      </div>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

/** File des inscriptions en attente, de la plus ancienne à la plus récente (admin_pending_profiles). */
export default function PendingProfiles() {
  const { t } = useTranslation();
  const [items, setItems] = useState<PendingProfile[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    rpc<PendingProfile[]>('admin_pending_profiles')
      .then((r) => live && setItems([...r].sort((a, b) => a.created_at.localeCompare(b.created_at))))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="admin-section">
      <h2>{t('admin.nav.registrations')}</h2>
      {failed && <p role="alert">{t('admin.loadError')}</p>}
      {!items && !failed && <p role="status">{t('app.loading')}</p>}
      {items?.length === 0 && <p>{t('admin.reg.empty')}</p>}
      <ul className="admin-list">
        {items?.map((i) => (
          <Pending key={i.profile_id} item={i} onDecided={() => setItems((l) => l && l.filter((x) => x.profile_id !== i.profile_id))} />
        ))}
      </ul>
    </section>
  );
}

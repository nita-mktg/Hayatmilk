import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc } from '../../lib/supabase';
import type { PersonCard } from '../../lib/tree/types';
import { useSession } from '../auth/useSession';
import PersonPicker from '../declare/PersonPicker';
import { errorMessage } from '../auth/errorMessage';
import ConfirmAction from './ConfirmAction';
import { useAdminAction } from './useAdminAction';

interface Member {
  profile_id: string;
  person_id: string;
  display_name: string | null;
  status: 'pending' | 'approved' | 'suspended' | 'rejected';
  role: 'member' | 'admin';
  phone: string | null;
}

const MEMBER_CHIP: Record<Member['status'], string> = { approved: 'good', pending: 'warn', suspended: 'bad', rejected: 'bad' };

function MemberRow({ member, isSelf, onChanged }: { member: Member; isSelf: boolean; onChanged: (m: Member) => void }) {
  const { t } = useTranslation();
  const { run, busy, error } = useAdminAction();
  const [attaching, setAttaching] = useState(false);
  const [picked, setPicked] = useState<PersonCard | null>(null);
  const active = member.status === 'approved' || member.status === 'suspended';
  const suspended = member.status === 'suspended';
  const nextRole = member.role === 'admin' ? 'member' : 'admin';

  return (
    <li className="admin-card">
      <p>
        <strong className="profile-name">{member.display_name ?? '—'}</strong> · <span className="muted">{member.phone ?? '—'}</span>
      </p>
      <p className="actions">
        <span className={`chip ${MEMBER_CHIP[member.status] ?? ''}`}>{t(`admin.members.status.${member.status}`)}</span>
        <span className={member.role === 'admin' ? 'chip navy' : 'chip'}>{t(`admin.members.role.${member.role}`)}</span>
      </p>
      {active && !isSelf && (
        <ConfirmAction
          label={suspended ? t('admin.members.reactivate') : t('admin.members.suspend')}
          question={suspended ? t('admin.members.confirmReactivate') : t('admin.members.confirmSuspend')}
          tone={suspended ? 'neutral' : 'danger'}
          disabled={busy}
          onConfirm={() =>
            void run(
              () => rpc('admin_set_suspended', { p_profile: member.profile_id, p_suspended: !suspended }),
              () => onChanged({ ...member, status: suspended ? 'approved' : 'suspended' }),
            )
          }
        />
      )}
      {member.status === 'approved' && !isSelf && (
        <ConfirmAction
          label={nextRole === 'admin' ? t('admin.members.makeAdmin') : t('admin.members.makeMember')}
          question={nextRole === 'admin' ? t('admin.members.confirmMakeAdmin') : t('admin.members.confirmMakeMember')}
          disabled={busy}
          onConfirm={() =>
            void run(
              () => rpc('admin_set_role', { p_profile: member.profile_id, p_role: nextRole }),
              () => onChanged({ ...member, role: nextRole }),
            )
          }
        />
      )}
      {member.status === 'approved' && (
        <div>
          <button type="button" className="btn ghost sm" onClick={() => setAttaching((a) => !a)}>
            {t('admin.members.attach')}
          </button>
          {attaching && !picked && (
            <PersonPicker label={t('admin.members.attachPick')} exclude={[member.person_id]} onPick={setPicked} />
          )}
          {attaching && picked && (
            <p>
              <Name person={picked} />{' '}
              <ConfirmAction
                label={t('admin.members.attachConfirmLabel')}
                question={t('admin.members.confirmAttach')}
                disabled={busy}
                onConfirm={() =>
                  void run(
                    () => rpc('admin_attach_person', { p_person: picked.id, p_profile: member.profile_id }),
                    () => {
                      setAttaching(false);
                      setPicked(null);
                    },
                  )
                }
              />
              <button type="button" className="btn outline sm" onClick={() => setPicked(null)}>
                {t('admin.cancel')}
              </button>
            </p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

/** Recherche de membres (admin_find_profiles) : suspendre, nommer administrateur, rattacher une fiche. */
export default function MembersSearch() {
  const { t } = useTranslation();
  const me = useSession().profile?.profile_id;
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const search = async () => {
    const term = q.trim();
    if (!term) return;
    try {
      setResults(await rpc<Member[]>('admin_find_profiles', { p_q: term }));
      setError(null);
    } catch (e) {
      setResults(null);
      setError(errorMessage(t, e));
    }
  };

  return (
    <section className="admin-section">
      <h2>{t('admin.nav.members')}</h2>
      <form
        className="admin-search"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label>
          {t('admin.members.search')}
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="submit">{t('admin.members.searchButton')}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {results?.length === 0 && <p className="muted">{t('admin.members.none')}</p>}
      <ul className="admin-list">
        {results?.map((m) => (
          <MemberRow
            key={m.profile_id}
            member={m}
            isSelf={m.profile_id === me}
            onChanged={(u) => setResults((l) => l && l.map((x) => (x.profile_id === u.profile_id ? u : x)))}
          />
        ))}
      </ul>
    </section>
  );
}

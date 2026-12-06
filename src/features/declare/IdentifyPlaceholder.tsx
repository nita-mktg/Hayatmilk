import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import Name from '../../components/Name';
import type { NewPerson } from '../../lib/relations/catalog';
import { rpc } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import { errorMessage } from '../auth/errorMessage';
import InviteLink from './InviteLink';
import NewPersonForm from './NewPersonForm';
import PersonPicker from './PersonPicker';

type Mode = 'idle' | 'complete' | 'existing';

/** Fiche « à compléter » (/declare?identify=…) : la compléter, ou signaler un membre existant. */
export default function IdentifyPlaceholder({ personId }: { personId: string }) {
  const { t } = useTranslation();
  const [person, setPerson] = useState<PersonCard | null | undefined>(undefined);
  const [canEdit, setCanEdit] = useState(false);
  const [mode, setMode] = useState<Mode>('idle');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      rpc<TreeWindow>('get_tree_window', { p_center: personId, p_up: 0, p_down: 0 }),
      rpc<boolean>('kw_can_edit_person', { p_person: personId }),
    ])
      .then(([w, edit]) => {
        if (!live) return;
        setPerson(w.persons.find((p) => p.id === personId) ?? null);
        setCanEdit(edit);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setPerson(null);
        setError(errorMessage(t, e));
      });
    return () => {
      live = false;
    };
  }, [personId, t]);

  async function run(action: () => Promise<unknown>, message: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      setDone(message);
      setMode('idle');
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  }

  const complete = (fields: Required<NewPerson>) =>
    run(async () => {
      await rpc('update_person', { p_person: personId, p_fields: fields });
      setPerson((p) => p && { ...p, ...fields, names: fields.names.map((n) => ({ ...n, family_name: n.family_name ?? null })) });
    }, t('identify.saved'));

  const suggest = (other: PersonCard) =>
    run(() => rpc('suggest_merge', { p_placeholder: personId, p_person: other.id }), t('identify.suggested'));

  if (person === undefined) return <p role="status">{t('app.loading')}</p>;

  return (
    <main className="narrow">
      <h1>{t('identify.title')}</h1>
      {person === null ? (
        <p className="banner">{t('identify.notFound')}</p>
      ) : (
        <>
          <div className="panel">
            <p className="profile-name">{person.names.length > 0 ? <Name person={person} /> : t('tree.toComplete')}</p>
            {person.is_placeholder && <InviteLink personId={personId} />}
            <div className="actions">
              {canEdit && (
                <button type="button" className="btn" onClick={() => setMode('complete')} disabled={busy}>
                  {t('identify.complete')}
                </button>
              )}
              <button type="button" className="btn ghost" onClick={() => setMode('existing')} disabled={busy}>
                {t('identify.existing')}
              </button>
            </div>
          </div>
          {mode === 'complete' && (
            <NewPersonForm
              initial={person}
              fixedSex={person.sex}
              submitLabel={t('identify.save')}
              busy={busy}
              onSubmit={(f) => void complete(f)}
            />
          )}
          {mode === 'existing' && (
            <PersonPicker label={t('declare.searchMember')} exclude={[personId]} onPick={(p) => void suggest(p)} />
          )}
        </>
      )}
      {done && (
        <p role="status" className="banner good">
          {done}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <p>
        <Link to={`/tree/${personId}`}>{t('declare.backToTree')}</Link>
      </p>
    </main>
  );
}

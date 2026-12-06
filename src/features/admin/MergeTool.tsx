import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { rpc, supabase } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import PersonPicker from '../declare/PersonPicker';
import { useSession } from '../auth/useSession';
import ConfirmAction from './ConfirmAction';
import { useAdminAction } from './useAdminAction';

interface Suggestion {
  id: string;
  placeholder: PersonCard;
  person: PersonCard;
}

async function fetchCard(id: string): Promise<PersonCard | null> {
  const w = await rpc<TreeWindow>('get_tree_window', { p_center: id, p_up: 0, p_down: 0 });
  return w.persons.find((p) => p.id === id) ?? null;
}

function Slot({ label, person, exclude, onPick }: { label: string; person: PersonCard | null; exclude: string[]; onPick: (p: PersonCard | null) => void }) {
  const { t } = useTranslation();
  return (
    <div className="admin-slot">
      <h3>{label}</h3>
      {person ? (
        <p>
          <Name person={person} />
          {person.birth_year ? ` (${person.birth_year})` : ''}{' '}
          <button type="button" className="btn ghost sm" onClick={() => onPick(null)}>
            {t('admin.merge.change')}
          </button>
        </p>
      ) : (
        <PersonPicker label={t('admin.merge.pick')} exclude={exclude} onPick={onPick} />
      )}
    </div>
  );
}

/** Personnes proches d'une fiche (hors elle-même), sans doublon. */
function relatives(wins: TreeWindow[], centers: string[]): PersonCard[] {
  const seen = new Map<string, PersonCard>();
  for (const w of wins) for (const p of w.persons) if (!centers.includes(p.id)) seen.set(p.id, p);
  return [...seen.values()];
}

function Preview({ keep, drop }: { keep: PersonCard; drop: PersonCard }) {
  const { t } = useTranslation();
  const [rel, setRel] = useState<PersonCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setRel(null);
    setFailed(false);
    Promise.all([keep.id, drop.id].map((id) => rpc<TreeWindow>('get_tree_window', { p_center: id, p_up: 1, p_down: 1 })))
      .then((wins) => live && setRel(relatives(wins, [keep.id, drop.id])))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [keep.id, drop.id]);

  return (
    <section className="panel">
      <h3>{t('admin.merge.preview')}</h3>
      {failed && <p role="alert">{t('admin.merge.previewError')}</p>}
      {!rel && !failed && <p role="status">{t('app.loading')}</p>}
      {rel?.length === 0 && <p className="muted">{t('admin.merge.noLinks')}</p>}
      <ul className="list">
        {rel?.map((p) => (
          <li key={p.id}>
            <Name person={p} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Fusion de deux fiches : choix (ou suggestion d'un membre), aperçu des liens, confirmation, merge_persons. */
export default function MergeTool() {
  const { t } = useTranslation();
  const me = useSession().profile?.person_id;
  const { run, busy, error } = useAdminAction();
  const [keep, setKeep] = useState<PersonCard | null>(null);
  const [drop, setDrop] = useState<PersonCard | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [fromSuggestion, setFromSuggestion] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!me) return;
    let live = true;
    void (async () => {
      const { data } = await supabase
        .from('notifications')
        .select('id, payload')
        .eq('kind', 'merge_suggestion')
        .eq('recipient_person', me)
        .is('read_at', null)
        .order('created_at');
      const rows = (data ?? []) as { id: string; payload: { placeholder: string; person: string } }[];
      const out: Suggestion[] = [];
      for (const r of rows) {
        try {
          const [placeholder, person] = await Promise.all([fetchCard(r.payload.placeholder), fetchCard(r.payload.person)]);
          if (placeholder && person) out.push({ id: r.id, placeholder, person });
        } catch {
          // fiche illisible : suggestion ignorée
        }
      }
      if (live) setSuggestions(out);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [me]);

  const dropSuggestion = (id: string) => setSuggestions((s) => s.filter((x) => x.id !== id));

  const merge = () => {
    if (!keep || !drop) return;
    void run(
      async () => {
        await rpc('merge_persons', { p_keep: keep.id, p_drop: drop.id });
        if (fromSuggestion) await rpc('mark_notification_read', { p_id: fromSuggestion }).catch(() => {});
      },
      () => {
        if (fromSuggestion) dropSuggestion(fromSuggestion);
        setFromSuggestion(null);
        setKeep(null);
        setDrop(null);
        setDone(true);
      },
    );
  };

  return (
    <section className="admin-section">
      <h2>{t('admin.nav.merge')}</h2>
      <h3>{t('admin.merge.suggestions')}</h3>
      {suggestions.length === 0 && <p className="muted">{t('admin.merge.noSuggestions')}</p>}
      <ul className="admin-list">
        {suggestions.map((s) => (
          <li key={s.id} className="admin-card">
            <Trans
              i18nKey="admin.merge.suggestionLine"
              components={{ placeholder: <Name person={s.placeholder} />, person: <Name person={s.person} /> }}
            />{' '}
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setKeep(s.person);
                setDrop(s.placeholder);
                setFromSuggestion(s.id);
                setDone(false);
              }}
            >
              {t('admin.merge.use')}
            </button>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                dropSuggestion(s.id);
                void rpc('mark_notification_read', { p_id: s.id }).catch(() => {});
              }}
            >
              {t('admin.merge.ignore')}
            </button>
          </li>
        ))}
      </ul>

      <Slot label={t('admin.merge.keep')} person={keep} exclude={drop ? [drop.id] : []} onPick={setKeep} />
      <Slot label={t('admin.merge.drop')} person={drop} exclude={keep ? [keep.id] : []} onPick={setDrop} />

      {keep && drop && (
        <>
          <Preview keep={keep} drop={drop} />
          <ConfirmAction
            label={t('admin.merge.submit')}
            question={<Trans i18nKey="admin.merge.confirm" components={{ drop: <Name person={drop} />, keep: <Name person={keep} /> }} />}
            disabled={busy}
            onConfirm={merge}
          />
        </>
      )}
      {done && (
        <p role="status" className="banner good">
          {t('admin.merge.done')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

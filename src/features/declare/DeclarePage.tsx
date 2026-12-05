import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import Name from '../../components/Name';
import {
  RELATION_CODES,
  relationNeedsVia,
  relationTargetSex,
  relationToPaths,
  type NewPerson,
  type RelationCode,
} from '../../lib/relations/catalog';
import { rpc } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import { errorMessage } from '../auth/errorMessage';
import { useSession } from '../auth/useSession';
import IdentifyPlaceholder from './IdentifyPlaceholder';
import NewPersonForm from './NewPersonForm';
import PersonPicker from './PersonPicker';
import RelationPicker from './RelationPicker';
import { viaCandidates } from './relatives';

type Target = { kind: 'existing'; person: PersonCard } | { kind: 'new'; person: Required<NewPerson> };
type Similar = { person: PersonCard; score: number };

const isRelation = (v: string | null): v is RelationCode => RELATION_CODES.includes(v as RelationCode);

/** /declare : déclaration d'un lien, ou identification d'une fiche à compléter (?identify=…). */
export default function DeclarePage() {
  const [params] = useSearchParams();
  const identify = params.get('identify');
  if (identify) return <IdentifyPlaceholder personId={identify} />;
  const relation = params.get('relation');
  return <DeclareFlow initialCode={isRelation(relation) ? relation : null} />;
}

/** Étapes : relation → intermédiaire (si besoin) → personne (membre ou nouvelle fiche) → récapitulatif. */
function DeclareFlow({ initialCode }: { initialCode: RelationCode | null }) {
  const { t } = useTranslation();
  const me = useSession().profile?.person_id ?? '';
  const [code, setCode] = useState<RelationCode | null>(initialCode);
  // undefined : pas encore choisi ; null : « je ne sais pas »
  const [via, setVia] = useState<PersonCard | null | undefined>(undefined);
  const [target, setTarget] = useState<Target | null>(null);
  const [newMode, setNewMode] = useState(false);
  const [similar, setSimilar] = useState<{ draft: Required<NewPerson>; list: Similar[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // double clic sur Envoyer
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsVia = code !== null && relationNeedsVia(code) !== 'none';
  const sex = code ? relationTargetSex(code) : null;

  function back() {
    setError(null);
    if (target) setTarget(null);
    else if (similar) setSimilar(null);
    else if (newMode) setNewMode(false);
    else if (needsVia && via !== undefined) setVia(undefined);
    else setCode(null);
  }

  async function checkSimilar(draft: Required<NewPerson>) {
    setBusy(true);
    setError(null);
    try {
      const list = await rpc<Similar[]>('find_similar_persons', {
        p_names: draft.names,
        p_sex: draft.sex,
        p_parent_ids: [],
      });
      const others = list.filter((s) => s.person.id !== me);
      if (others.length > 0) setSimilar({ draft, list: others });
      else setTarget({ kind: 'new', person: draft });
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!code || !target || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await rpc('submit_declaration', {
        p_declarer: me,
        p_target: target.kind === 'existing' ? target.person.id : null,
        p_relation_code: code,
        p_paths: relationToPaths(
          code,
          target.kind === 'existing'
            ? { targetId: target.person.id, via: via?.id }
            : { newTarget: target.person, via: via?.id },
        ),
      });
      setDone(true);
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  let body;
  if (done) {
    body = (
      <>
        <p role="status">{t('declare.done')}</p>
        <Link to="/tree">{t('declare.backToTree')}</Link>
      </>
    );
  } else if (!code) {
    body = <RelationPicker onPick={setCode} />;
  } else if (needsVia && via === undefined) {
    body = <ViaStep code={code} me={me} onPick={setVia} />;
  } else if (!target && similar) {
    body = (
      <section>
        <h2>{t('declare.similarTitle')}</h2>
        <ul>
          {similar.list.map((s) => (
            <li key={s.person.id}>
              <button type="button" onClick={() => setTarget({ kind: 'existing', person: s.person })}>
                <Name person={s.person} />
                {s.person.birth_year ? ` (${s.person.birth_year})` : ''}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => setTarget({ kind: 'new', person: similar.draft })}>
          {t('declare.similarNo')}
        </button>
      </section>
    );
  } else if (!target) {
    body = (
      <section>
        <h2>{t('declare.choosePerson')}</h2>
        {newMode ? (
          <NewPersonForm fixedSex={sex} submitLabel={t('person.continue')} busy={busy} onSubmit={(d) => void checkSimilar(d)} />
        ) : (
          <>
            <PersonPicker
              label={t('declare.searchMember')}
              sex={sex}
              exclude={[me]}
              onPick={(p) => setTarget({ kind: 'existing', person: p })}
            />
            <button type="button" onClick={() => setNewMode(true)}>
              {t('declare.newPerson')}
            </button>
          </>
        )}
      </section>
    );
  } else {
    const names = target.person.names.map((n) => ({ ...n, family_name: n.family_name ?? null }));
    const name = <Name person={{ names }} />;
    body = (
      <section>
        <h2>{t('declare.recapTitle')}</h2>
        <p>{t('declare.recapRelation', { relation: t(`relation.${code}`) })}</p>
        {via && (
          <p>
            <Trans i18nKey="declare.recapVia" components={{ via: <Name person={via} /> }} />
          </p>
        )}
        <p>
          <Trans
            i18nKey={target.kind === 'existing' ? 'declare.recapExisting' : 'declare.recapNew'}
            components={{ name }}
          />
        </p>
        <button type="button" disabled={busy} onClick={() => void send()}>
          {t('declare.submit')}
        </button>
      </section>
    );
  }

  return (
    <main>
      <h1>{t('page.declare')}</h1>
      {code && !done && (
        <p>
          <strong>{t(`relation.${code}`)}</strong>
        </p>
      )}
      {body}
      {error && <p role="alert">{error}</p>}
      {code && !done && (
        <button type="button" onClick={back} disabled={busy}>
          {t('declare.back')}
        </button>
      )}
    </main>
  );
}

/** Choix de l'intermédiaire parmi les proches de la fenêtre d'arbre, ou « je ne sais pas ». */
function ViaStep({ code, me, onPick }: { code: RelationCode; me: string; onPick: (p: PersonCard | null) => void }) {
  const { t } = useTranslation();
  const [candidates, setCandidates] = useState<PersonCard[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    rpc<TreeWindow>('get_tree_window', { p_center: me, p_up: 2, p_down: 0 })
      .then((w) => live && setCandidates(viaCandidates(code, w, me)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [code, me]);

  return (
    <section>
      <h2>{t('declare.chooseVia')}</h2>
      <p>{t(code.startsWith('cousin') ? 'declare.viaHint.cousin' : 'declare.viaHint.nephew')}</p>
      {failed && <p role="alert">{t('declare.loadError')}</p>}
      {candidates?.length === 0 && <p>{t('declare.viaNone')}</p>}
      <ul>
        {candidates?.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)}>
              <Name person={p} />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => onPick(null)}>
        {t('declare.viaUnknown')}
      </button>
    </section>
  );
}

import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import Name from '../../components/Name';
import { relationLabel, type Relation } from '../../lib/relations/labels';
import { rpc } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import { useSession } from '../auth/useSession';

type Lang = 'fr' | 'ar' | 'tmh';

interface Loaded {
  relation: Relation;
  person: PersonCard | null;
  /** Personnes du chemin, de moi à elle en passant par l'ancêtre commun (liens de sang). */
  path: PersonCard[];
  ancestors: PersonCard[];
}

/** Chemin de liens parent_of confirmés de `from` jusqu'à son descendant `to` (inclus), ou null. */
function descentPath(w: TreeWindow, from: string, to: string): string[] | null {
  const prev = new Map<string, string>([[from, from]]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === to) {
      const out = [to];
      while (out[0] !== from) out.unshift(prev.get(out[0])!);
      return out;
    }
    for (const l of w.links) {
      if (l.kind === 'parent_of' && l.status === 'confirmed' && l.from_person === id && !prev.has(l.to_person)) {
        prev.set(l.to_person, id);
        queue.push(l.to_person);
      }
    }
  }
  return null;
}

async function load(me: string, other: string): Promise<Loaded> {
  const [relation, own] = await Promise.all([
    rpc<Relation>('relation_between', { p_a: me, p_b: other }),
    rpc<TreeWindow>('get_tree_window', { p_center: other, p_up: 0, p_down: 0 }),
  ]);
  const person = own.persons.find((p) => p.id === other) ?? null;
  if (relation.kind !== 'blood' || relation.ancestors.length === 0) return { relation, person, path: [], ancestors: [] };

  const win = await rpc<TreeWindow>('get_tree_window', {
    p_center: relation.ancestors[0],
    p_up: 0,
    p_down: Math.max(relation.up, relation.down),
  });
  const byId = (id: string) => win.persons.find((p) => p.id === id);
  const toMe = descentPath(win, relation.ancestors[0], me);
  const toOther = descentPath(win, relation.ancestors[0], other);
  const ids = toMe && toOther ? [...toMe.reverse(), ...toOther.slice(1)] : [];
  return {
    relation,
    person,
    path: ids.map(byId).filter((p): p is PersonCard => !!p),
    ancestors: relation.ancestors.map(byId).filter((p): p is PersonCard => !!p),
  };
}

/** « Quel est notre lien ? » entre le profil actif et la fiche :personId. */
export default function KinshipPage() {
  const { t, i18n } = useTranslation();
  const { personId } = useParams();
  const me = useSession().profile?.person_id;
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!me || !personId) return;
    let live = true;
    setData(null);
    setFailed(false);
    load(me, personId)
      .then((d) => live && setData(d))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [me, personId]);

  const lang = (['fr', 'ar', 'tmh'].includes(i18n.language) ? i18n.language : 'fr') as Lang;

  let sentence = null;
  if (data) {
    const { relation, person, ancestors } = data;
    const name = person ? <Name person={person} /> : <span />;
    const label = relationLabel(relation, { lang, bSex: person?.sex ?? 'M' });
    const lateral = relation.kind === 'blood' && relation.up >= 1 && relation.down >= 1;
    if (relation.kind === 'self') sentence = t('kinship.self');
    else if (relation.kind === 'none') sentence = <Trans i18nKey="kinship.none" components={{ name }} />;
    else if (relation.kind === 'in_law')
      sentence = <Trans i18nKey="kinship.sentencePlain" values={{ label }} components={{ name }} />;
    else if (lateral && ancestors.length === 1) {
      const a = ancestors[0];
      const ancestorLabel = relationLabel({ ...relation, up: relation.up, down: 0, half: false }, { lang, bSex: a.sex ?? 'M' });
      sentence = (
        <Trans
          i18nKey="kinship.sentenceBy"
          values={{ label, ancestorLabel }}
          components={{ name, ancestor: <Name person={a} /> }}
        />
      );
    } else if (lateral && ancestors.length > 1) {
      sentence = (
        <>
          <Trans i18nKey="kinship.sentenceByMany" values={{ label }} components={{ name }} />{' '}
          {ancestors.map((a, i) => (
            <span key={a.id}>
              {i > 0 && ', '}
              <Name person={a} />
            </span>
          ))}
        </>
      );
    } else sentence = <Trans i18nKey="kinship.sentence" values={{ label }} components={{ name }} />;
  }

  return (
    <main className="narrow">
      <h1>{t('page.kinship')}</h1>
      {failed && <p role="alert">{t('kinship.loadError')}</p>}
      {!data && !failed && <p role="status">{t('app.loading')}</p>}
      {(sentence || (data && data.path.length > 0)) && (
        <div className="panel">
          {sentence && <p className="kinship-sentence">{sentence}</p>}
          {data && data.path.length > 0 && (
            <ol className="kinship-path" aria-label={t('kinship.path')}>
              {data.path.map((p) => (
                <li key={p.id}>
                  <Link to={`/tree/${p.id}`}>
                    <Name person={p} />
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </main>
  );
}

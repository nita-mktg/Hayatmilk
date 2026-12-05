import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import Name from '../../components/Name';
import type { RelationCode } from '../../lib/relations/catalog';
import { rpc } from '../../lib/supabase';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import { useSession } from '../auth/useSession';
import InviteLink from './InviteLink';
import { cards, childrenOf, parentOfSex, siblingsOf, spousesOf } from './relatives';

export const FAMILY_OFFERED_KEY = 'kw.familyOffered:';

function Relative({ person }: { person: PersonCard }) {
  const { t } = useTranslation();
  return (
    <li>
      {person.names.length > 0 ? <Name person={person} /> : t('tree.toComplete')}
      {person.is_placeholder && <InviteLink personId={person.id} />}
    </li>
  );
}

function AddLink({ code }: { code: RelationCode }) {
  const { t } = useTranslation();
  return <Link to={`/declare?relation=${code}`}>{t(`family.add.${code}`)}</Link>;
}

/** « Complétez votre famille » : parents, frères et sœurs, conjoints, enfants. */
export default function CompleteFamily() {
  const { t } = useTranslation();
  const { profile } = useSession();
  const me = profile?.person_id;
  const [win, setWin] = useState<TreeWindow | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!profile) return;
    localStorage.setItem(FAMILY_OFFERED_KEY + profile.profile_id, '1');
  }, [profile]);

  useEffect(() => {
    if (!me) return;
    let live = true;
    rpc<TreeWindow>('get_tree_window', { p_center: me, p_up: 1, p_down: 1 })
      .then((w) => live && setWin(w))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [me]);

  if (failed) return <p role="alert">{t('declare.loadError')}</p>;
  if (!win || !me) return <p role="status">{t('app.loading')}</p>;

  const mySex = win.persons.find((p) => p.id === me)?.sex ?? null;
  const father = parentOfSex(win, me, 'M');
  const mother = parentOfSex(win, me, 'F');
  const section = (title: string, people: PersonCard[], adds: RelationCode[]) => (
    <section>
      <h2>{title}</h2>
      <ul>
        {people.map((p) => (
          <Relative key={p.id} person={p} />
        ))}
      </ul>
      {adds.map((c) => (
        <p key={c}>
          <AddLink code={c} />
        </p>
      ))}
    </section>
  );

  return (
    <main>
      <h1>{t('page.family')}</h1>
      <p>{t('family.intro')}</p>
      {section(
        t('family.parents'),
        [father, mother].filter((p): p is PersonCard => !!p),
        [...(father ? [] : ['father' as const]), ...(mother ? [] : ['mother' as const])],
      )}
      {section(t('family.siblings'), cards(win, siblingsOf(win, me)), ['brother', 'sister'])}
      {section(
        t('family.spouses'),
        cards(win, spousesOf(win, me)),
        mySex === 'M' ? ['wife'] : mySex === 'F' ? ['husband'] : ['husband', 'wife'],
      )}
      {section(t('family.children'), cards(win, childrenOf(win, me)), ['son', 'daughter'])}
    </main>
  );
}

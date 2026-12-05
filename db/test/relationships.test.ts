import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { RELATION_CODES, relationToPaths, type NewPerson, type RelationCode, type RelationOptions } from '../../src/lib/relations/catalog';
import { startTestDb, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const adultYear = new Date().getFullYear() - 30;
let phoneSeq = 0;

interface Member {
  user: string;
  person: string;
}

/** Compte + profil approuvé et sélectionné. */
async function member(given: string, sex: 'M' | 'F' = 'M', role: 'member' | 'admin' = 'member'): Promise<Member> {
  const user = await db.createUser(`+2279200${String(++phoneSeq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Test' }]),
      sex,
      adultYear,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved', role = $2 where id = $1", [id, role]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id };
}

/** Fiche sans compte, créée directement (superuser). */
async function person(sex: 'M' | 'F' | null, guardian: string | null = null): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    'insert into persons (sex, guardian_person_id) values ($1, $2) returning id',
    [sex, guardian],
  );
  return id;
}

async function parentOf(parent: string, child: string) {
  await db.query("insert into relationships (kind, from_person, to_person) values ('parent_of', $1, $2)", [parent, child]);
}

function declare(m: Member, declarer: string, target: string | null, code: RelationCode, opts: RelationOptions) {
  return db
    .as(m.user)
    .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
      declarer,
      target,
      code,
      JSON.stringify(relationToPaths(code, opts)),
    ])
    .then((rows) => rows[0].id);
}

async function parentsOf(child: string) {
  return db.query<{ from_person: string; sex: string | null; status: string; is_placeholder: boolean }>(
    `select r.from_person, p.sex, r.status, p.is_placeholder
       from relationships r join persons p on p.id = r.from_person
      where r.kind = 'parent_of' and r.to_person = $1 order by p.sex`,
    [child],
  );
}

async function requests(decl: string) {
  return db.query<{ recipient_person: string; step: number; status: string }>(
    'select recipient_person, step, status from confirmation_requests where declaration_id = $1 order by recipient_person',
    [decl],
  );
}

async function counts() {
  const [r] = await db.query<{ rel: number; decl: number; persons: number }>(
    `select (select count(*)::int from relationships) rel, (select count(*)::int from declarations) decl,
            (select count(*)::int from persons) persons`,
  );
  return r;
}

describe('submit_declaration', () => {
  test('« je suis le frère de Moussa » crée deux parents à compléter partagés', async () => {
    const d = await member('Declarant');
    const moussa = await person('M');
    const decl = await declare(d, d.person, moussa, 'brother', { targetId: moussa });

    const [row] = await db.query<{ status: string; created_placeholders: string[]; target_person: string; relation_code: string }>(
      'select status, created_placeholders, target_person, relation_code from declarations where id = $1',
      [decl],
    );
    expect(row).toMatchObject({ status: 'pending', target_person: moussa, relation_code: 'brother' });
    expect(row.created_placeholders).toHaveLength(2);

    const mine = await parentsOf(d.person);
    const his = await parentsOf(moussa);
    expect(mine.map((p) => p.sex)).toEqual(['F', 'M']);
    expect(mine.every((p) => p.is_placeholder && p.status === 'declared')).toBe(true);
    expect(his.map((p) => p.from_person)).toEqual(mine.map((p) => p.from_person));
    expect([...row.created_placeholders].sort()).toEqual(mine.map((p) => p.from_person).sort());

    const rels = await db.query<{ declaration_id: string }>(
      "select declaration_id from relationships where declaration_id = $1 and kind = 'parent_of'",
      [decl],
    );
    expect(rels).toHaveLength(4);
    const [{ guardian }] = await db.query<{ guardian: string }>(
      'select guardian_person_id as guardian from persons where id = $1',
      [mine[0].from_person],
    );
    expect(guardian).toBe(d.person);
  });

  test('réutilise le père déjà déclaré', async () => {
    const d = await member('Fils');
    const father = await person('M');
    await parentOf(father, d.person);
    const target = await person('M');
    const decl = await declare(d, d.person, target, 'brother', { targetId: target });

    const [row] = await db.query<{ created_placeholders: string[] }>(
      'select created_placeholders from declarations where id = $1',
      [decl],
    );
    expect(row.created_placeholders).toHaveLength(1);
    const his = await parentsOf(target);
    expect(his.find((p) => p.sex === 'M')?.from_person).toBe(father);
    expect(his.find((p) => p.sex === 'F')?.from_person).toBe(row.created_placeholders[0]);
    expect(await parentsOf(d.person)).toHaveLength(2);
  });

  test('cycle refusé', async () => {
    const b = await member('Enfant');
    const a = await person('M');
    await parentOf(a, b.person);
    const before = await counts();
    await expect(declare(b, b.person, a, 'son', { targetId: a })).rejects.toThrow(/KW_CYCLE/);
    // plus loin : le grand-père déclaré comme fils
    const grandpa = await person('M');
    await parentOf(grandpa, a);
    const before2 = await counts();
    await expect(declare(b, b.person, grandpa, 'son', { targetId: grandpa })).rejects.toThrow(/KW_CYCLE/);
    expect(before2.rel).toBe(before.rel + 1);
    expect(await counts()).toEqual(before2);
  });

  test('troisième parent refusé', async () => {
    const d = await member('Intrus');
    const c = await person('M');
    await parentOf(await person('M'), c);
    await parentOf(await person('F'), c);
    const before = await counts();
    await expect(declare(d, d.person, c, 'son', { targetId: c })).rejects.toThrow(/KW_PARENT_EXISTS/);
    // deux parents de sexe inconnu : un troisième est refusé aussi
    const e = await person('M');
    await parentOf(await person(null), e);
    await parentOf(await person(null), e);
    await expect(declare(d, d.person, e, 'son', { targetId: e })).rejects.toThrow(/KW_PARENT_EXISTS/);
    expect((await counts()).decl).toBe(before.decl);
  });

  test('pères différents des deux côtés refusés, même père réutilisé sans doublon', async () => {
    const d = await member('Orphelin');
    const father = await person('M');
    await parentOf(father, d.person);
    const other = await person('M');
    await expect(declare(d, d.person, other, 'father', { targetId: other })).rejects.toThrow(/KW_PARENT_EXISTS/);
    // frère de quelqu'un dont le père est un autre que le mien
    const t = await person('M');
    await parentOf(other, t);
    await expect(declare(d, d.person, t, 'half_brother_paternal', { targetId: t })).rejects.toThrow(/KW_PARENT_EXISTS/);

    await declare(d, d.person, father, 'father', { targetId: father });
    expect(await parentsOf(d.person)).toHaveLength(1);
  });

  test('demande d’étape 1 envoyée à la cible approuvée', async () => {
    const d = await member('Mari');
    const t = await member('Epouse', 'F');
    const decl = await declare(d, d.person, t.person, 'wife', { targetId: t.person });

    expect(await requests(decl)).toEqual([{ recipient_person: t.person, step: 1, status: 'open' }]);
    const [req] = await db.query<{ id: string }>('select id from confirmation_requests where declaration_id = $1', [decl]);
    const notes = await db.query<{ recipient_person: string; kind: string; payload: unknown }>(
      'select recipient_person, kind, payload from notifications where recipient_person = $1',
      [t.person],
    );
    expect(notes).toEqual([
      { recipient_person: t.person, kind: 'confirmation_request', payload: { declaration_id: decl, request_id: req.id } },
    ]);
    const [rel] = await db.query<{ from_person: string; to_person: string; status: string }>(
      "select from_person, to_person, status from relationships where kind = 'spouse_of' and declaration_id = $1",
      [decl],
    );
    expect(rel.status).toBe('declared');
    expect([rel.from_person, rel.to_person]).toEqual([d.person, t.person].sort());

    // la cible lit la déclaration, la demande et la notification ; un tiers ne voit rien
    expect(await db.as(t.user).query('select id from declarations where id = $1', [decl])).toHaveLength(1);
    expect(await db.as(t.user).query('select id from confirmation_requests where declaration_id = $1', [decl])).toHaveLength(1);
    expect(await db.as(t.user).query('select id from notifications')).toHaveLength(1);
    const stranger = await member('Tiers');
    expect(await db.as(stranger.user).query('select id from declarations where id = $1', [decl])).toHaveLength(0);
    expect(await db.as(stranger.user).query('select id from relationships where declaration_id = $1', [decl])).toHaveLength(0);
    expect(await db.as(stranger.user).query('select id from confirmation_requests')).toHaveLength(0);
  });

  test('cible sans compte : demande au gardien', async () => {
    const g = await member('Gardien');
    const d = await member('Pere');
    const child = await person('M', g.person);
    const decl = await declare(d, d.person, child, 'son', { targetId: child });
    expect(await requests(decl)).toEqual([{ recipient_person: g.person, step: 1, status: 'open' }]);
  });

  test('nouvelle fiche créée par le déclarant : demande à sa famille proche confirmée, sinon aux admins', async () => {
    const newTarget: NewPerson = {
      names: [{ script: 'latin', given_name: 'Awa', family_name: 'Ag Test' }],
      sex: 'F',
      birth_year: 2015,
    };
    const d = await member('Parent');
    const relative = await member('Cousin');
    await db.query("insert into close_family (person_id, relative_id, kind) values ($1, $2, 'cousin')", [d.person, relative.person]);
    const decl = await declare(d, d.person, null, 'daughter', { newTarget });

    const [{ target_person }] = await db.query<{ target_person: string }>(
      'select target_person from declarations where id = $1',
      [decl],
    );
    const [created] = await db.query<{ guardian_person_id: string; is_placeholder: boolean; sex: string; birth_year: number }>(
      'select guardian_person_id, is_placeholder, sex, birth_year from persons where id = $1',
      [target_person],
    );
    expect(created).toEqual({ guardian_person_id: d.person, is_placeholder: false, sex: 'F', birth_year: 2015 });
    expect(await db.query('select 1 from person_names where person_id = $1 and given_name = $2', [target_person, 'Awa'])).toHaveLength(1);
    expect((await parentsOf(target_person)).map((p) => p.from_person)).toEqual([d.person]);
    expect(await requests(decl)).toEqual([{ recipient_person: relative.person, step: 1, status: 'open' }]);

    // sans famille proche confirmée : tous les administrateurs approuvés
    const adm1 = await member('Admin1', 'M', 'admin');
    const adm2 = await member('Admin2', 'F', 'admin');
    const lonely = await member('Seul');
    const decl2 = await declare(lonely, lonely.person, null, 'daughter', { newTarget });
    const got = (await requests(decl2)).map((r) => r.recipient_person).sort();
    const admins = (
      await db.query<{ person_id: string }>("select person_id from profiles where role = 'admin' and status = 'approved'")
    ).map((r) => r.person_id);
    expect(admins).toEqual(expect.arrayContaining([adm1.person, adm2.person]));
    expect(got).toEqual(admins.sort());
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int n from notifications where kind = 'confirmation_request' and payload->>'declaration_id' = $1",
      [decl2],
    );
    expect(n).toBe(admins.length);
  });

  test('déclarer pour une personne dont on n’est pas gardien refusé', async () => {
    const g = await member('Tuteur');
    const ward = await person('M', g.person);
    const outsider = await person('M');
    const t = await person('F');
    await expect(declare(g, outsider, t, 'mother', { targetId: t })).rejects.toThrow(/KW_FORBIDDEN/);
    // le gardien peut déclarer pour sa pupille
    await declare(g, ward, t, 'mother', { targetId: t });
    expect((await parentsOf(ward)).map((p) => p.from_person)).toEqual([t]);
    // anon ne peut pas appeler la RPC
    await expect(
      db.as(null).query("select submit_declaration(null, null, 'father', '[]'::jsonb)"),
    ).rejects.toThrow(/permission denied/);
  });

  test('chaque lien et chaque déclaration est tracé dans audit_log', async () => {
    const d = await member('Trace');
    const t = await person('M');
    const decl = await declare(d, d.person, t, 'father', { targetId: t });
    const [rel] = await db.query<{ id: string }>('select id from relationships where declaration_id = $1', [decl]);
    expect(await db.query("select 1 from audit_log where table_name = 'declarations' and row_id = $1", [decl])).toHaveLength(1);
    expect(await db.query("select 1 from audit_log where table_name = 'relationships' and row_id = $1", [rel.id])).toHaveLength(1);
  });

  test('chemins invalides refusés', async () => {
    const d = await member('Invalide');
    const t = await person('M');
    const bad = (target: string | null, paths: unknown) =>
      db.as(d.user).query('select submit_declaration($1, $2, $3, $4::jsonb)', [d.person, target, 'brother', JSON.stringify(paths)]);
    await expect(bad(t, [])).rejects.toThrow(/KW_INVALID/);
    await expect(bad(t, [[{ step: 'parent', person: null, new_person: null }, { step: 'child', person: t, new_person: null }]])).rejects.toThrow(/KW_INVALID/);
    await expect(bad(t, [[{ step: 'child', person: d.person, new_person: null }]])).rejects.toThrow(/KW_INVALID/);
    // « mère » vers un homme
    await expect(
      db.as(d.user).query('select submit_declaration($1, $2, $3, $4::jsonb)', [
        d.person, t, 'mother', JSON.stringify(relationToPaths('mother', { targetId: t })),
      ]),
    ).rejects.toThrow(/KW_INVALID/);
    await expect(
      db.as(d.user).query('select submit_declaration($1, $2, $3, $4::jsonb)', [
        d.person, t, 'not_a_code', JSON.stringify(relationToPaths('father', { targetId: t })),
      ]),
    ).rejects.toThrow(/KW_INVALID/);
  });

  test('cousin sans intermédiaire : l’oncle à compléter est partagé entre les deux chemins', async () => {
    const d = await member('Cousin2');
    const t = await person('F');
    const decl = await declare(d, d.person, t, 'cousin_paternal', { targetId: t });
    const [row] = await db.query<{ created_placeholders: string[] }>(
      'select created_placeholders from declarations where id = $1',
      [decl],
    );
    // père, grand-père, grand-mère, oncle
    expect(row.created_placeholders).toHaveLength(4);
    const tParents = await parentsOf(t);
    expect(tParents).toHaveLength(1);
    const uncleParents = await parentsOf(tParents[0].from_person);
    expect(uncleParents.map((p) => p.sex)).toEqual(['F', 'M']);
    const [father] = await parentsOf(d.person);
    expect((await parentsOf(father.from_person)).map((p) => p.from_person)).toEqual(uncleParents.map((p) => p.from_person));
  });

  test('frère de Moussa sans parent connu côté déclarant : le père de Moussa devient le mien', async () => {
    const d = await member('NouveauFrere');
    const moussa = await person('M');
    const father = await person('M');
    await parentOf(father, moussa);
    const decl = await declare(d, d.person, moussa, 'brother', { targetId: moussa });
    const [row] = await db.query<{ created_placeholders: string[] }>(
      'select created_placeholders from declarations where id = $1',
      [decl],
    );
    expect(row.created_placeholders).toHaveLength(1);
    const mine = await parentsOf(d.person);
    expect(mine.find((p) => p.sex === 'M')?.from_person).toBe(father);
    expect(mine.find((p) => p.sex === 'F')?.from_person).toBe(row.created_placeholders[0]);
    expect((await parentsOf(moussa)).map((p) => p.from_person)).toEqual(mine.map((p) => p.from_person));
  });

  test('neveu sans intermédiaire : réutilise le frère existant', async () => {
    const d = await member('Oncle');
    const father = await person('M');
    await parentOf(father, d.person);
    const brother = await person('M');
    await parentOf(father, brother);
    const t = await person('M');
    await parentOf(brother, t);
    const decl = await declare(d, d.person, t, 'nephew', { targetId: t });
    const [row] = await db.query<{ created_placeholders: string[] }>(
      'select created_placeholders from declarations where id = $1',
      [decl],
    );
    expect((await parentsOf(t)).map((p) => p.from_person)).toEqual([brother]);
    // seule la mère commune est à compléter, et elle devient aussi la mère du frère
    expect(row.created_placeholders).toHaveLength(1);
    expect((await parentsOf(brother)).map((p) => p.from_person)).toEqual(
      [row.created_placeholders[0], father],
    );
  });

  test('neveu sans intermédiaire : le parent à compléter prend le sexe complémentaire', async () => {
    const d = await member('Tante', 'F');
    const t = await person('F');
    const mother = await person('F');
    await parentOf(mother, t);
    await declare(d, d.person, t, 'niece', { targetId: t });
    const parents = await parentsOf(t);
    expect(parents.map((p) => p.sex)).toEqual(['F', 'M']);
    expect(parents.find((p) => p.sex === 'M')?.is_placeholder).toBe(true);
  });

  test('neveu sans intermédiaire : deux parents étrangers déjà présents refusé', async () => {
    const d = await member('Etranger');
    const t = await person('M');
    await parentOf(await person('M'), t);
    await parentOf(await person('F'), t);
    const before = await counts();
    await expect(declare(d, d.person, t, 'nephew', { targetId: t })).rejects.toThrow(/KW_PARENT_EXISTS/);
    expect(await counts()).toEqual(before);
  });

  test('pupille devenue membre approuvé : le gardien ne déclare plus pour elle', async () => {
    const g = await member('TuteurSortant');
    const ward = await person('M', g.person);
    const t = await person('F');
    const user = await db.createUser(`+2279200${String(++phoneSeq).padStart(4, '0')}`);
    await db.query(
      "insert into profiles (user_id, person_id, status, consent_at) values ($1, $2, 'approved', now())",
      [user, ward],
    );
    await expect(declare(g, ward, t, 'mother', { targetId: t })).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('la personne qui agit ne reçoit jamais la demande : gardien', async () => {
    const g = await member('GardienDouble');
    const ward = await person('M', g.person);
    const t = await person('F', g.person);
    const decl = await declare(g, ward, t, 'mother', { targetId: t });
    const got = (await requests(decl)).map((r) => r.recipient_person);
    expect(got).not.toContain(g.person);
    expect(got).not.toContain(ward);
    // les fiches créées dans l'appel sont rattachées à la personne qui agit
    const decl2 = await declare(g, ward, null, 'son', {
      newTarget: { names: [{ script: 'latin', given_name: 'Petit' }], sex: 'M' },
    });
    const [{ guardian_person_id, created_by }] = await db.query<{ guardian_person_id: string; created_by: string }>(
      'select p.guardian_person_id, p.created_by from declarations d join persons p on p.id = d.target_person where d.id = $1',
      [decl2],
    );
    expect({ guardian_person_id, created_by }).toEqual({ guardian_person_id: g.person, created_by: g.person });
    expect((await requests(decl2)).map((r) => r.recipient_person)).not.toContain(g.person);
  });

  test('la personne qui agit ne reçoit jamais la demande : administrateur', async () => {
    const adm = await member('AdminActif', 'M', 'admin');
    const other = await member('AdminAutre', 'F', 'admin');
    const x = await person('M');
    const t = await person('M');
    const decl = await declare(adm, x, t, 'father', { targetId: t });
    const got = (await requests(decl)).map((r) => r.recipient_person);
    expect(got).toContain(other.person);
    expect(got).not.toContain(adm.person);
  });

  test('chemins ne correspondant pas au code refusés', async () => {
    const d = await member('Tricheur');
    const t = await person('M');
    const third = await person('M');
    const send = (code: string, target: string, paths: unknown) =>
      db.as(d.user).query('select submit_declaration($1, $2, $3, $4::jsonb)', [d.person, target, code, JSON.stringify(paths)]);
    // « frère » ne peut pas cacher un lien de filiation directe
    await expect(send('brother', t, relationToPaths('son', { targetId: t }))).rejects.toThrow(/KW_INVALID/);
    // ni un intermédiaire imposé là où le gabarit n'en prévoit pas
    await expect(
      send('brother', t, [
        [{ step: 'father', person: third, new_person: null }, { step: 'child', person: t, new_person: null }],
        [{ step: 'mother', person: null, new_person: null }, { step: 'child', person: t, new_person: null }],
      ]),
    ).rejects.toThrow(/KW_INVALID/);
    // ni deux intermédiaires différents pour un même neveu
    await expect(
      send('nephew', t, [
        [{ step: 'father', person: null, new_person: null }, { step: 'child', person: third, new_person: null }, { step: 'child', person: t, new_person: null }],
        [{ step: 'mother', person: null, new_person: null }, { step: 'child', person: null, new_person: null }, { step: 'child', person: t, new_person: null }],
      ]),
    ).rejects.toThrow(/KW_INVALID/);
    expect(await db.query('select 1 from relationships where to_person = $1 or from_person = $1', [third])).toHaveLength(0);
  });

  test('sexe de la cible incompatible avec le code refusé', async () => {
    const d = await member('Sexe');
    const girl = await person('F');
    const boy = await person('M');
    await expect(declare(d, d.person, girl, 'brother', { targetId: girl })).rejects.toThrow(/KW_INVALID/);
    await expect(declare(d, d.person, boy, 'daughter', { targetId: boy })).rejects.toThrow(/KW_INVALID/);
    await expect(declare(d, d.person, boy, 'wife', { targetId: boy })).rejects.toThrow(/KW_INVALID/);
    // cousin : tout sexe
    await declare(d, d.person, girl, 'cousin_maternal', { targetId: girl });
  });

  test('le gabarit serveur correspond au catalogue client', async () => {
    for (const code of RELATION_CODES) {
      const tokens = relationToPaths(code, { targetId: 'T', via: 'V' }).map((path) =>
        path.map((s) => (s.person === 'V' ? 'via' : s.step)),
      );
      const [{ spec }] = await db.query<{ spec: { paths: string[][] } }>('select kw_relation_spec($1) as spec', [code]);
      expect(spec.paths, code).toEqual(tokens);
    }
  });
});

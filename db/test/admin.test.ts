import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths, type RelationCode } from '../../src/lib/relations/catalog';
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
  profile: string;
}

function nextPhone() {
  return `+2279600${String(++phoneSeq).padStart(4, '0')}`;
}

/** Profil en attente (inscription), sélectionné sur son compte. */
async function register(given: string, user?: string, family = 'Ag Test'): Promise<Member> {
  const u = user ?? (await db.createUser(nextPhone()));
  const [{ id }] = await db
    .as(u)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: family }]),
      'M',
      adultYear,
      JSON.stringify({ village: 'Tin Abao' }),
    ]);
  await db.as(u).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user: u, person: person_id, profile: id };
}

/** Compte + profil approuvé et sélectionné. */
async function member(given: string, sex: 'M' | 'F' = 'M', role: 'member' | 'admin' = 'member'): Promise<Member> {
  const m = await register(given);
  await db.query("update profiles set status = 'approved', role = $2 where id = $1", [m.profile, role]);
  if (sex === 'F') await db.query("update persons set sex = 'F' where id = $1", [m.person]);
  return m;
}

/** Fiche sans compte, créée directement (superuser). */
async function person(given: string | null, sex: 'M' | 'F' | null = 'M', guardian: string | null = null) {
  const [{ id }] = await db.query<{ id: string }>(
    'insert into persons (sex, guardian_person_id, is_placeholder) values ($1, $2, $3) returning id',
    [sex, guardian, given === null],
  );
  if (given !== null) {
    await db.query("insert into person_names (person_id, script, given_name, family_name) values ($1, 'latin', $2, 'Ag Test')", [
      id,
      given,
    ]);
  }
  return id;
}

async function parentOf(parent: string, child: string) {
  await db.query(
    "insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, 'confirmed')",
    [parent, child],
  );
}

function declare(m: Member, target: string, code: RelationCode = 'brother') {
  return db
    .as(m.user)
    .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
      m.person,
      target,
      code,
      JSON.stringify(relationToPaths(code, { targetId: target })),
    ])
    .then((rows) => rows[0].id);
}

async function requestOf(decl: string, recipient: string, step = 1) {
  const [r] = await db.query<{ id: string; status: string }>(
    'select id, status from confirmation_requests where declaration_id = $1 and recipient_person = $2 and step = $3',
    [decl, recipient, step],
  );
  return r;
}

function answer(m: Member, request: string, accept: boolean, reason: string | null = null) {
  return db.as(m.user).query('select answer_request($1, $2, $3)', [request, accept, reason]);
}

async function disputeOf(decl: string) {
  const [d] = await db.query<{ id: string; status: string }>(
    'select id, status from disputes where declaration_id = $1 order by created_at desc limit 1',
    [decl],
  );
  return d;
}

function resolve(admin: Member, dispute: string, uphold: boolean, note = 'vu') {
  return db.as(admin.user).query('select admin_resolve_dispute($1, $2, $3)', [dispute, uphold, note]);
}

async function declarationStatus(decl: string) {
  const [{ status }] = await db.query<{ status: string }>('select status from declarations where id = $1', [decl]);
  return status;
}

/** Moussa (membre) avec deux parents confirmés et deux enfants membres. */
async function moussaFamily() {
  const moussa = await member('Moussa');
  const father = await person('Intalla');
  const mother = await person('Fadimata', 'F');
  await parentOf(father, moussa.person);
  await parentOf(mother, moussa.person);
  const kid1 = await member('Ibrahim');
  const kid2 = await member('Fatima', 'F');
  await parentOf(moussa.person, kid1.person);
  await parentOf(moussa.person, kid2.person);
  return { moussa, father, mother, kid1, kid2 };
}

describe('accès', () => {
  test('un membre ne peut appeler aucune fonction admin', async () => {
    const m = await member('Membre');
    const x = '00000000-0000-0000-0000-000000000001';
    const calls: [string, unknown[]][] = [
      ['select * from admin_pending_profiles()', []],
      ['select admin_decide_profile($1, true, null)', [x]],
      ['select * from admin_open_disputes()', []],
      ['select admin_resolve_dispute($1, true, null)', [x]],
      ['select admin_attach_person($1, $2)', [x, x]],
      ['select admin_set_suspended($1, true)', [x]],
      ['select admin_set_role($1, $2)', [x, 'admin']],
      ['select merge_persons($1, $2)', [x, m.person]],
    ];
    for (const [sql, params] of calls) {
      await expect(db.as(m.user).query(sql, params), sql).rejects.toThrow(/KW_FORBIDDEN/);
    }
    // anonyme : aucun droit d'exécution
    await expect(db.as(null).query('select * from admin_pending_profiles()')).rejects.toThrow(/permission denied/);
  });
});

describe('inscriptions', () => {
  test('approbation : le profil peut lire l’arbre', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const phoneUser = await db.createUser(nextPhone());
    await register('Premier', phoneUser, 'Ag Autre');
    const candidate = await register('Candidat', phoneUser, 'Ag Autre');
    await expect(db.as(candidate.user).query('select get_tree_window($1)', [candidate.person])).rejects.toThrow(
      /KW_FORBIDDEN/,
    );

    const pending = await db.as(admin.user).query<{
      profile_id: string;
      person: { id: string; names: { given_name: string }[] };
      registration: { village: string };
      phone: string;
      other_profiles_on_phone: number;
      similar: unknown[];
      created_at: string;
    }>('select * from admin_pending_profiles()');
    const row = pending.find((p) => p.profile_id === candidate.profile)!;
    expect(row.person.id).toBe(candidate.person);
    expect(row.person.names[0].given_name).toBe('Candidat');
    expect(row.registration).toEqual({ village: 'Tin Abao' });
    const [{ phone }] = await db.query<{ phone: string }>('select phone from auth.users where id = $1', [phoneUser]);
    expect(row.phone).toBe(phone);
    expect(row.other_profiles_on_phone).toBe(1);
    expect(row.created_at).toBeTruthy();
    expect(Array.isArray(row.similar)).toBe(true);

    await db.as(admin.user).query('select admin_decide_profile($1, true)', [candidate.profile]);
    const [{ status }] = await db.query<{ status: string }>('select status from profiles where id = $1', [
      candidate.profile,
    ]);
    expect(status).toBe('approved');
    expect(await db.as(admin.user).query('select * from admin_pending_profiles() where profile_id = $1', [candidate.profile])).toHaveLength(0);
    const [{ w }] = await db.as(candidate.user).query<{ w: { persons: unknown[] } }>('select get_tree_window($1) as w', [
      candidate.person,
    ]);
    expect(w.persons).toHaveLength(1);
  });

  test('refus : le profil reste sans accès', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const candidate = await register('Refuse');
    await db.as(admin.user).query('select admin_decide_profile($1, false)', [candidate.profile]);
    const [{ status }] = await db.query<{ status: string }>('select status from profiles where id = $1', [candidate.profile]);
    expect(status).toBe('rejected');
    expect(await db.as(candidate.user).query('select * from persons')).toHaveLength(0);
    // déjà décidé
    await expect(db.as(admin.user).query('select admin_decide_profile($1, true)', [candidate.profile])).rejects.toThrow(
      /KW_INVALID/,
    );
  });

  test('approbation avec rattachement à une fiche existante', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const guardian = await member('Gardien');
    const father = await person('Intalla');
    const existing = await person('Aghaly', 'M', guardian.person);
    await parentOf(father, existing);
    const candidate = await register('Aghali');

    const [row] = await db
      .as(admin.user)
      .query<{ similar: { person: { id: string }; score: number }[] }>(
        'select "similar" from admin_pending_profiles() where profile_id = $1',
        [candidate.profile],
      );
    expect(row.similar.map((s) => s.person.id)).toContain(existing);
    expect(row.similar.map((s) => s.person.id)).not.toContain(candidate.person);

    await db.as(admin.user).query('select admin_decide_profile($1, true, $2)', [candidate.profile, existing]);

    const [profile] = await db.query<{ person_id: string; status: string }>(
      'select person_id, status from profiles where id = $1',
      [candidate.profile],
    );
    expect(profile).toEqual({ person_id: existing, status: 'approved' });
    expect(await db.query('select 1 from persons where id = $1', [candidate.person])).toHaveLength(0);
    const [p] = await db.query<{ guardian_person_id: string | null }>('select guardian_person_id from persons where id = $1', [
      existing,
    ]);
    expect(p.guardian_person_id).toBeNull();
    const names = await db.query<{ given_name: string }>(
      'select given_name from person_names where person_id = $1 order by given_name',
      [existing],
    );
    expect(names.map((n) => n.given_name)).toEqual(['Aghali', 'Aghaly']);
    const [{ me }] = await db.as(candidate.user).query<{ me: string }>('select current_person_id() as me');
    expect(me).toBe(existing);
    const [{ w }] = await db.as(candidate.user).query<{ w: { persons: { id: string }[] } }>(
      'select get_tree_window($1) as w',
      [existing],
    );
    expect(w.persons.map((x) => x.id)).toContain(father);
  });

  test('rattachement d’une fiche sans compte à un profil approuvé', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const parent = await member('Parent');
    const grown = await person('Mariama', 'F', parent.person);
    await parentOf(parent.person, grown);
    const adult = await member('Mariama', 'F');

    await db.as(admin.user).query('select admin_attach_person($1, $2)', [grown, adult.profile]);

    const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [
      adult.profile,
    ]);
    expect(person_id).toBe(grown);
    expect(await db.query('select 1 from persons where id = $1', [adult.person])).toHaveLength(0);
    const [{ g }] = await db.query<{ g: string | null }>('select guardian_person_id as g from persons where id = $1', [grown]);
    expect(g).toBeNull();
    const cf = await db.query<{ relative_id: string }>('select relative_id from close_family where person_id = $1', [grown]);
    expect(cf.map((r) => r.relative_id)).toEqual([parent.person]);
  });
});

describe('conflits', () => {
  test('admin_open_disputes : déclaration et versions en présence', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const a = await member('Declarant');
    const b = await member('Cible');
    const decl = await declare(a, b.person);
    await answer(b, (await requestOf(decl, b.person)).id, false, 'Je ne le connais pas');
    const dispute = await disputeOf(decl);

    const rows = await db.as(admin.user).query<{
      dispute_id: string;
      declaration: { id: string; relation_code: string; declarer: { id: string }; target: { id: string } };
      versions: { declarer: { person: { id: string }; relation_code: string }; refuser: { person: { id: string }; reason: string } };
      created_at: string;
    }>('select * from admin_open_disputes()');
    const row = rows.find((r) => r.dispute_id === dispute.id)!;
    expect(row.declaration).toMatchObject({ id: decl, relation_code: 'brother', declarer: { id: a.person }, target: { id: b.person } });
    expect(row.versions).toMatchObject({
      declarer: { person: { id: a.person }, relation_code: 'brother' },
      refuser: { person: { id: b.person }, reason: 'Je ne le connais pas' },
    });
    expect(row.created_at).toBeTruthy();
  });

  test('résoudre un conflit en rejetant supprime liens et fiches à compléter orphelines', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const a = await member('Aghali');
    const b = await member('Moussa');
    const decl = await declare(a, b.person);
    const [{ placeholders }] = await db.query<{ placeholders: string[] }>(
      'select created_placeholders as placeholders from declarations where id = $1',
      [decl],
    );
    expect(placeholders).toHaveLength(2);
    await answer(b, (await requestOf(decl, b.person)).id, false, 'Faux');
    const dispute = await disputeOf(decl);

    await resolve(admin, dispute.id, false, 'Déclaration erronée');
    await resolve(admin, dispute.id, true); // déjà tranché : sans effet

    expect(await declarationStatus(decl)).toBe('rejected');
    expect(await db.query('select 1 from relationships where declaration_id = $1', [decl])).toHaveLength(0);
    expect(await db.query('select 1 from persons where id = any($1)', [placeholders])).toHaveLength(0);
    const [d] = await db.query<{ status: string; resolved_by: string; resolution_note: string }>(
      'select status, resolved_by, resolution_note from disputes where id = $1',
      [dispute.id],
    );
    expect(d).toEqual({ status: 'rejected', resolved_by: admin.person, resolution_note: 'Déclaration erronée' });
    for (const p of [a.person, b.person]) {
      const notes = await db.query<{ payload: unknown }>(
        "select payload from notifications where recipient_person = $1 and kind = 'dispute_resolved'",
        [p],
      );
      expect(notes.map((n) => n.payload)).toEqual([{ dispute_id: dispute.id, declaration_id: decl, upheld: false }]);
    }
    expect(await db.as(admin.user).query('select * from admin_open_disputes() where dispute_id = $1', [dispute.id])).toHaveLength(0);
  });

  test('conflit d’étape 2 rejeté : fiches à compléter confirmées puis orphelines supprimées', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const a = await member('Aghali');
    const b = await member('Moussa');
    const kid = await member('Ibrahim');
    await parentOf(b.person, kid.person);
    const decl = await declare(a, b.person);
    const [{ placeholders }] = await db.query<{ placeholders: string[] }>(
      'select created_placeholders as placeholders from declarations where id = $1',
      [decl],
    );
    await answer(b, (await requestOf(decl, b.person)).id, true);
    expect(await db.query('select 1 from close_family where person_id = any($1)', [placeholders])).not.toHaveLength(0);
    await answer(kid, (await requestOf(decl, kid.person, 2)).id, false, 'Pas mon oncle');

    await resolve(admin, (await disputeOf(decl)).id, false);

    expect(await db.query('select 1 from persons where id = any($1)', [placeholders])).toHaveLength(0);
    const cf = await db.query<{ relative_id: string }>('select relative_id from close_family where person_id = $1', [kid.person]);
    expect(cf.map((r) => r.relative_id)).toEqual([b.person]);
  });

  test('une fiche à compléter encore reliée ailleurs n’est pas supprimée', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const a = await member('Aghali');
    const b = await member('Moussa');
    const decl = await declare(a, b.person);
    const [{ placeholders }] = await db.query<{ placeholders: string[] }>(
      'select created_placeholders as placeholders from declarations where id = $1',
      [decl],
    );
    const other = await person('Autre');
    await parentOf(placeholders[0], other);
    await answer(b, (await requestOf(decl, b.person)).id, false);
    await resolve(admin, (await disputeOf(decl)).id, false);
    const left = await db.query<{ id: string }>('select id from persons where id = any($1)', [placeholders]);
    expect(left.map((r) => r.id)).toEqual([placeholders[0]]);
  });

  test('résoudre un conflit en confirmant déclenche l’étape 2', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, false, 'Pas mon frère');
    const dispute = await disputeOf(decl);
    expect(await db.query('select 1 from confirmation_requests where declaration_id = $1 and step = 2', [decl])).toHaveLength(0);

    await resolve(admin, dispute.id, true, 'Vérifié auprès des anciens');

    expect(await declarationStatus(decl)).toBe('confirmed');
    const links = await db.query<{ status: string }>('select status from relationships where declaration_id = $1', [decl]);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((l) => l.status === 'confirmed')).toBe(true);
    expect((await requestOf(decl, kid1.person, 2)).status).toBe('open');
    expect((await requestOf(decl, kid2.person, 2)).status).toBe('open');
    const pending = await db.as(kid1.user).query<{ declaration_id: string; step: number }>(
      'select declaration_id, step from my_pending_requests()',
    );
    expect(pending).toEqual([{ declaration_id: decl, step: 2 }]);
    const [d] = await db.query<{ status: string }>('select status from disputes where id = $1', [dispute.id]);
    expect(d.status).toBe('upheld');
    const notes = await db.query<{ payload: unknown }>(
      "select payload from notifications where recipient_person = $1 and kind = 'dispute_resolved'",
      [moussa.person],
    );
    expect(notes.map((n) => n.payload)).toEqual([{ dispute_id: dispute.id, declaration_id: decl, upheld: true }]);
  });

  test('conflit d’étape 2 confirmé : conflit clos, rien d’autre ne change', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, true);
    await answer(kid1, (await requestOf(decl, kid1.person, 2)).id, false, 'Pas mon oncle');
    const dispute = await disputeOf(decl);
    const before = await db.query('select count(*) from confirmation_requests where declaration_id = $1', [decl]);

    await resolve(admin, dispute.id, true);

    expect(await declarationStatus(decl)).toBe('confirmed');
    expect(await db.query('select count(*) from confirmation_requests where declaration_id = $1', [decl])).toEqual(before);
    expect((await requestOf(decl, kid2.person, 2)).status).toBe('open');
    const [d] = await db.query<{ status: string }>('select status from disputes where id = $1', [dispute.id]);
    expect(d.status).toBe('upheld');
  });

  test('conflit d’étape 2 rejeté : liens supprimés, famille proche recalculée, demandes closes', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, true);
    expect(await db.query('select 1 from close_family where person_id = $1 and relative_id = $2', [kid2.person, aghali.person])).toHaveLength(1);
    await answer(kid1, (await requestOf(decl, kid1.person, 2)).id, false, 'Pas mon oncle');
    const dispute = await disputeOf(decl);

    await resolve(admin, dispute.id, false);

    expect(await declarationStatus(decl)).toBe('rejected');
    expect(await db.query('select 1 from relationships where declaration_id = $1', [decl])).toHaveLength(0);
    expect(await db.query('select 1 from close_family where $1 in (person_id, relative_id)', [aghali.person])).toHaveLength(0);
    expect((await requestOf(decl, kid2.person, 2)).status).toBe('superseded');
    expect(await db.as(kid2.user).query('select * from my_pending_requests()')).toHaveLength(0);
    const digest = await db.query<{ read_at: string | null; payload: { items: unknown[] } }>(
      "select read_at, payload from notifications where recipient_person = $1 and kind = 'kin_digest'",
      [kid2.person],
    );
    expect(digest.every((n) => n.read_at !== null)).toBe(true);

    // une réponse tardive d'étape 2 sur la déclaration rejetée : sans effet
    const late = await requestOf(decl, kid2.person, 2);
    await db.query("update confirmation_requests set status = 'open' where id = $1", [late.id]);
    await answer(kid2, late.id, false, 'trop tard');
    expect(await db.query('select 1 from disputes where declaration_id = $1 and status = $2', [decl, 'open'])).toHaveLength(0);
    expect((await requestOf(decl, kid2.person, 2)).status).toBe('open');
  });
});

describe('comptes', () => {
  test('profil suspendu ne lit plus l’arbre et ne peut plus déclarer', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const m = await member('Suspendu');
    const other = await member('Autre');
    await db.as(admin.user).query('select admin_set_suspended($1, true)', [m.profile]);

    expect(await db.as(m.user).query('select * from persons')).toHaveLength(0);
    await expect(db.as(m.user).query('select get_tree_window($1)', [m.person])).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(declare(m, other.person)).rejects.toThrow(/KW_FORBIDDEN/);

    await db.as(admin.user).query('select admin_set_suspended($1, false)', [m.profile]);
    expect((await db.as(m.user).query('select * from persons')).length).toBeGreaterThan(0);

    // un profil en attente ne se suspend ni ne se réactive
    const pending = await register('Attente');
    await expect(db.as(admin.user).query('select admin_set_suspended($1, true)', [pending.profile])).rejects.toThrow(
      /KW_INVALID/,
    );
  });

  test('admin_set_role', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const m = await member('Promu');
    await db.as(admin.user).query('select admin_set_role($1, $2)', [m.profile, 'admin']);
    const [{ a }] = await db.as(m.user).query<{ a: boolean }>('select is_admin() as a');
    expect(a).toBe(true);
    await db.as(admin.user).query('select admin_set_role($1, $2)', [m.profile, 'member']);
    await expect(db.as(admin.user).query('select admin_set_role($1, $2)', [m.profile, 'root'])).rejects.toThrow(/KW_INVALID/);
    // un admin ne se retire pas lui-même ses droits
    await expect(db.as(admin.user).query('select admin_set_role($1, $2)', [admin.profile, 'member'])).rejects.toThrow(
      /KW_INVALID/,
    );
  });
});

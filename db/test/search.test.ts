import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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

type Name = { script: 'latin' | 'arabic' | 'tifinagh'; given_name: string; family_name?: string };

/** Compte + profil approuvé et sélectionné. */
async function member(given: string, sex: 'M' | 'F' = 'M', role: 'member' | 'admin' = 'member'): Promise<Member> {
  const user = await db.createUser(`+2279500${String(++phoneSeq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Membre' }]),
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
async function person(names: Name[], sex: 'M' | 'F' | null = 'M'): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>('insert into persons (sex) values ($1) returning id', [sex]);
  for (const n of names) {
    await db.query('insert into person_names (person_id, script, given_name, family_name) values ($1, $2, $3, $4)', [
      id,
      n.script,
      n.given_name,
      n.family_name ?? null,
    ]);
  }
  return id;
}

async function link(parent: string, child: string, status = 'confirmed') {
  await db.query("insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, $3)", [
    parent,
    child,
    status,
  ]);
}

async function search(m: Member, q: string) {
  return db.as(m.user).query<{ id: string; names: Name[] }>('select * from search_persons($1)', [q]);
}

describe('search_persons', () => {
  test('« Mousa » trouve « Moussa »', async () => {
    const reader = await member('Lecteur');
    const moussa = await person([{ script: 'latin', given_name: 'Moussa', family_name: 'Ag Ibrahim' }]);
    await person([{ script: 'latin', given_name: 'Zeinabou', family_name: 'Walet Hamma' }], 'F');

    const rows = await search(reader, 'Mousa');
    expect(rows.map((r) => r.id)).toContain(moussa);
    expect(rows[0].id).toBe(moussa);
    expect(rows[0].names[0].given_name).toBe('Moussa');
    expect((await search(reader, 'Zzyx')).map((r) => r.id)).not.toContain(moussa);
  });

  test('« موسى » trouve « مُوسَى »', async () => {
    const reader = await member('Lecteur');
    const moussa = await person([{ script: 'arabic', given_name: 'مُوسَى' }]);
    expect((await search(reader, 'موسى')).map((r) => r.id)).toContain(moussa);
  });

  test('les fiches renvoyées sont celles de person_card (champs masqués)', async () => {
    const reader = await member('Lecteur');
    const p = await person([{ script: 'latin', given_name: 'Assalek', family_name: 'Ag Rhissa' }]);
    await db.query("insert into person_private (person_id, phone) values ($1, '+22790000000')", [p]);
    const [row] = await db
      .as(reader.user)
      .query<{ id: string; phone: string | null }>('select id, phone from search_persons($1)', ['Assalek Ag Rhissa']);
    expect(row).toEqual({ id: p, phone: null });
  });

  test('réservé à un profil actif', async () => {
    const user = await db.createUser('+22795999999');
    await expect(db.as(user).query("select * from search_persons('Moussa')")).rejects.toThrow(/KW_FORBIDDEN/);
  });
});

describe('find_similar_persons', () => {
  test('find_similar_persons classe plus haut la fiche qui partage un parent', async () => {
    const reader = await member('Lecteur');
    const father = await person([{ script: 'latin', given_name: 'Intalla' }]);
    const stranger = await person([{ script: 'latin', given_name: 'Alhassane', family_name: 'Ag Ghali' }]);
    const brother = await person([{ script: 'latin', given_name: 'Alhassane', family_name: 'Ag Ghali' }]);
    const woman = await person([{ script: 'latin', given_name: 'Alhassane', family_name: 'Ag Ghali' }], 'F');
    await link(father, brother);

    const rows = await db
      .as(reader.user)
      .query<{ person: { id: string }; score: number }>('select * from find_similar_persons($1::jsonb, $2, $3)', [
        JSON.stringify([{ script: 'latin', given_name: 'Alhasane', family_name: 'Ag Ghali' }]),
        'M',
        [father],
      ]);
    const ids = rows.map((r) => r.person.id);
    expect(ids[0]).toBe(brother);
    expect(ids).toContain(stranger);
    expect(ids).not.toContain(woman);
    expect(rows[0].score - rows[1].score).toBeCloseTo(0.3, 5);
    expect(rows.length).toBeLessThanOrEqual(10);
  });
});

describe('merge_persons', () => {
  async function adminMerge(admin: Member, keep: string, drop: string) {
    return db.as(admin.user).query('select merge_persons($1, $2)', [keep, drop]);
  }

  test('merge_persons fusionne les liens sans doublon et garde confirmed', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const father = await person([{ script: 'latin', given_name: 'Intalla' }]);
    const keep = await person([{ script: 'latin', given_name: 'Ghali', family_name: 'Ag Intalla' }]);
    const drop = await person([
      { script: 'latin', given_name: 'Ghali', family_name: 'Ag  Intalla' },
      { script: 'arabic', given_name: 'غالي' },
    ]);
    const child = await person([{ script: 'latin', given_name: 'Petit' }]);
    await link(father, keep, 'declared');
    await link(father, drop, 'confirmed');
    await link(drop, child, 'confirmed');

    await adminMerge(admin, keep, drop);

    const links = await db.query<{ from_person: string; to_person: string; status: string }>(
      'select from_person, to_person, status from relationships where $1 in (from_person, to_person) order by status, from_person',
      [keep],
    );
    expect(links).toEqual(
      expect.arrayContaining([
        { from_person: father, to_person: keep, status: 'confirmed' },
        { from_person: keep, to_person: child, status: 'confirmed' },
      ]),
    );
    expect(links).toHaveLength(2);
    expect(await db.query('select 1 from persons where id = $1', [drop])).toHaveLength(0);
    // noms : le doublon latin (même nom normalisé) n'est pas recopié, le nom arabe l'est
    const names = await db.query<{ script: string }>('select script from person_names where person_id = $1 order by script', [
      keep,
    ]);
    expect(names.map((n) => n.script)).toEqual(['arabic', 'latin']);
    // famille proche recalculée sur la fiche conservée
    const cf = await db.query<{ relative_id: string; kind: string }>(
      'select relative_id, kind from close_family where person_id = $1 order by kind',
      [child],
    );
    expect(cf).toEqual([
      { relative_id: father, kind: 'grandparent' },
      { relative_id: keep, kind: 'parent' },
    ]);
    expect(await db.query('select 1 from close_family where $1 in (person_id, relative_id)', [drop])).toHaveLength(0);
    const audit = await db.query<{ row_id: string }>(
      "select row_id from audit_log where table_name = 'persons' and action = 'merge' and after ->> 'dropped' = $1",
      [drop],
    );
    expect(audit).toEqual([{ row_id: keep }]);
  });

  test('merge_persons refuse la fusion qui crée un cycle', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const keep = await person([{ script: 'latin', given_name: 'Keep' }]);
    const middle = await person([{ script: 'latin', given_name: 'Middle' }]);
    const drop = await person([{ script: 'latin', given_name: 'Drop' }]);
    await link(drop, middle);
    await link(middle, keep);

    await expect(adminMerge(admin, keep, drop)).rejects.toThrow(/KW_CYCLE/);
    expect(await db.query('select 1 from persons where id = $1', [drop])).toHaveLength(1);
    expect(await db.query('select 1 from relationships where from_person = $1', [drop])).toHaveLength(1);

    // lien direct entre les deux fiches : cycle aussi
    await expect(adminMerge(admin, middle, keep)).rejects.toThrow(/KW_CYCLE/);
  });

  test('merge_persons refuse un second père', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const f1 = await person([{ script: 'latin', given_name: 'Pere1' }]);
    const f2 = await person([{ script: 'latin', given_name: 'Pere2' }]);
    const keep = await person([{ script: 'latin', given_name: 'Keep' }]);
    const drop = await person([{ script: 'latin', given_name: 'Drop' }]);
    await link(f1, keep);
    await link(f2, drop, 'declared');
    await expect(adminMerge(admin, keep, drop)).rejects.toThrow(/KW_PARENT_EXISTS/);
  });

  test('merge_persons : une fiche qui a un profil (même en attente) ne reçoit pas de gardien', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const guardian = await member('Gardien');
    const adult = await member('Adulte');
    await db.query("update profiles set status = 'pending' where person_id = $1", [adult.person]);
    const ward = await person([{ script: 'latin', given_name: 'Adulte', family_name: 'Ag Membre' }]);
    await db.query('update persons set guardian_person_id = $2 where id = $1', [ward, guardian.person]);

    await adminMerge(admin, adult.person, ward);

    const [{ g }] = await db.query<{ g: string | null }>('select guardian_person_id as g from persons where id = $1', [
      adult.person,
    ]);
    expect(g).toBeNull();
  });

  test('merge_persons : admin seulement, ni deux comptes, ni la même fiche', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const a = await member('Compte1');
    const b = await member('Compte2');
    const p = await person([{ script: 'latin', given_name: 'Fiche' }]);
    await expect(db.as(a.user).query('select merge_persons($1, $2)', [p, b.person])).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(adminMerge(admin, a.person, b.person)).rejects.toThrow(/KW_INVALID/);
    await expect(adminMerge(admin, p, p)).rejects.toThrow(/KW_INVALID/);
    const woman = await person([{ script: 'latin', given_name: 'Femme' }], 'F');
    await expect(adminMerge(admin, p, woman)).rejects.toThrow(/KW_INVALID/);
  });
});

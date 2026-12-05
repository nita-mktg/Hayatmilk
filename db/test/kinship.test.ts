import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationLabel, type Relation as LabelRelation } from '../../src/lib/relations/labels';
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
  const user = await db.createUser(`+2279300${String(++phoneSeq).padStart(4, '0')}`);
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

async function person(sex: 'M' | 'F' | null = 'M'): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>('insert into persons (sex) values ($1) returning id', [sex]);
  return id;
}

type Status = 'declared' | 'confirmed' | 'disputed' | 'rejected';

async function parentOf(parent: string, child: string, status: Status = 'confirmed', declaration: string | null = null) {
  const [{ id }] = await db.query<{ id: string }>(
    `insert into relationships (kind, from_person, to_person, status, declaration_id)
     values ('parent_of', $1, $2, $3, $4) returning id`,
    [parent, child, status, declaration],
  );
  return id;
}

async function spouses(a: string, b: string, status: Status = 'confirmed') {
  const [from, to] = a < b ? [a, b] : [b, a];
  await db.query("insert into relationships (kind, from_person, to_person, status) values ('spouse_of', $1, $2, $3)", [
    from,
    to,
    status,
  ]);
}

async function closeFamily(p: string) {
  const rows = await db.query<{ relative_id: string; kind: string }>(
    'select relative_id, kind from close_family where person_id = $1',
    [p],
  );
  return Object.fromEntries(rows.map((r) => [r.relative_id, r.kind]));
}

interface Relation {
  kind: string;
  up: number;
  down: number;
  half: boolean;
  ancestors: string[];
  via_a: string | null;
  via_b: string | null;
  spouse_side: 'a' | 'b' | null;
  a_parent: string | null;
  a_parent_sex: string | null;
  b_parent: string | null;
  via_a_sex: string | null;
  via_b_sex: string | null;
  b_parent_sex: string | null;
}

async function relation(m: Member, a: string, b: string): Promise<Relation> {
  const [{ r }] = await db.as(m.user).query<{ r: Relation }>('select relation_between($1, $2) as r', [a, b]);
  return r;
}

/** Couple + enfants confirmés. */
async function family(children: number) {
  const father = await person('M');
  const mother = await person('F');
  await spouses(father, mother);
  const kids: string[] = [];
  for (let i = 0; i < children; i++) {
    const k = await person(i % 2 === 0 ? 'M' : 'F');
    await parentOf(father, k);
    await parentOf(mother, k);
    kids.push(k);
  }
  return { father, mother, kids };
}

describe('famille proche', () => {
  test('famille proche : cousin germain inclus, cousin au 2e degré exclu', async () => {
    // arrière-grand-père GG -> grands-pères G1, G3 ; G1 -> P (père de A), U (oncle) ; U -> C ; G3 -> X -> Y
    const gg = await person();
    const g1 = await person();
    const g3 = await person();
    await parentOf(gg, g1);
    await parentOf(gg, g3);
    const p = await person();
    const u = await person();
    await parentOf(g1, p);
    await parentOf(g1, u);
    const a = await person();
    const sib = await person('F');
    const mother = await person('F');
    await spouses(p, mother);
    await parentOf(p, a);
    await parentOf(p, sib);
    await parentOf(mother, a);
    const c = await person('F');
    await parentOf(u, c);
    const x = await person();
    const y = await person();
    await parentOf(g3, x);
    await parentOf(x, y);
    const nephew = await person();
    await parentOf(sib, nephew);
    const child = await person();
    const grandchild = await person();
    await parentOf(a, child);
    await parentOf(child, grandchild);

    const cf = await closeFamily(a);
    expect(cf).toEqual({
      [p]: 'parent',
      [mother]: 'parent',
      [sib]: 'sibling',
      [g1]: 'grandparent',
      [u]: 'uncle_aunt',
      [c]: 'cousin',
      [nephew]: 'nephew_niece',
      [child]: 'child',
      [grandchild]: 'grandchild',
    });
    expect(cf[y]).toBeUndefined();
    expect(cf[gg]).toBeUndefined();
    expect(cf[g3]).toBeUndefined();

    // symétrie
    expect((await closeFamily(c))[a]).toBe('cousin');
    expect((await closeFamily(u))[a]).toBe('nephew_niece');
    expect((await closeFamily(g1))[a]).toBe('grandchild');
    expect((await closeFamily(p))[mother]).toBe('spouse');
    expect((await closeFamily(mother))[p]).toBe('spouse');
    expect((await closeFamily(nephew))[a]).toBe('uncle_aunt');
    expect((await closeFamily(grandchild))[a]).toBe('grandparent');
  });

  test('famille proche : un conjoint qui est aussi cousin reste « spouse »', async () => {
    const g = await family(2);
    const [b1, s1] = g.kids;
    const k1 = await person('M');
    const k2 = await person('F');
    await parentOf(b1, k1);
    await parentOf(s1, k2);
    await spouses(k1, k2);
    expect((await closeFamily(k1))[k2]).toBe('spouse');
    expect((await closeFamily(k2))[k1]).toBe('spouse');
  });

  test('famille proche ignore les liens declared', async () => {
    const p = await person();
    const c = await person();
    await parentOf(p, c, 'declared');
    expect(await closeFamily(c)).toEqual({});
    expect(await closeFamily(p)).toEqual({});
  });

  test('famille proche recalculée quand un lien est confirmé puis rejeté', async () => {
    const g = await person();
    const p = await person();
    const u = await person();
    await parentOf(g, p);
    await parentOf(g, u);
    const a = await person();
    const link = await parentOf(p, a, 'declared');
    expect(await closeFamily(a)).toEqual({});

    await db.query("update relationships set status = 'confirmed' where id = $1", [link]);
    expect(await closeFamily(a)).toEqual({ [p]: 'parent', [g]: 'grandparent', [u]: 'uncle_aunt' });
    expect((await closeFamily(u))[a]).toBe('nephew_niece');

    await db.query("update relationships set status = 'rejected' where id = $1", [link]);
    expect(await closeFamily(a)).toEqual({});
    expect((await closeFamily(u))[a]).toBeUndefined();
    expect((await closeFamily(g))[a]).toBeUndefined();
    expect(await closeFamily(u)).toEqual({ [g]: 'parent', [p]: 'sibling' });
  });

  test('famille proche recalculée à la suppression et sur une mise à jour multi-lignes', async () => {
    const g = await person();
    const p = await person();
    const a = await person();
    const l1 = await parentOf(g, p, 'declared');
    const l2 = await parentOf(p, a, 'declared');
    await db.query("update relationships set status = 'confirmed' where id = any($1)", [[l1, l2]]);
    expect(await closeFamily(a)).toEqual({ [p]: 'parent', [g]: 'grandparent' });

    await db.query('delete from relationships where id = $1', [l1]);
    expect(await closeFamily(a)).toEqual({ [p]: 'parent' });
    expect(await closeFamily(g)).toEqual({});
  });

  test('famille proche : deux confirmations concurrentes de liens voisins', async () => {
    const gp = await person();
    const p = await person();
    const a = await person();
    const l1 = await parentOf(gp, p, 'declared');
    const l2 = await parentOf(p, a, 'declared');
    const c1 = await db.connect();
    const c2 = await db.connect();
    try {
      await c1.query('begin');
      await c2.query('begin');
      await c1.query("update relationships set status = 'confirmed' where id = $1", [l1]);
      // T2 ne voit pas encore le lien de T1 : sans sérialisation, (a, gp) ne serait jamais écrit
      const second = c2.query("update relationships set status = 'confirmed' where id = $1", [l2]);
      await new Promise((r) => setTimeout(r, 200));
      await c1.query('commit');
      await second;
      await c2.query('commit');
    } finally {
      await c1.query('rollback').catch(() => {});
      await c2.query('rollback').catch(() => {});
      c1.release();
      c2.release();
    }
    expect(await closeFamily(a)).toEqual({ [p]: 'parent', [gp]: 'grandparent' });
    expect(await closeFamily(gp)).toEqual({ [p]: 'child', [a]: 'grandchild' });
  });

  test('close_family et les fonctions internes ne sont pas accessibles au client', async () => {
    const m = await member('Interne');
    await expect(db.as(m.user).query('select * from close_family')).rejects.toThrow(/permission denied/);
    await expect(db.as(m.user).query('select refresh_close_family($1)', [[m.person]])).rejects.toThrow(
      /permission denied/,
    );
    await expect(db.as(m.user).query('select affected_persons($1, $1)', [m.person])).rejects.toThrow(
      /permission denied/,
    );
  });

  test('affected_persons : 4 sauts au plus, sans orientation', async () => {
    const chain: string[] = [];
    for (let i = 0; i < 7; i++) chain.push(await person());
    for (let i = 0; i < 6; i++) await parentOf(chain[i], chain[i + 1]);
    const [{ ids }] = await db.query<{ ids: string[] }>('select affected_persons($1, $2) as ids', [chain[0], chain[1]]);
    expect(new Set(ids)).toEqual(new Set(chain.slice(0, 6)));
  });
});

describe('relation_between', () => {
  test('relation_between : oncle', async () => {
    const m = await member('Oncle');
    const g = await family(2);
    const [father, aunt] = g.kids; // père de A et sa sœur
    const uncle = await person('M');
    await parentOf(g.father, uncle);
    await parentOf(g.mother, uncle);
    const a = await person('M');
    await parentOf(father, a);

    // « B est l'oncle de A » : A monte de 2, l'ancêtre descend de 1 vers B
    const r = await relation(m, a, uncle);
    expect(r).toMatchObject({ kind: 'blood', up: 2, down: 1, half: false, via_a: father, via_b: uncle });
    expect(r.a_parent).toBe(father);
    expect(r.a_parent_sex).toBe('M');
    expect(r.via_a_sex).toBe('M');
    expect(r.via_b_sex).toBe('M');
    expect(new Set(r.ancestors)).toEqual(new Set([g.father, g.mother]));

    // sens inverse : « A est le neveu de B »
    const inv = await relation(m, uncle, a);
    expect(inv).toMatchObject({ kind: 'blood', up: 1, down: 2, via_a: uncle, via_b: father, b_parent: father });

    expect(await relation(m, a, aunt)).toMatchObject({ kind: 'blood', up: 2, down: 1, via_b: aunt, via_b_sex: 'F' });
  });

  test('relation_between : père, petit-fils, cousins', async () => {
    const m = await member('Lignee');
    const g = await family(2);
    const [b1, s1] = g.kids;
    const c1 = await person();
    const c2 = await person('F');
    await parentOf(b1, c1);
    await parentOf(s1, c2);
    expect(await relation(m, c1, b1)).toMatchObject({ kind: 'blood', up: 1, down: 0, via_a: c1, via_b: null });
    expect(await relation(m, g.father, c1)).toMatchObject({ kind: 'blood', up: 0, down: 2, via_a: null, via_b: b1 });
    expect(await relation(m, c1, c2)).toMatchObject({
      kind: 'blood',
      up: 2,
      down: 2,
      a_parent: b1,
      a_parent_sex: 'M',
      b_parent: s1,
      b_parent_sex: 'F',
    });
    // de bout en bout : la fille de la tante paternelle
    const cousin = (await relation(m, c1, c2)) as unknown as LabelRelation;
    expect(relationLabel(cousin, { lang: 'ar', bSex: 'F' })).toBe('بنت عمة');
    expect(relationLabel(cousin, { lang: 'fr', bSex: 'F' })).toBe('cousine germaine');
    expect(await relation(m, c1, c1)).toMatchObject({ kind: 'self', up: 0, down: 0 });
  });

  test('relation_between : demi-frère', async () => {
    const m = await member('Demi');
    const f = await person('M');
    const w1 = await person('F');
    const w2 = await person('F');
    await spouses(f, w1);
    await spouses(f, w2);
    const a = await person('M');
    const full = await person('M');
    const b = await person('M');
    await parentOf(f, a);
    await parentOf(w1, a);
    await parentOf(f, full);
    await parentOf(w1, full);
    await parentOf(f, b);
    await parentOf(w2, b);

    const r = await relation(m, a, b);
    expect(r).toMatchObject({ kind: 'blood', up: 1, down: 1, half: true, ancestors: [f], via_a: a, via_b: b });
    expect(await relation(m, a, full)).toMatchObject({ kind: 'blood', up: 1, down: 1, half: false });
  });

  test('relation_between : conjoints', async () => {
    const m = await member('Conjoints');
    const h = await person('M');
    const w = await person('F');
    await spouses(h, w);
    expect(await relation(m, h, w)).toMatchObject({ kind: 'spouse', up: 0, down: 0, spouse_side: null });
  });

  test('relation_between : beau-frère (in_law)', async () => {
    const m = await member('BeauFrere');
    const g = await family(2);
    const [a, sister] = g.kids;
    const husband = await person('M');
    await spouses(sister, husband);

    // B (mari de la sœur) est le « conjoint de votre sœur » : saut conjugal du côté de B
    expect(await relation(m, a, husband)).toMatchObject({
      kind: 'in_law',
      up: 1,
      down: 1,
      spouse_side: 'b',
    });
    // A est le « frère de votre conjoint » pour le mari : saut conjugal du côté de A
    expect(await relation(m, husband, a)).toMatchObject({ kind: 'in_law', up: 1, down: 1, spouse_side: 'a' });
    // le beau-père
    expect(await relation(m, husband, g.father)).toMatchObject({ kind: 'in_law', up: 1, down: 0, spouse_side: 'a' });
  });

  test('relation_between : liens non confirmés ignorés, sans lien → none', async () => {
    const m = await member('Aucun');
    const p = await person();
    const c = await person();
    await parentOf(p, c, 'declared');
    expect(await relation(m, p, c)).toMatchObject({ kind: 'none', ancestors: [], via_a: null });
  });

  test('relation_between : au-delà de 8 générations → none', async () => {
    const m = await member('Profond');
    const chain: string[] = [];
    for (let i = 0; i < 10; i++) chain.push(await person());
    for (let i = 0; i < 9; i++) await parentOf(chain[i], chain[i + 1]);
    expect(await relation(m, chain[9], chain[1])).toMatchObject({ kind: 'blood', up: 8, down: 0 });
    expect(await relation(m, chain[9], chain[0])).toMatchObject({ kind: 'none' });
    expect(await relation(m, chain[0], chain[9])).toMatchObject({ kind: 'none' });
  });

  test('relation_between : réservé à un profil approuvé', async () => {
    const p = await person();
    const user = await db.createUser('+22793999999');
    await expect(db.as(user).query('select relation_between($1, $1)', [p])).rejects.toThrow('KW_FORBIDDEN');
    await expect(db.as(null).query('select relation_between($1, $1)', [p])).rejects.toThrow(/permission denied/);
  });
});

describe('get_tree_window', () => {
  interface Window {
    persons: { id: string; sex: string | null; names: unknown[]; is_deceased: boolean; is_placeholder: boolean }[];
    links: { id: string; kind: string; from_person: string; to_person: string; status: string }[];
  }

  async function window(m: Member, center: string, up?: number, down?: number) {
    const sql =
      up === undefined ? 'select get_tree_window($1) as w' : 'select get_tree_window($1, $2, $3) as w';
    const params = up === undefined ? [center] : [center, up, down];
    const [{ w }] = await db.as(m.user).query<{ w: Window }>(sql, params);
    return w;
  }

  test('fenêtre : ancêtres, descendants, frères/sœurs et conjoints de la ligne directe', async () => {
    const m = await member('Centre');
    const ggf = await person();
    const gf = await person();
    const gm = await person('F');
    await parentOf(ggf, gf);
    const f = await person();
    const aunt = await person('F');
    await parentOf(gf, f);
    await parentOf(gm, f);
    await parentOf(gf, aunt);
    const auntChild = await person();
    await parentOf(aunt, auntChild);
    await parentOf(f, m.person);
    const wife = await person('F');
    await spouses(m.person, wife);
    const son = await person();
    await parentOf(m.person, son);
    const grandson = await person();
    await parentOf(son, grandson);
    const ggson = await person();
    await parentOf(grandson, ggson);
    await db.query(
      "insert into person_names (person_id, script, given_name, family_name) values ($1, 'arabic', 'محمد', null)",
      [son],
    );

    const w = await window(m, m.person);
    const ids = new Set(w.persons.map((p) => p.id));
    expect(ids).toEqual(new Set([gf, gm, f, aunt, m.person, wife, son, grandson]));
    expect(ids.has(ggf)).toBe(false);
    expect(ids.has(auntChild)).toBe(false);
    expect(ids.has(ggson)).toBe(false);

    const sonCard = w.persons.find((p) => p.id === son)!;
    expect(sonCard).toEqual({
      id: son,
      sex: 'M',
      names: [{ script: 'arabic', given_name: 'محمد', family_name: null }],
      is_deceased: false,
      is_placeholder: false,
      photo_path: null,
      birth_year: null,
      phone: null,
      birth_date: null,
      city: null,
      country: null,
      // le centre est le parent : photos (« close ») visibles, aucune encore
      extra_photos: [],
    });
    // tous les liens entre personnes de la fenêtre, et seulement eux
    for (const l of w.links) {
      expect(ids.has(l.from_person) && ids.has(l.to_person)).toBe(true);
    }
    expect(w.links).toHaveLength(7);
    expect(w.links[0]).toEqual({
      id: expect.any(String),
      kind: expect.any(String),
      from_person: expect.any(String),
      to_person: expect.any(String),
      status: 'confirmed',
    });

    const narrow = await window(m, m.person, 0, 1);
    expect(new Set(narrow.persons.map((p) => p.id))).toEqual(new Set([m.person, wife, son]));
  });

  test('get_tree_window ne renvoie pas les liens declared d’autrui', async () => {
    const viewer = await member('Lecteur');
    const declarer = await member('Declarant');
    const admin = await member('Admin', 'M', 'admin');
    const placeholder = await person(null);
    const [{ id: decl }] = await db.query<{ id: string }>(
      "insert into declarations (declarer_person, target_person, relation_code) values ($1, $2, 'father') returning id",
      [declarer.person, placeholder],
    );
    // le lecteur et le déclarant sont frères (lien confirmé avec un père commun)
    const f = await person();
    await parentOf(f, viewer.person);
    await parentOf(f, declarer.person);
    // lien déclaré par le déclarant entre une fiche et lui-même
    const declared = await parentOf(placeholder, declarer.person, 'declared', decl);
    const rejected = await parentOf(await person('F'), declarer.person, 'rejected', decl);

    const seenByViewer = await window(viewer, viewer.person);
    const viewerLinks = seenByViewer.links.map((l) => l.id);
    expect(viewerLinks).not.toContain(declared);
    expect(viewerLinks).not.toContain(rejected);
    expect(seenByViewer.persons.map((p) => p.id)).toContain(declarer.person);
    expect(seenByViewer.persons.map((p) => p.id)).not.toContain(placeholder);

    const seenByDeclarer = await window(declarer, declarer.person);
    expect(seenByDeclarer.links.map((l) => l.id)).toEqual(expect.arrayContaining([declared, rejected]));
    expect(seenByDeclarer.persons.map((p) => p.id)).toContain(placeholder);

    // l'admin voit le rejeté mais pas le déclaré
    const seenByAdmin = await window(admin, declarer.person);
    expect(seenByAdmin.links.map((l) => l.id)).toContain(rejected);
    expect(seenByAdmin.links.map((l) => l.id)).not.toContain(declared);
  });

  test('get_tree_window : réservé à un profil approuvé, bornes contrôlées', async () => {
    const p = await person();
    const user = await db.createUser('+22793999998');
    await expect(db.as(user).query('select get_tree_window($1)', [p])).rejects.toThrow('KW_FORBIDDEN');
    const m = await member('Bornes');
    await expect(db.as(m.user).query('select get_tree_window($1, 9, 2)', [p])).rejects.toThrow('KW_INVALID');
    await expect(db.as(m.user).query('select get_tree_window($1, -1, 2)', [p])).rejects.toThrow('KW_INVALID');
  });
});

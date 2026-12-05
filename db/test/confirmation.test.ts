import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type pg from 'pg';
import { relationToPaths, type RelationCode, type RelationOptions } from '../../src/lib/relations/catalog';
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
  const user = await db.createUser(`+2279400${String(++phoneSeq).padStart(4, '0')}`);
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
async function person(sex: 'M' | 'F' | null = 'M', guardian: string | null = null): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    'insert into persons (sex, guardian_person_id) values ($1, $2) returning id',
    [sex, guardian],
  );
  return id;
}

async function parentOf(parent: string, child: string) {
  await db.query(
    "insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, 'confirmed')",
    [parent, child],
  );
}

function declare(m: Member, target: string, code: RelationCode = 'brother', opts: RelationOptions = {}) {
  return db
    .as(m.user)
    .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
      m.person,
      target,
      code,
      JSON.stringify(relationToPaths(code, { targetId: target, ...opts })),
    ])
    .then((rows) => rows[0].id);
}

interface Request {
  id: string;
  recipient_person: string;
  step: number;
  status: string;
  subject_person: string | null;
}

async function requests(decl: string, step?: number) {
  return db.query<Request>(
    `select id, recipient_person, step, status, subject_person from confirmation_requests
      where declaration_id = $1 and ($2::int is null or step = $2) order by recipient_person`,
    [decl, step ?? null],
  );
}

async function requestOf(decl: string, recipient: string, step = 1) {
  const [r] = await db.query<Request>(
    'select id, recipient_person, step, status, subject_person from confirmation_requests where declaration_id = $1 and recipient_person = $2 and step = $3',
    [decl, recipient, step],
  );
  return r;
}

function answer(m: Member, request: string, accept: boolean, reason: string | null = null) {
  return db.as(m.user).query('select answer_request($1, $2, $3)', [request, accept, reason]);
}

interface Notification {
  id: string;
  kind: string;
  payload: { items?: { request_id: string; person_id: string; relation: string }[]; [k: string]: unknown };
  read_at: string | null;
}

async function notifications(p: string, kind?: string) {
  return db.query<Notification>(
    'select id, kind, payload, read_at from notifications where recipient_person = $1 and ($2::text is null or kind = $2) order by created_at, id',
    [p, kind ?? null],
  );
}

async function declarationStatus(decl: string) {
  const [{ status }] = await db.query<{ status: string }>('select status from declarations where id = $1', [decl]);
  return status;
}

async function linkStatuses(decl: string) {
  const rows = await db.query<{ status: string; confirmed_at: string | null }>(
    'select status, confirmed_at from relationships where declaration_id = $1',
    [decl],
  );
  return rows;
}

/** Moussa (membre) avec deux parents confirmés et deux enfants membres. */
async function moussaFamily() {
  const moussa = await member('Moussa');
  const father = await person('M');
  const mother = await person('F');
  await parentOf(father, moussa.person);
  await parentOf(mother, moussa.person);
  const kid1 = await member('Ibrahim');
  const kid2 = await member('Fatima', 'F');
  await parentOf(moussa.person, kid1.person);
  await parentOf(moussa.person, kid2.person);
  return { moussa, father, mother, kid1, kid2 };
}

/** Exécute answer_request sur une connexion dédiée, dans une transaction laissée ouverte. */
async function beginAnswer(c: pg.PoolClient, m: Member, request: string, accept: boolean) {
  await c.query('begin');
  await c.query('set local role authenticated');
  await c.query('select set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ sub: m.user })]);
  return c.query('select answer_request($1, $2, null)', [request, accept]);
}

describe('answer_request', () => {
  test('Moussa confirme : liens confirmés et neveux sollicités en étape 2', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    const req = await requestOf(decl, moussa.person);

    await answer(moussa, req.id, true);

    expect(await declarationStatus(decl)).toBe('confirmed');
    const links = await linkStatuses(decl);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((l) => l.status === 'confirmed' && l.confirmed_at !== null)).toBe(true);
    expect((await requestOf(decl, moussa.person)).status).toBe('confirmed');

    const step2 = await requests(decl, 2);
    expect(step2.map((r) => r.recipient_person).sort()).toEqual([kid1.person, kid2.person].sort());
    expect(step2.every((r) => r.status === 'open' && r.subject_person === aghali.person)).toBe(true);

    for (const kid of [kid1, kid2]) {
      const digests = await notifications(kid.person, 'kin_digest');
      expect(digests).toHaveLength(1);
      const r = step2.find((x) => x.recipient_person === kid.person)!;
      expect(digests[0].payload.items).toEqual([{ request_id: r.id, person_id: aghali.person, relation: 'uncle_aunt' }]);
    }
    // le déclarant et la personne qui confirme ne sont pas sollicités
    expect(await notifications(aghali.person, 'kin_digest')).toHaveLength(0);
    expect(await notifications(moussa.person, 'kin_digest')).toHaveLength(0);
    // la notification de la demande traitée est lue
    const [n] = await notifications(moussa.person, 'confirmation_request');
    expect(n.read_at).not.toBeNull();
  });

  test('rien n’est envoyé aux neveux avant la confirmation de Moussa', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);

    expect(await requests(decl, 2)).toHaveLength(0);
    for (const kid of [kid1, kid2]) {
      expect(await notifications(kid.person)).toHaveLength(0);
    }
    expect(await declarationStatus(decl)).toBe('pending');
  });

  test('les demandes d’étape 2 d’un même destinataire sont regroupées dans une seule notification', async () => {
    const { moussa, kid1 } = await moussaFamily();
    const aghali = await member('Aghali');
    const bilal = await member('Bilal');
    const d1 = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(d1, moussa.person)).id, true);
    const d2 = await declare(bilal, moussa.person);
    await answer(moussa, (await requestOf(d2, moussa.person)).id, true);

    const digests = await notifications(kid1.person, 'kin_digest');
    expect(digests).toHaveLength(1);
    expect(digests[0].payload.items?.map((i) => i.person_id)).toEqual([aghali.person, bilal.person]);
    expect(digests[0].payload.items?.map((i) => i.request_id)).toEqual([
      (await requestOf(d1, kid1.person, 2)).id,
      (await requestOf(d2, kid1.person, 2)).id,
    ]);

    // une fois lue, la notification suivante repart d'une nouvelle ligne
    await db.query('update notifications set read_at = now() where id = $1', [digests[0].id]);
    const chaka = await member('Chaka');
    const d3 = await declare(chaka, moussa.person);
    await answer(moussa, (await requestOf(d3, moussa.person)).id, true);
    const after = await notifications(kid1.person, 'kin_digest');
    expect(after).toHaveLength(2);
    expect(after[1].payload.items?.map((i) => i.person_id)).toEqual([chaka.person]);
  });

  test('les parents éloignés (cousins au 2e degré) ne sont pas sollicités', async () => {
    // GGF -> GF -> F -> Moussa ; GF -> U -> C (cousin germain) ; GGF -> GF2 -> P2 -> SC (cousin au 2e degré)
    const ggf = await person('M');
    const gf = await person('M');
    const gf2 = await person('M');
    await parentOf(ggf, gf);
    await parentOf(ggf, gf2);
    const f = await person('M');
    const m = await person('F');
    const u = await person('M');
    await parentOf(gf, f);
    await parentOf(gf, u);
    const moussa = await member('Moussa');
    await parentOf(f, moussa.person);
    await parentOf(m, moussa.person);
    const cousin = await member('Cousin');
    await parentOf(u, cousin.person);
    const p2 = await person('M');
    await parentOf(gf2, p2);
    const second = await member('Second');
    await parentOf(p2, second.person);

    const aghali = await member('Aghali');
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, true);

    expect((await requests(decl, 2)).map((r) => r.recipient_person)).toEqual([cousin.person]);
    expect(await notifications(second.person)).toHaveLength(0);
  });

  test('refus étape 1 : liens disputed, conflit ouvert, déclarant prévenu', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    const req = await requestOf(decl, moussa.person);

    await answer(moussa, req.id, false, 'Je ne le connais pas');

    expect(await declarationStatus(decl)).toBe('disputed');
    const links = await linkStatuses(decl);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((l) => l.status === 'disputed')).toBe(true);
    expect((await requestOf(decl, moussa.person)).status).toBe('refused');
    const disputes = await db.query<{ opened_by: string; reason: string; status: string }>(
      'select opened_by, reason, status from disputes where declaration_id = $1',
      [decl],
    );
    expect(disputes).toEqual([{ opened_by: moussa.person, reason: 'Je ne le connais pas', status: 'open' }]);
    const notes = await notifications(aghali.person, 'declaration_disputed');
    expect(notes.map((n) => n.payload)).toEqual([{ declaration_id: decl }]);
    expect(await requests(decl, 2)).toHaveLength(0);
    expect(await notifications(kid1.person)).toHaveLength(0);
  });

  test('double réponse : une seule confirmation et un seul lot de notifications', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1, kid2 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    const req = await requestOf(decl, moussa.person);

    const c1 = await db.connect();
    const c2 = await db.connect();
    try {
      await beginAnswer(c1, moussa, req.id, true);
      const second = beginAnswer(c2, moussa, req.id, true);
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

    expect(await requests(decl, 2)).toHaveLength(2);
    for (const kid of [kid1, kid2]) {
      const digests = await notifications(kid.person, 'kin_digest');
      expect(digests).toHaveLength(1);
      expect(digests[0].payload.items).toHaveLength(1);
    }
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int n from audit_log where table_name = 'declarations' and row_id = $1 and after ->> 'status' = 'confirmed' and before ->> 'status' = 'pending'",
      [decl],
    );
    expect(n).toBe(1);
  });

  test('premier confirmateur éligible qui répond l’emporte, les autres demandes sont superseded', async () => {
    // cible sans profil ni gardien : la famille proche du déclarant est sollicitée
    const aghali = await member('Aghali');
    const father = await person('M');
    await parentOf(father, aghali.person);
    const sis1 = await member('Soeur1', 'F');
    const sis2 = await member('Soeur2', 'F');
    await parentOf(father, sis1.person);
    await parentOf(father, sis2.person);
    const target = await person('F');
    const decl = await declare(aghali, target, 'daughter');
    const r1 = await requestOf(decl, sis1.person);
    const r2 = await requestOf(decl, sis2.person);
    expect(r1.status).toBe('open');
    expect(r2.status).toBe('open');

    const c1 = await db.connect();
    const c2 = await db.connect();
    try {
      await beginAnswer(c1, sis1, r1.id, true);
      const second = beginAnswer(c2, sis2, r2.id, false);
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

    expect(await declarationStatus(decl)).toBe('confirmed');
    expect((await requestOf(decl, sis1.person)).status).toBe('confirmed');
    expect((await requestOf(decl, sis2.person)).status).toBe('superseded');
    expect(await db.query('select 1 from disputes where declaration_id = $1', [decl])).toHaveLength(0);
    const [n2] = await notifications(sis2.person, 'confirmation_request');
    expect(n2.read_at).not.toBeNull();
  });

  test('répondre à la demande de quelqu’un d’autre refusé', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    const req = await requestOf(decl, moussa.person);

    await expect(answer(kid1, req.id, true)).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(answer(aghali, req.id, true)).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(db.as(null).query('select answer_request($1, true, null)', [req.id])).rejects.toThrow(
      /permission denied|KW_FORBIDDEN/,
    );
    expect(await declarationStatus(decl)).toBe('pending');
  });

  test('le gardien répond pour une personne sans profil', async () => {
    const aghali = await member('Aghali');
    const guardian = await member('Gardien');
    const ward = await person('M', guardian.person);
    const other = await member('Autre');
    const target = await person('M');
    const decl = await declare(aghali, target);
    const [{ id }] = await db.query<{ id: string }>(
      'insert into confirmation_requests (declaration_id, recipient_person, step) values ($1, $2, 1) returning id',
      [decl, ward],
    );
    await expect(answer(other, id, true)).rejects.toThrow(/KW_FORBIDDEN/);
    await answer(guardian, id, true);
    expect(await declarationStatus(decl)).toBe('confirmed');
  });

  test('étape 2 acceptée : demande confirmée, lien inchangé', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, true);
    const r = await requestOf(decl, kid1.person, 2);

    await answer(kid1, r.id, true);
    expect((await requestOf(decl, kid1.person, 2)).status).toBe('confirmed');
    expect(await declarationStatus(decl)).toBe('confirmed');
    expect((await linkStatuses(decl)).every((l) => l.status === 'confirmed')).toBe(true);
  });

  test('étape 2 refusée : conflit ouvert, déclaration confirmée, admins prévenus', async () => {
    const admin = await member('Admin', 'M', 'admin');
    const aghali = await member('Aghali');
    const { moussa, kid1 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    await answer(moussa, (await requestOf(decl, moussa.person)).id, true);
    const r = await requestOf(decl, kid1.person, 2);

    await answer(kid1, r.id, false, 'Pas mon oncle');
    await answer(kid1, r.id, false, 'Pas mon oncle'); // sans effet : la demande n'est plus ouverte

    expect((await requestOf(decl, kid1.person, 2)).status).toBe('refused');
    expect(await declarationStatus(decl)).toBe('confirmed');
    const disputes = await db.query<{ id: string; opened_by: string; reason: string }>(
      'select id, opened_by, reason from disputes where declaration_id = $1',
      [decl],
    );
    expect(disputes).toHaveLength(1);
    expect(disputes[0]).toMatchObject({ opened_by: kid1.person, reason: 'Pas mon oncle' });
    const notes = await notifications(admin.person, 'dispute_opened');
    expect(notes.map((n) => n.payload)).toContainEqual({ dispute_id: disputes[0].id, declaration_id: decl });
    expect(notes.filter((n) => n.payload.declaration_id === decl)).toHaveLength(1);
  });

  test('fan_out_step2 n’est pas accessible au client', async () => {
    const m = await member('Client');
    await expect(db.as(m.user).query('select fan_out_step2(gen_random_uuid())')).rejects.toThrow(/permission denied/);
  });
});

describe('my_pending_requests', () => {
  interface Pending {
    request_id: string;
    declaration_id: string;
    step: number;
    declarer: { id: string; sex: string; names: { given_name: string }[]; is_placeholder: boolean };
    target: { id: string; is_placeholder: boolean };
    relation: { kind: string };
    created_at: string;
  }

  test('demandes ouvertes du profil actif et de ses pupilles, avec la relation', async () => {
    const aghali = await member('Aghali');
    const { moussa, kid1 } = await moussaFamily();
    const decl = await declare(aghali, moussa.person);
    const req = await requestOf(decl, moussa.person);

    const [p1] = await db.as(moussa.user).query<Pending>('select * from my_pending_requests()');
    expect(p1).toMatchObject({
      request_id: req.id,
      declaration_id: decl,
      step: 1,
      declarer: { id: aghali.person, sex: 'M', is_placeholder: false },
      target: { id: moussa.person, is_placeholder: false },
    });
    expect(p1.declarer.names[0].given_name).toBe('Aghali');
    expect(p1.relation.kind).toBe('none');
    expect(p1.created_at).toBeTruthy();

    await answer(moussa, req.id, true);
    expect(await db.as(moussa.user).query('select * from my_pending_requests()')).toHaveLength(0);

    const pk = await db.as(kid1.user).query<Pending>('select * from my_pending_requests()');
    expect(pk).toHaveLength(1);
    expect(pk[0]).toMatchObject({ step: 2, declaration_id: decl });
    expect(pk[0].relation).toMatchObject({ kind: 'blood', up: 2, down: 1 });

    // pupille sans profil : la demande apparaît chez le gardien
    const ward = await person('F', kid1.person);
    await db.query('insert into confirmation_requests (declaration_id, recipient_person, step) values ($1, $2, 2)', [
      decl,
      ward,
    ]);
    expect(await db.as(kid1.user).query('select * from my_pending_requests()')).toHaveLength(2);
  });

  test('sans profil actif : KW_FORBIDDEN', async () => {
    const user = await db.createUser('+22794999999');
    await expect(db.as(user).query('select * from my_pending_requests()')).rejects.toThrow(/KW_FORBIDDEN/);
  });
});

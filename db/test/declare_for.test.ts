import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths, type RelationCode, type RelationOptions } from '../../src/lib/relations/catalog';
import { startTestDb, type TestDb } from './harness';

// I10 : grands-parents / petits-enfants au catalogue, fiches gardées listées pour « Déclarer pour ».

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const thisYear = new Date().getFullYear();
let seq = 0;

interface Member {
  user: string;
  person: string;
}

async function member(given: string, sex: 'M' | 'F' = 'M'): Promise<Member> {
  const user = await db.createUser(`+2279910${String(++seq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given }]),
      sex,
      thisYear - 40,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id };
}

async function person(opts: { guardian?: string; placeholder?: boolean; birthYear?: number } = {}) {
  const [{ id }] = await db.query<{ id: string }>(
    "insert into persons (sex, guardian_person_id, is_placeholder, birth_year) values ('M', $1, $2, $3) returning id",
    [opts.guardian ?? null, opts.placeholder ?? false, opts.birthYear ?? null],
  );
  await db.query("insert into person_names (person_id, script, given_name) values ($1, 'latin', 'Fiche')", [id]);
  return id;
}

function declare(m: Member, declarer: string, target: string, code: RelationCode, opts: RelationOptions = {}) {
  return db
    .as(m.user)
    .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
      declarer,
      target,
      code,
      JSON.stringify(relationToPaths(code, { targetId: target, ...opts })),
    ])
    .then((rows) => rows[0].id);
}

async function acceptAll(m: Member, decl: string) {
  const reqs = await db.query<{ id: string }>(
    "select id from confirmation_requests where declaration_id = $1 and recipient_person = $2 and status = 'open'",
    [decl, m.person],
  );
  for (const r of reqs) await db.as(m.user).query('select answer_request($1, true, null)', [r.id]);
}

describe('grands-parents et petits-enfants', () => {
  test('grand-père paternel : père à compléter créé, grand-parent dans la famille proche une fois confirmé', async () => {
    const d = await member('PetitFils');
    const gf = await member('GrandPere');
    const decl = await declare(d, d.person, gf.person, 'grandfather_paternal');
    await acceptAll(gf, decl);
    const [{ status }] = await db.query<{ status: string }>('select status from declarations where id = $1', [decl]);
    expect(status).toBe('confirmed');
    const [{ kind }] = await db.query<{ kind: string }>(
      'select kind from close_family where person_id = $1 and relative_id = $2',
      [d.person, gf.person],
    );
    expect(kind).toBe('grandparent');
  });

  test('petit-fils par mon fils (fiche que je garde) : le petit-fils seul confirme', async () => {
    const d = await member('Aieul');
    const son = await person({ guardian: d.person });
    await db.query(
      "insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, 'confirmed')",
      [d.person, son],
    );
    const g = await member('PetitEnfant');
    const decl = await declare(d, d.person, g.person, 'grandson', { via: son });
    const reqs = await db.query<{ recipient_person: string }>(
      'select recipient_person from confirmation_requests where declaration_id = $1',
      [decl],
    );
    expect(reqs.map((r) => r.recipient_person)).toEqual([g.person]);
    await acceptAll(g, decl);
    const [{ kind }] = await db.query<{ kind: string }>(
      'select kind from close_family where person_id = $1 and relative_id = $2',
      [d.person, g.person],
    );
    expect(kind).toBe('grandchild');
  });
});

describe('my_wards', () => {
  test('fiches gardées (hors fiches à compléter et pupilles devenues membres)', async () => {
    const g = await member('GardienW');
    const other = await member('AutreW');
    const minor = await person({ guardian: g.person, birthYear: thisYear - 9 });
    await person({ guardian: g.person, placeholder: true });
    await person({ guardian: other.person });
    const grown = await member('Grandi');
    await db.query('update persons set guardian_person_id = $2 where id = $1', [grown.person, g.person]);

    const rows = await db.as(g.user).query<{ id: string; names: unknown[] }>('select id, names from my_wards()');
    expect(rows.map((r) => r.id)).toEqual([minor]);
    expect(rows[0].names).toEqual([{ script: 'latin', given_name: 'Fiche', family_name: null }]);
    await expect(db.as(null).query('select * from my_wards()')).rejects.toThrow(/permission denied/);
  });

  test('déclarer pour sa pupille : la pupille est le déclarant', async () => {
    const g = await member('GardienD');
    const ward = await person({ guardian: g.person, birthYear: thisYear - 9 });
    const t = await member('CibleD');
    const decl = await declare(g, ward, t.person, 'brother');
    const [{ declarer_person }] = await db.query<{ declarer_person: string }>(
      'select declarer_person from declarations where id = $1',
      [decl],
    );
    expect(declarer_person).toBe(ward);
  });
});

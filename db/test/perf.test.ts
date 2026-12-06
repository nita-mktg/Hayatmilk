// Performances de la parenté sur un grand arbre. Lancer : PERF=1 npm run test:db -- perf
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDb, type TestDb } from './harness';

const PERF = !!process.env.PERF;
const GENERATIONS = 10;
const PER_GENERATION = 10_000;
const RUNS = 30;

let db: TestDb;
let user: string;

beforeAll(async () => {
  if (!PERF) return;
  db = await startTestDb();
  // 100 000 personnes : chaque génération forme des couples au hasard, chaque enfant reçoit un
  // couple de la génération précédente (2 enfants par couple en moyenne). Triggers désactivés
  // pendant le chargement (audit, famille proche).
  await db.query(`
    set session_replication_role = replica;
    create unlogged table perf_gen (g int, i int, id uuid default gen_random_uuid(), sex text);
    insert into perf_gen (g, i, sex)
      select g, i, case when i % 2 = 0 then 'M' else 'F' end
        from generate_series(0, ${GENERATIONS - 1}) g, generate_series(0, ${PER_GENERATION - 1}) i;
    insert into persons (id, sex) select id, sex from perf_gen;
    create temp table couple (g int, k int, husband uuid, wife uuid);
    insert into couple
      select m.g, m.k, m.id, f.id
        from (select g, i / 2 as k, id from perf_gen where i % 2 = 0) m
        join (select g, (row_number() over (partition by g order by random()) - 1)::int as k, id
                from perf_gen where i % 2 = 1) f using (g, k);
    insert into relationships (kind, from_person, to_person, status)
      select 'spouse_of', least(husband, wife), greatest(husband, wife), 'confirmed' from couple;
    create temp table child as
      select id, g, floor(random() * ${PER_GENERATION / 2})::int as k from perf_gen where g > 0;
    insert into relationships (kind, from_person, to_person, status)
      select 'parent_of', c.husband, ch.id, 'confirmed' from child ch join couple c on c.g = ch.g - 1 and c.k = ch.k
      union all
      select 'parent_of', c.wife, ch.id, 'confirmed' from child ch join couple c on c.g = ch.g - 1 and c.k = ch.k;
    set session_replication_role = origin;
    analyze;
  `);

  user = await db.createUser('+22799000001');
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: 'Perf', family_name: 'Test' }]),
      'M',
      new Date().getFullYear() - 30,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
}, 600_000);

afterAll(async () => {
  await db?.stop();
});

async function randomIn(generation: number, n: number): Promise<string[]> {
  const rows = await db.query<{ id: string }>('select id from perf_gen where g = $1 order by random() limit $2', [
    generation,
    n,
  ]);
  return rows.map((r) => r.id);
}

async function time(sql: string, params: unknown[]): Promise<number> {
  const t0 = performance.now();
  await db.as(user).query(sql, params);
  return performance.now() - t0;
}

function stats(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const pick = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { median: pick(0.5), p95: pick(0.95), max: s[s.length - 1] };
}

describe('performances (PERF=1)', () => {
  it.skipIf(!PERF)('relation_between < 200 ms sur 100 000 personnes', async () => {
    // dernière génération : 8 générations d'ascendance à explorer de chaque côté
    const a = await randomIn(GENERATIONS - 1, RUNS);
    const b = await randomIn(GENERATIONS - 1, RUNS);
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from persons');
    expect(n).toBeGreaterThanOrEqual(GENERATIONS * PER_GENERATION);
    const ms: number[] = [];
    const kinds: Record<string, number> = {};
    for (let i = 0; i < RUNS; i++) {
      ms.push(await time('select relation_between($1, $2)', [a[i], b[i]]));
      const [{ k }] = await db
        .as(user)
        .query<{ k: string }>("select relation_between($1, $2) ->> 'kind' as k", [a[i], b[i]]);
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    const s = stats(ms);
    console.log('relation_between (ms)', s, kinds);
    expect(kinds.blood).toBeGreaterThan(0);
    expect(s.p95).toBeLessThan(200);
  });

  it.skipIf(!PERF)('get_tree_window < 300 ms sur 100 000 personnes', async () => {
    const centers = await randomIn(GENERATIONS / 2, RUNS);
    const ms: number[] = [];
    for (const c of centers) ms.push(await time('select get_tree_window($1)', [c]));
    const s = stats(ms);
    console.log('get_tree_window (ms)', s);
    expect(s.p95).toBeLessThan(300);
  });

  it.skipIf(!PERF)('confirmation d’un lien : recalcul de la famille proche (mesure)', async () => {
    const [{ id }] = await db.query<{ id: string }>(
      `select r.id from relationships r join perf_gen p on p.id = r.to_person
        where r.kind = 'parent_of' and p.g = ${GENERATIONS / 2} limit 1`,
    );
    await db.query("update relationships set status = 'declared' where id = $1", [id]);
    const t0 = performance.now();
    await db.query("update relationships set status = 'confirmed' where id = $1", [id]);
    const ms = performance.now() - t0;
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from close_family');
    console.log('confirmation + refresh_close_family (ms)', ms, 'lignes close_family', n);
    expect(n).toBeGreaterThan(0);
  });
});

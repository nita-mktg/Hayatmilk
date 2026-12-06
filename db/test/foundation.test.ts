import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestDb, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const names = (given: string, family: string | null = 'Ag Test') =>
  JSON.stringify([{ script: 'latin', given_name: given, family_name: family }]);
const adultYear = new Date().getFullYear() - 30;

async function register(user: string, given: string, pin: string | null = null, year = adultYear) {
  const [r] = await db
    .as(user)
    .query<{ id: string }>(
      'select register_profile($1::jsonb, $2, $3, $4::jsonb, $5) as id',
      [names(given), 'M', year, JSON.stringify({ village: 'Agadez' }), pin],
    );
  return r.id;
}

describe('fondations', () => {
  test('un même numéro peut porter deux profils', async () => {
    const u = await db.createUser('+22791000001');
    await register(u, 'Moussa');
    await register(u, 'Ibrahim');
    const rows = await db.as(u).query('select * from my_profiles()');
    expect(rows).toHaveLength(2);
  });

  test('refuse un profil de moins de 18 ans', async () => {
    const u = await db.createUser('+22791000002');
    await expect(register(u, 'Petit', null, new Date().getFullYear() - 17)).rejects.toThrow(/KW_UNDERAGE/);
    expect(await db.query('select 1 from persons p join person_names n on n.person_id = p.id where n.given_name = $1', ['Petit'])).toHaveLength(0);
  });

  test('profil pending : current_person_id() est null', async () => {
    const u = await db.createUser('+22791000003');
    const p = await register(u, 'Attente');
    const [r] = await db
      .as(u)
      .query<{ pid: string | null }>('select switch_profile($1, null) = \'ok\' as ok, current_person_id() as pid', [p]);
    expect(r.pid).toBeNull();
    const [acc] = await db.query<{ active_profile_id: string }>('select active_profile_id from accounts where user_id = $1', [u]);
    expect(acc.active_profile_id).toBe(p);
    const [cp] = await db.as(u).query<{ c: string | null }>('select current_profile_id() as c');
    expect(cp.c).toBeNull();
  });

  test('profil approuvé : current_profile_id/person_id renseignés, personnes lisibles', async () => {
    const u = await db.createUser('+22791000004');
    const p = await register(u, 'Actif');
    await db.query("update profiles set status = 'approved' where id = $1", [p]);
    await db.as(u).query('select switch_profile($1, null)', [p]);
    const [r] = await db
      .as(u)
      .query<{ c: string; pe: string; a: boolean }>('select current_profile_id() as c, current_person_id() as pe, is_admin() as a');
    expect(r.c).toBe(p);
    expect(r.pe).not.toBeNull();
    expect(r.a).toBe(false);
    const [n] = await db.as(u).query<{ n: string }>('select count(*)::int as n from persons');
    expect(n.n).toBeGreaterThan(0);
  });

  test('mauvais PIN refusé, bon PIN accepté', async () => {
    const u = await db.createUser('+22791000005');
    const p = await register(u, 'Secret', '1234');
    const sw = async (pin: string | null) =>
      (await db.as(u).query<{ r: string }>('select switch_profile($1, $2) as r', [p, pin]))[0].r;
    expect(await sw('0000')).toBe('bad_pin');
    expect(await sw(null)).toBe('bad_pin');
    expect(await sw('1234')).toBe('ok');
    const [row] = await db.as(u).query<{ has_pin: boolean }>('select has_pin from my_profiles()');
    expect(row.has_pin).toBe(true);
  });

  test('switch vers le profil d’un autre compte refusé', async () => {
    const a = await db.createUser('+22791000006');
    const b = await db.createUser('+22791000007');
    const pa = await register(a, 'Alice');
    await expect(db.as(b).query('select switch_profile($1, null)', [pa])).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('profil pending ne lit aucune personne', async () => {
    const u = await db.createUser('+22791000008');
    const p = await register(u, 'Invisible');
    await db.as(u).query('select switch_profile($1, null)', [p]);
    const [n] = await db.as(u).query<{ n: number }>('select count(*)::int as n from persons');
    expect(n.n).toBe(0);
    const [m] = await db.as(u).query<{ n: number }>('select count(*)::int as n from person_names');
    expect(m.n).toBe(0);
    await expect(db.as(null).query('select * from persons')).rejects.toThrow(/permission denied/);
  });

  test('un compte ne lit que ses propres profils; audit réservé aux admins', async () => {
    const a = await db.createUser('+22791000009');
    const b = await db.createUser('+22791000010');
    await register(a, 'A1');
    await register(b, 'B1');
    const rows = await db.as(a).query('select id from profiles');
    expect(rows).toHaveLength(1);
    expect(await db.as(a).query('select * from audit_log')).toHaveLength(0);
  });

  test('PIN d’inscription : 4 à 8 chiffres (M1), vide = sans PIN', async () => {
    const u = await db.createUser('+22791000050');
    for (const bad of ['12', '123456789', 'abcd', '12 34']) {
      await expect(register(u, 'MauvaisPin', bad)).rejects.toThrow(/KW_INVALID/);
    }
    const ok = await register(u, 'BonPin', '4321');
    const empty = await register(u, 'SansPin', '');
    const rows = await db.as(u).query<{ profile_id: string; has_pin: boolean }>('select profile_id, has_pin from my_profiles()');
    expect(rows.find((r) => r.profile_id === ok)?.has_pin).toBe(true);
    expect(rows.find((r) => r.profile_id === empty)?.has_pin).toBe(false);
  });

  test('formulaire d’inscription illisible par les autres profils du même numéro (M2)', async () => {
    const u = await db.createUser('+22791000051');
    const first = await register(u, 'Premier');
    await register(u, 'Second');
    await db.query("update profiles set status = 'approved' where user_id = $1", [u]);
    await db.as(u).query('select switch_profile($1, null)', [first]);
    // les profils du numéro restent listés, sans leur formulaire
    expect(await db.as(u).query('select id from profiles')).toHaveLength(2);
    await expect(db.as(u).query('select registration from profiles')).rejects.toThrow(/permission denied/);
    // la personne elle-même retrouve le sien dans l'export de ses données
    const [{ data }] = await db.as(u).query<{ data: { profile: { registration: unknown } } }>(
      'select export_my_data() as data',
    );
    expect(data.profile.registration).toEqual({ village: 'Agadez' });
  });

  test('refuse des noms invalides', async () => {
    const u = await db.createUser('+22791000011');
    await expect(
      db.as(u).query("select register_profile('[]'::jsonb, 'M', $1, '{}'::jsonb)", [adultYear]),
    ).rejects.toThrow(/KW_INVALID/);
  });

  test('normalize_name', async () => {
    const [r] = await db.query<{ a: string; b: string; c: string; d: string }>(
      `select normalize_name('Moussa') a, normalize_name('Élisabeth') b,
              normalize_name('مُوسَى') c, normalize_name('  Ag   Éli ') d`,
    );
    expect(r.a).toBe('moussa');
    expect(r.b).toBe('elisabeth');
    expect(r.c).toBe('موسى');
    expect(r.d).toBe('ag eli');
    const [n] = await db.query<{ name_normalized: string }>(
      "select name_normalized from person_names where given_name = 'Moussa'",
    );
    expect(n.name_normalized).toBe('moussa ag test');
  });

  test('chaque modification de persons est tracée', async () => {
    const u = await db.createUser('+22791000012');
    await register(u, 'Trace');
    const [{ person_id }] = await db.query<{ person_id: string }>(
      'select person_id from profiles where user_id = $1',
      [u],
    );
    await db.query("update persons set death_year = 2020, is_deceased = true where id = $1", [person_id]);
    const rows = await db.query<{ action: string }>(
      'select action from audit_log where table_name = $1 and row_id = $2 order by id',
      ['persons', person_id],
    );
    expect(rows.map((r) => r.action)).toEqual(['insert', 'update']);
  });

  test('l’audit ne contient jamais pin_hash', async () => {
    const u = await db.createUser('+22791000013');
    await register(u, 'Pinned', '4321');
    const rows = await db.query(
      "select 1 from audit_log where before::text like '%pin_hash%' or after::text like '%pin_hash%'",
    );
    expect(rows).toHaveLength(0);
    expect(await db.query("select 1 from audit_log where table_name = 'profiles'")).not.toHaveLength(0);
  });

  test('profil suspendu après sélection : plus aucune lecture', async () => {
    const u = await db.createUser('+22791000014');
    const p = await register(u, 'Suspendu');
    await db.query("update profiles set status = 'approved' where id = $1", [p]);
    await db.as(u).query('select switch_profile($1, null)', [p]);
    expect((await db.as(u).query<{ n: number }>('select count(*)::int as n from persons'))[0].n).toBeGreaterThan(0);
    await db.query("update profiles set status = 'suspended' where id = $1", [p]);
    const [n] = await db.as(u).query<{ n: number; pe: string | null }>(
      'select (select count(*)::int from persons) as n, current_person_id() as pe',
    );
    expect(n.n).toBe(0);
    expect(n.pe).toBeNull();
  });

  test('profil rejeté ne lit rien', async () => {
    const u = await db.createUser('+22791000015');
    const p = await register(u, 'Rejete');
    await db.query("update profiles set status = 'rejected' where id = $1", [p]);
    await db.as(u).query('select switch_profile($1, null)', [p]);
    const [n] = await db.as(u).query<{ n: number }>('select count(*)::int as n from persons');
    expect(n.n).toBe(0);
  });

  test('un échec de switch_profile laisse le profil actif inchangé', async () => {
    const u = await db.createUser('+22791000016');
    const p1 = await register(u, 'Premier');
    const p2 = await register(u, 'Second', '1234');
    await db.as(u).query('select switch_profile($1, null)', [p1]);
    const [{ r }] = await db.as(u).query<{ r: string }>('select switch_profile($1, $2) as r', [p2, '9999']);
    expect(r).toBe('bad_pin');
    const [acc] = await db.query<{ active_profile_id: string }>('select active_profile_id from accounts where user_id = $1', [u]);
    expect(acc.active_profile_id).toBe(p1);
  });

  test('is_admin et lecture de audit_log réservés à un admin approuvé', async () => {
    const adm = await db.createUser('+22791000017');
    const mem = await db.createUser('+22791000018');
    const pa = await register(adm, 'Admin');
    const pm = await register(mem, 'Membre');
    await db.query("update profiles set status = 'approved', role = 'admin' where id = $1", [pa]);
    await db.query("update profiles set status = 'approved' where id = $1", [pm]);
    await db.as(adm).query('select switch_profile($1, null)', [pa]);
    await db.as(mem).query('select switch_profile($1, null)', [pm]);
    const [a] = await db.as(adm).query<{ a: boolean }>('select is_admin() as a');
    const [m] = await db.as(mem).query<{ a: boolean }>('select is_admin() as a');
    expect(a.a).toBe(true);
    expect(m.a).toBe(false);
    expect((await db.as(adm).query('select * from audit_log')).length).toBeGreaterThan(0);
    expect(await db.as(mem).query('select * from audit_log')).toHaveLength(0);
  });
});

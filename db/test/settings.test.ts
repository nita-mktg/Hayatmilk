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
  profile: string;
}

async function member(given: string): Promise<Member> {
  const u = await db.createUser(`+2279800${String(++phoneSeq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(u)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb, $5) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Test' }]),
      'M',
      adultYear,
      JSON.stringify({}),
      null,
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(u).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user: u, person: person_id, profile: id };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: Error) => /KW_[A-Z_]+/.exec(e.message)?.[0] ?? e.message,
  );

describe('my_settings', () => {
  test('valeurs par défaut appliquées, puis réglages enregistrés', async () => {
    const a = await member('Aghali');
    const [{ s }] = await db.as(a.user).query<{ s: any }>('select my_settings() as s');
    expect(s.visibility).toEqual({ phone: 'close', birth_date: 'close', city: 'all', photos: 'close' });
    expect(s.private).toMatchObject({ phone: null, extra_photos: [] });
    expect(s.person).toMatchObject({ sex: 'M', birth_year: adultYear, photo_path: null });
    expect(s.person.names[0]).toMatchObject({ script: 'latin', given_name: 'Aghali' });

    await db.as(a.user).query('select update_visibility($1, $2::jsonb)', [a.person, '{"phone":"none"}']);
    await db.as(a.user).query('select update_private($1, $2::jsonb)', [a.person, '{"phone":"+22790111111"}']);
    const [{ s: s2 }] = await db.as(a.user).query<{ s: any }>('select my_settings($1) as s', [a.person]);
    expect(s2.visibility.phone).toBe('none');
    expect(s2.private.phone).toBe('+22790111111');
  });

  test('refusé pour un tiers et pour anon', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    expect(await code(db.as(b.user).query('select my_settings($1)', [a.person]))).toBe('KW_FORBIDDEN');
    expect(await code(db.as(null).query('select my_settings($1)', [a.person]))).toMatch(/permission denied|KW_FORBIDDEN/);
  });
});

describe('set_pin', () => {
  test('définir, changer, retirer', async () => {
    const a = await member('Aghali');
    const hasPin = async () =>
      (await db.query<{ h: boolean }>('select pin_hash is not null as h from profiles where id = $1', [a.profile]))[0].h;

    await db.as(a.user).query('select set_pin($1, null, $2)', [a.profile, '1234']);
    expect(await hasPin()).toBe(true);
    await db.as(a.user).query('select switch_profile($1, $2)', [a.profile, '1234']);
    expect(await code(db.as(a.user).query('select switch_profile($1, $2)', [a.profile, '0000']))).toBe('KW_BAD_PIN');

    expect(await code(db.as(a.user).query('select set_pin($1, $2, $3)', [a.profile, '9999', '5678']))).toBe('KW_BAD_PIN');
    expect(await code(db.as(a.user).query('select set_pin($1, null, $2)', [a.profile, '5678']))).toBe('KW_BAD_PIN');
    await db.as(a.user).query('select set_pin($1, $2, $3)', [a.profile, '1234', '56781234']);
    await db.as(a.user).query('select switch_profile($1, $2)', [a.profile, '56781234']);

    await db.as(a.user).query('select set_pin($1, $2, $3)', [a.profile, '56781234', '']);
    expect(await hasPin()).toBe(false);
    await db.as(a.user).query('select set_pin($1, null, null)', [a.profile]);
  });

  test('PIN invalide, profil d’un autre compte', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    for (const bad of ['123', '123456789', 'abcd', '12 34']) {
      expect(await code(db.as(a.user).query('select set_pin($1, null, $2)', [a.profile, bad]))).toBe('KW_INVALID');
    }
    expect(await code(db.as(b.user).query('select set_pin($1, null, $2)', [a.profile, '1234']))).toBe('KW_FORBIDDEN');
    expect(await code(db.as(null).query('select set_pin($1, null, $2)', [a.profile, '1234']))).toMatch(/permission denied|KW_FORBIDDEN/);
  });

  test('l’audit ne contient pas pin_hash', async () => {
    const a = await member('Aghali');
    await db.as(a.user).query('select set_pin($1, null, $2)', [a.profile, '1234']);
    const rows = await db.query(
      "select 1 from audit_log where table_name = 'profiles' and row_id = $1 and (after::text like '%pin_hash%' or before::text like '%pin_hash%')",
      [a.profile],
    );
    expect(rows).toHaveLength(0);
  });
});

describe('set_locale', () => {
  test('change la langue du profil actif, refuse le reste', async () => {
    const a = await member('Aghali');
    await db.as(a.user).query("select set_locale('ar')");
    const [{ locale }] = await db.query<{ locale: string }>('select locale from profiles where id = $1', [a.profile]);
    expect(locale).toBe('ar');
    expect(await code(db.as(a.user).query("select set_locale('en')"))).toBe('KW_INVALID');
    expect(await code(db.as(null).query("select set_locale('fr')"))).toMatch(/permission denied|KW_FORBIDDEN/);
  });
});

describe('abonnements push', () => {
  const sub = (endpoint: string) => JSON.stringify({ endpoint, keys: { p256dh: 'pk', auth: 'au' } });

  test('enregistrer, réassigner à un autre profil, supprimer seulement les siens', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    await db.as(a.user).query('select save_push_subscription($1::jsonb)', [sub('https://push.example/1')]);
    await db.as(a.user).query('select save_push_subscription($1::jsonb)', [sub('https://push.example/1')]);
    let rows = await db.query<{ profile_id: string }>('select profile_id from push_subscriptions');
    expect(rows).toEqual([{ profile_id: a.profile }]);

    await db.as(b.user).query('select delete_push_subscription($1)', ['https://push.example/1']);
    expect(await db.query('select 1 from push_subscriptions')).toHaveLength(1);

    await db.as(b.user).query('select save_push_subscription($1::jsonb)', [sub('https://push.example/1')]);
    rows = await db.query('select profile_id from push_subscriptions');
    expect(rows).toEqual([{ profile_id: b.profile }]);

    await db.as(b.user).query('select delete_push_subscription($1)', ['https://push.example/1']);
    expect(await db.query('select 1 from push_subscriptions')).toHaveLength(0);
  });

  test('invalide, anon, pas d’accès direct à la table', async () => {
    const a = await member('Aghali');
    expect(await code(db.as(a.user).query("select save_push_subscription('{\"endpoint\":\"x\"}'::jsonb)"))).toBe('KW_INVALID');
    expect(await code(db.as(null).query('select save_push_subscription($1::jsonb)', [sub('https://push.example/2')]))).toMatch(
      /permission denied|KW_FORBIDDEN/,
    );
    expect(await code(db.as(a.user).query('select * from push_subscriptions'))).toMatch(/permission denied/);
  });
});

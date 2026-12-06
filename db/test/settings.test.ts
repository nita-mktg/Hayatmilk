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

const sw = async (m: Member, p: string | null) =>
  (await db.as(m.user).query<{ r: string }>('select switch_profile($1, $2) as r', [m.profile, p]))[0].r;
const pin = async (m: Member, cur: string | null, next: string | null) =>
  (await db.as(m.user).query<{ r: string }>('select set_pin($1, $2, $3) as r', [m.profile, cur, next]))[0].r;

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

    expect(await pin(a, null, '1234')).toBe('ok');
    expect(await hasPin()).toBe(true);
    expect(await sw(a, '1234')).toBe('ok');
    expect(await sw(a, '0000')).toBe('bad_pin');

    expect(await pin(a, '9999', '5678')).toBe('bad_pin');
    expect(await pin(a, null, '5678')).toBe('bad_pin');
    expect(await pin(a, '1234', '56781234')).toBe('ok');
    expect(await sw(a, '56781234')).toBe('ok');

    expect(await pin(a, '56781234', '')).toBe('ok');
    expect(await hasPin()).toBe(false);
    expect(await pin(a, null, null)).toBe('ok');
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

describe('verrouillage du PIN', () => {
  test('5 échecs verrouillent 15 min, même avec le bon PIN ; le verrou expire', async () => {
    const a = await member('Aghali');
    await pin(a, null, '1234');
    for (let i = 0; i < 4; i++) expect(await sw(a, '0000')).toBe('bad_pin');
    expect(await sw(a, '0000')).toBe('locked');
    expect(await sw(a, '1234')).toBe('locked');
    expect(await pin(a, '1234', '5678')).toBe('locked');
    await db.query("update profiles set pin_locked_until = now() - interval '1 second' where id = $1", [a.profile]);
    expect(await sw(a, '1234')).toBe('ok');
  });

  test('le compteur est remis à zéro après un succès', async () => {
    const a = await member('Aghali');
    await pin(a, null, '1234');
    for (let i = 0; i < 4; i++) await sw(a, '0000');
    expect(await sw(a, '1234')).toBe('ok');
    const [{ n }] = await db.query<{ n: number }>('select pin_failed_attempts as n from profiles where id = $1', [a.profile]);
    expect(n).toBe(0);
    for (let i = 0; i < 4; i++) expect(await sw(a, '0000')).toBe('bad_pin');
    expect(await sw(a, '1234')).toBe('ok');
  });

  test('my_profiles retourne la langue du profil', async () => {
    const a = await member('Aghali');
    await db.as(a.user).query("select set_locale('ar')");
    const [row] = await db.as(a.user).query<{ locale: string }>('select locale from my_profiles()');
    expect(row.locale).toBe('ar');
  });
});

describe('kw_claim_push_slot', () => {
  const notify = async (person: string) =>
    (await db.query<{ id: string }>("insert into notifications (recipient_person, kind) values ($1, 'test') returning id", [person]))[0].id;
  const claim = async (id: string) =>
    (await db.query<{ c: boolean }>('select kw_claim_push_slot($1) as c', [id]))[0].c;

  test('deux réservations simultanées pour un destinataire : une seule réussit', async () => {
    const a = await member('Aghali');
    const n1 = await notify(a.person);
    const n2 = await notify(a.person);
    const results = await Promise.all([claim(n1), claim(n2)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await claim(n1)).toBe(false); // déjà réservée
  });

  test('après 6 h une nouvelle réservation réussit ; autre destinataire indépendant', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    const n1 = await notify(a.person);
    expect(await claim(n1)).toBe(true);
    await db.query("update notifications set pushed_at = now() - interval '7 hours' where id = $1", [n1]);
    const n2 = await notify(a.person);
    expect(await claim(n2)).toBe(true);
    expect(await claim(await notify(b.person))).toBe(true);
    expect(await claim('00000000-0000-0000-0000-000000000000')).toBe(false);
  });

  test('non exécutable par un utilisateur authentifié ou anon', async () => {
    const a = await member('Aghali');
    const n = await notify(a.person);
    expect(await code(db.as(a.user).query('select kw_claim_push_slot($1)', [n]))).toMatch(/permission denied/);
    expect(await code(db.as(null).query('select kw_claim_push_slot($1)', [n]))).toMatch(/permission denied/);
  });
});

describe('langue au premier lancement', () => {
  test('register_profile enregistre p_locale ; valeur invalide refusée ; défaut fr', async () => {
    const u = await db.createUser(`+2279800${String(++phoneSeq).padStart(4, '0')}`);
    const names = JSON.stringify([{ script: 'latin', given_name: 'Aza', family_name: 'Ag Test' }]);
    const reg = (loc: string | null) =>
      db.as(u).query<{ id: string }>(
        "select register_profile($1::jsonb, 'M', $2, '{}'::jsonb, null, null, $3) as id",
        [names, adultYear, loc],
      );
    expect(await code(reg('en'))).toBe('KW_INVALID');
    const [{ id }] = await reg('ar');
    const [{ locale }] = await db.query<{ locale: string }>('select locale from profiles where id = $1', [id]);
    expect(locale).toBe('ar');
    const [{ id: id2 }] = await reg(null);
    const [{ locale: l2 }] = await db.query<{ locale: string }>('select locale from profiles where id = $1', [id2]);
    expect(l2).toBe('fr');
  });

  test('un profil en attente peut appeler set_locale ; pas un profil rejeté ni sans profil actif', async () => {
    const u = await db.createUser(`+2279800${String(++phoneSeq).padStart(4, '0')}`);
    const [{ id }] = await db
      .as(u)
      .query<{ id: string }>("select register_profile($1::jsonb, 'M', $2, '{}'::jsonb) as id", [
        JSON.stringify([{ script: 'latin', given_name: 'Attente', family_name: null }]),
        adultYear,
      ]);
    expect(await code(db.as(u).query("select set_locale('ar')"))).toBe('KW_FORBIDDEN'); // aucun profil actif
    await db.as(u).query('select switch_profile($1, null)', [id]);
    await db.as(u).query("select set_locale('ar')");
    const [{ locale }] = await db.query<{ locale: string }>('select locale from profiles where id = $1', [id]);
    expect(locale).toBe('ar');
    await db.query("update profiles set status = 'rejected' where id = $1", [id]);
    expect(await code(db.as(u).query("select set_locale('fr')"))).toBe('KW_FORBIDDEN');
  });

  test('impossible d’agir sur le profil d’un autre compte', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    // le profil actif de b n'est jamais celui de a : set_locale de b ne touche que b
    await db.as(b.user).query("select set_locale('tmh')");
    const rows = await db.query<{ id: string; locale: string }>('select id, locale from profiles where id in ($1, $2)', [a.profile, b.profile]);
    expect(rows.find((r) => r.id === a.profile)?.locale).toBe('fr');
    expect(rows.find((r) => r.id === b.profile)?.locale).toBe('tmh');
    // switch_profile vers un profil d'autrui est refusé : il ne peut donc pas devenir actif
    expect(await code(db.as(b.user).query('select switch_profile($1, null)', [a.profile]))).toBe('KW_FORBIDDEN');
  });
});

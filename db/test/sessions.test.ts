import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestDb, type TestDb } from './harness';

// I4 : le profil actif est propre à chaque session (appareil) d'un même compte.

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const adultYear = new Date().getFullYear() - 30;

async function addProfile(user: string, given: string, pin: string | null = null) {
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb, $5) as id', [
      JSON.stringify([{ script: 'latin', given_name: given }]),
      'M',
      adultYear,
      '{}',
      pin,
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  return id;
}

async function current(user: string, sessionId?: string) {
  const [{ id }] = await db.as(user, { sessionId }).query<{ id: string | null }>('select current_profile_id() as id');
  return id;
}

describe('profil actif par session', () => {
  test('deux sessions du même compte sur deux profils différents', async () => {
    const user = await db.createUser('+22798000001');
    const husband = await addProfile(user, 'Mari');
    const wife = await addProfile(user, 'Epouse', '1234');
    const pc = randomUUID();
    const phone = randomUUID();

    await db.as(user, { sessionId: pc }).query('select switch_profile($1, null)', [husband]);
    expect(await current(user, pc)).toBe(husband);

    const [{ r }] = await db.as(user, { sessionId: phone }).query<{ r: string }>('select switch_profile($1, $2) as r', [
      wife,
      '1234',
    ]);
    expect(r).toBe('ok');
    expect(await current(user, phone)).toBe(wife);
    // le PC reste sur le profil du mari : pas d'accès au profil (protégé par PIN) de l'épouse
    expect(await current(user, pc)).toBe(husband);
    // une session neuve n'a aucun profil actif
    expect(await current(user, randomUUID())).toBeNull();
  });

  test('une session ne lit jamais le choix d’une session d’un autre compte', async () => {
    const a = await db.createUser('+22798000002');
    const b = await db.createUser('+22798000003');
    const pa = await addProfile(a, 'Alpha');
    const sid = randomUUID();
    await db.as(a, { sessionId: sid }).query('select switch_profile($1, null)', [pa]);
    expect(await current(b, sid)).toBeNull();
  });

  test('set_locale et delete_my_profile suivent le profil de la session', async () => {
    const user = await db.createUser('+22798000004');
    const one = await addProfile(user, 'Un');
    const two = await addProfile(user, 'Deux', '5678');
    const s1 = randomUUID();
    const s2 = randomUUID();
    await db.as(user, { sessionId: s1 }).query('select switch_profile($1, null)', [one]);
    await db.as(user, { sessionId: s2 }).query('select switch_profile($1, $2)', [two, '5678']);
    await db.as(user, { sessionId: s1 }).query("select set_locale('ar')");
    const rows = await db.query<{ id: string; locale: string }>(
      'select id, locale from profiles where id = any($1) order by locale',
      [[one, two]],
    );
    expect(rows).toEqual([
      { id: one, locale: 'ar' },
      { id: two, locale: 'fr' },
    ]);
    // le profil « deux » (avec PIN) n'est pas celui de la session s1 : suppression refusée
    await expect(db.as(user, { sessionId: s1 }).query('select delete_my_profile($1)', [two])).rejects.toThrow(
      /KW_FORBIDDEN/,
    );
    await db.as(user, { sessionId: s2 }).query('select delete_my_profile($1)', [two]);
    expect(await current(user, s2)).toBeNull();
    expect(await current(user, s1)).toBe(one);
  });

  test('sans claim session_id : profil actif par compte (repli)', async () => {
    const user = await db.createUser('+22798000005');
    const p = await addProfile(user, 'Repli');
    await db.as(user).query('select switch_profile($1, null)', [p]);
    expect(await current(user)).toBe(p);
  });
});

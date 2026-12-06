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
let seq = 0;

async function member(given: string, role: 'member' | 'admin' = 'member', status = 'approved') {
  const phone = `+2279700${String(++seq).padStart(4, '0')}`;
  const user = await db.createUser(phone);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Ui' }]),
      'M',
      adultYear,
      JSON.stringify({}),
    ]);
  await db.query('update profiles set status = $2, role = $3 where id = $1', [id, status, role]);
  await db.as(user).query('select switch_profile($1, null)', [id]).catch(() => {});
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, profile: id, person: person_id, phone };
}

describe('admin_find_profiles', () => {
  test('réservé aux admins', async () => {
    const m = await member('Simple');
    await expect(db.as(m.user).query("select * from admin_find_profiles('Simple')")).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('trouve par nom (sans accent) et par numéro', async () => {
    const admin = await member('Chef', 'admin');
    const m = await member('Élhadj');
    const byName = await db
      .as(admin.user)
      .query<{ profile_id: string; person_id: string; phone: string; role: string; status: string; display_name: string }>(
        "select * from admin_find_profiles('elhadj')",
      );
    expect(byName.map((r) => r.profile_id)).toEqual([m.profile]);
    expect(byName[0]).toMatchObject({ person_id: m.person, phone: m.phone, role: 'member', status: 'approved' });
    expect(byName[0].display_name).toContain('Élhadj');
    const byPhone = await db.as(admin.user).query<{ profile_id: string }>('select * from admin_find_profiles($1)', [m.phone.slice(-6)]);
    expect(byPhone.map((r) => r.profile_id)).toEqual([m.profile]);
    await expect(db.as(admin.user).query("select * from admin_find_profiles('  ')")).rejects.toThrow(/KW_INVALID/);
  });
});

describe('mark_notification_read', () => {
  test('seul le destinataire marque sa notification lue', async () => {
    const admin = await member('Chef2', 'admin');
    const other = await member('Autre2');
    const [{ id }] = await db.query<{ id: string }>(
      "insert into notifications (recipient_person, kind, payload) values ($1, 'merge_suggestion', '{}') returning id",
      [admin.person],
    );
    await expect(db.as(other.user).query('select mark_notification_read($1)', [id])).rejects.toThrow(/KW_FORBIDDEN/);
    await db.as(admin.user).query('select mark_notification_read($1)', [id]);
    const [n] = await db.query<{ read_at: string | null }>('select read_at from notifications where id = $1', [id]);
    expect(n.read_at).not.toBeNull();
    await expect(db.as(null).query('select mark_notification_read($1)', [id])).rejects.toThrow(/permission denied/);
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths } from '../../src/lib/relations/catalog';
import { startTestDb, type TestDb } from './harness';

// I5 : centre de notifications — toutes les notifications du profil actif, marquées lues une fois
// vues ; une notification kin_digest lue laisse la suivante créer une nouvelle ligne (push).

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const adultYear = new Date().getFullYear() - 30;
let seq = 0;

async function member(given: string) {
  const user = await db.createUser(`+2279900${String(++seq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given }]),
      'M',
      adultYear,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id };
}

interface Row {
  id: string;
  kind: string;
  read_at: string | null;
  declaration: { id: string; relation_code: string; declarer: { id: string }; target: { id: string } } | null;
}

describe('my_notifications / mark_notifications_read', () => {
  test('contestation : l’auteur la voit avec sa déclaration, puis la marque lue', async () => {
    const declarer = await member('Auteur');
    const target = await member('Refuse');
    const [{ id: decl }] = await db
      .as(declarer.user)
      .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
        declarer.person,
        target.person,
        'brother',
        JSON.stringify(relationToPaths('brother', { targetId: target.person })),
      ]);
    const [{ id: req }] = await db.query<{ id: string }>(
      'select id from confirmation_requests where declaration_id = $1 and recipient_person = $2',
      [decl, target.person],
    );
    await db.as(target.user).query('select answer_request($1, false, null)', [req]);

    const rows = await db.as(declarer.user).query<Row>('select * from my_notifications()');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'declaration_disputed', read_at: null });
    expect(rows[0].declaration).toMatchObject({
      id: decl,
      relation_code: 'brother',
      declarer: { id: declarer.person },
      target: { id: target.person },
    });
    // la cible ne voit pas les notifications de l'auteur
    const theirs = await db.as(target.user).query<Row>('select * from my_notifications()');
    expect(theirs.map((r) => r.kind)).not.toContain('declaration_disputed');

    await db.as(target.user).query('select mark_notifications_read($1)', [[rows[0].id]]);
    expect((await db.as(declarer.user).query<Row>('select * from my_notifications()'))[0].read_at).toBeNull();
    await db.as(declarer.user).query('select mark_notifications_read($1)', [[rows[0].id]]);
    expect((await db.as(declarer.user).query<Row>('select * from my_notifications()'))[0].read_at).not.toBeNull();
  });

  test('kin_digest lue : la diffusion suivante crée une nouvelle notification', async () => {
    const m = await member('Digest');
    await db.query(
      `insert into notifications (recipient_person, kind, payload) values ($1, 'kin_digest', '{"items": [{"request_id": "r1"}]}')`,
      [m.person],
    );
    const [first] = await db.as(m.user).query<Row>('select * from my_notifications()');
    await db.as(m.user).query('select mark_notifications_read($1)', [[first.id]]);
    await db.query(
      `insert into notifications (recipient_person, kind, payload) values ($1, 'kin_digest', '{"items": [{"request_id": "r2"}]}')
       on conflict (recipient_person) where kind = 'kin_digest' and read_at is null do nothing`,
      [m.person],
    );
    const rows = await db.as(m.user).query<Row>("select * from my_notifications() where kind = 'kin_digest'");
    expect(rows).toHaveLength(2);
  });

  test('anonyme ou profil inactif : refusé', async () => {
    await expect(db.as(null).query('select * from my_notifications()')).rejects.toThrow(/permission denied/);
    const u = await db.createUser('+22799009999');
    await expect(db.as(u).query('select * from my_notifications()')).rejects.toThrow(/KW_FORBIDDEN/);
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths } from '../../src/lib/relations/catalog';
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
const nextPhone = () => `+2279700${String(++phoneSeq).padStart(4, '0')}`;

interface Member {
  user: string;
  person: string;
  profile: string;
}

async function register(given: string, invitation: string | null = null, registration: object = { village: 'Tin Abao' }) {
  const u = await db.createUser(nextPhone());
  const [{ id }] = await db
    .as(u)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb, null, $5) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Test' }]),
      'M',
      adultYear,
      JSON.stringify(registration),
      invitation,
    ]);
  await db.as(u).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user: u, person: person_id, profile: id };
}

async function member(given: string, role: 'member' | 'admin' = 'member'): Promise<Member> {
  const m = await register(given);
  await db.query("update profiles set status = 'approved', role = $2 where id = $1", [m.profile, role]);
  return m;
}

async function person(given: string | null, opts: { createdBy?: string; guardian?: string } = {}) {
  const [{ id }] = await db.query<{ id: string }>(
    'insert into persons (sex, is_placeholder, created_by, guardian_person_id) values ($1, $2, $3, $4) returning id',
    ['M', given === null, opts.createdBy ?? null, opts.guardian ?? null],
  );
  if (given !== null) {
    await db.query("insert into person_names (person_id, script, given_name, family_name) values ($1, 'latin', $2, 'Ag Test')", [
      id,
      given,
    ]);
  }
  return id;
}

const invite = (m: Member, p: string) =>
  db.as(m.user).query<{ token: string }>('select create_invitation($1) as token', [p]).then((r) => r[0].token);

describe('create_invitation', () => {
  test('jeton d’invitation créé par un proche, refusé pour un inconnu', async () => {
    const moussa = await member('Moussa');
    const stranger = await member('Inconnu');
    const cousin = await person('Aghali');
    await db.query("insert into close_family (person_id, relative_id, kind) values ($1, $2, 'cousin')", [moussa.person, cousin]);

    const token = await invite(moussa, cousin);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const [row] = await db.query<{ person_id: string; created_by: string; used_at: string | null }>(
      'select person_id, created_by, used_at from invitations where token = $1',
      [token],
    );
    expect(row).toEqual({ person_id: cousin, created_by: moussa.person, used_at: null });
    expect(await invite(moussa, cousin)).not.toBe(token);

    await expect(invite(stranger, cousin)).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('le créateur ou le gardien de la fiche peut inviter', async () => {
    const creator = await member('Createur');
    const guardian = await member('Gardien');
    const placeholder = await person(null, { createdBy: creator.person });
    const ward = await person('Pupille', { guardian: guardian.person });
    await expect(invite(creator, placeholder)).resolves.toBeTruthy();
    await expect(invite(guardian, ward)).resolves.toBeTruthy();
  });

  test('fiche qui a déjà un profil ou inconnue : KW_INVALID ; sans profil actif : KW_FORBIDDEN', async () => {
    const moussa = await member('Moussa');
    const other = await member('Autre');
    await db.query('update persons set created_by = $1 where id = $2', [moussa.person, other.person]);
    await expect(invite(moussa, other.person)).rejects.toThrow(/KW_INVALID/);
    await expect(invite(moussa, '00000000-0000-0000-0000-000000000001')).rejects.toThrow(/KW_INVALID/);
    const user = await db.createUser(nextPhone());
    await expect(
      db.as(user).query('select create_invitation($1)', [await person(null, { createdBy: moussa.person })]),
    ).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(db.as(null).query('select create_invitation($1)', [moussa.person])).rejects.toThrow(/permission denied/);
  });
});

describe('inscription avec invitation', () => {
  test('inscription avec jeton : la fiche proposée apparaît en tête des similaires', async () => {
    const admin = await member('Admin', 'admin');
    const moussa = await member('Moussa');
    // une fiche au nom très proche, et la fiche invitée au nom différent
    await person('Aghali');
    const placeholder = await person(null, { createdBy: moussa.person });
    const token = await invite(moussa, placeholder);

    const candidate = await register('Aghali', token, { village: 'In Gall', invited_person_id: moussa.person });
    const [{ registration }] = await db.query<{ registration: Record<string, string> }>(
      'select registration from profiles where id = $1',
      [candidate.profile],
    );
    expect(registration).toEqual({ village: 'In Gall', invited_person_id: placeholder });
    const [{ used_at }] = await db.query<{ used_at: string | null }>('select used_at from invitations where token = $1', [token]);
    expect(used_at).not.toBeNull();

    const [row] = await db
      .as(admin.user)
      .query<{ similar: { person: { id: string } }[] }>('select "similar" from admin_pending_profiles() where profile_id = $1', [
        candidate.profile,
      ]);
    expect(row.similar[0].person.id).toBe(placeholder);
    expect(row.similar.length).toBeGreaterThan(1);
    expect(row.similar.filter((s) => s.person.id === placeholder)).toHaveLength(1);
  });

  test('un client ne peut pas imposer invited_person_id sans jeton', async () => {
    const moussa = await member('Moussa');
    const candidate = await register('Ibrahim', null, { invited_person_id: moussa.person });
    const [{ registration }] = await db.query<{ registration: object }>('select registration from profiles where id = $1', [
      candidate.profile,
    ]);
    expect(registration).toEqual({});
  });

  test('jeton déjà utilisé ou inconnu : KW_INVALID, rien n’est créé', async () => {
    const moussa = await member('Moussa');
    const token = await invite(moussa, await person(null, { createdBy: moussa.person }));
    await register('Premier', token);
    await expect(register('Second', token)).rejects.toThrow(/KW_INVALID/);
    await expect(register('Troisieme', 'jeton-inconnu')).rejects.toThrow(/KW_INVALID/);
    const names = await db.query("select 1 from person_names where given_name in ('Second', 'Troisieme')");
    expect(names).toHaveLength(0);
  });
});

describe('suggest_merge', () => {
  test('notifie chaque admin approuvé ; fiche non « à compléter » refusée', async () => {
    const admin1 = await member('AdminUn', 'admin');
    const admin2 = await member('AdminDeux', 'admin');
    const moussa = await member('Moussa');
    const placeholder = await person(null, { createdBy: moussa.person });
    const existing = await person('Intalla');

    await db.as(moussa.user).query('select suggest_merge($1, $2)', [placeholder, existing]);
    const notes = await db.query<{ recipient_person: string; payload: object }>(
      "select recipient_person, payload from notifications where kind = 'merge_suggestion' and payload ->> 'placeholder' = $1",
      [placeholder],
    );
    expect(notes.map((n) => n.recipient_person).sort()).toEqual(
      expect.arrayContaining([admin1.person, admin2.person].sort()),
    );
    expect(notes.every((n) => JSON.stringify(n.payload) === JSON.stringify(notes[0].payload))).toBe(true);
    expect(notes[0].payload).toEqual({ placeholder, person: existing, suggested_by: moussa.person });

    await expect(db.as(moussa.user).query('select suggest_merge($1, $2)', [existing, placeholder])).rejects.toThrow(
      /KW_INVALID/,
    );
    await expect(db.as(moussa.user).query('select suggest_merge($1, $1)', [placeholder])).rejects.toThrow(/KW_INVALID/);
    const pending = await register('EnAttente');
    await expect(db.as(pending.user).query('select suggest_merge($1, $2)', [placeholder, existing])).rejects.toThrow(
      /KW_FORBIDDEN/,
    );
  });
});

describe('my_pending_requests', () => {
  test('porte le code de relation et la personne concernée', async () => {
    const aghali = await member('Aghali');
    const moussa = await member('Moussa');
    const [{ id: decl }] = await db
      .as(aghali.user)
      .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
        aghali.person,
        moussa.person,
        'brother',
        JSON.stringify(relationToPaths('brother', { targetId: moussa.person })),
      ]);
    const [row] = await db
      .as(moussa.user)
      .query<{ declaration_id: string; relation_code: string; subject: { id: string } }>(
        'select declaration_id, relation_code, subject from my_pending_requests()',
      );
    expect(row).toMatchObject({ declaration_id: decl, relation_code: 'brother', subject: { id: aghali.person } });
  });
});

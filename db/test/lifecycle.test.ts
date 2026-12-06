import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths, type RelationCode, type RelationOptions } from '../../src/lib/relations/catalog';
import { startTestDb, type TestDb } from './harness';

// I6 (déclarations bloquées, suppression de profil et demandes / pupilles) et I7 (le dernier
// profil supprimé emporte le compte et son numéro).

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

async function member(given: string, opts: { role?: 'member' | 'admin'; user?: string } = {}): Promise<Member> {
  const user = opts.user ?? (await db.createUser(`+2279800${String(++phoneSeq).padStart(4, '0')}`));
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given }]),
      'M',
      adultYear,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved', role = $2 where id = $1", [id, opts.role ?? 'member']);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id, profile: id };
}

async function person(guardian: string | null = null, birthYear: number | null = null): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    "insert into persons (sex, guardian_person_id, birth_year) values ('M', $1, $2) returning id",
    [guardian, birthYear],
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

async function openStep1(decl: string) {
  return (
    await db.query<{ recipient_person: string }>(
      "select recipient_person from confirmation_requests where declaration_id = $1 and step = 1 and status = 'open' order by recipient_person",
      [decl],
    )
  ).map((r) => r.recipient_person);
}

async function status(decl: string) {
  const [{ status: s }] = await db.query<{ status: string }>('select status from declarations where id = $1', [decl]);
  return s;
}

const deleteProfile = (m: Member) => db.as(m.user).query('select delete_my_profile($1)', [m.profile]);

async function notificationsOf(p: string, kind: string) {
  return db.query<{ payload: Record<string, unknown> }>(
    'select payload from notifications where recipient_person = $1 and kind = $2',
    [p, kind],
  );
}

// Les admins de chaque test sont suspendus à la fin, pour ne pas servir de garants aux suivants.
async function retireAdmins(...admins: Member[]) {
  await db.query("update profiles set status = 'suspended' where id = any($1)", [admins.map((a) => a.profile)]);
}

describe('I7 : suppression du dernier profil', () => {
  test('le compte (et son numéro) est supprimé', async () => {
    const m = await member('Seul');
    await deleteProfile(m);
    expect(await db.query('select 1 from auth.users where id = $1', [m.user])).toHaveLength(0);
    expect(await db.query('select 1 from accounts where user_id = $1', [m.user])).toHaveLength(0);
    // la fiche reste dans l'arbre
    expect(await db.query('select 1 from persons where id = $1', [m.person])).toHaveLength(1);
  });

  test('un autre profil sur le numéro : le compte reste', async () => {
    const a = await member('PremierProfil');
    const b = await member('SecondProfil', { user: a.user });
    await deleteProfile(b);
    expect(await db.query('select 1 from auth.users where id = $1', [a.user])).toHaveLength(1);
    expect(await db.query('select 1 from profiles where id = $1', [a.profile])).toHaveLength(1);
  });

  test('supprimer un utilisateur Auth supprime ses profils et son compte (cascade)', async () => {
    const m = await member('Cascade');
    await db.query('delete from auth.users where id = $1', [m.user]);
    expect(await db.query('select 1 from profiles where id = $1', [m.profile])).toHaveLength(0);
    expect(await db.query('select 1 from accounts where user_id = $1', [m.user])).toHaveLength(0);
  });
});

describe('I6 : suppression de profil, demandes et pupilles', () => {
  test('demande d’étape 1 adressée à la personne partie : réacheminée vers un autre garant', async () => {
    const admin = await member('AdminReroute', { role: 'admin' });
    const declarer = await member('DeclarantReroute');
    const target = await member('CibleReroute');
    const decl = await declare(declarer, target.person);
    expect(await openStep1(decl)).toEqual([target.person]);
    await deleteProfile(target);
    // la cible n'a plus de profil ni de gardien, le déclarant pas de famille proche : les admins
    expect(await openStep1(decl)).toEqual([admin.person]);
    expect(await notificationsOf(admin.person, 'confirmation_request')).toHaveLength(1);
    await retireAdmins(admin);
  });

  test('accord requis d’une personne partie : clos ; la déclaration reste confirmable par la cible', async () => {
    const declarer = await member('DeclarantAccord');
    const target = await member('CibleAccord');
    const via = await member('ViaAccord');
    const decl = await declare(declarer, target.person, 'nephew', { via: via.person });
    expect(await openStep1(decl)).toEqual([target.person, via.person].sort());
    await deleteProfile(via);
    expect(await openStep1(decl)).toEqual([target.person]);
    const [{ id }] = await db.query<{ id: string }>(
      "select id from confirmation_requests where declaration_id = $1 and recipient_person = $2 and status = 'open'",
      [decl, target.person],
    );
    await db.as(target.user).query('select answer_request($1, true, null)', [id]);
    expect(await status(decl)).toBe('confirmed');
  });

  test('pupille : la garde passe à l’autre parent (profil approuvé), prévenu', async () => {
    const guardian = await member('GardienParti');
    const otherParent = await member('AutreParent');
    const child = await person(guardian.person, new Date().getFullYear() - 8);
    await parentOf(guardian.person, child);
    await parentOf(otherParent.person, child);
    await deleteProfile(guardian);
    const [{ g }] = await db.query<{ g: string | null }>('select guardian_person_id as g from persons where id = $1', [child]);
    expect(g).toBe(otherParent.person);
    expect(await notificationsOf(otherParent.person, 'guardianship_transferred')).toEqual([
      { payload: { person_id: child } },
    ]);
  });

  test('pupille sans proche membre : signalée aux admins', async () => {
    const admin = await member('AdminPupilles', { role: 'admin' });
    const guardian = await member('GardienSeul');
    const ward = await person(guardian.person);
    await deleteProfile(guardian);
    const [{ g }] = await db.query<{ g: string | null }>('select guardian_person_id as g from persons where id = $1', [ward]);
    expect(g).toBeNull();
    expect(await notificationsOf(admin.person, 'wards_without_guardian')).toEqual([{ payload: { persons: [ward] } }]);
    await retireAdmins(admin);
  });
});

describe('I6 : déclarations bloquées (admins)', () => {
  test('déclaration d’un admin seul : listée, décidée par un autre admin, jamais par lui-même', async () => {
    const soleAdmin = await member('AdminDeclarant', { role: 'admin' });
    const fiche = await person(); // fiche sans compte ni gardien
    const decl = await declare(soleAdmin, fiche);
    expect(await openStep1(decl)).toEqual([]);

    const stuck = await db
      .as(soleAdmin.user)
      .query<{ declaration: { id: string }; can_decide: boolean }>('select declaration, can_decide from admin_stuck_declarations()');
    expect(stuck.find((s) => s.declaration.id === decl)?.can_decide).toBe(false);
    await expect(
      db.as(soleAdmin.user).query('select admin_decide_declaration($1, true, null)', [decl]),
    ).rejects.toThrow(/KW_FORBIDDEN/);

    const second = await member('SecondAdmin', { role: 'admin' });
    const seen = await db
      .as(second.user)
      .query<{ declaration: { id: string }; can_decide: boolean }>('select declaration, can_decide from admin_stuck_declarations()');
    expect(seen.find((s) => s.declaration.id === decl)?.can_decide).toBe(true);
    await db.as(second.user).query('select admin_decide_declaration($1, true, $2)', [decl, 'vérifié']);
    expect(await status(decl)).toBe('confirmed');
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int as n from relationships where declaration_id = $1 and status <> 'confirmed'",
      [decl],
    );
    expect(n).toBe(0);
    expect(await notificationsOf(soleAdmin.person, 'declaration_decided')).toEqual([
      { payload: { declaration_id: decl, confirmed: true, note: 'vérifié' } },
    ]);
    // double clic : sans effet
    await db.as(second.user).query('select admin_decide_declaration($1, false, null)', [decl]);
    expect(await status(decl)).toBe('confirmed');
    await retireAdmins(soleAdmin, second);
  });

  test('rejet : liens supprimés ; demande encore ouverte → KW_INVALID ; non-admin → KW_FORBIDDEN', async () => {
    const admin = await member('AdminRejet', { role: 'admin' });
    const declarer = await member('DeclarantRejet');
    const target = await member('CibleRejet');
    const open = await declare(declarer, target.person);
    await expect(db.as(admin.user).query('select admin_decide_declaration($1, true, null)', [open])).rejects.toThrow(
      /KW_INVALID/,
    );
    await expect(db.as(declarer.user).query('select admin_stuck_declarations()')).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(
      db.as(declarer.user).query('select admin_decide_declaration($1, true, null)', [open]),
    ).rejects.toThrow(/KW_FORBIDDEN/);

    await db.query("update confirmation_requests set status = 'superseded' where declaration_id = $1", [open]);
    await db.as(admin.user).query('select admin_decide_declaration($1, false, null)', [open]);
    expect(await status(open)).toBe('rejected');
    expect(await db.query('select 1 from relationships where declaration_id = $1', [open])).toHaveLength(0);
    await retireAdmins(admin);
  });
});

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

interface Member {
  user: string;
  person: string;
  profile: string;
}

/** Compte (ou compte existant) + profil approuvé et sélectionné. */
async function member(given: string, user?: string, pin: string | null = null): Promise<Member> {
  const u = user ?? (await db.createUser(`+2279700${String(++phoneSeq).padStart(4, '0')}`));
  const [{ id }] = await db
    .as(u)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb, $5) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Test' }]),
      'M',
      adultYear,
      JSON.stringify({ city: `Ville-${given}` }),
      pin,
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(u).query('select switch_profile($1, $2)', [id, pin]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user: u, person: person_id, profile: id };
}

function declareBrother(m: Member, target: string) {
  return db
    .as(m.user)
    .query<{ id: string }>('select submit_declaration($1, $2, $3, $4::jsonb) as id', [
      m.person,
      target,
      'brother',
      JSON.stringify(relationToPaths('brother', { targetId: target })),
    ])
    .then((rows) => rows[0].id);
}

interface Export {
  person: { id: string };
  names: { given_name: string }[];
  private: { phone: string } | null;
  visibility: { phone: string } | null;
  links: { from_person: string; to_person: string; status: string }[];
  declarations: { id: string }[];
  notifications: { kind: string }[];
}

describe('export_my_data', () => {
  test('export contient fiche, liens et déclarations', async () => {
    const a = await member('Aghali');
    const b = await member('Moussa');
    const decl = await declareBrother(a, b.person);
    await db.as(a.user).query('select update_private($1, $2::jsonb)', [a.person, '{"phone": "+22790111111"}']);
    await db.as(a.user).query('select update_visibility($1, $2::jsonb)', [a.person, '{"phone": "none"}']);

    const [{ data }] = await db.as(a.user).query<{ data: Export }>('select export_my_data() as data');
    expect(data.person.id).toBe(a.person);
    expect(data.names[0].given_name).toBe('Aghali');
    expect(data.private?.phone).toBe('+22790111111');
    expect(data.visibility?.phone).toBe('none');
    expect(data.links.length).toBeGreaterThan(0);
    expect(data.links.every((l) => l.to_person === a.person || l.from_person === a.person)).toBe(true);
    expect(data.declarations.map((d) => d.id)).toEqual([decl]);

    const [{ data: forB }] = await db.as(b.user).query<{ data: Export }>('select export_my_data() as data');
    expect(forB.declarations.map((d) => d.id)).toEqual([decl]);
    expect(forB.notifications.map((n) => n.kind)).toContain('confirmation_request');
  });

  test('export réservé à l’intéressé et à son gardien', async () => {
    const a = await member('Aghali');
    const other = await member('Autre');
    const [{ id: ward }] = await db.query<{ id: string }>(
      "insert into persons (sex, guardian_person_id) values ('F', $1) returning id",
      [a.person],
    );
    await expect(db.as(other.user).query('select export_my_data($1)', [a.person])).rejects.toThrow(/KW_FORBIDDEN/);
    const [{ data }] = await db.as(a.user).query<{ data: Export }>('select export_my_data($1) as data', [ward]);
    expect(data.person.id).toBe(ward);
    await expect(db.as(null).query('select export_my_data()')).rejects.toThrow(/permission denied/);
  });
});

describe('delete_my_profile', () => {
  test('suppression : fiche conservée sans données privées, audit anonymisé', async () => {
    const a = await member('Effacelui');
    const b = await member('Moussa');
    await declareBrother(b, a.person); // a reçoit une notification
    await db.as(a.user).query('select update_private($1, $2::jsonb)', [a.person, '{"phone": "+22790222222"}']);
    await db.as(a.user).query('select update_visibility($1, $2::jsonb)', [a.person, '{"phone": "all"}']);
    await db.as(a.user).query('select update_person($1, $2::jsonb)', [a.person, '{"photo_path": "x/photo.jpg"}']);

    await db.as(a.user).query('select delete_my_profile($1)', [a.profile]);

    const [p] = await db.query<{ photo_path: string | null; guardian_person_id: string | null }>(
      'select photo_path, guardian_person_id from persons where id = $1',
      [a.person],
    );
    expect(p).toEqual({ photo_path: null, guardian_person_id: null });
    const names = await db.query<{ given_name: string }>('select given_name from person_names where person_id = $1', [a.person]);
    expect(names.map((n) => n.given_name)).toEqual(['Effacelui']);
    expect(await db.query('select 1 from person_private where person_id = $1', [a.person])).toHaveLength(0);
    expect(await db.query('select 1 from visibility_settings where person_id = $1', [a.person])).toHaveLength(0);
    expect(await db.query('select 1 from notifications where recipient_person = $1', [a.person])).toHaveLength(0);
    expect(await db.query('select 1 from profiles where id = $1', [a.profile])).toHaveLength(0);
    const [{ active }] = await db.query<{ active: string | null }>(
      'select active_profile_id as active from accounts where user_id = $1',
      [a.user],
    );
    expect(active).toBeNull();
    // les liens restent dans l'arbre
    expect((await db.query('select 1 from relationships where $1 in (from_person, to_person)', [a.person])).length).toBeGreaterThan(0);

    // audit : plus aucune donnée de la personne
    const leaks = await db.query(
      "select id from audit_log where concat(before::text, after::text) ~ '22790222222|Effacelui|photo\\.jpg'",
    );
    expect(leaks).toHaveLength(0);
    const rows = await db.query<{ before: unknown; after: unknown }>(
      "select before, after from audit_log where row_id = $1 and table_name in ('persons', 'person_private', 'visibility_settings')",
      [a.person],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      for (const v of [r.before, r.after]) {
        if (v !== null) expect(v).toEqual({ anonymized: true });
      }
    }
    // l'audit de Moussa est intact
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int as n from audit_log where table_name = 'person_names' and after ->> 'given_name' = 'Moussa'",
    );
    expect(n).toBeGreaterThan(0);
  });

  test('suppression après rattachement : l’historique d’avant la fusion est anonymisé aussi', async () => {
    const admin = await member('Administrateur');
    await db.query("update profiles set role = 'admin' where id = $1", [admin.profile]);
    const [{ id: existing }] = await db.query<{ id: string }>("insert into persons (sex) values ('M') returning id");
    await db.query("insert into person_names (person_id, script, given_name) values ($1, 'latin', 'Ancienfiche')", [existing]);
    await db.query("insert into person_private (person_id, city) values ($1, 'Villeancienne')", [existing]);
    const user = await db.createUser('+22797999999');
    const [{ id: profile }] = await db
      .as(user)
      .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
        JSON.stringify([{ script: 'latin', given_name: 'Nouveaunom' }]),
        'M',
        adultYear,
        JSON.stringify({ city: 'Villeinscription' }),
      ]);
    await db.as(user).query('select switch_profile($1, null)', [profile]);
    await db.as(admin.user).query('select admin_decide_profile($1, true, $2)', [profile, existing]);

    await db.as(user).query('select delete_my_profile($1)', [profile]);

    const leaks = await db.query(
      "select id from audit_log where concat(before::text, after::text) ~ 'Villeinscription|Villeancienne|Nouveaunom|Ancienfiche'",
    );
    expect(leaks).toHaveLength(0);
  });

  test('suppression : seulement un profil du compte, sélectionné ou sans PIN', async () => {
    const a = await member('Aghali');
    const other = await member('Autre');
    await expect(db.as(other.user).query('select delete_my_profile($1)', [a.profile])).rejects.toThrow(/KW_FORBIDDEN/);

    // second profil sur le même numéro, protégé par PIN : le profil actif ne peut pas le supprimer
    const sibling = await member('Frere', a.user, '1234');
    await db.as(a.user).query('select switch_profile($1, null)', [a.profile]);
    await expect(db.as(a.user).query('select delete_my_profile($1)', [sibling.profile])).rejects.toThrow(/KW_FORBIDDEN/);

    // profil sans PIN non sélectionné : supprimable, le profil actif reste actif
    const third = await member('Troisieme', a.user);
    await db.as(a.user).query('select switch_profile($1, null)', [a.profile]);
    await db.as(a.user).query('select delete_my_profile($1)', [third.profile]);
    const [{ active }] = await db.query<{ active: string }>('select active_profile_id as active from accounts where user_id = $1', [
      a.user,
    ]);
    expect(active).toBe(a.profile);
    expect(await db.query('select 1 from profiles where id = $1', [third.profile])).toHaveLength(0);
  });
});

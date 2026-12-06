import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestDb, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
});
afterAll(async () => {
  await db.stop();
});

const thisYear = new Date().getFullYear();
const adultYear = thisYear - 30;
let phoneSeq = 0;

interface Member {
  user: string;
  person: string;
  profile: string;
}

/** Profil approuvé et sélectionné ; nouveau compte sauf si `user` est fourni. */
async function member(
  given: string,
  opts: { role?: 'member' | 'admin'; user?: string; status?: string } = {},
): Promise<Member> {
  const user = opts.user ?? (await db.createUser(`+2279500${String(++phoneSeq).padStart(4, '0')}`));
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given, family_name: 'Ag Test' }]),
      'M',
      adultYear,
      '{}',
    ]);
  await db.query('update profiles set status = $2, role = $3 where id = $1', [
    id,
    opts.status ?? 'approved',
    opts.role ?? 'member',
  ]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id, profile: id };
}

/** Fiche sans compte, créée directement (superuser). */
async function person(opts: { guardian?: string; birthYear?: number } = {}): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    "insert into persons (sex, guardian_person_id, birth_year) values ('M', $1, $2) returning id",
    [opts.guardian ?? null, opts.birthYear ?? null],
  );
  return id;
}

async function parentOf(parent: string, child: string, status = 'confirmed') {
  await db.query("insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, $3)", [
    parent,
    child,
    status,
  ]);
}

function updatePrivate(m: Member, p: string, fields: object) {
  return db.as(m.user).query('select update_private($1, $2::jsonb)', [p, JSON.stringify(fields)]);
}

function updateVisibility(m: Member, p: string, settings: object) {
  return db.as(m.user).query('select update_visibility($1, $2::jsonb)', [p, JSON.stringify(settings)]);
}

function updatePerson(m: Member, p: string, fields: object) {
  return db.as(m.user).query('select update_person($1, $2::jsonb)', [p, JSON.stringify(fields)]);
}

interface Card {
  id: string;
  sex: string | null;
  names: { script: string; given_name: string; family_name: string | null }[];
  is_deceased: boolean;
  is_placeholder: boolean;
  photo_path: string | null;
  birth_year: number | null;
  phone: string | null;
  birth_date: string | null;
  city: string | null;
  country: string | null;
  extra_photos: string[] | null;
}

async function card(viewer: Member | null, p: string): Promise<Card | undefined> {
  const [row] = await db
    .as(viewer?.user ?? null)
    .query<Card>("select *, to_char(birth_date, 'YYYY-MM-DD') as birth_date from person_card where id = $1", [p]);
  return row;
}

/**
 * gg ─┬─ g1 ── p1 ─┬─ owner
 *     │            └─ sibling (famille proche)
 *     └─ g2 ── p2 ─── cousin2 (cousin au 2e degré : hors famille proche)
 */
async function family() {
  const owner = await member('Owner');
  const sibling = await member('Sibling');
  const cousin2 = await member('Cousin2');
  const gg = await person();
  const g1 = await person();
  const g2 = await person();
  const p1 = await person();
  const p2 = await person();
  await parentOf(gg, g1);
  await parentOf(gg, g2);
  await parentOf(g1, p1);
  await parentOf(g2, p2);
  await parentOf(p1, owner.person);
  await parentOf(p1, sibling.person);
  await parentOf(p2, cousin2.person);
  await updatePrivate(owner, owner.person, {
    phone: '+22790000001',
    birth_date: `${adultYear}-03-14`,
    city: 'Agadez',
    country: 'NE',
    extra_photos: [`${owner.person}/a.jpg`],
  });
  return { owner, sibling, cousin2 };
}

describe('person_card', () => {
  test('téléphone visible par la famille proche, masqué pour un cousin au 2e degré', async () => {
    const { owner, sibling, cousin2 } = await family();

    expect((await card(sibling, owner.person))!.phone).toBe('+22790000001');
    expect((await card(sibling, owner.person))!.birth_date).toBe(`${adultYear}-03-14`);
    expect((await card(sibling, owner.person))!.extra_photos).toEqual([`${owner.person}/a.jpg`]);
    const far = (await card(cousin2, owner.person))!;
    expect(far.phone).toBeNull();
    expect(far.birth_date).toBeNull();
    expect(far.extra_photos).toBeNull();
    expect(far.names).toEqual([{ script: 'latin', given_name: 'Owner', family_name: 'Ag Test' }]);
    expect(far.birth_year).toBe(adultYear);
    expect((await card(owner, owner.person))!.phone).toBe('+22790000001');
  });

  test('ville visible par tous par défaut', async () => {
    const { owner } = await family();
    const stranger = await member('Stranger');
    const c = (await card(stranger, owner.person))!;
    expect(c.city).toBe('Agadez');
    expect(c.country).toBe('NE');
    expect(c.phone).toBeNull();

    await updateVisibility(owner, owner.person, { city: 'close' });
    const after = (await card(stranger, owner.person))!;
    expect(after.city).toBeNull();
    expect(after.country).toBeNull();
  });

  test('réglage none : seul l’intéressé et son gardien voient', async () => {
    const { owner, sibling } = await family();
    await updateVisibility(owner, owner.person, { phone: 'none' });
    expect((await card(owner, owner.person))!.phone).toBe('+22790000001');
    expect((await card(sibling, owner.person))!.phone).toBeNull();

    // fiche sous tutelle : le gardien voit, l'autre parent (famille proche) non, l'admin oui
    const guardian = await member('Guardian');
    const otherParent = await member('OtherParent');
    const admin = await member('Admin', { role: 'admin' });
    const ward = await person({ guardian: guardian.person });
    await parentOf(guardian.person, ward);
    await parentOf(otherParent.person, ward);
    await updatePrivate(guardian, ward, { phone: '+22790000002' });
    await updateVisibility(guardian, ward, { phone: 'none' });
    expect((await card(guardian, ward))!.phone).toBe('+22790000002');
    expect((await card(otherParent, ward))!.phone).toBeNull();
    expect((await card(admin, ward))!.phone).toBe('+22790000002');
  });

  test('mineur : réglage all traité comme close', async () => {
    const guardian = await member('Guardian');
    const stranger = await member('Stranger');
    const minor = await person({ guardian: guardian.person, birthYear: thisYear - 10 });
    await parentOf(guardian.person, minor);
    await updatePrivate(guardian, minor, { city: 'Tahoua', phone: '+22790000003' });
    await updateVisibility(guardian, minor, { city: 'all', phone: 'all' });
    expect((await card(stranger, minor))!.city).toBeNull();
    expect((await card(stranger, minor))!.phone).toBeNull();
    expect((await card(guardian, minor))!.city).toBe('Tahoua');

    // la date de naissance précise l'emporte sur l'année
    const adultByYear = await person({ guardian: guardian.person, birthYear: thisYear - 18 });
    const birthday = new Date();
    birthday.setFullYear(thisYear - 18);
    birthday.setDate(birthday.getDate() + 7);
    await updatePrivate(guardian, adultByYear, { city: 'Zinder', birth_date: birthday.toISOString().slice(0, 10) });
    expect((await card(stranger, adultByYear))!.city).toBeNull();
    await updatePrivate(guardian, adultByYear, { birth_date: `${thisYear - 19}-01-01` });
    expect((await card(stranger, adultByYear))!.city).toBe('Zinder');
  });

  test('lien seulement déclaré ne donne aucun accès aux champs close', async () => {
    const { owner } = await family();
    const declaredFather = await member('DeclaredFather');
    await parentOf(declaredFather.person, owner.person, 'declared');
    const c = (await card(declaredFather, owner.person))!;
    expect(c.phone).toBeNull();
    expect(c.birth_date).toBeNull();
    expect(c.city).toBe('Agadez');
  });

  test('deux profils du même numéro ne voient pas les champs none l’un de l’autre', async () => {
    const a = await member('ProfilA');
    const b = await member('ProfilB', { user: a.user });
    await db.as(a.user).query('select switch_profile($1, null)', [a.profile]);
    await updatePrivate(a, a.person, { birth_date: `${adultYear}-05-01`, phone: '+22790000004' });
    await updateVisibility(a, a.person, { birth_date: 'none', phone: 'none' });
    expect((await card(a, a.person))!.birth_date).toBe(`${adultYear}-05-01`);

    await db.as(a.user).query('select switch_profile($1, null)', [b.profile]);
    const seenByB = (await card(b, a.person))!;
    expect(seenByB.birth_date).toBeNull();
    expect(seenByB.phone).toBeNull();
    // et B ne peut pas modifier les réglages de A
    await expect(updateVisibility(b, a.person, { phone: 'all' })).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(updatePrivate(b, a.person, { phone: '0' })).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('profil non actif ou anonyme : aucune ligne', async () => {
    const { owner } = await family();
    const pending = await member('Pending', { status: 'pending' });
    const suspended = await member('Suspended', { status: 'suspended' });
    for (const viewer of [pending, suspended]) {
      expect(await db.as(viewer.user).query('select * from person_card')).toEqual([]);
    }
    expect(await db.as(null).query('select * from person_card')).toEqual([]);
    expect(await card(owner, owner.person)).toBeDefined();
  });

  test('accès direct à person_private refusé', async () => {
    const { owner } = await family();
    await expect(db.as(owner.user).query('select * from person_private')).rejects.toThrow(/permission denied/);
    await expect(db.as(owner.user).query('select * from visibility_settings')).rejects.toThrow(/permission denied/);
    await expect(
      db.as(owner.user).query("update person_private set phone = 'x' where person_id = $1", [owner.person]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.as(null).query('select * from person_private')).rejects.toThrow(/permission denied/);
    await expect(
      db.as(owner.user).query("select can_see($1, $1, 'none')", [owner.person]),
    ).rejects.toThrow(/permission denied/);
  });

  test('persons.birth_date n’existe plus (seule la date de person_private compte)', async () => {
    const [row] = await db.query<{ n: number }>(
      "select count(*)::int as n from information_schema.columns where table_name = 'persons' and column_name = 'birth_date'",
    );
    expect(row.n).toBe(0);
  });
});

describe('can_see', () => {
  test('niveaux all / close / none et admin', async () => {
    const { owner, sibling, cousin2 } = await family();
    const admin = await member('Admin', { role: 'admin' });
    const see = async (viewer: string | null, level: string) => {
      const [{ ok }] = await db.query<{ ok: boolean }>('select can_see($1, $2, $3) as ok', [viewer, owner.person, level]);
      return ok;
    };
    expect(await see(cousin2.person, 'all')).toBe(true);
    expect(await see(null, 'all')).toBe(false);
    expect(await see(sibling.person, 'close')).toBe(true);
    expect(await see(cousin2.person, 'close')).toBe(false);
    expect(await see(sibling.person, 'none')).toBe(false);
    expect(await see(owner.person, 'none')).toBe(true);
    expect(await see(admin.person, 'none')).toBe(true);
  });
});

describe('réglages', () => {
  test('valeurs et champs invalides refusés', async () => {
    const m = await member('Invalid');
    await expect(updateVisibility(m, m.person, { phone: 'friends' })).rejects.toThrow(/KW_INVALID/);
    await expect(updateVisibility(m, m.person, { shoe_size: 'all' })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePrivate(m, m.person, { birth_date: 'pas une date' })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePrivate(m, m.person, { shoe_size: '42' })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePrivate(m, m.person, { extra_photos: 'a.jpg' })).rejects.toThrow(/KW_INVALID/);
  });

  test('modifications tracées dans audit_log', async () => {
    const m = await member('Audited');
    await updatePrivate(m, m.person, { phone: '+22790000005' });
    await updateVisibility(m, m.person, { phone: 'none' });
    const rows = await db.query<{ table_name: string }>(
      "select table_name from audit_log where row_id = $1 and table_name in ('person_private', 'visibility_settings')",
      [m.person],
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual(['person_private', 'visibility_settings']);

    await updatePerson(m, m.person, { names: [{ script: 'latin', given_name: 'Renamed' }] });
    const names = await db.query<{ action: string }>(
      "select action from audit_log where table_name = 'person_names' and (after ->> 'person_id')::uuid = $1 and action = 'insert' and after ->> 'given_name' = 'Renamed'",
      [m.person],
    );
    expect(names).toHaveLength(1);
  });
});

describe('update_person', () => {
  test('update_person refusé à un non-gardien', async () => {
    const guardian = await member('Guardian');
    const stranger = await member('Stranger');
    const ward = await person({ guardian: guardian.person });
    await expect(updatePerson(stranger, ward, { birth_year: 1990 })).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(updatePerson(stranger, guardian.person, { birth_year: 1990 })).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(db.as(null).query("select update_person($1, '{}'::jsonb)", [ward])).rejects.toThrow(
      /permission denied/,
    );
    const pending = await member('Pending', { status: 'pending' });
    await expect(updatePerson(pending, pending.person, { birth_year: 1990 })).rejects.toThrow(/KW_FORBIDDEN/);
  });

  test('intéressé, gardien et admin peuvent modifier ; noms remplacés', async () => {
    const guardian = await member('Guardian');
    const admin = await member('Admin', { role: 'admin' });
    const ward = await person({ guardian: guardian.person });

    await updatePerson(guardian, ward, {
      names: [
        { script: 'latin', given_name: 'Moussa', family_name: 'Ag Alhassane' },
        { script: 'arabic', given_name: 'موسى' },
      ],
      birth_year: 1950,
      death_year: 2020,
      is_deceased: true,
      photo_path: `${ward}/portrait.jpg`,
    });
    const c = (await card(guardian, ward))!;
    expect(c.names).toEqual([
      { script: 'arabic', given_name: 'موسى', family_name: null },
      { script: 'latin', given_name: 'Moussa', family_name: 'Ag Alhassane' },
    ]);
    expect(c.birth_year).toBe(1950);
    expect(c.is_deceased).toBe(true);
    expect(c.photo_path).toBe(`${ward}/portrait.jpg`);
    const [{ death_year }] = await db.query<{ death_year: number }>('select death_year from persons where id = $1', [
      ward,
    ]);
    expect(death_year).toBe(2020);

    await updatePerson(admin, ward, { birth_year: 1951 });
    await updatePerson(guardian, guardian.person, { photo_path: null });
    expect((await card(admin, ward))!.birth_year).toBe(1951);

    await expect(updatePerson(guardian, ward, { names: [] })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePerson(guardian, ward, { names: [{ script: 'latin', given_name: ' ' }] })).rejects.toThrow(
      /KW_INVALID/,
    );
    await expect(updatePerson(guardian, ward, { sex: 'X' })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePerson(guardian, ward, { eye_color: 'brown' })).rejects.toThrow(/KW_INVALID/);
    await expect(updatePerson(guardian, ward, { birth_year: 'old' })).rejects.toThrow(/KW_INVALID/);
  });

  test('changer le sexe d’un parent confirmé : admin seulement', async () => {
    const parent = await member('Parent');
    const admin = await member('Admin', { role: 'admin' });
    const child = await person();
    await parentOf(parent.person, child);
    await updatePerson(parent, parent.person, { sex: 'M' }); // inchangé : permis
    await expect(updatePerson(parent, parent.person, { sex: 'F' })).rejects.toThrow(/KW_FORBIDDEN/);
    await updatePerson(admin, parent.person, { sex: 'F' });
    expect((await card(admin, parent.person))!.sex).toBe('F');

    const childless = await member('Childless');
    await updatePerson(childless, childless.person, { sex: 'F' });
    expect((await card(childless, childless.person))!.sex).toBe('F');
  });

  test('kw_can_edit_person (politique du bucket photos)', async () => {
    const guardian = await member('Guardian');
    const stranger = await member('Stranger');
    const admin = await member('Admin', { role: 'admin' });
    const ward = await person({ guardian: guardian.person });
    const can = async (m: Member | null, p: string) => {
      const [{ ok }] = await db.as(m?.user ?? null).query<{ ok: boolean }>('select kw_can_edit_person($1) as ok', [p]);
      return ok;
    };
    expect(await can(guardian, ward)).toBe(true);
    expect(await can(guardian, guardian.person)).toBe(true);
    expect(await can(admin, ward)).toBe(true);
    expect(await can(stranger, ward)).toBe(false);
  });
});

/** Donne à une fiche sous tutelle son propre profil approuvé (la pupille reprend le contrôle). */
async function approveWard(ward: string): Promise<Member> {
  const user = await db.createUser(`+2279500${String(++phoneSeq).padStart(4, '0')}`);
  const [{ id }] = await db.query<{ id: string }>(
    "insert into profiles (user_id, person_id, status, consent_at) values ($1, $2, 'approved', now()) returning id",
    [user, ward],
  );
  await db.as(user).query('select switch_profile($1, null)', [id]);
  return { user, person: ward, profile: id };
}

describe('pupille approuvée : fin des droits du gardien', () => {
  test('le gardien ne peut plus modifier ni voir les champs none', async () => {
    const guardian = await member('Guardian');
    const ward = await person({ guardian: guardian.person, birthYear: adultYear });
    await updatePrivate(guardian, ward, { phone: '+22790000006' });
    await updateVisibility(guardian, ward, { phone: 'none' });
    expect((await card(guardian, ward))!.phone).toBe('+22790000006');

    const me = await approveWard(ward);
    expect((await card(guardian, ward))!.phone).toBeNull();
    expect((await card(me, ward))!.phone).toBe('+22790000006');
    await expect(updatePerson(guardian, ward, { birth_year: 1990 })).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(updatePrivate(guardian, ward, { phone: '0' })).rejects.toThrow(/KW_FORBIDDEN/);
    await expect(updateVisibility(guardian, ward, { phone: 'all' })).rejects.toThrow(/KW_FORBIDDEN/);
    const [{ ok }] = await db.as(guardian.user).query<{ ok: boolean }>('select kw_can_edit_person($1) as ok', [ward]);
    expect(ok).toBe(false);
    // l'intéressé, lui, peut
    await updatePerson(me, ward, { birth_year: adultYear - 1 });
    await updateVisibility(me, ward, { phone: 'close' });
  });
});

describe('kw_can_read_photo (lecture du bucket photos)', () => {
  async function canRead(viewer: Member, name: string) {
    const [{ ok }] = await db.as(viewer.user).query<{ ok: boolean }>('select kw_can_read_photo($1) as ok', [name]);
    return ok;
  }

  test('photo de profil lisible par tout membre actif, autres fichiers selon le réglage photos', async () => {
    const { owner, sibling, cousin2 } = await family();
    const profile = `${owner.person}/profil.jpg`;
    const other = `${owner.person}/a.jpg`;
    await updatePerson(owner, owner.person, { photo_path: profile });

    expect(await canRead(cousin2, profile)).toBe(true);
    expect(await canRead(cousin2, other)).toBe(false);
    expect(await canRead(sibling, profile)).toBe(true);
    expect(await canRead(sibling, other)).toBe(true);
    expect(await canRead(owner, other)).toBe(true);

    await updateVisibility(owner, owner.person, { photos: 'all' });
    expect(await canRead(cousin2, other)).toBe(true);

    // noms mal formés
    expect(await canRead(sibling, 'pas-un-uuid/a.jpg')).toBe(false);
    expect(await canRead(sibling, owner.person)).toBe(false);
    const [{ ok }] = await db.as(sibling.user).query<{ ok: boolean }>('select kw_can_read_photo(null) as ok');
    expect(ok).toBe(false);
  });

  test('photo supplémentaire d’un mineur : jamais lisible hors famille proche, même réglée à all', async () => {
    const guardian = await member('Guardian');
    const stranger = await member('Stranger');
    const minor = await person({ guardian: guardian.person, birthYear: thisYear - 10 });
    await updateVisibility(guardian, minor, { photos: 'all' });
    expect(await canRead(stranger, `${minor}/extra.jpg`)).toBe(false);
    expect(await canRead(guardian, `${minor}/extra.jpg`)).toBe(true);
  });

  test('photo de profil d’un mineur : famille proche et gardien seulement (fichier et person_card)', async () => {
    const guardian = await member('GuardianP');
    const stranger = await member('StrangerP');
    const minor = await person({ guardian: guardian.person, birthYear: thisYear - 10 });
    const portrait = `${minor}/portrait.jpg`;
    await updatePerson(guardian, minor, { photo_path: portrait });
    expect(await canRead(stranger, portrait)).toBe(false);
    expect(await canRead(guardian, portrait)).toBe(true);
    expect((await card(stranger, minor))!.photo_path).toBeNull();
    expect((await card(guardian, minor))!.photo_path).toBe(portrait);
    // devenu majeur (année de naissance connue) : règle normale, visible de tout membre
    await db.query('update persons set birth_year = $2 where id = $1', [minor, thisYear - 30]);
    expect(await canRead(stranger, portrait)).toBe(true);
    expect((await card(stranger, minor))!.photo_path).toBe(portrait);
  });

  test('profil en attente : rien de lisible', async () => {
    const { owner } = await family();
    await updatePerson(owner, owner.person, { photo_path: `${owner.person}/profil.jpg` });
    const pending = await member('Pending', { status: 'pending' });
    expect(await canRead(pending, `${owner.person}/profil.jpg`)).toBe(false);
    expect(await canRead(pending, `${owner.person}/a.jpg`)).toBe(false);
  });
});

describe('get_tree_window', () => {
  test('les fiches de la fenêtre sont celles de person_card (champs masqués compris)', async () => {
    const { owner, sibling, cousin2 } = await family();
    const [{ w: near }] = await db
      .as(sibling.user)
      .query<{ w: { persons: Card[] } }>('select get_tree_window($1, 1, 0) as w', [owner.person]);
    const fromNear = near.persons.find((p) => p.id === owner.person)!;
    expect(fromNear.phone).toBe('+22790000001');
    expect(fromNear.city).toBe('Agadez');
    expect(fromNear.photo_path).toBeNull();

    const [{ w: far }] = await db
      .as(cousin2.user)
      .query<{ w: { persons: Card[] } }>('select get_tree_window($1, 1, 0) as w', [owner.person]);
    const fromFar = far.persons.find((p) => p.id === owner.person)!;
    expect(fromFar.phone).toBeNull();
    expect(fromFar.city).toBe('Agadez');
    expect(Object.keys(fromFar).sort()).toEqual(
      [
        'id', 'sex', 'names', 'is_deceased', 'is_placeholder', 'photo_path', 'birth_year',
        'phone', 'birth_date', 'city', 'country', 'extra_photos',
      ].sort(),
    );
  });
});

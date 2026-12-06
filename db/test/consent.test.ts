import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { relationToPaths, type RelationCode, type RelationOptions } from '../../src/lib/relations/catalog';
import { startTestDb, type TestDb } from './harness';

// C2 : une déclaration ne relie à l'arbre un membre existant (autre que la cible et le déclarant)
// qu'avec son accord. Le parent de la cible réutilisé (R7) reste sans accord : la cible se porte garante.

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
}

async function member(given: string, sex: 'M' | 'F' = 'M'): Promise<Member> {
  const user = await db.createUser(`+2279700${String(++phoneSeq).padStart(4, '0')}`);
  const [{ id }] = await db
    .as(user)
    .query<{ id: string }>('select register_profile($1::jsonb, $2, $3, $4::jsonb) as id', [
      JSON.stringify([{ script: 'latin', given_name: given }]),
      sex,
      adultYear,
      '{}',
    ]);
  await db.query("update profiles set status = 'approved' where id = $1", [id]);
  await db.as(user).query('select switch_profile($1, null)', [id]);
  const [{ person_id }] = await db.query<{ person_id: string }>('select person_id from profiles where id = $1', [id]);
  return { user, person: person_id };
}

async function person(sex: 'M' | 'F' = 'M', guardian: string | null = null): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    'insert into persons (sex, guardian_person_id) values ($1, $2) returning id',
    [sex, guardian],
  );
  return id;
}

async function parentOf(parent: string, child: string) {
  await db.query(
    "insert into relationships (kind, from_person, to_person, status) values ('parent_of', $1, $2, 'confirmed')",
    [parent, child],
  );
}

function declare(m: Member, target: string, code: RelationCode, opts: RelationOptions = {}) {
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

async function openRequest(decl: string, recipient: string) {
  const [r] = await db.query<{ id: string }>(
    "select id from confirmation_requests where declaration_id = $1 and recipient_person = $2 and step = 1 and status = 'open'",
    [decl, recipient],
  );
  return r?.id;
}

const answer = (m: Member, request: string, accept: boolean) =>
  db.as(m.user).query('select answer_request($1, $2, null)', [request, accept]);

async function status(decl: string) {
  const [{ status: s }] = await db.query<{ status: string }>('select status from declarations where id = $1', [decl]);
  return s;
}

async function close(a: string, b: string) {
  const rows = await db.query('select 1 from close_family where person_id = $1 and relative_id = $2', [a, b]);
  return rows.length > 0;
}

async function phoneSeenBy(viewer: Member, p: string) {
  const [row] = await db.as(viewer.user).query<{ phone: string | null }>('select phone from person_card where id = $1', [p]);
  return row.phone;
}

describe('C2 : accord des membres reliés par une déclaration', () => {
  test('neveu « par » une victime : rien tant que la victime n’a pas accepté', async () => {
    const attacker = await member('Attaquant');
    const accomplice = await member('Complice');
    const victim = await member('Victime');
    await db
      .as(victim.user)
      .query('select update_private($1, $2::jsonb)', [victim.person, JSON.stringify({ phone: '+22790999999' })]);

    const decl = await declare(attacker, accomplice.person, 'nephew', { via: victim.person });
    const fromAccomplice = await openRequest(decl, accomplice.person);
    const fromVictim = await openRequest(decl, victim.person);
    expect(fromAccomplice).toBeDefined();
    expect(fromVictim).toBeDefined();

    await answer(accomplice, fromAccomplice!, true);
    expect(await status(decl)).toBe('pending');
    expect(await close(attacker.person, victim.person)).toBe(false);
    expect(await phoneSeenBy(attacker, victim.person)).toBeNull();
    // la victime voit toujours sa demande, signalée comme une demande d'accord
    const mine = await db.as(victim.user).query<{ request_id: string; consent: boolean }>(
      'select request_id, consent from my_pending_requests()',
    );
    expect(mine).toEqual([{ request_id: fromVictim, consent: true }]);

    await answer(victim, fromVictim!, true);
    expect(await status(decl)).toBe('confirmed');
    expect(await close(attacker.person, victim.person)).toBe(true);
    expect(await phoneSeenBy(attacker, victim.person)).toBe('+22790999999');
  });

  test('refus de la victime : la déclaration est contestée, même après l’accord de la cible', async () => {
    const attacker = await member('Attaquant2');
    const accomplice = await member('Complice2');
    const victim = await member('Victime2');
    const decl = await declare(attacker, accomplice.person, 'nephew', { via: victim.person });
    await answer(accomplice, (await openRequest(decl, accomplice.person))!, true);
    await answer(victim, (await openRequest(decl, victim.person))!, false);
    expect(await status(decl)).toBe('disputed');
    expect(await close(attacker.person, victim.person)).toBe(false);
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int as n from relationships where declaration_id = $1 and status = 'confirmed'",
      [decl],
    );
    expect(n).toBe(0);
  });

  test('l’accord de la victime seul ne suffit pas : la cible doit aussi confirmer', async () => {
    const attacker = await member('Attaquant3');
    const target = await member('Cible3');
    const victim = await member('Victime3');
    const decl = await declare(attacker, target.person, 'nephew', { via: victim.person });
    await answer(victim, (await openRequest(decl, victim.person))!, true);
    expect(await status(decl)).toBe('pending');
    await answer(target, (await openRequest(decl, target.person))!, true);
    expect(await status(decl)).toBe('confirmed');
  });

  test('cible enfant réel de la victime : la victime (intermédiaire) doit quand même accepter', async () => {
    const attacker = await member('Attaquant4');
    const victim = await member('Victime4');
    const child = await member('Enfant4');
    const grandpa = await person('M'); // fiche sans gardien
    await parentOf(grandpa, victim.person);
    await parentOf(victim.person, child.person);
    const decl = await declare(attacker, child.person, 'nephew', { via: victim.person });
    await answer(child, (await openRequest(decl, child.person))!, true);
    expect(await status(decl)).toBe('pending');
    expect(await close(attacker.person, victim.person)).toBe(false);
    expect(await openRequest(decl, victim.person)).toBeDefined();
  });

  test('fiche sans compte reliée : l’accord vient de son gardien', async () => {
    const attacker = await member('Attaquant5');
    const target = await member('Cible5');
    const guardian = await member('Gardien5');
    const ward = await person('M', guardian.person);
    const decl = await declare(attacker, target.person, 'nephew', { via: ward });
    expect(await openRequest(decl, guardian.person)).toBeDefined();
    await answer(target, (await openRequest(decl, target.person))!, true);
    expect(await status(decl)).toBe('pending');
    await answer(guardian, (await openRequest(decl, guardian.person))!, true);
    expect(await status(decl)).toBe('confirmed');
  });

  test('R7 conservé : le père de la cible réutilisé ne reçoit pas de demande', async () => {
    const declarer = await member('Declarant6');
    const moussa = await member('Moussa6');
    const father = await member('Pere6');
    await parentOf(father.person, moussa.person);
    const decl = await declare(declarer, moussa.person, 'half_brother_paternal');
    expect(await openRequest(decl, father.person)).toBeUndefined();
    await answer(moussa, (await openRequest(decl, moussa.person))!, true);
    expect(await status(decl)).toBe('confirmed');
  });

  test('frère déclaré sans parent connu : seule la cible confirme (fiches à compléter)', async () => {
    const declarer = await member('Declarant7');
    const target = await member('Cible7');
    const decl = await declare(declarer, target.person, 'brother');
    const [{ n }] = await db.query<{ n: number }>(
      'select count(*)::int as n from confirmation_requests where declaration_id = $1',
      [decl],
    );
    expect(n).toBe(1);
  });
});

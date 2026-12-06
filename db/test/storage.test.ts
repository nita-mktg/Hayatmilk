import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestDb, type TestDb } from './harness';

// La migration du bucket photos est ignorée par le banc d'essai (pas de schéma storage) : on
// recrée ici un schéma storage minimal (tables buckets/objects, storage.foldername), puis on
// l'applique deux fois (idempotence) et on exerce ses politiques.

const here = dirname(fileURLToPath(import.meta.url));
const migDir = resolve(here, '../../supabase/migrations');
const storageFile = readdirSync(migDir).find((f) => f.endsWith('_storage.sql'))!;
const storageSql = readFileSync(join(migDir, storageFile), 'utf8');

const STORAGE_SHIM = `
create schema storage;
grant usage on schema storage to anon, authenticated;
create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid
);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
grant execute on function storage.foldername(text) to authenticated;
`;

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
  await db.query(STORAGE_SHIM);
  await db.query(storageSql);
  await db.query(storageSql); // idempotente
});
afterAll(async () => {
  await db.stop();
});

const adultYear = new Date().getFullYear() - 30;
let seq = 0;

async function member(given: string) {
  const user = await db.createUser(`+2279600${String(++seq).padStart(4, '0')}`);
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

describe('migration du bucket photos', () => {
  test('nom de fichier accepté par la CLI Supabase (version numérique), après les helpers', () => {
    expect(storageFile).toMatch(/^([0-9]+)_(.*)\.sql$/);
    expect(storageFile > '20261205000005_visibility.sql').toBe(true);
  });

  test('bucket privé, taille et types d’images limités', async () => {
    const [b] = await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'photos'",
    );
    expect(b.public).toBe(false);
    expect(Number(b.file_size_limit)).toBeGreaterThan(0);
    expect([...b.allowed_mime_types].sort()).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    const [{ n }] = await db.query<{ n: number }>(
      "select count(*)::int as n from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'photos_%'",
    );
    expect(n).toBe(4);
  });

  test('écriture seulement sous son propre dossier, lecture de la photo de profil par un membre', async () => {
    const a = await member('Alpha');
    const b = await member('Beta');
    const name = `${a.person}/profil.jpg`;
    await db.as(a.user).query("insert into storage.objects (bucket_id, name) values ('photos', $1)", [name]);
    await expect(
      db.as(b.user).query("insert into storage.objects (bucket_id, name) values ('photos', $1)", [`${a.person}/x.jpg`]),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.as(b.user).query("insert into storage.objects (bucket_id, name) values ('photos', 'pas-un-uuid/x.jpg')"),
    ).rejects.toThrow(/row-level security/);

    // pas encore photo de profil : réglage photos « close » par défaut, b n'est pas proche
    expect(await db.as(b.user).query('select name from storage.objects where name = $1', [name])).toHaveLength(0);
    await db.as(a.user).query('select update_person($1, $2::jsonb)', [a.person, JSON.stringify({ photo_path: name })]);
    expect(await db.as(b.user).query('select name from storage.objects where name = $1', [name])).toHaveLength(1);
    expect(await db.as(null).query('select name from storage.objects').catch(() => [])).toHaveLength(0);
  });
});

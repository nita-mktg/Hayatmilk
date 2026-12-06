import { expect, test } from 'vitest';
import { startTestDb } from './harness';

test('auth.uid() reflète l’utilisateur simulé', async () => {
  const db = await startTestDb();
  try {
    const u = await db.createUser('+22790000001');
    const [row] = await db.as(u).query<{ uid: string }>('select auth.uid() as uid');
    expect(row.uid).toBe(u);
    const [anon] = await db.as(null).query<{ uid: string | null }>('select auth.uid() as uid');
    expect(anon.uid).toBeNull();
  } finally {
    await db.stop();
  }
});

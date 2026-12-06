import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chownSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const PG_BIN = process.env.PG_BIN ?? '/usr/lib/postgresql/16/bin';
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const PG_USER = 'postgres';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface TestDb extends Queryable {
  /** Requêtes en tant qu'utilisateur ; `sessionId` ajoute le claim session_id (session Supabase Auth). */
  as(userId: string | null, opts?: { sessionId?: string }): Queryable;
  createUser(phone: string): Promise<string>;
  /** Connexion dédiée (superuser) pour piloter soi-même des transactions concurrentes ; release() à la fin. */
  connect(): Promise<pg.PoolClient>;
  stop(): Promise<void>;
}

// Les binaires Postgres refusent de tourner en root : on bascule sur l'utilisateur postgres.
function pgRun(bin: string, args: string[]): void {
  const file = join(PG_BIN, bin);
  if (asRoot) {
    execFileSync('runuser', ['-u', PG_USER, '--', file, ...args], { stdio: 'pipe' });
  } else {
    execFileSync(file, args, { stdio: 'pipe' });
  }
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => res(port));
    });
  });
}

export async function startTestDb(): Promise<TestDb> {
  const base = join(root, '.tmp');
  const dir = join(base, `pg-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  if (asRoot) {
    // le dossier doit être possédé par postgres, et les parents traversables
    chownSync(dir, 102, 104);
    execFileSync('chmod', ['o+x', base]);
  }
  const data = join(dir, 'data');
  const port = await freePort();

  let started = false;
  const cleanup = () => {
    if (started) {
      try {
        pgRun('pg_ctl', ['stop', '-D', data, '-m', 'immediate', '-w']);
      } catch {
        /* déjà arrêté */
      }
    }
    rmSync(dir, { recursive: true, force: true });
  };

  let pool: pg.Pool | undefined;
  try {
    // Classification des caractères Unicode comme sur Supabase (C.UTF-8) : sans elle, pg_trgm
    // ignore les lettres arabes et tifinagh (aucun trigramme).
    pgRun('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '-E', 'UTF8', '--lc-ctype=C.UTF-8', '--no-sync']);
    pgRun('pg_ctl', [
      'start', '-D', data, '-w',
      '-l', join(dir, 'pg.log'),
      '-o', `-p ${port} -k ${dir} -c listen_addresses= -c fsync=off`,
    ]);
    started = true;

    pool = new pg.Pool({ host: dir, port, user: 'postgres', database: 'postgres', max: 4 });

    const shim = readFileSync(join(here, 'supabase-shim.sql'), 'utf8');
    await pool.query(shim);
    const migDir = join(root, 'supabase/migrations');
    const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      await pool.query(readFileSync(join(migDir, f), 'utf8'));
    }
  } catch (e) {
    await pool?.end().catch(() => {});
    cleanup();
    throw e;
  }
  const p = pool;

  const run = async <T>(c: pg.Pool | pg.PoolClient, sql: string, params?: unknown[]) =>
    (await c.query(sql, params as unknown[])).rows as T[];

  return {
    query: (sql, params) => run(p, sql, params),
    as(userId, opts) {
      return {
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          const client = await p.connect();
          try {
            await client.query('begin');
            await client.query(`set local role ${userId === null ? 'anon' : 'authenticated'}`);
            const claims =
              userId === null
                ? '{}'
                : JSON.stringify(opts?.sessionId ? { sub: userId, session_id: opts.sessionId } : { sub: userId });
            await client.query('select set_config($1, $2, true)', ['request.jwt.claims', claims]);
            const rows = await run<T>(client, sql, params);
            await client.query('commit');
            return rows;
          } catch (e) {
            await client.query('rollback').catch(() => {});
            throw e;
          } finally {
            client.release();
          }
        },
      };
    },
    async createUser(phone) {
      const [row] = await run<{ id: string }>(p, 'insert into auth.users (phone) values ($1) returning id', [phone]);
      return row.id;
    },
    connect: () => p.connect(),
    async stop() {
      await p.end();
      cleanup();
    },
  };
}

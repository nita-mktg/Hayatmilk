import { createClient } from '@supabase/supabase-js';

// URL de substitution : le module ne doit pas lever à l'import (tests, build sans .env).
const url = import.meta.env.VITE_SUPABASE_URL || 'http://localhost:54321';
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'anon-key-missing';

export const supabase = createClient(url, anonKey);

export class KwError extends Error {
  code: string;
  constructor(code: string, message?: string, cause?: unknown) {
    super(message ?? code, { cause });
    this.name = 'KwError';
    this.code = code;
  }
}

/** Appelle une RPC ; les messages `KW_*` deviennent des KwError, le reste KW_UNKNOWN. */
export async function rpc<T>(name: string, args: object = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const m = /^KW_[A-Z_]+/.exec(error.message ?? '');
    throw m ? new KwError(m[0], error.message, error) : new KwError('KW_UNKNOWN', error.message, error);
  }
  return data as T;
}

const CACHED_RPCS = new Set(['get_tree_window']);
const PREFIX = 'kw.rpc:';
const MAX_ENTRIES_PER_SCOPE = 20;
let scope: string | null = null;

/** Profil actif (appelé par le code de session). Sans portée, rien n'est écrit ni servi. */
export function setCacheScope(profileId: string | null): void {
  scope = profileId;
}

/** Vide tout le cache RPC (changement de profil, déconnexion). */
export function clearRpcCache(): void {
  for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
}

const cacheKey = (s: string, name: string, args: object) => `${PREFIX}${s}:${name}:${JSON.stringify(args)}`;

function readCache<T>(key: string): T | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    return (JSON.parse(raw) as { data: T }).data;
  } catch {
    localStorage.removeItem(key);
    return undefined;
  }
}

function writeCache(s: string, key: string, data: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
    const own = Object.keys(localStorage).filter((k) => k.startsWith(`${PREFIX}${s}:`));
    if (own.length > MAX_ENTRIES_PER_SCOPE) {
      const ages = own.map((k) => {
        try {
          return [k, (JSON.parse(localStorage.getItem(k) ?? '{}') as { at?: number }).at ?? 0] as const;
        } catch {
          return [k, 0] as const;
        }
      });
      ages.sort((a, b) => a[1] - b[1]);
      for (const [k] of ages.slice(0, own.length - MAX_ENTRIES_PER_SCOPE)) localStorage.removeItem(k);
    }
  } catch {
    /* quota : tant pis */
  }
}

const NETWORK_RE = /Failed to fetch|NetworkError|Load failed/i;

/** Échec réseau réel (pas de réponse du serveur). */
export function isNetworkFailure(e: unknown): boolean {
  if (!(e instanceof KwError) || e.code !== 'KW_UNKNOWN') return false;
  const c = e.cause as { status?: number; message?: string } | undefined;
  if (c?.status) return false; // le serveur a répondu (403, 500…)
  return NETWORK_RE.test(c?.message ?? e.message);
}

/**
 * rpc + dernière réponse réussie gardée en localStorage, par profil actif et pour les RPC
 * sélectionnées seulement ; relue hors ligne ou sur échec réseau réel. Une réponse du serveur
 * (KW_*, 4xx/5xx) n'est jamais masquée. Sans portée (setCacheScope), aucun cache.
 */
export async function cachedRpc<T>(name: string, args: object = {}): Promise<T> {
  const s = scope;
  if (!CACHED_RPCS.has(name) || s === null) return rpc<T>(name, args);
  const key = cacheKey(s, name, args);
  if (!navigator.onLine) {
    const hit = readCache<T>(key);
    if (hit !== undefined) return hit;
  }
  try {
    const data = await rpc<T>(name, args);
    writeCache(s, key, data);
    return data;
  } catch (e) {
    if (isNetworkFailure(e)) {
      const hit = readCache<T>(key);
      if (hit !== undefined) return hit;
    }
    throw e;
  }
}

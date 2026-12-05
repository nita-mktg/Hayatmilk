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
const cacheKey = (name: string, args: object) => `kw.rpc:${name}:${JSON.stringify(args)}`;

/**
 * rpc + dernière réponse réussie gardée en localStorage (RPC sélectionnées seulement),
 * relue hors ligne ou si le réseau échoue. Une réponse du serveur (KW_*) n'est jamais masquée.
 */
export async function cachedRpc<T>(name: string, args: object = {}): Promise<T> {
  if (!CACHED_RPCS.has(name)) return rpc<T>(name, args);
  const key = cacheKey(name, args);
  const fromCache = (): T | undefined => {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  };
  if (!navigator.onLine) {
    const hit = fromCache();
    if (hit !== undefined) return hit;
  }
  try {
    const data = await rpc<T>(name, args);
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      /* quota : tant pis */
    }
    return data;
  } catch (e) {
    if (e instanceof KwError && e.code === 'KW_UNKNOWN') {
      const hit = fromCache();
      if (hit !== undefined) return hit;
    }
    throw e;
  }
}

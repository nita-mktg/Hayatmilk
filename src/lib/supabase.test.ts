import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KwError, cachedRpc, clearRpcCache, rpc, setCacheScope, supabase } from './supabase';

const ok = (data: unknown) => ({ data, error: null });
const fail = (message: string) => ({ data: null, error: { message } });
let spy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  setCacheScope('A');
  spy = vi.spyOn(supabase, 'rpc');
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

test('rpc traduit KW_BAD_PIN en KwError', async () => {
  spy.mockResolvedValue(fail('KW_BAD_PIN') as never);
  await expect(rpc('select_profile', {})).rejects.toMatchObject({ name: 'KwError', code: 'KW_BAD_PIN' });
});

test('rpc: message inconnu → KW_UNKNOWN avec le message d’origine en cause', async () => {
  spy.mockResolvedValue(fail('boom') as never);
  const e = await rpc('x').catch((err: unknown) => err);
  expect(e).toBeInstanceOf(KwError);
  expect((e as KwError).code).toBe('KW_UNKNOWN');
  expect(((e as KwError).cause as { message: string }).message).toBe('boom');
});

test('cachedRpc relit la dernière réponse get_tree_window quand le réseau échoue', async () => {
  spy.mockResolvedValueOnce(ok({ nodes: [1] }) as never);
  expect(await cachedRpc('get_tree_window', { p: 1 })).toEqual({ nodes: [1] });
  spy.mockResolvedValueOnce(fail('TypeError: Failed to fetch') as never);
  expect(await cachedRpc('get_tree_window', { p: 1 })).toEqual({ nodes: [1] });
});

test('cachedRpc hors ligne sert le cache sans appeler le réseau', async () => {
  spy.mockResolvedValueOnce(ok({ nodes: [2] }) as never);
  await cachedRpc('get_tree_window', { p: 2 });
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  spy.mockClear();
  expect(await cachedRpc('get_tree_window', { p: 2 })).toEqual({ nodes: [2] });
  expect(spy).not.toHaveBeenCalled();
});

test('cachedRpc ne masque pas une erreur KW_* du serveur', async () => {
  spy.mockResolvedValueOnce(ok({ nodes: [3] }) as never);
  await cachedRpc('get_tree_window', { p: 3 });
  spy.mockResolvedValueOnce(fail('KW_FORBIDDEN') as never);
  await expect(cachedRpc('get_tree_window', { p: 3 })).rejects.toMatchObject({ code: 'KW_FORBIDDEN' });
});

test('cachedRpc ne met pas en cache les autres RPC', async () => {
  spy.mockResolvedValueOnce(ok(1) as never);
  await cachedRpc('other', {});
  spy.mockResolvedValueOnce(fail('x') as never);
  await expect(cachedRpc('other', {})).rejects.toBeInstanceOf(KwError);
});

test('cache écrit sous la portée A non servi sous B ni sans portée', async () => {
  spy.mockResolvedValueOnce(ok({ nodes: [9] }) as never);
  await cachedRpc('get_tree_window', { p: 9 });
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  setCacheScope('B');
  spy.mockResolvedValue(fail('TypeError: Failed to fetch') as never);
  await expect(cachedRpc('get_tree_window', { p: 9 })).rejects.toBeInstanceOf(KwError);
  setCacheScope(null);
  await expect(cachedRpc('get_tree_window', { p: 9 })).rejects.toBeInstanceOf(KwError);
  setCacheScope('A');
  expect(await cachedRpc('get_tree_window', { p: 9 })).toEqual({ nodes: [9] });
});

test('sans portée rien n’est écrit', async () => {
  setCacheScope(null);
  spy.mockResolvedValueOnce(ok(1) as never);
  await cachedRpc('get_tree_window', {});
  expect(Object.keys(localStorage).filter((k) => k.startsWith('kw.rpc:'))).toEqual([]);
});

test('clearRpcCache vide le cache', async () => {
  spy.mockResolvedValueOnce(ok(1) as never);
  await cachedRpc('get_tree_window', {});
  localStorage.setItem('other', 'x');
  clearRpcCache();
  expect(Object.keys(localStorage)).toEqual(['other']);
});

test('erreur inconnue non réseau (ex. status 500) rethrown, pas masquée', async () => {
  spy.mockResolvedValueOnce(ok({ nodes: [4] }) as never);
  await cachedRpc('get_tree_window', { p: 4 });
  spy.mockResolvedValueOnce({ data: null, error: { message: 'JWT expired', status: 401 } } as never);
  await expect(cachedRpc('get_tree_window', { p: 4 })).rejects.toMatchObject({ code: 'KW_UNKNOWN' });
});

test('JSON corrompu : entrée supprimée, on retombe sur l’erreur', async () => {
  spy.mockResolvedValueOnce(ok(1) as never);
  await cachedRpc('get_tree_window', { p: 5 });
  const key = Object.keys(localStorage).find((k) => k.startsWith('kw.rpc:'))!;
  localStorage.setItem(key, '{oops');
  spy.mockResolvedValueOnce(fail('Failed to fetch') as never);
  await expect(cachedRpc('get_tree_window', { p: 5 })).rejects.toBeInstanceOf(KwError);
  expect(localStorage.getItem(key)).toBeNull();
});

test('au plus 20 entrées par portée', async () => {
  spy.mockResolvedValue(ok(1) as never);
  for (let i = 0; i < 25; i++) await cachedRpc('get_tree_window', { i });
  expect(Object.keys(localStorage).filter((k) => k.startsWith('kw.rpc:A:')).length).toBe(20);
});

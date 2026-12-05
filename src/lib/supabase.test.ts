import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KwError, cachedRpc, rpc, supabase } from './supabase';

const ok = (data: unknown) => ({ data, error: null });
const fail = (message: string) => ({ data: null, error: { message } });
let spy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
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

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import type { PersonCard } from '../../lib/tree/types';
import { mocks, renderRoute } from '../auth/testUtils';
import KinshipPage from './KinshipPage';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string, sex: 'M' | 'F' = 'M'): PersonCard => ({
  id,
  sex,
  names: [{ script: 'latin', given_name: given, family_name: null }],
  is_deceased: false,
  is_placeholder: false,
  photo_path: null,
  birth_year: null,
  phone: null,
  birth_date: null,
  city: null,
  country: null,
  extra_photos: null,
});
const NONE = {
  kind: 'none', up: 0, down: 0, half: false, ancestors: [], via_a: null, via_b: null, spouse_side: null,
  a_parent: null, a_parent_sex: null, b_parent: null, b_parent_sex: null, via_a_sex: null, via_b_sex: null,
};
const link = (from: string, to: string) => ({ id: `${from}-${to}`, kind: 'parent_of', from_person: from, to_person: to, status: 'confirmed' });

const family = [card('g1', 'Ibrahim'), card('f1', 'Intalla'), card('u1', 'Ousmane'), card('x1', 'Aminata', 'F'), card('t1', 'Tanko')];

beforeEach(() => {
  mocks.rpc.mockReset();
});
afterEach(cleanup);

test('page lien de parenté affiche la phrase et le chemin', async () => {
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'relation_between') {
      expect(args).toEqual({ p_a: 'x1', p_b: 't1' });
      return { ...NONE, kind: 'blood', up: 2, down: 2, ancestors: ['g1'], via_a: 'f1', via_b: 'u1', a_parent: 'f1', b_parent: 'u1' };
    }
    if (name === 'get_tree_window' && args.p_center === 't1') return { persons: [family[4]], links: [] };
    if (name === 'get_tree_window' && args.p_center === 'g1') {
      expect(args).toEqual({ p_center: 'g1', p_up: 0, p_down: 2 });
      return {
        persons: family,
        links: [link('g1', 'f1'), link('g1', 'u1'), link('f1', 'x1'), link('u1', 't1')],
      };
    }
    throw new Error(`rpc inattendue ${name}`);
  });
  renderRoute(<KinshipPage />, '/kinship/t1', '/kinship/:personId');

  expect(await screen.findByText(/est votre/)).toHaveTextContent('Tanko est votre cousin germain, par votre grand-père Ibrahim.');
  const path = await screen.findByRole('list', { name: 'Chemin' });
  const links = within(path).getAllByRole('link');
  expect(links.map((l) => l.textContent)).toEqual(['Aminata', 'Intalla', 'Ibrahim', 'Ousmane', 'Tanko']);
  expect(links.map((l) => l.getAttribute('href'))).toEqual(['/tree/x1', '/tree/f1', '/tree/g1', '/tree/u1', '/tree/t1']);
});

test('aucun lien connu', async () => {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'relation_between') return NONE;
    if (name === 'get_tree_window') return { persons: [family[4]], links: [] };
    throw new Error(`rpc inattendue ${name}`);
  });
  renderRoute(<KinshipPage />, '/kinship/t1', '/kinship/:personId');
  expect(await screen.findByText(/Aucun lien de parenté connu/)).toHaveTextContent('Aucun lien de parenté connu avec Tanko.');
});

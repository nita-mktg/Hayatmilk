import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { mkProfile, mocks, renderRoute } from '../auth/testUtils';
import MergeTool from './MergeTool';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string) => ({
  id, sex: 'M', names: [{ script: 'latin', given_name: given, family_name: null }],
  is_placeholder: false, is_deceased: false, photo_path: null, birth_year: null,
});
const CARDS: Record<string, ReturnType<typeof card>> = { k: card('k', 'Gardée'), d: card('d', 'Absorbée'), r: card('r', 'Voisin') };

function suggestionsQuery(rows: unknown[]) {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is']) q[m] = () => q;
  q.order = async () => ({ data: rows, error: null });
  return q;
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.from.mockReset();
  mocks.from.mockReturnValue(
    suggestionsQuery([{ id: 'n1', payload: { placeholder: 'd', person: 'k', suggested_by: 'z' } }]),
  );
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
    if (name === 'get_tree_window') {
      const c = CARDS[args.p_center];
      return { persons: [c, CARDS.r], links: [] };
    }
    return null;
  });
});
afterEach(cleanup);

const open = () =>
  renderRoute(<MergeTool />, '/admin/fusion', '/admin/fusion', mkProfile({ person_id: 'me' }), true);

test('une suggestion préremplit les deux fiches, aperçu, puis confirmation obligatoire avant merge_persons', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Préparer la fusion' }));
  expect(mocks.from).toHaveBeenCalledWith('notifications');
  const submit = await screen.findByRole('button', { name: 'Fusionner' });
  expect(await screen.findByText('Voisin')).toBeInTheDocument(); // aperçu des liens
  fireEvent.click(submit);
  expect(mocks.rpc).not.toHaveBeenCalledWith('merge_persons', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('merge_persons', { p_keep: 'k', p_drop: 'd' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('mark_notification_read', { p_id: 'n1' }));
  expect(await screen.findByText('Fusion effectuée.')).toBeInTheDocument();
});

test('annuler la confirmation n’envoie rien', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Préparer la fusion' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Fusionner' }));
  fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('merge_persons', expect.anything());
});

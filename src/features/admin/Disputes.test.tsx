import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { mocks, renderRoute } from '../auth/testUtils';
import Disputes from './Disputes';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string) => ({
  id, sex: 'M', names: [{ script: 'latin', given_name: given, family_name: null }],
  is_placeholder: false, is_deceased: false, photo_path: null, birth_year: null,
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_open_disputes') {
      return [
        {
          dispute_id: 'd1',
          declaration: { id: 'x', relation_code: 'brother', declarer: card('a', 'Aghali'), target: card('b', 'Boubacar') },
          versions: {
            declarer: { person: card('a', 'Aghali'), relation_code: 'brother' },
            refuser: { person: card('c', 'Cheick'), reason: 'Ce n’est pas mon frère' },
          },
          created_at: '2026-12-01T10:00:00Z',
        },
      ];
    }
    if (name === 'get_tree_window') return { persons: [card('a', 'Aghali'), card('p', 'Parent')], links: [{ id: 'l1', kind: 'parent_of', from_person: 'p', to_person: 'a', status: 'confirmed' }] };
    return null;
  });
});
afterEach(cleanup);

const open = () => renderRoute(<Disputes />, '/admin/conflits', '/admin/conflits', undefined, true);

test('les deux versions côte à côte et l’extrait d’arbre en lecture seule', async () => {
  open();
  expect(await screen.findByText('Version du déclarant')).toBeInTheDocument();
  expect(screen.getByText('Version de celui qui refuse')).toBeInTheDocument();
  expect(screen.getByText('Raison : Ce n’est pas mon frère')).toBeInTheDocument();
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('get_tree_window', { p_center: 'a', p_up: 1, p_down: 1 }),
  );
  const node = await screen.findByTestId('node-p');
  fireEvent.click(node);
  expect(screen.getByTestId('where')).toHaveTextContent('/admin/conflits');
});

test('résoudre un conflit exige une décision et envoie la note', async () => {
  open();
  const submit = await screen.findByRole('button', { name: 'Trancher' });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: ' Vérifié par téléphone ' } });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Rejeter la déclaration'));
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_resolve_dispute', {
      p_dispute: 'd1', p_uphold: false, p_note: 'Vérifié par téléphone',
    }),
  );
  await waitFor(() => expect(screen.queryByText('Version du déclarant')).toBeNull());
});

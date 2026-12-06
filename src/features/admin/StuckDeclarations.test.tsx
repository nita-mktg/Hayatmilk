import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { mocks, renderRoute } from '../auth/testUtils';
import StuckDeclarations from './StuckDeclarations';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string) => ({
  id, sex: 'M', names: [{ script: 'latin', given_name: given, family_name: null }], is_placeholder: false,
});
const item = (id: string, declarer: string, canDecide: boolean) => ({
  declaration: {
    id, relation_code: 'brother', status: 'pending', declarer: card(`d-${id}`, declarer), target: card(`t-${id}`, 'Boubacar'),
    created_at: '2026-12-01T10:00:00Z', links: [], accepted_by: [],
  },
  can_decide: canDecide,
  created_at: '2026-12-01T10:00:00Z',
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_stuck_declarations') return [item('x1', 'Aghali', true), item('x2', 'Moi', false)];
    return null;
  });
});
afterEach(cleanup);

const open = () => renderRoute(<StuckDeclarations />, '/admin/bloquees', '/admin/bloquees', undefined, true);

test('déclarations sans confirmateur : confirmer après double confirmation', async () => {
  open();
  expect(await screen.findByText('Aghali')).toBeInTheDocument();
  const [confirm] = screen.getAllByRole('button', { name: 'Confirmer la déclaration' });
  fireEvent.click(confirm);
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_decide_declaration', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_decide_declaration', { p_declaration: 'x1', p_confirm: true, p_note: null }),
  );
  await waitFor(() => expect(screen.queryByText('Aghali')).not.toBeInTheDocument());
});

test('sa propre déclaration : pas de décision possible', async () => {
  open();
  expect(await screen.findByText('Moi')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Confirmer la déclaration' })).toHaveLength(1);
  expect(screen.getByText('Votre propre déclaration : un autre administrateur doit la trancher.')).toBeInTheDocument();
});

test('rejet', async () => {
  open();
  fireEvent.click((await screen.findAllByRole('button', { name: 'Rejeter la déclaration' }))[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_decide_declaration', { p_declaration: 'x1', p_confirm: false, p_note: null }),
  );
});

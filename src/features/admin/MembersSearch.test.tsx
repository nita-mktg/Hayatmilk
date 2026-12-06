import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { mkProfile, mocks, renderRoute } from '../auth/testUtils';
import MembersSearch from './MembersSearch';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const member = (id: string, name: string, status: string, role = 'member') => ({
  profile_id: id, person_id: `p-${id}`, display_name: name, status, role, phone: '+22796000001',
});
const card = (id: string, given: string) => ({
  id, sex: 'M', names: [{ script: 'latin', given_name: given, family_name: null }], is_placeholder: false, birth_year: null,
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_find_profiles') return [member('me', 'Moi', 'approved', 'admin'), member('m1', 'Membre Un', 'approved')];
    if (name === 'search_persons') return [card('old', 'Ancien')];
    return null;
  });
});
afterEach(cleanup);

async function search() {
  renderRoute(<MembersSearch />, '/admin/membres', '/admin/membres', mkProfile({ profile_id: 'me' }), true);
  fireEvent.change(screen.getByLabelText('Nom ou numéro de téléphone'), { target: { value: 'membre' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));
  return (await screen.findByText('Membre Un')).closest('li')!;
}

test('suspendre : confirmation puis admin_set_suspended, le statut est mis à jour', async () => {
  const row = await search();
  expect(mocks.rpc).toHaveBeenCalledWith('admin_find_profiles', { p_q: 'membre' });
  fireEvent.click(within(row).getByRole('button', { name: 'Suspendre' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_set_suspended', expect.anything());
  fireEvent.click(within(row).getByRole('button', { name: 'Confirmer' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_set_suspended', { p_profile: 'm1', p_suspended: true }));
  expect(await within(row).findByRole('button', { name: 'Réactiver' })).toBeInTheDocument();
});

test('nommer administrateur : confirmation puis admin_set_role ; pas d’action sur soi-même', async () => {
  const row = await search();
  const self = screen.getByText('Moi').closest('li')!;
  expect(within(self).queryByRole('button', { name: 'Suspendre' })).toBeNull();
  expect(within(self).queryByRole('button', { name: /administrateur/ })).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: 'Nommer administrateur' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_set_role', expect.anything());
  fireEvent.click(within(row).getByRole('button', { name: 'Confirmer' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_set_role', { p_profile: 'm1', p_role: 'admin' }));
});

test('rattacher une fiche : recherche, confirmation puis admin_attach_person', async () => {
  const row = await search();
  fireEvent.click(within(row).getByRole('button', { name: 'Rattacher une fiche' }));
  fireEvent.change(within(row).getByLabelText('Fiche sans compte à rattacher'), { target: { value: 'anc' } });
  fireEvent.click(await within(row).findByRole('button', { name: 'Ancien' }, { timeout: 2000 }));
  fireEvent.click(within(row).getByRole('button', { name: 'Rattacher cette fiche' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_attach_person', expect.anything());
  fireEvent.click(within(row).getByRole('button', { name: 'Confirmer' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_attach_person', { p_person: 'old', p_profile: 'm1' }));
});

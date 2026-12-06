import { afterEach, beforeEach, expect, test } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { vi } from 'vitest';
import { mocks, renderRoute } from '../auth/testUtils';
import PendingProfiles from './PendingProfiles';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string) => ({
  id, sex: 'M', names: [{ script: 'latin', given_name: given, family_name: 'Ag Test' }],
  is_placeholder: false, birth_year: 1990,
});
const pending = (id: string, given: string, created: string, similar: unknown[] = []) => ({
  profile_id: id, person: card(`p-${id}`, given), registration: { village: 'Tin Abao', invited_person_id: 'zzz' },
  phone: '+22796000001', other_profiles_on_phone: 2, similar, created_at: created,
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_pending_profiles') {
      return [
        pending('b', 'Younger', '2026-12-02T10:00:00Z'),
        pending('a', 'Older', '2026-12-01T10:00:00Z', [{ person: card('s1', 'Similaire'), score: 0.8 }]),
      ];
    }
    return null;
  });
});
afterEach(cleanup);

const open = () => renderRoute(<PendingProfiles />, '/admin/inscriptions', '/admin/inscriptions', undefined, true);

test('file triée par ancienneté, avec données d’inscription et autres profils', async () => {
  open();
  const items = await screen.findAllByRole('heading', { level: 2, name: /Test/ });
  expect(items.map((h) => h.textContent)).toEqual(['Older Ag Test (1990)', 'Younger Ag Test (1990)']);
  expect(screen.getAllByText('Autres profils sur ce numéro : 2')).toHaveLength(2);
  expect(screen.getAllByText('Tin Abao')).toHaveLength(2);
  expect(screen.queryByText('zzz')).toBeNull();
});

test('approuver sans rattacher envoie p_merge_into null', async () => {
  open();
  const card1 = (await screen.findByText(/Older/)).closest('li')!;
  fireEvent.click(within(card1).getByRole('button', { name: 'Approuver' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_decide_profile', { p_profile: 'a', p_approve: true, p_merge_into: null }),
  );
});

test('approuver en rattachant envoie p_merge_into, après confirmation', async () => {
  open();
  const card1 = (await screen.findByText(/Older/)).closest('li')!;
  fireEvent.click(within(card1).getByRole('button', { name: 'Approuver en rattachant à cette fiche' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_decide_profile', expect.anything());
  fireEvent.click(within(card1).getByRole('button', { name: 'Confirmer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_decide_profile', { p_profile: 'a', p_approve: true, p_merge_into: 's1' }),
  );
});

test('refuser exige une confirmation puis disparaît de la file', async () => {
  open();
  const card1 = (await screen.findByText(/Younger/)).closest('li')!;
  fireEvent.click(within(card1).getByRole('button', { name: 'Refuser' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_decide_profile', expect.anything());
  fireEvent.click(within(card1).getByRole('button', { name: 'Confirmer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('admin_decide_profile', { p_profile: 'b', p_approve: false, p_merge_into: null }),
  );
  await waitFor(() => expect(screen.queryByText(/Younger/)).toBeNull());
});

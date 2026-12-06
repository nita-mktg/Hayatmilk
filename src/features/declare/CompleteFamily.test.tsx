import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import type { PersonCard } from '../../lib/tree/types';
import { mocks, renderRoute } from '../auth/testUtils';
import CompleteFamily from './CompleteFamily';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string | null, sex: 'M' | 'F', over: Partial<PersonCard> = {}): PersonCard => ({
  id,
  sex,
  names: given ? [{ script: 'latin', given_name: given, family_name: null }] : [],
  is_deceased: false,
  is_placeholder: given === null,
  photo_path: null,
  birth_year: null,
  phone: null,
  birth_date: null,
  city: null,
  country: null,
  extra_photos: null,
  ...over,
});

const nav = navigator as unknown as Record<string, unknown>;

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'get_tree_window') {
      expect(args).toEqual({ p_center: 'x1', p_up: 1, p_down: 1 });
      return {
        persons: [card('x1', 'Aminata', 'F'), card('f1', null, 'M'), card('s1', 'Fadimata', 'F')],
        links: [
          { id: 'l1', kind: 'parent_of', from_person: 'f1', to_person: 'x1', status: 'declared' },
          { id: 'l2', kind: 'parent_of', from_person: 'f1', to_person: 's1', status: 'declared' },
        ],
      };
    }
    if (name === 'create_invitation') {
      expect(args).toEqual({ p_person: 'f1' });
      return 'tok123';
    }
    throw new Error(`rpc inattendue ${name}`);
  });
});
afterEach(() => {
  cleanup();
  delete nav.share;
  delete nav.clipboard;
});

const renderPage = () => renderRoute(<CompleteFamily />, '/family', '/family');

test('cases de la famille : chaque ajout ouvre la déclaration préconfigurée', async () => {
  renderPage();
  expect(await screen.findByRole('link', { name: 'Ajouter votre mère' })).toHaveAttribute('href', '/declare?relation=mother');
  expect(screen.queryByRole('link', { name: 'Ajouter votre père' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ajouter un frère' })).toHaveAttribute('href', '/declare?relation=brother');
  expect(screen.getByRole('link', { name: 'Ajouter une sœur' })).toHaveAttribute('href', '/declare?relation=sister');
  // Aminata est une femme : on lui propose un mari
  expect(screen.getByRole('link', { name: 'Ajouter un mari' })).toHaveAttribute('href', '/declare?relation=husband');
  expect(screen.getByRole('link', { name: 'Ajouter un fils' })).toHaveAttribute('href', '/declare?relation=son');
  expect(screen.getByRole('link', { name: 'Ajouter une fille' })).toHaveAttribute('href', '/declare?relation=daughter');
  expect(screen.getByText('Fadimata')).toBeInTheDocument();
});

test('fiche à compléter : « Inviter cette personne » partage le lien /join/:token', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  nav.share = share;
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Inviter cette personne' }));
  await waitFor(() =>
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: `${window.location.origin}/join/tok123` })),
  );
});

test('sans partage natif : le lien est copié', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  nav.clipboard = { writeText };
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Inviter cette personne' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/join/tok123`));
  expect(await screen.findByText(/Lien copié/)).toBeInTheDocument();
});

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n, { setLanguage } from '../../i18n';
import { mocks, renderRoute } from '../auth/testUtils';
import SettingsPage from './SettingsPage';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const SETTINGS = {
  visibility: { phone: 'close', birth_date: 'close', city: 'all', photos: 'close' },
  private: { phone: '+22790111111', birth_date: null, city: null, country: null, extra_photos: [] },
  person: { names: [], sex: 'M', birth_year: 1990, photo_path: null },
};

beforeEach(() => {
  setLanguage('fr');
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'my_settings') return SETTINGS;
    return null;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  renderRoute(<SettingsPage />, '/settings', '/settings');
  await screen.findByLabelText('Téléphone', { selector: 'select' });
};

test('réglages : enregistrer la visibilité appelle update_visibility', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('Téléphone', { selector: 'select' }), { target: { value: 'none' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('update_visibility', {
      p_person: 'x1',
      p_settings: { phone: 'none', birth_date: 'close', city: 'all', photos: 'close' },
    }),
  );
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('update_private', {
      p_person: 'x1',
      p_fields: { phone: '+22790111111', birth_date: null, city: null, country: null },
    }),
  );
  expect(await screen.findByText('Enregistré.')).toBeInTheDocument();
});

test('changer la langue appelle set_locale', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('Langue'), { target: { value: 'ar' } });
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('set_locale', { p_locale: 'ar' }));
  expect(i18n.language).toBe('ar');
});

test('PIN : définir appelle set_pin, une erreur de PIN actuel s’affiche', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('Nouveau PIN (4 à 8 chiffres)'), { target: { value: '1234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le PIN' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('set_pin', { p_profile: 'p1', p_current_pin: null, p_new_pin: '1234' }),
  );
  expect(await screen.findByText('PIN enregistré.')).toBeInTheDocument();

  const { KwError } = await vi.importActual<typeof import('../../lib/supabase')>('../../lib/supabase');
  mocks.rpc.mockRejectedValueOnce(new KwError('KW_BAD_PIN'));
  fireEvent.click(screen.getByRole('button', { name: 'Retirer le PIN' }));
  expect(await screen.findByText('Code PIN incorrect.')).toBeInTheDocument();
});

test('suppression demande une double confirmation', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Supprimer ce profil' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('delete_my_profile', expect.anything());
  expect(screen.getByText(/Votre fiche reste dans l’arbre/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Je comprends, continuer' }));
  expect(mocks.rpc).not.toHaveBeenCalledWith('delete_my_profile', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Oui, supprimer ce profil' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('delete_my_profile', { p_profile: 'p1' }));
  await waitFor(() => expect(mocks.clearRpcCache).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/login'));
});

test('iPhone non installé : guide d’installation au lieu de la demande de permission', async () => {
  vi.stubGlobal('navigator', { ...navigator, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', standalone: false });
  const requestPermission = vi.fn();
  vi.stubGlobal('Notification', { requestPermission });
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Activer les notifications' }));
  expect(await screen.findByText(/Sur l’écran d’accueil/)).toBeInTheDocument();
  expect(requestPermission).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalledWith('save_push_subscription', expect.anything());
});

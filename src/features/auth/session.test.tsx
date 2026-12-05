import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { KwError } from '../../lib/supabase';
import { AppRoutes } from '../../App';
import SessionProvider from './SessionProvider';
import SessionGate from './SessionGate';
import { mkProfile, mocks, setupRpc } from './testUtils';

vi.mock('../../lib/supabase', async () => (await import('./testUtils')).supabaseMockFactory());

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function renderApp(path = '/tree') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <SessionGate>
          <AppRoutes />
        </SessionGate>
        <Where />
      </SessionProvider>
    </MemoryRouter>,
  );
}
const where = () => screen.getByTestId('where').textContent;

beforeEach(() => {
  localStorage.clear();
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.getSession.mockResolvedValue({ data: { session: null } });
  mocks.signInWithOtp.mockResolvedValue({ error: null });
  mocks.verifyOtp.mockResolvedValue({ error: null });
  mocks.signOut.mockResolvedValue({ error: null });
});
afterEach(cleanup);

async function loginWithCode() {
  fireEvent.change(await screen.findByLabelText('Numéro de téléphone'), { target: { value: '90 12 34 56' } });
  fireEvent.click(screen.getByRole('button', { name: 'Recevoir le code par SMS' }));
  const code = await screen.findByLabelText('Code reçu par SMS');
  // le téléphone devient connecté une fois le code vérifié
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
}

test('non connecté : redirection vers /login', async () => {
  renderApp('/tree');
  await waitFor(() => expect(where()).toBe('/login'));
});

test('numéro envoyé en format international avec l’indicatif du pays', async () => {
  setupRpc({ profiles: [] });
  renderApp('/login');
  fireEvent.change(await screen.findByLabelText('Pays du numéro'), { target: { value: '+227' } });
  await loginWithCode();
  expect(mocks.signInWithOtp).toHaveBeenCalledWith({ phone: '+22790123456' });
  await waitFor(() =>
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ phone: '+22790123456', token: '123456', type: 'sms' }),
  );
});

test('après le code, aucun profil → redirection vers /register', async () => {
  setupRpc({ profiles: [] });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/register'));
});

test('un seul profil sans PIN → sélection automatique', async () => {
  setupRpc({ profiles: [mkProfile()] });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/tree'));
  expect(mocks.rpc).toHaveBeenCalledWith('switch_profile', { p_profile_id: 'p1', p_pin: null });
  expect(mocks.setCacheScope).toHaveBeenLastCalledWith('p1');
  expect(mocks.clearRpcCache).toHaveBeenCalled();
  expect(localStorage.getItem('kw.profile')).toBe('p1');
});

test('profil avec PIN : PIN faux affiche l’erreur traduite', async () => {
  setupRpc({ profiles: [mkProfile({ has_pin: true })], switchError: new KwError('KW_BAD_PIN') });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/profiles'));
  fireEvent.change(await screen.findByLabelText('Code PIN'), { target: { value: '0000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Code PIN incorrect.');
  expect(where()).toBe('/profiles');
  expect(mocks.setCacheScope).not.toHaveBeenCalledWith('p1');
});

test('plusieurs profils : liste, bouton d’ajout vers /register', async () => {
  setupRpc({ profiles: [mkProfile(), mkProfile({ profile_id: 'p2', display_name: 'Ibrahim' })] });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/profiles'));
  expect(screen.getByText('Aminata Ag Mohamed')).toBeInTheDocument();
  expect(screen.getByText('Ibrahim')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter une personne sur ce téléphone' }));
  await waitFor(() => expect(where()).toBe('/register'));
});

test('profil pending → page d’attente, sans portée de cache', async () => {
  setupRpc({ profiles: [mkProfile({ status: 'pending' })] });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/waiting'));
  expect(screen.getByText(/L'équipe vérifie votre inscription/)).toBeInTheDocument();
  expect(mocks.setCacheScope).toHaveBeenLastCalledWith(null);
});

test('rechargement : profil mémorisé sans PIN rechoisi silencieusement', async () => {
  localStorage.setItem('kw.profile', 'p2');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile(), mkProfile({ profile_id: 'p2' })] });
  renderApp('/tree');
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('switch_profile', { p_profile_id: 'p2', p_pin: null }),
  );
  expect(where()).toBe('/tree');
});

test('rechargement : profil mémorisé avec PIN → /profiles', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ has_pin: true })] });
  renderApp('/tree');
  await waitFor(() => expect(where()).toBe('/profiles'));
  expect(mocks.rpc).not.toHaveBeenCalledWith('switch_profile', expect.anything());
});

test('changer de profil depuis l’attente vide le cache et revient à /profiles', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ status: 'pending' }), mkProfile({ profile_id: 'p2' })] });
  renderApp('/waiting');
  fireEvent.click(await screen.findByRole('button', { name: 'Changer de profil' }));
  await waitFor(() => expect(where()).toBe('/profiles'));
  expect(mocks.clearRpcCache).toHaveBeenCalled();
});

test('déconnexion : vide le cache et retourne à /login', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ status: 'pending' })] });
  renderApp('/waiting');
  fireEvent.click(await screen.findByRole('button', { name: 'Se déconnecter' }));
  await waitFor(() => expect(where()).toBe('/login'));
  expect(mocks.signOut).toHaveBeenCalled();
  expect(mocks.setCacheScope).toHaveBeenLastCalledWith(null);
  expect(localStorage.getItem('kw.profile')).toBeNull();
});

test('profil pending sur /tree : la page protégée n’est jamais montée', async () => {
  const mounted = vi.fn();
  function Spy() {
    const path = useLocation().pathname;
    useEffect(() => mounted(path), []); // eslint-disable-line react-hooks/exhaustive-deps
    return <p>contenu protégé</p>;
  }
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ status: 'pending' })] });
  render(
    <MemoryRouter initialEntries={['/tree']}>
      <SessionProvider>
        <SessionGate>
          <Spy />
        </SessionGate>
        <Where />
      </SessionProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(where()).toBe('/waiting'));
  expect(mounted).not.toHaveBeenCalledWith('/tree');
});

test('my_profiles en échec : message et réessai, jamais /register', async () => {
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  mocks.rpc.mockRejectedValue(new KwError('KW_UNKNOWN'));
  renderApp('/tree');
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger vos profils');
  expect(where()).toBe('/tree');
  setupRpc({ profiles: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
  await waitFor(() => expect(where()).toBe('/register'));
});

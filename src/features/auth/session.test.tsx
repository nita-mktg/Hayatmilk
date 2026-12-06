import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import '@testing-library/jest-dom/vitest';
import { setLanguage } from '../../i18n';
import { quietUnsubscribeFromPush } from '../../lib/push/subscribe';
import { KwError } from '../../lib/supabase';
import { AppRoutes } from '../../App';
import SessionProvider from './SessionProvider';
import SessionGate from './SessionGate';
import { useSession } from './useSession';
import { mkProfile, mocks, setupRpc } from './testUtils';

vi.mock('../../lib/push/subscribe', () => ({ quietUnsubscribeFromPush: vi.fn(async () => {}) }));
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
  setLanguage('fr');
  vi.mocked(quietUnsubscribeFromPush).mockClear();
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.getSession.mockResolvedValue({ data: { session: null } });
  mocks.signInWithOtp.mockResolvedValue({ error: null });
  mocks.verifyOtp.mockResolvedValue({ error: null });
  mocks.signOut.mockResolvedValue({ error: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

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

test('version de test (VITE_AUTH_METHOD=email) : code reçu par e-mail', async () => {
  vi.stubEnv('VITE_AUTH_METHOD', 'email');
  setupRpc({ profiles: [] });
  renderApp('/login');
  const input = await screen.findByLabelText('Adresse e-mail');
  expect(screen.queryByLabelText('Numéro de téléphone')).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'pas-une-adresse' } });
  fireEvent.click(screen.getByRole('button', { name: 'Recevoir le code par e-mail' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Adresse e-mail invalide.');
  expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: ' Aminata@Exemple.org ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Recevoir le code par e-mail' }));
  const code = await screen.findByLabelText('Code reçu par e-mail');
  expect(mocks.signInWithOtp).toHaveBeenCalledWith({ email: 'aminata@exemple.org' });
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Valider' }));
  await waitFor(() =>
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email: 'aminata@exemple.org', token: '123456', type: 'email' }),
  );
  await waitFor(() => expect(where()).toBe('/register'));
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

test('/login : le sélecteur de langue passe l’interface en arabe (rtl)', async () => {
  renderApp('/login');
  fireEvent.change(await screen.findByLabelText('Langue'), { target: { value: 'ar' } });
  expect(document.documentElement.dir).toBe('rtl');
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('تسجيل الدخول');
  const labels = screen.getAllByRole('option').map((o) => o.textContent);
  expect(labels).toEqual(expect.arrayContaining(['Français', 'العربية', 'ⵜⴰⵎⴰⵌⴰⵖⵜ (الترجمة جارية)']));
});

test('sélecteur de langue : le tamasheq est signalé « traduction en cours »', async () => {
  renderApp('/login');
  await screen.findByLabelText('Langue');
  const labels = screen.getAllByRole('option').map((o) => o.textContent);
  expect(labels.slice(0, 3)).toEqual(['Français', 'العربية', 'ⵜⴰⵎⴰⵌⴰⵖⵜ (traduction en cours)']);
});

test('choisir un profil dont la langue est « ar » applique cette langue', async () => {
  setupRpc({ profiles: [mkProfile({ has_pin: true, locale: 'ar' } as never), mkProfile({ profile_id: 'p2' })] });
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  renderApp('/profiles');
  await screen.findByLabelText('Code PIN');
  fireEvent.change(screen.getByLabelText('Code PIN'), { target: { value: '1234' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Ouvrir' })[0]);
  await waitFor(() => expect(document.documentElement.lang).toBe('ar'));
  expect(document.documentElement.dir).toBe('rtl');
});

test('un PIN verrouillé (code locked) affiche le message de verrouillage', async () => {
  setupRpc({ profiles: [mkProfile({ has_pin: true })] });
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'my_profiles') return [mkProfile({ has_pin: true })];
    if (name === 'switch_profile') return 'locked';
    return false;
  });
  renderApp('/profiles');
  fireEvent.change(await screen.findByLabelText('Code PIN'), { target: { value: '1234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('verrouillé pendant 15 minutes');
});

test('déconnexion et changement de profil retirent l’abonnement push', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ status: 'pending' }), mkProfile({ profile_id: 'p2' })] });
  renderApp('/waiting');
  fireEvent.click(await screen.findByRole('button', { name: 'Changer de profil' }));
  await waitFor(() => expect(where()).toBe('/profiles'));
  expect(quietUnsubscribeFromPush).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }));
  await waitFor(() => expect(where()).toBe('/login'));
  expect(quietUnsubscribeFromPush).toHaveBeenCalledTimes(2);
});

test('sélection d’un autre profil actif : abonnement push retiré avant le changement', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile(), mkProfile({ profile_id: 'p2', display_name: 'Ibrahim' })] });
  const order: string[] = [];
  vi.mocked(quietUnsubscribeFromPush).mockImplementation(async () => void order.push('unsub'));
  const base = mocks.rpc.getMockImplementation()!;
  mocks.rpc.mockImplementation(async (name: string, args: object) => {
    if (name === 'switch_profile') order.push('switch');
    return base(name, args);
  });
  function Switch() {
    const s = useSession();
    return <button onClick={() => void s.selectProfile('p2')}>go-p2</button>;
  }
  render(
    <MemoryRouter initialEntries={['/x']}>
      <SessionProvider>
        <Switch />
      </SessionProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(order).toEqual(['switch'])); // activation initiale : pas de désabonnement
  fireEvent.click(await screen.findByText('go-p2'));
  await waitFor(() => expect(order).toEqual(['switch', 'unsub', 'switch']));
});

test('inscription : la langue choisie est envoyée, et l’activation du profil la conserve', async () => {
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [] });
  renderApp('/register');
  fireEvent.change(await screen.findByLabelText('Langue'), { target: { value: 'ar' } });
  expect(document.documentElement.lang).toBe('ar');
  // le profil créé porte la langue choisie : l'activation ne la repasse pas en français
  setupRpc({ profiles: [mkProfile({ status: 'pending', locale: 'ar' } as never)] });
  const { selectProfile } = await (async () => {
    let ctx!: ReturnType<typeof useSession>;
    function Grab() {
      ctx = useSession();
      return null;
    }
    render(
      <MemoryRouter>
        <SessionProvider>
          <Grab />
        </SessionProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(ctx).toBeDefined());
    return { selectProfile: () => ctx.selectProfile('p1') };
  })();
  await selectProfile();
  expect(document.documentElement.lang).toBe('ar');
});

test('/waiting : le sélecteur enregistre la langue sur le profil actif (set_locale)', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ status: 'pending' })] });
  const base = mocks.rpc.getMockImplementation()!;
  mocks.rpc.mockImplementation(async (name: string, args: object) => (name === 'set_locale' ? null : base(name, args)));
  renderApp('/waiting');
  fireEvent.change(await screen.findByLabelText('Langue'), { target: { value: 'ar' } });
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('set_locale', { p_locale: 'ar' }));
  expect(localStorage.getItem('kw.lang')).toBe('ar');
});

const offlineError = () => new KwError('KW_UNKNOWN', 'TypeError: Failed to fetch', { message: 'TypeError: Failed to fetch' });

test('redémarrage avec le même profil : le cache de lecture n’est pas vidé', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile()] });
  renderApp('/tree');
  await waitFor(() => expect(mocks.setCacheScope).toHaveBeenLastCalledWith('p1'));
  expect(mocks.clearRpcCache).not.toHaveBeenCalled();
});

test('redémarrage hors ligne : profil mémorisé ouvert en lecture seule', async () => {
  // premier lancement en ligne : les profils sont mémorisés
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile()] });
  renderApp('/tree');
  await waitFor(() => expect(mocks.setCacheScope).toHaveBeenLastCalledWith('p1'));
  cleanup();
  mocks.clearRpcCache.mockClear();
  mocks.setCacheScope.mockClear();

  // redémarrage sans réseau
  mocks.rpc.mockReset();
  mocks.rpc.mockRejectedValue(offlineError());
  renderApp('/tree');
  expect(await screen.findByText('Hors ligne : lecture seule')).toBeInTheDocument();
  expect(where()).toBe('/tree');
  expect(mocks.setCacheScope).toHaveBeenLastCalledWith('p1');
  expect(mocks.clearRpcCache).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalledWith('switch_profile', expect.anything());
});

test('hors ligne sans profil mémorisé : message d’erreur de chargement (jamais /register)', async () => {
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  mocks.rpc.mockRejectedValue(offlineError());
  renderApp('/tree');
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger vos profils');
});

test('hors ligne : un profil protégé par PIN n’est pas ouvert sans contrôle', async () => {
  localStorage.setItem('kw.profile', 'p1');
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  setupRpc({ profiles: [mkProfile({ has_pin: true })] });
  renderApp('/profiles');
  await screen.findByLabelText('Code PIN');
  cleanup();
  mocks.rpc.mockRejectedValue(offlineError());
  renderApp('/tree');
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger vos profils');
  expect(mocks.setCacheScope).not.toHaveBeenCalledWith('p1');
});

test('profil refusé → page d’attente avec un message dédié', async () => {
  setupRpc({ profiles: [mkProfile({ status: 'rejected' as never })] });
  renderApp('/login');
  await loginWithCode();
  await waitFor(() => expect(where()).toBe('/waiting'));
  expect(screen.getByText(/n'a pas été acceptée/)).toBeInTheDocument();
  expect(mocks.setCacheScope).toHaveBeenLastCalledWith(null);
});

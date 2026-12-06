import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import './i18n';
import { AppRoutes } from './App';
import { SessionContext, type MyProfile, type SessionValue } from './features/auth/useSession';

afterEach(cleanup);

test.each([
  ['/login', 'Connexion'],
  ['/tree/abc', 'Arbre familial'],
  ['/kinship/abc', 'Lien de parenté'],
  ['/admin/inscriptions', 'Arbre familial'], // non admin : renvoyé vers l'arbre
  ['/join/tok', 'Connexion'], // le lien d'invitation mène à la connexion
])('route %s affiche son titre', (path, title) => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
});

const sessionValue = (over: Partial<SessionValue>): SessionValue => ({
  status: 'signed_out',
  isAdmin: false,
  loading: false,
  loadError: false,
  offline: false,
  profiles: [],
  refresh: async () => {},
  selectProfile: async () => {},
  changeProfile: () => {},
  signOut: async () => {},
  ...over,
});

const approved: MyProfile = {
  profile_id: 'p1',
  person_id: 'x1',
  display_name: 'Aminata',
  status: 'approved',
  has_pin: false,
};

test.each([
  ['déconnecté', sessionValue({}), '/tree/abc'],
  ['en attente', sessionValue({ status: 'pending', profile: { ...approved, status: 'pending' } }), '/notifications'],
])('pas d’onglets de navigation pour un utilisateur %s', (_, value, path) => {
  render(
    <SessionContext.Provider value={value}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </SessionContext.Provider>,
  );
  expect(screen.queryByRole('navigation', { name: 'Navigation principale' })).toBeNull();
});

test('profil validé : onglets, onglet courant marqué et nom du profil dans le bandeau', () => {
  render(
    <SessionContext.Provider value={sessionValue({ status: 'ready', profile: approved, profiles: [approved] })}>
      <MemoryRouter initialEntries={['/notifications']}>
        <AppRoutes />
      </MemoryRouter>
    </SessionContext.Provider>,
  );
  const nav = screen.getByRole('navigation', { name: 'Navigation principale' });
  expect(within(nav).getByRole('link', { name: 'Notifications' }).getAttribute('aria-current')).toBe('page');
  expect(within(nav).queryByRole('link', { name: 'Administration' })).toBeNull();
  expect(screen.getByRole('banner').textContent).toContain('Aminata');
});

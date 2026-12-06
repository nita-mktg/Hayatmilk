import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { KwError } from '../../lib/supabase';
import SessionProvider from './SessionProvider';
import RegisterPage from './RegisterPage';
import { mkProfile, mocks, setupRpc } from './testUtils';

vi.mock('../../lib/supabase', async () => (await import('./testUtils')).supabaseMockFactory());

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
});
afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <SessionProvider>
        <RegisterPage />
      </SessionProvider>
    </MemoryRouter>,
  );
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function fillForm(birthYear: string) {
  await screen.findByRole('button', { name: "S'inscrire" });
  fill('Prénom (Écriture latine)', 'Aminata');
  fill('Nom de famille (Écriture latine)', 'Ag Mohamed');
  fireEvent.click(screen.getByLabelText('Femme'));
  fill('Année de naissance', birthYear);
  fill('Village ou fraction', 'Tchintabaraden');
  fill('Ville', 'Agadez');
  fill('Pays', 'Niger');
  fill('Nom du père', 'Mohamed');
  fill('Nom de la mère', 'Fatima');
}

test('inscription refuse l’envoi sans consentement', async () => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm('1990');
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Vous devez accepter pour continuer.');
  expect(mocks.rpc).not.toHaveBeenCalledWith('register_profile', expect.anything());
});

test('inscription valide : appelle register_profile avec les bons arguments', async () => {
  setupRpc({ profiles: [mkProfile({ profile_id: 'new-profile', status: 'pending' })] });
  renderPage();
  await fillForm('1990');
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('register_profile', {
      p_names: [{ script: 'latin', given_name: 'Aminata', family_name: 'Ag Mohamed' }],
      p_locale: 'fr',
      p_sex: 'F',
      p_birth_year: 1990,
      p_registration: {
        village: 'Tchintabaraden',
        city: 'Agadez',
        country: 'Niger',
        father_name: 'Mohamed',
        mother_name: 'Fatima',
      },
      p_pin: null,
    }),
  );
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('switch_profile', { p_profile_id: 'new-profile', p_pin: null }),
  );
});

test('inscription avec invitation : le jeton est transmis puis oublié', async () => {
  sessionStorage.setItem('kw.invitation', 'tok123');
  setupRpc({ profiles: [mkProfile({ profile_id: 'new-profile', status: 'pending' })] });
  renderPage();
  await fillForm('1990');
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('register_profile', expect.objectContaining({ p_invitation: 'tok123' })),
  );
  await waitFor(() => expect(sessionStorage.getItem('kw.invitation')).toBeNull());
});

test('inscription < 18 ans affiche l’erreur KW_UNDERAGE traduite', async () => {
  setupRpc({ profiles: [], registerError: new KwError('KW_UNDERAGE') });
  renderPage();
  await fillForm(String(new Date().getFullYear() - 10));
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Un profil est réservé aux personnes de 18 ans ou plus.',
  );
});

test('au moins un prénom est exigé', async () => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm('1990');
  fill('Prénom (Écriture latine)', '');
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez au moins un prénom.');
  expect(mocks.rpc).not.toHaveBeenCalledWith('register_profile', expect.anything());
});

test('moins de 18 ans : refus visible sans appel RPC', async () => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm(String(new Date().getFullYear() - 10));
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Un profil est réservé aux personnes de 18 ans ou plus.',
  );
  expect(mocks.rpc).not.toHaveBeenCalledWith('register_profile', expect.anything());
});

test.each(['', '1850', String(new Date().getFullYear() + 1)])('année invalide « %s » : pas d’appel RPC', async (y) => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm(y);
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez une année de naissance valide.');
  expect(mocks.rpc).not.toHaveBeenCalledWith('register_profile', expect.anything());
});

test('sexe manquant : message dédié', async () => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm('1990');
  fireEvent.click(screen.getByLabelText('Homme'));
  // décocher n’existe pas pour une radio : on remonte un formulaire neuf sans choix
  cleanup();
  renderPage();
  await screen.findByRole('button', { name: "S'inscrire" });
  fill('Prénom (Écriture latine)', 'Aminata');
  fill('Année de naissance', '1990');
  fireEvent.click(screen.getByLabelText(/J'accepte que les informations/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez votre sexe.');
});

test('PIN d’inscription invalide (pas 4 à 8 chiffres) : refusé sans appel RPC', async () => {
  setupRpc({ profiles: [] });
  renderPage();
  await fillForm('1990');
  fill('Code PIN (facultatif)', '12');
  fireEvent.click(screen.getByLabelText(/J'accepte/));
  fireEvent.click(screen.getByRole('button', { name: "S'inscrire" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Le code PIN doit comporter 4 à 8 chiffres.');
  expect(mocks.rpc).not.toHaveBeenCalledWith('register_profile', expect.anything());
});

import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import './i18n';
import { AppRoutes } from './App';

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

import { afterEach, expect, test } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { mkProfile, renderRoute } from '../auth/testUtils';
import AdminLayout from './AdminLayout';

afterEach(cleanup);

test('un membre non admin est redirigé hors de /admin', () => {
  renderRoute(<AdminLayout />, '/admin/inscriptions', '/admin/*', mkProfile(), false);
  expect(screen.getByTestId('where')).toHaveTextContent('/tree');
  expect(screen.queryByRole('link', { name: 'Conflits' })).toBeNull();
});

test('un admin voit les cinq sections', () => {
  renderRoute(<AdminLayout />, '/admin/inscriptions', '/admin/*', mkProfile(), true);
  expect(screen.getByTestId('where')).toHaveTextContent('/admin/inscriptions');
  for (const name of ['Inscriptions', 'Conflits', 'Bloquées', 'Fusion', 'Membres']) {
    expect(screen.getByRole('link', { name })).toBeInTheDocument();
  }
});

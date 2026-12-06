import { afterEach, expect, test } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { renderRoute } from '../auth/testUtils';
import JoinPage from './JoinPage';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

test('/join/:token garde le jeton et mène à la connexion', async () => {
  renderRoute(<JoinPage />, '/join/tok123', '/join/:token');
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/login'));
  expect(sessionStorage.getItem('kw.invitation')).toBe('tok123');
});

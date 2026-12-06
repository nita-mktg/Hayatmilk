import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import '../../i18n';
import SearchBox from './SearchBox';

const rpc = vi.fn();
vi.mock('../../lib/supabase', () => ({ rpc: (...a: unknown[]) => rpc(...a) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  rpc.mockReset();
});

test('échec de la recherche : message d’erreur, pas « Aucun résultat »', async () => {
  vi.useFakeTimers();
  rpc.mockRejectedValue(new Error('boom'));
  render(
    <MemoryRouter>
      <SearchBox />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ami' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(screen.getByRole('alert').textContent).toBe('La recherche a échoué.');
  expect(screen.queryByText('Aucun résultat.')).toBeNull();
});

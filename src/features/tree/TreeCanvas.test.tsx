import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import '../../i18n';
import i18n from '../../i18n';
import TreeCanvas from './TreeCanvas';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';

vi.mock('../../lib/supabase', () => ({
  supabase: {
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://x/p.jpg' }, error: null }) }) },
  },
}));

afterEach(() => {
  cleanup();
  void i18n.changeLanguage('fr');
});

const P = (id: string, given: string, script: 'latin' | 'arabic' = 'latin', over: Partial<PersonCard> = {}): PersonCard => ({
  id,
  sex: null,
  names: [{ script, given_name: given, family_name: null }],
  is_deceased: false,
  is_placeholder: false,
  photo_path: null,
  birth_year: 1980,
  phone: null,
  birth_date: null,
  city: null,
  country: null,
  extra_photos: null,
  ...over,
});

const win: TreeWindow = {
  persons: [P('c', 'Aminata'), P('f', 'محمد', 'arabic'), P('m', 'Fatima', 'latin', { is_placeholder: true })],
  links: [
    { id: 'l1', kind: 'parent_of', from_person: 'f', to_person: 'c', status: 'declared' },
    { id: 'l2', kind: 'parent_of', from_person: 'm', to_person: 'c', status: 'confirmed' },
  ],
};

function Where() {
  return <div data-testid="where">{useLocation().pathname + useLocation().search}</div>;
}
const setup = () =>
  render(
    <MemoryRouter initialEntries={['/tree/c']}>
      <TreeCanvas win={win} centerId="c" dir="ltr" />
      <Where />
    </MemoryRouter>,
  );

test('trait pointillé pour un lien declared, plein pour confirmed', () => {
  const { container } = setup();
  const declared = container.querySelector('line[data-status="declared"]')!;
  const confirmed = container.querySelector('line[data-status="confirmed"]')!;
  expect(declared.getAttribute('stroke-dasharray')).toBeTruthy();
  expect(confirmed.getAttribute('stroke-dasharray')).toBeNull();
});

test('toucher une personne navigue vers son arbre', () => {
  setup();
  fireEvent.click(screen.getByTestId('node-f'));
  expect(screen.getByTestId('where').textContent).toBe('/tree/f');
});

test('nom arabe dans l’interface française rendu dans <bdi>', () => {
  const { container } = setup();
  const bdi = [...container.querySelectorAll('bdi')].find((b) => b.textContent === 'محمد');
  expect(bdi).toBeTruthy();
  expect(bdi!.getAttribute('lang')).toBe('ar');
});

test('fiche à compléter : bouton Identifier mène à /declare?identify=', () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Identifier cette personne' }));
  expect(screen.getByTestId('where').textContent).toBe('/declare?identify=m');
});

test('détails ouvre la fiche avec le lien de parenté', () => {
  setup();
  fireEvent.click(screen.getAllByRole('button', { name: 'Détails' })[0]);
  const link = screen.getByRole('link', { name: 'Quel est notre lien ?' });
  expect(link.getAttribute('href')).toMatch(/^\/kinship\//);
});

test('appui long ouvre la fiche, mais pas après un déplacement', () => {
  vi.useFakeTimers();
  try {
    setup();
    const node = screen.getByTestId('node-f');
    fireEvent.pointerDown(node, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(node, { clientX: 120, clientY: 100 });
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.pointerDown(node, { clientX: 100, clientY: 100 });
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByRole('dialog')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import { mocks, renderRoute } from '../auth/testUtils';
import NotificationsPage from './NotificationsPage';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string, sex: 'M' | 'F' = 'M') => ({
  id,
  sex,
  names: [{ script: 'latin', given_name: given, family_name: null }],
  is_placeholder: false,
});
const NONE = {
  kind: 'none', up: 0, down: 0, half: false, ancestors: [], via_a: null, via_b: null, spouse_side: null,
  a_parent: null, a_parent_sex: null, b_parent: null, b_parent_sex: null, via_a_sex: null, via_b_sex: null,
};

const step1 = {
  request_id: 'r1',
  declaration_id: 'd1',
  step: 1,
  declarer: card('a1', 'Aghali'),
  target: card('x1', 'Aminata', 'F'),
  subject: card('a1', 'Aghali'),
  relation: NONE,
  relation_code: 'niece',
  created_at: '2026-12-01T10:00:00Z',
};
const step2 = {
  request_id: 'r2',
  declaration_id: 'd2',
  step: 2,
  declarer: card('k1', 'Kader'),
  target: card('m1', 'Moussa'),
  subject: card('i1', 'Ibrahim'),
  relation: { ...NONE, kind: 'blood', up: 2, down: 2, a_parent_sex: 'M', b_parent_sex: 'M' },
  relation_code: 'brother',
  created_at: '2026-12-02T10:00:00Z',
};

let answer: (() => void) | null;
beforeEach(() => {
  answer = null;
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'my_pending_requests') return [step1, step2];
    if (name === 'my_notifications') return [];
    if (name === 'answer_request') return new Promise<null>((res) => (answer = () => res(null)));
    throw new Error(`rpc inattendue ${name}`);
  });
});
afterEach(() => {
  cleanup();
  void i18n.changeLanguage('fr');
});

const renderPage = () => renderRoute(<NotificationsPage />, '/notifications', '/notifications');

test('carte de demande affiche le libellé de parenté et envoie answer_request', async () => {
  renderPage();
  // étape 1 : Aminata est la nièce d'Aghali, donc Aghali dit être son oncle
  expect(await screen.findByText(/dit être votre/)).toHaveTextContent('Aghali dit être votre oncle. Confirmez-vous ?');
  // étape 2 : relation calculée
  expect(screen.getByText(/est votre cousin/)).toHaveTextContent(
    'Ibrahim est votre cousin germain. Confirmez-vous ?',
  );
  expect(screen.getByRole('heading', { name: 'Demandes de confirmation' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Nouveaux liens à confirmer' })).toBeInTheDocument();

  const [confirm] = screen.getAllByRole('button', { name: 'Confirmer' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(confirm).toBeDisabled();
  await act(async () => answer?.());
  expect(mocks.rpc.mock.calls.filter((c) => c[0] === 'answer_request')).toEqual([
    ['answer_request', { p_request: 'r1', p_accept: true, p_reason: null }],
  ]);
  await waitFor(() => expect(screen.queryByText(/dit être votre/)).not.toBeInTheDocument());
});

test('refus avec raison facultative', async () => {
  renderPage();
  await screen.findByText(/dit être votre/);
  fireEvent.click(screen.getAllByRole('button', { name: 'Refuser' })[1]);
  fireEvent.change(screen.getByLabelText('Raison du refus (facultatif)'), { target: { value: 'Pas mon cousin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Envoyer le refus' }));
  await act(async () => answer?.());
  expect(mocks.rpc).toHaveBeenCalledWith('answer_request', { p_request: 'r2', p_accept: false, p_reason: 'Pas mon cousin' });
});

test('libellé arabe', async () => {
  await act(async () => i18n.changeLanguage('ar'));
  renderPage();
  expect(await screen.findByText(/ابن عم/)).toBeInTheDocument();
});

test('aucune demande', async () => {
  mocks.rpc.mockImplementation(async () => []);
  renderPage();
  expect(await screen.findByText('Aucune demande en attente.')).toBeInTheDocument();
});

test('demande d’accord (personne reliée par la déclaration) : mention dédiée', async () => {
  const consent = { ...step1, request_id: 'r3', consent: true };
  mocks.rpc.mockImplementation(async (name: string) => (name === 'my_pending_requests' ? [consent] : []));
  renderPage();
  expect(await screen.findByText(/vous relie/)).toHaveTextContent(
    'Cette déclaration vous relie aussi à cette famille : elle ne sera validée qu’avec votre accord.',
  );
});

const decl = { id: 'd9', relation_code: 'brother', status: 'disputed', declarer: card('a1', 'Aghali'), target: card('m1', 'Moussa') };
const notif = (id: string, kind: string, over: object = {}) => ({
  id, kind, payload: {}, created_at: '2026-12-03T10:00:00Z', read_at: null, declaration: null, person: null, ...over,
});

test('centre : toutes les notifications (contestation, conflit tranché, garde), marquées lues une fois vues', async () => {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'my_pending_requests') return [];
    if (name === 'my_notifications') {
      return [
        notif('n1', 'declaration_disputed', { declaration: decl }),
        notif('n2', 'dispute_resolved', { declaration: decl, payload: { upheld: false } }),
        notif('n3', 'guardianship_transferred', { person: card('w1', 'Fati', 'F'), read_at: '2026-12-03T11:00:00Z' }),
        notif('n4', 'kin_digest', { payload: { items: [{}, {}] } }),
      ];
    }
    return null;
  });
  renderPage();
  expect(await screen.findByText(/a été refusée/)).toHaveTextContent(
    'Votre déclaration « Frère : Moussa » a été refusée. L’équipe va examiner le conflit.',
  );
  expect(screen.getByText(/Conflit tranché/)).toHaveTextContent(
    'Conflit tranché : la déclaration « Frère : Moussa » d’Aghali est rejetée.',
  );
  expect(screen.getByText(/gardien/)).toHaveTextContent('Vous êtes désormais le gardien de la fiche de Fati.');
  expect(screen.getByText(/nouveaux liens/)).toHaveTextContent('2 nouveaux liens de parenté à confirmer.');
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('mark_notifications_read', { p_ids: ['n1', 'n2', 'n4'] }),
  );
});

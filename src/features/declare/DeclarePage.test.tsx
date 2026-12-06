import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { KwError } from '../../lib/supabase';
import { relationToPaths } from '../../lib/relations/catalog';
import type { PersonCard } from '../../lib/tree/types';
import { mocks, renderRoute } from '../auth/testUtils';
import DeclarePage from './DeclarePage';

vi.mock('../../lib/supabase', async () => (await import('../auth/testUtils')).supabaseMockFactory());

const card = (id: string, given: string, over: Partial<PersonCard> = {}): PersonCard => ({
  id,
  sex: 'M',
  names: [{ script: 'latin', given_name: given, family_name: null }],
  is_deceased: false,
  is_placeholder: false,
  photo_path: null,
  birth_year: null,
  phone: null,
  birth_date: null,
  city: null,
  country: null,
  extra_photos: null,
  ...over,
});

const ME = card('x1', 'Aminata', { sex: 'F' });
const MOUSSA = card('m1', 'Moussa');
type Handler = (args: Record<string, unknown>) => unknown;

function setup(handlers: Record<string, Handler>) {
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    const h = handlers[name];
    if (!h) throw new Error(`rpc inattendue ${name}`);
    return h(args);
  });
}

beforeEach(() => {
  mocks.rpc.mockReset();
});
afterEach(cleanup);

const renderDeclare = (path = '/declare') => renderRoute(<DeclarePage />, path, '/declare');

async function pickMoussa() {
  fireEvent.change(await screen.findByLabelText('Rechercher un membre'), { target: { value: 'Moussa' } });
  fireEvent.click(await screen.findByRole('button', { name: /Moussa/ }));
}

test('déclarer « frère » envoie les chemins du catalogue à submit_declaration', async () => {
  setup({ search_persons: () => [MOUSSA], submit_declaration: () => 'd1' });
  renderDeclare();
  fireEvent.click(screen.getByRole('button', { name: 'Frère' }));
  await pickMoussa();
  expect(await screen.findByText(/recevra une demande de confirmation/)).toHaveTextContent(
    'Moussa recevra une demande de confirmation.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'x1',
      p_target: 'm1',
      p_relation_code: 'brother',
      p_paths: relationToPaths('brother', { targetId: 'm1' }),
    }),
  );
  expect(await screen.findByText('Votre déclaration a été envoyée.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: "Retour à l'arbre" })).toHaveAttribute('href', '/tree');
});

test('relation préconfigurée par l’adresse (/declare?relation=father)', async () => {
  setup({ search_persons: () => [MOUSSA] });
  renderDeclare('/declare?relation=father');
  expect(await screen.findByLabelText('Rechercher un membre')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Frère' })).not.toBeInTheDocument();
});

test('neveu : le choix de l’intermédiaire est proposé', async () => {
  const father = card('f1', 'Intalla');
  const sister = card('s1', 'Fadimata', { sex: 'F' });
  setup({
    get_tree_window: () => ({
      persons: [ME, father, sister],
      links: [
        { id: 'l1', kind: 'parent_of', from_person: 'f1', to_person: 'x1', status: 'confirmed' },
        { id: 'l2', kind: 'parent_of', from_person: 'f1', to_person: 's1', status: 'confirmed' },
      ],
    }),
    search_persons: () => [MOUSSA],
    submit_declaration: () => 'd1',
  });
  renderDeclare();
  fireEvent.click(screen.getByRole('button', { name: 'Neveu' }));
  expect(await screen.findByRole('button', { name: 'Je ne sais pas' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Intalla' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fadimata' }));
  await pickMoussa();
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'x1',
      p_target: 'm1',
      p_relation_code: 'nephew',
      p_paths: relationToPaths('nephew', { targetId: 'm1', via: 's1' }),
    }),
  );
});

test('création de fiche : les doublons possibles sont proposés avant envoi', async () => {
  setup({
    find_similar_persons: () => [{ person: MOUSSA, score: 0.8 }],
    submit_declaration: () => 'd1',
  });
  renderDeclare('/declare?relation=brother');
  fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle fiche' }));
  fireEvent.change(screen.getByLabelText('Prénom (Écriture latine)'), { target: { value: 'Mousa' } });
  fireEvent.change(screen.getByLabelText('Année de naissance (facultatif)'), { target: { value: '1980' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

  expect(await screen.findByText('Est-ce cette personne ?')).toBeInTheDocument();
  expect(mocks.rpc).toHaveBeenCalledWith('find_similar_persons', {
    p_names: [{ script: 'latin', given_name: 'Mousa', family_name: null }],
    p_sex: 'M',
    p_parent_ids: [],
  });
  expect(mocks.rpc).not.toHaveBeenCalledWith('submit_declaration', expect.anything());

  fireEvent.click(screen.getByRole('button', { name: 'Non, créer une nouvelle fiche' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'x1',
      p_target: null,
      p_relation_code: 'brother',
      p_paths: relationToPaths('brother', {
        newTarget: {
          names: [{ script: 'latin', given_name: 'Mousa', family_name: null }],
          sex: 'M',
          birth_year: 1980,
          is_deceased: false,
        },
      }),
    }),
  );
});

test('doublon reconnu : la fiche existante devient la cible', async () => {
  setup({ find_similar_persons: () => [{ person: MOUSSA, score: 0.8 }], submit_declaration: () => 'd1' });
  renderDeclare('/declare?relation=brother');
  fireEvent.click(await screen.findByRole('button', { name: 'Nouvelle fiche' }));
  fireEvent.change(screen.getByLabelText('Prénom (Écriture latine)'), { target: { value: 'Mousa' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.click(await screen.findByRole('button', { name: /Moussa/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', expect.objectContaining({ p_target: 'm1' })),
  );
});

test('KW_CYCLE affiche l’erreur traduite', async () => {
  setup({
    search_persons: () => [MOUSSA],
    submit_declaration: () => {
      throw new KwError('KW_CYCLE');
    },
  });
  renderDeclare('/declare?relation=son');
  await pickMoussa();
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Ce lien ferait de quelqu’un son propre ancêtre.');
});

test('fiche à compléter : compléter (update_person) ou signaler un membre existant (suggest_merge)', async () => {
  const placeholder = card('ph', '', { is_placeholder: true, names: [] });
  setup({
    get_tree_window: () => ({ persons: [placeholder], links: [] }),
    kw_can_edit_person: () => true,
    update_person: () => null,
    search_persons: () => [MOUSSA],
    suggest_merge: () => null,
  });
  renderDeclare('/declare?identify=ph');
  fireEvent.click(await screen.findByRole('button', { name: 'Compléter cette fiche' }));
  fireEvent.change(screen.getByLabelText('Prénom (Écriture latine)'), { target: { value: 'Intalla' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('update_person', {
      p_person: 'ph',
      p_fields: {
        names: [{ script: 'latin', given_name: 'Intalla', family_name: null }],
        sex: 'M',
        birth_year: null,
        is_deceased: false,
      },
    }),
  );
  expect(await screen.findByText('Fiche mise à jour.')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: "C'est un membre existant" }));
  await pickMoussa();
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('suggest_merge', { p_placeholder: 'ph', p_person: 'm1' }));
  expect(await screen.findByText(/l'équipe va examiner/)).toBeInTheDocument();
});

test('fiche à compléter non modifiable : pas de bouton Compléter', async () => {
  setup({
    get_tree_window: () => ({ persons: [card('ph', '', { is_placeholder: true, names: [] })], links: [] }),
    kw_can_edit_person: () => false,
  });
  renderDeclare('/declare?identify=ph');
  expect(await screen.findByRole('button', { name: "C'est un membre existant" })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Compléter cette fiche' })).not.toBeInTheDocument();
});

test('grand-père paternel au catalogue : chemins parent puis parent', async () => {
  setup({ search_persons: () => [MOUSSA], submit_declaration: () => 'd1' });
  renderDeclare();
  fireEvent.click(screen.getByRole('button', { name: 'Grand-père paternel' }));
  await pickMoussa();
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'x1',
      p_target: 'm1',
      p_relation_code: 'grandfather_paternal',
      p_paths: relationToPaths('grandfather_paternal', { targetId: 'm1' }),
    }),
  );
});

test('petit-fils : l’intermédiaire est choisi parmi mes enfants', async () => {
  const son = card('c1', 'Alhassane');
  setup({
    get_tree_window: (args) => {
      expect(args).toEqual({ p_center: 'x1', p_up: 2, p_down: 1 });
      return {
        persons: [ME, son],
        links: [{ id: 'l1', kind: 'parent_of', from_person: 'x1', to_person: 'c1', status: 'confirmed' }],
      };
    },
    search_persons: () => [MOUSSA],
    submit_declaration: () => 'd1',
  });
  renderDeclare();
  fireEvent.click(screen.getByRole('button', { name: 'Petit-fils' }));
  expect(await screen.findByText('Choisissez votre enfant dont c’est l’enfant.')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Alhassane' }));
  await pickMoussa();
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'x1',
      p_target: 'm1',
      p_relation_code: 'grandson',
      p_paths: relationToPaths('grandson', { targetId: 'm1', via: 'c1' }),
    }),
  );
});

test('« Déclarer pour » : une fiche dont je suis le gardien devient le déclarant', async () => {
  const ward = card('w1', 'Fati', { sex: 'F' });
  setup({ my_wards: () => [ward], search_persons: () => [MOUSSA], submit_declaration: () => 'd1' });
  renderDeclare();
  fireEvent.click(await screen.findByRole('radio', { name: 'Fati' }));
  expect(screen.getByRole('radio', { name: 'Moi-même' })).not.toBeChecked();
  expect(screen.getByText(/Cette personne est, pour/)).toHaveTextContent('Cette personne est, pour Fati :');
  fireEvent.click(screen.getByRole('button', { name: 'Frère' }));
  await pickMoussa();
  fireEvent.click(await screen.findByRole('button', { name: 'Envoyer' }));
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith('submit_declaration', {
      p_declarer: 'w1',
      p_target: 'm1',
      p_relation_code: 'brother',
      p_paths: relationToPaths('brother', { targetId: 'm1' }),
    }),
  );
});

test('sans fiche gardée : pas de choix « Déclarer pour »', async () => {
  setup({ my_wards: () => [] });
  renderDeclare();
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('my_wards'));
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
});

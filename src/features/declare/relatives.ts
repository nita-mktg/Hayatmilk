// Proches d'une personne lus dans une fenêtre d'arbre (liens visibles, hors liens contestés).
import type { RelationCode } from '../../lib/relations/catalog';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';

const live = (w: TreeWindow) => w.links.filter((l) => l.status !== 'disputed');
const uniq = (ids: string[]) => [...new Set(ids)];

export const parentsOf = (w: TreeWindow, id: string) =>
  live(w).filter((l) => l.kind === 'parent_of' && l.to_person === id).map((l) => l.from_person);

export const childrenOf = (w: TreeWindow, id: string) =>
  live(w).filter((l) => l.kind === 'parent_of' && l.from_person === id).map((l) => l.to_person);

export const siblingsOf = (w: TreeWindow, id: string) =>
  uniq(parentsOf(w, id).flatMap((p) => childrenOf(w, p))).filter((c) => c !== id);

export const spousesOf = (w: TreeWindow, id: string) =>
  live(w)
    .filter((l) => l.kind === 'spouse_of' && (l.from_person === id || l.to_person === id))
    .map((l) => (l.from_person === id ? l.to_person : l.from_person));

export function cards(w: TreeWindow, ids: string[]): PersonCard[] {
  return ids.map((id) => w.persons.find((p) => p.id === id)).filter((p): p is PersonCard => !!p);
}

export const parentOfSex = (w: TreeWindow, id: string, sex: 'M' | 'F') =>
  cards(w, parentsOf(w, id)).find((p) => p.sex === sex);

/**
 * Intermédiaires possibles (étape 'via' du catalogue) : frères et sœurs pour un neveu ou une nièce,
 * frères et sœurs du père (ou de la mère) pour un cousin paternel (ou maternel), enfants pour un
 * petit-enfant. Fenêtre : 2 générations au-dessus de `me` (et 1 en dessous pour un petit-enfant).
 */
export function viaCandidates(code: RelationCode, w: TreeWindow, me: string): PersonCard[] {
  if (code === 'nephew' || code === 'niece') return cards(w, siblingsOf(w, me));
  if (code === 'grandson' || code === 'granddaughter') return cards(w, childrenOf(w, me));
  if (code === 'cousin_paternal' || code === 'cousin_maternal') {
    const parent = parentOfSex(w, me, code === 'cousin_paternal' ? 'M' : 'F');
    return parent ? cards(w, siblingsOf(w, parent.id)) : [];
  }
  return [];
}

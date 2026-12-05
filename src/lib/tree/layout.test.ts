import { describe, expect, test } from 'vitest';
import { layoutTree } from './layout';
import type { PersonCard, TreeLink, TreeWindow } from './types';

const P = (id: string, birth_year: number | null = null): PersonCard => ({
  id,
  sex: null,
  names: [{ script: 'latin', given_name: id, family_name: null }],
  is_deceased: false,
  is_placeholder: false,
  photo_path: null,
  birth_year,
  phone: null,
  birth_date: null,
  city: null,
  country: null,
  extra_photos: null,
});
let n = 0;
const parent = (from: string, to: string, status: TreeLink['status'] = 'confirmed'): TreeLink => ({
  id: `l${n++}`,
  kind: 'parent_of',
  from_person: from,
  to_person: to,
  status,
});
const spouse = (a: string, b: string): TreeLink => ({
  id: `l${n++}`,
  kind: 'spouse_of',
  from_person: a < b ? a : b,
  to_person: a < b ? b : a,
  status: 'confirmed',
});
const pos = (r: ReturnType<typeof layoutTree>, id: string) => r.nodes.find((x) => x.id === id)!;

const family: TreeWindow = {
  persons: [P('c', 1990), P('f', 1960), P('m', 1962), P('k', 2015), P('s', 1991), P('sib', 1995)],
  links: [parent('f', 'c'), parent('m', 'c'), parent('f', 'sib'), parent('m', 'sib'), spouse('c', 's'), parent('c', 'k'), parent('s', 'k'), spouse('f', 'm')],
};

describe('layoutTree', () => {
  test('centre en (0,0), parents au-dessus, enfants en dessous', () => {
    const r = layoutTree(family, 'c', 'ltr');
    expect(pos(r, 'c')).toMatchObject({ x: 0, y: 0, generation: 0 });
    expect(pos(r, 'f').y).toBe(-1);
    expect(pos(r, 'm').generation).toBe(-1);
    expect(pos(r, 'k').y).toBe(1);
    expect(pos(r, 's').y).toBe(0);
    expect(Math.abs(pos(r, 's').x - pos(r, 'c').x)).toBe(1);
    expect(pos(r, 'sib').y).toBe(0);
  });

  test('aucun chevauchement sur une fratrie de 12 enfants avec conjoints', () => {
    const persons = [P('p1'), P('p2')];
    const links = [spouse('p1', 'p2')];
    for (let i = 0; i < 12; i++) {
      const c = `c${String(i).padStart(2, '0')}`;
      persons.push(P(c, 1980 + i), P(`w${i}`));
      links.push(parent('p1', c), parent('p2', c), spouse(c, `w${i}`));
    }
    persons.push(P('g1', 2010));
    links.push(parent('c03', 'g1'), parent('w3', 'g1'));
    const r = layoutTree({ persons, links }, 'c00', 'ltr');
    expect(r.nodes).toHaveLength(persons.length);
    const seen = new Set<string>();
    for (const nd of r.nodes) {
      for (const o of r.nodes) {
        if (o !== nd && o.y === nd.y) expect(Math.abs(o.x - nd.x)).toBeGreaterThanOrEqual(1);
      }
      const k = `${nd.x},${nd.y}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    }
    expect(pos(r, 'c00').x).toBe(0);
    // conjoint à côté
    expect(Math.abs(pos(r, 'w5').x - pos(r, 'c05').x)).toBe(1);
  });

  test('frères et sœurs ordonnés par année de naissance, inconnue en dernier', () => {
    const w: TreeWindow = {
      persons: [P('f'), P('a', 2000), P('b', null), P('c', 1990)],
      links: [parent('f', 'a'), parent('f', 'b'), parent('f', 'c')],
    };
    const r = layoutTree(w, 'a', 'ltr');
    expect(pos(r, 'c').x).toBeLessThan(pos(r, 'a').x);
    expect(pos(r, 'a').x).toBeLessThan(pos(r, 'b').x);
  });

  test('en rtl, l’aîné est à droite', () => {
    const ltr = layoutTree(family, 'c', 'ltr');
    const rtl = layoutTree(family, 'c', 'rtl');
    expect(pos(ltr, 'c').x).toBeLessThan(pos(ltr, 'sib').x);
    expect(pos(rtl, 'c').x).toBeGreaterThan(pos(rtl, 'sib').x);
    expect(pos(rtl, 'c').x).toBe(0);
  });

  test('statut des arêtes conservé', () => {
    const w: TreeWindow = {
      persons: [P('a'), P('b'), P('c')],
      links: [parent('a', 'b', 'declared'), parent('a', 'c', 'disputed')],
    };
    const r = layoutTree(w, 'a', 'ltr');
    expect(r.edges).toContainEqual({ from: 'a', to: 'b', kind: 'parent_of', status: 'declared' });
    expect(r.edges).toContainEqual({ from: 'a', to: 'c', kind: 'parent_of', status: 'disputed' });
  });

  test('deux conjoints sont chacun voisin immédiat de la personne commune', () => {
    const w: TreeWindow = {
      persons: [P('c', 1970), P('s1'), P('s2'), P('k1', 2000), P('k2', 2002)],
      links: [spouse('c', 's1'), spouse('c', 's2'), parent('c', 'k1'), parent('s1', 'k1'), parent('c', 'k2'), parent('s2', 'k2')],
    };
    const r = layoutTree(w, 'c', 'ltr');
    expect(Math.abs(pos(r, 'c').x - pos(r, 's1').x)).toBe(1);
    expect(Math.abs(pos(r, 'c').x - pos(r, 's2').x)).toBe(1);
    expect(new Set(r.nodes.filter((x) => x.y === 0).map((x) => x.x)).size).toBe(3);
  });
});

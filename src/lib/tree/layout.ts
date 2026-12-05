import type { LinkStatus, PersonCard, TreeWindow } from './types';

export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  generation: number;
}
export interface LayoutEdge {
  from: string;
  to: string;
  kind: 'parent_of' | 'spouse_of';
  status: LinkStatus;
}
export interface TreeLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

interface Unit {
  members: string[]; // ordre d'affichage
  desired: number | null; // centre souhaité (moyenne de la position des parents)
}

const birthOf = (byId: Map<string, PersonCard>, id: string) => byId.get(id)?.birth_year ?? Infinity;
const cmpBirthId = (byId: Map<string, PersonCard>) => (a: string, b: string) =>
  birthOf(byId, a) - birthOf(byId, b) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Mise en page en unités abstraites : x = emplacement (écart minimal 1), y = génération
 * (0 = centre, ascendants négatifs). En `rtl`, l'axe x est inversé (le centre reste en 0).
 */
export function layoutTree(win: TreeWindow, centerId: string, dir: 'ltr' | 'rtl'): TreeLayout {
  const byId = new Map(win.persons.map((p) => [p.id, p]));
  if (!byId.has(centerId)) return { nodes: [], edges: [] };

  const parentsOf = new Map<string, string[]>();
  const spousesOf = new Map<string, string[]>();
  const adj = new Map<string, { id: string; delta: number }[]>();
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const l of win.links) {
    if (!byId.has(l.from_person) || !byId.has(l.to_person)) continue;
    if (l.kind === 'parent_of') {
      push(parentsOf, l.to_person, l.from_person);
      push(adj, l.from_person, { id: l.to_person, delta: 1 });
      push(adj, l.to_person, { id: l.from_person, delta: -1 });
    } else {
      push(spousesOf, l.from_person, l.to_person);
      push(spousesOf, l.to_person, l.from_person);
      push(adj, l.from_person, { id: l.to_person, delta: 0 });
      push(adj, l.to_person, { id: l.from_person, delta: 0 });
    }
  }

  // Générations : parcours en largeur depuis le centre.
  const gen = new Map<string, number>([[centerId, 0]]);
  const queue = [centerId];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    for (const { id, delta } of adj.get(cur) ?? []) {
      if (gen.has(id)) continue;
      gen.set(id, gen.get(cur)! + delta);
      queue.push(id);
    }
  }

  const rows = new Map<number, string[]>();
  for (const [id, g] of gen) push(rows, g, id);
  const cmp = cmpBirthId(byId);
  const xOf = new Map<string, number>();

  for (const g of [...rows.keys()].sort((a, b) => a - b)) {
    const ids = rows.get(g)!;
    const inRow = new Set(ids);
    const desiredOf = (id: string): number | null => {
      const xs = (parentsOf.get(id) ?? []).filter((p) => xOf.has(p)).map((p) => xOf.get(p)!);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
    };

    // Unités = composantes de conjoints de la ligne (couple, ou conjoint multiple).
    const done = new Set<string>();
    const units: Unit[] = [];
    for (const start of [...ids].sort(cmp)) {
      if (done.has(start)) continue;
      const comp = [start];
      done.add(start);
      for (let i = 0; i < comp.length; i++) {
        for (const s of spousesOf.get(comp[i]) ?? []) {
          if (inRow.has(s) && !done.has(s)) {
            done.add(s);
            comp.push(s);
          }
        }
      }
      const withParents = comp.filter((m) => desiredOf(m) !== null).sort(cmp);
      const without = comp.filter((m) => desiredOf(m) === null).sort(cmp);
      // Un conjoint multiple au milieu : chaque conjoint est voisin immédiat de la personne commune.
      let members = [...withParents, ...without];
      if (members.length > 2) {
        const inComp = (a: string, b: string) => (spousesOf.get(a) ?? []).includes(b);
        const count = (m: string) => members.filter((o) => o !== m && inComp(m, o)).length;
        const hub = members.reduce((best, m) => (count(m) > count(best) ? m : best), members[0]);
        const others = members.filter((m) => m !== hub);
        members = [...others.filter((_, i) => i % 2 === 0), hub, ...others.filter((_, i) => i % 2 === 1)];
      }
      const ds = withParents.map((m) => desiredOf(m)!);
      units.push({
        members,
        desired: ds.length ? ds.reduce((a, b) => a + b, 0) / ds.length : null,
      });
    }
    const guided = units
      .filter((u) => u.desired !== null)
      .sort((a, b) => a.desired! - b.desired! || cmp(a.members[0], b.members[0]));
    const free = units.filter((u) => u.desired === null).sort((a, b) => cmp(a.members[0], b.members[0]));

    // Placement de gauche à droite sans chevauchement, puis recentrage global de la ligne.
    let next = Number.NEGATIVE_INFINITY;
    const placed: { unit: Unit; start: number }[] = [];
    for (const u of [...guided, ...free]) {
      const w = u.members.length;
      const start =
        u.desired === null
          ? Number.isFinite(next) ? next : 0
          : Math.max(u.desired - (w - 1) / 2, next);
      placed.push({ unit: u, start });
      next = start + w;
    }
    const shifts = placed
      .filter((p) => p.unit.desired !== null)
      .map((p) => p.unit.desired! - (p.start + (p.unit.members.length - 1) / 2));
    const shift = shifts.length ? shifts.reduce((a, b) => a + b, 0) / shifts.length : 0;
    for (const { unit, start } of placed) unit.members.forEach((m, i) => xOf.set(m, start + shift + i));
  }

  // Le centre est l'origine ; rtl inverse l'axe (sans -0).
  const cx = xOf.get(centerId)!;
  const flip = dir === 'rtl' ? -1 : 1;
  const norm = (v: number) => (v === 0 ? 0 : v);
  const nodes: LayoutNode[] = [...gen.keys()].map((id) => ({
    id,
    x: norm(flip * (xOf.get(id)! - cx)),
    y: norm(gen.get(id)!),
    generation: norm(gen.get(id)!),
  }));
  const edges: LayoutEdge[] = win.links
    .filter((l) => gen.has(l.from_person) && gen.has(l.to_person))
    .map((l) => ({ from: l.from_person, to: l.to_person, kind: l.kind, status: l.status }));
  return { nodes, edges };
}

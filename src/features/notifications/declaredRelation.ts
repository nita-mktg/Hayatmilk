// Relation déclarée (code du catalogue : « la cible est le/la … du déclarant ») vue depuis la cible :
// « le déclarant est le/la … de la cible », au format de relation_between pour relationLabel.
import type { RelationCode } from '../../lib/relations/catalog';
import type { Relation } from '../../lib/relations/labels';

const BASE: Relation = {
  kind: 'blood', up: 0, down: 0, half: false, ancestors: [], via_a: null, via_b: null, spouse_side: null,
  a_parent: null, a_parent_sex: null, b_parent: null, b_parent_sex: null, via_a_sex: null, via_b_sex: null,
};

export function declaredRelation(code: RelationCode): Relation {
  const blood = (up: number, down: number, over: Partial<Relation> = {}): Relation => ({ ...BASE, up, down, ...over });
  switch (code) {
    case 'father':
    case 'mother':
      return blood(0, 1);
    case 'son':
    case 'daughter':
      return blood(1, 0);
    case 'brother':
    case 'sister':
      return blood(1, 1);
    case 'half_brother_paternal':
    case 'half_brother_maternal':
    case 'half_sister_paternal':
    case 'half_sister_maternal':
      return blood(1, 1, { half: true });
    case 'husband':
    case 'wife':
      return { ...BASE, kind: 'spouse' };
    // la cible est l'oncle / la tante : le déclarant est son neveu, par le parent du déclarant
    case 'uncle_paternal':
    case 'aunt_paternal':
      return blood(1, 2, { b_parent_sex: 'M' });
    case 'uncle_maternal':
    case 'aunt_maternal':
      return blood(1, 2, { b_parent_sex: 'F' });
    case 'nephew':
    case 'niece':
      return blood(2, 1);
    case 'cousin_paternal':
      return blood(2, 2, { b_parent_sex: 'M' });
    case 'cousin_maternal':
      return blood(2, 2, { b_parent_sex: 'F' });
    // la cible est le grand-parent : le déclarant est son petit-enfant
    case 'grandfather_paternal':
    case 'grandmother_paternal':
    case 'grandfather_maternal':
    case 'grandmother_maternal':
      return blood(0, 2);
    case 'grandson':
    case 'granddaughter':
      return blood(2, 0);
  }
}

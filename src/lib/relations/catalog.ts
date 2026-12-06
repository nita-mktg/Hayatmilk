// Traduit une relation choisie dans l'interface en chemins de liens de base
// (le JSON `p_paths` de la RPC submit_declaration). Chaque chemin part du déclarant
// et sa dernière étape aboutit à la cible.

export type RelationCode =
  | 'father' | 'mother' | 'son' | 'daughter' | 'brother' | 'sister'
  | 'half_brother_paternal' | 'half_brother_maternal' | 'half_sister_paternal' | 'half_sister_maternal'
  | 'husband' | 'wife'
  | 'uncle_paternal' | 'uncle_maternal' | 'aunt_paternal' | 'aunt_maternal'
  | 'nephew' | 'niece' | 'cousin_paternal' | 'cousin_maternal'
  | 'grandfather_paternal' | 'grandmother_paternal' | 'grandfather_maternal' | 'grandmother_maternal'
  | 'grandson' | 'granddaughter';

export type StepKind = 'father' | 'mother' | 'parent' | 'child' | 'spouse';

export interface PersonName {
  script: 'latin' | 'arabic' | 'tifinagh';
  given_name: string;
  family_name?: string | null;
}

export interface NewPerson {
  names: PersonName[];
  sex: 'M' | 'F';
  birth_year?: number | null;
  is_deceased?: boolean;
}

export interface Step {
  step: StepKind;
  person: string | null;
  new_person: NewPerson | null;
}

export type Path = Step[];

export interface RelationOptions {
  targetId?: string;
  newTarget?: NewPerson;
  /** Personne intermédiaire connue (ex. le frère dont on déclare le fils). */
  via?: string;
}

// Gabarits : étapes intermédiaires, la dernière étape (vers la cible) est toujours ajoutée.
// 'via' marque l'étape intermédiaire 'child' que l'utilisateur peut préciser.
type Mid = 'father' | 'mother' | 'via';
interface Template {
  paths: Mid[][];
  last: StepKind;
}

const parentLine = (first: 'father' | 'mother'): Mid[][] => [[first, 'father'], [first, 'mother']];

const TEMPLATES: Record<RelationCode, Template> = {
  father: { paths: [[]], last: 'father' },
  mother: { paths: [[]], last: 'mother' },
  son: { paths: [[]], last: 'child' },
  daughter: { paths: [[]], last: 'child' },
  brother: { paths: [['father'], ['mother']], last: 'child' },
  sister: { paths: [['father'], ['mother']], last: 'child' },
  half_brother_paternal: { paths: [['father']], last: 'child' },
  half_sister_paternal: { paths: [['father']], last: 'child' },
  half_brother_maternal: { paths: [['mother']], last: 'child' },
  half_sister_maternal: { paths: [['mother']], last: 'child' },
  husband: { paths: [[]], last: 'spouse' },
  wife: { paths: [[]], last: 'spouse' },
  uncle_paternal: { paths: parentLine('father'), last: 'child' },
  aunt_paternal: { paths: parentLine('father'), last: 'child' },
  uncle_maternal: { paths: parentLine('mother'), last: 'child' },
  aunt_maternal: { paths: parentLine('mother'), last: 'child' },
  nephew: { paths: [['father', 'via'], ['mother', 'via']], last: 'child' },
  niece: { paths: [['father', 'via'], ['mother', 'via']], last: 'child' },
  cousin_paternal: { paths: parentLine('father').map((p) => [...p, 'via']), last: 'child' },
  cousin_maternal: { paths: parentLine('mother').map((p) => [...p, 'via']), last: 'child' },
  grandfather_paternal: { paths: [['father']], last: 'father' },
  grandmother_paternal: { paths: [['father']], last: 'mother' },
  grandfather_maternal: { paths: [['mother']], last: 'father' },
  grandmother_maternal: { paths: [['mother']], last: 'mother' },
  // l'intermédiaire est l'enfant du déclarant, parent de la cible
  grandson: { paths: [['via']], last: 'child' },
  granddaughter: { paths: [['via']], last: 'child' },
};

export function relationToPaths(code: RelationCode, opts: RelationOptions): Path[] {
  const { paths, last } = TEMPLATES[code];
  const final: Step = { step: last, person: opts.targetId ?? null, new_person: opts.newTarget ?? null };
  return paths.map((mids) => [
    ...mids.map((m): Step =>
      m === 'via'
        ? { step: 'child', person: opts.via ?? null, new_person: null }
        : { step: m, person: null, new_person: null },
    ),
    { ...final },
  ]);
}

export function relationNeedsVia(code: RelationCode): 'none' | 'optional' {
  return TEMPLATES[code].paths.some((p) => p.includes('via')) ? 'optional' : 'none';
}

export const RELATION_CODES = Object.keys(TEMPLATES) as RelationCode[];

/** Sexe imposé à la cible (comme kw_relation_spec côté serveur) ; null si libre (cousin). */
export function relationTargetSex(code: RelationCode): 'M' | 'F' | null {
  if (code.startsWith('cousin')) return null;
  return /^(father|son|brother|half_brother|husband|uncle|nephew|grandfather|grandson)/.test(code) ? 'M' : 'F';
}

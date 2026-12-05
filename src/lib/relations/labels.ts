// Libellé d'une parenté calculée par la RPC relation_between, du point de vue
// « B est le/la … de A ». Fonctions pures : pas de dépendance à i18next.
import tmhLocale from '../../i18n/locales/tmh.json';

export type Sex = 'M' | 'F';

/** Miroir du JSON renvoyé par relation_between. */
export interface Relation {
  kind: 'self' | 'blood' | 'spouse' | 'in_law' | 'none';
  /** Générations de A jusqu'à l'ancêtre commun. */
  up: number;
  /** Générations de l'ancêtre commun jusqu'à B. */
  down: number;
  half: boolean;
  ancestors: string[];
  /** Enfant de l'ancêtre commun sur la branche de A / de B. */
  via_a: string | null;
  via_b: string | null;
  /** in_law : saut conjugal du côté de A (« … de votre conjoint ») ou de B (« conjoint de votre … »). */
  spouse_side: 'a' | 'b' | null;
  /** Parent de A / de B sur le chemin vers l'ancêtre commun (côté paternel ou maternel). */
  a_parent: string | null;
  a_parent_sex: Sex | null;
  b_parent: string | null;
  b_parent_sex: Sex | null;
}

export interface LabelContext {
  lang: 'fr' | 'ar' | 'tmh';
  bSex: Sex;
}

type Dict = Record<string, string>;
type Translate = (key: string, params?: Record<string, string | number>) => string;

const FR: Dict = {
  'kin.self': 'vous-même',
  'kin.none': 'aucun lien connu',
  'kin.father': 'père',
  'kin.mother': 'mère',
  'kin.son': 'fils',
  'kin.daughter': 'fille',
  'kin.brother': 'frère',
  'kin.sister': 'sœur',
  'kin.half_brother': 'demi-frère',
  'kin.half_sister': 'demi-sœur',
  'kin.grandfather': 'grand-père',
  'kin.grandmother': 'grand-mère',
  'kin.grandson': 'petit-fils',
  'kin.granddaughter': 'petite-fille',
  'kin.great_prefix': 'arrière-',
  'kin.uncle': 'oncle',
  'kin.aunt': 'tante',
  'kin.nephew': 'neveu',
  'kin.niece': 'nièce',
  'kin.great_uncle': 'grand-oncle',
  'kin.great_aunt': 'grand-tante',
  'kin.grand_nephew': 'petit-neveu',
  'kin.grand_niece': 'petite-nièce',
  'kin.cousin_first_m': 'cousin germain',
  'kin.cousin_first_f': 'cousine germaine',
  'kin.cousin_degree_m': 'cousin au {{degree}} degré',
  'kin.cousin_degree_f': 'cousine au {{degree}} degré',
  'kin.ordinal_first': '1er',
  'kin.ordinal': '{{n}}e',
  'kin.generation_gap_one': "{{n}} génération d'écart",
  'kin.generation_gap_other': "{{n}} générations d'écart",
  'kin.with_gap': '{{label}}, {{gap}}',
  'kin.husband': 'mari',
  'kin.wife': 'femme',
  'kin.in_law_spouse_of_m': 'conjoint de votre {{rel}}',
  'kin.in_law_spouse_of_f': 'conjointe de votre {{rel}}',
  'kin.in_law_of_spouse': '{{rel}} de votre conjoint',
};

// Terminologie tamasheq à fournir par la communauté : tmh.json est pré-rempli en français.
const TMH: Dict = Object.fromEntries(
  Object.entries(tmhLocale).filter((e): e is [string, string] => typeof e[1] === 'string'),
);

function translator(dict: Dict): Translate {
  return (key, params = {}) =>
    (dict[key] ?? FR[key]).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ''));
}

const opposite = (sex: Sex): Sex => (sex === 'M' ? 'F' : 'M');

// ------------------------------------------------------------ fr / tmh (clés kin.*)

function bloodLabel(rel: Relation, sex: Sex, t: Translate): string {
  const { up, down } = rel;
  const g = (male: string, female: string) => t(sex === 'M' ? male : female);
  const great = (n: number) => t('kin.great_prefix').repeat(Math.max(0, n));

  if (up === 0 && down === 1) return g('kin.son', 'kin.daughter');
  if (up === 1 && down === 0) return g('kin.father', 'kin.mother');
  if (up === 0) return great(down - 2) + g('kin.grandson', 'kin.granddaughter');
  if (down === 0) return great(up - 2) + g('kin.grandfather', 'kin.grandmother');
  if (up === 1 && down === 1) {
    return rel.half ? g('kin.half_brother', 'kin.half_sister') : g('kin.brother', 'kin.sister');
  }
  if (down === 1) return up === 2 ? g('kin.uncle', 'kin.aunt') : great(up - 3) + g('kin.great_uncle', 'kin.great_aunt');
  if (up === 1) {
    return down === 2 ? g('kin.nephew', 'kin.niece') : great(down - 3) + g('kin.grand_nephew', 'kin.grand_niece');
  }
  if (up === 2 && down === 2) return g('kin.cousin_first_m', 'kin.cousin_first_f');

  const n = Math.min(up, down) - 1;
  const degree = n === 1 ? t('kin.ordinal_first') : t('kin.ordinal', { n });
  const label = t(sex === 'M' ? 'kin.cousin_degree_m' : 'kin.cousin_degree_f', { degree });
  if (up === down) return label;
  const gap = Math.abs(up - down);
  return t('kin.with_gap', {
    label,
    gap: t(gap === 1 ? 'kin.generation_gap_one' : 'kin.generation_gap_other', { n: gap }),
  });
}

function keyedLabel(rel: Relation, sex: Sex, t: Translate): string {
  switch (rel.kind) {
    case 'self':
      return t('kin.self');
    case 'none':
      return t('kin.none');
    case 'spouse':
      return t(sex === 'M' ? 'kin.husband' : 'kin.wife');
    case 'blood':
      return bloodLabel(rel, sex, t);
    case 'in_law':
      if (rel.spouse_side === 'a') return t('kin.in_law_of_spouse', { rel: bloodLabel(rel, sex, t) });
      // le lien de sang mène de A au conjoint de B, supposé de l'autre sexe que B
      return t(sex === 'M' ? 'kin.in_law_spouse_of_m' : 'kin.in_law_spouse_of_f', {
        rel: bloodLabel(rel, opposite(sex), t),
      });
  }
}

// ------------------------------------------------------------ ar

function arBlood(rel: Relation, sex: Sex): string {
  const { up, down } = rel;
  const m = sex === 'M';
  const side = (paternal: string, maternal: string, unknown: string, parentSex: Sex | null) =>
    parentSex === 'M' ? paternal : parentSex === 'F' ? maternal : unknown;

  if (up === 0 && down === 1) return m ? 'ابن' : 'ابنة';
  if (up === 1 && down === 0) return m ? 'أب' : 'أم';
  if (up === 1 && down === 1) {
    if (rel.half) return m ? 'أخ غير شقيق' : 'أخت غير شقيقة';
    return m ? 'أخ' : 'أخت';
  }
  if (up === 0 && down === 2) return m ? 'حفيد' : 'حفيدة';
  if (up === 2 && down === 0) return m ? 'جد' : 'جدة';
  if (up === 0) return `${m ? 'حفيد' : 'حفيدة'} من الجيل ${down}`;
  if (down === 0) return `${m ? 'جد' : 'جدة'} من الجيل ${up}`;
  if (up === 2 && down === 1) {
    return m
      ? side('عم', 'خال', 'عم أو خال', rel.a_parent_sex)
      : side('عمة', 'خالة', 'عمة أو خالة', rel.a_parent_sex);
  }
  if (up === 1 && down === 2) {
    return `${m ? 'ابن' : 'ابنة'} ${side('الأخ', 'الأخت', 'الأخ أو الأخت', rel.b_parent_sex)}`;
  }
  if (up === 2 && down === 2) {
    return `${m ? 'ابن' : 'بنت'} ${side('عم', 'خال', 'عم أو خال', rel.a_parent_sex)}`;
  }
  return `${m ? 'قريب' : 'قريبة'} من الدرجة ${up + down}`;
}

/** Forme définie pour le complément d'une annexion (أخت → الأخت) ; les expressions composées restent telles quelles. */
const definite = (label: string) => (/\s/.test(label) || label.startsWith('ال') ? label : `ال${label}`);

function arLabel(rel: Relation, sex: Sex): string {
  switch (rel.kind) {
    case 'self':
      return 'أنت';
    case 'none':
      return 'لا قرابة معروفة';
    case 'spouse':
      return sex === 'M' ? 'زوج' : 'زوجة';
    case 'blood':
      return arBlood(rel, sex);
    case 'in_law':
      if (rel.spouse_side === 'a') return `${arBlood(rel, sex)} الزوج(ة)`;
      return `${sex === 'M' ? 'زوج' : 'زوجة'} ${definite(arBlood(rel, opposite(sex)))}`;
  }
}

// ------------------------------------------------------------ API

export function relationLabel(rel: Relation, ctx: LabelContext): string {
  switch (ctx.lang) {
    case 'ar':
      return arLabel(rel, ctx.bSex);
    case 'tmh':
      return keyedLabel(rel, ctx.bSex, translator(TMH));
    case 'fr':
      return keyedLabel(rel, ctx.bSex, translator(FR));
  }
}

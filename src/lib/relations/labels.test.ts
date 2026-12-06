import { describe, expect, test, vi } from 'vitest';
import tmh from '../../i18n/locales/tmh.json';
import { relationLabel, type Relation } from './labels';

const NONE: Relation = {
  kind: 'none',
  up: 0,
  down: 0,
  half: false,
  ancestors: [],
  via_a: null,
  via_b: null,
  spouse_side: null,
  a_parent: null,
  a_parent_sex: null,
  b_parent: null,
  b_parent_sex: null,
  via_a_sex: null,
  via_b_sex: null,
};

function blood(up: number, down: number, extra: Partial<Relation> = {}): Relation {
  return { ...NONE, kind: 'blood', up, down, ancestors: ['x'], ...extra };
}

type Row = [string, Relation, string, string];

const fr = (rel: Relation, bSex: 'M' | 'F') => relationLabel(rel, { lang: 'fr', bSex });
const ar = (rel: Relation, bSex: 'M' | 'F') => relationLabel(rel, { lang: 'ar', bSex });

describe('relationLabel fr', () => {
  const rows: Row[] = [
    ['0,1', blood(0, 1), 'fils', 'fille'],
    ['1,0', blood(1, 0), 'père', 'mère'],
    ['1,1', blood(1, 1), 'frère', 'sœur'],
    ['1,1 half', blood(1, 1, { half: true }), 'demi-frère', 'demi-sœur'],
    ['0,2', blood(0, 2), 'petit-fils', 'petite-fille'],
    ['2,0', blood(2, 0), 'grand-père', 'grand-mère'],
    ['0,3', blood(0, 3), 'arrière-petit-fils', 'arrière-petite-fille'],
    ['4,0', blood(4, 0), 'arrière-arrière-grand-père', 'arrière-arrière-grand-mère'],
    ['2,1', blood(2, 1), 'oncle', 'tante'],
    ['1,2', blood(1, 2), 'neveu', 'nièce'],
    ['3,1', blood(3, 1), 'grand-oncle', 'grand-tante'],
    ['1,3', blood(1, 3), 'petit-neveu', 'petite-nièce'],
    ['2,2', blood(2, 2), 'cousin germain', 'cousine germaine'],
    ['3,3', blood(3, 3), 'cousin au 2e degré', 'cousine au 2e degré'],
    ['4,4', blood(4, 4), 'cousin au 3e degré', 'cousine au 3e degré'],
    ['2,3', blood(2, 3), "cousin au 1er degré, 1 génération d'écart", "cousine au 1er degré, 1 génération d'écart"],
    ['5,3', blood(5, 3), "cousin au 2e degré, 2 générations d'écart", "cousine au 2e degré, 2 générations d'écart"],
    ['spouse', { ...NONE, kind: 'spouse' }, 'mari', 'femme'],
    // B est le conjoint de la sœur de A (saut conjugal côté B ; lien A → conjoint de B = 1,1)
    ['in_law b', { ...blood(1, 1), kind: 'in_law', spouse_side: 'b' }, 'conjoint de votre sœur', 'conjointe de votre frère'],
    // B est le frère / la sœur du conjoint de A
    ['in_law a', { ...blood(1, 1), kind: 'in_law', spouse_side: 'a' }, 'frère de votre conjoint', 'sœur de votre conjoint'],
    ['in_law a père', { ...blood(1, 0), kind: 'in_law', spouse_side: 'a' }, 'père de votre conjoint', 'mère de votre conjoint'],
  ];
  test.each(rows)('%s', (_name, rel, m, f) => {
    expect(fr(rel, 'M')).toBe(m);
    expect(fr(rel, 'F')).toBe(f);
  });

  test('extensions hors tableau : arrière-grand-oncle, arrière-petit-neveu', () => {
    expect(fr(blood(4, 1), 'M')).toBe('arrière-grand-oncle');
    expect(fr(blood(1, 4), 'F')).toBe('arrière-petite-nièce');
  });

  test('self et none', () => {
    expect(fr({ ...NONE, kind: 'self' }, 'M')).toBe('vous-même');
    expect(fr(NONE, 'F')).toBe('aucun lien connu');
  });
});

describe('relationLabel ar', () => {
  const pat = { a_parent: 'p', a_parent_sex: 'M' as const };
  const mat = { a_parent: 'p', a_parent_sex: 'F' as const };
  const rows: Row[] = [
    ['0,1', blood(0, 1), 'ابن', 'ابنة'],
    ['1,0', blood(1, 0), 'أب', 'أم'],
    ['1,1', blood(1, 1), 'أخ', 'أخت'],
    ['1,1 half', blood(1, 1, { half: true }), 'أخ غير شقيق', 'أخت غير شقيقة'],
    ['0,2', blood(0, 2), 'حفيد', 'حفيدة'],
    ['2,0', blood(2, 0), 'جد', 'جدة'],
    ['0,3', blood(0, 3), 'حفيد من الجيل 3', 'حفيدة من الجيل 3'],
    ['4,0', blood(4, 0), 'جد من الجيل 4', 'جدة من الجيل 4'],
    ['2,1 paternel', blood(2, 1, pat), 'عم', 'عمة'],
    ['2,1 maternel', blood(2, 1, mat), 'خال', 'خالة'],
    ['1,2 fils du frère', blood(1, 2, { b_parent: 'p', b_parent_sex: 'M' }), 'ابن الأخ', 'ابنة الأخ'],
    ['1,2 fils de la sœur', blood(1, 2, { b_parent: 'p', b_parent_sex: 'F' }), 'ابن الأخت', 'ابنة الأخت'],
    // grand-oncle : frère / sœur du grand-parent (via_a) ; الأب / الأم selon le parent de A
    ['3,1 frère du grand-père paternel', blood(3, 1, { ...pat, via_a: 'g', via_a_sex: 'M' }), 'عم الأب', 'عمة الأب'],
    ['3,1 frère de la grand-mère paternelle', blood(3, 1, { ...pat, via_a: 'g', via_a_sex: 'F' }), 'خال الأب', 'خالة الأب'],
    ['3,1 frère du grand-père maternel', blood(3, 1, { ...mat, via_a: 'g', via_a_sex: 'M' }), 'عم الأم', 'عمة الأم'],
    ['3,1 frère de la grand-mère maternelle', blood(3, 1, { ...mat, via_a: 'g', via_a_sex: 'F' }), 'خال الأم', 'خالة الأم'],
    // petit-neveu : petit-enfant du frère / de la sœur (via_b)
    ['1,3 petit-fils du frère', blood(1, 3, { via_b: 's', via_b_sex: 'M' }), 'حفيد الأخ', 'حفيدة الأخ'],
    ['1,3 petit-fils de la sœur', blood(1, 3, { via_b: 's', via_b_sex: 'F' }), 'حفيد الأخت', 'حفيدة الأخت'],
    // cousins germains : côté (parent de A) × sexe de l'oncle / la tante (parent de B)
    ['2,2 fils de l’oncle paternel', blood(2, 2, { ...pat, b_parent: 'u', b_parent_sex: 'M' }), 'ابن عم', 'بنت عم'],
    ['2,2 fils de la tante paternelle', blood(2, 2, { ...pat, b_parent: 'u', b_parent_sex: 'F' }), 'ابن عمة', 'بنت عمة'],
    ['2,2 fils de l’oncle maternel', blood(2, 2, { ...mat, b_parent: 'u', b_parent_sex: 'M' }), 'ابن خال', 'بنت خال'],
    ['2,2 fils de la tante maternelle', blood(2, 2, { ...mat, b_parent: 'u', b_parent_sex: 'F' }), 'ابن خالة', 'بنت خالة'],
    ['3,3', blood(3, 3), 'ابن عم من الدرجة 2', 'بنت عم من الدرجة 2'],
    ['4,4', blood(4, 4), 'ابن عم من الدرجة 3', 'بنت عم من الدرجة 3'],
    ['2,3', blood(2, 3), 'ابن عم من الدرجة 1، فارق جيل واحد', 'بنت عم من الدرجة 1، فارق جيل واحد'],
    ['5,3', blood(5, 3), 'ابن عم من الدرجة 2، فارق جيلين', 'بنت عم من الدرجة 2، فارق جيلين'],
    ['2,6', blood(2, 6), 'ابن عم من الدرجة 1، فارق 4 أجيال', 'بنت عم من الدرجة 1، فارق 4 أجيال'],
    ['spouse', { ...NONE, kind: 'spouse' }, 'زوج', 'زوجة'],
    ['in_law b', { ...blood(1, 1), kind: 'in_law', spouse_side: 'b' }, 'زوج الأخت', 'زوجة الأخ'],
    ['in_law a', { ...blood(1, 1), kind: 'in_law', spouse_side: 'a' }, 'أخ الزوج(ة)', 'أخت الزوج(ة)'],
  ];
  test.each(rows)('%s', (_name, rel, m, f) => {
    expect(ar(rel, 'M')).toBe(m);
    expect(ar(rel, 'F')).toBe(f);
  });

  test('côté inconnu', () => {
    expect(ar(blood(2, 1), 'M')).toBe('عم أو خال');
    expect(ar(blood(2, 1, pat), 'M')).toBe('عم');
    expect(ar(blood(2, 2, pat), 'F')).toBe('بنت عم أو عمة');
    expect(ar(blood(2, 2), 'F')).toBe('بنت عم أو خال');
    expect(ar(blood(3, 1), 'M')).toBe('عم أو خال الوالد');
    expect(ar(blood(1, 3), 'F')).toBe('حفيدة الأخ أو الأخت');
    // au-delà du tableau
    expect(ar(blood(4, 1), 'M')).toBe('قريب من الدرجة 5');
  });

  test('self et none', () => {
    expect(ar({ ...NONE, kind: 'self' }, 'M')).toBe('أنت');
    expect(ar(NONE, 'M')).toBe('لا قرابة معروفة');
  });
});

describe('relationLabel tmh', () => {
  test('les clés kin.* sont en attente de traduction (libellé français)', () => {
    expect(tmh._todo).toBe(true);
    const kinKeys = Object.keys(tmh).filter((k) => k.startsWith('kin.'));
    expect(kinKeys.length).toBeGreaterThan(20);
  });

  test('tmh renvoie le libellé de la clé kin.* (français tant que _todo)', () => {
    const samples: [Relation, 'M' | 'F'][] = [
      [blood(1, 0), 'M'],
      [blood(1, 1, { half: true }), 'F'],
      [blood(2, 1), 'F'],
      [blood(0, 3), 'M'],
      [blood(3, 3), 'F'],
      [blood(5, 3), 'M'],
      [{ ...NONE, kind: 'spouse' }, 'F'],
      [{ ...blood(1, 1), kind: 'in_law', spouse_side: 'b' }, 'M'],
    ];
    for (const [rel, sex] of samples) {
      expect(relationLabel(rel, { lang: 'tmh', bSex: sex })).toBe(fr(rel, sex));
    }
    expect(relationLabel(blood(1, 0), { lang: 'tmh', bSex: 'M' })).toBe(tmh['kin.father']);
  });

  test('tmh lit ses libellés dans tmh.json', async () => {
    vi.resetModules();
    vi.doMock('../../i18n/locales/tmh.json', () => ({
      default: { ...tmh, 'kin.father': 'ⴰⴱⴰ', 'kin.in_law_spouse_of_m': '{{rel}} ⵏ ⵜⴰⵎⵟⵟⵓⵜ' },
    }));
    const fresh = await import('./labels');
    expect(fresh.relationLabel(blood(1, 0), { lang: 'tmh', bSex: 'M' })).toBe('ⴰⴱⴰ');
    expect(
      fresh.relationLabel({ ...blood(0, 1), kind: 'in_law', spouse_side: 'b' }, { lang: 'tmh', bSex: 'M' }),
    ).toBe(`${tmh['kin.daughter']} ⵏ ⵜⴰⵎⵟⵟⵓⵜ`);
    vi.doUnmock('../../i18n/locales/tmh.json');
  });
});

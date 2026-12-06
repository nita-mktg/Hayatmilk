import { describe, expect, test } from 'vitest';
import { RELATION_CODES, relationNeedsVia, relationTargetSex, relationToPaths, type NewPerson, type Step } from './catalog';

const up = (step: 'father' | 'mother'): Step => ({ step, person: null, new_person: null });
const child = (person: string | null = null): Step => ({ step: 'child', person, new_person: null });
const to = (step: Step['step'], person = 'T'): Step => ({ step, person, new_person: null });

describe('relationToPaths', () => {
  test('father / mother', () => {
    expect(relationToPaths('father', { targetId: 'T' })).toEqual([[to('father')]]);
    expect(relationToPaths('mother', { targetId: 'T' })).toEqual([[to('mother')]]);
  });

  test('son / daughter', () => {
    expect(relationToPaths('son', { targetId: 'T' })).toEqual([[to('child')]]);
    expect(relationToPaths('daughter', { targetId: 'T' })).toEqual([[to('child')]]);
  });

  test('brother / sister', () => {
    const expected = [
      [up('father'), to('child')],
      [up('mother'), to('child')],
    ];
    expect(relationToPaths('brother', { targetId: 'T' })).toEqual(expected);
    expect(relationToPaths('sister', { targetId: 'T' })).toEqual(expected);
  });

  test('demi-frères / demi-sœurs paternels et maternels', () => {
    expect(relationToPaths('half_brother_paternal', { targetId: 'T' })).toEqual([[up('father'), to('child')]]);
    expect(relationToPaths('half_sister_paternal', { targetId: 'T' })).toEqual([[up('father'), to('child')]]);
    expect(relationToPaths('half_brother_maternal', { targetId: 'T' })).toEqual([[up('mother'), to('child')]]);
    expect(relationToPaths('half_sister_maternal', { targetId: 'T' })).toEqual([[up('mother'), to('child')]]);
  });

  test('husband / wife', () => {
    expect(relationToPaths('husband', { targetId: 'T' })).toEqual([[to('spouse')]]);
    expect(relationToPaths('wife', { targetId: 'T' })).toEqual([[to('spouse')]]);
  });

  test('oncles / tantes paternels', () => {
    const expected = [
      [up('father'), up('father'), to('child')],
      [up('father'), up('mother'), to('child')],
    ];
    expect(relationToPaths('uncle_paternal', { targetId: 'T' })).toEqual(expected);
    expect(relationToPaths('aunt_paternal', { targetId: 'T' })).toEqual(expected);
  });

  test('oncles / tantes maternels', () => {
    const expected = [
      [up('mother'), up('father'), to('child')],
      [up('mother'), up('mother'), to('child')],
    ];
    expect(relationToPaths('uncle_maternal', { targetId: 'T' })).toEqual(expected);
    expect(relationToPaths('aunt_maternal', { targetId: 'T' })).toEqual(expected);
  });

  test('neveu / nièce via le frère ou la sœur', () => {
    const expected = [
      [up('father'), child('B'), to('child')],
      [up('mother'), child('B'), to('child')],
    ];
    expect(relationToPaths('nephew', { targetId: 'T', via: 'B' })).toEqual(expected);
    expect(relationToPaths('niece', { targetId: 'T', via: 'B' })).toEqual(expected);
  });

  test('cousins paternels / maternels, intermédiaire facultatif', () => {
    expect(relationToPaths('cousin_paternal', { targetId: 'T', via: 'U' })).toEqual([
      [up('father'), up('father'), child('U'), to('child')],
      [up('father'), up('mother'), child('U'), to('child')],
    ]);
    expect(relationToPaths('cousin_maternal', { targetId: 'T' })).toEqual([
      [up('mother'), up('father'), child(), to('child')],
      [up('mother'), up('mother'), child(), to('child')],
    ]);
  });

  test('nouvelle fiche cible : new_person sur la dernière étape, person null', () => {
    const newTarget: NewPerson = {
      names: [{ script: 'latin', given_name: 'Awa', family_name: null }],
      sex: 'F',
      is_deceased: true,
    };
    expect(relationToPaths('daughter', { newTarget })).toEqual([[{ step: 'child', person: null, new_person: newTarget }]]);
  });
});

describe('relationNeedsVia', () => {
  test('optional pour neveux, nièces et cousins ; none sinon', () => {
    expect(relationNeedsVia('nephew')).toBe('optional');
    expect(relationNeedsVia('niece')).toBe('optional');
    expect(relationNeedsVia('cousin_paternal')).toBe('optional');
    expect(relationNeedsVia('father')).toBe('none');
    expect(relationNeedsVia('brother')).toBe('none');
  });
});

describe('grands-parents et petits-enfants', () => {
  test('grand-père / grand-mère paternels et maternels : parent puis parent', () => {
    expect(relationToPaths('grandfather_paternal', { targetId: 'T' })).toEqual([[up('father'), to('father')]]);
    expect(relationToPaths('grandmother_paternal', { targetId: 'T' })).toEqual([[up('father'), to('mother')]]);
    expect(relationToPaths('grandfather_maternal', { targetId: 'T' })).toEqual([[up('mother'), to('father')]]);
    expect(relationToPaths('grandmother_maternal', { targetId: 'T' })).toEqual([[up('mother'), to('mother')]]);
  });

  test('petit-fils / petite-fille : enfant (intermédiaire facultatif) puis enfant', () => {
    expect(relationToPaths('grandson', { targetId: 'T' })).toEqual([[child(), to('child')]]);
    expect(relationToPaths('granddaughter', { targetId: 'T', via: 'C' })).toEqual([[child('C'), to('child')]]);
    expect(relationNeedsVia('grandson')).toBe('optional');
    expect(relationNeedsVia('grandfather_paternal')).toBe('none');
  });
});

describe('relationTargetSex', () => {
  test('suit le gabarit serveur', () => {
    const m = ['father', 'son', 'brother', 'half_brother_paternal', 'half_brother_maternal', 'husband', 'uncle_paternal', 'uncle_maternal', 'nephew',
      'grandfather_paternal', 'grandfather_maternal', 'grandson'];
    for (const c of RELATION_CODES) {
      expect(relationTargetSex(c), c).toBe(c.startsWith('cousin') ? null : m.includes(c) ? 'M' : 'F');
    }
  });
});

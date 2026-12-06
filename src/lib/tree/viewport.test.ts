import { expect, test } from 'vitest';
import { clientDeltaToUnits } from './viewport';

test('delta écran converti selon l’échelle du viewBox', () => {
  expect(clientDeltaToUnits(10, 5, 1000, 600, 500, 300)).toEqual({ dx: 20, dy: 10 });
});
test('échelle uniforme « meet » : la plus grande des deux', () => {
  expect(clientDeltaToUnits(10, 10, 1000, 200, 500, 400)).toEqual({ dx: 20, dy: 20 });
});
test('taille inconnue : inchangé', () => {
  expect(clientDeltaToUnits(3, 4, 1000, 600, 0, 0)).toEqual({ dx: 3, dy: 4 });
});

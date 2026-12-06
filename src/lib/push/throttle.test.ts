import { expect, test } from 'vitest';
import { shouldPush } from './throttle';

const now = new Date('2026-12-05T12:00:00Z');
const ago = (h: number) => new Date(now.getTime() - h * 3600_000);

test('shouldPush : pas de push si la précédente date de moins de 6 h', () => {
  expect(shouldPush(ago(1), now)).toBe(false);
  expect(shouldPush(ago(5.99), now)).toBe(false);
});

test('shouldPush : push si aucune précédente', () => {
  expect(shouldPush(null, now)).toBe(true);
});

test('shouldPush : push si la précédente a 6 h ou plus', () => {
  expect(shouldPush(ago(6), now)).toBe(true);
  expect(shouldPush(ago(30), now)).toBe(true);
});

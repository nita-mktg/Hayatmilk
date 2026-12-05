import { describe, expect, test } from 'vitest';
import fr from './locales/fr.json';
import ar from './locales/ar.json';
import tmh from './locales/tmh.json';
import i18n, { setLanguage } from './index';

const keys = (o: object) => Object.keys(o).filter((k) => !k.startsWith('_'));

describe('i18n', () => {
  test('toutes les clés fr existent en ar et tmh', () => {
    for (const k of keys(fr)) {
      expect(ar, `ar.${k}`).toHaveProperty([k]);
      expect(tmh, `tmh.${k}`).toHaveProperty([k]);
    }
  });

  test('tmh est marqué à relire', () => {
    expect(tmh).toMatchObject({ _review: true, _todo: true });
  });

  test('setLanguage("ar") met dir="rtl" sur <html> et mémorise la langue', () => {
    setLanguage('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
    expect(localStorage.getItem('kw.lang')).toBe('ar');
    expect(i18n.t('nav.tree')).toBe(ar['nav.tree']);
    setLanguage('fr');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

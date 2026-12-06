import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import fr from './locales/fr.json';
import ar from './locales/ar.json';
import tmh from './locales/tmh.json';

export type Lang = 'fr' | 'ar' | 'tmh';
export const LANGS: Lang[] = ['fr', 'ar', 'tmh'];
const STORAGE_KEY = 'kw.lang';

function storedLang(): Lang {
  const v = localStorage.getItem(STORAGE_KEY);
  return LANGS.includes(v as Lang) ? (v as Lang) : 'fr';
}

function applyToDocument(lang: Lang): void {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

void i18n.use(initReactI18next).init({
  resources: { fr: { translation: fr }, ar: { translation: ar }, tmh: { translation: tmh } },
  lng: storedLang(),
  fallbackLng: 'fr',
  interpolation: { escapeValue: false },
});
applyToDocument(storedLang());

export function setLanguage(lang: Lang): void {
  localStorage.setItem(STORAGE_KEY, lang);
  applyToDocument(lang);
  void i18n.changeLanguage(lang);
}

export default i18n;

import type { TFunction } from 'i18next';
import { KwError } from '../../lib/supabase';

/** Message traduit d'une erreur (code KW_* connu), sinon message générique. */
export function errorMessage(t: TFunction, e: unknown): string {
  const key = `errors.${e instanceof KwError ? e.code : 'KW_UNKNOWN'}`;
  return t(key, { defaultValue: t('errors.generic') });
}

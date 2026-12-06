import { KwError } from '../../lib/supabase';

/** switch_profile et set_pin retournent un code plutôt que de lever (les compteurs d'échecs doivent persister). */
export function assertPinOk(result: unknown): void {
  if (result === 'bad_pin') throw new KwError('KW_BAD_PIN');
  if (result === 'locked') throw new KwError('KW_PIN_LOCKED');
}

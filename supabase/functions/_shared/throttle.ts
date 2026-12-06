/** Intervalle minimal entre deux push pour un même destinataire (6 heures). */
export const PUSH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Vrai si aucune push précédente, ou si elle date d'au moins 6 heures. */
export function shouldPush(lastPushedAt: Date | null, now: Date): boolean {
  return lastPushedAt === null || now.getTime() - lastPushedAt.getTime() >= PUSH_INTERVAL_MS;
}

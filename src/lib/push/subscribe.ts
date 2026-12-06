import { rpc } from '../supabase';

export type PushFailure = 'ios_install' | 'unsupported' | 'denied';

export class PushError extends Error {
  reason: PushFailure;
  constructor(reason: PushFailure) {
    super(reason);
    this.name = 'PushError';
    this.reason = reason;
  }
}

/** iPhone/iPad dans Safari, hors écran d'accueil : les push web n'y sont possibles qu'une fois installée. */
export function needsIosInstall(): boolean {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
  return ios && !standalone;
}

function urlBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const padded = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/**
 * Demande la permission puis abonne le navigateur ; à appeler depuis une action de l'utilisateur.
 * Lève PushError : `ios_install` (afficher le guide d'installation, sans demander la permission),
 * `unsupported`, `denied`.
 */
export async function subscribeToPush(): Promise<void> {
  if (needsIosInstall()) throw new PushError('ios_install');
  const key = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
  if (!key || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new PushError('unsupported');
  }
  if ((await Notification.requestPermission()) !== 'granted') throw new PushError('denied');
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) }));
  await rpc('save_push_subscription', { p_sub: sub.toJSON() });
}

/** Désabonne ce navigateur côté serveur et côté navigateur (silencieux s'il n'était pas abonné). */
export async function unsubscribeFromPush(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  try {
    await rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  } finally {
    await sub.unsubscribe();
  }
}

/** Idem, sans jamais échouer ni bloquer : à appeler avant une déconnexion ou un changement de profil. */
export async function quietUnsubscribeFromPush(): Promise<void> {
  try {
    await unsubscribeFromPush();
  } catch {
    /* hors ligne ou aucun profil actif : rien à retirer */
  }
}

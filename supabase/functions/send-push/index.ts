// Edge Function Deno appelée par un Database Webhook (INSERT sur public.notifications).
// Protégée par un secret partagé (en-tête x-kelewey-webhook-secret) ; ne fait pas confiance au corps de
// la requête : la notification est relue par son id. La règle « une push par destinataire toutes les
// 6 heures » est appliquée de façon atomique par kw_claim_push_slot (même durée que shouldPush).
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';

const MESSAGES: Record<string, { title: string; body: string }> = {
  fr: { title: 'KelEwey', body: 'Vous avez de nouvelles confirmations de parenté' },
  ar: { title: 'KelEwey', body: 'لديك تأكيدات قرابة جديدة' },
  tmh: { title: 'KelEwey', body: 'Vous avez de nouvelles confirmations de parenté' }, // brouillon français, à traduire
};

function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`variable d'environnement manquante : ${name}`);
  return v;
}

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
const WEBHOOK_SECRET = env('WEBHOOK_SECRET');
webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));

/** Comparaison à temps constant (empreintes SHA-256 de même longueur). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const xa = new Uint8Array(x);
  const ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const given = req.headers.get('x-kelewey-webhook-secret') ?? '';
  if (!(await safeEqual(given, WEBHOOK_SECRET))) return new Response('unauthorized', { status: 401 });

  let body: { type?: unknown; record?: { id?: unknown } };
  try {
    body = await req.json();
  } catch {
    return new Response('bad request', { status: 400 });
  }
  const id = body?.record?.id;
  if (typeof body?.type !== 'string' || typeof id !== 'string' || !UUID_RE.test(id)) {
    return new Response('bad request', { status: 400 });
  }
  if (body.type !== 'INSERT') return new Response('skip');

  // Données de la notification relues en base, pas dans le corps de la requête.
  const { data: notif } = await db.from('notifications').select('recipient_person, read_at').eq('id', id).maybeSingle();
  if (!notif || notif.read_at) return new Response('skip');

  const { data: profiles } = await db.from('profiles').select('id, locale').eq('person_id', notif.recipient_person);
  const ids = (profiles ?? []).map((p) => p.id);
  if (ids.length === 0) return new Response('no profile');
  const { data: subs } = await db.from('push_subscriptions').select('profile_id, endpoint, p256dh, auth').in('profile_id', ids);
  if (!subs?.length) return new Response('no subscription');

  // Place prise avant l'envoi : des webhooks simultanés ne peuvent pas tous envoyer.
  const { data: claimed } = await db.rpc('kw_claim_push_slot', { p_notification: id });
  if (claimed !== true) return new Response('throttled');

  let sent = 0;
  for (const s of subs) {
    const locale = profiles!.find((p) => p.id === s.profile_id)?.locale ?? 'fr';
    const msg = MESSAGES[locale] ?? MESSAGES.fr;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ ...msg, url: '/notifications' }),
      );
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
    }
  }
  return new Response(`sent ${sent}`);
});

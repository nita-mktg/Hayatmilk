// Edge Function Deno appelée par un Database Webhook (INSERT/UPDATE sur public.notifications).
// Au plus une push par destinataire toutes les 6 heures (shouldPush), dans la langue du profil.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';
import { shouldPush } from '../_shared/throttle.ts';

const MESSAGES: Record<string, { title: string; body: string }> = {
  fr: { title: 'KelEwey', body: 'Vous avez de nouvelles confirmations de parenté' },
  ar: { title: 'KelEwey', body: 'لديك تأكيدات قرابة جديدة' },
  tmh: { title: 'KelEwey', body: 'Vous avez de nouvelles confirmations de parenté' }, // brouillon français, à traduire
};

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT')!, Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);

Deno.serve(async (req) => {
  const { record } = (await req.json()) as { record?: { id: string; recipient_person: string; read_at: string | null } };
  if (!record || record.read_at) return new Response('skip');

  const { data: last } = await db
    .from('notifications')
    .select('pushed_at')
    .eq('recipient_person', record.recipient_person)
    .not('pushed_at', 'is', null)
    .order('pushed_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const lastPushedAt = last?.pushed_at ? new Date(last.pushed_at) : null;
  if (!shouldPush(lastPushedAt, new Date())) return new Response('throttled');

  const { data: profiles } = await db.from('profiles').select('id, locale').eq('person_id', record.recipient_person);
  const ids = (profiles ?? []).map((p) => p.id);
  if (ids.length === 0) return new Response('no profile');
  const { data: subs } = await db.from('push_subscriptions').select('profile_id, endpoint, p256dh, auth').in('profile_id', ids);

  let sent = 0;
  for (const s of subs ?? []) {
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
  if (sent > 0) await db.from('notifications').update({ pushed_at: new Date().toISOString() }).eq('id', record.id);
  return new Response(`sent ${sent}`);
});

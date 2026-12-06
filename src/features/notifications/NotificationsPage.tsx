import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/supabase';
import NotificationItem, { type AppNotification } from './NotificationItem';
import RequestCard, { type PendingRequest } from './RequestCard';

/**
 * Centre de notifications : demandes de confirmation en attente (my_pending_requests), regroupées
 * par étape, puis toutes les notifications du profil (my_notifications), marquées lues une fois vues.
 */
export default function NotificationsPage() {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<PendingRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  // non lues au chargement : restent signalées « Nouveau » pendant la visite
  const [unread, setUnread] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    rpc<PendingRequest[]>('my_pending_requests')
      .then((r) => live && setRequests(r))
      .catch(() => live && setFailed(true));
    rpc<AppNotification[]>('my_notifications')
      .then((list) => {
        if (!live) return;
        setItems(list);
        const ids = list.filter((n) => !n.read_at).map((n) => n.id);
        setUnread(new Set(ids));
        if (ids.length > 0) rpc('mark_notifications_read', { p_ids: ids }).catch(() => {});
      })
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, []);

  const remove = (id: string) => setRequests((rs) => rs && rs.filter((r) => r.request_id !== id));

  const group = (step: 1 | 2, title: string) => {
    const list = requests?.filter((r) => r.step === step) ?? [];
    if (list.length === 0) return null;
    return (
      <section className="notif-group">
        <h2>{title}</h2>
        {list.map((r) => (
          <RequestCard key={r.request_id} request={r} onAnswered={() => remove(r.request_id)} />
        ))}
      </section>
    );
  };

  return (
    <main className="narrow">
      <h1>{t('page.notifications')}</h1>
      {failed && <p role="alert">{t('requests.loadError')}</p>}
      {!requests && !failed && <p role="status">{t('app.loading')}</p>}
      {requests?.length === 0 && <p className="banner">{t('requests.empty')}</p>}
      {group(1, t('requests.groupStep1'))}
      {group(2, t('requests.groupStep2'))}
      {items && items.length > 0 && (
        <section className="notif-group">
          <h2>{t('notif.title')}</h2>
          <ul className="notification-list">
            {items.map((n) => (
              <NotificationItem key={n.id} item={n} unread={unread.has(n.id)} />
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

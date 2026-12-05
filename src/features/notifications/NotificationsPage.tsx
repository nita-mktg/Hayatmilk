import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/supabase';
import RequestCard, { type PendingRequest } from './RequestCard';

/** Demandes de confirmation en attente (my_pending_requests), regroupées par étape. */
export default function NotificationsPage() {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<PendingRequest[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    rpc<PendingRequest[]>('my_pending_requests')
      .then((r) => live && setRequests(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  const remove = (id: string) => setRequests((rs) => rs && rs.filter((r) => r.request_id !== id));

  const group = (step: 1 | 2, title: string) => {
    const items = requests?.filter((r) => r.step === step) ?? [];
    if (items.length === 0) return null;
    return (
      <section>
        <h2>{title}</h2>
        {items.map((r) => (
          <RequestCard key={r.request_id} request={r} onAnswered={() => remove(r.request_id)} />
        ))}
      </section>
    );
  };

  return (
    <main>
      <h1>{t('page.notifications')}</h1>
      {failed && <p role="alert">{t('requests.loadError')}</p>}
      {!requests && !failed && <p role="status">{t('app.loading')}</p>}
      {requests?.length === 0 && <p>{t('requests.empty')}</p>}
      {group(1, t('requests.groupStep1'))}
      {group(2, t('requests.groupStep2'))}
    </main>
  );
}

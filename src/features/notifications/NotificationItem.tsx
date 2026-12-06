import type { ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import type { MiniCard } from './RequestCard';

/** Ligne de my_notifications. */
export interface AppNotification {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
  declaration: { id: string; relation_code: string; status: string; declarer: MiniCard; target: MiniCard } | null;
  person: MiniCard | null;
}

/** Phrase d'une notification du centre (déclaration contestée, conflit tranché, garde transmise…). */
/** Couleur du filet de la carte, selon l'issue annoncée. */
function toneOf(item: AppNotification): 'good' | 'bad' | 'warn' | 'navy' | undefined {
  switch (item.kind) {
    case 'declaration_disputed':
    case 'dispute_opened':
      return 'bad';
    case 'declaration_decided':
      return item.payload.confirmed ? 'good' : 'bad';
    case 'dispute_resolved':
      return item.payload.upheld ? 'good' : 'warn';
    case 'wards_without_guardian':
    case 'confirmation_request':
    case 'merge_suggestion':
      return 'warn';
    case 'guardianship_transferred':
    case 'kin_digest':
      return 'navy';
  }
  return undefined;
}

export default function NotificationItem({ item, unread }: { item: AppNotification; unread: boolean }) {
  const { t } = useTranslation();
  const d = item.declaration;
  const label = d ? t(`relation.${d.relation_code}`, { defaultValue: d.relation_code }) : '';
  const components: Record<string, ReactElement> = d
    ? { declarer: <Name person={d.declarer} />, target: <Name person={d.target} /> }
    : {};

  let body;
  switch (item.kind) {
    case 'declaration_disputed':
      body = d && <Trans i18nKey="notif.declarationDisputed" values={{ label }} components={components} />;
      break;
    case 'dispute_resolved':
      body = d && (
        <Trans
          i18nKey={item.payload.upheld ? 'notif.disputeUpheld' : 'notif.disputeRejected'}
          values={{ label }}
          components={components}
        />
      );
      break;
    case 'dispute_opened':
      body = d && <Trans i18nKey="notif.disputeOpened" values={{ label }} components={components} />;
      break;
    case 'declaration_decided':
      body = d && (
        <Trans
          i18nKey={item.payload.confirmed ? 'notif.declarationConfirmed' : 'notif.declarationRejected'}
          values={{ label }}
          components={components}
        />
      );
      break;
    case 'guardianship_transferred':
      body = item.person && <Trans i18nKey="notif.guardianship" components={{ person: <Name person={item.person} /> }} />;
      break;
    case 'wards_without_guardian':
      body = t('notif.wardsWithoutGuardian', {
        count: Array.isArray(item.payload.persons) ? item.payload.persons.length : 0,
      });
      break;
    case 'kin_digest':
      body = t('notif.kinDigest', { count: Array.isArray(item.payload.items) ? item.payload.items.length : 0 });
      break;
    case 'confirmation_request':
      body = t('notif.confirmationRequest');
      break;
    case 'merge_suggestion':
      body = t('notif.mergeSuggestion');
      break;
  }

  return (
    <li className={unread ? 'notification unread' : 'notification'} data-tone={toneOf(item)}>
      {unread && <strong className="tag">{t('notif.new')} </strong>}
      {body ?? t('notif.other')}
      <time dateTime={item.created_at}> {new Date(item.created_at).toLocaleDateString()}</time>
    </li>
  );
}

import { useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import type { RelationCode } from '../../lib/relations/catalog';
import { relationLabel, type Relation } from '../../lib/relations/labels';
import { rpc } from '../../lib/supabase';
import type { PersonNameRow } from '../../lib/tree/types';
import { errorMessage } from '../auth/errorMessage';
import { useSession } from '../auth/useSession';
import { declaredRelation } from './declaredRelation';

export interface MiniCard {
  id: string;
  sex: 'M' | 'F' | null;
  names: PersonNameRow[];
  is_placeholder: boolean;
}

/** Ligne de my_pending_requests. */
export interface PendingRequest {
  request_id: string;
  declaration_id: string;
  step: 1 | 2;
  declarer: MiniCard;
  target: MiniCard;
  subject: MiniCard;
  relation: Relation;
  relation_code: RelationCode;
  created_at: string;
  /** Demande d'accord : la déclaration relie aussi le destinataire (ni la cible ni son garant). */
  consent?: boolean;
}

type Lang = 'fr' | 'ar' | 'tmh';

/** Demande de confirmation : phrase de parenté, Confirmer / Refuser (raison facultative). */
export default function RequestCard({ request, onAnswered }: { request: PendingRequest; onAnswered: () => void }) {
  const { t, i18n } = useTranslation();
  const me = useSession().profile?.person_id;
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // verrou immédiat (double clic avant le rendu qui désactive les boutons)
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const lang = (['fr', 'ar', 'tmh'].includes(i18n.language) ? i18n.language : 'fr') as Lang;
  const subject = request.subject;
  const bSex = subject.sex ?? 'M';
  const name = <Name person={subject} />;

  let sentence;
  if (request.step === 1) {
    const label = relationLabel(declaredRelation(request.relation_code), { lang, bSex });
    sentence =
      request.target.id === me ? (
        <Trans i18nKey="requests.declaredMe" values={{ label }} components={{ name }} />
      ) : (
        <Trans
          i18nKey="requests.declaredOther"
          values={{ label }}
          components={{ name, target: <Name person={request.target} /> }}
        />
      );
  } else {
    const label = relationLabel(request.relation, { lang, bSex });
    sentence = <Trans i18nKey="requests.deduced" values={{ label }} components={{ name }} />;
  }

  async function answer(accept: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await rpc('answer_request', {
        p_request: request.request_id,
        p_accept: accept,
        p_reason: accept ? null : reason.trim() || null,
      });
      onAnswered();
    } catch (e) {
      setError(errorMessage(t, e));
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <article className="request-card">
      <p>{sentence}</p>
      {request.consent && <p className="banner warn small">{t('requests.consentNote')}</p>}
      {refusing ? (
        <>
          <label>
            {t('requests.reason')}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="actions">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void answer(false)}>
              {t('requests.sendRefusal')}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setRefusing(false)}>
              {t('requests.cancel')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void answer(true)}>
              {t('requests.confirm')}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setRefusing(true)}>
              {t('requests.refuse')}
            </button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

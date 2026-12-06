import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  label: string;
  question: ReactNode;
  onConfirm: () => void;
  disabled?: boolean;
  /** danger : action destructive (refus, rejet), en rouge. */
  tone?: 'danger' | 'neutral';
}

/** Bouton d'action destructive : un premier clic demande confirmation, rien n'est envoyé avant. */
export default function ConfirmAction({ label, question, onConfirm, disabled = false, tone = 'neutral' }: Props) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className={`btn ${tone === 'danger' ? 'soft-bad' : 'outline'} sm`} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span role="group" aria-label={label} className="admin-confirm">
      <span>{question}</span>
      <button
        type="button"
        className={`btn sm ${tone === 'danger' ? 'danger' : ''}`}
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {t('admin.confirm')}
      </button>
      <button type="button" className="btn outline sm" onClick={() => setAsking(false)}>
        {t('admin.cancel')}
      </button>
    </span>
  );
}

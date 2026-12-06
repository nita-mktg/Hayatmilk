import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  label: string;
  question: ReactNode;
  onConfirm: () => void;
  disabled?: boolean;
}

/** Bouton d'action destructive : un premier clic demande confirmation, rien n'est envoyé avant. */
export default function ConfirmAction({ label, question, onConfirm, disabled = false }: Props) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span role="group" aria-label={label} className="admin-confirm">
      <span>{question}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {t('admin.confirm')}
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        {t('admin.cancel')}
      </button>
    </span>
  );
}

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { storeInvitation } from './invitation';

/** Lien d'invitation (public) : garde le jeton pour l'inscription et mène à la connexion. */
export default function JoinPage() {
  const { t } = useTranslation();
  const { token } = useParams();
  const navigate = useNavigate();

  useEffect(() => {
    if (token) storeInvitation(token);
    void navigate('/login', { replace: true });
  }, [token, navigate]);

  return <p role="status">{t('app.loading')}</p>;
}

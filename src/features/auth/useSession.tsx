import { createContext, useContext } from 'react';

export type MyProfile = {
  profile_id: string;
  person_id: string;
  display_name: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  has_pin: boolean;
  locale?: 'fr' | 'ar' | 'tmh';
};

export type SessionStatus = 'signed_out' | 'choose_profile' | 'pending' | 'ready' | 'rejected' | 'suspended';

export type SessionValue = {
  status: SessionStatus;
  /** Profil actif (choisi par switch_profile). */
  profile?: MyProfile;
  isAdmin: boolean;
  /** Chargement initial (ou après code SMS) en cours. */
  loading: boolean;
  /** my_profiles a échoué : l'état des profils est inconnu (jamais traité comme « aucun profil »). */
  loadError: boolean;
  /** Démarrage hors ligne sur le profil mémorisé : lecture seule des données en cache. */
  offline: boolean;
  /** Profils du compte courant (vide hors connexion). */
  profiles: MyProfile[];
  /** Relit la session et les profils, et choisit seul le profil si possible. */
  refresh: () => Promise<void>;
  /** switch_profile ; lève KwError (KW_BAD_PIN, KW_FORBIDDEN). */
  selectProfile: (profileId: string, pin?: string | null) => Promise<void>;
  /** Abandonne le profil actif pour retourner au choix. */
  changeProfile: () => void;
  signOut: () => Promise<void>;
};

const noop = async () => {};

export const SessionContext = createContext<SessionValue>({
  status: 'signed_out',
  isAdmin: false,
  loading: false,
  loadError: false,
  offline: false,
  profiles: [],
  refresh: noop,
  selectProfile: noop,
  changeProfile: () => {},
  signOut: noop,
});

export function useSession(): SessionValue {
  return useContext(SessionContext);
}

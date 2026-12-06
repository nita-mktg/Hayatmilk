import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearRpcCache, isNetworkFailure, rpc, setCacheScope, supabase } from '../../lib/supabase';
import { setLanguage } from '../../i18n';
import { quietUnsubscribeFromPush } from '../../lib/push/subscribe';
import { assertPinOk } from './pinResult';
import { SessionContext, type MyProfile, type SessionStatus, type SessionValue } from './useSession';

const STORED_PROFILE = 'kw.profile';
/** Dernière réponse de my_profiles, pour démarrer hors ligne (§6.12, lecture seule). */
const STORED_PROFILES = 'kw.profiles';

type State = {
  loading: boolean;
  signedIn: boolean;
  profiles: MyProfile[];
  activeId: string | null;
  isAdmin: boolean;
  loadError: boolean;
  offline: boolean;
};

const INITIAL: State = {
  loading: true,
  loadError: false,
  offline: false,
  signedIn: false,
  profiles: [],
  activeId: null,
  isAdmin: false,
};

function storedProfiles(): MyProfile[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORED_PROFILES) ?? 'null') as unknown;
    return Array.isArray(v) ? (v as MyProfile[]) : null;
  } catch {
    return null;
  }
}

/** Profil à rouvrir seul : l'unique profil, sinon celui mémorisé. */
function candidateOf(profiles: MyProfile[]): MyProfile | undefined {
  const stored = localStorage.getItem(STORED_PROFILE);
  return profiles.length === 1 ? profiles[0] : profiles.find((p) => p.profile_id === stored);
}

function forgetProfiles() {
  localStorage.removeItem(STORED_PROFILE);
  localStorage.removeItem(STORED_PROFILES);
}

export default function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(INITIAL);
  const alive = useRef(true);
  const activeRef = useRef<string | null>(null);
  activeRef.current = state.activeId;

  /** Rend un profil actif : portée du cache RPC et droits admin (R16). Le cache n'est vidé que si le profil change. */
  const activate = useCallback(async (profiles: MyProfile[], profileId: string): Promise<State> => {
    if (localStorage.getItem(STORED_PROFILE) !== profileId) clearRpcCache();
    localStorage.setItem(STORED_PROFILE, profileId);
    const active = profiles.find((p) => p.profile_id === profileId);
    if (active?.locale) setLanguage(active.locale);
    const approved = active?.status === 'approved';
    setCacheScope(approved ? profileId : null);
    let isAdmin = false;
    if (approved) {
      try {
        isAdmin = (await rpc<boolean>('is_admin')) === true;
      } catch {
        isAdmin = false;
      }
    }
    return { loading: false, loadError: false, offline: false, signedIn: true, profiles, activeId: profileId, isAdmin };
  }, []);

  /**
   * Sans réseau : rouvre en lecture seule le profil mémorisé (approuvé, sans PIN : un PIN ne se
   * vérifie pas hors ligne), avec les profils de la dernière connexion. Null si impossible.
   */
  const offlineState = useCallback((): State | null => {
    const profiles = storedProfiles();
    const candidate = profiles && candidateOf(profiles);
    if (!profiles || !candidate || candidate.has_pin || candidate.status !== 'approved') return null;
    if (candidate.locale) setLanguage(candidate.locale);
    setCacheScope(candidate.profile_id);
    return { ...INITIAL, loading: false, signedIn: true, offline: true, profiles, activeId: candidate.profile_id };
  }, []);

  const deactivate = useCallback(() => {
    clearRpcCache();
    setCacheScope(null);
  }, []);

  const refresh = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession();
    if (!data.session) {
      // jeton expiré non renouvelable faute de réseau : la session locale reste valable hors ligne
      const offline = error && !navigator.onLine ? offlineState() : null;
      if (!offline) deactivate();
      if (alive.current) setState(offline ?? { ...INITIAL, loading: false });
      return;
    }
    let profiles: MyProfile[];
    try {
      profiles = await rpc<MyProfile[]>('my_profiles');
      localStorage.setItem(STORED_PROFILES, JSON.stringify(profiles));
    } catch (e) {
      const offline = !navigator.onLine || isNetworkFailure(e) ? offlineState() : null;
      if (!offline) deactivate();
      if (alive.current) setState(offline ?? { ...INITIAL, loading: false, loadError: true, signedIn: true });
      return;
    }
    const candidate = candidateOf(profiles);
    let next: State = { ...INITIAL, loading: false, signedIn: true, profiles };
    if (candidate && !candidate.has_pin) {
      try {
        assertPinOk(await rpc('switch_profile', { p_profile_id: candidate.profile_id, p_pin: null }));
        next = await activate(profiles, candidate.profile_id);
      } catch {
        deactivate();
      }
    } else {
      deactivate();
    }
    if (alive.current) setState(next);
  }, [activate, deactivate, offlineState]);

  // Retour du réseau : on revalide la session et le profil.
  useEffect(() => {
    if (!state.offline) return;
    const back = () => void refresh();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [state.offline, refresh]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && alive.current) {
        forgetProfiles();
        deactivate();
        setState({ ...INITIAL, loading: false });
      }
    });
    return () => {
      alive.current = false;
      data.subscription.unsubscribe();
    };
  }, [refresh, deactivate]);

  const selectProfile = useCallback(
    async (profileId: string, pin?: string | null) => {
      // Téléphone partagé : l'abonnement push du profil quitté ne doit pas suivre le suivant.
      if (activeRef.current && activeRef.current !== profileId) await quietUnsubscribeFromPush();
      const res = await rpc('switch_profile', { p_profile_id: profileId, p_pin: pin ?? null });
      assertPinOk(res);
      const profiles = await rpc<MyProfile[]>('my_profiles');
      localStorage.setItem(STORED_PROFILES, JSON.stringify(profiles));
      const next = await activate(profiles, profileId);
      if (alive.current) setState(next);
    },
    [activate],
  );

  const changeProfile = useCallback(() => {
    void quietUnsubscribeFromPush();
    localStorage.removeItem(STORED_PROFILE);
    deactivate();
    setState((s) => ({ ...s, activeId: null, isAdmin: false }));
  }, [deactivate]);

  const signOut = useCallback(async () => {
    await quietUnsubscribeFromPush();
    await supabase.auth.signOut();
    forgetProfiles();
    deactivate();
    setState({ ...INITIAL, loading: false });
  }, [deactivate]);

  const value = useMemo<SessionValue>(() => {
    const profile = state.profiles.find((p) => p.profile_id === state.activeId);
    let status: SessionStatus = 'signed_out';
    if (state.signedIn) {
      status = !profile ? 'choose_profile' : profile.status === 'approved' ? 'ready' : profile.status;
    }
    return {
      status,
      profile,
      isAdmin: state.isAdmin,
      loading: state.loading,
      loadError: state.loadError,
      offline: state.offline,
      profiles: state.profiles,
      refresh,
      selectProfile,
      changeProfile,
      signOut,
    };
  }, [state, refresh, selectProfile, changeProfile, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

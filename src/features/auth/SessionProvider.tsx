import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearRpcCache, rpc, setCacheScope, supabase } from '../../lib/supabase';
import { setLanguage } from '../../i18n';
import { quietUnsubscribeFromPush } from '../../lib/push/subscribe';
import { assertPinOk } from './pinResult';
import { SessionContext, type MyProfile, type SessionStatus, type SessionValue } from './useSession';

const STORED_PROFILE = 'kw.profile';

type State = { loading: boolean; signedIn: boolean; profiles: MyProfile[]; activeId: string | null; isAdmin: boolean; loadError: boolean };

const INITIAL: State = { loading: true, loadError: false, signedIn: false, profiles: [], activeId: null, isAdmin: false };

export default function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(INITIAL);
  const alive = useRef(true);
  const activeRef = useRef<string | null>(null);
  activeRef.current = state.activeId;

  /** Rend un profil actif : portée du cache RPC et droits admin (R16). */
  const activate = useCallback(async (profiles: MyProfile[], profileId: string): Promise<State> => {
    clearRpcCache();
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
    return { loading: false, loadError: false, signedIn: true, profiles, activeId: profileId, isAdmin };
  }, []);

  const deactivate = useCallback(() => {
    clearRpcCache();
    setCacheScope(null);
  }, []);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      deactivate();
      if (alive.current) setState({ ...INITIAL, loading: false });
      return;
    }
    let profiles: MyProfile[];
    try {
      profiles = await rpc<MyProfile[]>('my_profiles');
    } catch {
      deactivate();
      if (alive.current) setState({ ...INITIAL, loading: false, loadError: true, signedIn: true });
      return;
    }
    const stored = localStorage.getItem(STORED_PROFILE);
    const candidate = profiles.length === 1 ? profiles[0] : profiles.find((p) => p.profile_id === stored);
    let next: State = { loading: false, loadError: false, signedIn: true, profiles, activeId: null, isAdmin: false };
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
  }, [activate, deactivate]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && alive.current) {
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
    localStorage.removeItem(STORED_PROFILE);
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
      profiles: state.profiles,
      refresh,
      selectProfile,
      changeProfile,
      signOut,
    };
  }, [state, refresh, selectProfile, changeProfile, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

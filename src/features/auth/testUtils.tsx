import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { SessionContext, type SessionValue } from './useSession';

export type Profile = {
  profile_id: string;
  person_id: string;
  display_name: string;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  has_pin: boolean;
};

export const mkProfile = (over: Partial<Profile> = {}): Profile => ({
  profile_id: 'p1',
  person_id: 'x1',
  display_name: 'Aminata Ag Mohamed',
  status: 'approved',
  has_pin: false,
  ...over,
});

/** Faux client Supabase partagé par les tests d'authentification. */
export const mocks = {
  rpc: vi.fn(),
  getSession: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
  from: vi.fn(),
  setCacheScope: vi.fn(),
  clearRpcCache: vi.fn(),
};

export async function supabaseMockFactory() {
  const actual = await vi.importActual<typeof import('../../lib/supabase')>('../../lib/supabase');
  return {
    ...actual,
    rpc: (...a: unknown[]) => mocks.rpc(...a),
    setCacheScope: (...a: unknown[]) => mocks.setCacheScope(...a),
    clearRpcCache: (...a: unknown[]) => mocks.clearRpcCache(...a),
    supabase: {
      from: (...a: unknown[]) => mocks.from(...a),
      auth: {
        getSession: (...a: unknown[]) => mocks.getSession(...a),
        signInWithOtp: (...a: unknown[]) => mocks.signInWithOtp(...a),
        verifyOtp: (...a: unknown[]) => mocks.verifyOtp(...a),
        signOut: (...a: unknown[]) => mocks.signOut(...a),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
    },
  };
}

/** Programme les RPC : my_profiles, switch_profile, is_admin, register_profile. */
export function setupRpc(opts: {
  profiles: Profile[];
  switchError?: Error;
  registerError?: Error;
}) {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'my_profiles') return opts.profiles;
    if (name === 'switch_profile') {
      if (opts.switchError) throw opts.switchError;
      return null;
    }
    if (name === 'is_admin') return false;
    if (name === 'register_profile') {
      if (opts.registerError) throw opts.registerError;
      return 'new-profile';
    }
    throw new Error(`rpc inattendue ${name}`);
  });
}

/** Rend `element` sur la route `pattern`, à l'adresse `path`, avec un profil actif ; affiche aussi l'adresse courante (testid where). */
export function renderRoute(
  element: ReactNode,
  path: string,
  pattern: string,
  profile: Profile = mkProfile(),
  isAdmin = false,
) {
  const value: SessionValue = {
    status: 'ready',
    profile,
    isAdmin,
    loading: false,
    loadError: false,
    offline: false,
    profiles: [profile],
    refresh: async () => {},
    selectProfile: async () => {},
    changeProfile: () => {},
    signOut: async () => {},
  };
  return render(
    <SessionContext.Provider value={value}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={pattern} element={element} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </SessionContext.Provider>,
  );
}

function Where() {
  const loc = useLocation();
  return <span data-testid="where">{loc.pathname + loc.search}</span>;
}

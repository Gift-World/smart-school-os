import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { hexToRgbTriplet, setDisplayLocale } from './format';
import { setWords } from './say';

export type Dashboard = 'principal' | 'teacher' | 'student' | 'parent' | 'staff';
export interface Role { id: string; key: string; name: string; dashboard: Dashboard }
export interface Me {
  user: { id: string; email: string; fullName: string; isPlatformAdmin: boolean; language?: 'en' | 'sw'; photoUrl?: string | null } | null;
  institution: { id: string; name: string; type: string; curriculum: string; region: string | null; motto: string | null; logoUrl: string | null; primaryColor: string; country: string; currency: string; locale: string; timezone: string;
    /** What the school runs (see server sections.ts); missing until update 0036 is applied. */
    sections?: string[] | null; dayBoarding?: 'day' | 'boarding' | 'both' | null; ownership?: string | null; learnerMix?: string | null; divisionWord?: string | null; website?: string | null } | null;
  country?: { code: string; name: string; currency: string; locale: string; timezone: string; regionLabel: string; regions?: string[]; phone: { dial: string; example: string }; curricula: string[]; payments: { key: string; name: string; status: string }[]; dataProtection: string };
  subscription: { status: string; planName: string; planCode: string; trialEndsAt: string | null; modules: string[] } | null;
  memberships: { id: string; name: string; type: string; roles: Role[] }[];
  roles: Role[];
  activeRole: Role | null;
  permissions: string[];
  modules?: string[];
  /** Local demo: anyone can be explored without a password. */
  demoMode?: boolean;
}

interface AuthCtx {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (...perms: string[]) => boolean;
}

const Ctx = createContext<AuthCtx>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      let next = await api.get<Me>('/auth/me');
      // Demo mode needs no sign-in: start as the demo school's principal.
      if (!next.user && next.demoMode && !sessionStorage.getItem('eduos.signedOut')) {
        try {
          await api.post('/auth/demo/login', {});
          next = await api.get<Me>('/auth/me');
        } catch {
          /* fall back to the sign-in page */
        }
      }
      setMe(next);
    } catch {
      setMe({ user: null } as Me);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Institution branding drives the accent colour across the app.
  if (me?.institution) setDisplayLocale(me.institution);
  setWords(me?.institution?.type, me?.institution?.divisionWord);
  useEffect(() => {
    document.documentElement.style.setProperty('--brand', hexToRgbTriplet(me?.institution?.primaryColor ?? '#2563eb'));
    document.title = me?.institution ? `${me.institution.name} · Owlbrain` : 'Owlbrain · The intelligence behind better education';
  }, [me?.institution?.primaryColor, me?.institution?.name]);

  const logout = useCallback(async () => {
    await api.post('/auth/logout');
    // Remember the choice so demo mode doesn't sign straight back in.
    try { sessionStorage.setItem('eduos.signedOut', '1'); } catch { /* storage unavailable */ }
    setMe((m) => ({ user: null, demoMode: m?.demoMode } as Me));
  }, []);

  const can = useCallback((...perms: string[]) => !!me?.permissions?.some((p) => perms.includes(p)), [me]);

  return <Ctx.Provider value={{ me, loading, refresh, logout, can }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);

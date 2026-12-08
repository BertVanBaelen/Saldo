// App-wide state: the viewer, scope switch, theme, toasts, online status, sync and the shell's counts.
// See analysis/concepts/app-shell.md and analysis/concepts/scope.md.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { syncPush } from '../lib/push';
import type { Alert, Me, Scope, SyncStatus, Theme, User } from '../lib/types';

export interface Toast {
  id: number;
  text: string;
  /** A link or a button in the toast (longer on screen): `to` is a router path, `run` an undo or similar. */
  action?: { label: string; to: string } | { label: string; run: () => void };
}

export interface AppContextValue {
  me: Me;
  /** Show a changed profile (name) everywhere at once. */
  setUser: (u: User) => void;
  today: string;
  scope: Scope;
  setScope: (s: Scope) => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  toast: (text: string, action?: Toast['action']) => void;
  /** Stop and restart the clock of the toast on screen: while the pointer or the keyboard focus is on it, it stays. */
  holdToast: () => void;
  releaseToast: () => void;
  current: Toast | null;
  online: boolean;
  /** When the figures on screen were last loaded from the server. */
  loadedAt: Date;
  alerts: Alert[] | null;
  /** Transactions still to categorise (the sidebar badge). */
  uncategorised: number | null;
  refreshShell: () => void;
  syncing: boolean;
  startSync: () => void;
  /** Follows a sync the server runs already (the first sync after linking); resolves with its final state. */
  followSync: () => Promise<SyncStatus | null>;
  /** Goes up after a sync, so screens load their data again. */
  dataVersion: number;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(AppContext);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

export const SYNC_POLL_MS = 2000;
/** After this the app stops polling; the sync goes on on the server and its data shows on the next load. */
export const SYNC_MAX_MS = 4 * 60_000;

/** The toast after a sync, from its final state (null: the app stopped waiting). */
export function syncMessage(s: SyncStatus | null): string {
  if (!s) return 'Synchroniseren duurt langer dan verwacht. De gegevens komen vanzelf binnen.';
  if (s.connections.some((c) => c.status === 'failed')) return 'Synchroniseren is mislukt · bekijk Bankkoppelingen';
  if (s.connections.some((c) => c.status === 'expired')) return 'Toestemming verlopen · autoriseer opnieuw bij Bankkoppelingen';
  return 'Gesynchroniseerd';
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  try {
    localStorage.setItem('saldo.theme', theme);
  } catch {
    /* private mode */
  }
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

export function useOnline(): boolean {
  const [online, setOnline] = useState(isOnline);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function AppProvider({ me: initial, children }: { me: Me; children: ReactNode }) {
  const [user, setUser] = useState<User>(initial.user);
  const me = useMemo<Me>(() => ({ ...initial, user }), [initial, user]);
  const [scope, setScopeState] = useState<Scope>(me.preferences.scope);
  const [theme, setThemeState] = useState<Theme>(me.preferences.theme);
  const [current, setCurrent] = useState<Toast | null>(null);
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [uncategorised, setUncategorised] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [loadedAt, setLoadedAt] = useState(() => new Date());
  const online = useOnline();
  const toastTimer = useRef<number | undefined>(undefined);
  const toastDeadline = useRef(0);
  const toastLeft = useRef(0);
  const toastHolds = useRef(0);
  const toastId = useRef(0);
  const syncingRef = useRef(false);
  const following = useRef<Promise<SyncStatus | null> | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);
  const scopeRef = useRef(scope);

  useEffect(() => applyTheme(theme), [theme]);

  // Web Push heals itself once per app start, after sign-in (the provider mounts when the viewer is known): src/lib/push.ts.
  useEffect(() => {
    void syncPush(initial.user.id);
  }, [initial.user.id]);

  const startToastTimer = useCallback((ms: number) => {
    toastDeadline.current = Date.now() + ms;
    toastTimer.current = window.setTimeout(() => setCurrent(null), ms);
  }, []);
  const toast = useCallback(
    (text: string, action?: Toast['action']) => {
      window.clearTimeout(toastTimer.current);
      toastHolds.current = 0; // a new toast is a new one: nothing holds it yet (the old toast's pointer or focus is gone with it)
      toastId.current += 1;
      setCurrent({ id: toastId.current, text, action });
      startToastTimer(action ? 6000 : 2700);
    },
    [startToastTimer],
  );
  // The pointer or the focus is on the toast (an undo can be missed in 6 s, and with a keyboard it is the last thing in the page):
  // the clock stops, and goes on with the time that was left when they leave. The CSS animation pauses the same way.
  // Pointer and focus can both be on it: it goes on when the last of them leaves.
  const holdToast = useCallback(() => {
    if (toastHolds.current++ > 0) return;
    window.clearTimeout(toastTimer.current);
    toastLeft.current = Math.max(0, toastDeadline.current - Date.now());
  }, []);
  const releaseToast = useCallback(() => {
    if (toastHolds.current === 0 || --toastHolds.current > 0) return;
    startToastTimer(toastLeft.current);
  }, [startToastTimer]);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // The choice works at once; it is saved per user on the server (offline it stays local).
  const save = useCallback(
    (prefs: { scope?: Scope; theme?: Theme }) => {
      if (!isOnline()) return;
      api.savePreferences(prefs).catch((e) => toast(errorMessage(e)));
    },
    [toast],
  );

  const setScope = useCallback(
    (s: Scope) => {
      if (scopeRef.current === s) return;
      scopeRef.current = s;
      setScopeState(s);
      save({ scope: s });
    },
    [save],
  );

  const setTheme = useCallback(
    (t: Theme) => {
      setThemeState(t);
      save({ theme: t });
    },
    [save],
  );

  const refreshShell = useCallback(() => {
    const s = scopeRef.current;
    api.alerts(s).then(
      (a) => {
        // An answer for a scope the user has left is stale.
        if (s !== scopeRef.current) return;
        setAlerts(a);
        setLoadedAt(new Date());
      },
      () => setAlerts((a) => a ?? []),
    );
    api.transactions({ uncategorised: true, scope: scopeRef.current, limit: 1 }).then(
      (p) => setUncategorised(p.total),
      () => undefined,
    );
  }, []);

  // The "te categoriseren" alert counts the accounts in the scope: load again when it changes.
  useEffect(() => refreshShell(), [refreshShell, scope]);

  // The server syncs in the background: poll GET /api/sync until it is done (or gives up after a few
  // minutes), then the screens load their data again and the outcome is toasted.
  const followSync = useCallback((): Promise<SyncStatus | null> => {
    if (following.current) return following.current;
    syncingRef.current = true;
    setSyncing(true);
    const until = Date.now() + SYNC_MAX_MS;
    const p = new Promise<SyncStatus | null>((resolve) => {
      const next = () => {
        if (Date.now() >= until) resolve(null);
        else pollTimer.current = window.setTimeout(check, SYNC_POLL_MS);
      };
      // A failed poll (a network hiccup) is retried until the deadline.
      const check = () => api.syncStatus().then((s) => (s.running ? next() : resolve(s)), next);
      check();
    }).then((s) => {
      following.current = null;
      syncingRef.current = false;
      setSyncing(false);
      setDataVersion((v) => v + 1);
      refreshShell();
      toast(syncMessage(s));
      return s;
    });
    following.current = p;
    return p;
  }, [refreshShell, toast]);
  useEffect(() => () => window.clearTimeout(pollTimer.current), []);

  // Sync now: start it on the server, then follow it.
  const startSync = useCallback(() => {
    if (!isOnline()) {
      toast('Offline · synchroniseren kan niet');
      return;
    }
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    api.sync().then(
      () => void followSync(),
      (e) => {
        syncingRef.current = false;
        setSyncing(false);
        toast(errorMessage(e));
      },
    );
  }, [followSync, toast]);

  const value = useMemo<AppContextValue>(
    () => ({
      me,
      setUser,
      today: me.today,
      scope,
      setScope,
      theme,
      setTheme,
      toast,
      holdToast,
      releaseToast,
      current,
      online,
      loadedAt,
      alerts,
      uncategorised,
      refreshShell,
      syncing,
      startSync,
      followSync,
      dataVersion,
    }),
    [me, scope, setScope, theme, setTheme, toast, holdToast, releaseToast, current, online, loadedAt, alerts, uncategorised, refreshShell, syncing, startSync, followSync, dataVersion],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

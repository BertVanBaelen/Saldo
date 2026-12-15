// App-wide state: the viewer, scope switch, theme, toasts, online status, sync and the shell's counts.
// See analysis/concepts/app-shell.md and analysis/concepts/scope.md.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { syncPush } from '../lib/push';
import { clearAsyncCache } from '../lib/useAsync';
import type { Alert, FeatureId, Me, Scope, SyncStatus, Tabs, Theme, User } from '../lib/types';
import { resolveTabs } from './nav';

/** A link or a button in the toast (longer on screen): `to` is a router path, `run` an undo, a retry or similar. */
export type ToastAction = { label: string; to: string } | { label: string; run: () => void };

export interface Toast {
  id: number;
  /** A running toast stays until it is finished (the FB-01 promise toast); the others go after a few seconds. */
  status: 'running' | 'success' | 'error';
  title: string;
  detail?: string;
  action?: ToastAction;
}

/** Turns a running toast into its outcome. */
export type FinishToast = (status: 'success' | 'error', title: string, action?: ToastAction) => void;

export interface AppContextValue {
  me: Me;
  /** Show a changed profile (name) everywhere at once. */
  setUser: (u: User) => void;
  today: string;
  scope: Scope;
  setScope: (s: Scope) => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  /** The saved tab list as the server has it; `null` until the user has chosen. Read it through `orderedTabs` and `featureOn`. */
  tabs: Tabs | null;
  setTabs: (t: Tabs) => void;
  featureOn: (id: FeatureId) => boolean;
  toast: (text: string, action?: ToastAction) => void;
  /** Shows a running toast; call the result with the outcome. */
  task: (title: string) => FinishToast;
  /** Stop and restart the clocks of the toasts on screen: while the pointer or the keyboard focus is on them, they stay. */
  holdToast: () => void;
  releaseToast: () => void;
  /** The newest toast (a phone shows only this one). */
  current: Toast | null;
  /** Newest first, at most three (the desktop stack). */
  toasts: Toast[];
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
  const [tabs, setTabsState] = useState<Tabs | null>(me.preferences.tabs);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [uncategorised, setUncategorised] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [loadedAt, setLoadedAt] = useState(() => new Date());
  const online = useOnline();
  const toastTimers = useRef(new Map<number, number>());
  const toastDue = useRef(new Map<number, number>()); // when each finishing toast goes
  const toastLeft = useRef(new Map<number, number>()); // while held: the time each one has left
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
  // The screens' cached answers belong to this viewer: gone when the user changes, signs out or the app closes.
  useEffect(() => () => clearAsyncCache(), [initial.user.id]);

  // A finished toast leaves after 2.7 s (6 s with an action): `arm` starts that clock and notes when it ends.
  const arm = useCallback((id: number, ms: number) => {
    const timers = toastTimers.current;
    window.clearTimeout(timers.get(id));
    toastDue.current.set(id, Date.now() + ms);
    timers.set(
      id,
      window.setTimeout(() => {
        timers.delete(id);
        toastDue.current.delete(id);
        setToasts((list) => list.filter((x) => x.id !== id));
      }, ms),
    );
  }, []);
  // The pointer or the focus is on a toast (an undo can be missed in 6 s, and with a keyboard it is the last thing in the page):
  // every clock stops, and each goes on with the time it had left when the last of them leaves. The CSS animation pauses the same way.
  const holdToast = useCallback(() => {
    if (toastHolds.current++ > 0) return;
    const now = Date.now();
    toastTimers.current.forEach((t) => window.clearTimeout(t));
    toastTimers.current.clear();
    toastDue.current.forEach((due, id) => toastLeft.current.set(id, Math.max(0, due - now)));
    toastDue.current.clear();
  }, []);
  const letGo = useCallback(() => {
    toastLeft.current.forEach((ms, id) => arm(id, ms));
    toastLeft.current.clear();
  }, [arm]);
  const releaseToast = useCallback(() => {
    if (toastHolds.current > 0 && --toastHolds.current === 0) letGo();
  }, [letGo]);
  // A shown or finished toast moves to the front, and ends a hold: the held toast may be off screen by now, with its pointer
  // or focus gone and no one left to release it.
  const show = useCallback(
    (t: Toast) => {
      window.clearTimeout(toastTimers.current.get(t.id));
      toastHolds.current = 0;
      letGo();
      setToasts((list) => [t, ...list.filter((x) => x.id !== t.id)].slice(0, 3));
      if (t.status === 'running') return;
      arm(t.id, t.action ? 6000 : 2700);
    },
    [arm, letGo],
  );
  const toast = useCallback((title: string, action?: ToastAction) => show({ id: ++toastId.current, status: 'success', title, action }), [show]);
  const task = useCallback(
    (title: string): FinishToast => {
      const id = ++toastId.current;
      show({ id, status: 'running', title });
      return (status, t, action) => show({ id, status, title: t, action });
    },
    [show],
  );
  useEffect(() => {
    const timers = toastTimers.current;
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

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

  // Each tab save sends the whole list: they go one after another, so a slower earlier PUT cannot overwrite a newer list.
  const tabsSaving = useRef<Promise<void> | null>(null);
  const setTabs = useCallback(
    (t: Tabs) => {
      setTabsState(t);
      if (!isOnline()) return;
      const run = () => api.savePreferences({ tabs: t }).then(() => undefined, (e: unknown) => toast(errorMessage(e)));
      const p = tabsSaving.current ? tabsSaving.current.then(run) : run();
      tabsSaving.current = p;
      void p.then(() => {
        if (tabsSaving.current === p) tabsSaving.current = null;
      });
    },
    [toast],
  );
  const featureOn = useCallback((id: FeatureId) => !resolveTabs(tabs).disabled.includes(id), [tabs]);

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
  const followSync = useCallback((finish?: FinishToast): Promise<SyncStatus | null> => {
    if (following.current) return following.current;
    const done = finish ?? task('Synchroniseren…');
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
      done(s?.connections.some((c) => c.status === 'failed' || c.status === 'expired') ? 'error' : 'success', syncMessage(s));
      return s;
    });
    following.current = p;
    return p;
  }, [refreshShell, task]);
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
    const done = task('Synchroniseren…');
    api.sync().then(
      () => void followSync(done),
      (e) => {
        syncingRef.current = false;
        setSyncing(false);
        done('error', errorMessage(e), { label: 'Opnieuw proberen', run: () => startSync() });
      },
    );
  }, [followSync, task, toast]);

  const value = useMemo<AppContextValue>(
    () => ({
      me,
      setUser,
      today: me.today,
      scope,
      setScope,
      theme,
      setTheme,
      tabs,
      setTabs,
      featureOn,
      toast,
      task,
      holdToast,
      releaseToast,
      current: toasts[0] ?? null,
      toasts,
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
    [me, scope, setScope, theme, setTheme, tabs, setTabs, featureOn, toast, task, holdToast, releaseToast, toasts, online, loadedAt, alerts, uncategorised, refreshShell, syncing, startSync, followSync, dataVersion],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

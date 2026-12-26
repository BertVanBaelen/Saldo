// App shell: sidebar (desktop, from 1024 px), tab bar (phone), offline banner, sync progress and toasts.
// Port of finance-mockup/js/shell.js; see analysis/concepts/app-shell.md.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { barTabs, moreTabs, NAV, navItem, orderedTabs, screenOf, type NavItem, type ScreenId } from '../app/nav';
import { momentLabel, isoDate } from '../lib/format';
import { Icon, Logo } from './Icon';
import { useIsDesktop } from './ui';

export const ROLE_LABEL = { admin: 'Beheerder', user: 'Gebruiker' } as const;

/** Worst state of the bank links for the sidebar dot: '' (fine), 'warn' or 'neg'. */
function connectionDot(alerts: ReturnType<typeof useApp>['alerts']): '' | 'warn' | 'neg' {
  const bank = (alerts || []).filter((a) => a.type === 'consent' || a.type === 'sync');
  if (bank.some((a) => a.kind === 'neg')) return 'neg';
  return bank.length ? 'warn' : '';
}

function Sidebar({ active }: { active: ScreenId | null }) {
  const { me, alerts, uncategorised, tabs } = useApp();
  const dot = connectionDot(alerts);
  const badge = uncategorised ? String(uncategorised) : '';

  const link = (n: NavItem) => {
    const extra =
      n.id === 'transacties' && badge ? (
        <span className="side-badge" aria-label={badge + ' te categoriseren'}>
          {badge}
        </span>
      ) : n.id === 'bankkoppelingen' && dot ? (
        <span className={'side-dot' + (dot === 'neg' ? ' side-dot--neg' : '')} role="img" aria-label={dot === 'neg' ? 'Probleem' : 'Let op'} />
      ) : null;
    return (
      <Link key={n.id} className="side-link" to={n.to} aria-current={n.id === active ? 'page' : undefined}>
        <Icon name={n.icon} size={20} />
        {n.label}
        {extra}
      </Link>
    );
  };

  return (
    <aside className="sidebar">
      <Link className="side-logo" to="/">
        <Logo size={32} />
        Saldo
      </Link>
      <nav className="side-nav" aria-label="Hoofdmenu">
        {orderedTabs(tabs).map(link)}
      </nav>
      <div className="side-group" role="group" aria-labelledby="side-beheer">
        <span className="side-group-label" id="side-beheer">
          Beheer
        </span>
        {NAV.filter((n) => n.side === 'beheer').map(link)}
      </div>
      <Link className="side-user" to="/meer" aria-current={active === 'meer' ? 'page' : undefined}>
        <span className="avatar avatar--md" style={{ background: 'var(--c2)' }} aria-hidden="true">
          {me.user.initial}
        </span>
        <span className="side-user-name">
          {me.user.name}
          <small>{ROLE_LABEL[me.user.role]}</small>
        </span>
      </Link>
    </aside>
  );
}

/** The paths of the primary tabs: each keeps its last location and scroll position. */
const TABS = new Set(NAV.filter((n) => n.tab).map((n) => n.to));

function TabBar({ active, last }: { active: ScreenId | null; last: Map<string, string> }) {
  const { tabs } = useApp();
  const n0 = active ? navItem(active) : undefined;
  // A main tab that did not fit in the bar is reached through Meer.
  const inMore = moreTabs(tabs).some((n) => n.id === active);
  const activeTab = inMore ? 'meer' : n0?.tab ? n0.id : n0?.tabParent;
  return (
    <nav className="tabbar" aria-label="Hoofdmenu">
      {[...barTabs(tabs), navItem('meer')!].map((n) => (
        <Link key={n.id} className="tab" to={last.get(n.to) ?? n.to} aria-current={n.id === activeTab ? 'page' : undefined}>
          <span className="tab-pill">
            <Icon name={n.icon} size={22} stroke={n.stroke} />
          </span>
          <span className="tab-label">{n.label}</span>
        </Link>
      ))}
    </nav>
  );
}

function OfflineBanner() {
  const { loadedAt } = useApp();
  const when = momentLabel(loadedAt.toISOString(), isoDate(new Date()));
  return (
    <div className="offline-banner" role="status">
      <Icon name="cloudOff" size={16} stroke={2.2} />
      <span>
        <strong>Je bent offline.</strong> Je ziet de gegevens van {when}. Wijzigen kan weer zodra je verbinding hebt.
      </span>
    </div>
  );
}

export function Shell() {
  const { pathname, search, hash } = useLocation();
  const { online, syncing, toasts, holdToast, releaseToast } = useApp();
  const desktop = useIsDesktop();
  const active = screenOf(pathname);
  const here = pathname + search + hash;
  const tab = TABS.has(pathname) ? pathname : null;
  const mainRef = useRef<HTMLElement>(null);
  // Per primary tab: its last location (the tab bar goes back there) and its scroll position.
  const last = useRef(new Map<string, string>()).current;
  const scrolls = useRef(new Map<string, number>()).current;
  const tabRef = useRef(tab);

  useEffect(() => {
    const onScroll = () => {
      if (tabRef.current) scrolls.set(tabRef.current, window.scrollY);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [scrolls]);

  // Back on a tab at the location it was left: its scroll position, clamped to the content (a layout effect, so after the
  // page rendered and before paint). Anything else (a deep link, a record page) opens at the top. Then one short fade of
  // the content; the tab bar stays still, and reduced motion gets none.
  useLayoutEffect(() => {
    tabRef.current = tab;
    const y = tab && last.get(tab) === here ? (scrolls.get(tab) ?? 0) : 0;
    window.scrollTo(0, Math.min(y, Math.max(0, document.documentElement.scrollHeight - window.innerHeight)));
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) mainRef.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' }); // --dur-nav
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  // After the restore above (effects run after layout effects): remember where this tab is now.
  useEffect(() => {
    if (tab) last.set(tab, here);
  }, [last, tab, here]);

  return (
    <div className="app" data-screen={active ?? undefined}>
      {/* First stop of the Tab key: past the sidebar's ten links to the page. Focus moves without a #main in the address. */}
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          const main = document.getElementById('main');
          main?.focus();
          main?.scrollIntoView?.();
        }}
      >
        Naar de inhoud
      </a>
      <Sidebar active={active} />
      <main className="main" id="main" tabIndex={-1} ref={mainRef}>
        {syncing && <div className="progress" aria-hidden="true" />}
        {!online && <OfflineBanner />}
        <Outlet />
      </main>
      <TabBar active={active} last={last} />
      {/* One toast on a phone, a small stack on a desktop; newest first in the DOM, nearest the edge on screen.
          The pointer or the focus on one keeps them all (AppContext.holdToast). */}
      <div className="toasts">
        {toasts.slice(0, desktop ? 3 : 1).map((t) => (
          <div
            className={'toast toast--' + t.status + (t.action ? ' toast--action' : '')}
            role="status"
            key={t.id}
            onMouseEnter={holdToast}
            onMouseLeave={releaseToast}
            onFocus={holdToast}
            onBlur={releaseToast}
          >
            {t.title}
            {t.detail && <small className="toast-detail"> {t.detail}</small>}
            {t.action && (
              <>
                {' '}
                {'to' in t.action ? (
                  <Link className="toast-link" to={t.action.to}>
                    {t.action.label}
                  </Link>
                ) : (
                  <button type="button" className="toast-link" onClick={t.action.run}>
                    {t.action.label}
                  </button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

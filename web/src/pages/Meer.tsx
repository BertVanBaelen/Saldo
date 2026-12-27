// Meer: the main tabs that do not fit in a phone's tab bar, profile, the Geld and App menus (with Onderdelen: features and tab order), Weergave (Systeem · Licht · Donker) and Afmelden (this device).
// Design: finance-mockup/js/screens/meer.js; spec: analysis/screens/meer.md. Desktop: a centred column.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { FEATURES } from '../app/features';
import { moreTabs } from '../app/nav';
import { Icon, type IconName } from '../components/Icon';
import { ROLE_LABEL } from '../components/Shell';
import { AsyncButton, delay, useTitle } from '../components/ui';
import { AI_PROVIDER } from '../lib/ai';
import { api, errorMessage, leave } from '../lib/api';
import type { AIStatus, Account, Connection, Theme } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import './Meer.css';

const THEMES: { id: Theme; label: string; sub: string }[] = [
  { id: 'system', label: 'Systeem', sub: 'Volgt het systeem' },
  { id: 'light', label: 'Licht', sub: 'Licht' },
  { id: 'dark', label: 'Donker', sub: 'Donker' },
];

interface Item {
  to: string;
  icon: IconName;
  tile: string;
  ink?: string;
  name: string;
  sub?: string;
  tone?: '' | 'warn' | 'neg';
}

const Chevron = () => (
  <span className="mr-chev">
    <Icon name="chevron" size={18} stroke={2} />
  </span>
);

function Row({ it }: { it: Item }) {
  return (
    <Link className="mr-row" to={it.to}>
      <span className="mr-tile" style={{ background: it.tile, color: it.ink || 'var(--onPastel)' }} aria-hidden="true">
        <Icon name={it.icon} size={18} stroke={2} />
      </span>
      <span className="mr-row-main">
        <span className="mr-row-name">{it.name}</span>
        {it.sub && <span className={'mr-row-sub' + (it.tone ? ' mr-row-sub--' + it.tone : '')}>{it.sub}</span>}
      </span>
      <Chevron />
    </Link>
  );
}

function accountsSub(list: Account[] | undefined): string {
  if (!list) return 'Buffer en kleur per rekening';
  if (!list.length) return 'Nog geen rekeningen';
  return list.length + (list.length === 1 ? ' rekening' : ' rekeningen') + ' · buffer en kleur';
}

/** "via Google Gemini · namen en mededelingen worden naar die dienst gestuurd, …", or "via lokaal model · blijft op je eigen netwerk". */
function aiSub(st: AIStatus): string {
  const provider = st.provider ?? 'AI';
  // Unknown counts as leaving: the cautious wording.
  return 'via ' + (AI_PROVIDER[provider] ?? provider) + ' · ' + (st.leavesNetwork === false ? 'blijft op je eigen netwerk' : 'namen en mededelingen worden naar die dienst gestuurd, kassabonregels alleen als je het vraagt');
}

/** No successful sync for this long: "Synchronisatie gestopt", as the server's alert and mail. */
const STOPPED_MS = 72 * 3600 * 1000;

/**
 * "Argenta · toestemming nog 12 dagen" (warn from 14 days), "Argenta · synchronisatie mislukt",
 * "… synchronisatie gestopt" or "… toestemming verlopen" (red), "… koppelen niet afgerond" (warn).
 */
export function connectionsSub(list: Connection[] | undefined, now = Date.now()): { sub: string; tone: '' | 'warn' | 'neg' } {
  if (!list) return { sub: 'Je banken en toestemmingen', tone: '' };
  if (!list.length) return { sub: 'Nog geen bank gekoppeld', tone: '' };
  const failed = list.find((c) => c.status === 'failed');
  if (failed) return { sub: failed.bank + ' · synchronisatie mislukt', tone: 'neg' };
  const expired = list.find((c) => c.status === 'expired');
  if (expired) return { sub: expired.bank + ' · toestemming verlopen', tone: 'neg' };
  const stopped = list.find((c) => c.status === 'stale' && c.lastSync !== null && now - Date.parse(c.lastSync) > STOPPED_MS);
  if (stopped) return { sub: stopped.bank + ' · synchronisatie gestopt', tone: 'neg' };
  const pending = list.find((c) => c.status === 'pending');
  if (pending) return { sub: pending.bank + ' · koppelen niet afgerond', tone: 'warn' };
  const stale = list.some((c) => c.status === 'stale');
  const dated = list.filter((c) => c.daysLeft !== null).sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
  if (!dated.length) return { sub: list[0].bank + ' · gekoppeld', tone: stale ? 'warn' : '' };
  const c = dated[0];
  const left = c.daysLeft ?? 0;
  const days = left === 0 ? 'verloopt vandaag' : 'nog ' + (left === 1 ? '1 dag' : left + ' dagen');
  return { sub: c.bank + ' · toestemming ' + days, tone: left <= 14 || stale ? 'warn' : '' };
}

export function Meer() {
  useTitle('Meer');
  const { me, theme, setTheme, dataVersion, toast, tabs } = useApp();
  const [themeOpen, setThemeOpen] = useState(false);
  const accounts = useAsync((signal) => api.accounts(signal), [dataVersion], 'accounts');
  const connections = useAsync((signal) => api.connections(signal), [dataVersion], 'connections');
  // A failed call keeps the plain line.
  const suggestions = useAsync((signal) => api.suggestions(signal), [dataVersion]);
  const nSugg = suggestions.data?.length ?? 0;
  // The status line only shows when the add-on is on: off, down or a failed call (an error is never shown) is no line.
  const ai = useAsync((signal) => api.aiStatus(signal), []);
  const bank = connectionsSub(connections.data);
  const current = THEMES.find((t) => t.id === theme) || THEMES[0];

  const signOut = () => leave(api.logout()).catch((e) => toast(errorMessage(e)));

  const aiLine: Item[] = ai.data?.enabled ? [{ to: '/categorieen?tab=suggesties', icon: 'info', tile: 'var(--c6)', ink: 'var(--text)', name: 'Categoriesuggesties', sub: aiSub(ai.data) }] : [];
  const more: Item[] = moreTabs(tabs).map((n) => ({ to: n.to, icon: n.icon, tile: 'var(--soft)', ink: 'var(--greenText)', name: n.label, sub: FEATURES.find((f) => f.id === n.id)?.explanation }));
  const geld: Item[] = [
    { to: '/rekeningen', icon: 'card', tile: 'var(--soft)', ink: 'var(--greenText)', name: 'Rekeningen', sub: accountsSub(accounts.data) },
    { to: '/bankkoppelingen', icon: 'link', tile: 'var(--c1)', name: 'Bankkoppelingen', sub: bank.sub, tone: bank.tone },
    { to: '/categorieen', icon: 'tag', tile: 'var(--c3)', name: 'Categorieën en regels', sub: nSugg ? nSugg + (nSugg === 1 ? ' suggestie' : ' suggesties') + ' om te bevestigen' : 'Categorieën, regels en suggesties' },
    ...aiLine,
    { to: '/importeren', icon: 'upload', tile: 'var(--c4)', name: 'Importeren', sub: 'CSV-bestand, bv. de export uit Argenta' },
    { to: '/kassabon', icon: 'receipt', tile: 'var(--c2)', name: 'Kassabon koppelen', sub: 'PDF van een kassabon bij een betaling zoeken' },
  ];
  const app: Item[] = [
    { to: '/instellingen', icon: 'sliders', tile: 'var(--c6)', ink: 'var(--text)', name: 'Instellingen', sub: 'Profiel, toestellen, Enable Banking, koersen, gebruikers' },
    { to: '/meldingen', icon: 'bell', tile: 'var(--c5)', name: 'Meldingen', sub: 'Push en e-mail, per soort' },
    { to: '/onderdelen', icon: 'grid', tile: 'var(--c3)', name: 'Onderdelen', sub: 'Wat je gebruikt en in welke volgorde' },
  ];

  return (
    <div className="page mr-page">
      <div className="mr-head anim-fade">
        <h1>Meer</h1>
      </div>
      {more.length > 0 && (
        <section className="mr-section anim-in" style={delay(30)} aria-label="Andere tabs">
          <div className="mr-list">
            {more.map((it) => (
              <Row key={it.to} it={it} />
            ))}
          </div>
        </section>
      )}
      <Link className="mr-profile anim-in" style={delay(30)} to="/instellingen/profiel">
        <span className="avatar mr-profile-avatar" style={{ background: 'var(--c2)' }} aria-hidden="true">
          {me.user.initial}
        </span>
        <span className="mr-profile-main">
          <span className="mr-profile-name">{me.user.name}</span>
          <span className="mr-row-sub">Naam en wachtwoord</span>
        </span>
        <span className="mr-role">{ROLE_LABEL[me.user.role]}</span>
      </Link>
      <section className="mr-section anim-in" style={delay(60)} aria-labelledby="mr-geld">
        <h2 className="label mr-section-title" id="mr-geld">
          Geld
        </h2>
        <div className="mr-list">
          {geld.map((it) => (
            <Row key={it.to} it={it} />
          ))}
        </div>
      </section>
      <section className="mr-section anim-in" style={delay(90)} aria-labelledby="mr-app">
        <h2 className="label mr-section-title" id="mr-app">
          App
        </h2>
        <div className="mr-list">
          {app.map((it) => (
            <Row key={it.to} it={it} />
          ))}
          <div className="mr-theme">
            <button type="button" className="mr-row" aria-expanded={themeOpen} aria-controls="mr-theme-pick" onClick={() => setThemeOpen((o) => !o)}>
              <span className="mr-tile" style={{ background: 'var(--c2)', color: 'var(--onPastel)' }} aria-hidden="true">
                <Icon name="moon" size={18} stroke={2} />
              </span>
              <span className="mr-row-main">
                <span className="mr-row-name">Weergave</span>
                <span className="mr-row-sub">{current.sub}</span>
              </span>
              <Chevron />
            </button>
            <div className="mr-theme-pick" id="mr-theme-pick" role="group" aria-label="Weergave" hidden={!themeOpen}>
              {THEMES.map((t) => (
                <button key={t.id} type="button" aria-pressed={t.id === current.id} onClick={() => setTheme(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      <div className="mr-logout anim-in" style={delay(120)}>
        <AsyncButton className="btn btn--danger btn--block" busyText="Afmelden" onClick={signOut}>
          Afmelden
        </AsyncButton>
      </div>
    </div>
  );
}

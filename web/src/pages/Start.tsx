// Start: Saldo nu per account, alerts and the accounts by Persoonlijk and Gedeeld.
// Design: finance-mockup/js/screens/start.js; spec: analysis/screens/start.md.
// Every current account is judged on its own buffer; a sum is information only (decisions 3 Nov 2026).
// "Komende maanden" (StartForecast.tsx, 0.8-4) holds each account's expected end balance for the next months; the hero and that card lead to Planning.
// The spending card (0.7-5, StartSpending.tsx) holds the running month's expenses per account, counted as Overzicht counts them.
// The Vorderingen card (1.3-5, StartReceivables.tsx) holds what is still owed to you and confirms the first repayment in place; it shows when something is open or a repayment waits.
// The card "Sparen en beleggen" (2.0, StartWealth.tsx) holds the savings and investments; with Vermogen off they stand in the account lists.
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { EmptyState } from '../components/EmptyState';
import { Icon, Logo, type IconName } from '../components/Icon';
import { AccountMark } from '../components/AccountMark';
import { AppPageHeader } from '../components/AppPageHeader';
import { delay, ErrorState, Skel, SkelList, useTitle } from '../components/ui';
import {
  accountIcon,
  accountState,
  inScope,
  isCurrent,
  isShared,
  manager,
  memberTint,
  others,
  STATE_CHIP,
  staleNote,
  syncLine,
} from '../lib/accounts';
import { api, errorMessage } from '../lib/api';
import { dateLong, eur, eur0, names } from '../lib/format';
import type { Account, Alert, Connection, Contributions, EnableBanking, ReceivableList, Scope } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { ContributionRow } from './Bijdragen';
import { StartForecast } from './StartForecast';
import { hasReceivables, ReceivablesCard } from './StartReceivables';
import { SpendingCard, SpendingSkeleton, type Spending } from './StartSpending';
import { WealthCard } from './StartWealth';
import './Start.css';

const SCOPE_LABEL: Record<Scope, string> = {
  alles: 'alle rekeningen',
  persoonlijk: 'persoonlijke rekeningen',
  gedeeld: 'gedeelde rekeningen',
};

function Header({ bare }: { bare: boolean }) {
  const { today, syncing, startSync, online } = useApp();
  const label = !online ? 'Synchroniseren kan niet: je bent offline' : syncing ? 'Bezig met synchroniseren' : 'Nu synchroniseren';
  return (
    <AppPageHeader
      title="Start"
      subtitle={dateLong(today)}
      scope={!bare}
      className={bare ? 'start-head--bare' : undefined}
      actions={
        !bare && (
          <button type="button" className="icon-btn start-sync" aria-label={label} aria-disabled={!online || undefined} onClick={() => startSync()}>
            <span className={syncing ? 'spin' : ''} style={{ display: 'flex' }}>
              <Icon name="sync" size={20} stroke={2.2} />
            </span>
          </button>
        )
      }
    />
  );
}

// ---------- Alerts ----------

function alertIcon(a: Alert): IconName {
  if (a.type === 'consent') return 'clock';
  if (a.type === 'categorise' || a.type === 'category') return 'tag';
  if (a.type === 'member' || a.type === 'invite') return 'people';
  if (a.type === 'sync') return a.kind === 'neg' ? 'warning' : 'sync';
  return 'warning';
}

function AlertRow({ a }: { a: Alert }) {
  const { toast, refreshShell } = useApp();
  const [busy, setBusy] = useState(false);
  const chevron = !a.href.startsWith('/planning');
  const body = (
    <>
      <span className="alert-icon">
        <Icon name={alertIcon(a)} size={17} stroke={2.2} />
      </span>
      <span className="alert-text">
        <strong>{a.title}</strong>
        {a.note && (
          <>
            <br />
            <span>{a.note}</span>
          </>
        )}
      </span>
      {chevron && (
        <span className="chev" style={{ display: 'flex' }}>
          <Icon name="chevron" size={18} />
        </span>
      )}
    </>
  );
  const cls = 'alert alert--' + a.kind;
  if (a.noticeId !== undefined) {
    // A stored notice can be dismissed. A button cannot sit inside the link, so the link and the button are siblings.
    const id = a.noticeId;
    const dismiss = () => {
      setBusy(true);
      (a.type === 'category' ? api.readCategoryNotice : api.readNotice)(id).then(refreshShell, (e) => {
        setBusy(false);
        toast(errorMessage(e));
      });
    };
    return (
      <div className={cls + ' alert--notice'}>
        <Link className="alert-link" to={a.href}>
          {body}
        </Link>
        <button type="button" className="icon-btn alert-x" aria-label={'Sluiten: ' + a.title} disabled={busy} onClick={dismiss}>
          <Icon name="close" size={16} stroke={2.4} />
        </button>
      </div>
    );
  }
  return a.href.startsWith('/') ? (
    <Link className={cls} to={a.href}>
      {body}
    </Link>
  ) : (
    <a className={cls} href={a.href}>
      {body}
    </a>
  );
}

function Alerts({ alerts, inView }: { alerts: Alert[]; inView: Account[] }) {
  // An alert about one account shows only when that account is in the scope; the others always show.
  const shown = alerts.filter((a) => a.accountId === undefined || inView.some((acc) => acc.id === a.accountId));
  if (!shown.length) return null;
  return (
    <div className="alerts anim-in" style={delay(30)}>
      {shown.map((a, i) => (
        <AlertRow key={a.noticeId !== undefined ? a.type + ':notice' + a.noticeId : a.type + i} a={a} />
      ))}
    </div>
  );
}

// ---------- Hero "Saldo nu" ----------

/** Where "Jij · nog niet ingesteld" leads: the account page, where the claim is made; a read-only member cannot claim, so no link. */
const claimPage = (a: Account) => (a.permission === 'edit' ? '/rekeningen/' + a.id : undefined);

/** "Saldo nu · …" leads to Planning; with Planning off it is plain text. */
function HeroLabel({ children }: { children: string }) {
  const { featureOn } = useApp();
  if (!featureOn('planning')) return <span className="hero-label">{children}</span>;
  return (
    <Link className="hero-label hero-link" to="/planning">
      {children}
      <span className="visually-hidden"> · naar Planning</span>
    </Link>
  );
}

/** One account in view: its balance against its own buffer, with its state chip (a shared account adds its contributions). */
export function SingleHero({ a, today, contributions }: { a: Account; today: string; contributions?: Contributions | null }) {
  const st = accountState(a);
  const scale = Math.max(a.balance, a.buffer) * 1.3 || 1;
  const fill = ((Math.max(a.balance, 0) / scale) * 100).toFixed(1);
  const marker = ((a.buffer / scale) * 100).toFixed(1);
  const diff = a.balance >= a.buffer ? eur(a.balance - a.buffer) + ' boven buffer' : eur(a.buffer - a.balance) + ' onder buffer';
  const stale = staleNote(a, today);
  return (
    <section className={'hero' + (isShared(a) ? ' hero--shared' : '') + ' anim-in'} style={delay(40)} aria-label={'Saldo nu · ' + a.name}>
      <span className="hero-top">
        <HeroLabel>{'Saldo nu · ' + a.name}</HeroLabel>
        <span className="chip chip--hero">{STATE_CHIP[st]}</span>
      </span>
      <span className="hero-amount mono">{eur(a.balance)}</span>
      {stale && (
        <span className="hero-stale">
          <Icon name="clock" size={14} stroke={2.2} />
          {stale}
        </span>
      )}
      <span className="hero-meter">
        <span className="hero-track" aria-hidden="true">
          <span className="hero-fill" style={{ width: fill + '%' }} />
          <span className="hero-marker" style={{ left: marker + '%' }} />
        </span>
        <span className="hero-meter-text">
          <span>Buffer {eur(a.buffer)}</span>
          <span>{diff}</span>
        </span>
      </span>
      {isShared(a) && contributions && <ContributionRow c={contributions} to={claimPage(a)} className="hero-contrib" />}
    </section>
  );
}

/** Several accounts: the total is information only; the chip and the tiles judge each account on its own buffer. */
export function MultiHero({ scope, list, withSavings }: { scope: Scope; list: Account[]; withSavings: boolean }) {
  const { featureOn } = useApp();
  const total = list.reduce((s, a) => s + a.balance, 0);
  const attention = list.filter((a) => accountState(a) !== 'ok').length;
  return (
    <section className="hero anim-in" style={delay(40)} aria-label={'Saldo nu · ' + SCOPE_LABEL[scope]}>
      <span className="hero-top">
        <HeroLabel>{'Saldo nu · ' + SCOPE_LABEL[scope]}</HeroLabel>
      </span>
      <span className="hero-amount mono">{eur(total)}</span>
      <span className="hero-info">Samen, ter info{withSavings ? ' · zonder ' + (featureOn('vermogen') ? 'sparen en beleggen' : 'spaarrekeningen') : ''}</span>
      <span className="hero-accounts">
        <span className="hero-accounts-head">
          <span className="hero-sub">Per rekening</span>
          <span className="chip chip--hero">
            {attention ? (
              <>
                <Icon name="warning" size={13} stroke={2.4} />
                {attention + (attention === 1 ? ' rekening vraagt' : ' rekeningen vragen') + ' aandacht'}
              </>
            ) : (
              <>
                <Icon name="check" size={13} stroke={2.6} />
                Alle rekeningen boven buffer
              </>
            )}
          </span>
        </span>
        <span className="hero-tiles">
          {list.map((a) => {
            const st = accountState(a);
            return (
              <span className="hero-tile" key={a.id}>
                <span className="hero-tile-label">
                  <AccountMark colour={a.colour} icon={accountIcon(a)} size={18} />
                  <span>{a.name}</span>
                </span>
                <span className="mono hero-tile-amount">{eur(a.balance)}</span>
                {st === 'ok' ? (
                  <span className="hero-tile-note">{eur0(a.balance - a.buffer)} boven buffer</span>
                ) : (
                  <span className={'hero-pill hero-pill--' + (st === 'neg' ? 'neg' : 'under')}>
                    {st === 'neg' ? 'Rood' : eur0(a.buffer - a.balance) + ' onder buffer'}
                  </span>
                )}
              </span>
            );
          })}
        </span>
      </span>
    </section>
  );
}

// ---------- Accounts ----------

function SyncSub({ a, today }: { a: Account; today: string }) {
  const { syncing } = useApp();
  const s = syncLine(a, today);
  if (s.manual) {
    if (a.estimate || a.tracking === 'positions') return <span className="row-sub">{s.text}</span>;
    const date = s.text.replace('Handmatig · bijgewerkt ', '');
    return (
      <span className="row-sub">
        Handmatig · <span className="only-phone">bijgewerkt </span>
        {date}
      </span>
    );
  }
  // An unlinked account has no source, so a sync does not touch it.
  if (syncing && a.syncStatus !== 'unlinked') return <span className="row-sub">Synchroniseren…</span>;
  return <span className={'row-sub' + (s.tone ? ' start-sub--' + s.tone : '')}>{s.text}</span>;
}

function AccountRow({ a, today, className = 'row' }: { a: Account; today: string; className?: string }) {
  return (
    <div className={className}>
      <AccountMark colour={a.colour} icon={accountIcon(a)} />
      <div className="row-main">
        <span className="row-name">{a.name}</span>
        <SyncSub a={a} today={today} />
      </div>
      <span className="row-amount">{eur(a.balance)}</span>
    </div>
  );
}

function Personal({ list, today }: { list: Account[]; today: string }) {
  if (!list.length) return null;
  return (
    <section className="section anim-in" style={delay(130)} aria-labelledby="start-pers">
      <div className="group-head start-col-head">
        <span className="group-head-icon group-head-icon--pers" aria-hidden="true">
          <Icon name="person" size={17} stroke={2.2} />
        </span>
        <span className="group-head-text">
          <h2 className="section-title" id="start-pers">
            <span className="only-phone">Persoonlijke rekeningen</span>
            <span className="only-desktop">Persoonlijk</span>
          </h2>
          <small>Alleen jij ziet deze rekeningen</small>
        </span>
      </div>
      <div className="list">
        {list.map((a) => (
          <AccountRow key={a.id} a={a} today={today} />
        ))}
      </div>
    </section>
  );
}

function managerLine(a: Account): string {
  const m = manager(a);
  const with_ = others(a).map((x) => x.name);
  const who = m ? (m.me ? 'jij bent beheerder' : m.name + ' is beheerder') : '';
  return [with_.length ? 'Met ' + names(with_) : '', who].filter(Boolean).join(' · ');
}

function Shared({ list, today, contributions }: { list: Account[]; today: string; contributions?: Map<number, Contributions> }) {
  if (!list.length) return null;
  const one = list.length === 1 ? list[0] : null;
  const sub = one ? managerLine(one) : list.length + ' rekeningen met meer leden';
  const members = one ? one.members : [];
  let other = 0;
  return (
    <section className="section anim-in" style={delay(160)} aria-labelledby="start-ged">
      <div className="group-head start-col-head">
        <span className="group-head-icon group-head-icon--ged" aria-hidden="true">
          <Icon name="people" size={17} stroke={2.2} />
        </span>
        <span className="group-head-text">
          <h2 className="section-title" id="start-ged">
            <span className="only-phone">Gedeelde rekeningen</span>
            <span className="only-desktop">Gedeeld</span>
          </h2>
          <small>{sub}</small>
        </span>
        {members.length > 0 && (
          <span className="avatar-stack" role="img" aria-label={'Leden: ' + names(members.map((m) => (m.me ? 'jij' : m.name)))}>
            {members.map((m) => (
              <span key={m.name + m.initial} className="avatar avatar--sm" style={{ background: memberTint(m, m.me ? 0 : other++) }}>
                {m.initial}
              </span>
            ))}
          </span>
        )}
      </div>
      <div className="start-shared-list">
        {list.map((a) => {
          const m = manager(a);
          const c = contributions?.get(a.id);
          return (
            <div className="shared-card" key={a.id}>
              <AccountRow a={a} today={today} className="row shared-card-row" />
              {c && <ContributionRow c={c} to={claimPage(a)} className="shared-contrib" />}
              {a.permission === 'read' && (
                <div className="shared-ro">
                  <span className="chip chip--readonly">
                    <Icon name="lock" size={13} stroke={2.2} />
                    Alleen lezen
                  </span>
                  <span>{(m && !m.me ? m.name : 'De beheerder') + ' beheert deze rekening. Je ziet alles, maar wijzigt niets.'}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** A scope without accounts of its kind (for example no shared account yet), or with savings accounts only. */
function NoAccounts({ scope, savingsOnly = false }: { scope: Scope; savingsOnly?: boolean }) {
  const shared = scope === 'gedeeld';
  return (
    <EmptyState
      compact
      visual={
        <span className={'group-head-icon group-head-icon--' + (shared ? 'ged' : 'pers')} aria-hidden="true">
          <Icon name={savingsOnly ? 'card' : shared ? 'people' : 'person'} size={17} stroke={2.2} />
        </span>
      }
      title={savingsOnly ? 'Nog geen zichtrekening' : 'Nog geen ' + (shared ? 'gedeelde' : 'persoonlijke') + ' rekening'}
      description={savingsOnly ? 'Koppel je bank om hier je saldo tegen je buffer te zien.' : 'Koppel je bank om ze hier te zien.'}
      actions={
        <Link className="btn btn--secondary" to="/bankkoppelingen">
          Bank koppelen
        </Link>
      }
    />
  );
}

// ---------- No accounts yet: welcome and first steps ----------

/**
 * Step 1 is done once the Enable Banking key is stored. Steps 2 and 3 need an account and this screen only
 * shows without one, so they are never done here. A link that was started but not finished continues at its page.
 */
function Welcome({ eb, connections }: { eb: EnableBanking | null; connections: Connection[] }) {
  const pending = connections.find((c) => c.status === 'pending');
  const promises: [IconName, string][] = [
    ['card', 'Saldo nu en je buffer, per rekening'],
    ['calendar', 'Komende maanden: kom je toe?'],
    ['chart', 'Waar je geld naartoe gaat'],
  ];
  const steps = [
    { to: '/instellingen/enable-banking', title: 'Enable Banking instellen', sub: 'Je eigen application id en sleutel · eenmalig', done: !!eb?.configured },
    {
      to: pending ? '/bankkoppelingen/koppelen?koppeling=' + pending.id : '/bankkoppelingen',
      title: 'Bank koppelen',
      sub: 'Kies je bank en geef toestemming in je bankapp',
      done: false,
    },
    { to: '/importeren', title: 'Geschiedenis importeren', sub: 'Optioneel · een CSV-bestand, bv. de export uit Argenta', done: false },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <div className="start-welcome">
      <section className="hero start-hello anim-in" style={delay(30)} aria-labelledby="start-hello-title">
        <span className="start-hello-logo">
          <Logo size={48} radius={13} />
        </span>
        <h2 className="start-hello-title" id="start-hello-title">
          Welkom bij Saldo
        </h2>
        <p className="start-hello-text">
          Koppel je bank. Dan zie je hier hoeveel er op elke rekening staat, of je de komende maanden toekomt en waar je geld naartoe gaat.
        </p>
        <ul className="start-hello-list">
          {promises.map(([icon, text]) => (
            <li key={text}>
              <Icon name={icon} size={16} stroke={2.2} />
              {text}
            </li>
          ))}
        </ul>
      </section>
      <div className="start-welcome-side">
        <section className="section anim-in" style={delay(60)} aria-labelledby="start-steps-title">
          <div className="section-head">
            <h2 className="section-title" id="start-steps-title">
              Aan de slag in drie stappen
            </h2>
            <span className="start-steps-count">{steps.filter((s) => s.done).length} van 3 klaar</span>
          </div>
          <ol className="list start-steps">
            {steps.map((s, i) => (
              <li key={s.to}>
                <Link className="row start-step" to={s.to}>
                  <span className={'start-step-num' + (i === next ? ' start-step-num--next' : '')} aria-hidden="true">
                    {s.done ? <Icon name="check" size={16} stroke={2.6} /> : i + 1}
                  </span>
                  <span className="row-main">
                    <span className="row-name">
                      {s.title}
                      {s.done && <span className="visually-hidden"> (klaar)</span>}
                      {i === next && <span className="visually-hidden"> (volgende stap)</span>}
                    </span>
                    <span className="row-sub">{s.sub}</span>
                  </span>
                  <span className="start-step-chev">
                    <Icon name="chevron" size={18} />
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
        <div className="start-note anim-in" style={delay(90)}>
          <span className="group-head-icon group-head-icon--ged" aria-hidden="true">
            <Icon name="people" size={17} stroke={2.2} />
          </span>
          <span className="start-note-text">
            <strong>Iedereen koppelt zijn eigen rekeningen</strong>
            <span>Elke gebruiker koppelt zijn eigen bank met een eigen login. Een gedeelde rekening die jullie allebei koppelen, zien jullie allebei onder Gedeeld.</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function StartSkeleton() {
  return (
    <div className="start-skel" role="status" aria-label="Rekeningen laden">
      <div className="start-top">
        <div className="skel skel-hero" />
        <div className="card start-skel-card only-desktop">
          <Skel w="40%" h={16} />
          <Skel w="60%" h={12} />
        </div>
      </div>
      <div className="start-bottom">
        <section className="section">
          <Skel w={190} h={16} />
          <SkelList rows={2} />
        </section>
        <section className="section">
          <Skel w={170} h={16} />
          <SkelList rows={1} />
        </section>
      </div>
    </div>
  );
}

export function Start() {
  useTitle('Start');
  const { today, scope, alerts, dataVersion, featureOn, refreshShell } = useApp();
  const planning = featureOn('planning');
  const wealthOn = featureOn('vermogen');
  /** Whether an account stands in the lists: savings and investments have a card of their own while Vermogen is on. */
  const listed = (a: Account) => !wealthOn || isCurrent(a);
  const accounts = useAsync((signal) => api.accounts(signal), [dataVersion], 'accounts');
  const all = accounts.data;
  const empty = !!all && all.length === 0;
  // Only without accounts: what the first steps need. A request that fails counts as "nothing done yet".
  // The contributions of the shared accounts, loaded once for the hero and the cards. A failure leaves the row out: Start works without it.
  const sharedIds = (all ?? []).filter((a) => isShared(a) && listed(a)).map((a) => a.id).join(',');
  const contribs = useAsync<Map<number, Contributions>>(async (signal) => {
    const found = new Map<number, Contributions>();
    await Promise.all(
      sharedIds
        .split(',')
        .filter(Boolean)
        .map((id) => api.contributions(Number(id), undefined, signal).then((c) => void found.set(Number(id), c), () => undefined)),
    );
    return found;
  }, [sharedIds, dataVersion]);
  // The running month's spending (with the category names) for the card, once per scope, month and dataVersion. Without a
  // current account, or with Overzicht off, nothing is asked. A failure leaves the card out (`spending: null`): Start works without it.
  const month = today.slice(0, 7);
  const hasCurrentAccount = (all ?? []).some((a) => inScope(a, scope) && isCurrent(a));
  const hasCurrent = featureOn('overzicht') && hasCurrentAccount;
  const spend = useAsync<{ scope: Scope; month: string; spending: Spending | null } | undefined>(
    (signal) =>
      hasCurrent
        ? Promise.all([api.reportMonths({ scope, from: month, to: month }, signal), api.categories(signal)]).then(
            ([r, cats]) => ({ scope, month, spending: r.accounts.length ? { r, cats } : null }),
            () => ({ scope, month, spending: null }),
          )
        : Promise.resolve(undefined),
    [hasCurrent, scope, month, dataVersion],
    'start:spend:' + scope + ':' + month,
  );
  // useAsync keeps the last answer while it reloads: an answer for another scope or month is not shown, the card waits.
  const spent = spend.data && spend.data.scope === scope && spend.data.month === month ? spend.data : undefined;
  const showSpending = hasCurrent && (!spent || !!spent.spending);
  // The open receivables of the scope for the Vorderingen card, once per scope and dataVersion. With Vorderingen off, or without a
  // current account, nothing is asked. No skeleton (it would flash for everyone with nothing owed); a failure leaves the card out.
  const recvOn = featureOn('vorderingen') && hasCurrentAccount;
  const recv = useAsync<{ scope: Scope; list: ReceivableList | null } | undefined>(
    (signal) =>
      recvOn ? api.receivables({ scope, state: 'open' }, signal).then((list) => ({ scope, list }), () => ({ scope, list: null })) : Promise.resolve(undefined),
    [recvOn, scope, dataVersion],
    'start:recv:' + scope,
  );
  // As with the spending: an answer for another scope is not shown. An empty answer shows no card, so it takes no slot.
  const answer = recvOn && recv.data?.scope === scope ? recv.data.list : null;
  const owed = hasReceivables(answer) ? answer : null;
  const first = useAsync<[EnableBanking | null, Connection[]] | null>(
    (signal) => (empty ? Promise.all([api.enableBanking(signal).catch(() => null), api.connections(signal).catch(() => [])]) : Promise.resolve(null)),
    [empty, dataVersion],
  );

  let body;
  if (!all) {
    body = accounts.error ? <ErrorState message={accounts.error} onRetry={accounts.reload} /> : <StartSkeleton />;
  } else if (empty) {
    body = first.data ? <Welcome eb={first.data[0]} connections={first.data[1]} /> : <StartSkeleton />;
  } else {
    const inView = all.filter((a) => inScope(a, scope));
    const current = inView.filter(isCurrent);
    const savings = inView.length - current.length;
    const personal = inView.filter((a) => listed(a) && !isShared(a));
    const shared = inView.filter((a) => listed(a) && isShared(a));
    const showPersonal = scope !== 'gedeeld' && personal.length > 0;
    const showShared = scope !== 'persoonlijk' && shared.length > 0;
    const showWealth = wealthOn && savings > 0;
    const slots = Number(showSpending) + Number(!!owed) + Number(showPersonal) + Number(showShared) + Number(showWealth);
    // Keyed by scope, so switching re-runs the entry animation as in the mockup.
    body = (
      <Fragment key={scope}>
        <Alerts alerts={(alerts || []).filter((a) => planning || a.type !== 'planning')} inView={inView} />
        {current.length === 0 ? (
          <NoAccounts scope={scope} savingsOnly={inView.length > 0} />
        ) : (
          <div className={'start-top' + (planning ? '' : ' start-top--one')}>
            {current.length === 1 ? <SingleHero a={current[0]} today={today} contributions={contribs.data?.get(current[0].id)} /> : <MultiHero scope={scope} list={current} withSavings={savings > 0} />}
            {planning && <StartForecast accounts={current} />}
          </div>
        )}
        <div className={'start-bottom' + (slots < 2 ? ' start-bottom--one' : '')}>
          {showSpending && (spent?.spending ? <SpendingCard spending={spent.spending} accounts={all} month={month} /> : <SpendingSkeleton />)}
          {owed && (
            <ReceivablesCard
              list={owed}
              onChanged={() => {
                recv.reload();
                refreshShell();
              }}
            />
          )}
          {showPersonal && <Personal list={personal} today={today} />}
          {showShared && <Shared list={shared} today={today} contributions={contribs.data} />}
          {showWealth && <WealthCard scope={scope} accounts={inView.filter((a) => !isCurrent(a))} />}
        </div>
      </Fragment>
    );
  }

  return (
    <div className="page">
      <Header bare={empty} />
      {body}
    </div>
  );
}

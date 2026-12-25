// Vermogen (2.0): what you save and invest and how much of that it earned by itself. On top the total with each kind and its growth
// since the beginning, then the growth over a period against your own money, then the accounts. For information only: no verdict on a sum.
// Design: design/project/sparen-en-beleggen/Main and Desktop-Vermogen; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 1 and 5.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { AccountMark } from '../components/AccountMark';
import { AppPageHeader } from '../components/AppPageHeader';
import { EmptyState, StackedCards } from '../components/EmptyState';
import { GrowthChart } from '../components/GrowthChart';
import { Icon } from '../components/Icon';
import { delay, ErrorState, Skel, SkelList, useTitle } from '../components/ui';
import { accountIcon, grows, isCurrent, syncLine } from '../lib/accounts';
import { api } from '../lib/api';
import { dateShort, eur } from '../lib/format';
import type { Account, GrowthPeriod, Scope, Wealth } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { overText, ownOver, PERIODS, totalText } from '../lib/wealth';
import { SegmentedControl } from '../ui';
// The hero of Start, the rows of Rekeningen and the growth card of Rekening.
import './Start.css';
import './Rekeningen.css';
import './Rekening.css';
import './Vermogen.css';

const ADD = '/rekeningen?toevoegen=handmatig';

/** An account with its growth since the beginning. */
interface Row {
  a: Account;
  total: number;
  percentTenths: number | null;
  unknown: boolean;
}

/** Whether there is something to say about its growth: not for the savings account of a bank with only one balance. */
const earns = ({ a, unknown }: Row) => unknown || grows(a);

const signed = (cents: number) => (cents > 0 ? ' pos' : cents < 0 ? ' neg' : '');

function Tile({ label, value, note }: { label: string; value: number; note: string | false }) {
  return (
    <div className="hero-tile">
      <span className="hero-tile-label">
        <span>{label}</span>
      </span>
      <span className="mono hero-tile-amount">{eur(value)}</span>
      {note && <span className="hero-tile-note">{note}</span>}
    </div>
  );
}

/** "Gegroeid": the growth over the chosen period. `error`: the figures of that period could not be loaded. */
function GrowthCard({ w, rows, period, setPeriod, error, reload }: { w: Wealth; rows: Row[]; period: GrowthPeriod; setPeriod: (p: GrowthPeriod) => void; error: string | null; reload: () => void }) {
  const { scope } = useApp();
  const shared = scope === 'gedeeld';
  const own = shared ? 'Samen ingelegd' : 'Zelf ingelegd';
  const did = shared ? 'jullie samen inlegden' : 'je zelf inlegde';
  let figure;
  let body;
  if (error) body = <ErrorState message={error} onRetry={reload} />;
  else if (!w.from) body = <p className="gc-empty">Open een rekening en vul in hoeveel erop staat. Daarna zie je hier hoeveel het groeit.</p>;
  else {
    const last = w.points[w.points.length - 1];
    const koers = w.investments.growth;
    const known = (cents: number, unknown: boolean) => (unknown && cents === 0 ? 'onbekend' : eur(cents, true));
    const stats = [[own, eur(ownOver(w.period, w.points), true)]];
    if (rows.some(({ a }) => a.type === 'investment')) stats.push([koers < 0 ? 'Koersverlies' : 'Koerswinst', known(koers, w.investments.unknown)]);
    if (rows.some((r) => r.a.type === 'savings' && earns(r))) stats.push(['Rente', known(w.savings.growth, w.savings.unknown)]);
    const over = overText(w.period, w.from, last.date);
    // A 0 that rests on a balance without own money is not known.
    const unknown = w.growth === 0 && (w.investments.unknown || w.savings.unknown);
    figure = (
      <>
        <span className={(unknown ? '' : 'mono ') + 'rkg-big' + signed(w.growth)}>{unknown ? 'groei onbekend' : eur(w.growth, true)}</span>
        {/* The period of the figures on screen, which stay until those of a newly chosen one are in. */}
        <small>{unknown ? over : over + (w.growth < 0 ? ' verloren, los van wat ' : ', zonder wat ') + did}</small>
      </>
    );
    body = (
      <>
        <GrowthChart points={w.points} label={'Waarde van je spaargeld en beleggingen tegenover wat ' + did} value="Waarde" own={own} growth="Groei" />
        <div className="rkd-stats vm-stats">
          {stats.map(([label, text]) => (
            <span className="rkd-stat" key={label}>
              <span className="rkd-stat-label">{label}</span>
              <span className="mono rkd-stat-value">{text}</span>
            </span>
          ))}
        </div>
      </>
    );
  }
  return (
    <section className="card rkd-card vm-growth anim-in" style={delay(60)} aria-labelledby="vm-h-growth">
      <div className="rkg-head">
        <div className="rkg-figure">
          <h2 className="rkd-card-title" id="vm-h-growth">
            Gegroeid
          </h2>
          {figure}
        </div>
        <SegmentedControl aria-label="Periode" options={PERIODS.map((p) => ({ value: p.id, label: p.label }))} value={period} onChange={setPeriod} />
      </div>
      {body}
    </section>
  );
}

/** Where the amount of a row comes from: "Bijgewerkt 2 okt", "Geschat · 2 overschrijvingen sinds 2 okt", "Argenta · vandaag 04:02". */
function subline(a: Account, today: string): { text: string; tone: string } {
  if (a.source !== 'manual' || a.estimate) return syncLine(a, today);
  return { text: a.balanceDate ? 'Bijgewerkt ' + dateShort(a.balanceDate) : 'Nog geen ' + (a.type === 'investment' ? 'waarde' : 'saldo'), tone: '' };
}

function Accounts({ kind, value, rows }: { kind: 'savings' | 'investment'; value: number; rows: Row[] }) {
  const { today } = useApp();
  if (!rows.length) return null;
  const id = 'vm-h-' + kind;
  return (
    <section className="rk-group anim-in" style={delay(90)} aria-labelledby={id}>
      <div className="rk-group-head">
        <h2 className="label" id={id}>
          {kind === 'investment' ? 'Beleggen' : 'Sparen'}
        </h2>
        <span className="mono vm-group-value">{eur(value)}</span>
      </div>
      <div className="rk-list">
        {rows.map((r) => {
          const { a, total, percentTenths, unknown } = r;
          const sub = subline(a, today);
          return (
            <Link className="rk-row vm-row" to={'/rekeningen/' + a.id} key={a.id}>
              <AccountMark colour={a.colour} icon={accountIcon(a)} size={40} />
              <span className="vm-row-text">
                <span className="vm-row-line">
                  <span className="rk-row-name">{a.name}</span>
                  {/* The balance of the accounts list, as on every other screen. */}
                  <span className="mono rk-row-amount">{eur(a.balance)}</span>
                </span>
                <span className="vm-row-line vm-row-line--wrap">
                  <span className={'rk-row-sub' + (sub.tone ? ' rk-sub--' + sub.tone : '')}>{sub.text}</span>
                  {/* Without an amount there is nothing to earn on. */}
                  {earns(r) && a.balanceDate && <span className={'mono vm-gain' + (signed(total) || ' muted')}>{totalText(total, percentTenths, kind, unknown)}</span>}
                </span>
              </span>
              <span className="rk-chev">
                <Icon name="chevron" size={16} stroke={2.2} />
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/** Nothing saved or invested in the scope: `elsewhere` when another scope does have such an account. */
function Nothing({ scope, elsewhere }: { scope: Scope; elsewhere: boolean }) {
  if (elsewhere) {
    const shared = scope === 'gedeeld';
    // An investment is never shared.
    return <EmptyState compact title={shared ? 'Nog geen gedeelde spaarrekening' : 'Nog geen persoonlijke spaarrekening of belegging'} description="Je andere spaargeld en beleggingen staan bij Alles." />;
  }
  return (
    <EmptyState
      visual={<StackedCards icon="coins" />}
      title="Nog geen spaargeld of beleggingen"
      description="Voeg een spaarrekening toe en zie hoeveel rente ze opbrengt. Voeg een belegging toe, zoals een ETF of een fonds, en zie hoeveel ze waard is en hoeveel winst of verlies ze maakt. Wat je zelf inlegt, telt nooit als groei."
      actions={
        <Link className="btn btn--primary" to={ADD}>
          <Icon name="plus" size={18} stroke={2.4} />
          Rekening toevoegen
        </Link>
      }
    />
  );
}

function Skeleton() {
  return (
    <div className="vm-body" role="status" aria-label="Vermogen laden">
      <div className="skel skel-hero" />
      <div className="vm-cols">
        <div className="card">
          <Skel w="45%" h={16} />
          <Skel w="100%" h={220} />
        </div>
        <SkelList rows={3} />
      </div>
    </div>
  );
}

export function Vermogen() {
  useTitle('Vermogen');
  const { scope, dataVersion } = useApp();
  const [period, setPeriod] = useState<GrowthPeriod>('1y');
  // One load for both, so the rows and the totals are never of two moments.
  const load = useAsync(
    (signal) => Promise.all([api.accounts(signal), api.wealth(scope, period, signal)]).then(([accounts, w]) => ({ scope, accounts, w })),
    [scope, period, dataVersion],
    'wealth:' + scope + ':' + period,
  );
  // useAsync keeps the last answer while it reloads: right for another period, not for another scope.
  const data = load.data?.scope === scope ? load.data : undefined;

  let body;
  // Nothing in any scope: the empty state has the button of the header.
  let empty = false;
  if (!data) body = load.error ? <ErrorState message={load.error} onRetry={load.reload} /> : <Skeleton />;
  else {
    const { accounts, w } = data;
    const rows: Row[] = w.accounts.flatMap(({ id, total, percentTenths, unknown }) => {
      const a = accounts.find((x) => x.id === id);
      return a ? [{ a, total, percentTenths, unknown }] : [];
    });
    const investments = rows.filter(({ a }) => a.type === 'investment');
    const savings = rows.filter(({ a }) => a.type !== 'investment');
    const elsewhere = accounts.some((a) => !isCurrent(a));
    empty = !rows.length && !elsewhere;
    body = !rows.length ? (
      <Nothing scope={scope} elsewhere={elsewhere} />
    ) : (
      <div className="vm-body" key={scope}>
        <section className="hero vm-hero anim-in" style={delay(30)} aria-label="Sparen en beleggen">
          <div className="vm-hero-total">
            <span className="hero-label">Sparen en beleggen</span>
            <span className="hero-amount mono">{eur(w.value)}</span>
            <span className="hero-info">Samen, ter info · zonder zichtrekeningen</span>
          </div>
          <div className="hero-tiles">
            {investments.length > 0 && <Tile label="Beleggen" value={w.investments.value} note={totalText(w.investments.total, w.investments.percentTenths, 'investment', w.investments.unknown)} />}
            {savings.length > 0 && <Tile label="Sparen" value={w.savings.value} note={savings.some(earns) && totalText(w.savings.total, null, 'savings', w.savings.unknown)} />}
          </div>
        </section>
        <div className="vm-cols">
          <GrowthCard w={w} rows={rows} period={period} setPeriod={setPeriod} error={w.period === period ? null : load.error} reload={load.reload} />
          <div className="vm-accounts">
            <Accounts kind="investment" value={w.investments.value} rows={investments} />
            <Accounts kind="savings" value={w.savings.value} rows={savings} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <AppPageHeader
        title="Vermogen"
        subtitle="Wat je spaart en belegt, en hoeveel het groeide"
        actions={
          !empty && (
            <>
              <Link className="icon-btn vm-add only-phone" to={ADD} aria-label="Rekening toevoegen">
                <Icon name="plus" size={20} stroke={2.4} />
              </Link>
              <Link className="btn btn--primary only-desktop" to={ADD}>
                <Icon name="plus" size={16} stroke={2.6} />
                Rekening toevoegen
              </Link>
            </>
          )
        }
      />
      {body}
    </div>
  );
}

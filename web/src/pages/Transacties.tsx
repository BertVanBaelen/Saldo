// Transacties: search, "Niet gecategoriseerd", account filter, the list grouped by day and the detail
// (desktop side panel, phone bottom sheet) where a row is categorised, split and noted (TransactieDetail).
// Design: finance-mockup/js/screens/transacties.js; spec: analysis/screens/transacties.md.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { CatEmoji, CatIcon } from '../components/CatIcon';
import { EmptyState, StackedCards } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { ResponsivePicker } from '../components/ResponsivePicker';
import { Sheet } from '../components/Sheet';
import { delay, ErrorState, ScopeSwitch, SheetHeader, useIsDesktop, useTitle } from '../components/ui';
import { accColour, contributionLabel, inScope, isCurrent, isShared } from '../lib/accounts';
import { api, errorMessage } from '../lib/api';
import { catColours, categoryLabel, groupTree, offered, offerFor } from '../lib/categories';
import { categoryFromParam, drillQuery, period, periodFromParam, PERIOD_KEYS, SAVED_NOTE, UNCAT_FILTER } from '../lib/drilldown';
import { dayHeading, eur, toDate } from '../lib/format';
import type { Account, Transaction, TransactionPage, TreeCategory } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { AccLabel, amountClass, Avatar, catView, Detail, type JustRule } from './TransactieDetail';
import './Transacties.css';

export { amountClass, catView };
// Moved to lib/drilldown.ts (one mapping for this page and the sheets of Overzicht); the old names stay importable from here.
export { categoryFromParam, period, periodFromParam };

const PAGE = 50;

/** Rows grouped by booking date, newest first, keeping the server's order within a day. */
export function groupByDay(items: Transaction[]): { date: string; items: Transaction[] }[] {
  const days: { date: string; items: Transaction[] }[] = [];
  for (const t of items) {
    let d = days.find((x) => x.date === t.bookingDate);
    if (!d) {
      d = { date: t.bookingDate, items: [] };
      days.push(d);
    }
    d.items.push(t);
  }
  return days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}


function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

// ---------- Pieces ----------

/** What an uncategorised row offers (GET /api/suggestions): the category path for the phone, its name for the desktop chip, and whether the add-on gave it. */
interface RowOffer {
  path: string;
  name: string;
  ai: boolean;
}

function CatChip({ t, icon, offer }: { t: Transaction; icon: string | null | undefined; offer?: RowOffer }) {
  const cv = catView(t);
  if (cv.split) return <span className="tx-cat tx-cat--split">{cv.name}</span>;
  if (cv.transfer && !t.category) {
    return (
      <span className="tx-cat tx-cat--tr" title={cv.name}>
        <Icon name="transfer" size={13} stroke={2.4} />
        <span className="tx-cat-text">{cv.name}</span>
      </span>
    );
  }
  if (offer) {
    // Hidden from assistive tech: the row's hidden text says it once, with the whole path.
    return (
      <span className="tx-cat tx-cat--uncat tx-cat--offer" title={offer.path} aria-hidden="true">
        <span className="tx-cat-text">Voorstel: {offer.name}</span>
        {offer.ai && <span className="tx-ai">AI</span>}
      </span>
    );
  }
  return (
    <span className={'tx-cat' + (cv.uncat ? ' tx-cat--uncat' : '')} style={cv.uncat ? undefined : { background: cv.bg, color: cv.fg }}>
      {!cv.uncat && <CatEmoji icon={icon} className="tx-cat-ico" />}
      {cv.name}
    </span>
  );
}

function Pending() {
  return <span className="tx-pending">In behandeling</span>;
}

interface RowProps {
  t: Transaction;
  acc: Account | undefined;
  first: boolean;
  desktop: boolean;
  pressed: boolean;
  icon: string | null | undefined;
  offer?: RowOffer;
  onOpen: (t: Transaction, el: HTMLButtonElement) => void;
}

function TxRow({ t, acc, first, desktop, pressed, icon, offer, onOpen }: RowProps) {
  const cv = catView(t);
  const pending = t.status === 'pending';
  return (
    <button
      type="button"
      className={'tx-row' + (first ? ' tx-row--first' : '') + (cv.split ? ' tx-row--split' : '')}
      aria-pressed={desktop ? pressed : undefined}
      aria-haspopup={desktop ? undefined : 'dialog'}
      onClick={(e) => onOpen(t, e.currentTarget)}
    >
      <Avatar t={t} />
      <span className="tx-row-main">
        <span className="tx-row-name">
          <span className="tx-name">{t.counterparty}</span>
          {t.contribution && <span className="tx-contrib">{contributionLabel(t.contribution)}</span>}
          {pending && (
            <span className="only-desktop">
              <Pending />
            </span>
          )}
        </span>
        <span className="tx-row-sub">
          <AccLabel acc={acc} />
          {(t.receivable || t.repayment) && <span className="tx-tag">{t.receivable ? 'Voorschot' : 'Terugbetaling'}</span>}
          <span className="visually-hidden only-phone">{acc?.name},</span>
          {offer ? (
            <>
              <span className="tx-row-sub-text only-phone" aria-hidden="true">
                Voorstel · {offer.path}
              </span>
              {offer.ai && (
                <span className="tx-ai only-phone" aria-hidden="true">
                  AI
                </span>
              )}
            </>
          ) : (
            <span className={(cv.split ? 'tx-splitchip' : 'tx-row-sub-text') + ' only-phone'}>{cv.name}</span>
          )}
          <span className="only-desktop tx-row-sub-text">{acc?.name}</span>
          {offer && (
            <span className="visually-hidden">
              {offer.ai ? 'Voorstel van AI: ' : 'Voorstel: '}
              {offer.path}
            </span>
          )}
        </span>
      </span>
      <span className="only-desktop tx-catcell">
        <CatChip t={t} icon={icon} offer={offer} />
      </span>
      <span className="tx-row-end">
        <span className={'tx-amount mono ' + amountClass(t)}>{eur(t.amount, true)}</span>
        {pending && (
          <span className="only-phone">
            <Pending />
          </span>
        )}
      </span>
    </button>
  );
}

// ---------- Filter dropdowns (Rekening, Periode, Categorie): popover on desktop, bottom sheet on phone ----------

type DropKind = 'rekening' | 'periode' | 'categorie';
const DROP_TITLE: Record<DropKind, string> = { rekening: 'Rekening', periode: 'Periode', categorie: 'Categorie' };

interface Option {
  key: string;
  lead?: React.ReactNode;
  name: string;
  sub?: string;
  end?: React.ReactNode;
  /** A label above this option (a group heading of the list). */
  heading?: string;
  /** A separator above this option. */
  sepBefore?: boolean;
}

const optIcon = (name: 'grid' | 'calendar' | 'tag') => (
  <span className="tx-opt-icon">
    <Icon name={name} size={15} stroke={2.2} />
  </span>
);

function Options({ items, value, onPick }: { items: Option[]; value: string; onPick: (key: string) => void }) {
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.tx-opt'));
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    list[(i + step + list.length) % list.length]?.focus();
  };
  return (
    <div className="tx-opts" onKeyDown={onKey}>
      {items.map((o) => {
        const on = o.key === value;
        return (
          <Fragment key={o.key}>
            {o.sepBefore && <div className="tx-dd-sep" />}
            {o.heading && <div className="tx-dd-label">{o.heading}</div>}
            <button type="button" className="tx-opt" aria-pressed={on} onClick={() => onPick(o.key)} data-autofocus={on || undefined}>
              <span className="tx-opt-lead">{o.lead}</span>
              <span className="tx-opt-main">
                <span className="tx-opt-name">{o.name}</span>
                {o.sub && <span className="tx-opt-sub">{o.sub}</span>}
              </span>
              {o.end}
              <span className="tx-opt-check">{on && <Icon name="check" size={18} stroke={2.6} />}</span>
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}

function accountOptions(accounts: Account[]): Option[] {
  const sub = (a: Account) =>
    (isShared(a) ? 'Gedeeld' : 'Persoonlijk') +
    ' · ' +
    (a.tracking === 'positions' ? 'per ETF of aandeel' : a.source === 'manual' ? 'handmatig saldo' : a.iban || a.bank || '') +
    (a.permission === 'read' ? ' · alleen lezen' : '');
  return [
    { key: '', lead: optIcon('grid'), name: 'Alle rekeningen', sub: accounts.length + (accounts.length === 1 ? ' rekening' : ' rekeningen') },
    ...accounts.map((a) => ({ key: String(a.id), lead: <i className="tx-dot" style={{ background: accColour(a.colour) }} aria-hidden="true" />, name: a.name, sub: sub(a) })),
  ];
}

function periodOptions(today: string): Option[] {
  return [
    { key: '', lead: optIcon('calendar'), name: 'Alle periodes' },
    ...PERIOD_KEYS.map((k) => {
      const p = period(k, today);
      return { key: k, name: p.label, sub: p.sub };
    }),
  ];
}

const catDot = (c: TreeCategory) => <CatIcon icon={c.icon} colour={c.colour} size="sm" />;

/**
 * The text and dot of the category chip: the chosen category, one of the pseudo rows of Overzicht (Gespaard too), "Niet gecategoriseerd",
 * or a value of the breakdown sheets (0.8.1-4): "Boodschappen zelf", "Salaris", "Inkomen · van eigen rekeningen", "Gespaard · Spaarrekening".
 */
function categoryChip(param: string | undefined, uncat: boolean, tree: TreeCategory[] | undefined, accounts?: Map<number, Account>): { text: string; lead?: React.ReactNode } {
  const dot = (cls: string, style?: React.CSSProperties) => <i className={'tx-dot ' + cls} style={style} aria-hidden="true" />;
  if (param === 'naar-gedeeld') return { text: 'Naar gedeelde rekening', lead: dot('tx-dot--shared') };
  if (param === 'naar-eigen') return { text: 'Naar eigen rekening', lead: dot('tx-dot--own') };
  if (param === 'gespaard') return { text: 'Gespaard', lead: dot('tx-dot--saved') };
  if (param === 'geen' || (param === undefined && uncat)) return { text: 'Niet gecategoriseerd', lead: dot('tx-dot--uncat') };
  if (param === 'inkomen-overschrijving') return { text: 'Inkomen · van eigen rekeningen', lead: dot('tx-dot--own') };
  if (param === 'inkomen-geen') return { text: 'Inkomen · niet gecategoriseerd', lead: dot('tx-dot--uncat') };
  const account = /^gespaard-rekening-(\d+)$/.exec(param ?? '');
  if (account) return { text: 'Gespaard · ' + (accounts?.get(Number(account[1]))?.name ?? 'spaarrekening of belegging'), lead: dot('tx-dot--saved') };
  const own = /^(?:inkomen-)?(\d+)(-zelf)?$/.exec(param ?? '');
  const c = own ? tree?.find((x) => String(x.id) === own[1]) : undefined;
  return c ? { text: c.name + (own![2] ? ' zelf' : ''), lead: dot('', { background: catColours(c.colour).bg }) } : { text: 'Categorie' };
}

/** "Alle categorieën", the expense top categories (a subcategory rolls up into its top; a saving one says so and lists the rows that count as Gespaard in it), "Niet gecategoriseerd". No income categories: the drill-down only has the report's expense keys, income is one total on Overzicht. */
function categoryOptions(tree: TreeCategory[], countText: string): Option[] {
  const { expense } = groupTree(tree, true); // history still points at archived categories
  const tops = (groups: typeof expense, heading: string): Option[] =>
    groups.map((g, i) => ({ key: String(g.top.id), lead: catDot(g.top), name: g.top.name, sub: g.top.saving ? 'Telt als gespaard' : undefined, heading: i === 0 ? heading : undefined }));
  return [
    { key: '', lead: optIcon('tag'), name: 'Alle categorieën' },
    ...tops(expense, 'Uitgaven'),
    {
      key: UNCAT_FILTER,
      lead: <i className="tx-dot tx-dot--uncat" aria-hidden="true" />,
      name: 'Niet gecategoriseerd',
      end: countText ? <span className="tx-count">{countText}</span> : undefined,
      sepBefore: true,
    },
  ];
}

// ---------- States ----------

function SkeletonRows({ label }: { label: string }) {
  const line = (w: string, h: number) => <span className="tx-skel" style={{ width: w, height: h }} />;
  const phoneRow = (a: string, b: string) => (
    <div className="tx-skel-row">
      <span className="tx-skel tx-skel--av" />
      <span className="tx-skel-lines">
        {line(a, 12)}
        {line(b, 10)}
      </span>
    </div>
  );
  return (
    <div className="tx-skel-card" role="status" aria-label={label}>
      <div className="only-phone tx-skel-stack">
        {phoneRow('60%', '40%')}
        {phoneRow('52%', '34%')}
      </div>
      <div className="only-desktop">
        <div className="tx-skel-stack">
          {line('55%', 14)}
          {line('40%', 14)}
        </div>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="tx-list-skel" role="status" aria-label="Transacties laden">
      {[0, 1].map((i) => (
        <section className="tx-day" key={i}>
          <span className="tx-skel tx-skel--head" style={{ width: i ? 150 : 210, height: 13 }} />
          <SkeletonRows label="" />
        </section>
      ))}
    </div>
  );
}

function Blank() {
  return (
    <EmptyState
      visual={<StackedCards icon="list" />}
      title="Nog geen transacties"
      description="Koppel je bank om je transacties elke nacht op te halen, of importeer een CSV-bestand, bijvoorbeeld je export uit Argenta."
      actions={
        <>
          <Link className="btn btn--primary" to="/bankkoppelingen">
            <Icon name="bank" size={18} stroke={2.2} />
            Bank koppelen
          </Link>
          <Link className="btn btn--ghost" to="/importeren">
            <Icon name="upload" size={18} stroke={2.2} />
            CSV importeren
          </Link>
        </>
      }
    />
  );
}

// ---------- Screen ----------

export function Transacties() {
  useTitle('Transacties');
  const { me, scope, dataVersion, toast, refreshShell } = useApp();
  const desktop = useIsDesktop();
  const [params, setParams] = useSearchParams();
  // The URL filters and their query: the same mapping the sheets of Overzicht use (lib/drilldown.ts).
  const { uncategorised: uncat = false, category, account: accountParam, from, to } = drillQuery(params, me.today);
  const periodParam = params.get('periode');
  const periodKey = PERIOD_KEYS.find((k) => k === periodParam);
  const range = periodFromParam(periodParam, me.today);
  const categoryFilter = categoryFromParam(params.get('categorie'));
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);

  const accounts = useAsync((signal) => api.accounts(signal), [dataVersion], 'accounts');
  const byId = useMemo(() => new Map((accounts.data || []).map((a) => [a.id, a])), [accounts.data]);
  const inView = useMemo(() => (accounts.data || []).filter((a) => inScope(a, scope)), [accounts.data, scope]);
  const account = accountParam !== undefined && (!accounts.data || inView.some((a) => a.id === accountParam)) ? accountParam : undefined;
  const filterAccount = account !== undefined ? byId.get(account) : undefined;

  const filter = { scope, q, uncategorised: uncat, category, account, from, to, limit: PAGE };
  const first = useAsync((signal) => api.transactions(filter, signal), [scope, q, uncat, category, account, from, to, dataVersion], 'transacties:' + JSON.stringify(filter));
  const count = useAsync((signal) => api.transactions({ scope, uncategorised: true, limit: 1 }, signal), [scope, dataVersion]);
  // The detail's category tree and the rules that name the source of a category.
  const cats = useAsync((signal) => api.categories(signal), [dataVersion]);
  const rules = useAsync((signal) => api.rules(signal), [dataVersion]);
  // The "Voorstel" of an uncategorised row (on the row and in the detail): one fetch for the page. Loading, a failure and an empty answer all mean no offer, never an error.
  const sugg = useAsync((signal) => api.suggestions(signal), [dataVersion]);
  // Whether the home-ai add-on can be asked (1.4.3); once for the page, and a failure means no "Vraag AI".
  const ai = useAsync((signal) => api.aiStatus(signal), []);
  const aiReady = !!(ai.data?.enabled && ai.data.ready);
  const icons = useMemo(() => new Map((cats.data || []).map((c) => [c.id, c.icon])), [cats.data]);
  // The live categories (the pickers' set) by id: an offer needs one, and a live subcategory's top is in it for the path.
  const live = useMemo(() => new Map(offered(cats.data || []).map((c) => [c.id, c])), [cats.data]);
  /** The offer of an uncategorised row (not a transfer, not a split, not on a read-only account: the detail's `ro`); none while the tree or the suggestions have not loaded. */
  const offerOf = (t: Transaction): RowOffer | undefined => {
    if (byId.get(t.accountId)?.permission === 'read') return undefined;
    const s = catView(t).uncat ? offerFor(sugg.data, t.counterparty, t.amount) : null;
    const c = s && live.get(s.categoryId);
    return c ? { path: categoryLabel(c, live), name: c.name, ai: s.source === 'ai' } : undefined;
  };

  // Rows changed in the detail, as the server answered, shown over the loaded pages. They stay until the
  // filters change: a row categorised under "Niet gecategoriseerd" keeps its place until then.
  const [changed, setChanged] = useState<Map<number, Transaction>>(() => new Map());
  useEffect(() => setChanged(new Map()), [scope, q, uncat, category, account, from, to, dataVersion]);
  const [justRule, setJustRule] = useState<(JustRule & { txId: number }) | null>(null);

  // Older pages, loaded with the cursor. They belong to one first page (`base`) and are ignored as soon as
  // the first page changes, so a new filter never shows rows of the old one.
  const [olderState, setOlder] = useState<{ base: TransactionPage; items: Transaction[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);
  // A layout effect: it must run in the commit that shows the first page. After paint, a click on "Oudere
  // transacties laden" right after that commit read the old generation, and its answer was then dropped as stale.
  useLayoutEffect(() => {
    generation.current += 1;
    setLoadingMore(false);
  }, [first.data]);
  const older = olderState && olderState.base === first.data ? olderState : null;

  // A failed reload keeps the old page in `first.data`; its rows belong to the previous filter, so show none.
  const items = useMemo(
    () => (first.error ? [] : [...(first.data?.items || []), ...(older?.items || [])].map((t) => changed.get(t.id) ?? t)),
    [first.error, first.data, older, changed],
  );
  const next = older ? older.next : (first.data?.next ?? null);
  const days = useMemo(() => groupByDay(items), [items]);

  const loadMore = useCallback(() => {
    const base = first.data;
    if (!next || !base) return;
    const gen = generation.current;
    setLoadingMore(true);
    api.transactions({ scope, q, uncategorised: uncat, category, account, from, to, limit: PAGE, before: next }).then(
      (p) => {
        if (gen !== generation.current) return;
        setOlder((o) => ({ base, items: [...(o && o.base === base ? o.items : []), ...p.items], next: p.next }));
        setLoadingMore(false);
      },
      (e) => {
        if (gen !== generation.current) return;
        setLoadingMore(false);
        toast(errorMessage(e));
      },
    );
  }, [first.data, next, scope, q, uncat, category, account, from, to, toast]);

  // Selection: the desktop panel always shows one row; the phone opens a sheet.
  const [sel, setSel] = useState<number | null>(null);
  const [sheetId, setSheetId] = useState<number | null>(null);
  // A row that left the list after "apply to similar" reloaded it (under a filter) stays selected.
  const find = (id: number | null) => (id === null ? undefined : items.find((t) => t.id === id) || changed.get(id));
  const selected = find(sel) || items[0] || null;
  const sheetTx = find(sheetId) || null;

  const onChange = useCallback(
    (t: Transaction, rule?: JustRule | null) => {
      // After "apply to similar" other rows changed too: reload the first page and drop older local copies.
      setChanged((m) => new Map(rule ? [] : m).set(t.id, t));
      if (rule !== undefined) setJustRule(rule && { ...rule, txId: t.id });
      // The rule may be new: reload the rules too, so the rows it changed name it ("Via regel ‘…’").
      if (rule) {
        first.reload();
        rules.reload();
      }
      count.reload();
      refreshShell();
    },
    [first.reload, rules.reload, count.reload, refreshShell],
  );

  // After a write that can change other rows too (a new advance can link a payment that was booked earlier): the first page again,
  // with only the row just answered kept as it is.
  const onReload = useCallback(
    (id: number) => {
      setChanged((m) => new Map([...m].filter(([k]) => k === id)));
      first.reload();
    },
    [first.reload],
  );

  useEffect(() => {
    if (desktop && sheetId !== null) {
      setSel(sheetId);
      setSheetId(null);
    }
  }, [desktop, sheetId]);

  const open = useCallback(
    (t: Transaction) => {
      setJustRule((j) => (j && j.txId === t.id ? j : null));
      if (desktop) setSel(t.id);
      else {
        setSel(t.id);
        setSheetId(t.id);
      }
    },
    [desktop],
  );

  // Filters live in the URL: ?filter=niet-gecategoriseerd (from the Start alert), ?categorie=<id>|geen|naar-gedeeld|
  // naar-eigen (from Overzicht), ?rekening=<id> (from an account's page) and ?periode=deze|vorige|3-maanden|dit-jaar
  // or a month, quarter or year (from Overzicht).
  const setParam = (key: string, value: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value === null) n.delete(key);
        else n.set(key, value);
        return n;
      },
      { replace: true },
    );
  // `filter` and `categorie` exclude each other: setting one removes the other, in one change of the URL.
  const setCategoryFilter = (key: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete('filter');
        n.delete('categorie');
        if (key === UNCAT_FILTER) n.set('filter', UNCAT_FILTER);
        else if (key) n.set('categorie', key);
        return n;
      },
      { replace: true },
    );
  const filtersSet = uncat || category !== undefined || account !== undefined || range !== undefined;

  // An account filter outside the chosen scope is dropped (as in the mockup).
  useEffect(() => {
    if (accountParam !== undefined && accounts.data && account === undefined) setParam('rekening', null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountParam, account, accounts.data]);
  const clearFilters = () =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete('filter');
        n.delete('categorie');
        n.delete('rekening');
        n.delete('periode');
        return n;
      },
      { replace: true },
    );

  const [ddOpen, setDdOpen] = useState<DropKind | null>(null);
  const chipRefs = useRef<Partial<Record<DropKind, HTMLButtonElement | null>>>({});
  const closeDd = () => setDdOpen(null);
  const pick = (kind: DropKind, key: string) => {
    if (kind === 'categorie') setCategoryFilter(key);
    else setParam(kind === 'rekening' ? 'rekening' : 'periode', key || null);
    setDdOpen(null); // ResponsivePicker puts focus back on the chip
  };

  const noAccounts = accounts.data !== undefined && accounts.data.length === 0;
  const countText = count.data?.total ? String(count.data.total) : '';

  const chip = (kind: DropKind, text: string, set: boolean, lead?: React.ReactNode, desktopExtra?: string) => (
    <button
      ref={(el) => {
        chipRefs.current[kind] = el;
      }}
      type="button"
      className={'filter-chip tx-chip tx-dd' + (set ? ' tx-chip--set' : '')}
      aria-haspopup="dialog"
      aria-expanded={ddOpen === kind}
      aria-label={DROP_TITLE[kind] + ': ' + text + (desktopExtra ?? '')}
      onClick={() => setDdOpen((o) => (o === kind ? null : kind))}
    >
      {lead}
      {text}
      {desktopExtra && <span className="only-desktop">{desktopExtra}</span>}
      <Icon name="chevronDown" size={14} stroke={2.4} />
    </button>
  );
  const periodYear = periodKey === 'deze' || periodKey === 'vorige' ? ' ' + toDate(range!.from).getFullYear() : undefined;
  const catChip = categoryChip(categoryFilter?.param, uncat, cats.data, byId);

  const header = noAccounts ? (
    <div className="tx-head tx-head--empty">
      <div className="tx-title anim-fade">
        <h1>Transacties</h1>
        <Link className="avatar only-phone" to="/meer" aria-label="Profiel en meer" style={{ background: 'var(--c2)' }}>
          {me.user.initial}
        </Link>
      </div>
    </div>
  ) : (
    <div className="tx-head">
      <div className="tx-title anim-fade">
        <h1>Transacties</h1>
        <Link className="avatar only-phone" to="/meer" aria-label="Profiel en meer" style={{ background: 'var(--c2)' }}>
          {me.user.initial}
        </Link>
      </div>
      <div className="tx-search anim-in" style={delay(30)}>
        <Icon name="search" size={18} stroke={2.2} />
        <input
          type="search"
          className="tx-search-input"
          aria-label="Zoeken in transacties"
          placeholder="Zoek op naam, bedrag of mededeling"
          maxLength={100}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="tx-filters">
        <ScopeSwitch className="tx-scope anim-in" />
        <div className="tx-chips anim-in" style={delay(60)}>
          <button type="button" className="filter-chip tx-chip tx-chip--uncat" aria-pressed={uncat} onClick={() => (uncat ? setParam('filter', null) : setCategoryFilter(UNCAT_FILTER))}>
            Niet gecategoriseerd
            {countText && (
              <span className="tx-count" aria-label={countText + ' te categoriseren'}>
                {countText}
              </span>
            )}
          </button>
          {chip(
            'rekening',
            filterAccount ? filterAccount.name : 'Alle rekeningen',
            !!filterAccount,
            filterAccount && <i className="tx-dot" style={{ background: accColour(filterAccount.colour) }} aria-hidden="true" />,
          )}
          {chip('periode', range ? range.chip : 'Periode', !!range, undefined, periodYear)}
          {chip('categorie', catChip.text, uncat || category !== undefined, catChip.lead)}
          {filtersSet && (
            <button type="button" className="tx-clear" onClick={clearFilters}>
              Wis filters
            </button>
          )}
        </div>
      </div>
    </div>
  );

  let list;
  if (noAccounts) list = <Blank />;
  else if (first.error) list = <ErrorState message={first.error} onRetry={first.reload} />;
  else if (!first.data) list = <ListSkeleton />;
  else if (!items.length) {
    let title = 'Geen transacties';
    let note = 'Er zijn nog geen transacties voor deze rekeningen.';
    if (q) {
      title = 'Geen transacties gevonden';
      note = 'Niets voor “' + q + '” ' + (filtersSet ? 'met deze filters.' : 'in deze rekeningen.');
    } else if (filterAccount && !isCurrent(filterAccount)) {
      title = 'Geen transacties op ' + filterAccount.name;
      note = (filterAccount.type === 'savings' ? 'Een spaarrekening heeft een handmatig saldo.' : 'Een belegging heeft geen transacties.') + ' Overschrijvingen ernaar zie je op de rekening waar ze vertrekken.';
    } else if (uncat) {
      title = 'Niets meer te categoriseren';
      note = 'Alle transacties in deze lijst hebben een categorie.';
    } else if (range && !account && category === undefined) {
      note = 'Niets in ' + range.label.toLowerCase() + ' (' + range.sub + ').';
    } else if (filtersSet) {
      note = 'Niets dat past bij deze filters.';
    }
    list = (
      <EmptyState
        compact
        title={title}
        description={note}
        actions={
          filtersSet && (
            <button type="button" className="tx-clear tx-clear--empty" onClick={clearFilters}>
              Wis filters
            </button>
          )
        }
      />
    );
  } else {
    const base = desktop ? 60 : 90;
    list = (
      <>
        {days.map((d, i) => {
          const h = dayHeading(d.date, me.today);
          return (
            <section className="tx-day anim-in" style={delay(base + Math.min(i, 8) * 30)} key={d.date} aria-label={h.main + ' · ' + h.sub}>
              <h2 className="tx-day-head">
                {h.main} <span>· {h.sub}</span>
              </h2>
              <div className="tx-card">
                {d.items.map((t, j) => (
                  <TxRow key={t.id} t={t} acc={byId.get(t.accountId)} first={j === 0} desktop={desktop} pressed={selected?.id === t.id} icon={t.category && icons.get(t.category.id)} offer={offerOf(t)} onOpen={open} />
                ))}
              </div>
            </section>
          );
        })}
        {loadingMore && <SkeletonRows label="Oudere transacties laden" />}
        {next && !loadingMore && !first.loading && (
          <button type="button" className="tx-more" onClick={loadMore}>
            Oudere transacties laden
          </button>
        )}
      </>
    );
  }

  const detailProps = (t: Transaction) => ({ cats, rules: rules.data, suggestions: sugg.data, aiReady, onAsked: sugg.reload, newRule: justRule && justRule.txId === t.id ? justRule : null, onChange, onReload });

  let dropBody: React.ReactNode = null;
  if (ddOpen === 'rekening') dropBody = <Options items={accountOptions(inView)} value={account === undefined ? '' : String(account)} onPick={(k) => pick('rekening', k)} />;
  // A deep-link period (a month, quarter or year) is no option of the list: none is marked then.
  else if (ddOpen === 'periode') dropBody = <Options items={periodOptions(me.today)} value={range ? (periodParam ?? '') : ''} onPick={(k) => pick('periode', k)} />;
  else if (ddOpen === 'categorie') {
    // `geen`, `naar-gedeeld`, `naar-eigen` and `gespaard` come from Overzicht only: no option is marked for them.
    const value = categoryFilter ? categoryFilter.param : uncat ? UNCAT_FILTER : '';
    dropBody = <Options items={categoryOptions(cats.data || [], countText)} value={value} onPick={(k) => pick('categorie', k)} />;
  }

  return (
    <div className="page tx-page">
      {header}
      <div className="tx-body">
        <div className="tx-list-wrap">
          <div className="tx-list" aria-busy={first.loading && !!first.data}>
            {list}
            {categoryFilter?.param === 'gespaard' && !noAccounts && !first.error && first.data && (
              <p className="tx-note">
                <Icon name="info" size={15} stroke={2.2} />
                <span>{SAVED_NOTE}</span>
              </p>
            )}
          </div>
        </div>
        {!noAccounts && (
          <aside className="tx-panel only-desktop" aria-label="Transactie">
            {desktop && selected && (
              <div className="tx-panel-inner tx-panel-in" key={selected.id}>
                <Detail t={selected} acc={byId.get(selected.accountId)} mode="panel" {...detailProps(selected)} />
              </div>
            )}
          </aside>
        )}
      </div>
      {!desktop && sheetTx && (
        <Sheet onClose={() => setSheetId(null)} labelledBy="tx-sheet-title" className="tx-sheet" backdropClassName="tx-backdrop">
          <Detail key={sheetTx.id} t={sheetTx} acc={byId.get(sheetTx.accountId)} mode="sheet" onClose={() => setSheetId(null)} {...detailProps(sheetTx)} />
        </Sheet>
      )}
      <ResponsivePicker
        open={!!ddOpen}
        anchor={ddOpen ? (chipRefs.current[ddOpen] ?? null) : null}
        label={ddOpen ? DROP_TITLE[ddOpen] + ' kiezen' : ''}
        onClose={closeDd}
        sheetClassName="tx-sheet tx-ddsheet"
        popoverClassName="tx-pop"
      >
        {ddOpen && !desktop && <SheetHeader title={DROP_TITLE[ddOpen]} onClose={closeDd} />}
        {dropBody}
      </ResponsivePicker>
    </div>
  );
}

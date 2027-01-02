// The detail of a transaction, the same content in the phone bottom sheet and the desktop side panel:
// facts, where the category came from, the category field and its drawer (components/CategoryField, CategoryDrawer, 0.9.2-5),
// "apply to similar and create a rule", note, split (phase 0.4-3; each part's category opens the same drawer). Design:
// finance-mockup/js/screens/transacties.js (detail, sourceStrip, partsView, splitEditor); spec: analysis/screens/transacties.md;
// API: docs/api.md "Categorise a transaction".
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { AdvanceEditor } from '../components/AdvanceEditor';
import { CatIcon } from '../components/CatIcon';
import { CategoryDrawer } from '../components/CategoryDrawer';
import { CategoryField } from '../components/CategoryField';
import { Icon } from '../components/Icon';
import { LinkToReceivable, type LinkToReceivableProps } from '../components/LinkToReceivable';
import { ReceiptSheet } from '../components/ReceiptSheet';
import { FormError, OfflineHint, SheetHeader } from '../components/ui';
import { accColour, contributionLabel, isShared, manager } from '../lib/accounts';
import { api, ApiError, errorMessage } from '../lib/api';
import { catColours, CATEGORY_ARCHIVED, categoryLabel, offered, offerFor, plural, ruleLabel, skippedText, splitState, toParts, type SplitDraft } from '../lib/categories';
import { dateFull, dateShort, eur, isoDate } from '../lib/format';
import { rememberCategory } from '../lib/recentCategories';
import type { Account, AIState, Receivable, ReceiptView, Rule, SimilarPreview, Split, Suggestion, Transaction, TransferKind, TreeCategory } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import { useAsync } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { ContributorSheet } from './BijdragenBijdrager';

export interface CatView {
  name: string;
  bg: string;
  fg: string;
  uncat: boolean;
  transfer: boolean;
  split: boolean;
}

// A transfer without a kind (an older answer) counts as between own accounts.
const TRANSFER_LABEL: Record<TransferKind, string> = { saved: 'Gespaard', shared: 'Naar gedeelde rekening', internal: 'Tussen je eigen rekeningen' };
const TRANSFER_NOTE: Record<TransferKind, string> = {
  saved: 'Overschrijving naar je spaarrekening of belegging. Telt als gespaard, niet als uitgave.',
  shared: 'Overschrijving naar de gedeelde rekening. Telt niet als uitgave van je persoonlijke rekening in Alles.',
  internal: 'Je verplaatst eigen geld tussen twee van je rekeningen. Het telt niet mee in het totaal van Overzicht; per rekening zie je het wel.',
};

/** How a row shows its category: split, the pastel of its category, a transfer (named by kind), or "Niet gecategoriseerd". */
export function catView(t: Transaction): CatView {
  if (t.splits) return { name: 'Gesplitst · ' + t.splits.length + ' categorieën', bg: '', fg: '', uncat: false, transfer: t.transfer, split: true };
  if (t.category) return { name: t.category.name, ...catColours(t.category.colour), uncat: false, transfer: t.transfer, split: false };
  if (t.transfer) return { name: TRANSFER_LABEL[t.transferKind ?? 'internal'], bg: '', fg: '', uncat: false, transfer: true, split: false };
  return { name: 'Niet gecategoriseerd', bg: '', fg: '', uncat: true, transfer: false, split: false };
}

/** Expense in red, income and transfers in text colour, pending muted (analysis/screens/transacties.md). */
export function amountClass(t: Transaction): string {
  if (t.status === 'pending') return 'muted';
  return t.amount < 0 && !t.transfer ? 'neg' : '';
}

const initialOf = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();

/** The mockup's split avatar: the part pastels as diagonal bands, in proportion to the amounts. */
function splitBg(parts: Split[]): string {
  const total = parts.reduce((s, p) => s + Math.abs(p.amount), 0) || 1;
  let run = 0;
  const stops = parts.map((p) => {
    const a = (run / total) * 100;
    run += Math.abs(p.amount);
    return catColours(p.category.colour).bg + ' ' + a.toFixed(1) + '% ' + ((run / total) * 100).toFixed(1) + '%';
  });
  return 'linear-gradient(135deg, ' + stops.join(', ') + ')';
}

export function Avatar({ t, large }: { t: Transaction; large?: boolean }) {
  const cv = catView(t);
  const cls = 'tx-av' + (large ? ' tx-av--lg' : '');
  if (t.splits) {
    return (
      <span className={cls} style={{ background: splitBg(t.splits), color: 'var(--onPastel)' }} aria-hidden="true">
        {initialOf(t.counterparty)}
      </span>
    );
  }
  if (cv.transfer && !t.category) {
    return (
      <span className={cls + ' tx-av--tr'} aria-hidden="true">
        <Icon name="transfer" size={18} stroke={2.2} />
      </span>
    );
  }
  if (cv.uncat) {
    return (
      <span className={cls + ' tx-av--uncat'} aria-hidden="true">
        ?
      </span>
    );
  }
  return (
    <span className={cls} style={{ background: cv.bg, color: cv.fg }} aria-hidden="true">
      {initialOf(t.counterparty)}
    </span>
  );
}

/** Persoonlijk / Gedeeld label with the account's own colour as a dot (decision 3 Nov 2026). */
export function AccLabel({ acc }: { acc: Account | undefined }) {
  const shared = acc ? isShared(acc) : false;
  return (
    <span className={'acc-label acc-label--' + (shared ? 'ged' : 'pers') + ' tx-acc'}>
      <i style={{ background: accColour(acc?.colour) }} aria-hidden="true" />
      {shared ? 'Gedeeld' : 'Persoonlijk'}
    </span>
  );
}

// ---------- Pieces ----------

const OFFLINE_TOAST = 'Je bent offline · wijzigen kan weer zodra je verbinding hebt';
const PENDING_SPLIT = 'Splitsen kan pas als de bank de transactie boekt.';
const PENDING_ADVANCE = 'Een voorschot kan pas als de bank de transactie boekt.';
const SPLIT_ADVANCE = 'Maak eerst de splitsing ongedaan.';
const PENDING_REPAY = 'Een terugbetaling kan pas als de bank de transactie boekt.';
const MAX_PARTS = 10;


/** The button of a split part: its category (emoji tile and "Wonen › Energie", or "Kies een categorie"); it opens the category drawer, which returns focus to it. */
function PartCategory(p: {
  n: number;
  value: number | null;
  tree: TreeCategory[] | undefined;
  byId: ReadonlyMap<number, TreeCategory>;
  /** The transaction's signed amount: it decides the kind the drawer opens on. */
  amount: number;
  dataKey: string;
  open: boolean;
  onToggle: () => void;
  onPick: (id: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const c = p.value !== null ? p.byId.get(p.value) : undefined;
  const text = c ? categoryLabel(c, p.byId) : 'Kies een categorie';
  return (
    <>
      <button ref={ref} type="button" className="tx-part-cat" data-key={p.dataKey} aria-haspopup="dialog" aria-expanded={p.open} aria-label={'Categorie van deel ' + p.n + ': ' + text} onClick={p.onToggle}>
        {c ? <CatIcon icon={c.icon} colour={c.colour} /> : <i className="tx-part-dot--empty" aria-hidden="true" />}
        <span className="tx-part-text">{text}</span>
        <Icon name="chevronDown" size={16} stroke={2.4} />
      </button>
      <CategoryDrawer open={p.open} onClose={p.onClose} anchor={ref} title={'Categorie van deel ' + p.n} tree={p.tree} amount={p.amount} value={p.value} onPick={p.onPick} />
    </>
  );
}

/** "Ook 14 andere transacties van X krijgen deze categorie." or, with none, "Nieuwe transacties van X …". */
export function similarText(p: SimilarPreview, acc: Account | undefined): string {
  const main =
    p.count > 0
      ? 'Ook ' + plural(p.count, 'andere transactie', 'andere transacties') + ' van ' + p.counterparty + (p.count === 1 ? ' krijgt' : ' krijgen') + ' deze categorie.'
      : 'Nieuwe transacties van ' + p.counterparty + ' krijgen deze categorie.';
  return main + (p.scope === 'account' ? ' De regel geldt voor alle leden van de ' + (acc?.name ?? 'rekening') + '.' : '');
}

const fmtIn = (cents: number) => (Math.abs(cents) / 100).toFixed(2).replace('.', ',');

/** "Anna", "Anna en Bram", "Anna, Bram en Chris". */
const nameList = (names: string[]) => (names.length > 1 ? names.slice(0, -1).join(', ') + ' en ' + names[names.length - 1] : (names[0] ?? ''));

type Part = SplitDraft & { k: number };

export interface JustRule {
  id: number;
  name: string;
}

interface DetailProps {
  t: Transaction;
  acc: Account | undefined;
  mode: 'sheet' | 'panel';
  onClose?: () => void;
  cats: AsyncState<TreeCategory[]>;
  rules: Rule[] | undefined;
  /** GET /api/suggestions, fetched once by the page: the "Voorstel" pill of an uncategorised row. Absent while loading and after a failure: no pill. */
  suggestions?: Suggestion[];
  /** The home-ai add-on is on and ready (1.4.3): a row without an AI offer says what AI did and has "Vraag AI". */
  aiReady?: boolean;
  /** AI answered: load the suggestions again. */
  onAsked?: () => void;
  /** The rule just made from this row with "apply to similar" (the mockup's "Via nieuwe regel"). */
  newRule: JustRule | null;
  /** The server's answer for this row; `rule` set: after "apply to similar", `null`: the category changed. */
  onChange: (t: Transaction, rule?: JustRule | null) => void;
  /** After a write that can change other rows too (a new advance can link a payment that was already booked): load the list again, keeping this row's answer. */
  onReload?: (id: number) => void;
}

// ---------- Detail ----------

export function Detail({ t, acc, mode, onClose, cats, rules, suggestions, aiReady, onAsked, newRule, onChange, onReload }: DetailProps) {
  const { me, toast, online, featureOn } = useApp();
  const sheet = mode === 'sheet';
  const pending = t.status === 'pending';
  const ro = acc?.permission === 'read';
  const cv = catView(t);
  const tree = cats.data;
  const byId = useMemo(() => new Map((tree ?? []).map((c) => [c.id, c])), [tree]);
  // The live categories (the pickers' set), as the list row has them: an offer needs one, and a live subcategory's top is in it for the path.
  const live = useMemo(() => new Map(offered(tree ?? []).map((c) => [c.id, c])), [tree]);

  // An uncategorised row: what GET /api/suggestions offers for its counterparty, said in a line with one button (no pill, no drawer chip for it).
  const open = !ro && !t.category && !t.splits && !t.transfer;
  const listed = open ? offerFor(suggestions, t.counterparty, t.amount) : null;
  /** The category AI chose when asked in this detail: it takes the place of Saldo's own suggestion here, and only here. */
  const [chosen, setChosen] = useState<number | null>(null);
  const offer: Pick<Suggestion, 'source' | 'categoryId'> | null = open && chosen !== null && chosen !== listed?.categoryId ? { source: 'ai', categoryId: chosen } : listed;
  const offerCat = offer ? live.get(offer.categoryId) : undefined;
  // What AI did for the row, once everything that decides whether there is an AI offer has loaded. A failed read shows nothing.
  const askable = !!aiReady && open && !!suggestions && !!tree && offer?.source !== 'ai';
  const ai = useAsync<AIState | null>(
    async (signal) => {
      if (!askable) return null;
      const st = await api.aiState(t.id, signal);
      // The page has its suggestions from before the step that asks after a sync: an answer to a row without any may be newer.
      if (st.state === 'answer' && !offer) onAsked?.();
      return st;
    },
    [t.id, askable],
  );
  const [asking, setAsking] = useState(false);

  const [note, setNote] = useState(t.note ?? '');
  const [rule, setRule] = useState(false);
  /** The sheet that makes this incoming payment the contribution of someone without Saldo (a name field only). */
  const [addContributor, setAddContributor] = useState(false);
  /** Which action runs, for its own `aria-busy`. */
  const [busy, setBusy] = useState<string | null>(null);
  const [requesting, guard] = useMutationGuard();
  /** The last request went through: the FB-03 "saved" state, until the next edit. */
  const [saved, setSaved] = useState(false);
  const [parts, setParts] = useState<Part[] | null>(null);
  /** The `k` of the split part whose picker is open. */
  const [pickPart, setPickPart] = useState<number | null>(null);
  /** The "Geld voorgeschoten" editor is open. */
  const [advance, setAdvance] = useState(false);
  /** The "Koppel aan vordering" sheet is open. */
  const [linking, setLinking] = useState(false);
  /** The till receipt sheet is open; `initial` is the view an upload just answered (else the sheet loads it). */
  const [receipt, setReceipt] = useState<{ initial?: ReceiptView } | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const receiptFile = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string | null>(null);

  // Keyboard focus follows the view: into the split editor, back to the button that opened it, …
  // A layout effect, so focus moves in the same commit that swaps the view: with useEffect it ran after paint,
  // leaving a moment where the removed button's focus had fallen back to <body>.
  useLayoutEffect(() => {
    const k = focusKey.current;
    if (!k) return;
    focusKey.current = null;
    rootRef.current?.querySelector<HTMLElement>('[data-key="' + k + '"]')?.focus();
  });

  const showRule = !ro && !t.splits && !(t.transfer && !t.category) && t.counterparty.trim() !== '';
  const catId = t.category?.id;
  const preview = useAsync<SimilarPreview | null>((signal) => (showRule && catId !== undefined ? api.similarPreview(t.id, signal) : Promise.resolve(null)), [t.id, catId, showRule]);

  /** One request at a time: a second press while one runs is ignored; failures toast the server's message. */
  const run = (key: string, work: () => Promise<void>) =>
    guard(async () => {
      if (!online) {
        toast(OFFLINE_TOAST);
        return;
      }
      setBusy(key);
      try {
        await work();
        setSaved(true);
      } catch (e) {
        toast(errorMessage(e));
        // The category was archived meanwhile (by someone else): the picker's tree is stale.
        if (e instanceof ApiError && e.message === CATEGORY_ARCHIVED) cats.reload();
      } finally {
        setBusy(null);
      }
    });
  const off = !online || busy !== null;

  /** `said`: a toast after the save went through (the offer's button). */
  const pick = (id: number | null, said?: string) => {
    if (id === null || (id === catId && t.categoryOrigin === 'manual')) return;
    void run('pick', async () => {
      const n = await api.updateTransaction(t.id, { categoryId: id });
      if (said) focusKey.current = 'cat'; // the pressed "Gebruik voorstel" is gone now: the category field takes the focus
      onChange(n, null);
      if (said) toast(said);
    });
  };

  /** Asks AI about this row now. Its own busy state, not `run`: an answer can take 45 s and the rest of the detail stays usable meanwhile. */
  const ask = async () => {
    if (!online) return toast(OFFLINE_TOAST);
    if (asking || busy) return;
    setAsking(true);
    try {
      const st = await api.askAI(t.id);
      if (st.categoryId !== null && st.categoryId !== listed?.categoryId && live.has(st.categoryId)) {
        setChosen(st.categoryId);
        // "Vraag AI" makes way for the offer: its focus goes along, a user who went elsewhere meanwhile stays there.
        if ((document.activeElement as HTMLElement | null)?.dataset.key === 'ask-ai') focusKey.current = 'use-offer';
      } else ai.setData(st);
      onAsked?.(); // for the list of transactions
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      setAsking(false);
    }
  };

  const confirm = () =>
    void run('confirm', async () => {
      const n = await api.updateTransaction(t.id, { categoryId: catId! });
      onChange(n, null);
      toast('Suggestie bevestigd · ' + categoryLabel(n.category ?? t.category!, byId));
    });

  const save = () => {
    const clean = note.replace(/\s+/g, ' ').trim();
    const withRule = rule && showRule && catId !== undefined;
    void run('save', async () => {
      let text = 'Opgeslagen';
      if (clean !== (t.note ?? '')) {
        const n = await api.updateTransaction(t.id, { note: clean });
        setNote(n.note ?? '');
        onChange(n);
      }
      if (withRule) {
        const r = await api.applySimilar(t.id);
        const skipped = skippedText(r.skipped);
        text = (r.ruleCreated ? 'Regel gemaakt' : 'Regel bijgewerkt') + ' · ' + r.updated + ' andere bijgewerkt' + (skipped ? ' · ' + skipped : '');
        setRule(false);
        onChange(r.transaction, { id: r.rule.id, name: ruleLabel(r.rule) });
      }
      toast(text);
      if (sheet) onClose?.();
    });
  };

  // ---------- Split ----------

  const draft = (categoryId: number | null, input: string): Part => ({ categoryId, input, k: nextKey.current++ });

  const startSplit = () => {
    if (pending) return toast(PENDING_SPLIT);
    if (!online) return toast(OFFLINE_TOAST);
    if (!tree || busy) return;
    setParts(t.splits ? t.splits.map((p) => draft(p.category.id, fmtIn(p.amount))) : [draft(catId ?? null, ''), draft(null, '')]);
    focusKey.current = 'pc0';
  };
  const closeSplit = () => {
    setParts(null);
    setPickPart(null);
    focusKey.current = 'split';
  };
  const setPart = (i: number, patch: Partial<SplitDraft>) => setParts((ps) => ps && ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  // ---------- Geld voorgeschoten (1.1) ----------

  // An outgoing booked row of a current account the viewer edits can be the anchor of an advance; a transfer between own accounts cannot.
  const vorderingen = featureOn('vorderingen'); // off: nothing here creates a receivable, and no link leads to its page
  const canAdvance = vorderingen && acc !== undefined && acc.type === 'current' && acc.permission === 'edit' && t.amount < 0 && !t.transfer && !t.receivable;
  const advanceHint = pending ? PENDING_ADVANCE : t.splits ? SPLIT_ADVANCE : null;
  const startAdvance = () => {
    if (advanceHint) return toast(advanceHint);
    if (!online) return toast(OFFLINE_TOAST);
    if (busy) return;
    setAdvance(true);
  };
  /** The server's answer after a save: the row follows at once, and the list loads again (a payment that was booked earlier can be linked now). */
  const advanced = (r: Receivable) => {
    setAdvance(false);
    focusKey.current = 'advance-link'; // the opening button is gone: the note's link takes the focus
    onChange({ ...t, receivable: { owed: r.owed, ownExpense: r.ownExpense, outstanding: r.outstanding } });
    onReload?.(t.id);
    toast('Voorschot opgeslagen');
  };

  // ---------- Koppel aan vordering (1.1) ----------

  // An incoming booked row of a current account the viewer edits can repay shares of that account, as far as it is not linked yet.
  // The server refuses a split row, a transfer between own accounts and a contribution, so those get no button.
  const linkedCents = t.repayment?.linked ?? 0;
  const toLink = t.amount - linkedCents;
  const canLink = vorderingen && acc !== undefined && acc.type === 'current' && acc.permission === 'edit' && t.amount > 0 && !t.transfer && !t.splits && !t.contribution && !t.receivable && toLink > 0;
  const linkHint = pending ? PENDING_REPAY : null;
  const startLink = () => {
    if (linkHint) return toast(linkHint);
    if (!online) return toast(OFFLINE_TOAST);
    if (busy) return;
    setLinking(true);
  };
  /** The server linked cents of this row: the note of the repayment follows at once (what was linked before plus these cents), and the list loads again (the shares changed, so did other rows). */
  const linked: LinkToReceivableProps['onLinked'] = ({ share, amount }) => {
    setLinking(false);
    if (amount >= toLink) focusKey.current = 'note'; // the whole payment is linked: the button is gone, the note field takes the focus
    onChange({ ...t, repayment: { linked: linkedCents + amount, people: [...new Set([...(t.repayment?.people ?? []), share.person.name])] } });
    onReload?.(t.id);
    toast('Gekoppeld');
  };

  // ---------- Kassabon (1.2) ----------

  // A booked outgoing row the viewer edits can get a till receipt (an advance already splits the amount its own way: the server refuses it).
  // Whoever can see the row can read its receipt, so "Kassabon bekijken" is no editor's button.
  const canReceipt = !ro && !pending && t.amount < 0 && !t.receivable && !t.hasReceipt;
  const pickReceipt = () => {
    if (!online) return toast(OFFLINE_TOAST);
    if (busy) return;
    setReceiptError(null);
    receiptFile.current?.click();
  };
  const sendReceipt = async (file: File) => {
    setReceiptError(null);
    setBusy('receipt');
    try {
      const initial = await api.uploadReceipt(t.id, file);
      onChange({ ...t, hasReceipt: true });
      setReceipt({ initial });
    } catch (e) {
      setReceiptError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  if (parts && !ro) {
    const st = splitState(t.amount, parts);
    const restCls = st.rest === 0 ? 'ok' : st.rest < 0 ? 'neg' : 'open';
    const saveSplit = () => {
      if (!st.ok) return toast(st.hint || 'Verdeel eerst het hele bedrag.');
      void run('split', async () => {
        const n = await api.splitTransaction(t.id, toParts(t.amount, parts));
        onChange(n, null);
        setParts(null);
        setPickPart(null);
        focusKey.current = 'split';
        toast('Gesplitst over ' + parts.length + ' categorieën');
      });
    };
    const unsplit = () =>
      void run('unsplit', async () => {
        const n = await api.unsplitTransaction(t.id);
        onChange(n, null);
        setParts(null);
        setPickPart(null);
        focusKey.current = 'split';
        toast('Splitsing ongedaan gemaakt');
      });
    return (
      <div className={'tx-detail tx-split tx-detail--' + mode} ref={rootRef}>
        <SheetHeader
          id={sheet ? 'tx-sheet-title' : undefined}
          title="Splitsen"
          description={
            <span className="tx-row-sub">
              <span className="tx-row-sub-text">{t.counterparty}</span>
            </span>
          }
          aside={<span className={'mono tx-split-total ' + amountClass(t)}>{eur(t.amount, true)}</span>}
          lead={
            <button type="button" className="sheet-close sheet-back" data-key="back" aria-label="Terug naar de transactie" onClick={closeSplit}>
              <Icon name="back" size={20} stroke={2.4} />
            </button>
          }
        />
        <p className="tx-help">Verdeel het bedrag over twee of meer categorieën. Elk deel telt mee in zijn eigen categorie.</p>
        <div className="tx-parts" role="group" aria-label="Delen">
          {parts.map((p, i) => {
            const pid = 'tx-part-' + mode + '-' + i;
            return (
              <div className="tx-part" key={p.k}>
                <PartCategory
                  n={i + 1}
                  value={p.categoryId}
                  tree={tree}
                  byId={byId}
                  amount={t.amount}
                  dataKey={'pc' + i}
                  open={pickPart === p.k}
                  onToggle={() => setPickPart(pickPart === p.k ? null : p.k)}
                  onPick={(id) => setPart(i, { categoryId: id })}
                  onClose={() => setPickPart(null)}
                />
                <div className="tx-money">
                  <span aria-hidden="true">€</span>
                  <label className="visually-hidden" htmlFor={pid + '-a'}>
                    {'Bedrag van deel ' + (i + 1)}
                  </label>
                  <input
                    className="input tx-money-input"
                    id={pid + '-a'}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0,00"
                    maxLength={16}
                    value={p.input}
                    onChange={(e) => setPart(i, { input: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  className="tx-part-del"
                  data-key={'pd' + i}
                  aria-label={'Deel ' + (i + 1) + ' verwijderen'}
                  disabled={parts.length <= 2}
                  onClick={() => {
                    setParts(parts.filter((_, j) => j !== i));
                    focusKey.current = 'add';
                  }}
                >
                  <Icon name="trash" size={18} stroke={2} />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="tx-add"
          data-key="add"
          disabled={parts.length >= MAX_PARTS}
          onClick={() => {
            setParts([...parts, draft(null, '')]);
            focusKey.current = 'pc' + parts.length;
          }}
        >
          <Icon name="plus" size={16} stroke={2.6} />
          Deel toevoegen
        </button>
        <div className="tx-rest-wrap" aria-live="polite">
          <div className={'tx-rest tx-rest--' + restCls}>
            {st.rest === 0 && <Icon name="check" size={16} stroke={2.6} />}
            <span>{st.rest < 0 ? 'Te veel verdeeld' : 'Nog te verdelen'}</span>
            <span className="mono">{eur(Math.abs(st.rest))}</span>
          </div>
          {st.hint && <p className="tx-help">{st.hint}</p>}
        </div>
        <OfflineHint action="Opslaan" />
        {t.splits && (
          <button type="button" className="tx-linkbtn" data-key="unsplit" aria-disabled={off || undefined} aria-busy={busy === 'unsplit' || undefined} onClick={unsplit}>
            Splitsing ongedaan maken
          </button>
        )}
        {/* Last: the shadow of the stuck bar paints over any later sibling that is not positioned (Transacties.css, .tx-bar). */}
        <div className="tx-btns tx-bar">
          <button type="button" className="tx-btn tx-btn--ghost" data-key="cancel" onClick={closeSplit}>
            Annuleren
          </button>
          <button
            type="button"
            className="tx-btn tx-btn--primary"
            data-key="ssave"
            aria-disabled={!st.ok || off}
            aria-busy={busy === 'split' || undefined}
            onClick={saveSplit}
          >
            Opslaan
          </button>
        </div>
      </div>
    );
  }

  // ---------- Detail view ----------

  const strip = (cls: string, icon: ReactNode, title: string, sub: string, end?: ReactNode) => (
    <div className={'tx-src' + cls}>
      {icon}
      <span className="tx-src-text">
        <strong>{title}</strong>
        <span>{sub}</span>
      </span>
      {end}
    </div>
  );
  const ruleLink = (id: number, text: string) => (
    <Link className="tx-src-link" to={'/categorieen?tab=regels&regel=' + id}>
      {text}
    </Link>
  );
  let source: ReactNode = null;
  if (t.category && !t.splits) {
    const tag = <Icon name="tag" size={18} stroke={2.2} />;
    if (newRule && !ro) source = strip('', tag, 'Via nieuwe regel ‘' + newRule.name + '’', 'Net gemaakt · staat bij je regels', ruleLink(newRule.id, 'Regel bekijken'));
    else if (t.categoryOrigin === 'rule') {
      const r = t.ruleId !== null ? rules?.find((x) => x.id === t.ruleId) : undefined;
      source = strip('', tag, r ? 'Via regel ‘' + ruleLabel(r) + '’' : 'Via een regel', 'Geldt ook voor nieuwe transacties', !ro && t.ruleId !== null ? ruleLink(t.ruleId, 'Regel aanpassen') : null);
    } else if (t.categoryOrigin === 'suggestion') {
      source = strip(
        ' tx-src--sugg',
        <Icon name="spark" size={18} stroke={2} />,
        'Suggestie',
        'Saldo leerde dit uit je eerdere keuzes',
        !ro && (
          <button type="button" className="tx-src-btn" data-key="confirm" aria-disabled={off || undefined} aria-busy={busy === 'confirm' || undefined} onClick={confirm}>
            Bevestigen
          </button>
        ),
      );
    } else if (t.categoryOrigin === 'import') {
      source = strip('', <Icon name="upload" size={18} stroke={2.2} />, 'Uit je importbestand', 'Regels en suggesties overschrijven dit niet');
    } else if (t.categoryOrigin === 'manual') {
      source = strip(' tx-src--manual', <Icon name="check" size={18} stroke={2.4} />, 'Zelf gekozen', 'Regels en suggesties overschrijven dit niet');
    }
  }

  const transferNote = t.transfer && (
    <div className="tx-note tx-note--transfer">
      <Icon name="transfer" size={18} stroke={2.2} />
      <span>{TRANSFER_NOTE[t.transferKind ?? 'internal']}</span>
    </div>
  );
  const contributionNote = t.contribution && (
    <div className="tx-note tx-note--contrib">
      <Icon name="people" size={18} stroke={2.2} />
      <span>{contributionLabel(t.contribution)}</span>
    </div>
  );
  // The anchor of an advance and a payment that repays one (1.1): both stay what the bank booked, the figures come from the receivable.
  const advanceStrip =
    t.receivable &&
    strip(
      '',
      <Icon name="people" size={18} stroke={2.2} />,
      eur(t.receivable.owed) + ' voorgeschoten',
      (t.receivable.outstanding > 0 ? eur(t.receivable.outstanding) + ' open' : 'niets meer open') + ' · jouw deel ' + eur(t.receivable.ownExpense),
      vorderingen && (
        <Link className="tx-src-link" data-key="advance-link" to={'/vorderingen?uitgave=' + t.id}>
          Bekijk in Vorderingen
        </Link>
      ),
    );
  const repaymentNote = t.repayment && (
    <div className="tx-note tx-note--repay">
      <Icon name="coins" size={18} stroke={2.2} />
      <span>
        {'Terugbetaling' + (t.repayment.people.length ? ' van ' + nameList(t.repayment.people) : '') + ' · ' + eur(t.repayment.linked) + ' · telt niet als inkomen'}
        {t.repayment.linked < t.amount && ' · ' + eur(t.amount - t.repayment.linked) + ' blijft inkomen'}
      </span>
    </div>
  );
  // An incoming payment on a shared account you may edit, from a sender nobody declared yet. A payment from one of your own accounts is a transfer, not a contribution.
  const canClaim = acc !== undefined && isShared(acc) && acc.permission === 'edit' && t.amount > 0 && !t.transfer && !t.contribution;
  const claim = () =>
    void run('contribution', async () => {
      await api.addContributionSender(acc!.id, { transactionId: t.id });
      // The sender is yours now, so this row is yours; other rows of it follow when the list loads again.
      onChange({ ...t, contribution: { name: me.user.name, me: true } });
      toast('Opgeslagen: deze afzender telt voortaan als jouw bijdrage');
    });
  // The viewer's own setting, so read-only members have it too.
  const hasMark = t.transferOverride != null;
  const mark = (value: boolean | null) => () =>
    void run('transfer', async () => {
      onChange(await api.setTransfer(t.id, value));
      if (value === null) focusKey.current = 'transfer'; // the pressed "Terug naar automatisch" is gone now
      toast(value === null ? 'Weer automatisch' : value ? 'Telt niet meer mee in Overzicht' : 'Telt weer mee');
    });
  const transferMark = (
    <div className="tx-tr-marks">
      <button type="button" className="tx-toggle" data-key="transfer" aria-disabled={off || undefined} aria-busy={busy === 'transfer' || undefined} onClick={mark(!t.transfer)}>
        {t.transfer ? 'Wel meetellen' : 'Niet meetellen in Overzicht'}
      </button>
      {hasMark && (
        <button type="button" className="tx-toggle tx-toggle--auto" data-key="transfer-auto" aria-disabled={off || undefined} aria-busy={busy === 'transfer' || undefined} onClick={mark(null)}>
          Terug naar automatisch
        </button>
      )}
    </div>
  );

  let edit: ReactNode = null;
  /** "Splitsen" (or "Splitsing aanpassen"): it sits in the list of actions under the category, not in its block. */
  let splitBtn: ReactNode = null;
  if (t.splits) {
    edit = (
      <div className="tx-partsview">
        <span className="tx-picker-label">Verdeling</span>
        <div className="tx-splitbar" aria-hidden="true">
          {t.splits.map((p, i) => (
            <span key={i} style={{ flex: Math.abs(p.amount), background: catColours(p.category.colour).bg }} />
          ))}
        </div>
        <ul className="tx-partlist">
          {t.splits.map((p, i) => (
            <li key={i}>
              <i className="tx-dot" style={{ background: catColours(p.category.colour).bg }} aria-hidden="true" />
              <span className="tx-part-name">{categoryLabel(p.category, byId)}</span>
              <span className={'mono ' + (p.amount < 0 && !pending ? 'neg' : '')}>{eur(p.amount, true)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
    if (!ro) {
      splitBtn = (
        <button type="button" className="tx-action tx-action--wide" data-key="split" aria-disabled={off || undefined} onClick={startSplit}>
          <Icon name="split" size={18} stroke={2.2} />
          Splitsing aanpassen
        </button>
      );
    }
  } else if (!ro && !(t.transfer && !t.category)) {
    const offerPath = offerCat ? categoryLabel(offerCat, live) : '';
    const offerId = 'tx-offer-' + mode;

    const st = askable ? ai.data : null;
    const when = st?.askedAt ? ' (' + dateShort(isoDate(st.askedAt)) + ').' : '.';
    let aiLine = '';
    if (st?.state === 'unasked') aiLine = offerCat ? '' : 'AI heeft dit nog niet bekeken.';
    else if (st?.state === 'none') aiLine = 'AI vond geen voorstel' + when;
    else if (st && st.categoryId === offer?.categoryId) aiLine = 'AI stelt hetzelfde voor' + when;
    else if (st) {
      const c = live.get(st.categoryId!);
      aiLine = (c ? 'AI stelde ' + categoryLabel(c, live) + ' voor' : 'AI deed al een voorstel') + when;
    }
    const askLabel = asking ? 'AI denkt na…' : st?.state === 'unasked' ? 'Vraag AI' : 'Vraag AI opnieuw';
    // In the line of an offer it is a short button beside "Gebruik voorstel"; on its own it says what it does.
    const askBtn = st && (
      <button
        type="button"
        className="tx-offer-btn"
        data-key="ask-ai"
        aria-label={offerCat ? askLabel : undefined}
        title={offerCat ? askLabel : undefined}
        aria-disabled={off || asking || undefined}
        aria-busy={asking || undefined}
        onClick={() => void ask()}
      >
        {offerCat ? (
          <>
            <span className={asking ? 'spin' : undefined}>
              <Icon name="sync" size={16} stroke={2.2} />
            </span>
            AI
          </>
        ) : (
          askLabel
        )}
      </button>
    );

    let desc: ReactNode = null;
    let skipped = '';
    if (catId === undefined) desc = 'Kies eerst een categorie.';
    else if (preview.loading) desc = <span className="tx-skel tx-skel--line" role="status" aria-label="Laden" />;
    else if (preview.error) desc = preview.error;
    else if (preview.data) {
      desc = similarText(preview.data, acc);
      skipped = skippedText(preview.data.skipped);
    }
    const descId = 'tx-rule-desc-' + mode;
    const splitHint = 'tx-split-hint-' + mode;
    edit = (
      <div className="tx-picker">
        <span className="tx-picker-label" aria-hidden="true">
          Categorie
        </span>
        {offer && offerCat && (
          <div className={'tx-offer' + (askBtn ? ' tx-offer--ask' : '')}>
            <span className="tx-offer-text" id={offerId}>
              {(offer.source === 'ai' ? 'Voorstel van AI: ' : 'Voorstel: ') + offerPath}
            </span>
            <span className="tx-offer-btns">
              {askBtn}
              <button
                type="button"
                className="tx-offer-btn"
                data-key="use-offer"
                aria-describedby={offerId}
                aria-disabled={off || undefined}
                aria-busy={busy === 'pick' || undefined}
                onClick={() => {
                  pick(offerCat.id, 'Suggestie bevestigd · ' + offerPath);
                  if (!off) rememberCategory(me.user.id, offerCat.id); // the drawer's recents, as a pick there does
                }}
              >
                Gebruik voorstel
              </button>
            </span>
          </div>
        )}
        {st && (!offerCat || aiLine) && (
          <div className="tx-ask">
            <span role="status">{aiLine}</span>
            {!offerCat && askBtn}
          </div>
        )}
        <CategoryField
          key={t.id}
          tree={tree}
          error={cats.error}
          onRetry={cats.reload}
          amount={t.amount}
          value={catId}
          onPick={pick}
          disabled={off}
          busy={busy === 'pick'}
          suggestions={t.category && t.categoryOrigin === 'suggestion' ? [t.category.id] : []}
          dataKey="cat"
        />
        {showRule && preview.data?.counterparty !== '' && (
          <label className="tx-rule">
            <input
              type="checkbox"
              data-key="rule"
              checked={rule}
              disabled={catId === undefined || !online}
              aria-labelledby={descId + '-title'}
              aria-describedby={descId + (skipped ? ' ' + descId + '-skip' : '')}
              onChange={(e) => setRule(e.target.checked)}
            />
            <span>
              <strong id={descId + '-title'}>Toepassen op vergelijkbare en regel maken</strong>
              <br />
              <span className="muted" id={descId}>
                {desc}
              </span>
              {skipped && (
                <>
                  <br />
                  <span className="muted" id={descId + '-skip'}>
                    {skipped + ' · die blijven staan.'}
                  </span>
                </>
              )}
            </span>
          </label>
        )}
      </div>
    );
    // An advance or a repayment cannot be split (the server refuses it): no button there.
    if (!t.receivable && !t.repayment) {
      splitBtn = (
        <div className="tx-advance">
          <button
            type="button"
            className="tx-action tx-action--wide"
            data-key="split"
            aria-disabled={pending || off || !tree || undefined}
            aria-describedby={pending ? splitHint : undefined}
            onClick={startSplit}
          >
            <Icon name="split" size={18} stroke={2.2} />
            Splitsen
          </button>
          {pending && (
            <p className="tx-help" id={splitHint}>
              {PENDING_SPLIT}
            </p>
          )}
        </div>
      );
    }
  }

  const mgr = acc ? manager(acc) : undefined;
  const noteId = 'tx-note-' + mode;
  const shared = acc ? isShared(acc) : false;
  // The FB-03 status strip (no autosave): fed by the request guard and the unsaved note or rule.
  const saveStatus = !online
    ? (['offline', 'Offline'] as const)
    : requesting
      ? (['saving', 'Opslaan…'] as const)
      : note !== (t.note ?? '') || rule
        ? (['editing', 'Niet opgeslagen'] as const)
        : saved
          ? (['saved', 'Opgeslagen'] as const)
          : null;
  return (
    <div className={'tx-detail tx-detail--' + mode} ref={rootRef}>
      <SheetHeader
        id={sheet ? 'tx-sheet-title' : undefined}
        title={t.counterparty}
        description={
          <span className="tx-row-sub">
            <AccLabel acc={acc} />
            <span className="tx-row-sub-text">{acc?.name}</span>
          </span>
        }
        lead={<Avatar t={t} large />}
        onClose={sheet ? onClose : undefined}
      />
      <div className="tx-detail-amount">
        <span className={'mono ' + amountClass(t)}>{eur(t.amount, true)}</span>
        <span className="tx-status">{pending ? 'In behandeling' : 'Geboekt'}</span>
      </div>
      <dl className="tx-dl">
        <dt>Datum</dt>
        <dd>{dateFull(t.bookingDate)}</dd>
        <dt>Mededeling</dt>
        <dd>{t.communication || '–'}</dd>
        <dt>Categorie</dt>
        <dd className="tx-dl-strong">{t.category && !t.splits ? categoryLabel(t.category, byId) : cv.name}</dd>
        {ro && t.note && (
          <>
            <dt>Notitie</dt>
            <dd>{t.note}</dd>
          </>
        )}
      </dl>
      {pending && <p className="tx-note tx-note--muted">Nog in behandeling. Telt mee in de totalen zodra de bank ze boekt.</p>}
      {source}
      {ro && (
        <div className="tx-ro">
          <span className="chip chip--readonly">
            <Icon name="lock" size={14} stroke={2.2} />
            Alleen lezen
          </span>
          <p>
            {(mgr && !mgr.me ? mgr.name : 'De beheerder') + ' gaf je leesrechten op de ' + (acc?.name ?? 'rekening') + '. Categorie, splitsing en notitie kan je hier niet wijzigen.'}
          </p>
        </div>
      )}
      {transferNote}
      {contributionNote}
      {advanceStrip}
      {repaymentNote}
      {canClaim && (
        <div className="tx-claim" role="group" aria-labelledby={'tx-claim-' + mode}>
          <span className="tx-claim-label" id={'tx-claim-' + mode}>
            Dit is de bijdrage van …
          </span>
          <div className="tx-tr-marks">
            <button type="button" className="tx-toggle" data-key="contribution" aria-disabled={off || undefined} aria-busy={busy === 'contribution' || undefined} onClick={claim}>
              mij
            </button>
            <button type="button" className="tx-toggle" data-key="contributor" aria-haspopup="dialog" aria-disabled={off || undefined} onClick={() => !off && setAddContributor(true)}>
              iemand zonder Saldo
            </button>
          </div>
        </div>
      )}
      {addContributor && acc && (
        <ContributorSheet
          a={acc}
          transactionId={t.id}
          onClose={() => setAddContributor(false)}
          onDone={(c, text, name) => {
            setAddContributor(false);
            // The server took the IBAN from this row: the row is the contributor's now, other rows of it follow when the list loads again.
            // Its id is the newest contributor of that name (ids only grow), as the server's label carries it.
            const contributorId = c.contributors?.filter((x) => x.name === name).reduce<number | undefined>((m, x) => (m === undefined || x.id > m ? x.id : m), undefined);
            onChange({ ...t, contribution: { name, me: false, ...(contributorId !== undefined ? { contributorId } : {}) } });
            toast(text);
          }}
        />
      )}
      {edit}
      <div className="tx-actions">
        {splitBtn}
        {canAdvance && (
          <div className="tx-advance">
            <button
              type="button"
              className="tx-action tx-action--wide"
              data-key="advance"
              aria-haspopup="dialog"
              aria-disabled={!!advanceHint || off || undefined}
              aria-describedby={advanceHint ? 'tx-advance-hint-' + mode : undefined}
              onClick={startAdvance}
            >
              <Icon name="people" size={18} stroke={2.2} />
              Geld voorgeschoten
            </button>
            {advanceHint && (
              <p className="tx-help" id={'tx-advance-hint-' + mode}>
                {advanceHint}
              </p>
            )}
          </div>
        )}
        {canLink && (
          <div className="tx-advance">
            <button
              type="button"
              className="tx-action tx-action--wide"
              data-key="link-receivable"
              aria-haspopup="dialog"
              aria-disabled={!!linkHint || off || undefined}
              aria-describedby={linkHint ? 'tx-link-hint-' + mode : undefined}
              onClick={startLink}
            >
              <Icon name="link" size={18} stroke={2.2} />
              Koppel aan vordering
            </button>
            {linkHint && (
              <p className="tx-help" id={'tx-link-hint-' + mode}>
                {linkHint}
              </p>
            )}
          </div>
        )}
        {(canReceipt || t.hasReceipt) && (
          <div className="tx-advance">
            <button
              type="button"
              className="tx-action tx-action--wide"
              data-key="receipt"
              aria-haspopup={t.hasReceipt ? 'dialog' : undefined}
              aria-disabled={off || undefined}
              aria-busy={busy === 'receipt' || undefined}
              onClick={t.hasReceipt ? () => !busy && setReceipt({}) : pickReceipt}
            >
              <Icon name="receipt" size={18} stroke={2.2} />
              {t.hasReceipt ? 'Kassabon bekijken' : busy === 'receipt' ? 'Kassabon uploaden…' : 'Kassabon toevoegen'}
            </button>
          </div>
        )}
      </div>
      {receiptError && <FormError>{receiptError}</FormError>}
      <input
        ref={receiptFile}
        type="file"
        accept="application/pdf"
        aria-label="Kassabon (PDF) kiezen"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void sendReceipt(f);
        }}
      />
      {advance && acc && <AdvanceEditor transactionId={t.id} accountId={t.accountId} amount={t.amount} counterparty={t.counterparty} onClose={() => setAdvance(false)} onSaved={advanced} />}
      {linking && canLink && (
        <LinkToReceivable
          transactionId={t.id}
          accountId={t.accountId}
          bookingDate={t.bookingDate}
          counterparty={t.counterparty}
          amount={t.amount}
          remaining={toLink}
          onClose={() => setLinking(false)}
          onLinked={linked}
        />
      )}
      {receipt && (
        <ReceiptSheet
          transactionId={t.id}
          bookingDate={t.bookingDate}
          categoryId={t.category?.id ?? null}
          cats={cats}
          initial={receipt.initial}
          onClose={() => setReceipt(null)}
          onApplied={(n) => onChange(n, null)}
          onRemoved={() => {
            setReceipt(null);
            onChange({ ...t, hasReceipt: false });
          }}
        />
      )}
      {transferMark}
      {!ro && (
        <>
          <div className="field tx-field">
            <label htmlFor={noteId}>Notitie</label>
            <input
              className="input"
              id={noteId}
              data-key="note"
              placeholder="Bijvoorbeeld: verjaardagscadeau"
              maxLength={200}
              value={note}
              readOnly={!online}
              aria-disabled={!online || undefined}
              aria-describedby={shared ? noteId + '-hint' : undefined}
              onChange={(e) => setNote(e.target.value)}
            />
            {shared && (
              <p className="tx-help" id={noteId + '-hint'}>
                Zichtbaar voor iedereen met toegang tot deze rekening
              </p>
            )}
          </div>
          {saveStatus && <span className={'save-pill save-pill--' + saveStatus[0]}>{saveStatus[1]}</span>}
          <OfflineHint action="Opslaan" />
          <div className="tx-bar">
            <button type="button" className="tx-save" data-key="save" aria-disabled={off || undefined} aria-busy={busy === 'save' || undefined} onClick={save}>
              Opslaan
            </button>
          </div>
        </>
      )}
    </div>
  );
}

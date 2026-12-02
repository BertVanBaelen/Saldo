// Categorieën en regels: the category tree shared by all users, the viewer's rules by priority and the
// suggestions to confirm. Phone: a Meer sub page with bottom sheets; desktop: list with a side panel editor.
// Design: finance-mockup/js/screens/categorieen.js; spec: analysis/screens/categorieen.md.
// Deep links: ?tab=categorieen|regels|suggesties, &regel=<id> (opens that rule) and ?categorie=<id> (a category's detail: the phone's
// screen instead of the list, the desktop panel; 0.9.2-12).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon, type IconName } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { delay, ErrorState, Skel, SkelList, useIsDesktop, useTitle } from '../components/ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { lowerFirst, plural, ruleConditions, ruleLabel } from '../lib/categories';
import { archivedRows, orderBody, siblings } from '../lib/categoryList';
import { findClash, neighbour, onlyName, undoArchive, undoMove, undoRename, type ClashMode, type Outcome, type PickMode, type Undo } from '../lib/categoryOps';
import type { Rule, Suggestion, TreeCategory } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { BackfillSheet } from './CategorieenBackfill';
import { CategorieDetail } from './CategorieDetail';
import { ClashDialog, DeleteDialog, MergeDialog, PickDialog } from './CategorieenDialogen';
import { CatChip, CatEditor, Info, OwnerChip, PausedChip, ReadOnlyChip, RuleEditor, RuleView } from './CategorieenEditors';
import { CategorieenLijst } from './CategorieenLijst';
import { CatMenu, menuEntries } from './CategorieenMenu';
import './Categorieen.css';

const TABS = [
  ['categorieen', 'Categorieën'],
  ['regels', 'Regels'],
  ['suggesties', 'Suggesties'],
] as const;
type Tab = (typeof TABS)[number][0];

// The ⋯ menu (0.9.2-10a) and the dialogs after it (0.9.2-11) are `Modal` kinds: one Sheet on phone and desktop (the board's centred dialog)
// whose content is swapped, never a second Sheet over it. `back` is what the desktop panel keeps showing behind it.
// `detail` (0.9.2-12) is the desktop panel's category page; the phone shows it as a screen from the URL, never as an `Ed`.
type Back = { back: Ed | null };
type Ed =
  | { kind: 'info' }
  | { kind: 'detail'; id: number }
  | { kind: 'cat'; id: number | null; parentId?: number }
  | { kind: 'rule'; id: number | null; from?: Suggestion; categoryId?: number }
  | ({ kind: 'menu'; id: number } & Back)
  | ({ kind: 'pick'; id: number; mode: PickMode } & Back)
  | ({ kind: 'merge'; id: number } & Back)
  | ({ kind: 'del'; id: number } & Back)
  | ({ kind: 'clash'; id: number; mode: ClashMode; target: number | null } & Back);
type Modal = Extract<Ed, Back>;

/** Shown in the Sheet on the desktop too; every other kind is the desktop's side panel. */
const modal = (e: Ed): e is Modal => 'back' in e;

function Note({ icon, title, text }: { icon: IconName; title: string; text?: string }) {
  return (
    <div className="ct-note anim-in" style={delay(30)}>
      <span className="ct-note-icon">
        <Icon name={icon} size={18} stroke={2.2} />
      </span>
      <span className="ct-note-text">
        <strong>{title}</strong>
        {text && <span>{text}</span>}
      </span>
    </div>
  );
}

function EmptyCard({ title, text }: { title: string; text: string }) {
  return (
    <div className="ct-empty anim-in" style={delay(60)}>
      <strong>{title}</strong>
      <span>{text}</span>
    </div>
  );
}

function OfflineLine() {
  return (
    <p className="ct-offline">
      <Icon name="cloudOff" size={16} stroke={2.2} />
      <span>Je bent offline. Wijzigen kan weer zodra je verbinding hebt.</span>
    </p>
  );
}

function Skeleton() {
  return (
    <div className="ct-layout" role="status" aria-label="Categorieën en regels laden">
      <div className="ct-col">
        <Skel w="100%" h={56} />
        <SkelList rows={4} />
      </div>
      <div className="only-desktop">
        <div className="ct-panel ct-skel-panel">
          <Skel w="60%" h={17} />
          <Skel w="100%" h={44} />
          <Skel w="100%" h={44} />
        </div>
      </div>
    </div>
  );
}

export function Categorieen() {
  useTitle('Categorieën en regels');
  const { online, toast, dataVersion, refreshShell } = useApp();
  const desktop = useIsDesktop();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: Tab = TABS.some((t) => t[0] === tabParam) ? (tabParam as Tab) : 'categorieen';

  const navigate = useNavigate();
  const loc = useLocation();

  const cats = useAsync((signal) => api.categories(signal), [dataVersion]);
  // With `applied`: the detail's "N× toegepast" per rule, from this one request (0.9.2-12; the Regels tab ignores the extra field).
  const rules = useAsync((signal) => api.rules(signal, { applied: true }), [dataVersion]);
  const sugg = useAsync((signal) => api.suggestions(signal), [dataVersion]);
  const accounts = useAsync((signal) => api.accounts(signal), [dataVersion]);
  const tree = cats.data;
  const ruleList = rules.data;
  const accs = accounts.data ?? [];
  const byId = new Map((tree ?? []).map((c) => [c.id, c]));
  /** The category that has a detail: a live one (an archived category has "Terugzetten" instead). */
  const liveCat = (id: number | null) => {
    const c = id === null ? undefined : byId.get(id);
    return c && !c.archived ? c : undefined;
  };
  // ?categorie=<id>: the phone shows that category's detail instead of the list. An unknown or archived id shows the list (and leaves the URL below).
  const catParam = params.get('categorie');
  const catLive = liveCat(catParam === null ? null : Number(catParam));
  const detailCat = tab === 'categorieen' ? catLive : undefined;
  const phoneDetail = !desktop && !!detailCat;

  // `ed` is what the user opened; without it the panel shows the tab's default (as the mockup's defaultEd).
  const [ed, setEd] = useState<Ed | null>(null);
  const [sheet, setSheet] = useState(false);
  const [backfill, setBackfill] = useState(false);
  // The category the desktop panel shows; a deep link ?categorie=<id> starts it.
  const [selCat, setSelCat] = useState<number | null>(() => Number(params.get('categorie')) || null);
  const [selRule, setSelRule] = useState<number | null>(null);
  // The list's state that must outlive a tab or a screen (0.9.2-12's phone detail replaces the list): the opened tops and Volgorde.
  const [exp, setExp] = useState<ReadonlySet<number>>(new Set());
  const [ordering, setOrdering] = useState(false);
  const [live, setLive] = useState('');
  const page = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string | null>(null);
  const focusTries = useRef(0);
  const focusPanel = useRef(false);
  const opener = useRef<string | null>(null);
  /** A change moves or removes rows: the focus waits for the tree that was read again (a row that moves in the DOM drops the focus it had). */
  const afterLoad = useRef<{ key: string; tree: TreeCategory[] | undefined } | null>(null);
  const moving = useRef(false);
  const busySugg = useRef(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const announce = (text: string) => {
    setLive('');
    window.setTimeout(() => setLive(text), 30);
  };

  // Keyboard focus after a change: on a list control (data-key) or into the desktop panel.
  useLayoutEffect(() => {
    if (afterLoad.current && tree !== afterLoad.current.tree) {
      focusKey.current = afterLoad.current.key;
      afterLoad.current = null;
    }
    if (focusKey.current) {
      const el = page.current?.querySelector<HTMLElement>('[data-key="' + focusKey.current + '"]') ?? document.querySelector<HTMLElement>('.ct-sheet [data-key="' + focusKey.current + '"]');
      if (el && !(el as HTMLButtonElement).disabled) el.focus();
      // A saved or moved row may appear only after the reload (other state renders the page meanwhile): try a number of renders, then give up.
      if (el || ++focusTries.current > 20) {
        focusKey.current = null;
        focusTries.current = 0;
      }
    }
    if (focusPanel.current) {
      focusPanel.current = false;
      const panel = document.getElementById('ct-panel');
      (panel?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled])') ?? panel?.querySelector<HTMLElement>('button:not([disabled])'))?.focus();
    }
  });

  // Another editor in the desktop panel starts at its top.
  const shownKey = JSON.stringify(ed);
  useLayoutEffect(() => {
    const panel = document.getElementById('ct-panel');
    if (panel) panel.scrollTop = 0;
  }, [shownKey]);

  // Crossing the breakpoint: an open sheet becomes the side panel (the menu stays a dialog).
  useEffect(() => {
    if (desktop && sheet && !(ed && modal(ed))) setSheet(false);
  }, [desktop, sheet, ed]);

  // ?regel=<id> (from Transacties "Regel aanpassen" or the toast "Regel openen"): open that rule once the list
  // has it. Closing the editor drops the param, so the same rule can be opened again later.
  const regelParam = params.get('regel');
  const handledRegel = useRef<string | null>(null);
  useEffect(() => {
    if (!regelParam) handledRegel.current = null;
    if (!regelParam || !ruleList || handledRegel.current === regelParam) return;
    const r = ruleList.find((x) => x.id === Number(regelParam));
    if (r) {
      handledRegel.current = regelParam;
      opener.current = 'rule-' + r.id;
      setSelRule(r.id);
      setEd({ kind: 'rule', id: r.id });
      setSheet(true);
    }
  }, [regelParam, ruleList]);

  // The id of a category that was archived or deleted (from its own detail, say) leaves the URL, or restoring it would open its detail again.
  useEffect(() => {
    if (!tree || catParam === null || catLive) return;
    const n = new URLSearchParams(params);
    n.delete('categorie');
    setParams(n, { replace: true, state: loc.state });
  }, [tree, catParam, catLive, params, setParams, loc.state]);

  const firstTop = tree?.find((c) => c.parentId === null && !c.archived);
  const defaultEd = (): Ed => {
    if (tab === 'categorieen') {
      const id = liveCat(selCat)?.id ?? firstTop?.id;
      return id !== undefined ? { kind: 'detail', id } : { kind: 'info' };
    }
    if (tab === 'regels' && ruleList?.length) return { kind: 'rule', id: selRule !== null && ruleList.some((r) => r.id === selRule) ? selRule : ruleList[0].id };
    return { kind: 'info' };
  };
  // Behind a dialog the desktop panel keeps what it showed.
  const shown: Ed = (ed && modal(ed) ? ed.back : ed) ?? defaultEd();

  const setTab = (t: Tab) => {
    afterLoad.current = null;
    focusKey.current = 'tab-' + t;
    if (t === tab) return;
    setEd(null);
    setSheet(false);
    setOrdering(false);
    setParams({ tab: t }, { replace: true });
  };

  /** Show an editor: the desktop panel, or the phone sheet. `key` is the control to return to. */
  const open = (next: Ed, key: string | null, intoPanel = false) => {
    if (next.kind === 'cat' && next.id !== null) setSelCat(next.id);
    if (next.kind === 'rule' && next.id !== null) setSelRule(next.id);
    if (key) opener.current = key;
    afterLoad.current = null;
    setEd(next);
    if (!desktop || modal(next)) {
      if (sheet) focusKey.current = 'close';
      setSheet(true);
    } else {
      setSheet(false); // from the menu dialog into the panel
      if (intoPanel) focusPanel.current = true;
    }
  };

  /** Leave an editor; focus goes back to `key` (default: the control that opened it). */
  const close = (key?: string | null) => {
    setEd(desktop && ed && modal(ed) ? ed.back : null);
    setSheet(false);
    focusKey.current = key === undefined ? opener.current : key;
    if (params.has('regel')) {
      const n = new URLSearchParams(params);
      n.delete('regel');
      setParams(n, { replace: true });
    }
  };

  /** After a save: the phone sheet closes, the desktop panel shows `next`. */
  const done = (next: Ed, key: string) => {
    if (!desktop) close(key);
    else {
      setEd(next);
      focusKey.current = key;
    }
  };

  /**
   * A category's detail (a row, a subcategory, "Naar <hoofdcategorie>"). The phone puts it on the history, so Back returns to the list as it
   * was; from one detail to another it replaces the entry, so one Back still reaches the list. The desktop only swaps the panel.
   */
  const showDetail = (id: number, fromPanel = false) => {
    setSelCat(id);
    setEd(null);
    setSheet(false);
    const n = new URLSearchParams(params);
    n.delete('regel');
    n.set('categorie', String(id));
    setParams(n, { replace: desktop || !!detailCat, state: detailCat ? loc.state : { list: true } });
    if (desktop) focusPanel.current = fromPanel;
    else focusKey.current = 'dback';
  };

  /** The phone's back control: the list again, with its expansion, segment and search, the row of this category in focus. */
  const backToList = () => {
    if (!detailCat) return;
    focusKey.current = 'cat-' + detailCat.id;
    if (detailCat.parentId !== null) setExp((s) => new Set(s).add(detailCat.parentId!));
    if ((loc.state as { list?: boolean } | null)?.list) return void navigate(-1);
    const n = new URLSearchParams(params);
    n.delete('categorie');
    setParams(n, { replace: true });
  };

  // ---------- Header and tabs ----------

  // Not while Volgorde is on (the board hides "+ Hoofdcategorie" there).
  const add: [string, () => void] | null =
    tab === 'categorieen' ? (ordering ? null : ['Categorie toevoegen', () => open({ kind: 'cat', id: null }, 'head-add', true)]) : tab === 'regels' ? ['Regel toevoegen', () => open({ kind: 'rule', id: null }, 'head-add', true)] : null;
  const header = (
    <div className="ct-head anim-fade">
      <Link className="page-back only-phone" to="/meer" aria-label="Terug naar Meer">
        <Icon name="back" size={22} stroke={2.4} />
      </Link>
      <div className="ct-head-title">
        <h1>Categorieën en regels</h1>
        <span className="ct-head-sub only-desktop">Eén lijst categorieën voor iedereen, regels voor jouw rekeningen</span>
      </div>
      {desktop && add && (
        <div className="only-desktop">
          <button type="button" className="btn btn--primary ct-add" data-key="head-add" onClick={add[1]}>
            <Icon name="plus" size={16} stroke={2.6} />
            {add[0]}
          </button>
        </div>
      )}
    </div>
  );

  const counts: Partial<Record<Tab, number>> = { regels: ruleList?.length, suggesties: sugg.data?.length };
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = { ArrowLeft: (i + TABS.length - 1) % TABS.length, ArrowRight: (i + 1) % TABS.length, Home: 0, End: TABS.length - 1 }[e.key];
    if (n === undefined) return;
    e.preventDefault();
    setTab(TABS[n][0]);
    if (TABS[n][0] === tab) page.current?.querySelector<HTMLElement>('[data-key="tab-' + tab + '"]')?.focus();
  };
  const tabs = (
    <div className="ct-tabs anim-fade" style={delay(20)} role="tablist" aria-label="Categorieën en regels">
      {TABS.map(([key, label], i) => {
        const on = key === tab;
        const n = counts[key];
        return (
          <button
            key={key}
            type="button"
            role="tab"
            className="ct-tab"
            id={'ct-tab-' + key}
            aria-selected={on}
            aria-controls="ct-tabpanel"
            tabIndex={on ? 0 : -1}
            data-key={'tab-' + key}
            onClick={() => setTab(key)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {label}
            {!!n && <span className={'ct-tab-count' + (key === 'suggesties' ? '' : ' ct-tab-count--muted')}>{n}</span>}
          </button>
        );
      })}
    </div>
  );

  // ---------- Categorieën ----------

  const hasTx = accs.length > 0;
  const catTab = () => {
    const list = tree!;
    const selId = desktop && (shown.kind === 'cat' || shown.kind === 'detail') ? shown.id : null;
    return (
      <>
        <Note
          icon="people"
          title="Gedeeld met alle gebruikers · alleen namen, nooit bedragen"
          text={hasTx ? 'De aantallen tellen alleen jouw eigen transacties.' : 'Nog geen transacties. De aantallen verschijnen zodra je een rekening koppelt of importeert.'}
        />
        {list.length ? (
          <CategorieenLijst
            tree={list}
            rules={ruleList!}
            hasTx={hasTx}
            desktop={desktop}
            online={online}
            selId={selId}
            exp={exp}
            onToggle={(id) => setExp((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)))}
            ordering={ordering}
            onOrdering={setOrdering}
            onOpen={(c) => {
              if (desktop && shown.kind === 'detail' && shown.id === c.id) return;
              showDetail(c.id);
            }}
            onMenu={(c) => open({ kind: 'menu', id: c.id, back: ed }, 'menu-' + c.id)}
            onMove={(c, dir) => void moveCat(c, dir)}
            onRestore={(c) => void restore(c)}
            suggestions={sugg.data ?? []}
            busyKey={busyKey}
            onDecide={(s, confirm) => void decide(s, confirm)}
            onAllSuggestions={() => setTab('suggesties')}
          />
        ) : (
          <EmptyCard title="Nog geen categorieën" text="Voeg een categorie toe, dan kun je transacties ordenen. Ze geldt meteen voor alle gebruikers." />
        )}
        {!ordering && (
          <button type="button" className="btn btn--dashed btn--block only-phone ct-add-phone anim-in" style={delay(110)} data-key="add-cat" aria-haspopup="dialog" onClick={() => open({ kind: 'cat', id: null }, 'add-cat')}>
            <Icon name="plus" size={16} stroke={2.6} />
            Categorie toevoegen
          </button>
        )}
        <p className="ct-foot anim-in" style={delay(120)}>
          Overschrijvingen tussen je eigen rekeningen herkent Saldo zelf: ze tellen niet mee als uitgave of inkomst. Wat naar een spaarrekening gaat, telt als gespaard.
        </p>
      </>
    );
  };

  /** Volgorde: one place up or down within the siblings, for everyone. Focus and the announcement as the Regels' `move`. */
  const moveCat = async (c: TreeCategory, dir: -1 | 1) => {
    const body = tree && orderBody(tree, c, dir);
    if (!body || moving.current) return;
    if (!online) return toast('Je bent offline');
    moving.current = true;
    try {
      const list = await api.reorderCategories(body);
      cats.setData(list);
      const set = siblings(list, c);
      const k = set.findIndex((x) => x.id === c.id);
      // At the edge the pressed button is disabled: focus the other one.
      const edge = k === 0 || k === set.length - 1;
      focusKey.current = (edge ? (dir < 0 ? 'cdown-' : 'cup-') : dir < 0 ? 'cup-' : 'cdown-') + c.id;
      announce('‘' + c.name + '’ staat nu op positie ' + (k + 1) + ' van ' + set.length + '.');
    } catch (e) {
      toast(errorMessage(e));
      if (e instanceof ApiError && e.status === 400) cats.reload();
    } finally {
      moving.current = false;
    }
  };

  // After a restore: the next archived row (a top takes its own subcategories with it), else the search field.
  const restoreFocus = (c: TreeCategory) => {
    const rows = archivedRows(tree!).filter((r) => !r.blocked && r.c.id !== c.id && r.c.parentId !== c.id);
    const next = rows.find((r) => tree!.indexOf(r.c) > tree!.indexOf(c)) ?? rows[rows.length - 1];
    return next ? 'restore-' + next.c.id : 'q';
  };

  /** Terugzetten: a taken name is the shared clash dialog (Samenvoegen or Andere naam); any other refusal is the server's message. */
  const restore = async (c: TreeCategory) => {
    if (!tree || moving.current) return;
    if (!online) return toast('Je bent offline');
    if (findClash(tree, c, 'restore', c.parentId)) return open({ kind: 'clash', id: c.id, mode: 'restore', target: c.parentId, back: ed }, 'restore-' + c.id);
    moving.current = true;
    try {
      await api.updateCategory(c.id, { archived: false });
      toast(c.name + ' teruggezet');
      focusKey.current = restoreFocus(c);
      cats.reload();
      sugg.reload();
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      moving.current = false;
    }
  };

  // ---------- Dialogs and direct actions of the ⋯ menu ----------

  /** The inverse of a move, rename or archive, sent as a new request; then everything is read again. Nothing else is toasted after it. */
  const undo = async (u: Undo) => {
    try {
      await api.updateCategory(u.id, u.patch);
      toast('Ongedaan gemaakt');
    } catch (e) {
      toast(errorMessage(e));
    }
    cats.reload();
    rules.reload();
    sugg.reload();
    refreshShell();
  };

  /** What every change ends with: read again, the toast (the last one of the action, with "Ongedaan maken" where an exact inverse exists), the dialog closes. */
  const settle = (o: Outcome) => {
    if (o.open !== undefined) setExp((s) => new Set(s).add(o.open!));
    cats.reload();
    rules.reload();
    sugg.reload();
    refreshShell();
    toast(o.text, o.undo ? { label: 'Ongedaan maken', run: () => void undo(o.undo!) } : undefined);
    // The focus goes to the row of `next` (or the tab), never to a ⋯ button whose row may be gone, once the tree is read again.
    afterLoad.current = { key: o.focus ?? (o.next == null ? 'tab-categorieen' : 'cat-' + o.next), tree };
    if (o.next === undefined) return close('');
    setSelCat(o.next);
    done(o.next === null ? { kind: 'info' } : { kind: 'detail', id: o.next }, '');
  };

  /** A change without a dialog (Maak hoofdcategorie, Archiveren): one request at a time, an error is a toast. */
  const direct = async (fn: () => Promise<Outcome>) => {
    if (moving.current) return;
    if (!online) return toast('Je bent offline');
    moving.current = true;
    try {
      settle(await fn());
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      moving.current = false;
    }
  };

  const archive = (c: TreeCategory) =>
    direct(async () => {
      await api.updateCategory(c.id, { archived: true });
      return { text: c.name + ' gearchiveerd', undo: undoArchive(c), next: neighbour(tree!, c) };
    });

  /** Maak hoofdcategorie: no dialog, no colour (the server keeps the colour of the former main category); a taken name is the clash dialog. */
  const promote = (c: TreeCategory, back: Ed | null) => {
    if (findClash(tree!, c, 'promote', null)) return open({ kind: 'clash', id: c.id, mode: 'promote', target: null, back }, null, true);
    return direct(async () => {
      await api.updateCategory(c.id, { parentId: null });
      return { text: c.name + ' is nu een hoofdcategorie', undo: undoMove(c), next: c.id };
    });
  };

  // ---------- Regels ----------

  /** A reorder answers the list without `applied`: the counts the detail shows stay until the next read. */
  const keepApplied = (list: Rule[]) => list.map((x) => ({ ...x, applied: ruleList?.find((y) => y.id === x.id)?.applied }));

  const move = async (r: Rule, dir: -1 | 1) => {
    if (!ruleList || moving.current) return;
    if (!online) return toast('Je bent offline');
    const ids = ruleList.filter((x) => x.permission === 'edit').map((x) => x.id);
    const i = ids.indexOf(r.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    moving.current = true;
    try {
      const list = await api.reorderRules(ids);
      rules.setData(keepApplied(list));
      const at = list.findIndex((x) => x.id === r.id);
      const editable = list.filter((x) => x.permission === 'edit');
      const k = editable.findIndex((x) => x.id === r.id);
      // At the edge the pressed button is disabled: focus the other one, as the mockup does.
      const edge = k === 0 || k === editable.length - 1;
      focusKey.current = (edge ? (dir < 0 ? 'down-' : 'up-') : dir < 0 ? 'up-' : 'down-') + r.id;
      announce('Regel ‘' + ruleLabel(r) + '’ staat nu op positie ' + (at + 1) + ' van ' + list.length + '.');
    } catch (e) {
      toast(errorMessage(e));
      if (e instanceof ApiError && e.status === 400) rules.reload();
    } finally {
      moving.current = false;
    }
  };

  const ruleTab = () => {
    const list = ruleList!;
    const intro = <Note icon="info" title="Een handmatige keuze wint altijd, dan de regel met de hoogste prioriteit, dan een suggestie." text="De volgorde telt alleen tussen regels die op dezelfde rekening gelden." />;
    const addBtn = (
      <button type="button" className="btn btn--dashed btn--block only-phone ct-add-phone anim-in" style={delay(110)} data-key="add-rule" aria-haspopup="dialog" onClick={() => open({ kind: 'rule', id: null }, 'add-rule')}>
        <Icon name="plus" size={16} stroke={2.6} />
        Regel toevoegen
      </button>
    );
    if (!list.length) {
      return (
        <>
          {intro}
          <EmptyCard title="Nog geen regels" text="Een regel geeft transacties vanzelf een categorie, bijvoorbeeld alles van Colruyt naar Boodschappen." />
          {addBtn}
        </>
      );
    }
    const selId = desktop && shown.kind === 'rule' ? shown.id : null;
    const editable = list.filter((x) => x.permission === 'edit');
    return (
      <>
        {intro}
        {!online && <OfflineLine />}
        <section className="ct-group anim-in" style={delay(60)} aria-labelledby="ct-g-rules">
          <div className="ct-group-head">
            <h2 className="label" id="ct-g-rules">
              Op volgorde van prioriteit
            </h2>
            <span className="ct-group-right">{plural(list.length, 'regel', 'regels')}</span>
          </div>
          <ol className="ct-rules">
            {list.map((r, i) => {
              const cs = ruleConditions(r);
              const ro = r.permission !== 'edit';
              const k = editable.indexOf(r);
              const mv = (dir: -1 | 1) => (
                <button
                  type="button"
                  className="ct-move-btn"
                  data-key={(dir < 0 ? 'up-' : 'down-') + r.id}
                  aria-label={'Regel ' + (i + 1) + (dir < 0 ? ' hoger' : ' lager') + ' zetten'}
                  disabled={!online || (dir < 0 ? k === 0 : k === editable.length - 1)}
                  onClick={() => void move(r, dir)}
                >
                  <Icon name={dir < 0 ? 'arrowUp' : 'arrowDown'} size={16} stroke={2.4} />
                </button>
              );
              return (
                <li key={r.id} className={'ct-rule' + (ro ? ' ct-rule--ro' : '')}>
                  <span className="ct-prio" aria-hidden="true">
                    {i + 1}
                  </span>
                  <button
                    type="button"
                    className="ct-rule-main"
                    data-key={'rule-' + r.id}
                    aria-pressed={desktop ? selId === r.id : undefined}
                    aria-haspopup={desktop ? undefined : 'dialog'}
                    onClick={() => {
                      if (desktop && shown.kind === 'rule' && shown.id === r.id) return;
                      open({ kind: 'rule', id: r.id }, 'rule-' + r.id);
                    }}
                  >
                    <span className="visually-hidden">Prioriteit {i + 1}: </span>
                    <span className="ct-rule-cond">{cs[0] ?? ''}</span>
                    {cs.slice(1).map((x) => (
                      <span className="ct-rule-more" key={x}>
                        <span className="visually-hidden">, </span>en {lowerFirst(x)}
                      </span>
                    ))}
                    <span className="ct-rule-meta">
                      <span className="ct-to" aria-hidden="true">
                        →
                      </span>
                      <span className="visually-hidden">naar </span>
                      <CatChip c={byId.get(r.categoryId)} byId={byId} />
                      {byId.get(r.categoryId)?.archived && <PausedChip />}
                      <span className="visually-hidden">, geldt voor </span>
                      <OwnerChip accountId={r.accountId} accounts={accs} />
                      {ro && <ReadOnlyChip />}
                    </span>
                  </button>
                  {!ro && (
                    <span className="ct-move">
                      {mv(-1)}
                      {mv(1)}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
        {addBtn}
      </>
    );
  };

  // ---------- Suggesties ----------

  const decide = async (s: Suggestion, confirm: boolean) => {
    if (busySugg.current) return;
    busySugg.current = true;
    setBusyKey(s.counterpartyKey);
    const list = sugg.data ?? [];
    const i = list.indexOf(s);
    try {
      if (confirm) {
        const { updated, rule } = await api.confirmSuggestion(s.counterpartyKey, s.categoryId);
        const cat = byId.get(s.categoryId)?.name ?? 'de categorie';
        const n = plural(updated, 'transactie', 'transacties');
        const head = !rule
          ? null
          : rule.conflict
            ? 'Er is al een regel voor ' + s.counterparty + ' met een andere categorie. Die blijft staan'
            : (rule.created ? 'Regel gemaakt' : 'Regel bestond al') + ': ' + s.counterparty + ' wordt ' + cat;
        toast(head === null ? n + ' naar ' + cat : head + (updated ? ' · ' + n + ' gecategoriseerd' : ''), rule ? { label: 'Regel openen', to: '/categorieen?tab=regels&regel=' + rule.id } : undefined);
        refreshShell();
        cats.reload();
        rules.reload();
      } else {
        await api.dismissSuggestion(s.counterpartyKey, s.categoryId);
        toast('Genegeerd');
      }
      const rest = list.filter((x) => x !== s);
      sugg.setData(rest);
      const next = rest[Math.min(i, rest.length - 1)];
      focusKey.current = next ? 'confirm-' + next.counterpartyKey : 'tab-suggesties';
    } catch (e) {
      toast(errorMessage(e));
      // Gone meanwhile (404): load the list again.
      if (e instanceof ApiError && e.status === 404) sugg.reload();
    } finally {
      busySugg.current = false;
      setBusyKey(null);
    }
  };

  const suggTab = () => {
    const list = sugg.data!;
    const intro = (
      <Note
        icon="spark"
        title="Saldo leert van je keuzes"
        text="Een tegenpartij krijgt de categorie die je er het vaakst voor koos. Een suggestie met lage zekerheid wordt nooit toegepast zonder jouw bevestiging. Bevestigen categoriseert de transacties die nu wachten en maakt een regel voor nieuwe transacties op je persoonlijke rekeningen. Bij hoge zekerheid kan je met ‘Maak regel’ de regel eerst aanpassen."
      />
    );
    if (!list.length) {
      return (
        <>
          {intro}
          <EmptyCard title="Geen suggesties" text="Saldo stelt een categorie voor zodra het een tegenpartij vaak genoeg ziet." />
        </>
      );
    }
    const fromKey = shown.kind === 'rule' ? shown.from?.counterpartyKey : undefined;
    return (
      <>
        {intro}
        {!online && <OfflineLine />}
        <div className="ct-bf-bar">
          <button type="button" className="btn btn--secondary" disabled={!online} aria-haspopup="dialog" onClick={() => setBackfill(true)}>
            Geschiedenis toepassen
          </button>
          <span>Categoriseer in één keer de transacties zonder categorie, na een voorbeeld.</span>
        </div>
        <div className="ct-suggs">
          {list.map((s, i) => {
            const high = s.level === 'high';
            const nameId = 'ct-s-' + i;
            const off = !online || busyKey !== null;
            return (
              <article key={s.counterpartyKey} className={'ct-sugg anim-in' + (desktop && fromKey === s.counterpartyKey ? ' is-on' : '')} style={delay(60 + i * 30)} aria-labelledby={nameId}>
                <div className="ct-sugg-head">
                  <span className="ct-sugg-av" aria-hidden="true">
                    {s.counterparty.charAt(0).toUpperCase()}
                  </span>
                  <span className="ct-sugg-text">
                    <span className="ct-sugg-name" id={nameId}>
                      {s.counterparty}
                    </span>
                    <span className="ct-sugg-sub">
                      {s.seen} keer gezien · {plural(s.open, 'transactie wacht', 'transacties wachten')}
                    </span>
                  </span>
                </div>
                <div className="ct-sugg-to">
                  <span className="ct-sugg-label">Voorstel</span>
                  <CatChip c={byId.get(s.categoryId)} byId={byId} />
                </div>
                <div className="ct-sugg-conf">
                  <span className="ct-sugg-label">Zekerheid</span>
                  <span className="ct-meter" aria-hidden="true">
                    <span style={{ width: s.confidence + '%', background: high ? 'var(--green)' : 'var(--dashed)' }} />
                  </span>
                  <span className={'ct-conf ct-conf--' + (high ? 'hoog' : 'laag')}>
                    {high ? 'Hoge zekerheid' : 'Lage zekerheid'} · {s.confidence}&nbsp;%
                  </span>
                </div>
                {!high && (
                  <p className="ct-sugg-low">
                    <Icon name="info" size={14} stroke={2.2} />
                    <span>Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.</span>
                  </p>
                )}
                <div className="ct-sugg-actions">
                  {high && (
                    <button
                      type="button"
                      className="btn btn--primary"
                      data-key={'as-rule-' + s.counterpartyKey}
                      aria-haspopup={desktop ? undefined : 'dialog'}
                      onClick={() => open({ kind: 'rule', id: null, from: s }, 'as-rule-' + s.counterpartyKey, true)}
                    >
                      Maak regel
                    </button>
                  )}
                  <button type="button" className={'btn ' + (high ? 'btn--secondary' : 'btn--primary')} data-key={'confirm-' + s.counterpartyKey} disabled={off} aria-busy={busyKey === s.counterpartyKey || undefined} onClick={() => void decide(s, true)}>
                    Bevestigen
                  </button>
                  <button type="button" className="btn btn--ghost" disabled={off} onClick={() => void decide(s, false)}>
                    Negeren
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </>
    );
  };

  // ---------- Editors ----------

  const edLabel = (e: Ed): string => {
    if (e.kind === 'info') return 'Zo kiest Saldo een categorie';
    if (e.kind === 'detail') return 'Categorie ' + (byId.get(e.id)?.name ?? '');
    if (e.kind === 'cat') return e.id === null ? 'Nieuwe categorie' : 'Categorie bewerken';
    if (e.kind === 'menu') return 'Acties voor ' + (byId.get(e.id)?.name ?? 'categorie');
    if (modal(e)) {
      const name = byId.get(e.id)?.name ?? 'categorie';
      if (e.kind === 'pick') return name + { move: ' verplaatsen', copy: ' kopiëren', demote: ' onderbrengen' }[e.mode];
      return e.kind === 'merge' ? name + ' samenvoegen' : e.kind === 'del' ? name + ' verwijderen' : 'Naam bestaat al';
    }
    const r = e.id === null ? undefined : ruleList?.find((x) => x.id === e.id);
    if (r && r.permission !== 'edit') return 'Regel bekijken';
    return r ? 'Regel bewerken' : 'Nieuwe regel';
  };

  /** A category's detail: the phone's screen (`panel` false) and the desktop's side panel. Its menu, editor and rules are the page's own flows. */
  const detail = (c: TreeCategory, panel: boolean): ReactNode => (
    <CategorieDetail
      cat={c}
      tree={tree!}
      rules={ruleList!}
      accounts={accs}
      hasTx={hasTx}
      desktop={desktop}
      onBack={backToList}
      onOpen={(id) => showDetail(id, panel)}
      onMenu={() => open({ kind: 'menu', id: c.id, back: ed }, 'dmenu')}
      onEdit={() => open({ kind: 'cat', id: c.id }, 'dedit', true)}
      onRule={(r) => open({ kind: 'rule', id: r.id }, 'drule-' + r.id)}
      onNewRule={() => open({ kind: 'rule', id: null, categoryId: c.id }, 'drule-add', true)}
      onRules={() => setTab('regels')}
    />
  );

  const editor = (e: Ed, mode: 'p' | 'd'): ReactNode => {
    if (!tree || !ruleList) return null;
    const onClose = () => close();
    if (e.kind === 'detail') {
      const c = byId.get(e.id);
      return c ? detail(c, true) : <Info />;
    }
    if (modal(e)) {
      const c = byId.get(e.id);
      if (!c) return <Info />;
      const dialog = { cat: c, tree, rules: ruleList, hasTx, onClose };
      if (e.kind === 'menu') {
        // The entries swap this Sheet's content (the key stays the ⋯ button); Bewerken and Subcategorie toevoegen continue in the desktop's side panel.
        const go = (next: Ed) => () => open(next, null, true);
        const actions = {
          edit: go({ kind: 'cat', id: c.id }),
          addSub: go({ kind: 'cat', id: null, parentId: c.id }),
          move: go({ kind: 'pick', id: c.id, mode: 'move', back: e.back }),
          copy: go({ kind: 'pick', id: c.id, mode: 'copy', back: e.back }),
          promote: () => void promote(c, e.back),
          demote: go({ kind: 'pick', id: c.id, mode: 'demote', back: e.back }),
          merge: go({ kind: 'merge', id: c.id, back: e.back }),
          archive: () => void archive(c),
          remove: go({ kind: 'del', id: c.id, back: e.back }),
        };
        return <CatMenu cat={c} parent={c.parentId === null ? undefined : byId.get(c.parentId)} entries={menuEntries(c, tree, actions, online)} onClose={onClose} />;
      }
      if (e.kind === 'pick') return <PickDialog key={'pick-' + c.id + e.mode} {...dialog} mode={e.mode} onClash={(target) => open({ kind: 'clash', id: c.id, mode: e.mode, target, back: e.back }, null, true)} onDone={settle} />;
      if (e.kind === 'merge') return <MergeDialog key={'merge-' + c.id} {...dialog} onDone={settle} />;
      if (e.kind === 'del') return <DeleteDialog key={'del-' + c.id} {...dialog} onDone={settle} />;
      return <ClashDialog key={'clash-' + c.id + e.mode} {...dialog} mode={e.mode} target={e.target} onDone={(o) => settle(e.mode === 'restore' ? { ...o, focus: restoreFocus(c) } : o)} />;
    }
    if (e.kind === 'cat') {
      const c = e.id === null ? null : byId.get(e.id);
      if (c === undefined) return <Info />;
      return (
        <CatEditor
          key={'cat-' + e.id + '-' + e.parentId}
          mode={mode}
          cat={c}
          parentId={e.parentId}
          tree={tree}
          counts={hasTx}
          onClose={onClose}
          onNewSub={(parentId) => open({ kind: 'cat', id: null, parentId }, null, true)}
          onRemove={() => c && open({ kind: 'del', id: c.id, back: ed }, null, true)}
          onSaved={(saved, isNew, patch) => {
            setSelCat(saved.id);
            // A new subcategory opens its top, so its row is there to take the focus.
            if (saved.parentId !== null) setExp((s) => new Set(s).add(saved.parentId!));
            cats.reload();
            // The editor toasts nothing itself: this is the one toast of the save, with "Ongedaan maken" for a rename.
            toast(saved.name + (isNew ? ' toegevoegd' : ' opgeslagen'), c && onlyName(patch) ? { label: 'Ongedaan maken', run: () => void undo(undoRename(c)) } : undefined);
            done({ kind: 'detail', id: saved.id }, 'cat-' + saved.id);
          }}
        />
      );
    }
    if (e.kind === 'rule') {
      const r = e.id === null ? null : ruleList.find((x) => x.id === e.id);
      if (r === undefined) return <Info />;
      if (r && r.permission !== 'edit') return <RuleView mode={mode} rule={r} rules={ruleList} tree={tree} accounts={accs} onClose={onClose} />;
      return (
        <RuleEditor
          key={'rule-' + e.id + '-' + (e.from?.counterpartyKey ?? '') + '-' + (e.categoryId ?? '')}
          mode={mode}
          rule={r}
          from={e.from}
          categoryId={e.categoryId}
          rules={ruleList}
          tree={tree}
          accounts={accs}
          onClose={onClose}
          onStale={rules.reload}
          onSaved={(saved, list, applied) => {
            setSelRule(saved.id);
            if (list) rules.setData(keepApplied(list));
            else rules.reload();
            if (applied) {
              cats.reload();
              sugg.reload();
              refreshShell();
            }
            if (e.from) done({ kind: 'info' }, 'as-rule-' + e.from.counterpartyKey);
            // Opened from a category's detail (the Categorieën tab): back to it, not on to the rule's own panel.
            else if (tab === 'categorieen') done(defaultEd(), 'drule-' + saved.id);
            else done({ kind: 'rule', id: saved.id }, 'rule-' + saved.id);
          }}
          onDeleted={(id) => {
            const i = ruleList.findIndex((x) => x.id === id);
            const rest = ruleList.filter((x) => x.id !== id);
            rules.setData(rest);
            const next = rest[Math.min(i, rest.length - 1)];
            setSelRule(next?.id ?? null);
            if (tab === 'categorieen') done(defaultEd(), 'drule-add');
            else done(next ? { kind: 'rule', id: next.id } : { kind: 'info' }, next ? 'rule-' + next.id : 'tab-regels');
          }}
        />
      );
    }
    return <Info />;
  };

  // ---------- Page ----------

  // The tree, the rules (rule notes, chips) and the accounts (owners) are needed on every tab.
  const need: { error: string | null; data: unknown }[] = [cats, rules, accounts, ...(tab === 'suggesties' ? [sugg] : [])];
  const failed = need.find((x) => x.error && x.data === undefined);
  const ready = need.every((x) => x.data !== undefined);

  let body: ReactNode;
  if (failed) {
    body = (
      <ErrorState
        message={failed.error!}
        onRetry={() => {
          for (const x of [cats, rules, sugg, accounts]) if (x.error) x.reload();
        }}
      />
    );
  } else if (!ready) body = <Skeleton />;
  else {
    const content = tab === 'regels' ? ruleTab() : tab === 'suggesties' ? suggTab() : catTab();
    body = (
      <div className="ct-layout" {...(phoneDetail ? {} : { role: 'tabpanel', id: 'ct-tabpanel', 'aria-labelledby': 'ct-tab-' + tab })}>
        {/* The phone's detail takes the place of the list; the list stays mounted (hidden) so Back finds it as it was: segment, search and the opened tops. */}
        <div className="ct-col" hidden={phoneDetail}>
          {content}
        </div>
        {phoneDetail && <div className="ct-col">{detail(detailCat!, false)}</div>}
        {desktop && (
          <div className="ct-aside">
            <section className="ct-panel anim-in" style={delay(60)} id="ct-panel" aria-label={edLabel(shown)}>
              <div className="anim-fade" key={JSON.stringify(shown)}>
                {editor(shown, 'd')}
              </div>
            </section>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page ct-page" ref={page}>
      {/* The phone's detail is a screen of its own, with its own back control. */}
      {!phoneDetail && header}
      {!phoneDetail && tabs}
      {body}
      {(!desktop || (ed && modal(ed))) && sheet && ed && ready && (
        <Sheet onClose={() => close()} label={edLabel(ed)} className={'ct-sheet' + (modal(ed) ? ' ct-sheet--modal' : '')} backdropClassName="ct-backdrop">
          {editor(ed, 'p')}
        </Sheet>
      )}
      {backfill && (
        <BackfillSheet
          onClose={() => setBackfill(false)}
          onDone={(r) => {
            setBackfill(false);
            toast(plural(r.categorised, 'transactie', 'transacties') + ' gecategoriseerd' + (r.stale ? ' · ' + plural(r.stale, 'groep was', 'groepen waren') + ' niet meer geldig' : ''));
            refreshShell();
            cats.reload();
            sugg.reload();
          }}
        />
      )}
      <p className="visually-hidden" aria-live="polite">
        {live}
      </p>
    </div>
  );
}

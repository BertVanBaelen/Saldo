// The category panel (phase 0.9.2-4): search, the chips "Voorgesteld en recent", one tab per main category with its
// subcategories as tiles, swipe and arrows to the next main category, and a budget mode (tops only). Option B of
// plan/v0.9.2-improvements/design/ (Categorie-Optie-B.dc.html phone, Desktop-Categorie-Kiezen.dc.html desktop).
// Pure: no storage, no fetch. The field, the drawer and the popover that show it are CategoryField and CategoryDrawer.
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { Link } from 'react-router-dom';
import { categoryLabel, groupTree, plural, searchCategories } from '../lib/categories';
import type { TreeCategory } from '../lib/types';
import { SegmentedControl, type Segment } from '../ui';
import { CatEmoji, CatIcon } from './CatIcon';
import { Icon } from './Icon';
import './CategoryPicker.css';

type Kind = TreeCategory['type'];
const KINDS: Segment<Kind>[] = [
  { value: 'expense', label: 'Uitgaven' },
  { value: 'income', label: 'Inkomsten' },
];
const MAX_CHIPS = 4;

export interface CategoryPickerProps {
  /** The flat category tree; `undefined` while it loads (or failed, see `error`). */
  tree: TreeCategory[] | undefined;
  error?: string | null;
  onRetry?: () => void;
  /** Signed cents: a negative amount opens on the expense categories, a positive one on the income categories. */
  amount: number;
  /** The current category (a main or a subcategory). */
  value: number | null | undefined;
  /** Called with the category's id. Also called while `disabled`: the owner knows why nothing happens (offline toast). */
  onPick: (id: number) => void;
  /** Read-only or offline: the picking controls get `aria-disabled`. Browsing keeps working. */
  disabled?: boolean;
  /** A save is running: the chosen category is marked and shows `aria-busy`. */
  busy?: boolean;
  /** Offer only what this accepts, for a main category and a subcategory each (a recurring item: the ones that fit its kind). Also drops the switch: the tabs then list every accepted top of both types. */
  only?: (c: TreeCategory) => boolean;
  /** The id of the element that names the group, or a text when there is none. */
  labelledBy?: string;
  label?: string;
  /** `budget`: the top categories only, as tiles with their `meta` line, no tabs, no switch, no chips, nothing selected. */
  mode?: 'pick' | 'budget';
  /** Category ids for "Voorgesteld en recent", before `recents`. Only what the panel itself offers (live, accepted by `only`, of the kind in view) shows, at most 4. */
  suggestions?: number[];
  recents?: number[];
  /** A "Geen categorie" button at the bottom. */
  none?: { onPick: () => void };
  /** A second line on a tile and a search result (budget mode: the caller's budget or average). */
  meta?: (c: TreeCategory) => string | null;
  /** The category whose tab opens (budget mode: whose tile is focused) when there is no `value`. */
  initial?: number;
  /** The desktop popover passes `vertical`. */
  orientation?: 'horizontal' | 'vertical';
  /** Move focus to the `data-autofocus` element once the panel is there: the current tile, else the selected tab (budget mode: the tile of `initial`, else the first). For a drawer or popover that opens on it. */
  autoFocus?: boolean;
}

export function CategoryPicker(props: CategoryPickerProps) {
  const { tree, error, onRetry } = props;
  if (!tree && error) {
    return (
      <div className="cat-pick-note" role="alert">
        <span>{error}</span>
        <button type="button" className="cat-pick-retry" onClick={onRetry}>
          Opnieuw proberen
        </button>
      </div>
    );
  }
  if (!tree) {
    return (
      <div className="cat-pick-skel" role="status" aria-label="Categorieën laden">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} />
        ))}
      </div>
    );
  }
  if (!tree.length) {
    return (
      <p className="cat-pick-note">
        Nog geen categorieën.{' '}
        <Link className="cat-pick-link" to="/categorieen">
          Categorieën maken
        </Link>
      </p>
    );
  }
  return <Panel {...props} tree={tree} />;
}

/** The label of a tab. It lives inside the tab so its effect runs when React Aria has built the tab list (one render after the first). */
function TabLabel({ selected, c, pending }: { selected: boolean; c: TreeCategory; pending: RefObject<boolean> }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!selected) return;
    const tab = ref.current?.closest<HTMLElement>('[role="tab"]');
    tab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); // jsdom has none
    if (pending.current) {
      pending.current = false;
      tab?.closest('.cat-pick')?.querySelector<HTMLElement>('[data-autofocus]')?.focus(); // the current tile, else this tab
    }
  }, [selected, pending]);
  return (
    <span ref={ref} className="cat-pick-tab-in">
      <CatEmoji icon={c.icon} />
      {c.name}
    </span>
  );
}

function Panel({
  tree, amount, value, onPick, only, disabled, busy, labelledBy, label, mode = 'pick', suggestions = [], recents = [], none, meta, initial, orientation = 'horizontal', autoFocus,
}: CategoryPickerProps & { tree: TreeCategory[] }) {
  const budget = mode === 'budget';
  const vertical = orientation === 'vertical';
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const byId = useMemo(() => new Map(tree.map((c) => [c.id, c])), [tree]);
  // What the panel offers: live categories that `only` accepts. Chips, tabs and results all come from here.
  const groups = useMemo(() => groupTree(only ? tree.filter(only) : tree), [tree, only]);
  const all = useMemo(() => [...groups.expense, ...groups.income], [groups]);
  const withSwitch = !only && !budget;

  // Where it opens: the tab (and kind) of `value`, else of `initial`, else the first top of the sign of `amount`. A `value` the panel does not offer (archived) is skipped.
  const [start] = useState(() => {
    const ids = new Set(all.flatMap((g) => [g.top.id, ...g.subs.map((s) => s.id)]));
    const from = [value, initial].find((id) => id != null && ids.has(id));
    const c = from == null ? undefined : byId.get(from);
    return { top: c && (c.parentId ?? c.id), kind: c?.type ?? ((amount > 0 ? 'income' : 'expense') as Kind) };
  });
  const [kind, setKind] = useState<Kind>(start.kind);
  const [tab, setTab] = useState(start.top);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);

  const tabs = withSwitch ? groups[kind] : all;
  const sel = tabs.find((g) => g.top.id === tab) ?? tabs[0];
  const pool = budget ? tabs.map((g) => g.top) : tabs.flatMap((g) => [g.top, ...g.subs]); // what is in view, for chips and search
  const searching = q.trim() !== '';
  const found = searching ? searchCategories(pool, q) : [];
  const inView = new Map(pool.map((c) => [c.id, c]));
  const chips = budget || searching ? [] : [...new Set([...suggestions, ...recents])].flatMap((id) => inView.get(id) ?? []).slice(0, MAX_CHIPS);

  // While a save runs the category just tapped counts as the current one; a failure gives the old one back.
  const shown = busy && chosen !== null ? chosen : (value ?? null);
  const pick = (id: number) => {
    setChosen(id);
    onPick(id);
  };
  const step = (d: number) => sel && setTab(tabs[(tabs.indexOf(sel) + d + tabs.length) % tabs.length].top.id);

  const tiles = budget ? tabs.map((g) => g.top) : sel ? (sel.subs.length ? [sel.top, ...sel.subs] : [sel.top]) : [];
  const cur = tiles.find((c) => c.id === value); // the current tile in view: it takes focus, else the selected tab (budget: the tile of `initial`, else the first)
  const focusTile = budget ? (tiles.find((c) => c.id === initial) ?? tiles[0]) : cur;

  // `autoFocus`: a tile exists in the first commit; the selected tab only after React Aria built its list (TabLabel).
  const pending = useRef(!!autoFocus && (budget || sel !== undefined));
  useEffect(() => {
    const el = pending.current ? root.current?.querySelector<HTMLElement>('button[data-autofocus]') : null;
    if (!el) return;
    pending.current = false;
    el.focus();
  }, []);

  // Swipe on the tiles, for a finger or a pen (a mouse has the arrows): far enough and mostly sideways.
  const down = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const swipe = {
    onPointerDown: (e: PointerEvent) => {
      swiped.current = false;
      down.current = e.pointerType === 'touch' || e.pointerType === 'pen' ? { x: e.clientX, y: e.clientY } : null;
    },
    onPointerUp: (e: PointerEvent) => {
      const d = down.current;
      down.current = null;
      if (!d) return;
      const dx = e.clientX - d.x;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(e.clientY - d.y)) {
        swiped.current = true;
        step(dx < 0 ? 1 : -1);
      }
    },
    onPointerCancel: () => {
      down.current = null;
    },
  };

  const tile = (c: TreeCategory) => {
    const on = c.id === shown;
    const m = meta?.(c);
    const alone = !budget && sel !== undefined && c === sel.top && sel.subs.length > 0; // "Geen subcategorie": the top itself
    return (
      <button
        key={c.id}
        type="button"
        className="cat-pick-tile"
        data-key={'pick-' + c.id}
        data-autofocus={c === focusTile || undefined}
        aria-label={alone ? c.name + ', geen subcategorie' : undefined}
        aria-pressed={on}
        aria-disabled={disabled || undefined}
        aria-busy={(busy && chosen === c.id) || undefined}
        onClick={() => pick(c.id)}
      >
        <span className="cat-pick-tile-top">
          <CatIcon icon={c.icon} colour={c.colour} size="lg" />
          {on && <Icon name="check" size={18} stroke={3} className="cat-pick-check" />}
        </span>
        <span className="cat-pick-name">{alone ? 'Geen subcategorie' : c.name}</span>
        {m && <span className="cat-pick-meta">{m}</span>}
      </button>
    );
  };

  const row = (c: TreeCategory) => {
    const on = c.id === shown;
    const subs = all.find((g) => g.top.id === c.id)?.subs.length ?? 0;
    const m = meta?.(c);
    return (
      <button key={c.id} type="button" className="cat-pick-row" aria-pressed={on} aria-disabled={disabled || undefined} aria-busy={(busy && chosen === c.id) || undefined} onClick={() => pick(c.id)}>
        <CatIcon icon={c.icon} colour={c.colour} size="lg" />
        <span className="cat-pick-row-text">
          <span className="cat-pick-name">{c.name}</span>
          <span className="cat-pick-sub">
            {c.parentId !== null ? 'in ' + (byId.get(c.parentId)?.name ?? '') : 'Hoofdcategorie' + (subs && !budget ? ' · ' + plural(subs, 'subcategorie', 'subcategorieën') : '')}
          </span>
        </span>
        {m && <span className="cat-pick-meta">{m}</span>}
        {on && <Icon name="check" size={20} stroke={2.6} className="cat-pick-check" />}
      </button>
    );
  };

  const note = (
    <p className="cat-pick-note">{only || budget ? 'Geen passende categorieën.' : kind === 'income' ? 'Nog geen inkomstencategorieën.' : 'Nog geen uitgavencategorieën.'}</p>
  );
  const nextName = sel ? tabs[(tabs.indexOf(sel) + 1) % tabs.length].top.name : '';
  const prevName = sel ? tabs[(tabs.indexOf(sel) - 1 + tabs.length) % tabs.length].top.name : '';
  const named = labelledBy || label ? { role: 'group' as const, 'aria-labelledby': labelledBy, 'aria-label': labelledBy ? undefined : label } : {};

  let body;
  if (searching) {
    body = (
      <>
        <h3 className="cat-pick-h">Resultaten</h3>
        {found.length > 0 && (
          <div className="cat-pick-results" role="group" aria-label="Zoekresultaten" aria-busy={busy || undefined}>
            {found.map(row)}
          </div>
        )}
        {!found.length && (
          <p className="cat-pick-note cat-pick-empty">
            Geen categorie gevonden. Nieuwe categorieën maak je in{' '}
            <Link className="cat-pick-link" to="/categorieen">
              Categorieën en regels
            </Link>
            .
          </p>
        )}
      </>
    );
  } else if (budget) {
    body = tiles.length ? (
      <div className="cat-pick-grid" role="group" aria-label="Hoofdcategorieën" aria-busy={busy || undefined}>
        {tiles.map(tile)}
      </div>
    ) : (
      <p className="cat-pick-note">Alle categorieën hebben een budget.</p>
    );
  } else {
    body = (
      <>
        {chips.length > 0 && (
          <div className="cat-pick-chips" role="group" aria-labelledby={uid + '-chips'}>
            <h3 id={uid + '-chips'} className="cat-pick-h">
              Voorgesteld en recent
            </h3>
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                className="cat-pick-chip"
                aria-label={categoryLabel(c, byId)}
                aria-pressed={c.id === shown}
                aria-disabled={disabled || undefined}
                aria-busy={(busy && chosen === c.id) || undefined}
                onClick={() => pick(c.id)}
              >
                <CatEmoji icon={c.icon} />
                {c.name}
              </button>
            ))}
          </div>
        )}
        {sel ? (
          <Tabs className="cat-pick-tabs" orientation={orientation} selectedKey={String(sel.top.id)} onSelectionChange={(k) => setTab(Number(k))} keyboardActivation="automatic">
            <TabList className="cat-pick-tablist" aria-label="Hoofdcategorieën">
              {tabs.map((g) => (
                <Tab key={g.top.id} id={String(g.top.id)} className="cat-pick-tab" data-autofocus={(!cur && g === sel) || undefined}>
                  {({ isSelected }) => <TabLabel selected={isSelected} c={g.top} pending={pending} />}
                </Tab>
              ))}
            </TabList>
            <div className="cat-pick-main">
              {/* The header stays out of the TabPanel: React Aria mounts only the selected panel, and a focused arrow button or a live region inside it would be replaced. */}
              <div className="cat-pick-head">
                <CatIcon icon={sel.top.icon} colour={sel.top.colour} size="lg" />
                <div className="cat-pick-title" role="status">
                  <span className="cat-pick-name">{sel.top.name}</span>
                  <span>{sel.subs.length ? plural(sel.subs.length, 'subcategorie', 'subcategorieën') : 'geen subcategorieën'}</span>
                </div>
                {tabs.length > 1 && (
                  <>
                    <button type="button" className="cat-pick-step" aria-label="Vorige hoofdcategorie" onClick={() => step(-1)}>
                      <Icon name="back" size={20} stroke={2.4} />
                    </button>
                    <button type="button" className="cat-pick-step" aria-label="Volgende hoofdcategorie" onClick={() => step(1)}>
                      <Icon name="chevron" size={20} stroke={2.4} />
                    </button>
                  </>
                )}
              </div>
              <TabPanel id={String(sel.top.id)} className="cat-pick-panel">
                <div className="cat-pick-swipe" {...swipe}>
                  <div
                    className="cat-pick-grid"
                    aria-busy={busy || undefined}
                    onClickCapture={(e) => {
                      if (!swiped.current) return;
                      swiped.current = false; // the swipe ended on the tile it began on: that click is not a pick
                      e.stopPropagation();
                    }}
                  >
                    {tiles.map(tile)}
                  </div>
                  {!vertical && tabs.length > 1 && <span className="cat-pick-hint">Veeg opzij voor {tabs.length > 2 ? nextName + ' of ' + prevName : nextName}</span>}
                </div>
              </TabPanel>
            </div>
          </Tabs>
        ) : (
          note
        )}
      </>
    );
  }

  return (
    <div className={'cat-pick' + (vertical ? ' cat-pick--v' : '')} ref={root} {...named}>
      <div className="cat-pick-bar">
        <div className="cat-pick-search">
          <Icon name="search" size={18} stroke={2.2} />
          <label className="visually-hidden" htmlFor={uid + '-q'}>
            Zoek een categorie
          </label>
          <input id={uid + '-q'} ref={input} type="search" className="cat-pick-q" placeholder="Zoek een categorie" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && (
            <button
              type="button"
              className="cat-pick-clear"
              aria-label="Zoekopdracht wissen"
              onClick={() => {
                setQ('');
                input.current?.focus();
              }}
            >
              <Icon name="close" size={16} stroke={2.4} />
            </button>
          )}
        </div>
        {withSwitch && (
          <SegmentedControl
            aria-label="Soort"
            options={KINDS}
            value={kind}
            onChange={(k) => {
              setKind(k);
              setTab(undefined);
            }}
          />
        )}
      </div>
      <p className="visually-hidden" role="status">
        {searching ? plural(found.length, 'categorie', 'categorieën') + ' gevonden' : ''}
      </p>
      {body}
      {none && (
        <button type="button" className="cat-pick-none" aria-disabled={disabled || undefined} onClick={none.onPick}>
          Geen categorie
        </button>
      )}
    </div>
  );
}

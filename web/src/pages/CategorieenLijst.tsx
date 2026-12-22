// The list of the Categorieën tab (0.9.2-10a): search, Uitgaven | Inkomsten | Gearchiveerd, the tree with a chevron, a ⋯ menu
// and counts per row, Volgorde (up and down), the strip of suggested categories (0.9.2-10b, reworded in 1.4.1) and the archived rows with Terugzetten. The page
// owns what must survive a tab or a sheet (the expansion, Volgorde, the writes); this file only draws and asks.
// Design: plan/v0.9.2-improvements/design/Categorie-Beheer.dc.html (phone) and Desktop-Categorieen.dc.html:64-117 (desktop).
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CatIcon } from '../components/CatIcon';
import { Icon } from '../components/Icon';
import { delay, OfflineHint } from '../components/ui';
import { categoryLabel, fold, plural, suggestionId } from '../lib/categories';
import { archivedRows, listRows, ruleCounts, siblings, type ListRow } from '../lib/categoryList';
import type { Rule, Suggestion, TreeCategory } from '../lib/types';
import { SegmentedControl, type Segment } from '../ui';

type Seg = 'expense' | 'income' | 'archived';

interface Props {
  tree: TreeCategory[];
  /** The viewer's visible rules: the count per subcategory. */
  rules: Rule[];
  /** The viewer has accounts: show the transaction counts. */
  hasTx: boolean;
  desktop: boolean;
  online: boolean;
  /** The category open in the desktop panel. */
  selId: number | null;
  exp: ReadonlySet<number>;
  onToggle: (id: number) => void;
  ordering: boolean;
  onOrdering: (on: boolean) => void;
  onOpen: (c: TreeCategory) => void;
  onMenu: (c: TreeCategory) => void;
  onMove: (c: TreeCategory, dir: -1 | 1) => void;
  onRestore: (c: TreeCategory) => void;
  /** GET /api/suggestions: the first three show as a strip under the segments. */
  suggestions: Suggestion[];
  /** The suggestionId being decided, or `null`. */
  busyKey: string | null;
  /** The suggestionIds whose box "Ook een regel maken" is ticked (the page's state, shared with the Suggesties tab) and how it is ticked. */
  ruled: ReadonlySet<string>;
  onRule: (s: Suggestion, on: boolean) => void;
  /** The Suggesties tab's own `decide`: Bevestigen (categorise, a rule only with `rule`) or Negeren. */
  onDecide: (s: Suggestion, confirm: boolean, rule?: boolean) => void;
  /** "Alle suggesties": the page's tab switch. */
  onAllSuggestions: () => void;
}

const STRIP = 3;

export function CategorieenLijst(p: Props) {
  const { tree, desktop, online, ordering } = p;
  const [q, setQ] = useState('');
  const [segPicked, setSeg] = useState<Seg>('expense');
  const input = useRef<HTMLInputElement>(null);
  const archived = archivedRows(tree);
  // The last archived category came back: the segment goes with it.
  const seg: Seg = segPicked === 'archived' && !archived.length ? 'expense' : segPicked;
  const query = ordering ? '' : q;
  const needle = fold(query);
  const ruleN = ruleCounts(p.rules);
  const segments: Segment<Seg>[] = [
    { value: 'expense', label: 'Uitgaven' },
    { value: 'income', label: 'Inkomsten' },
    ...(archived.length ? [{ value: 'archived' as const, label: 'Gearchiveerd ' + archived.length }] : []),
  ];

  const row = ({ c, sub, k, n, open }: ListRow) => {
    const meta = [!sub && k ? plural(k, 'subcategorie', 'subcategorieën') : '', p.hasTx ? plural(n, 'transactie', 'transacties') : '', sub ? plural(ruleN.get(c.id) ?? 0, 'regel', 'regels') : ''].filter(Boolean).join(' · ');
    const set = siblings(tree, c);
    const at = set.findIndex((x) => x.id === c.id);
    const parent = c.parentId === null ? undefined : tree.find((x) => x.id === c.parentId);
    const mv = (dir: -1 | 1) => (
      <button
        type="button"
        className="ct-move-btn"
        data-key={(dir < 0 ? 'cup-' : 'cdown-') + c.id}
        aria-label={c.name + (dir < 0 ? ' omhoog' : ' omlaag')}
        disabled={!online || (dir < 0 ? at === 0 : at === set.length - 1)}
        onClick={() => p.onMove(c, dir)}
      >
        <Icon name={dir < 0 ? 'arrowUp' : 'arrowDown'} size={16} stroke={2.4} />
      </button>
    );
    return (
      <li key={c.id} className={'ct-row' + (sub ? ' ct-row--sub' : '')}>
        {k > 0 ? (
          <button type="button" className="ct-chevbtn" data-key={'exp-' + c.id} aria-label={'Subcategorieën van ' + c.name} aria-expanded={open} onClick={() => p.onToggle(c.id)}>
            <Icon name="chevron" size={16} stroke={2.4} />
          </button>
        ) : (
          <span className="ct-row-gap" />
        )}
        <button
          type="button"
          className="ct-crow"
          data-key={'cat-' + c.id}
          aria-pressed={desktop ? p.selId === c.id : undefined}
          onClick={() => p.onOpen(c)}
        >
          <CatIcon icon={c.icon} colour={c.colour} size={sub ? 'sm' : 'lg'} className={sub ? 'ct-cav--sub' : undefined} />
          <span className="ct-crow-main">
            <span className="ct-crow-name">{c.name}</span>
            {meta && (
              <span className="ct-crow-sub">
                <span className="visually-hidden">, </span>
                {meta}
              </span>
            )}
          </span>
          {c.saving && (
            <>
              <span className="visually-hidden">, </span>
              <span className={'ct-saving-chip' + (sub ? ' ct-saving-chip--sub' : '')} role="img" aria-label={'Telt als gespaard' + (sub && parent ? ' via ' + parent.name : '')}>
                gespaard
              </span>
            </>
          )}
        </button>
        {ordering ? (
          <span className="ct-move">
            {mv(-1)}
            {mv(1)}
          </span>
        ) : (
          <button type="button" className="ct-more" data-key={'menu-' + c.id} aria-label={'Acties voor ' + c.name} aria-haspopup="dialog" onClick={() => p.onMenu(c)}>
            <Icon name="more" size={20} stroke={3} />
          </button>
        )}
      </li>
    );
  };

  /** The first three suggestions, as on the board; the Suggesties tab keeps all of them and its explanation. */
  const strip = () => {
    const byId = new Map(tree.map((c) => [c.id, c]));
    const off = !online || p.busyKey !== null;
    return (
      <section className="ct-group ct-strip anim-in" style={delay(40)} aria-labelledby="ct-g-sugg">
        <div className="ct-group-head">
          <h2 className="label" id="ct-g-sugg">
            Voorgestelde categorieën · {p.suggestions.length}
          </h2>
        </div>
        <ul className="ct-strip-list">
          {p.suggestions.slice(0, STRIP).map((s) => {
            const c = byId.get(s.categoryId);
            if (!c) return null;
            return (
              <li key={suggestionId(s)} className="ct-strip-row">
                <CatIcon icon={c.icon} colour={c.colour} size="lg" />
                <span className="ct-strip-text">
                  <span className="ct-strip-who">{s.counterparty}</span>
                  <span className="ct-strip-note">
                    <span className="visually-hidden">Voorstel: </span>
                    <span aria-hidden="true">→ </span>
                    {categoryLabel(c, byId)} · {s.source === 'ai' ? 'Voorstel van AI' : s.seen + '×'}
                  </span>
                  {s.level === 'low' && <span className="ct-strip-note">Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.</span>}
                  <label className="ct-strip-rule">
                    <input type="checkbox" checked={p.ruled.has(suggestionId(s))} disabled={off} onChange={(e) => p.onRule(s, e.target.checked)} />
                    <span>Ook een regel maken voor {s.counterparty}</span>
                  </label>
                </span>
                <button
                  type="button"
                  className="ct-strip-yes"
                  data-key={'confirm-' + suggestionId(s)}
                  aria-label={'Bevestig voorstel voor ' + s.counterparty}
                  disabled={off}
                  aria-busy={p.busyKey === suggestionId(s) || undefined}
                  onClick={() => p.onDecide(s, true, p.ruled.has(suggestionId(s)))}
                >
                  Bevestigen
                </button>
                <button type="button" className="ct-strip-no" aria-label={'Negeren: ' + s.counterparty} disabled={off} onClick={() => p.onDecide(s, false)}>
                  <Icon name="close" size={16} stroke={2.4} />
                </button>
              </li>
            );
          })}
        </ul>
        {p.suggestions.length > STRIP && (
          <Link
            className="ct-strip-all"
            to="/categorieen?tab=suggesties"
            onClick={(e) => {
              e.preventDefault(); // the page's tab switch also clears the editor of the desktop panel
              p.onAllSuggestions();
            }}
          >
            Alle suggesties
          </Link>
        )}
      </section>
    );
  };

  const group = (type: TreeCategory['type'], title: string, ms: number) => {
    const rows = listRows(tree, type, query, p.exp);
    return (
      <section className="ct-group anim-in" style={delay(ms)} aria-labelledby={'ct-g-' + type}>
        <div className="ct-group-head">
          <h2 className="label" id={'ct-g-' + type}>
            {title}
          </h2>
        </div>
        {rows.length > 0 ? <ul className="ct-list">{rows.map(row)}</ul> : <p className="ct-none">Geen categorie gevonden.</p>}
        {needle && rows.length > 0 && (
          <p className="visually-hidden" role="status">
            {plural(rows.length, 'categorie', 'categorieën') + ' gevonden'}
          </p>
        )}
      </section>
    );
  };

  const archivedList = () => {
    const rows = archived.filter((r) => !needle || fold(r.c.name).includes(needle));
    return (
      <>
        <p className="ct-foot">Gearchiveerde categorieën blijven in je overzichten en oude transacties. Ze staan niet in de kiezer, hun regels zijn gepauzeerd en hun budget telt niet mee.</p>
        {rows.length > 0 ? (
          <ul className="ct-list" aria-label="Gearchiveerde categorieën">
            {rows.map(({ c, top, n, blocked }) => (
              <li key={c.id} className="ct-row ct-row--arch">
                <CatIcon icon={c.icon} colour={c.colour} size="lg" className="ct-cav--arch" />
                <span className="ct-crow-main">
                  <span className="ct-crow-name">{c.name}</span>
                  <span className="ct-crow-sub">{(top ? 'in ' + top.name : 'Hoofdcategorie') + (p.hasTx ? ' · ' + plural(n, 'transactie', 'transacties') : '')}</span>
                  {blocked && (
                    <span className="ct-crow-sub" id={'ct-arch-' + c.id}>
                      Zet eerst ‘{top!.name}’ terug.
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="ct-restore"
                  data-key={'restore-' + c.id}
                  aria-label={'Terugzetten: ' + c.name}
                  aria-describedby={blocked ? 'ct-arch-' + c.id : undefined}
                  disabled={!online || blocked}
                  onClick={() => p.onRestore(c)}
                >
                  Terugzetten
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ct-none">Geen categorie gevonden.</p>
        )}
      </>
    );
  };

  return (
    <>
      <div className="ct-bar">
        {ordering ? (
          <p className="ct-order-hint">Zet categorieën met de pijlen op hun plaats. De volgorde geldt voor iedereen en bepaalt de volgorde in de kiezer.</p>
        ) : (
          <div className="ct-search">
            <Icon name="search" size={18} stroke={2.2} />
            <label className="visually-hidden" htmlFor="ct-q">
              Zoek een categorie
            </label>
            <input id="ct-q" ref={input} type="search" className="ct-search-q" placeholder="Zoek een categorie" autoComplete="off" data-key="q" value={q} onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button
                type="button"
                className="ct-search-clear"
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
        )}
        <button type="button" className="ct-order" data-key="order" aria-pressed={ordering} onClick={() => p.onOrdering(!ordering)}>
          {ordering ? 'Klaar' : 'Volgorde'}
        </button>
      </div>
      {ordering && <OfflineHint action="Wijzigen" />}
      {ordering ? (
        <>
          {group('expense', 'Uitgaven', 60)}
          {group('income', 'Inkomsten', 90)}
        </>
      ) : (
        <>
          <SegmentedControl<Seg> aria-label="Soort" className="ct-kind" options={segments} value={seg} onChange={setSeg} />
          {seg !== 'archived' && p.suggestions.length > 0 && strip()}
          {seg === 'archived' ? archivedList() : group(seg, 'Alle categorieën', 60)}
        </>
      )}
    </>
  );
}

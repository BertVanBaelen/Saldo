// The receipt lines still to do, one at a time (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md, "E"): the text and the amount
// of the line, the subcategories of the chosen main category under it as chips (one tap sets it and moves on), a bar with how many are done, and
// Vorige / Volgende. Pure: the sheet owns the requests and the position.
import { useState, type ReactNode } from 'react';
import { categoryLabel } from '../lib/categories';
import { eur, MINUS } from '../lib/format';
import { isSettled } from '../lib/till';
import type { ReceiptItem, TreeCategory } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import { CategoryField } from './CategoryField';
import { CatEmoji } from './CatIcon';
import { FormActions } from './ui';

const isExpense = (c: TreeCategory) => c.type === 'expense';

export interface ReceiptStepsProps {
  /** The lines of this round, in order (a deleted line is skipped). */
  todo: ReceiptItem[];
  idx: number;
  /** The main category whose subcategories are offered; `null`: the sheet asks for it first. */
  main: number | null;
  cats: AsyncState<TreeCategory[]>;
  byId: ReadonlyMap<number, TreeCategory>;
  /** The money of the transaction in cents, negative: the "other category" drawer opens on the expense categories. */
  amount: number;
  disabled: boolean;
  /** The line whose pick is being saved. */
  saving: number | null;
  onPick: (itemId: number, categoryId: number) => void;
  onMain: (id: number | null) => void;
  onGo: (idx: number) => void;
  /** What AI says about a line, between its text and its chips. */
  aiLine: (item: ReceiptItem) => ReactNode;
  /** Leave the steps for the overview. */
  onOverview: () => void;
}

export function ReceiptSteps({ todo, idx, main, cats, byId, amount, disabled, saving, onPick, onMain, onGo, aiLine, onOverview }: ReceiptStepsProps) {
  const tree = cats.data;
  const done = todo.filter(isSettled).length;
  const cur = todo[idx];
  const [other, setOther] = useState(false); // the full picker of the current line is open
  const [seen, setSeen] = useState(cur?.id); // another line: the picker closes again
  if (cur?.id !== seen) {
    setSeen(cur?.id);
    setOther(false);
  }

  const chip = (c: TreeCategory, label: string, selected: boolean, onClick: () => void) => (
    <button key={c.id} type="button" className="rcp-chip" aria-pressed={selected} aria-disabled={disabled || undefined} onClick={() => !disabled && onClick()}>
      <CatEmoji icon={c.icon} />
      {label}
    </button>
  );

  const bar = (
    <div className="rcp-progress">
      <div className="rcp-bar" role="progressbar" aria-label="Voortgang" aria-valuemin={0} aria-valuemax={todo.length} aria-valuenow={done} aria-valuetext={done + ' van ' + todo.length + ' klaar'}>
        <span style={{ width: (todo.length ? (100 * done) / todo.length : 0) + '%' }} />
      </div>
      <span className="rcp-help">
        {done} van {todo.length} klaar
      </span>
    </div>
  );

  // No main category yet: pick it first, from the top expense categories.
  if (main === null || !byId.get(main)) {
    const tops = (tree ?? []).filter((c) => c.parentId === null && isExpense(c) && !c.archived);
    return (
      <div className="rcp-steps">
        <div className="rcp-card">
          <span className="rcp-line-name">Kies de hoofdcategorie</span>
          <span className="rcp-help">De subcategorieën ervan krijg je per regel te kiezen.</span>
          <div className="rcp-chips" role="group" aria-label="Hoofdcategorie">
            {tops.map((c) => chip(c, c.name, false, () => onMain(c.id)))}
          </div>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onOverview}>
          Naar overzicht
        </button>
      </div>
    );
  }

  if (!cur) return null;
  const mainCat = byId.get(main) as TreeCategory;
  const subs = (tree ?? []).filter((c) => c.parentId === main && !c.archived);
  const chosen = cur.categoryId;
  const last = idx === todo.length - 1;

  return (
    <div className="rcp-steps">
      {bar}
      <div className="rcp-card" data-key="step-line" tabIndex={-1}>
        <span className="rcp-help">
          Regel {idx + 1} van {todo.length}
        </span>
        <div className="rcp-line-head">
          <span className="rcp-line-text">
            <span className="rcp-line-name">{(cur.quantity > 1 ? cur.quantity + ' × ' : '') + cur.text}</span>
            {cur.discountCents !== 0 && (
              <span className="rcp-calc">
                <span className="mono">{eur(cur.cents) + ' ' + MINUS + ' ' + eur(-cur.discountCents) + ' korting = ' + eur(cur.netCents)}</span>
                {cur.discountText && <span>{cur.discountText}</span>}
              </span>
            )}
            {cur.source === 'gelijkaardig' && !isSettled(cur) && <span className="rcp-src">voorstel</span>}
          </span>
          <span className="mono rcp-cents">{eur(cur.netCents)}</span>
        </div>
        {aiLine(cur)}
        <div className="rcp-chips" role="group" aria-label={'Subcategorie van ' + cur.text}>
          {subs.map((c) => chip(c, c.name, chosen === c.id, () => onPick(cur.id, c.id)))}
          {chip(mainCat, subs.length ? 'Geen subcategorie' : mainCat.name, chosen === mainCat.id, () => onPick(cur.id, mainCat.id))}
          <button type="button" className="rcp-chip rcp-chip--plain" aria-expanded={other} aria-disabled={disabled || undefined} onClick={() => !disabled && setOther(!other)}>
            Andere categorie…
          </button>
        </div>
        {other && (
          <CategoryField
            tree={tree}
            error={cats.error}
            onRetry={cats.reload}
            amount={amount}
            only={isExpense}
            value={chosen}
            label={'Categorie van ' + cur.text}
            onPick={(id) => onPick(cur.id, id)}
            disabled={disabled}
            busy={saving === cur.id}
          />
        )}
        {chosen !== null && !subs.some((c) => c.id === chosen) && chosen !== mainCat.id && <span className="rcp-help">Gekozen: {byId.get(chosen) ? categoryLabel(byId.get(chosen) as TreeCategory, byId) : '–'}</span>}
      </div>
      <div className="rcp-main">
        <span className="rcp-help">Hoofdcategorie: {mainCat.name}</span>
        <button type="button" className="rcp-link" onClick={() => onMain(null)}>
          Wijzig
        </button>
      </div>
      <FormActions>
        <button type="button" className="btn btn--secondary" disabled={idx === 0} onClick={() => onGo(idx - 1)}>
          Vorige
        </button>
        {last ? (
          <button type="button" className="btn btn--primary" onClick={onOverview}>
            Klaar
          </button>
        ) : (
          <button type="button" className="btn btn--primary" onClick={() => onGo(idx + 1)}>
            Volgende
          </button>
        )}
      </FormActions>
      <button type="button" className="rcp-link rcp-link--center" onClick={onOverview}>
        Naar overzicht
      </button>
    </div>
  );
}

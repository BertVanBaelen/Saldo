// The category field (phase 0.9.2-5a): the current category on a 62 px button, up to two suggestion pills under it, and the
// CategoryDrawer it opens (a Sheet on a phone, a popover on desktop). Option B of plan/v0.9.2-improvements/design/.
// Pure like the panel: the owner saves (`onPick`) and says what a pick is while `busy` or `disabled`.
import { useEffect, useMemo, useRef, useState } from 'react';
import { categoryLabel, offered } from '../lib/categories';
import { useRecentCategories } from '../lib/recentCategories';
import { CategoryDrawer } from './CategoryDrawer';
import { CategoryPicker, type CategoryPickerProps } from './CategoryPicker';
import { CatEmoji, CatIcon } from './CatIcon';
import './CategoryField.css';

const MAX_PILLS = 2;

export interface CategoryFieldProps extends Pick<CategoryPickerProps, 'tree' | 'error' | 'onRetry' | 'amount' | 'value' | 'onPick' | 'only' | 'disabled' | 'busy' | 'none' | 'suggestions'> {
  /** The head of the pills: "Voorstel", or "Meestal" for a recurring item. */
  suggestionLabel?: string;
  /** What the field says without a category. */
  empty?: { title: string; sub: string };
  /** Names the field for a screen reader: "<label>: <category>". */
  label?: string;
  /** Rendered as data-key on the button (the app uses it to move focus). */
  dataKey?: string;
  /** The title of the drawer. */
  title?: string;
  /** The drawer starts open (the item sheet's "Kies…" from "Zonder categorie"). */
  defaultOpen?: boolean;
}

export function CategoryField({
  tree, error, onRetry, amount, value, onPick, only, disabled, busy, none, suggestions = [], suggestionLabel = 'Voorstel',
  empty = { title: 'Kies een categorie', sub: 'Nog niet gecategoriseerd' }, label = 'Categorie', dataKey, title, defaultOpen,
}: CategoryFieldProps) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { remember } = useRecentCategories();
  const byId = useMemo(() => new Map((tree ?? []).map((c) => [c.id, c])), [tree]);
  const live = useMemo(() => new Map(offered(tree ?? [], only).map((c) => [c.id, c])), [tree, only]);

  // Starts closed and opens from an effect: a drawer that is a Sheet registers below the Sheet that holds this field when both mount in one commit (see CategoryDrawer).
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, []);

  // Loading, a failure and an empty tree: the panel's own skeleton, error and empty state instead of the button.
  if (!tree?.length) return <CategoryPicker tree={tree} error={error} onRetry={onRetry} amount={amount} value={value} onPick={onPick} />;

  // While a save runs the category just tapped counts as the current one; a failure gives the old one back.
  const shown = busy && chosen !== null ? chosen : (value ?? null);
  const cur = shown !== null ? byId.get(shown) : undefined;
  const hasSubs = cur ? tree.some((c) => c.parentId === cur.id && !c.archived) : false;
  const path = cur ? categoryLabel(cur, byId) : empty.title;
  const sub = !cur
    ? empty.sub
    : cur.archived
      ? 'Gearchiveerd · kies een andere'
      : cur.parentId !== null
        ? (byId.get(cur.parentId)?.name ?? '')
        : hasSubs
          ? cur.name + ' · geen subcategorie'
          : 'Hoofdcategorie';
  const pills = [...new Set(suggestions)].filter((id) => id !== shown && live.has(id)).slice(0, MAX_PILLS);
  const pick = (id: number) => {
    setChosen(id);
    onPick(id);
  };

  return (
    <div className="cat-field-wrap">
      <button
        ref={button}
        type="button"
        className="cat-field"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label + ': ' + path}
        aria-busy={busy || undefined}
        data-key={dataKey}
        onClick={() => {
          button.current?.focus(); // Safari does not focus a button on click, and focus must come back to it
          setOpen(!open);
        }}
      >
        {cur ? <CatIcon icon={cur.icon} colour={cur.colour} size="lg" /> : <span className="cat-field-none" aria-hidden="true" />}
        <span className="cat-field-text">
          <span className="cat-field-name">{cur ? cur.name : empty.title}</span>
          <span className="cat-field-sub">{sub}</span>
        </span>
        <span className="cat-field-act">{cur ? 'Wijzig' : 'Kies'}</span>
      </button>
      {pills.length > 0 && (
        <div className="cat-field-sug">
          <span className="cat-field-head">{suggestionLabel}:</span>
          {pills.map((id) => {
            const c = live.get(id)!;
            return (
              <button
                key={id}
                type="button"
                className="cat-field-pill"
                aria-label={suggestionLabel + ': ' + categoryLabel(c, byId)}
                aria-disabled={disabled || undefined}
                onClick={() => {
                  pick(id);
                  if (!disabled) remember(id);
                }}
              >
                <CatEmoji icon={c.icon} />
                {c.name}
              </button>
            );
          })}
        </div>
      )}
      <CategoryDrawer
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        title={title}
        tree={tree}
        amount={amount}
        value={value}
        only={only}
        disabled={disabled}
        busy={busy}
        none={none}
        suggestions={suggestions}
        onPick={pick}
      />
    </div>
  );
}

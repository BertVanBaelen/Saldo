// The dialogs behind the ⋯ menu (0.9.2-11): where to move, copy or demote a category (a plain list of main categories), merge and delete
// (the category picker's panel for the target), and the one shared name clash. Each is the content of the page's one Sheet, never a
// second one; each sends its own request, says what it does with the viewer's own numbers only (lib/categoryOps.ts) and hands the result to
// the page (`onDone`), which toasts, reloads and moves the focus. Design: plan/v0.9.2-improvements/design/Categorie-Beheer(-2).dc.html.
import { useCallback, useId, useState, type ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import { CatIcon } from '../components/CatIcon';
import { CategoryPicker } from '../components/CategoryPicker';
import { useSheetClose } from '../components/Sheet';
import { FormActions, FormError, OfflineHint } from '../components/ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { catColours, categoryLabel } from '../lib/categories';
import {
  clashHint, clashText, clashTitle, copyLines, defaultName, deleteLines, deleteQuestion, demoteLines, findClash, mergeLines, mergeNote, moveLines, neighbour, renameNote, SPLIT_REFUSED, undoMove,
  type ClashMode, type Ctx, type Outcome, type PickMode,
} from '../lib/categoryOps';
import { categoryEmoji } from '../lib/emoji';
import type { SavedBudget } from '../lib/planning';
import type { Rule, TreeCategory } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { Err, Head, invalid } from './CategorieenEditors';

interface Props {
  cat: TreeCategory;
  tree: TreeCategory[];
  /** The viewer's visible rules (the count in the lines). */
  rules: Rule[];
  /** The viewer has accounts: the lines show transaction counts. */
  hasTx: boolean;
  onClose: () => void;
  onDone: (o: Outcome) => void;
}

/** The viewer's budgets of every account they see (not the app's scope: "Persoonlijk" would miss the shared ones); none while it loads or fails. */
function useBudgets(on: boolean): SavedBudget[] {
  const b = useAsync((signal) => (on ? api.planningBudgets('alles', signal) : Promise.resolve({ budgets: [] as SavedBudget[] })), [on]);
  return b.data?.budgets ?? [];
}

/** A refusal of the server (a 4xx) shows in the dialog; anything else is a toast. */
const refused = (e: unknown) => (e instanceof ApiError && e.status >= 400 && e.status < 500 ? e.message : null);

interface FrameProps {
  cat: TreeCategory;
  tree: TreeCategory[];
  title: string;
  /** The delete dialog: a red trash instead of the category's emoji. */
  danger?: boolean;
  ok: { label: string; busy: boolean; disabled?: boolean; danger?: boolean; run: () => void };
  err?: string | null;
  onClose: () => void;
  children: ReactNode;
}

/** The head, the content, Annuleren and the button that does it, and the offline line. */
function Frame({ cat: c, tree, title, danger, ok, err, onClose, children }: FrameProps) {
  const { online } = useApp();
  const close = useSheetClose() ?? onClose;
  const parent = c.parentId === null ? undefined : tree.find((x) => x.id === c.parentId);
  const head = danger ? { look: { bg: 'var(--negSoft)', fg: 'var(--negText)' }, icon: 'trash' as const } : { look: catColours((parent ?? c).colour), emoji: categoryEmoji(c.icon) };
  return (
    <div className="ct-editor">
      <Head {...head} title={title} sub={parent ? 'in ' + parent.name : 'Hoofdcategorie'} inSheet onClose={onClose} />
      {children}
      {err && (
        <FormError>
          {err}
        </FormError>
      )}
      <FormActions>
        <button type="button" className="ct-btn ct-btn--ghost" data-key="cancel" onClick={close}>
          Annuleren
        </button>
        <button type="button" className={'ct-btn ' + (ok.danger ? 'ct-btn--dangerfill' : 'ct-btn--primary')} data-key="ok" disabled={!online || ok.busy || ok.disabled} aria-busy={ok.busy || undefined} onClick={ok.run}>
          {ok.label}
        </button>
      </FormActions>
      <OfflineHint action="Opslaan" />
    </div>
  );
}

const Lines = ({ lines }: { lines: string[] }) =>
  lines.length > 0 ? (
    <div className="ct-impact">
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  ) : null;

function Radio({ name, value, on, disabled, title, note, onPick }: { name: string; value: string; on: boolean; disabled?: boolean; title: string; note: string; onPick: () => void }) {
  return (
    <div className={'ct-radio-box' + (on ? ' is-on' : '')}>
      <label className="ct-radio">
        <input type="radio" name={name} value={value} checked={on} disabled={disabled} onChange={onPick} data-key={'to-' + value} />
        <span className="ct-radio-text">
          <span className="ct-radio-title">{title}</span>
          <span className="ct-radio-sub">{note}</span>
        </span>
      </label>
    </div>
  );
}

const OK: Record<ClashMode, string> = { move: 'Verplaatsen', copy: 'Kopiëren', demote: 'Onderbrengen', promote: 'Maak hoofdcategorie', restore: 'Terugzetten' };
const TITLE: Record<PickMode, string> = { move: ' verplaatsen naar…', copy: ' kopiëren naar…', demote: ' onderbrengen in…' };

// ---------- Verplaats naar…, Kopieer naar…, Maak subcategorie van… ----------

/** A plain list of the main categories of the same type; the current one is greyed. A target with the name already goes on to the clash dialog. */
export function PickDialog({ mode, cat: c, tree, rules, hasTx, onClash, onClose, onDone }: Props & { mode: PickMode; onClash: (target: number) => void }) {
  const { toast, today } = useApp();
  const budgets = useBudgets(mode === 'demote');
  const [to, setTo] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const cur = c.parentId ?? c.id;
  const choices = tree.filter((x) => x.parentId === null && !x.archived && x.type === c.type);
  const target = tree.find((x) => x.id === to);
  const clash = target ? findClash(tree, c, mode, target.id) : null;
  const ctx: Ctx = { tree, rules, budgets, month: today.slice(0, 7), hasTx };
  const lines = !target ? [] : mode === 'move' ? moveLines(ctx, c, target) : mode === 'copy' ? copyLines(tree, c) : demoteLines(ctx, c, target);

  const go = () =>
    run(async () => {
      if (!target) return;
      if (clash) return onClash(target.id);
      setErr(null);
      try {
        if (mode === 'copy') {
          const made = await api.createCategory({ name: c.name, parentId: target.id, ...(c.icon ? { icon: c.icon } : {}) });
          onDone({ text: c.name + ' gekopieerd naar ' + target.name, next: made.id, open: target.id });
        } else {
          await api.updateCategory(c.id, { parentId: target.id });
          onDone(
            mode === 'move'
              ? { text: c.name + ' verplaatst naar ' + target.name, undo: undoMove(c), next: c.id, open: target.id }
              : { text: c.name + ' is nu een subcategorie van ' + target.name, next: c.id, open: target.id },
          );
        }
      } catch (e) {
        const msg = refused(e);
        if (msg) setErr(msg);
        else toast(errorMessage(e));
      }
    });

  return (
    <Frame cat={c} tree={tree} title={c.name + TITLE[mode]} err={err} onClose={onClose} ok={{ label: OK[mode], busy, disabled: !target, run: () => void go() }}>
      <div className="ct-choices" role="group" aria-label="Hoofdcategorie">
        {choices.map((x) => {
          const subs = tree.filter((s) => s.parentId === x.id && !s.archived).length;
          return (
            <button key={x.id} type="button" className="ct-choice" data-key={'to-' + x.id} aria-pressed={to === x.id} disabled={x.id === cur} onClick={() => setTo(x.id)}>
              <CatIcon icon={x.icon} colour={x.colour} size="lg" />
              <span className="ct-choice-name">{x.name}</span>
              <span className="ct-choice-note">{x.id === cur ? 'huidige' : subs + ' sub'}</span>
            </button>
          );
        })}
      </div>
      {clash && <p className="ct-warn">{clashHint(mode, clash)}</p>}
      {target ? <Lines lines={lines} /> : <p className="ct-help">Kies een hoofdcategorie.</p>}
    </Frame>
  );
}

// ---------- Samenvoegen met… ----------

/** "Kies wat overblijft": the picker's panel for the target. A main category with subcategories merges into a main category only (the server's rule). */
export function MergeDialog({ cat: c, tree, rules, hasTx, onClose, onDone }: Props) {
  const { toast, today } = useApp();
  const budgets = useBudgets(c.parentId === null);
  const [to, setTo] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const topOnly = tree.some((x) => x.parentId === c.id && !x.archived);
  // Live, of the same type (the panel leaves out the archived), not the category itself nor anything in its branch.
  const only = useCallback((x: TreeCategory) => x.type === c.type && x.id !== c.id && x.parentId !== c.id && (!topOnly || x.parentId === null), [c, topOnly]);
  const target = tree.find((x) => x.id === to);

  const go = () =>
    run(async () => {
      if (!target) return;
      setErr(null);
      try {
        await api.mergeCategory(c.id, target.id);
        onDone({ text: c.name + ' samengevoegd met ' + target.name, next: target.id, open: target.parentId ?? undefined });
      } catch (e) {
        const msg = refused(e);
        if (msg) setErr(msg);
        else toast(errorMessage(e));
      }
    });

  return (
    <Frame cat={c} tree={tree} title={c.name + ' samenvoegen met…'} err={err} onClose={onClose} ok={{ label: 'Samenvoegen', busy, disabled: !target, run: () => void go() }}>
      <span className="ct-q">Kies wat overblijft</span>
      <CategoryPicker tree={tree} amount={c.type === 'income' ? 1 : -1} value={to} onPick={setTo} only={only} initial={c.parentId ?? undefined} label="Kies wat overblijft" />
      {target ? <Lines lines={mergeLines({ tree, rules, budgets, month: today.slice(0, 7), hasTx }, c, target)} /> : <p className="ct-help">Kies de categorie die overblijft.</p>}
    </Frame>
  );
}

// ---------- Verwijderen ----------

/** Where the transactions go: "Niet gecategoriseerd" (the default, as the board recommends) or another category. A top goes with its subcategories. */
export function DeleteDialog({ cat: c, tree, rules, hasTx, onClose, onDone }: Props) {
  const { toast, today } = useApp();
  const budgets = useBudgets(c.parentId === null);
  const [to, setTo] = useState<'none' | 'other'>('none');
  const [pick, setPick] = useState<number | null>(null);
  /** The server refused "none": a split part uses the category. Only the other option is left. */
  const [noNone, setNoNone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const group = useId();
  const only = useCallback((x: TreeCategory) => x.type === c.type && x.id !== c.id && x.parentId !== c.id, [c]);
  const byId = new Map(tree.map((x) => [x.id, x]));
  const target = to === 'other' ? (byId.get(pick ?? -1) ?? null) : null;

  const go = () =>
    run(async () => {
      if (to === 'other' && !target) return;
      setErr(null);
      try {
        await api.deleteCategory(c.id, target ? target.id : 'none');
        onDone({ text: c.name + ' verwijderd', next: target?.id ?? neighbour(tree, c), open: target?.parentId ?? undefined });
      } catch (e) {
        if (e instanceof ApiError && e.message === SPLIT_REFUSED) {
          setErr(e.message);
          setTo('other');
          setNoNone(true);
        } else {
          const msg = refused(e);
          if (msg) setErr(msg);
          else toast(errorMessage(e));
        }
      }
    });

  return (
    <Frame cat={c} tree={tree} danger title={c.name + ' verwijderen?'} err={err} onClose={onClose} ok={{ label: 'Verwijderen', danger: true, busy, disabled: to === 'other' && !target, run: () => void go() }}>
      <p className="ct-help ct-help--text">{deleteQuestion(tree, c, hasTx)}</p>
      <div className="ct-radios" role="radiogroup" aria-label="Waar gaan de transacties naartoe?">
        <Radio name={group} value="none" on={to === 'none'} disabled={noNone} title="Niet gecategoriseerd" note="Ze komen bij Te categoriseren in Transacties" onPick={() => setTo('none')} />
        <Radio name={group} value="other" on={to === 'other'} title="Naar een andere categorie" note={target ? categoryLabel(target, byId) : 'Kies hieronder een categorie'} onPick={() => setTo('other')} />
      </div>
      {to === 'other' && <CategoryPicker tree={tree} amount={c.type === 'income' ? 1 : -1} value={pick} onPick={setPick} only={only} initial={c.parentId ?? undefined} label="Kies de categorie" />}
      <Lines lines={deleteLines({ tree, rules, budgets, month: today.slice(0, 7), hasTx }, c, target)} />
    </Frame>
  );
}

// ---------- The name clash ----------

/**
 * The one flow for a name the target already has (move, copy, promote, demote, restore): Samenvoegen into the one that is there, or
 * Andere naam. A copy has nothing to merge, so it offers the new name only; the server's refusal (a race) shows at the field.
 */
export function ClashDialog({ mode, target, cat: c, tree, rules, hasTx, onClose, onDone }: Props & { mode: ClashMode; target: number | null }) {
  const { toast, today } = useApp();
  const k = findClash(tree, c, mode, target);
  const budgets = useBudgets(c.parentId === null && !c.archived && !!k?.canMerge);
  const [choice, setChoice] = useState<'merge' | 'rename'>(k?.canMerge ? 'merge' : 'rename');
  const [name, setName] = useState(k ? defaultName(c, k) : c.name);
  const [err, setErr] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const group = useId();
  const field = useId();

  if (!k) {
    // The other category went away meanwhile: nothing clashes any more.
    return (
      <Frame cat={c} tree={tree} title={c.name} onClose={onClose} ok={{ label: 'Sluiten', busy: false, run: onClose }}>
        <p className="ct-help ct-help--text">De naam is intussen vrijgekomen. Probeer het opnieuw.</p>
      </Frame>
    );
  }
  const level = k.level?.name ?? '';
  const merging = choice === 'merge';

  const go = () =>
    run(async () => {
      setErr(null);
      const nn = name.trim();
      if (!merging && !nn) return setErr('Geef de categorie een naam.');
      try {
        if (merging) {
          await api.mergeCategory(c.id, k.existing.id);
          onDone({ text: c.name + ' samengevoegd met ' + k.existing.name, ...(mode === 'restore' ? {} : { next: k.existing.id, open: k.existing.parentId ?? undefined }) });
        } else if (mode === 'copy') {
          const made = await api.createCategory({ name: nn, parentId: target!, ...(c.icon ? { icon: c.icon } : {}) });
          onDone({ text: nn + ' gekopieerd naar ' + level, next: made.id, open: target! });
        } else if (mode === 'restore') {
          await api.updateCategory(c.id, { archived: false, name: nn });
          onDone({ text: nn + ' teruggezet' });
        } else if (mode === 'promote') {
          await api.updateCategory(c.id, { parentId: null, name: nn });
          onDone({ text: nn + ' is nu een hoofdcategorie', undo: undoMove(c, true), next: c.id });
        } else {
          await api.updateCategory(c.id, { parentId: target, name: nn });
          onDone(
            mode === 'move'
              ? { text: nn + ' verplaatst naar ' + level, undo: undoMove(c, true), next: c.id, open: target! }
              : { text: nn + ' is nu een subcategorie van ' + level, next: c.id, open: target! },
          );
        }
      } catch (e) {
        const msg = refused(e);
        if (msg && !merging) setErr(msg);
        else if (msg) toast(msg);
        else toast(errorMessage(e));
      }
    });

  return (
    <Frame cat={c} tree={tree} title={clashTitle(k)} onClose={onClose} ok={{ label: merging ? 'Samenvoegen' : OK[mode], busy, run: () => void go() }}>
      <p className="ct-help ct-help--text">{clashText(tree, c, mode, k, hasTx)}</p>
      {k.canMerge && (
        <div className="ct-radios" role="radiogroup" aria-label="Wat wil je doen?">
          <Radio name={group} value="merge" on={merging} title="Samenvoegen" note={mergeNote(k)} onPick={() => setChoice('merge')} />
          <Radio name={group} value="rename" on={!merging} title="Andere naam" note={renameNote(k)} onPick={() => setChoice('rename')} />
        </div>
      )}
      {!merging && (
        <div className="ct-field">
          <label className="ct-label" htmlFor={field}>
            Nieuwe naam
          </label>
          <input
            className="input"
            id={field}
            autoComplete="off"
            maxLength={60}
            value={name}
            data-key="name"
            onChange={(e) => {
              setName(e.target.value);
              setErr(null);
            }}
            {...invalid(field + '-err', err)}
          />
          <Err id={field + '-err'} msg={err} />
        </div>
      )}
      {merging && <Lines lines={mergeLines({ tree, rules, budgets, month: today.slice(0, 7), hasTx }, c, k.existing)} />}
    </Frame>
  );
}

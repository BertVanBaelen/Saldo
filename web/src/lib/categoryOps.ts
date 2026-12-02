// The pure part of the category dialogs (0.9.2-11): the name clash, the lines that say what a move, merge or delete does, the toast
// outcome and the undo records. Every number is the viewer's own (the tree's `count`, the visible rules, the budgets of
// `GET /api/planning/budgets?scope=alles`); nothing here knows what the operation did to rows of others, the dialogs say that without numbers.
import { categoryLabel, plural } from './categories';
import { siblings } from './categoryList';
import { eur0 } from './format';
import type { SavedBudget } from './planning';
import { amountInEffect } from './planningImpact';
import type { CategoryPatch, Rule, TreeCategory } from './types';

/** The server's refusal of `moveTo=none` while a split part uses the category (`ledger/categories.go`, RemoveCategory); the delete dialog recognises it by this text. */
export const SPLIT_REFUSED = 'Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie.';

/** Said in the dialogs without a number: the viewer cannot count what the others have. */
export const OTHERS = {
  transactions: 'Transacties op rekeningen die je niet ziet, gaan ook mee.',
  rulesMove: 'Regels van anderen gaan ook mee.',
  rulesDelete: 'Regels van anderen worden ook verwijderd.',
  budgetsAdd: 'Budgetten op rekeningen die je niet ziet, worden ook opgeteld.',
  budgetsGo: 'Budgetten op rekeningen die je niet ziet, vervallen ook.',
  reports: 'Eerdere maanden in Overzicht volgen de nieuwe indeling.',
} as const;

export type PickMode = 'move' | 'copy' | 'demote';
export type ClashMode = PickMode | 'promote' | 'restore';

/** An exact inverse, sent as a new request (never a rollback). */
export interface Undo {
  id: number;
  patch: CategoryPatch;
}

/** What a dialog or action hands the page: the toast and what to reload, show and focus. */
export interface Outcome {
  /** The toast; with `undo` it carries "Ongedaan maken" and is the last toast of the action. */
  text: string;
  undo?: Undo;
  /** The category the desktop panel shows and the focus goes to; `null`: none is left (the tab). Left out: the panel stays as it was (a restore). */
  next?: number | null;
  /** A top to open so the row of a category that moved or appeared is there. */
  open?: number;
  /** The focus key when it is not the row of `next`. */
  focus?: string;
}

/** A move or a promote (and the same with a new name after a clash): back under the old parent, where it lands last. */
export const undoMove = (before: TreeCategory, renamed = false): Undo => ({ id: before.id, patch: { parentId: before.parentId, ...(renamed ? { name: before.name } : {}) } });
export const undoRename = (before: TreeCategory): Undo => ({ id: before.id, patch: { name: before.name } });
export const undoArchive = (c: TreeCategory): Undo => ({ id: c.id, patch: { archived: false } });
/** A save whose only change is the name (the one save with an undo). */
export const onlyName = (patch: CategoryPatch) => Object.keys(patch).length === 1 && 'name' in patch;

export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// The server compares names case-insensitively, with white space collapsed (`cleanName`).
const clean = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** The live category a move, copy, promote, demote or restore of `c` meets by name. */
export interface Clash {
  existing: TreeCategory;
  /** The main category the name clashes under; `null`: among the main categories (they share one level, whatever their type). */
  level: TreeCategory | null;
  /** Samenvoegen is offered: not for a copy (nothing to merge) and not when the types differ (the server refuses it). */
  canMerge: boolean;
}

export function findClash(tree: TreeCategory[], c: TreeCategory, mode: ClashMode, target: number | null): Clash | null {
  const parent = mode === 'promote' ? null : mode === 'restore' ? c.parentId : target;
  const existing = tree.find((x) => !x.archived && x.id !== c.id && x.parentId === parent && clean(x.name) === clean(c.name));
  if (!existing) return null;
  return { existing, level: parent === null ? null : (tree.find((x) => x.id === parent) ?? null), canMerge: mode !== 'copy' && existing.type === c.type };
}

/** The viewer's own transactions in a category and, for a top, in all its subcategories (an archived one goes along). */
export const branchCount = (tree: TreeCategory[], c: TreeCategory) => c.count + tree.filter((x) => x.parentId === c.id).reduce((n, x) => n + x.count, 0);

/** How many of the viewer's visible rules point at the category or one of its subcategories. */
export function branchRules(tree: TreeCategory[], rules: Rule[], c: TreeCategory): number {
  const ids = new Set([c.id, ...tree.filter((x) => x.parentId === c.id).map((x) => x.id)]);
  return rules.filter((r) => ids.has(r.categoryId)).length;
}

/** After `c` left its place (archived, deleted): the next sibling, else the previous one, else its top; `null` for a lone top. */
export function neighbour(tree: TreeCategory[], c: TreeCategory): number | null {
  const set = siblings(tree, c);
  const i = set.findIndex((x) => x.id === c.id);
  return (set[i + 1] ?? set[i - 1])?.id ?? c.parentId;
}

// ---------- Budget ----------

/**
 * The budget of a category in `month` per account, as the engine's `BudgetFor` reads it: the row with the greatest `fromMonth` up to it;
 * `null` for "no budget, use the average". Only accounts that have a row for the category are in it.
 */
export function budgetNow(rows: SavedBudget[], categoryId: number, month: string): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const r of rows) if (r.categoryId === categoryId && !out.has(r.accountId)) out.set(r.accountId, amountInEffect(rows, r.accountId, categoryId, month));
  return out;
}

const some = (m: Map<number, number | null>) => [...m.values()].some((v) => v !== null);

/**
 * What a merge or a demote does to the budgets of the accounts the viewer sees (0.9.2-7): both sides with an amount add up, a side
 * without one makes the result "use the average" (an average is not a budget of 0), the budget of an archived source is not brought
 * back, a subcategory has none, and a receiver that cannot hold one (income, saving) drops the source's.
 */
export function budgetLines(rows: SavedBudget[], month: string, tree: TreeCategory[], c: TreeCategory, into: TreeCategory): string[] {
  if (c.parentId !== null || c.archived) return [];
  const top = into.parentId === null ? into : tree.find((x) => x.id === into.parentId);
  if (!top) return [];
  const mine = budgetNow(rows, c.id, month);
  if (top.type !== 'expense' || top.saving) return some(mine) ? ['Het budget van ' + c.name + ' vervalt.'] : [];
  const theirs = budgetNow(rows, top.id, month);
  let a = 0;
  let b = 0;
  let both = false;
  let lostMine = false;
  let lostTheirs = false;
  for (const acc of new Set([...mine.keys(), ...theirs.keys()])) {
    const s = mine.get(acc) ?? null;
    const r = theirs.get(acc) ?? null;
    if (s !== null && r !== null) {
      a += r;
      b += s;
      both = true;
    } else if (s !== null) lostMine = true;
    else if (r !== null) lostTheirs = true;
  }
  const lost = [lostMine && c.name, lostTheirs && top.name].filter(Boolean).join(' en ');
  return [
    ...(both ? ['Het budget van ' + c.name + ' wordt opgeteld bij dat van ' + top.name + ': ' + eur0(a) + ' + ' + eur0(b) + ' = ' + eur0(a + b) + ' per maand, vanaf deze maand.'] : []),
    ...(lost ? ['Het budget van ' + lost + ' vervalt, het gemiddelde geldt.'] : []),
  ];
}

/** The budget a delete takes away, summed over the accounts the viewer sees, in cents; `0` for none. */
export function budgetGone(rows: SavedBudget[], month: string, c: TreeCategory): number {
  return c.parentId !== null || c.archived ? 0 : [...budgetNow(rows, c.id, month).values()].reduce<number>((n, v) => n + (v ?? 0), 0);
}

// ---------- Lines of the dialogs ----------

export interface Ctx {
  tree: TreeCategory[];
  rules: Rule[];
  budgets: SavedBudget[];
  month: string;
  hasTx: boolean;
}

const verb = (n: number) => (n === 1 ? 'gaat' : 'gaan');

/** "Jouw 12 transacties gaan mee." and "Jouw 2 regels gaan mee."; a sentence with no number is left out. */
function mine(x: Ctx, c: TreeCategory, to?: string): string[] {
  const n = branchCount(x.tree, c);
  const k = branchRules(x.tree, x.rules, c);
  return [
    ...(x.hasTx && n ? ['Jouw ' + plural(n, 'transactie', 'transacties') + ' ' + verb(n) + (to ? ' naar ' + to : ' mee') + '.'] : []),
    ...(k ? ['Jouw ' + plural(k, 'regel', 'regels') + ' ' + verb(k) + ' mee.'] : []),
  ];
}

const holds = (t?: TreeCategory) => !!t && t.type === 'expense' && !t.saving;
const byIdOf = (tree: TreeCategory[]) => new Map(tree.map((c) => [c.id, c]));

/** Verplaats naar…: a subcategory under another main category. */
export function moveLines(x: Ctx, c: TreeCategory, to: TreeCategory): string[] {
  const from = x.tree.find((t) => t.id === c.parentId);
  return [
    ...mine(x, c),
    ...(from && holds(from) && holds(to) ? ['Telde mee in het budget van ' + from.name + ', voortaan in dat van ' + to.name + '.'] : []),
    OTHERS.reports,
    OTHERS.transactions,
    OTHERS.rulesMove,
  ];
}

/** Kopieer naar…: nothing moves and no budget is copied. */
export const copyLines = (tree: TreeCategory[], c: TreeCategory): string[] => [
  'Nieuwe, lege subcategorie met dezelfde naam en emoji.',
  'Transacties en regels blijven bij ' + categoryLabel(c, byIdOf(tree)) + '.',
];

/** Maak subcategorie van…: a main category (without live subcategories) under another one. */
export const demoteLines = (x: Ctx, c: TreeCategory, to: TreeCategory): string[] => [
  ...mine(x, c),
  ...budgetLines(x.budgets, x.month, x.tree, c, to),
  OTHERS.reports,
  OTHERS.transactions,
  OTHERS.rulesMove,
  ...(c.parentId === null && !c.archived ? [OTHERS.budgetsAdd] : []),
];

/** Samenvoegen met…: `c` disappears into `to`. */
export const mergeLines = (x: Ctx, c: TreeCategory, to: TreeCategory): string[] => [
  c.name + ' verdwijnt.',
  ...mine(x, c, categoryLabel(to, byIdOf(x.tree))),
  ...budgetLines(x.budgets, x.month, x.tree, c, to),
  OTHERS.reports,
  OTHERS.transactions,
  OTHERS.rulesMove,
  ...(c.parentId === null && !c.archived ? [OTHERS.budgetsAdd] : []),
];

/** What a delete costs besides the transactions, which go where the picker says. `target`: null for "Niet gecategoriseerd". */
export function deleteLines(x: Ctx, c: TreeCategory, target: TreeCategory | null): string[] {
  const k = branchRules(x.tree, x.rules, c);
  const gone = budgetGone(x.budgets, x.month, c);
  const loss = [k ? 'Jouw ' + plural(k, 'regel', 'regels') + ' ' + (k === 1 ? 'wordt' : 'worden') + ' verwijderd' : '', gone ? (k ? 'het budget van ' + eur0(gone) + ' vervalt' : 'Het budget van ' + eur0(gone) + ' vervalt') : ''].filter(Boolean).join(', ');
  return [
    ...(loss ? [loss + '.'] : []),
    OTHERS.transactions,
    OTHERS.rulesDelete,
    ...(c.parentId === null ? [OTHERS.budgetsGo] : []),
    'Terugkerende posten van ' + c.name + (target ? ' gaan mee naar ' + categoryLabel(target, byIdOf(x.tree)) : ' krijgen geen categorie') + '.',
  ];
}

/** The head of the delete dialog: the viewer's own transactions of the category and its live subcategories. */
export function deleteQuestion(tree: TreeCategory[], c: TreeCategory, hasTx: boolean): string {
  const n = hasTx ? branchCount(tree, c) : 0;
  if (!n) return 'Je hebt geen transacties in ' + c.name + '. Kies waar die van andere gebruikers naartoe gaan.';
  const subs = tree.filter((x) => x.parentId === c.id && !x.archived).length;
  return 'Jouw ' + plural(n, 'transactie', 'transacties') + ' in ' + c.name + (subs ? ' en ' + (subs === 1 ? 'zijn subcategorie' : 'zijn ' + subs + ' subcategorieën') : '') + ' moeten ergens heen.';
}

// ---------- The clash dialog ----------

export const clashTitle = (k: Clash) => (k.level ? k.level.name + ' heeft al ' + k.existing.name : 'Er is al een hoofdcategorie ‘' + k.existing.name + '’');

/** The warning under the list of a move, copy or demote whose target has the name already. */
export const clashHint = (mode: ClashMode, k: Clash) => clashTitle(k) + '. Je kiest zo ' + (k.canMerge && mode !== 'copy' ? 'samenvoegen of een andere naam' : 'een andere naam') + '.';

export function clashText(tree: TreeCategory[], c: TreeCategory, mode: ClashMode, k: Clash, hasTx: boolean): string {
  const path = categoryLabel(c, byIdOf(tree));
  const act = { move: 'Je verplaatst ' + path + ' naar ' + k.level?.name, copy: 'Je kopieert ' + path + ' naar ' + k.level?.name, demote: 'Je brengt ' + c.name + ' onder in ' + k.level?.name, promote: 'Je maakt ' + path + ' een hoofdcategorie', restore: 'Je zet ' + path + ' terug' }[mode];
  const n = hasTx ? branchCount(tree, k.existing) : 0;
  return act + '. ' + (k.level ? 'Daar' : 'Onder de hoofdcategorieën') + ' bestaat ' + k.existing.name + ' al' + (n ? ', met ' + plural(n, 'transactie', 'transacties') : '') + '.';
}

export const mergeNote = (k: Clash) => 'Eén ‘' + k.existing.name + '’ ' + (k.level ? 'onder ' + k.level.name : 'in de hoofdcategorieën');
export const renameNote = (k: Clash) => (k.level ? 'Twee aparte subcategorieën onder dezelfde hoofdcategorie' : 'Twee aparte hoofdcategorieën');
export const defaultName = (c: TreeCategory, k: Clash) => (c.name + ' (' + (k.level ? lower(k.level.name) : '2') + ')').slice(0, 60);

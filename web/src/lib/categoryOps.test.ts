// The pure part of the category dialogs (0.9.2-11): the name clash, the budget and impact lines, the undo records. The numbers are
// written in the fixtures; a hidden count of another user has no way in (nothing here reads one).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  branchCount, branchRules, budgetGone, budgetLines, budgetNow, clashHint, clashText, clashTitle, copyLines, defaultName, deleteLines, deleteQuestion, demoteLines, findClash, mergeLines, mergeNote, moveLines,
  neighbour, onlyName, OTHERS, renameNote, SPLIT_REFUSED, undoArchive, undoMove, undoRename, type Ctx,
} from './categoryOps';
import type { SavedBudget } from './planning';
import type { Rule, TreeCategory } from './types';

const cat = (id: number, name: string, parentId: number | null = null, over: Partial<TreeCategory> = {}): TreeCategory => ({
  id,
  name,
  type: 'expense',
  colour: 'c1',
  icon: null,
  parentId,
  count: 0,
  saving: false,
  ...over,
});
const byId = (id: number) => TREE.find((c) => c.id === id)!;

// Wonen (3, with Energie 12), Boodschappen (41, with its own Energie 5), Huisdieren, Sparen (saving), Loon, an income top Energie, an archived Oud.
const TREE: TreeCategory[] = [
  cat(1, 'Wonen', null, { count: 3 }),
  cat(10, 'Energie', 1, { count: 12 }),
  cat(2, 'Boodschappen', null, { count: 41 }),
  cat(14, 'Energie', 2, { count: 5 }),
  cat(3, 'Huisdieren'),
  cat(5, 'Sparen', null, { saving: true }),
  cat(7, 'Loon', null, { type: 'income' }),
  cat(15, 'Energie', null, { type: 'income' }),
  cat(9, 'Oud', null, { archived: true }),
];
const row = (id: number, accountId: number, categoryId: number, fromMonth: string, amount: number | null): SavedBudget => ({ id, accountId, categoryId, fromMonth, amount });
const rule = (categoryId: number) => ({ categoryId }) as Rule;
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ tree: TREE, rules: [], budgets: [], month: '2026-11', hasTx: true, ...over });

describe('findClash', () => {
  it('finds the live category of the same name under the target, ignoring case and spaces', () => {
    const k = findClash(TREE, { ...byId(10), name: ' ENERGIE  ' }, 'move', 2)!;
    expect(k.existing.id).toBe(14);
    expect(k.level?.id).toBe(2);
    expect(k.canMerge).toBe(true);
    expect(findClash(TREE, byId(10), 'move', 3)).toBeNull();
  });

  it('offers no merge for a copy: there is nothing to merge', () => {
    expect(findClash(TREE, byId(10), 'copy', 2)).toMatchObject({ existing: { id: 14 }, canMerge: false });
  });

  it('looks among all the main categories for a promote, whatever their type, and hides the merge when the types differ', () => {
    const k = findClash(TREE, byId(10), 'promote', null)!;
    expect(k.existing.id).toBe(15);
    expect(k.level).toBeNull();
    expect(k.canMerge).toBe(false);
    expect(findClash(TREE, byId(14), 'promote', null)?.existing.id).toBe(15);
  });

  it('looks under the former place for a restore, an archived source being fine, and never at an archived category', () => {
    const arch = cat(16, 'Energie', 3, { archived: true });
    const tree = [...TREE, arch, cat(17, 'Energie', 3)];
    expect(findClash(tree, arch, 'restore', 3)).toMatchObject({ existing: { id: 17 }, level: { id: 3 }, canMerge: true });
    expect(findClash([...TREE, arch], arch, 'restore', 3)).toBeNull();
    // A top: among the live main categories ('Oud' is archived itself, so it never clashes).
    expect(findClash([...TREE, cat(18, 'Oud')], byId(9), 'restore', null)?.existing.id).toBe(18);
    expect(findClash(TREE, byId(9), 'restore', null)).toBeNull();
  });

  it('finds a main category for a demote', () => {
    const tree = [...TREE, cat(19, 'Huisdieren', 1)];
    expect(findClash(tree, byId(3), 'demote', 1)?.existing.id).toBe(19);
  });
});

describe('budgetNow', () => {
  const rows = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 2, '2026-12', 50000), row(3, 1, 3, '2026-01', 4000), row(4, 2, 3, '2026-01', null)];

  it('reads the row with the greatest fromMonth up to the month, per account', () => {
    expect([...budgetNow(rows, 2, '2026-11')]).toEqual([[1, 30000]]);
    expect([...budgetNow(rows, 2, '2026-12')]).toEqual([[1, 50000]]);
    expect([...budgetNow(rows, 2, '2025-12')]).toEqual([[1, null]]);
    // A row without an amount is "use the average", not 0.
    expect([...budgetNow(rows, 3, '2026-11')]).toEqual([
      [1, 4000],
      [2, null],
    ]);
    expect(budgetNow(rows, 9, '2026-11').size).toBe(0);
  });
});

describe('budgetLines', () => {
  const huis = byId(3);
  const boodschappen = byId(2);

  it('adds up when both sides have an amount: € 300 + € 40 = € 340', () => {
    const rows = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 3, '2026-03', 4000)];
    expect(budgetLines(rows, '2026-11', TREE, huis, boodschappen)).toEqual(['Het budget van Huisdieren wordt opgeteld bij dat van Boodschappen: € 300 + € 40 = € 340 per maand, vanaf deze maand.']);
    // Into a subcategory it is the main category of the target that receives it.
    expect(budgetLines(rows, '2026-11', TREE, huis, byId(14))).toEqual(budgetLines(rows, '2026-11', TREE, huis, boodschappen));
  });

  it('says the average applies when a side has none, naming the side that loses its amount', () => {
    expect(budgetLines([row(1, 1, 3, '2026-01', 4000)], '2026-11', TREE, huis, boodschappen)).toEqual(['Het budget van Huisdieren vervalt, het gemiddelde geldt.']);
    expect(budgetLines([row(1, 1, 2, '2026-01', 30000)], '2026-11', TREE, huis, boodschappen)).toEqual(['Het budget van Boodschappen vervalt, het gemiddelde geldt.']);
    // A row that says "no budget" counts as none; a row that starts later is not in effect yet.
    expect(budgetLines([row(1, 1, 3, '2026-01', null), row(2, 1, 2, '2026-12', 30000)], '2026-11', TREE, huis, boodschappen)).toEqual([]);
    expect(budgetLines([], '2026-11', TREE, huis, boodschappen)).toEqual([]);
  });

  it('keeps both lines when the accounts differ: one adds up, one has only one side', () => {
    const rows = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 3, '2026-01', 4000), row(3, 2, 3, '2026-01', 1000)];
    expect(budgetLines(rows, '2026-11', TREE, huis, boodschappen)).toEqual([
      'Het budget van Huisdieren wordt opgeteld bij dat van Boodschappen: € 300 + € 40 = € 340 per maand, vanaf deze maand.',
      'Het budget van Huisdieren vervalt, het gemiddelde geldt.',
    ]);
  });

  it('brings no budget of an archived source, of a subcategory, and drops it into a receiver that cannot hold one', () => {
    const rows = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 3, '2026-01', 4000)];
    expect(budgetLines(rows, '2026-11', TREE, { ...huis, archived: true }, boodschappen)).toEqual([]);
    expect(budgetLines(rows, '2026-11', TREE, byId(10), boodschappen)).toEqual([]);
    expect(budgetLines(rows, '2026-11', TREE, huis, byId(5))).toEqual(['Het budget van Huisdieren vervalt.']);
    expect(budgetLines([row(1, 1, 2, '2026-01', 30000)], '2026-11', TREE, huis, byId(5))).toEqual([]);
  });

  it('counts what a delete takes away over the accounts the viewer sees', () => {
    const rows = [row(1, 1, 2, '2026-01', 30000), row(2, 2, 2, '2026-01', 5000), row(3, 3, 2, '2026-01', null)];
    expect(budgetGone(rows, '2026-11', boodschappen)).toBe(35000);
    expect(budgetGone(rows, '2026-11', byId(14))).toBe(0);
    expect(budgetGone(rows, '2026-11', { ...boodschappen, archived: true })).toBe(0);
  });
});

describe('counts and neighbour', () => {
  it('counts a top with all its subcategories, an archived one included, and the visible rules of the branch', () => {
    const tree = [...TREE, cat(19, 'Oud gas', 1, { count: 2, archived: true })];
    expect(branchCount(tree, byId(1))).toBe(17);
    expect(branchCount(tree, byId(10))).toBe(12);
    expect(branchRules(tree, [rule(1), rule(10), rule(19), rule(2)], byId(1))).toBe(3);
    expect(branchRules(tree, [rule(1), rule(10), rule(19), rule(2)], byId(10))).toBe(1);
  });

  it('picks the next sibling, else the previous one, else the top, else nothing', () => {
    expect(neighbour(TREE, byId(2))).toBe(3);
    expect(neighbour(TREE, byId(5))).toBe(3);
    expect(neighbour(TREE, byId(10))).toBe(1);
    expect(neighbour([cat(1, 'A')], cat(1, 'A'))).toBeNull();
  });
});

describe('the lines of the dialogs', () => {
  const rules = [rule(10), rule(10), rule(2)];

  it('says what a move takes along in the viewer’s own numbers, and what stays the same for others', () => {
    expect(moveLines(ctx({ rules }), byId(10), byId(2))).toEqual([
      'Jouw 12 transacties gaan mee.',
      'Jouw 2 regels gaan mee.',
      'Telde mee in het budget van Wonen, voortaan in dat van Boodschappen.',
      OTHERS.reports,
      OTHERS.transactions,
      OTHERS.rulesMove,
    ]);
    expect(OTHERS.reports).toBe('Eerdere maanden in Overzicht volgen de nieuwe indeling.');
    expect(OTHERS.transactions).toBe('Transacties op rekeningen die je niet ziet, gaan ook mee.');
    expect(OTHERS.rulesMove).toBe('Regels van anderen gaan ook mee.');
  });

  it('leaves out a sentence with no number, with no accounts, and keeps the singular', () => {
    expect(moveLines(ctx({ hasTx: false }), byId(10), byId(3))).toEqual([
      'Telde mee in het budget van Wonen, voortaan in dat van Huisdieren.',
      OTHERS.reports,
      OTHERS.transactions,
      OTHERS.rulesMove,
    ]);
    expect(moveLines(ctx({ tree: [cat(1, 'Wonen'), cat(10, 'Energie', 1, { count: 1 }), cat(3, 'H')], rules: [rule(10)] }), cat(10, 'Energie', 1, { count: 1 }), cat(3, 'H')).slice(0, 2)).toEqual(['Jouw 1 transactie gaat mee.', 'Jouw 1 regel gaat mee.']);
    // Into a main category that counts as saved the old budget sentence has no meaning.
    expect(moveLines(ctx(), byId(10), byId(5))).not.toContain('Telde mee in het budget van Wonen, voortaan in dat van Sparen.');
  });

  it('promises no budget for a copy', () => {
    const lines = copyLines(TREE, byId(10));
    expect(lines).toEqual(['Nieuwe, lege subcategorie met dezelfde naam en emoji.', 'Transacties en regels blijven bij Wonen › Energie.']);
    expect(lines.join(' ')).not.toMatch(/budget/i);
  });

  it('adds the budgets for a demote and says the hidden accounts follow', () => {
    const budgets = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 3, '2026-01', 4000)];
    expect(demoteLines(ctx({ budgets }), byId(3), byId(2))).toEqual([
      'Het budget van Huisdieren wordt opgeteld bij dat van Boodschappen: € 300 + € 40 = € 340 per maand, vanaf deze maand.',
      OTHERS.reports,
      OTHERS.transactions,
      OTHERS.rulesMove,
      'Budgetten op rekeningen die je niet ziet, worden ook opgeteld.',
    ]);
  });

  it('merges: the source disappears into the path of the target, with the budget line and the constants', () => {
    const budgets = [row(1, 1, 2, '2026-01', 30000), row(2, 1, 3, '2026-01', 4000)];
    expect(mergeLines(ctx({ budgets, rules: [rule(3)] }), byId(3), byId(14))).toEqual([
      'Huisdieren verdwijnt.',
      'Jouw 1 regel gaat mee.',
      'Het budget van Huisdieren wordt opgeteld bij dat van Boodschappen: € 300 + € 40 = € 340 per maand, vanaf deze maand.',
      OTHERS.reports,
      OTHERS.transactions,
      OTHERS.rulesMove,
      OTHERS.budgetsAdd,
    ]);
    // A main category counts its subcategories' transactions: 41 + 5.
    expect(mergeLines(ctx(), byId(2), byId(3)).slice(0, 2)).toEqual(['Boodschappen verdwijnt.', 'Jouw 46 transacties gaan naar Huisdieren.']);
    expect(mergeLines(ctx(), byId(10), byId(14)).slice(0, 2)).toEqual(['Energie verdwijnt.', 'Jouw 12 transacties gaan naar Boodschappen › Energie.']);
    // A subcategory has no budget to add and no hidden-budget line.
    expect(mergeLines(ctx(), byId(10), byId(14))).not.toContain(OTHERS.budgetsAdd);
    // An archived source brings no budget, so the line about adding them is left out too.
    expect(mergeLines(ctx(), { ...byId(3), archived: true }, byId(2))).not.toContain(OTHERS.budgetsAdd);
  });

  it('says what a delete costs: Jouw K regels, the budget, the constants and where the recurring items go', () => {
    const budgets = [row(1, 1, 2, '2026-01', 30000)];
    expect(deleteLines(ctx({ budgets, rules: [rule(2), rule(14), rule(3)] }), byId(2), null)).toEqual([
      'Jouw 2 regels worden verwijderd, het budget van € 300 vervalt.',
      OTHERS.transactions,
      'Regels van anderen worden ook verwijderd.',
      'Budgetten op rekeningen die je niet ziet, vervallen ook.',
      'Terugkerende posten van Boodschappen krijgen geen categorie.',
    ]);
    expect(deleteLines(ctx({ budgets, rules: [] }), byId(2), byId(3))).toEqual([
      'Het budget van € 300 vervalt.',
      OTHERS.transactions,
      OTHERS.rulesDelete,
      OTHERS.budgetsGo,
      'Terugkerende posten van Boodschappen gaan mee naar Huisdieren.',
    ]);
    // A subcategory: no budget line, one rule, the path of the target.
    expect(deleteLines(ctx({ rules: [rule(10)] }), byId(10), byId(14))).toEqual([
      'Jouw 1 regel wordt verwijderd.',
      OTHERS.transactions,
      OTHERS.rulesDelete,
      'Terugkerende posten van Energie gaan mee naar Boodschappen › Energie.',
    ]);
  });

  it('words the question with the branch and without own transactions', () => {
    expect(deleteQuestion(TREE, byId(1), true)).toBe('Jouw 15 transacties in Wonen en zijn subcategorie moeten ergens heen.');
    expect(deleteQuestion([...TREE, cat(20, 'Gas', 1, { count: 1 })], byId(1), true)).toBe('Jouw 16 transacties in Wonen en zijn 2 subcategorieën moeten ergens heen.');
    expect(deleteQuestion(TREE, byId(10), true)).toBe('Jouw 12 transacties in Energie moeten ergens heen.');
    expect(deleteQuestion(TREE, byId(3), true)).toBe('Je hebt geen transacties in Huisdieren. Kies waar die van andere gebruikers naartoe gaan.');
    expect(deleteQuestion(TREE, byId(10), false)).toBe('Je hebt geen transacties in Energie. Kies waar die van andere gebruikers naartoe gaan.');
  });
});

describe('the clash texts', () => {
  const sub = findClash(TREE, byId(10), 'move', 2)!;
  const top = findClash(TREE, byId(10), 'promote', null)!;

  it('titles it under the target or among the main categories', () => {
    expect(clashTitle(sub)).toBe('Boodschappen heeft al Energie');
    expect(clashTitle(top)).toBe('Er is al een hoofdcategorie ‘Energie’');
  });

  it('warns before the dialog: merge or another name, a copy another name only', () => {
    expect(clashHint('move', sub)).toBe('Boodschappen heeft al Energie. Je kiest zo samenvoegen of een andere naam.');
    expect(clashHint('copy', findClash(TREE, byId(10), 'copy', 2)!)).toBe('Boodschappen heeft al Energie. Je kiest zo een andere naam.');
  });

  it('says what is about to happen for each mode, with the viewer’s own count of the one that is there', () => {
    expect(clashText(TREE, byId(10), 'move', sub, true)).toBe('Je verplaatst Wonen › Energie naar Boodschappen. Daar bestaat Energie al, met 5 transacties.');
    expect(clashText(TREE, byId(10), 'copy', sub, true)).toBe('Je kopieert Wonen › Energie naar Boodschappen. Daar bestaat Energie al, met 5 transacties.');
    expect(clashText(TREE, byId(10), 'move', sub, false)).toBe('Je verplaatst Wonen › Energie naar Boodschappen. Daar bestaat Energie al.');
    expect(clashText(TREE, byId(3), 'demote', findClash([...TREE, cat(19, 'Huisdieren', 1)], byId(3), 'demote', 1)!, true)).toBe('Je brengt Huisdieren onder in Wonen. Daar bestaat Huisdieren al.');
    expect(clashText(TREE, byId(10), 'promote', top, true)).toBe('Je maakt Wonen › Energie een hoofdcategorie. Onder de hoofdcategorieën bestaat Energie al.');
    expect(clashText(TREE, byId(10), 'restore', sub, true)).toBe('Je zet Wonen › Energie terug. Daar bestaat Energie al, met 5 transacties.');
  });

  it('writes the sublabels and the new name for each level', () => {
    expect(mergeNote(sub)).toBe('Eén ‘Energie’ onder Boodschappen');
    expect(mergeNote(top)).toBe('Eén ‘Energie’ in de hoofdcategorieën');
    expect(renameNote(sub)).toBe('Twee aparte subcategorieën onder dezelfde hoofdcategorie');
    expect(renameNote(top)).toBe('Twee aparte hoofdcategorieën');
    expect(defaultName(byId(10), sub)).toBe('Energie (boodschappen)');
    expect(defaultName(byId(10), top)).toBe('Energie (2)');
    expect(defaultName(cat(1, 'x'.repeat(58)), sub)).toHaveLength(60);
  });
});

describe('undo records and the split refusal', () => {
  it('describes the exact inverse of a move, a rename and an archive', () => {
    expect(undoMove(byId(10))).toEqual({ id: 10, patch: { parentId: 1 } });
    expect(undoMove(byId(10), true)).toEqual({ id: 10, patch: { parentId: 1, name: 'Energie' } });
    expect(undoMove(byId(1))).toEqual({ id: 1, patch: { parentId: null } });
    expect(undoRename(byId(10))).toEqual({ id: 10, patch: { name: 'Energie' } });
    expect(undoArchive(byId(10))).toEqual({ id: 10, patch: { archived: false } });
  });

  it('gives an undo to a save whose only change is the name', () => {
    expect(onlyName({ name: 'Gas' })).toBe(true);
    expect(onlyName({ name: 'Gas', icon: '🔥' })).toBe(false);
    expect(onlyName({ colour: 'c2' })).toBe(false);
    expect(onlyName({})).toBe(false);
  });

  it('recognises the refusal of "Niet gecategoriseerd" by one exact text, the server’s', () => {
    expect(SPLIT_REFUSED).toBe('Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie.');
    const go = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../server/internal/ledger/categories.go'), 'utf8');
    expect(go).toContain('"' + SPLIT_REFUSED + '"');
  });
});

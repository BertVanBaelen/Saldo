// The pure part of the category detail (0.9.2-12). The numbers are written in the fixtures; nothing is averaged here (the server's capped
// average is only read), and a budget of an account the viewer does not hold never counts.
import { describe, expect, it } from 'vitest';
import { appliedText, averageOf, budgetView, drill, hasAverage, monthFigure, pathText, recentSub, ruleRows } from './categoryDetail';
import { categoryFromParam } from './drilldown';
import type { SavedBudget } from './planning';
import type { DetailSum } from './reports';
import type { Account, ReportBudgets, Rule, TreeCategory } from './types';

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

// Wonen (with Energie), Boodschappen, Sparen (saving, with Pensioen), Loon (income, with Bonus), an archived Oud under Wonen.
const TREE: TreeCategory[] = [
  cat(1, 'Wonen', null, { count: 3 }),
  cat(10, 'Energie', 1, { count: 12 }),
  cat(11, 'Oud', 1, { archived: true }),
  cat(2, 'Boodschappen'),
  cat(5, 'Sparen', null, { saving: true }),
  cat(6, 'Pensioen', 5, { saving: true }),
  cat(7, 'Loon', null, { type: 'income' }),
  cat(8, 'Bonus', 7, { type: 'income' }),
];
const by = (id: number) => TREE.find((c) => c.id === id)!;

describe('drill', () => {
  it('spells an income category differently in the API and in the URL, and the two mean the same to Transacties', () => {
    expect(drill(by(7))).toEqual({ api: 'income-7', url: 'inkomen-7' });
    expect(drill(by(8))).toEqual({ api: 'income-8', url: 'inkomen-8' });
    expect(drill(by(1))).toEqual({ api: '1', url: '1' });
    // A subcategory and a saving category are a bare id too.
    expect(drill(by(10))).toEqual({ api: '10', url: '10' });
    expect(drill(by(6))).toEqual({ api: '6', url: '6' });
    for (const c of TREE) expect(categoryFromParam(drill(c).url)?.key).toBe(drill(c).api);
  });
});

describe('monthFigure', () => {
  const sum: DetailSum = {
    income: { '7': 100000, '8': 25000 },
    saved: { '5': 5000, '6': 7000, 'account-2': 20000 },
    expenses: { '1': { '1': 30000, '10': 12345 }, '2': { '2': 8000 } },
  };

  it('rolls a top up with its subcategories and gives a subcategory its own part', () => {
    expect(monthFigure(sum, TREE, by(1))).toBe(42345);
    expect(monthFigure(sum, TREE, by(10))).toBe(12345);
    expect(monthFigure(sum, TREE, by(2))).toBe(8000);
  });

  it('reads an income category from the income and a saving category from what was saved, not from a transfer to a savings account', () => {
    expect(monthFigure(sum, TREE, by(7))).toBe(125000);
    expect(monthFigure(sum, TREE, by(8))).toBe(25000);
    expect(monthFigure(sum, TREE, by(5))).toBe(12000);
    expect(monthFigure(sum, TREE, by(6))).toBe(7000);
  });

  it('is 0 for a category without a booking this month, and keeps a refund surplus negative', () => {
    expect(monthFigure({ income: {}, saved: {}, expenses: {} }, TREE, by(1))).toBe(0);
    expect(monthFigure({ income: {}, saved: {}, expenses: { '2': { '2': -1500 } } }, TREE, by(2))).toBe(-1500);
  });
});

describe('averageOf', () => {
  const budgets: ReportBudgets = {
    months: [
      {
        month: '2026-11',
        accounts: [
          { id: 1, categories: [{ categoryId: 1, reference: 70000, source: 'budget', average: 41200, capped: 1 }, { categoryId: 2, reference: 9000, source: 'average', average: 9000 }] },
          { id: 4, categories: [{ categoryId: 1, reference: 3000, source: 'average', average: 3000 }] },
        ],
      },
    ],
  };

  it('sums the capped average the server sent over the viewer’s accounts, with the spikes it capped, whatever the source is', () => {
    expect(averageOf(budgets, 1)).toEqual({ cents: 44200, capped: 1 });
    expect(averageOf(budgets, 2)).toEqual({ cents: 9000, capped: 0 });
  });

  it('is 0 for a category the report does not list, and for an answer without months', () => {
    expect(averageOf(budgets, 3)).toEqual({ cents: 0, capped: 0 });
    expect(averageOf({ months: [] }, 1)).toEqual({ cents: 0, capped: 0 });
  });

  it('exists only for a main expense category that is not saving: the report has no other', () => {
    expect([1, 2, 10, 5, 6, 7, 8].filter((id) => hasAverage(by(id)))).toEqual([1, 2]);
  });
});

describe('budgetView', () => {
  const ACCOUNTS = [
    { id: 1, kind: 'personal' },
    { id: 3, kind: 'personal' },
    { id: 4, kind: 'shared' },
  ] as Account[];
  const row = (id: number, accountId: number, categoryId: number, fromMonth: string, amount: number | null): SavedBudget => ({ id, accountId, categoryId, fromMonth, amount });
  const ROWS = [
    row(1, 1, 1, '2026-01', 50000),
    row(2, 1, 1, '2026-11', 80000), // in effect
    row(3, 1, 1, '2027-01', 99000), // not yet
    row(4, 3, 1, '2026-01', 20000), // a second personal account adds up
    row(5, 4, 1, '2026-01', null), // "use the average" is no budget
    row(6, 9, 1, '2026-01', 99900), // the partner's account: never in the list
    row(7, 4, 2, '2026-01', 30000),
  ];
  const view = (id: number, rows = ROWS) => budgetView(rows, ACCOUNTS, '2026-11', TREE, by(id));

  it('sums the budget in effect per group of the viewer’s own accounts', () => {
    expect(view(1)).toEqual({
      note: null,
      lines: [
        { group: 'Persoonlijk', text: '€ 1.000 / mnd', own: true },
        { group: 'Gedeeld', text: 'geen budget', own: false },
      ],
    });
    expect(view(2).lines).toEqual([
      { group: 'Persoonlijk', text: 'geen budget', own: false },
      { group: 'Gedeeld', text: '€ 300 / mnd', own: true },
    ]);
  });

  it('counts a budget of 0 as a budget', () => {
    expect(view(1, [row(1, 1, 1, '2026-01', 0)]).lines[0]).toEqual({ group: 'Persoonlijk', text: '€ 0 / mnd', own: true });
  });

  it('says a subcategory has no budget of its own and where it falls', () => {
    expect(view(10)).toEqual({
      note: 'Heeft geen eigen budget',
      lines: [
        { group: 'Persoonlijk', text: 'valt onder Wonen (€ 1.000)', own: false },
        { group: 'Gedeeld', text: 'geen budget', own: false },
      ],
    });
  });

  it('has none for an income or a saving category, or their subcategories', () => {
    for (const id of [7, 8, 5, 6]) expect(view(id)).toEqual({ note: 'Geen budget voor deze soort', lines: [] });
  });
});

describe('ruleRows', () => {
  const rule = (id: number, categoryId: number) => ({ id, categoryId }) as Rule;
  const RULES = [rule(3, 2), rule(8, 7), rule(5, 10), rule(9, 2), rule(12, 1)];

  it('keeps this category’s own rules only, each with its place in the whole list: the number the Regels tab shows', () => {
    expect(ruleRows(RULES, by(2)).map((x) => [x.r.id, x.prio])).toEqual([[3, 1], [9, 4]]);
    // A main category lists its own rules, not its subcategory's.
    expect(ruleRows(RULES, by(1)).map((x) => [x.r.id, x.prio])).toEqual([[12, 5]]);
    expect(ruleRows(RULES, by(10)).map((x) => [x.r.id, x.prio])).toEqual([[5, 3]]);
    expect(ruleRows(RULES, by(6))).toEqual([]);
  });
});

describe('texts', () => {
  it('says how often a rule applied, and nothing while the list came without the count', () => {
    expect(appliedText({ applied: 64 } as Rule)).toBe('64× toegepast');
    expect(appliedText({ applied: 0 } as Rule)).toBe('0× toegepast');
    expect(appliedText({} as Rule)).toBeNull();
  });

  it('writes the path under the name, counting live subcategories only', () => {
    expect(pathText(TREE, by(10))).toBe('Subcategorie van Wonen');
    expect(pathText(TREE, by(1))).toBe('Hoofdcategorie · 1 subcategorie');
    expect(pathText(TREE, by(2))).toBe('Hoofdcategorie');
    expect(pathText([...TREE, cat(12, 'Gas', 1)], by(1))).toBe('Hoofdcategorie · 2 subcategorieën');
  });

  it('gives a recent transaction its day and the kind of its account', () => {
    const accounts = [{ id: 1, kind: 'personal' }, { id: 4, kind: 'shared' }] as Account[];
    expect(recentSub('2026-11-24', 4, accounts)).toBe('di 24 nov · Gedeeld');
    expect(recentSub('2026-11-17', 1, accounts)).toBe('di 17 nov · Persoonlijk');
    expect(recentSub('2026-11-17', 9, accounts)).toBe('di 17 nov');
  });
});

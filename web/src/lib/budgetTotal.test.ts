// The helpers of a budget as total (plan 0.9.1-5a): the two warnings, the monthly fixed costs behind the prefill, the items behind "Vast".
import { describe, expect, it } from 'vitest';
import { assignedItems, budgetWarnings, itemAmountIn, misplaced, misplacedWarnings, monthlyFixed, topOf } from './budgetTotal';
import type { RecurringItem } from './planningItems';

describe('budgetWarnings', () => {
  const RECURRING = 'Je budget € 288 is lager dan de vaste kosten van januari (€ 684)';

  it('warns when the total is below the month\'s recurring costs, naming the budget and the month', () => {
    expect(budgetWarnings(28798, 68400, 900, '2027-01')).toEqual([RECURRING]);
  });

  it('says nothing when the total covers both', () => {
    expect(budgetWarnings(35000, 0, 4028, '2026-11')).toEqual([]);
    expect(budgetWarnings(68400, 68400, 68400, '2027-01')).toEqual([]);
  });

  it('warns when the total is below the 6-month average', () => {
    expect(budgetWarnings(30000, 0, 41200, '2026-11')).toEqual(['Je budget is lager dan je gemiddelde (€ 412)']);
  });

  it('gives both lines, the fixed costs first, when both hold', () => {
    expect(budgetWarnings(28798, 68400, 90000, '2027-01')).toEqual([RECURRING, 'Je budget is lager dan je gemiddelde (€ 900)']);
  });

  it('says in the average line how many spikes the average ignores, and nothing without one', () => {
    expect(budgetWarnings(30000, 0, 41200, '2026-11', '1 uitschieter genegeerd')).toEqual(['Je budget is lager dan je gemiddelde (€ 412 · 1 uitschieter genegeerd)']);
    expect(budgetWarnings(30000, 0, 41200, '2026-11', null)).toEqual(['Je budget is lager dan je gemiddelde (€ 412)']);
    expect(budgetWarnings(35000, 0, 4028, '2026-11', '1 uitschieter genegeerd')).toEqual([]);
  });

  it('never warns about the average while it is unknown (loading, failed)', () => {
    expect(budgetWarnings(0, 0, null, '2026-11')).toEqual([]);
    expect(budgetWarnings(28798, 68400, null, '2027-01')).toEqual([RECURRING]);
  });
});

const item = (over: Partial<RecurringItem>): RecurringItem => ({
  id: 1,
  accountId: 1,
  description: 'Item',
  counterparty: '',
  amount: -1000,
  amountRule: 'fixed',
  frequency: 'monthly',
  day: 1,
  month: null,
  endDate: null,
  kind: 'expense',
  state: 'confirmed',
  categoryId: 5,
  ...over,
});
/** Abonnementen (5), Overig (6) and Wonen (1) with its subcategory Energie (10). */
const TREE = [
  { id: 1, parentId: null, name: 'Wonen' },
  { id: 10, parentId: 1, name: 'Energie' },
  { id: 5, parentId: null, name: 'Abonnementen' },
  { id: 6, parentId: null, name: 'Overig' },
];

describe('monthlyFixed', () => {
  const NETFLIX = item({ id: 1, amount: -1399 });
  const SPOTIFY = item({ id: 2, amount: -1199 });

  it('adds up the monthly items of the top category: Netflix and Spotify are 2598', () => {
    expect(monthlyFixed([NETFLIX, SPOTIFY], 1, 5, TREE, '2026-11')).toBe(2598);
  });

  it('leaves a yearly and a quarterly item out', () => {
    const yearly = item({ id: 3, amount: -68400, frequency: 'yearly', month: 1 });
    const quarterly = item({ id: 4, amount: -4290, frequency: 'quarterly', month: 9 });
    expect(monthlyFixed([NETFLIX, SPOTIFY, yearly, quarterly], 1, 5, TREE, '2026-11')).toBe(2598);
  });

  it('leaves out an item that ended before the running month, keeps one that ends in it', () => {
    expect(monthlyFixed([NETFLIX, item({ id: 5, amount: -500, endDate: '2026-10-31' })], 1, 5, TREE, '2026-11')).toBe(1399);
    expect(monthlyFixed([NETFLIX, item({ id: 5, amount: -500, endDate: '2026-11-05' })], 1, 5, TREE, '2026-11')).toBe(1899);
  });

  it('counts an item on a subcategory for its top, and leaves out other accounts, other tops and every kind but a confirmed expense', () => {
    const rent = item({ id: 6, amount: -100500, categoryId: 10 });
    expect(monthlyFixed([rent], 1, 1, TREE, '2026-11')).toBe(100500);
    expect(monthlyFixed([rent], 1, 5, TREE, '2026-11')).toBe(0);
    expect(monthlyFixed([item({ accountId: 2 }), item({ kind: 'saving' }), item({ state: 'ignored' }), item({ categoryId: null }), item({ categoryId: undefined })], 1, 5, TREE, '2026-11')).toBe(0);
  });
});

describe('misplaced and misplacedWarnings (0.9.2-1)', () => {
  const HUUR = item({ id: 1, description: 'Huur', amount: -65000, categoryId: null, suggestedCategoryId: 1 });
  const lines = (items: RecurringItem[], topId = 1, topName = 'Wonen') => misplacedWarnings(misplaced(items, 1, topId, TREE), topName, TREE).map((l) => l.text);

  it('warns about an item without a category whose payments say Wonen, with its amount and rhythm', () => {
    expect(misplaced([HUUR], 1, 1, TREE).map((i) => i.id)).toEqual([1]);
    expect(lines([HUUR])).toEqual(['Huur valt in Wonen maar is niet toegewezen (€ 650 per maand)']);
    expect(lines([item({ id: 2, description: 'Familiale verzekering', amount: -68400, frequency: 'yearly', month: 1, categoryId: null, suggestedCategoryId: 1 })])).toEqual([
      'Familiale verzekering valt in Wonen maar is niet toegewezen (€ 684 per jaar)',
    ]);
  });

  it('warns about an item on Overig whose payments say Wonen, on the Wonen row and not on Overig', () => {
    const onOverig = item({ ...HUUR, categoryId: 6 });
    expect(lines([onOverig])).toEqual(['Huur valt in Wonen maar telt bij Overig (€ 650 per maand)']);
    expect(misplaced([onOverig], 1, 6, TREE)).toEqual([]);
  });

  it('counts a suggestion in a subcategory of Wonen for Wonen, and names the item\'s own top when it sits in a sub of another top', () => {
    expect(misplaced([item({ ...HUUR, suggestedCategoryId: 10 })], 1, 1, TREE).map((i) => i.id)).toEqual([1]);
    expect(lines([item({ ...HUUR, categoryId: 10, suggestedCategoryId: 5 })], 5, 'Abonnementen')).toEqual(['Huur valt in Abonnementen maar telt bij Wonen (€ 650 per maand)']);
  });

  it('does not warn about an item assigned to Wonen or to a subcategory of it', () => {
    expect(misplaced([item({ ...HUUR, categoryId: 10 }), item({ ...HUUR, id: 2, categoryId: 1 })], 1, 1, TREE)).toEqual([]);
  });

  it('does not warn without a suggestion, with an unknown suggestion, or about a saving item, another account, an ignored item', () => {
    const none = [
      item({ id: 3, description: 'Familiale verzekering', categoryId: null, suggestedCategoryId: null }),
      item({ id: 4, categoryId: null }),
      item({ id: 5, categoryId: null, suggestedCategoryId: 99 }),
      item({ ...HUUR, id: 6, kind: 'saving' }),
      item({ ...HUUR, id: 7, accountId: 2 }),
      item({ ...HUUR, id: 8, state: 'ignored' }),
    ];
    expect(misplaced(none, 1, 1, TREE)).toEqual([]);
  });

  it('gives two lines, the largest cost first, and "+ 1 meer" without an item for the rest', () => {
    const three = [
      item({ ...HUUR, id: 1, description: 'Gas', amount: -2000 }),
      item({ ...HUUR, id: 2, description: 'Water', amount: -2000 }),
      item({ ...HUUR, id: 3, description: 'Huur', amount: -65000 }),
    ];
    expect(misplaced(three, 1, 1, TREE).map((i) => i.id)).toEqual([3, 1, 2]);
    const w = misplacedWarnings(misplaced(three, 1, 1, TREE), 'Wonen', TREE);
    expect(w.map((l) => l.text)).toEqual(['Huur valt in Wonen maar is niet toegewezen (€ 650 per maand)', 'Gas valt in Wonen maar is niet toegewezen (€ 20 per maand)', '+ 1 meer']);
    expect(w.map((l) => l.item?.id)).toEqual([3, 1, undefined]);
  });
});

describe('itemAmountIn', () => {
  it('follows the frequency: monthly always, quarterly every third month from its month, yearly in its month only', () => {
    expect(itemAmountIn(item({}), '2027-03')).toBe(-1000);
    const quarterly = item({ frequency: 'quarterly', month: 9 });
    expect(['2026-09', '2026-10', '2026-12', '2027-03'].map((m) => itemAmountIn(quarterly, m))).toEqual([-1000, 0, -1000, -1000]);
    const yearly = item({ frequency: 'yearly', month: 1, amount: -68400 });
    expect(['2026-12', '2027-01', '2027-02'].map((m) => itemAmountIn(yearly, m))).toEqual([0, -68400, 0]);
  });

  it('stops after the end date, by the day the occurrence falls on', () => {
    const ending = item({ endDate: '2027-01-15', day: 20 });
    expect(itemAmountIn(ending, '2026-12')).toBe(-1000);
    expect(itemAmountIn(ending, '2027-01')).toBe(0);
    expect(itemAmountIn(item({ endDate: '2027-01-15', day: 10 }), '2027-01')).toBe(-1000);
  });
});

describe('topOf and assignedItems', () => {
  it('rolls a subcategory up to its top and knows nothing of a missing or unknown category', () => {
    expect([topOf(10, TREE), topOf(1, TREE), topOf(null, TREE), topOf(undefined, TREE), topOf(99, TREE)]).toEqual([1, 1, null, null, null]);
  });

  it('lists the items of the category (and its subcategories) that have an occurrence in the month', () => {
    const monthly = item({ id: 1, categoryId: 10 });
    const yearly = item({ id: 2, categoryId: 1, frequency: 'yearly', month: 1, amount: -68400 });
    expect(assignedItems([monthly, yearly], 1, 1, TREE, '2026-11').map((i) => i.id)).toEqual([1]);
    expect(assignedItems([monthly, yearly], 1, 1, TREE, '2027-01').map((i) => i.id)).toEqual([1, 2]);
  });
});

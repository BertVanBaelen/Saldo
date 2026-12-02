// The pure part of a category's detail page (0.9.2-12): this month's figure, the capped average of the budgets report, the budget per
// group of accounts, the category's rules with their place in the whole list, and the link into Transacties. Everything here is the
// viewer's own and read at scope `alles`, as the tree's `count` is; nothing is averaged or capped again (the server did that).
import { budgetNow } from './categoryOps';
import { DAYS_SHORT, dateShort, eur0, toDate } from './format';
import type { SavedBudget } from './planning';
import type { DetailSum } from './reports';
import type { Account, ReportBudgets, Rule, TransactionQuery, TreeCategory } from './types';

/**
 * The `category` of GET /api/transactions and the `?categorie=` of Transacties for one category. The two spell an income category
 * differently (`income-7` and `inkomen-7`); a bare id is an expense or saving row, a top rolled up or a subcategory on its own.
 */
export const drill = (c: TreeCategory): { api: NonNullable<TransactionQuery['category']>; url: string } =>
  c.type === 'income' ? { api: 'income-' + c.id, url: 'inkomen-' + c.id } : { api: String(c.id), url: String(c.id) };

/**
 * "Deze maand": the viewer's own figure of the month from the report's `detail` (a month summed by `sumDetail`). A top is rolled up
 * with its subcategories, a subcategory is its own part; an income category its income, a saving category (its subcategories too) what
 * was saved, every other category its expense.
 */
export function monthFigure(d: DetailSum, tree: TreeCategory[], c: TreeCategory): number {
  const ids = [c.id, ...(c.parentId === null ? tree.filter((x) => x.parentId === c.id).map((x) => x.id) : [])];
  const sum = (m: Record<string, number>) => ids.reduce((n, id) => n + (m[id] ?? 0), 0);
  if (c.type === 'income') return sum(d.income);
  if (c.saving) return sum(d.saved);
  if (c.parentId === null) return Object.values(d.expenses[c.id] ?? {}).reduce((n, v) => n + v, 0);
  return d.expenses[c.parentId]?.[c.id] ?? 0;
}

/** Only a main expense category that is not saving has a reference in the budgets report, so only it has an average. */
export const hasAverage = (c: TreeCategory) => c.parentId === null && c.type === 'expense' && !c.saving;

/**
 * "Gemiddeld": the full-amount, capped 6-month average of `GET /api/reports/budgets?average=1` asked for one month (it is the same
 * in every month), summed over the viewer's accounts, with the number of spike months that were capped in it.
 */
export function averageOf(b: ReportBudgets, id: number): { cents: number; capped: number } {
  let cents = 0;
  let capped = 0;
  for (const a of b.months[0]?.accounts ?? []) {
    for (const r of a.categories) {
      if (r.categoryId !== id) continue;
      cents += r.average ?? 0;
      capped += r.capped ?? 0;
    }
  }
  return { cents, capped };
}

export interface BudgetLine {
  group: 'Persoonlijk' | 'Gedeeld';
  text: string;
  /** The category has a budget of its own in this group (the text is strong). */
  own: boolean;
}

/**
 * The budget in effect in `month`, summed per group of the viewer's own accounts (a row of an account that is not in `accounts` never
 * counts). A main expense category shows "€ 800 / mnd" or "geen budget"; a subcategory has none of its own and says where it falls
 * ("valt onder Wonen (€ 80)"); an income or saving category has none at all.
 */
export function budgetView(rows: SavedBudget[], accounts: Account[], month: string, tree: TreeCategory[], c: TreeCategory): { note: string | null; lines: BudgetLine[] } {
  const top = c.parentId === null ? c : tree.find((x) => x.id === c.parentId);
  if (!top || top.type !== 'expense' || top.saving) return { note: 'Geen budget voor deze soort', lines: [] };
  const per = budgetNow(rows, top.id, month);
  const sub = c.parentId !== null;
  const group = (shared: boolean): BudgetLine => {
    const set = accounts.filter((a) => (a.kind === 'shared') === shared && per.get(a.id) != null);
    const cents = set.reduce((n, a) => n + (per.get(a.id) ?? 0), 0);
    return {
      group: shared ? 'Gedeeld' : 'Persoonlijk',
      text: !set.length ? 'geen budget' : sub ? 'valt onder ' + top.name + ' (' + eur0(cents) + ')' : eur0(cents) + ' / mnd',
      own: !!set.length && !sub,
    };
  };
  return { note: sub ? 'Heeft geen eigen budget' : null, lines: [group(false), group(true)] };
}

/** The rules that point at the category (not its subcategories'), each with its place in the whole visible list: the number the Regels tab shows. */
export const ruleRows = (rules: Rule[], c: TreeCategory) => rules.flatMap((r, i) => (r.categoryId === c.id ? [{ r, prio: i + 1 }] : []));

/** "64× toegepast"; nothing while the list came without `applied`. */
export const appliedText = (r: Rule) => (r.applied === undefined ? null : r.applied + '× toegepast');

/** The path under the name: "Subcategorie van Wonen", "Hoofdcategorie · 2 subcategorieën", "Hoofdcategorie". */
export function pathText(tree: TreeCategory[], c: TreeCategory): string {
  const parent = tree.find((x) => x.id === c.parentId);
  if (parent) return 'Subcategorie van ' + parent.name;
  const k = tree.filter((x) => x.parentId === c.id && !x.archived).length;
  return 'Hoofdcategorie' + (k ? ' · ' + k + (k === 1 ? ' subcategorie' : ' subcategorieën') : '');
}

/** "di 24 nov · Gedeeld": the day and the kind of the account a recent transaction sits on. */
export function recentSub(bookingDate: string, accountId: number, accounts: Account[]): string {
  const d = toDate(bookingDate);
  const a = accounts.find((x) => x.id === accountId);
  return DAYS_SHORT[d.getDay()] + ' ' + dateShort(d) + (a ? ' · ' + (a.kind === 'shared' ? 'Gedeeld' : 'Persoonlijk') : '');
}

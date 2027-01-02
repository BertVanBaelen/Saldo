// The words and sums of the Planning tabs Maanden and Budget (plan 0.8-6): the month card (chip, summary), the breakdown, the
// free-to-spend rows and the stacked bar. Pure functions of the forecast on the wire (lib/planning.ts); amounts in cents.
// Design: finance-mockup/js/screens/planning.js (monthView, breakdown, model().bud); spec: analysis/screens/planning.md.
import { itemAmountIn } from './budgetTotal';
import { cap, dateShort, eur, eur0, MONTHS } from './format';
import type { PlanAccount, PlanBudget, PlanContribution, PlanMonth, PlanState } from './planning';
import type { RecurringItem } from './planningItems';

/** The amount of a line of the month by its key; 0 when the answer carries none (a fixture, an empty month). */
export const lineAmount = (m: PlanMonth, key: string) => m.lines.find((l) => l.key === key)?.amount ?? 0;
/** The descriptions behind one or more lines, in order. */
const labelsOf = (m: PlanMonth, ...keys: string[]) => keys.flatMap((k) => m.lines.find((l) => l.key === k)?.labels ?? []).join(', ');

/** The running month has a `today` line where later months have `start`. */
export const isRunningMonth = (m: PlanMonth) => m.lines.some((l) => l.key === 'today');

const monthIndex = (month: string) => Number(month.slice(5, 7)) - 1;

/** "November" in the running year, "Januari 2027" in another one. */
export const monthTitle = (month: string, today: string) => cap(MONTHS[monthIndex(month)]) + (month.slice(0, 4) === today.slice(0, 4) ? '' : ' ' + month.slice(0, 4));

/** The colour family of a month card: `neg` below zero, `under` in the buffer, `ok` otherwise. */
export type MonthTone = 'ok' | 'under' | 'neg';
export const monthTone = (m: PlanMonth): MonthTone => (m.state === 'red' ? 'neg' : m.state === 'buffer' ? 'under' : 'ok');

/** The sign of a month's result: `gain` above zero (green), `loss` below (red), `flat` at zero (muted). */
export type ResultTone = 'gain' | 'loss' | 'flat';

/** What the month wins or loses: its end minus its start (= income − out − saved, so savings lower it). The running month's start is the real end of last month. */
export function monthResult(m: PlanMonth): { cents: number; tone: ResultTone } {
  const cents = m.end - m.start;
  return { cents, tone: cents > 0 ? 'gain' : cents < 0 ? 'loss' : 'flat' };
}

/** "+€ 183,30", "−€ 118,96", "€ 0,00"; `whole` without cents for Start's bars: "+€ 183". */
export const resultText = (cents: number, whole = false) => (whole ? (Math.round(Math.abs(cents) / 100) === 0 ? eur0(0) : eur0(cents, true)) : eur(cents, true));

/** The month's place against the buffer in the design's words: "boven buffer", "in de buffer", "rood". It comes from the month's end (0.8 decision 14). */
export const stateLabel = (s: PlanState) => (s === 'red' ? 'rood' : s === 'buffer' ? 'in de buffer' : 'boven buffer');

const RANK: Record<PlanState, number> = { ok: 0, buffer: 1, red: 2 };

/**
 * The month's lowest point as a line: "Laagste punt 1 nov · −€ 431,45" (`date` and `amount` are its two parts), coloured by its own
 * state. `null` when the lowest point is the end (nothing to add). `worse`: its state is worse than the end's, a dip the end hides.
 */
export function lowLine(m: PlanMonth): { text: string; date: string; amount: string; state: PlanState; worse: boolean } | null {
  if (m.low.balance >= m.end) return null;
  const date = dateShort(m.low.date);
  const amount = eur(m.low.balance);
  return { text: 'Laagste punt ' + date + ' · ' + amount, date, amount, state: m.low.state, worse: RANK[m.low.state] > RANK[m.state] };
}

/** "3 december": the day and month name of a `YYYY-MM-DD` date, for the sentences a screen reader hears. */
export const dayMonth = (date: string) => Number(date.slice(8, 10)) + ' ' + MONTHS[monthIndex(date)];

/** What a screen reader hears for a month card or row: "November, lopend: begint op € 1.023,55, eindigt op € 1.206,85, resultaat +€ 183,30, boven buffer, laagste punt −€ 431,45 op 1 november." */
export function monthAria(m: PlanMonth, today: string): string {
  const low = lowLine(m);
  const lowDay = dayMonth(m.low.date);
  const parts = [
    'begint op ' + eur(m.start),
    'eindigt op ' + eur(m.end),
    'resultaat ' + resultText(monthResult(m).cents),
    stateLabel(m.state),
    ...(low ? ['laagste punt ' + low.amount + ' op ' + lowDay] : []),
  ];
  return monthTitle(m.month, today) + (m.month === today.slice(0, 7) ? ', lopend' : '') + ': ' + parts.join(', ') + '.';
}

/** Whole euros without ",00", else with cents: "€ 200" and "€ 2.868,50". */
const eurAuto = (cents: number) => (cents % 100 === 0 ? eur0(cents) : eur(cents));

/** "In € 2.868,50 · uit € 2.485,20 · gespaard € 200" (saved only when something was). */
export const monthSummary = (m: PlanMonth) => 'In ' + eurAuto(m.income) + ' · uit ' + eurAuto(m.out) + (m.saved ? ' · gespaard ' + eurAuto(m.saved) : '');

/** The result bar under a breakdown. */
export const resultLabel = (m: PlanMonth) => (m.state === 'red' ? 'Tekort · je staat rood' : m.state === 'buffer' ? 'Onder buffer' : 'Over');

/** One row of the Maanden breakdown; `amount` is the text shown (a note instead of a figure for "Verwacht, niet gezien"). */
export interface MonthLine {
  key: string;
  label: string;
  note: string;
  amount: string;
  quiet?: boolean;
}

/**
 * The rows between the start and the end of a month for one account: the running month starts from today's balance, later months
 * from the previous month's end; zero rows stay where the mockup shows them. `p.missed` (expected, not seen, not counted) belongs to
 * the running month only.
 */
export function breakdownLines(m: PlanMonth, p: PlanAccount, accountName: string): MonthLine[] {
  const line = (key: string, label: string, note: string, amount: number): MonthLine => ({ key, label, note, amount: eur(amount, true) });
  const rows: MonthLine[] = [];
  const planned = lineAmount(m, 'planned');
  const pending = lineAmount(m, 'pending');
  const saving = lineAmount(m, 'saving');
  if (isRunningMonth(m)) {
    rows.push(line('today', 'Saldo vandaag', accountName, lineAmount(m, 'today')));
    const recurring = lineAmount(m, 'recurringIn') + lineAmount(m, 'recurringOut');
    rows.push(line('recurring', 'Terugkerende posten', recurring === 0 ? 'Deze maand al ontvangen en betaald' : labelsOf(m, 'recurringIn', 'recurringOut'), recurring));
    if (pending) rows.push(line('pending', 'In behandeling', labelsOf(m, 'pending'), pending));
    if (planned) rows.push(line('planned', 'Eenmalig en gepland', labelsOf(m, 'planned'), planned));
    rows.push(line('variable', 'Variabele uitgaven', 'Rest van de maand', lineAmount(m, 'variable')));
    if (saving) rows.push(line('saving', 'Naar sparen en beleggen', 'Gespaard', saving));
    const missed = p.missed ?? [];
    if (missed.length) rows.push({ key: 'missed', label: 'Verwacht, niet gezien', note: missed.map((x) => x.label).join(', '), amount: 'Niet meegeteld', quiet: true });
  } else {
    rows.push(line('start', 'Startsaldo', 'Einde vorige maand', lineAmount(m, 'start')));
    rows.push(line('in', 'Terugkerend inkomen', labelsOf(m, 'recurringIn'), lineAmount(m, 'recurringIn')));
    rows.push(line('out', 'Terugkerende uitgaven', labelsOf(m, 'recurringOut'), lineAmount(m, 'recurringOut')));
    if (pending) rows.push(line('pending', 'In behandeling', labelsOf(m, 'pending'), pending));
    rows.push(line('variable', 'Variabele uitgaven', 'Budgetten en gemiddelden', lineAmount(m, 'variable')));
    if (planned) rows.push(line('planned', 'Eenmalig en gepland', labelsOf(m, 'planned'), planned));
    if (saving) rows.push(line('saving', 'Naar sparen en beleggen', 'Gespaard', saving));
  }
  return rows;
}

// ---------- Start: the range of a month and what to top up (plan 0.9.2-2) ----------

/** A point of an account's balance: a day, its end-of-day balance in cents and that balance's state. */
export interface RangePoint {
  date: string;
  balance: number;
  state: PlanState;
}

/** The running month's days from `today` on (what already happened cannot be topped up); none when `p.days` is missing or is another month's. */
const daysFrom = (p: PlanAccount, month: string, today: string) => (p.days ?? []).filter((d) => d.date >= today && d.date.startsWith(month));

/**
 * The lowest and the highest balance of a month for Start. A future month takes the wire's `low` and `high`; the running month is
 * computed from `p.days` from `today` on (today's end-of-day balance included), the earliest day on a tie as the engine does, and falls
 * back to the wire's whole-month figures when `days` is missing. `high` is `null` when the wire has none (not known).
 */
export function monthRange(p: PlanAccount, m: PlanMonth, today: string): { low: RangePoint; high: RangePoint | null } {
  const days = m.month === today.slice(0, 7) ? daysFrom(p, m.month, today) : [];
  if (!days.length) return { low: m.low, high: m.high ?? null };
  const pick = (better: (a: number, b: number) => boolean): RangePoint => {
    const d = days.reduce((a, x) => (better(x.balance, a.balance) ? x : a));
    return { date: d.date, balance: d.balance, state: d.state };
  };
  return { low: pick((x, a) => x < a), high: pick((x, a) => x > a) };
}

type MonthLow = { month: string; low: RangePoint };
const lowsOf = (p: PlanAccount, today: string): MonthLow[] => p.months.map((m) => ({ month: m.month, low: monthRange(p, m, today).low }));
/** The deepest of the months' lows, the earliest on a tie. */
const deepest = (lows: MonthLow[]) => lows.reduce<MonthLow | null>((a, x) => (!a || x.low.balance < a.low.balance ? x : a), null);

/** The lowest point of the whole answer (the running month from today on), or `null` without months. */
export const deepestLow = (p: PlanAccount, today: string): RangePoint | null => deepest(lowsOf(p, today))?.low ?? null;

/** Whole euros, rounded up so the amount is enough. */
const roundUp = (cents: number) => Math.ceil(Math.max(0, cents) / 100) * 100;

export interface TopUp {
  /** Cents to add, rounded up to whole euros, to stay at zero and to stay on the buffer: cumulative, from the deepest low of the answer. */
  toZero: number;
  toBuffer: number;
  /** `red`: the deepest low is below zero (the line asks `toZero`); `buffer`: it is under the buffer only (the line asks `toBuffer`). */
  state: 'red' | 'buffer';
  /** The day of the deepest low. */
  date: string;
  /** When the money has to be there, for the line's threshold: the first day under it in the running month (from today on), else the first month under it (the wire has no days for a future month). */
  by: { month: string; date: string | null };
}

/**
 * What an account needs to stay above zero (and above its buffer) over the running month and the next ones. A balance lifts every later
 * month, so the amounts are cumulative, not added: the deepest low alone decides. `null` when the account never goes under its buffer.
 */
export function topUp(p: PlanAccount, today: string): TopUp | null {
  const lows = lowsOf(p, today);
  const deep = deepest(lows);
  if (!deep || deep.low.balance >= p.buffer) return null;
  const lowest = deep.low.balance;
  const state = lowest < 0 ? 'red' : 'buffer';
  const threshold = state === 'red' ? 0 : p.buffer;
  const first = lows.find((x) => x.low.balance < threshold) ?? deep;
  // shortcut: without `days` the running month's moment is today, because the wire's whole-month low may be a day that has passed.
  const date = first.month === today.slice(0, 7) ? (daysFrom(p, first.month, today).find((d) => d.balance < threshold)?.date ?? today) : null;
  return { toZero: roundUp(-lowest), toBuffer: roundUp(p.buffer - lowest), state, date: deep.low.date, by: { month: first.month, date } };
}

/** "Aanvullen: € 397 voor december om niet onder nul te komen · laagste punt 12 jan"; a day of the running month: "… € 140 vóór 24 nov …"; the buffer: "… om boven je buffer te blijven …". */
export function topUpText(t: TopUp): string {
  const red = t.state === 'red';
  const when = t.by.date ? 'vóór ' + dateShort(t.by.date) : 'voor ' + MONTHS[monthIndex(t.by.month)];
  return 'Aanvullen: ' + eur0(red ? t.toZero : t.toBuffer) + ' ' + when + (red ? ' om niet onder nul te komen' : ' om boven je buffer te blijven') + ' · laagste punt ' + dateShort(t.date);
}

// ---------- Budget: free to spend ----------

/** The hatched buffer segment and swatch (as the mockup). */
export const HATCH = 'repeating-linear-gradient(135deg, var(--muted) 0 2px, transparent 2px 6px)';

export interface BudgetRow {
  key: string;
  label: string;
  note: string;
  amount: string;
  /** The swatch before the label (a colour or the hatch). */
  sq?: string;
  sub?: boolean;
  bold?: boolean;
}

/** An entry the budget lists and "Per categorie" shows as a spending row: a budget (even of € 0), a plan or something spent. An entry that only carries fixed costs (`recurring`) is not one (0.9.1-5b). */
export const isSpendingRow = (b: PlanBudget) => b.source === 'budget' || b.plan !== 0 || b.spent !== 0;

/** The fixed costs ("vast") of a budgeted category in the month; 0 for a category on its average, whose assigned items count outside its plan. */
const fixedOf = (b: PlanBudget) => (b.source === 'budget' ? (b.recurring ?? 0) : 0);

/** What one budget entry says about itself in the breakdown: spent against the plan (running month) or the full plan; with fixed costs the plan is the extra above them. */
function budgetNote(b: PlanBudget, running: boolean): string {
  const fixed = fixedOf(b);
  const extra = b.monthExtra ? ' · tijdelijk extra ' + eur(b.monthExtra) : '';
  const average = 'Gemiddelde ' + eur(b.plan - (b.monthExtra ?? 0)) + extra;
  if (running) return b.source === 'budget' ? eur(b.spent) + ' van ' + eur(b.plan) + (fixed > 0 ? ' extra al besteed · vast ' + eur(fixed) : ' al besteed') + extra : average + ' · ' + eur(b.spent) + ' al besteed';
  if (b.source !== 'budget') return average;
  // "Totaal" is what the month costs in the plan, as the sum line of Planning instellen: the extra plus the fixed costs.
  return (fixed > 0 ? 'Extra ' + eur(b.plan) + ' · totaal ' + eur(fixed + b.plan) : 'Volledig budget ' + eur(b.plan)) + extra;
}

/**
 * The figures of an account's "Vrij te besteden" card for the month `m`. The rows add up to `m.left`: start, still to receive, fixed
 * costs (recurring and pending), one-off and planned, the budgets (their rest), savings and the buffer. `name` is the category's
 * name and `colour` its colour, from the category tree.
 */
export function budgetView(p: PlanAccount, m: PlanMonth, accountName: string, category: (id: number) => { name: string; colour: string }, freeColour: string) {
  const running = isRunningMonth(m);
  const name = MONTHS[monthIndex(m.month)];
  const start = lineAmount(m, running ? 'today' : 'start');
  const income = lineAmount(m, 'recurringIn');
  const fixed = -(lineAmount(m, 'recurringOut') + lineAmount(m, 'pending'));
  const oneOff = -lineAmount(m, 'planned');
  const budgets = -lineAmount(m, 'variable');
  const saved = -lineAmount(m, 'saving');
  const buffer = p.buffer;
  const entries = m.budgets.filter(isSpendingRow);

  const rows: BudgetRow[] = [{ key: 'start', label: running ? 'Saldo vandaag' : 'Startsaldo 1 ' + name, note: accountName, amount: eur(start), bold: true }];
  if (income) rows.push({ key: 'in', label: 'Nog te ontvangen', note: labelsOf(m, 'recurringIn'), amount: eur(income, true) });
  if (fixed) rows.push({ key: 'fixed', label: 'Vaste kosten', note: 'Nog te betalen deze maand', amount: eur(-fixed, true), sq: 'var(--c1)' });
  if (oneOff) rows.push({ key: 'one', label: 'Eenmalig en gepland', note: labelsOf(m, 'planned'), amount: eur(-oneOff, true), sq: 'var(--warn)' });
  const lastDay = new Date(Number(m.month.slice(0, 4)), monthIndex(m.month) + 1, 0).getDate();
  rows.push({ key: 'budgets', label: 'Budgetten', note: running ? 'Nog te besteden tot ' + lastDay + ' ' + name : 'Gereserveerd voor ' + name, amount: eur(-budgets, true) });
  // The sub rows only when they explain the row above (on the last day of the month the engine reserves nothing).
  if (entries.reduce((s, b) => s + b.rest, 0) === budgets) {
    for (const b of entries) {
      const c = category(b.categoryId);
      rows.push({ key: 'b' + b.categoryId, label: c.name, note: budgetNote(b, running), amount: eur(-b.rest, true), sq: c.colour, sub: true });
    }
  }
  if (saved) rows.push({ key: 'saving', label: 'Naar sparen en beleggen', note: 'Gespaard', amount: eur(-saved, true), sq: 'var(--c5)' });
  rows.push({ key: 'buffer', label: 'Buffer', note: 'Blijft altijd staan', amount: eur(-buffer, true), sq: HATCH });

  // The bar: fixed, each budget, one-off, savings, buffer, free; the scale is the larger of what there is and what is spoken for.
  const position = start + Math.max(income, 0);
  const spoken = Math.max(fixed, 0) + Math.max(oneOff, 0) + entries.reduce((s, b) => s + b.rest, 0) + Math.max(saved, 0);
  const total = Math.max(position, spoken + buffer) || 1;
  const parts: { w: number; bg: string }[] = [];
  const add = (cents: number, bg: string) => cents > 0 && parts.push({ w: (cents / total) * 100, bg });
  add(fixed, 'var(--c1)');
  for (const b of entries) add(b.rest, category(b.categoryId).colour);
  add(oneOff, 'var(--warn)');
  add(saved, 'var(--c5)');
  add(buffer, HATCH);
  add(m.left, freeColour);
  // Neighbours of one colour read as one piece (the 6 px summary bar gives every budget the same colour).
  const segs = parts.reduce<{ w: number; bg: string }[]>((out, s) => {
    const last = out[out.length - 1];
    if (last && last.bg === s.bg) last.w += s.w;
    else out.push({ ...s });
    return out;
  }, []);

  const aria = 'Van ' + eur0(position) + ' is ' + eur0(spoken) + ' voorzien voor verwachte kosten, ' + eur0(buffer) + ' is buffer en ' + eur0(Math.max(m.left, 0)) + ' is vrij.';
  return { rows, segs, aria };
}

/** The share of a budget entry's bar that is filled and the text next to it ("€ 66,90 van € 350,00"; "€ 12,00 te veel" over the plan). With fixed costs the plan is the extra: "€ 10,00 van € 5,00 extra · € 5,00 te veel · vast € 25,00". */
export function categoryBar(b: PlanBudget) {
  const over = b.spent > b.plan;
  const fixed = fixedOf(b);
  const text = eur(b.spent) + ' van ' + eur(b.plan) + (fixed > 0 ? ' extra' : '') + (over ? ' · ' + eur(b.spent - b.plan) + ' te veel' : '') + (fixed > 0 ? ' · vast ' + eur(fixed) : '') + (b.source === 'average' ? ' · gemiddelde' : '') + (b.monthExtra ? (b.source === 'average' ? ' + ' : ' · ') + 'tijdelijk extra ' + eur(b.monthExtra) : '');
  return { over, fill: over ? 100 : b.plan === 0 ? 0 : Math.round((b.spent / b.plan) * 100), text };
}

/** What the account's confirmed contribution items bring in `month` (cents): monthly ones always, quarterly and yearly ones in their month, none after their end date. */
export function expectedContributions(items: RecurringItem[], accountId: number, month: string): number {
  return items.filter((i) => i.accountId === accountId && i.kind === 'contribution' && i.state === 'confirmed').reduce((s, i) => s + itemAmountIn(i, month), 0);
}

/** "Jullie verwachte bijdragen (€ 900) dekken wat nodig is." / "… zijn € 72 minder dan nodig." */
export const contributionNote = (expected: number, need: number) =>
  expected >= need ? 'Jullie verwachte bijdragen (' + eur0(expected) + ') dekken wat nodig is.' : 'Jullie verwachte bijdragen (' + eur0(expected) + ') zijn ' + eur0(need - expected) + ' minder dan nodig.';

/** "Vaste kosten en budgetten € 800,45 · om de buffer van € 600 te halen € 70,73": what the required contribution is made of. */
export function needNote(c: PlanContribution, buffer: number): string {
  return 'Vaste kosten en budgetten ' + eur(c.costs) + (c.otherIncome > 0 ? ' − andere inkomsten ' + eur(c.otherIncome) : '') + (c.bufferGap > 0 ? ' · om de buffer van ' + eur0(buffer) + ' te halen ' + eur(c.bufferGap) : '');
}

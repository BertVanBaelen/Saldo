// Savings and investments (2.0): what the update form proposes and says, and the wording of growth. Amounts are whole cents.
// The figures themselves come from the server (GET /api/accounts/{id}/growth, GET /api/wealth); nothing here is stored.
import { dateYear, eur, MINUS } from './format';
import type { DayTransfers, GrowthPeriod } from './types';

export const PERIODS: { id: GrowthPeriod; label: string }[] = [
  { id: '6m', label: '6 mnd' },
  { id: '1y', label: '1 jaar' },
  { id: 'all', label: 'Alles' },
];

/** The first day of 6 or 12 months back from `today`, as the server counts it: the last day of a month without that day. */
function monthsBack(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Math.min(Date.UTC(y, m - 1 - months, d), Date.UTC(y, m - months, 0))).toISOString().slice(0, 10);
}

/**
 * What a growth is over: "in 1 jaar", or "sinds 3 juni 2026" for everything and for an account that began only later.
 * `from` and `today`: the first day of the figures and their last, the server's today.
 */
export function overText(period: GrowthPeriod, from: string, today: string): string {
  if (period === '6m' && from <= monthsBack(today, 6)) return 'in 6 maanden';
  if (period === '1y' && from <= monthsBack(today, 12)) return 'in 1 jaar';
  return 'sinds ' + dateYear(from);
}

/**
 * The recognised transfers after the day `after` through the day `through`, money out as a minus; `null` when there are none.
 * `after`: the day of the balance before. Without one (`null`) there is no proposal: the transfers do not say what was already there.
 */
export function proposal(transfers: DayTransfers[], after: string | null, through: string): number | null {
  if (after === null) return null;
  const list = transfers.filter((t) => t.date > after && t.date <= through);
  return list.length ? list.reduce((sum, t) => sum + t.amount, 0) : null;
}

/** What a balance earned since the one before it: its rise without the own money; `null` while that is unknown. */
export const interest = (balance: number, previous: number, ownIn: number | null): number | null => (ownIn === null ? null : balance - previous - ownIn);

/** What a typed balance gives, in one sentence: a loss has a word of its own, never a sign or a colour alone. */
export function gainLine(cents: number, kind: 'savings' | 'investment'): string {
  const amount = eur(Math.abs(cents));
  if (kind === 'investment') return cents === 0 ? 'Dat geeft geen winst of verlies.' : 'Dat geeft ' + amount + (cents > 0 ? ' winst.' : ' verlies.');
  if (cents === 0) return 'Dat geeft geen rente.';
  return cents > 0 ? 'Dat geeft ' + amount + ' rente.' : 'Dat is ' + amount + ' minder dan je zelf stortte.';
}

/** "+ 10,4 %" from tenths of a percent. */
export function percentText(tenths: number): string {
  const a = Math.abs(tenths);
  return (tenths > 0 ? '+ ' : tenths < 0 ? MINUS + ' ' : '') + Math.floor(a / 10) + ',' + (a % 10) + ' %';
}

/** What was earned since the beginning: "+€ 300,00 rente", "+€ 460,00 · + 9,2 %", "−€ 50,00 verlies · − 4,5 %". The percentage never breaks over two lines. */
export function totalText(total: number, percentTenths: number | null, kind: 'savings' | 'investment'): string {
  if (kind === 'savings') return eur(total, true) + ' rente';
  return eur(total, true) + (total < 0 ? ' verlies' : '') + (percentTenths === null ? '' : ' · ' + percentText(percentTenths).replaceAll(' ', '\u00a0'));
}

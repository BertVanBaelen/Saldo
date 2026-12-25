// Savings and investments (2.0): what the update form proposes and says, and the wording of growth. Amounts are whole cents.
// The figures themselves come from the server (GET /api/accounts/{id}/growth, GET /api/wealth); nothing here is stored.
import { eur, MINUS } from './format';
import type { DayTransfers, GrowthPeriod } from './types';

export const PERIODS: { id: GrowthPeriod; label: string }[] = [
  { id: '6m', label: '6 mnd' },
  { id: '1y', label: '1 jaar' },
  { id: 'all', label: 'Alles' },
];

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

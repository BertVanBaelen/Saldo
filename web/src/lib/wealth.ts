// Savings and investments (2.0): what the update form proposes and says, the wording of growth, and typed quantities and prices. Amounts are whole cents.
// The figures themselves come from the server (GET /api/accounts/{id}/growth, GET /api/wealth); nothing here is stored.
import { dateYear, eur, MINUS } from './format';
import type { DayTransfers, Growth, GrowthPeriod, Position, Trade } from './types';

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

/** Whether there was nothing before `from`: always for "Alles", and for a period the first account began in. */
const fromNothing = (period: GrowthPeriod, from: string, today: string) => period === 'all' || from > monthsBack(today, period === '6m' ? 6 : 12);

/**
 * What a growth is over: "in 1 jaar", or "sinds 3 juni 2026" when the first account began only later. "Alles" names no day: a fund counts
 * there what it had already earned on its first one, and over a period it does not.
 * `from` and `today`: the first day of the figures and their last, the server's today.
 */
export function overText(period: GrowthPeriod, from: string, today: string): string {
  if (period === 'all') return 'sinds het begin';
  if (fromNothing(period, from, today)) return 'sinds ' + dateYear(from);
  return period === '6m' ? 'in 6 maanden' : 'in 1 jaar';
}

/** Your own money put in over the same time, from the points of the chart: all of it when there was nothing before. */
export function ownOver(period: GrowthPeriod, points: Growth['points']): number {
  const last = points[points.length - 1];
  return last.own - (fromNothing(period, points[0].date, last.date) ? 0 : points[0].own);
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

/** What a typed balance gives, in one sentence: a loss has a word of its own, never a sign or a colour alone. `didPut`: "je zelf stortte". */
export function gainLine(cents: number, kind: 'savings' | 'investment', didPut: string): string {
  const amount = eur(Math.abs(cents));
  if (kind === 'investment') return cents === 0 ? 'Dat geeft geen winst of verlies.' : 'Dat geeft ' + amount + (cents > 0 ? ' winst.' : ' verlies.');
  if (cents === 0) return 'Dat geeft geen rente.';
  return cents > 0 ? 'Dat geeft ' + amount + ' rente.' : 'Dat is ' + amount + ' minder dan ' + didPut + '.';
}

/** "+ 10,4 %" from tenths of a percent. */
export function percentText(tenths: number): string {
  const a = Math.abs(tenths);
  return (tenths > 0 ? '+ ' : tenths < 0 ? MINUS + ' ' : '') + Math.floor(a / 10) + ',' + (a % 10) + ' %';
}

/**
 * What was earned since the beginning: "+€ 300,00 rente", "+€ 460,00 · + 9,2 %", "−€ 50,00 verlies · − 4,5 %". `unknown` (`totalUnknown` of
 * the server) makes it "rente onbekend" instead of 0, or "+€ 36,00 rente · deels onbekend", without a percentage of a part. What follows the
 * dot never breaks over two lines.
 */
export function totalText(total: number, percentTenths: number | null, kind: 'savings' | 'investment', unknown: boolean): string {
  if (unknown && total === 0) return kind === 'savings' ? 'rente onbekend' : 'groei onbekend';
  const more = unknown ? 'deels onbekend' : percentTenths === null ? '' : percentText(percentTenths);
  return eur(total, true) + (kind === 'savings' ? ' rente' : total < 0 ? ' verlies' : '') + (more && ' · ' + more.replaceAll(' ', '\u00a0'));
}

// ---------- ETFs and shares: a quantity in millionths of a piece (6 decimals), a price in hundredths of a cent (4) ----------

/** What leaves the house for the prices. */
export const PRICES_PRIVACY = "De koersdienst EODHD ziet welke ETF's je opvraagt en het adres van je server. Nooit hoeveel je ervan hebt.";

/** Thousands with spaces. Not with cents: "5 118,40" can also be 5 pieces at € 118,40. */
const SPACED = /^[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+(?:,(?!\d\d$)\d+)?$/;
/** Without € and the spaces of thousands. Any other space stays, so the number is refused: "12 5" is not 125. */
function bare(text: string): string {
  const t = text.trim().replace(/^€\s*|\s*€$/g, '');
  return SPACED.test(t) ? t.replace(/\s/g, '') : t;
}
/** "1.250": 1250 or 1,25? */
const UNCLEAR = /^([1-9]\d{0,2})\.(\d{3})$/;

/** A typed quantity or price as a whole number: "12,5", "1 250", "1.250,5", "12.5". `NaN` when it is unclear, has more decimals or is no number. */
export function parseScaled(text: string, decimals: 4 | 6): number {
  const t = bare(text);
  const m = UNCLEAR.test(t) ? null : (/^([1-9]\d{0,2}(?:\.\d{3})+|\d+)(?:,(\d+))?$/.exec(t) ?? /^(\d+)\.(\d+)$/.exec(t));
  const fraction = m?.[2] ?? '';
  return m && fraction.length <= decimals ? Number(m[1].replaceAll('.', '') + fraction.padEnd(decimals, '0')) : NaN;
}

/** Why `parseScaled` cannot read a text; `what`: "het aantal". */
export function scaledProblem(text: string, decimals: 4 | 6, what: string): string {
  const t = bare(text);
  const m = UNCLEAR.exec(t);
  if (m) return 'Schrijf ' + m[1] + m[2] + ' of ' + (m[1] + ',' + m[2]).replace(/,?0+$/, '') + '.';
  const example = ', bijvoorbeeld ' + (decimals === 6 ? '12,5' : '118,40') + '.';
  if (/\d\s+\d/.test(t)) return 'Schrijf ' + what + ' zonder spaties' + example;
  if ((/^[\d.]+[.,](\d+)$/.exec(t)?.[1] ?? '').length > decimals) return 'Hoogstens ' + decimals + ' cijfers na de komma.';
  return 'Vul ' + what + ' in' + example;
}

/** A quantity ("1250", "12,5") or price ("1.184,00") as `parseScaled` reads it back: a dot only in a price, which always has its comma. */
export function scaledText(n: number, decimals: 4 | 6): string {
  const s = String(n).padStart(decimals + 1, '0');
  const whole = s.slice(0, -decimals);
  const fraction = s.slice(-decimals).replace(/0+$/, '');
  return decimals === 4 ? whole.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + fraction.padEnd(2, '0') : whole + (fraction && ',' + fraction);
}

/** The shape and the check digit of an ISIN, as the server checks them: a typing error costs no call. */
export function validIsin(text: string): boolean {
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(text)) return false;
  // Letters become two digits (A is 10), then Luhn from the right.
  const digits = [...text].map((c) => parseInt(c, 36)).join('');
  const sum = [...digits].reverse().reduce((s, c, i) => {
    const n = Number(c) * (1 + (i % 2));
    return s + Math.floor(n / 10) + (n % 10);
  }, 0);
  return sum % 10 === 0;
}

/** What one piece cost on average, in cents: `own` is what the pieces cost together, so only for a position without a sale. */
export const averageCost = (own: number, quantity: number): number => Number((BigInt(own) * 1_000_000n + BigInt(quantity) / 2n) / BigInt(quantity));

/** What a quantity costs at a price, in cents, half a cent up, as the server stores it. */
export const tradeTotal = (quantity: number, price: number): number => Number((BigInt(quantity) * BigInt(price) + 50_000_000n) / 100_000_000n);

/** "12,5 stuks", "1 stuk"; below 0 when a purchase is missing. `signed`: what comes in or goes out, "+60 stuks". */
export const piecesText = (n: number, signed = false): string =>
  (n < 0 ? MINUS : signed ? '+' : '') + scaledText(Math.abs(n), 6) + (Math.abs(n) === 1_000_000 ? ' stuk' : ' stuks');

// ---------- What came from Saxo ----------

/** Also after unlinking, and then its price can still be chosen. */
export const fromSaxo = (p: Position): boolean => p.brokerQuantity !== null || p.trades.some((t) => t.origin !== 'typed');

/** The pieces that Saxo counts more than Saldo, below 0 for fewer; 0 when they agree or Saxo's count is not known. */
export const differenceOf = (p: Position): number => (p.brokerQuantity === null ? 0 : p.brokerQuantity - p.quantity);

/** A "Beginstand" for which nobody typed what was paid: it counts for its pieces at the price of that day, 0 while that is not known. */
export const isEstimate = (t: Trade): boolean => t.origin === 'opening' && t.amount === tradeTotal(t.quantity, t.price);

/** What a line of an ETF or share is called in a sentence. */
export const lineName = (t: Trade): string => (t.origin === 'opening' ? 'beginstand' : t.origin === 'difference' ? 'verschil' : t.kind === 'sell' ? 'verkoop' : 'aankoop');
export const lineGone = (t: Trade): string => (t.origin === 'difference' ? 'Dit ' : 'Deze ') + lineName(t) + ' was al verwijderd';

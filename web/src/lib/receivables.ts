// Helpers of the receivables screens (1.1, "Vorderingen"), pure but for `rejectAll`. Money is integer cents, no React.
// The server owns every figure; the one rule the client repeats is the equal division, so the editor can preview
// what the server will accept (`equalShares` is the port of `EqualShares` in server/internal/ledger/receivables.go).
import { api } from './api';
import { eur } from './format';
import type { Receivable, ReceivableLinkInput, ReceivablePersonRef, ReceivableShare, RepaymentProposal, ShareState } from './types';

/** At most 20 people per advance (the server refuses more). */
export const MAX_PEOPLE = 20;

/**
 * Divides `total` cents over `n` positions: everyone gets `floor(total / n)` and the remainder cents go one each to the
 * first positions, in list order. The payer, when included, is the last position, so never gets a remainder cent.
 * 1000 over 3 gives 334, 333, 333; 1 over 2 gives 1, 0 (the server refuses a share of 0). Empty for `n < 1`.
 */
export function equalShares(total: number, n: number): number[] {
  if (!Number.isInteger(n) || n < 1) return [];
  const t = Math.max(0, Math.trunc(total));
  const base = Math.floor(t / n);
  const rem = t % n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

/** What the payer keeps ("Jouw deel"): the anchor amount (positive cents) minus the shares; negative when the shares are too much. */
export function ownShare(total: number, shares: number[]): number {
  return Math.abs(total) - shares.reduce((a, b) => a + b, 0);
}

export interface DivisionInput {
  /** The anchor amount as positive cents. */
  total: number;
  /** The chosen people, in the order shown: that order decides who gets a remainder cent. */
  people: ReceivablePersonRef[];
  /** "Ik betaal ook een deel": the payer takes the last position and the whole amount is divided. */
  payerIncluded: boolean;
  /** The repayable amount; only used when the payer is not included. Default: `total`. */
  repayable?: number;
}

export interface DivisionRow {
  personId: number;
  name: string;
  amount: number;
  /** This person got one of the remainder cents ("+1 ct"). */
  extraCent: boolean;
}

export interface DivisionPreview {
  rows: DivisionRow[];
  /** What the payer keeps, `total - Σ rows`. Negative is never valid. */
  ownShare: number;
  /** The amount that was divided. */
  repayable: number;
  /** The server would accept this division: 1 to 20 people, every share above 0, nothing more than `total`. */
  valid: boolean;
}

/**
 * The preview list of an equal division: "Anna € 3,34 (+1 ct)", "Bram € 3,33", ... and the payer's own share.
 * 1000 over three people without the payer gives 334, 333, 333 and an own share of 0. With the payer included, 5000 over
 * three people gives 1250 each and the payer keeps 1250.
 */
export function divisionPreview({ total, people, payerIncluded, repayable }: DivisionInput): DivisionPreview {
  const whole = Math.abs(total);
  const r = payerIncluded ? whole : Math.max(0, Math.trunc(repayable ?? whole));
  const positions = people.length + (payerIncluded ? 1 : 0);
  const shares = equalShares(r, positions);
  const base = positions > 0 ? Math.floor(r / positions) : 0;
  const rows = people.map((p, i) => ({ personId: p.id, name: p.name, amount: shares[i], extraCent: shares[i] > base }));
  const own = ownShare(whole, rows.map((x) => x.amount));
  return {
    rows,
    ownShare: own,
    repayable: r,
    valid: people.length >= 1 && people.length <= MAX_PEOPLE && r <= whole && rows.every((x) => x.amount > 0),
  };
}

/** One person's share on one receivable. */
export interface PersonShare {
  receivable: Receivable;
  share: ReceivableShare;
}

/** One person with everything they owe, across the receivables given ("Per persoon"). */
export interface PersonGroup {
  person: ReceivablePersonRef;
  accountId: number;
  /** Their shares, oldest expense first. */
  shares: PersonShare[];
  /** Number of expenses (receivables) they have a share on. */
  expenses: number;
  owed: number;
  linked: number;
  paid: number;
  forgiven: number;
  outstanding: number;
}

/**
 * Groups the shares of the receivables by person (by id: people belong to one account, so two "Anna"s of different
 * accounts stay apart). Most outstanding first, then by name. `openOnly` keeps only the shares with money outstanding
 * and drops people with none, for the "Open" filter.
 */
export function byPerson(receivables: Receivable[], opts: { openOnly?: boolean } = {}): PersonGroup[] {
  const groups = new Map<number, PersonGroup>();
  for (const r of receivables) {
    for (const s of r.shares) {
      if (opts.openOnly && s.outstanding <= 0) continue;
      let g = groups.get(s.person.id);
      if (!g) {
        g = { person: s.person, accountId: r.accountId, shares: [], expenses: 0, owed: 0, linked: 0, paid: 0, forgiven: 0, outstanding: 0 };
        groups.set(s.person.id, g);
      }
      g.shares.push({ receivable: r, share: s });
      g.expenses += 1;
      g.owed += s.amount;
      g.linked += s.linked;
      g.paid += s.paid;
      g.forgiven += s.forgiven;
      g.outstanding += s.outstanding;
    }
  }
  const out = [...groups.values()];
  for (const g of out) g.shares.sort((a, b) => a.receivable.bookingDate.localeCompare(b.receivable.bookingDate) || a.receivable.id - b.receivable.id);
  return out.sort((a, b) => b.outstanding - a.outstanding || a.person.name.localeCompare(b.person.name, 'nl'));
}

export interface Progress {
  /** `aria-valuenow`: cents repaid (linked or paid in cash). */
  now: number;
  /** `aria-valuemax`: cents owed. */
  max: number;
  /** 0 to 1, for the bar. */
  ratio: number;
  /** `aria-valuetext`: "€ 15,00 van € 80,00 terug". */
  text: string;
  /** The summary line: "€ 15,00 van € 80,00 terugbetaald". */
  line: string;
}

/** How far a receivable, a share or a sum of them is repaid; `paid` defaults to 0 for the totals of GET /api/receivables. */
export function progress(p: { owed: number; linked: number; paid?: number }): Progress {
  const now = p.linked + (p.paid ?? 0);
  const max = p.owed;
  const pair = eur(now) + ' van ' + eur(max);
  return { now, max, ratio: max > 0 ? Math.min(1, Math.max(0, now / max)) : 0, text: pair + ' terug', line: pair + ' terugbetaald' };
}

const STATE_LABELS: Record<Exclude<ShareState, 'open'>, string> = {
  repaid: 'Terugbetaald',
  paid: 'Betaald (contant)',
  forgiven: 'Kwijtgescholden',
};

/**
 * The state chip of a share: "Open" (nothing repaid yet), "Nog € 15,00 open" (partly repaid; only with `amount`, the whole
 * share, so the chip never repeats the amount that is already shown next to it), "Terugbetaald", "Betaald (contant)" or
 * "Kwijtgescholden".
 */
export function stateLabel(s: { state: ShareState; outstanding: number; amount?: number }): string {
  if (s.state !== 'open') return STATE_LABELS[s.state];
  return s.amount !== undefined && s.outstanding < s.amount ? 'Nog ' + eur(s.outstanding) + ' open' : 'Open';
}

/**
 * The proposals the viewer can act on: every link's receivable is in the list and editable. The Vorderingen cards and the
 * Start block show only these (a member who only reads gets none from the server anyway).
 */
export function actionable(list: { receivables: Receivable[]; proposals: RepaymentProposal[] }): RepaymentProposal[] {
  const byId = new Map(list.receivables.map((r) => [r.id, r]));
  return list.proposals.filter((p) => p.links.length > 0 && p.links.every((l) => byId.get(l.receivableId)?.canEdit));
}

/** "Ja, koppelen" / "Koppelen": the proposal's links as POST /api/receivable-links takes them (valid input as they stand). */
export const proposalLinks = (p: RepaymentProposal): ReceivableLinkInput[] => p.links.map((l) => ({ shareId: l.shareId, amount: l.amount }));

/** "Nee" / "Niet dit": every share of the proposal is rejected, or a shared payment would come back with the shares that are left. */
export async function rejectAll(p: RepaymentProposal): Promise<void> {
  for (const l of p.links) await api.rejectProposal(p.transactionId, l.shareId);
}

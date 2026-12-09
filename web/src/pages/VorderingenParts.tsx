// Small pieces shared by the Vorderingen page, its detail sheet and the proposal cards (1.1, plan section 7): texts, the
// progress bar, the initial of a name and the state chip of a share. No requests here.
import { MONTHS, toDate } from '../lib/format';
import { stateLabel } from '../lib/receivables';
import type { ProposalEvidence, ReceivableShare } from '../lib/types';

export const OFFLINE_TOAST = 'Je bent offline · wijzigen kan weer zodra je verbinding hebt';

/** "4 december" (the year is left out: the lists of open money are recent). */
export function dayMonth(d: string): string {
  const x = toDate(d);
  return x.getDate() + ' ' + MONTHS[x.getMonth()];
}

/** Why a repayment is proposed, in words. A proposal is never applied by itself. */
export const EVIDENCE: Record<ProposalEvidence, string> = {
  sender: 'Zelfde afzender als eerder',
  amount: 'Bedrag komt overeen',
  name: 'Naam komt overeen',
  combined: 'Gedeelde betaling',
};

/** Cents as typed in an amount field: 1234 gives "12,34". */
export const fmtIn = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export const plural = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many);

/** A thin progress bar with a text equivalent (`valuetext`). Nothing when there is nothing to repay. */
export function Bar({ now, max, text, label }: { now: number; max: number; text: string; label: string }) {
  if (max <= 0) return null;
  const clamped = Math.max(0, Math.min(now, max));
  return (
    <div className="vd-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={clamped} aria-valuetext={text}>
      <span style={{ width: (clamped / max) * 100 + '%' }} />
    </div>
  );
}

/** The round initial of a counterparty or a person, in one of the six pastels (the same name always gets the same one). */
export function Initial({ name }: { name: string }) {
  const letter = (name.match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 6;
  return (
    <span className="avatar avatar--md vd-av" style={{ background: 'var(--c' + (h + 1) + ')' }} aria-hidden="true">
      {letter}
    </span>
  );
}

/** "Open" / "Nog € 15,00 open" / "Terugbetaald" / "Betaald (contant)" / "Kwijtgescholden". */
export function StateChip({ share }: { share: Pick<ReceivableShare, 'state' | 'outstanding' | 'amount'> }) {
  const tone = share.state === 'open' ? 'chip--warn' : share.state === 'forgiven' ? 'vd-chip--quiet' : 'chip--ok';
  return <span className={'chip ' + tone}>{stateLabel(share)}</span>;
}

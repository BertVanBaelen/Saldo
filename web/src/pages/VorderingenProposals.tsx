// "Mogelijke terugbetalingen" (1.1, plan section 7): incoming rows that probably repay a share. A proposal is derived by the
// server on read and never applied by itself: "Ja, koppelen" links it, "Nee" rejects it, "Ander voorschot…" picks another share.
// Every card says why it was proposed. Only editors get proposals; the cards are left out for anything the viewer cannot change.
import { useState } from 'react';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { ResponsivePicker } from '../components/ResponsivePicker';
import { OfflineHint, SheetHeader, useIsDesktop } from '../components/ui';
import { eur } from '../lib/format';
import type { Receivable, ReceivableShare, RepaymentProposal } from '../lib/types';
import { dayMonth, EVIDENCE } from './VorderingenParts';

export interface ProposalsProps {
  proposals: RepaymentProposal[];
  receivables: Receivable[];
  /** A request runs: every button waits. */
  busy: boolean;
  onAccept: (p: RepaymentProposal) => void;
  onReject: (p: RepaymentProposal) => void;
  /** The share picked under "Ander voorschot…". */
  onOther: (p: RepaymentProposal, share: ReceivableShare) => void;
}

export function Proposals({ proposals, receivables, busy, onAccept, onReject, onOther }: ProposalsProps) {
  const desktop = useIsDesktop();
  const { online } = useApp();
  const [other, setOther] = useState<{ p: RepaymentProposal; el: HTMLElement } | null>(null);
  const byId = new Map(receivables.map((r) => [r.id, r]));
  const cards = proposals.filter((p) => p.links.length > 0 && p.links.every((l) => byId.get(l.receivableId)?.canEdit));
  if (!cards.length) return null;

  // The other open shares the row could repay: the same account, the share's expense not after the payment, money still open.
  const targets = other
    ? receivables
        .filter((r) => r.canEdit && r.accountId === other.p.accountId && r.bookingDate <= other.p.bookingDate)
        .flatMap((r) => r.shares.filter((s) => s.state === 'open' && s.outstanding > 0).map((s) => ({ r, s })))
    : [];

  return (
    <section className="vd-props anim-in" aria-labelledby="vd-props-title">
      <h2 className="label" id="vd-props-title">
        Mogelijke terugbetalingen
      </h2>
      <ul className="vd-prop-list">
        {cards.map((p) => (
          <li key={p.transactionId}>
            <div className="vd-prop" role="group" aria-label={p.counterparty + ' stuurde ' + eur(p.amount)}>
              <p className="vd-prop-title">
                <strong>{p.counterparty}</strong> stuurde <span className="mono">{eur(p.amount)}</span> op {dayMonth(p.bookingDate)}
              </p>
              <ul className="vd-prop-for">
                {p.links.map((l) => (
                  <li key={l.shareId}>
                    voor <strong>{byId.get(l.receivableId)?.counterparty}</strong> · {l.person.name}
                    {p.links.length > 1 && (
                      <>
                        {' '}
                        · <span className="mono">{eur(l.amount)}</span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {p.rest > 0 && (
                <p className="vd-prop-rest">
                  <span className="mono">{eur(p.rest)}</span> blijft inkomen
                </p>
              )}
              <p className="vd-prop-why">
                <Icon name="info" size={14} stroke={2.2} />
                {EVIDENCE[p.evidence]}
              </p>
              <div className="vd-prop-actions">
                <button type="button" className="btn btn--primary" disabled={busy} aria-disabled={!online || undefined} onClick={() => onAccept(p)}>
                  Ja, koppelen
                </button>
                <button type="button" className="btn btn--ghost" disabled={busy} aria-disabled={!online || undefined} onClick={() => onReject(p)}>
                  Nee
                </button>
                <button type="button" className="btn btn--ghost" aria-haspopup="dialog" disabled={busy} onClick={(e) => setOther({ p, el: e.currentTarget })}>
                  Ander voorschot…
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <OfflineHint action="Koppelen" />
      <ResponsivePicker open={!!other} anchor={other?.el ?? null} label="Ander voorschot kiezen" onClose={() => setOther(null)} sheetClassName="vd-pick" popoverClassName="vd-pop">
        {other && !desktop && <SheetHeader title="Ander voorschot" description={other.p.counterparty + ' · ' + eur(other.p.amount)} onClose={() => setOther(null)} />}
        {targets.length === 0 ? (
          <p className="vd-pick-empty">Er is geen ander voorschot dat bij deze betaling past.</p>
        ) : (
          <ul className="vd-targets">
            {targets.map(({ r, s }, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="vd-target"
                  data-autofocus={i === 0 || undefined}
                  onClick={() => {
                    const p = other!.p;
                    setOther(null);
                    onOther(p, s);
                  }}
                >
                  <span className="vd-target-name">
                    {s.person.name} · {r.counterparty}
                  </span>
                  <span className="vd-target-sub">
                    {dayMonth(r.bookingDate)} · nog {eur(s.outstanding)} open
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </ResponsivePicker>
    </section>
  );
}

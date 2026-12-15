// Start: the "Vorderingen" card (plan 1.3-5): how far the money owed to you is repaid, the first repayment to confirm with
// "Koppelen" / "Niet dit" in place, and who still owes what. The figures are the server's (GET /api/receivables, `state=open`);
// the card renders nothing when there is nothing to show. Its CSS (.vw-*) lives in Start.css.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { delay, OfflineHint } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { dateShort, daysBetween, eur, names } from '../lib/format';
import { actionable, byPerson, progress, proposalLinks, rejectAll, type PersonGroup } from '../lib/receivables';
import type { ReceivableList, RepaymentProposal } from '../lib/types';
import { useMutationGuard } from '../lib/useMutationGuard';
import { Bar, EVIDENCE, Initial, OFFLINE_TOAST } from './VorderingenParts';

/** The people shown by name; the rest is "+ N anderen". */
const TOP = 3;
/** From this many days open the age of a share is shown in the warning colour. */
const WARN_DAYS = 14;

/** Something is open or a repayment waits: otherwise Start shows no card and gives it no slot. */
export const hasReceivables = (list: ReceivableList | null): list is ReceivableList => !!list && (list.totals.outstanding > 0 || actionable(list).length > 0);

/** What happened to the proposal: shown in place of the block until the card leaves. */
type Note = { linked: true; text: string; linkIds: number[] } | { linked: false };

export function ReceivablesCard({ list, onChanged }: { list: ReceivableList; onChanged: () => void }) {
  const { today, online, toast } = useApp();
  const [busy, run] = useMutationGuard();
  const [note, setNote] = useState<Note | null>(null);
  if (!hasReceivables(list)) return null;

  const people = byPerson(list.receivables, { openOnly: true });
  const proposals = actionable(list);
  const p = note ? undefined : proposals[0];
  const waiting = new Set(p?.links.map((l) => l.person.id));
  const prog = progress(list.totals);
  const rest = people.slice(TOP);
  const forWhat = (x: RepaymentProposal) => [...new Set(x.links.map((l) => list.receivables.find((r) => r.id === l.receivableId)!.counterparty))];

  /** One request at a time; offline nothing is sent. The list is read again after a success and after a failure. */
  const act = (fn: () => Promise<Note | null>) =>
    run(async () => {
      if (!online) return toast(OFFLINE_TOAST);
      try {
        setNote(await fn());
      } catch (e) {
        toast(errorMessage(e));
      }
      onChanged();
    });
  const link = (x: RepaymentProposal) =>
    act(async () => {
      const shares = new Set(x.links.map((l) => l.shareId));
      const res = await api.linkRepayment(x.transactionId, proposalLinks(x));
      const linkIds = res.receivables.flatMap((r) => r.shares.filter((s) => shares.has(s.id)).flatMap((s) => s.links.filter((k) => k.transactionId === x.transactionId).map((k) => k.id)));
      const who = [...new Set(x.links.map((l) => l.person.name))];
      return { linked: true, text: 'Gekoppeld. ' + names(who) + (who.length > 1 ? ' hebben' : ' heeft') + ' terugbetaald.', linkIds };
    });
  const reject = (x: RepaymentProposal) =>
    act(async () => {
      await rejectAll(x);
      return { linked: false };
    });
  // Unlinking stores a rejection: the payment is not proposed again (Vorderingen > the expense can link it by hand).
  const undo = (ids: number[]) =>
    act(async () => {
      for (const id of ids) await api.unlinkRepayment(id);
      return null;
    });

  const sub = (g: PersonGroup) => {
    if (waiting.has(g.person.id)) return <span className="vw-chip">Te koppelen</span>;
    if (g.linked + g.paid > 0) return <span className="vw-person-sub">{progress(g).text}</span>;
    const oldest = g.shares[0].receivable;
    const days = daysBetween(oldest.bookingDate, today);
    return (
      // The description gives way (ellipsis) before the age does.
      <span className={'vw-person-sub vw-person-age' + (days >= WARN_DAYS ? ' vw-person-sub--warn' : '')}>
        <span className="vw-person-what">{oldest.counterparty}</span>
        <span>{'\u00a0· ' + (days === 1 ? '1 dag' : days + ' dagen') + ' open'}</span>
      </span>
    );
  };

  return (
    <section className="section anim-in" style={delay(115)} aria-labelledby="start-recv-title">
      <div className="section-head start-col-head">
        <h2 className="section-title" id="start-recv-title">
          Vorderingen
        </h2>
        <Link className="section-meta" to="/vorderingen">
          {eur(list.totals.outstanding)} open
        </Link>
      </div>
      <div className="card vw-card">
        {prog.max > 0 && (
          <div className="vw-sum">
            <Bar now={prog.now} max={prog.max} text={prog.text} label="Terugbetaald" />
            <p className="vw-dim">
              <span className="mono">{eur(prog.now)}</span> van {eur(prog.max)} terug · {people.length === 1 ? '1 persoon' : people.length + ' personen'}
            </p>
          </div>
        )}
        {p && (
          <div className="vw-match" role="group" aria-label={'Mogelijke terugbetaling van ' + names([...new Set(p.links.map((l) => l.person.name))])}>
            <div className="vw-match-top">
              <Initial name={p.links[0].person.name} />
              <div className="vw-match-text">
                <p className="vw-kicker">Betaling gevonden</p>
                <p className="vw-match-title">
                  <strong>{names([...new Set(p.links.map((l) => l.person.name))])}</strong> stuurde <span className="mono">{eur(p.amount)}</span>
                </p>
                <p className="vw-match-sub">
                  {dateShort(p.bookingDate)} · voor {names(forWhat(p))} · {EVIDENCE[p.evidence].toLowerCase()}
                </p>
              </div>
            </div>
            <div className="vw-match-actions">
              <button type="button" className="btn btn--primary" disabled={busy} aria-disabled={!online || undefined} onClick={() => link(p)}>
                Koppelen
              </button>
              <button type="button" className="btn btn--ghost" disabled={busy} aria-disabled={!online || undefined} onClick={() => reject(p)}>
                Niet dit
              </button>
            </div>
            {proposals.length > 1 && <p className="vw-dim">+ {proposals.length - 1} meer te bevestigen</p>}
            <OfflineHint action="Koppelen" />
          </div>
        )}
        {note && (
          <div className={'vw-note' + (note.linked ? '' : ' vw-note--plain')} role="status">
            {note.linked && <Icon name="check" size={18} stroke={2.4} />}
            <span>{note.linked ? note.text : 'Niet gekoppeld. De betaling blijft bij Vorderingen.'}</span>
            {note.linked && note.linkIds.length > 0 && (
              <button type="button" className="vw-undo" disabled={busy} aria-disabled={!online || undefined} onClick={() => undo(note.linkIds)}>
                Ongedaan maken
              </button>
            )}
          </div>
        )}
        {people.length > 0 && (
          <ul className="vw-people" aria-label="Wie je nog iets moet">
            {people.slice(0, TOP).map((g) => (
              <li key={g.person.id}>
                <Link className="vw-person" to="/vorderingen">
                  <Initial name={g.person.name} />
                  <span className="vw-person-main">
                    <span className="vw-person-name">{g.person.name}</span>
                    {sub(g)}
                  </span>
                  <span className="mono vw-person-amt">{eur(g.outstanding)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {rest.length > 0 && (
          <p className="vw-more">
            + {rest.length} {rest.length === 1 ? 'ander' : 'anderen'} · <span className="mono">{eur(rest.reduce((n, g) => n + g.outstanding, 0))}</span>
          </p>
        )}
        <Link className="vw-foot" to="/vorderingen">
          Alle vorderingen
          <Icon name="chevron" size={18} />
        </Link>
      </div>
    </section>
  );
}

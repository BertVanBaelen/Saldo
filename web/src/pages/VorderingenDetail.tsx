// The detail of one advance (1.1, plan section 7): who still owes what, the payments linked to each share, and what an editor
// can do: link a payment by hand, mark the rest as paid in cash, forgive it, undo either, unlink a payment, change the advance.
// A sheet on a phone, a side panel from 1024 px. The steps (the picker of a payment, its amount, the confirmations) replace the
// content of the sheet instead of opening popovers, so nothing hangs outside the panel. The server owns every figure: each
// write answers the receivable as it is now, and the page keeps the sheet on that answer and loads its list again.
// Members who only read see everything without the buttons.
import { useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader, SkelList, useIsDesktop } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { dateShort, dateYear, eur, parseMoney } from '../lib/format';
import { progress } from '../lib/receivables';
import type { Receivable, ReceivableShare, RepaymentCandidate, SettlementKind } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { AmountInput } from '../ui';
import { Bar, dayMonth, fmtIn, OFFLINE_TOAST, StateChip } from './VorderingenParts';

export interface DetailProps {
  receivable: Receivable;
  onClose: () => void;
  /** After a write: the server's answer. The page keeps the sheet on it and loads its list again. */
  onChanged: (r: Receivable) => void;
  /** "Voorschot aanpassen": the page opens the advance editor. */
  onAdjust: () => void;
  /** "Stuur bericht" on an open share: the page opens the message sheet for that share. Without it the button is left out. */
  onRemind?: (share: ReceivableShare) => void;
}

type View =
  | { k: 'main' }
  | { k: 'confirm'; kind: SettlementKind; shareId: number }
  | { k: 'pick'; shareId: number }
  | { k: 'amount'; shareId: number; cand: RepaymentCandidate };

export function ReceivableDetail(props: DetailProps) {
  const desktop = useIsDesktop();
  const titleId = useId() + '-title';
  return (
    <Sheet onClose={props.onClose} labelledBy={titleId} variant={desktop ? 'panel' : 'sheet'} className="vd-sheet">
      <Body {...props} titleId={titleId} />
    </Sheet>
  );
}

function BackButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="sheet-close sheet-back" aria-label="Terug" disabled={disabled} onClick={onClick}>
      <Icon name="back" size={20} stroke={2.4} />
    </button>
  );
}

function Body({ receivable: r, onChanged, onAdjust, onRemind, onClose, titleId }: DetailProps & { titleId: string }) {
  const { online, toast } = useApp();
  const [view, setView] = useState<View>({ k: 'main' });
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const edit = r.canEdit;

  // Focus follows the view: the first choice of a step when it opens, the button that opened it when it closes (the × when that
  // button is gone). A selector, set before the render that shows its target.
  const root = useRef<HTMLDivElement>(null);
  const focusSel = useRef<string | null>(null);
  const opener = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sel = focusSel.current;
    if (!sel) return;
    focusSel.current = null;
    const el = root.current?.querySelector<HTMLElement>(sel) ?? root.current?.querySelector<HTMLElement>('[data-key="close"]');
    el?.focus();
  });
  const open = (v: View, key: string) => {
    opener.current = key;
    focusSel.current = v.k === 'amount' ? 'input[name="link-amount"]' : '[data-autofocus]';
    setError(null);
    setView(v);
  };
  const back = () => {
    focusSel.current = opener.current ? '[data-key="' + opener.current + '"]' : null;
    setError(null);
    setView({ k: 'main' });
  };

  /** One write at a time. The answer is the receivable as it is now; a failure shows the server's text and loads the advance again. */
  const write = (work: () => Promise<Receivable | undefined>, done?: string) =>
    run(async () => {
      if (!online) {
        toast(OFFLINE_TOAST);
        return;
      }
      setError(null);
      try {
        const next = await work();
        if (next) onChanged(next);
        if (view.k !== 'main') focusSel.current = opener.current ? '[data-key="' + opener.current + '"]' : null;
        setView({ k: 'main' });
        if (done) toast(done);
      } catch (e) {
        setError(errorMessage(e));
        // Another editor, or a payment linked meanwhile, may have changed it: show what is true now.
        api.receivableOf(r.transactionId).then(onChanged, () => undefined);
      }
    });
  /** A button that asks for the network: while offline it says so (aria-disabled keeps it reachable). */
  const act = (fn: () => void) => () => {
    if (!online) return toast(OFFLINE_TOAST);
    fn();
  };

  const share = view.k === 'main' ? undefined : r.shares.find((s) => s.id === view.shareId);
  const lead = <BackButton onClick={back} disabled={busy} />;

  // ---------- Confirm: paid in cash, forgiven ----------

  if (view.k === 'confirm' && share) {
    const forgive = view.kind === 'forgiven';
    return (
      <div className="vd-detail" ref={root}>
        <SheetHeader id={titleId} title={forgive ? 'Kwijtschelden?' : 'Markeer als betaald?'} description={share.person.name + ' · ' + r.counterparty} lead={lead} busy={busy} onClose={onClose} />
        <p className="vd-confirm">
          {forgive
            ? eur(share.outstanding) + ' telt dan als jouw uitgave op ' + dateYear(r.bookingDate) + ', de datum van de oorspronkelijke transactie. Eerdere maanden en gemiddelden passen zich aan.'
            : 'Er komt geen banktransactie bij. Het openstaande bedrag van ' + eur(share.outstanding) + ' telt niet als uitgave.'}
        </p>
        <p className="vd-help">Je kan dit daarna ongedaan maken.</p>
        {error && <FormError>{error}</FormError>}
        <OfflineHint action="Opslaan" />
        <SheetActions>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={back}>
            Annuleren
          </button>
          <button
            type="button"
            className="btn btn--primary"
            data-autofocus
            disabled={busy}
            aria-busy={busy || undefined}
            aria-disabled={!online || undefined}
            onClick={() => void write(() => api.settleShare(share.id, view.kind), forgive ? 'Kwijtgescholden' : 'Gemarkeerd als betaald')}
          >
            {forgive ? 'Kwijtschelden' : 'Markeer als betaald'}
          </button>
        </SheetActions>
      </div>
    );
  }

  // ---------- Link a payment by hand: the candidates, then the amount ----------

  if (view.k === 'pick' && share) {
    return (
      <div className="vd-detail" ref={root}>
        <SheetHeader id={titleId} title="Koppel een betaling" description={share.person.name + ' · nog ' + eur(share.outstanding) + ' open'} lead={lead} onClose={onClose} />
        <Candidates share={share} accountId={r.accountId} onPick={(cand) => open({ k: 'amount', shareId: share.id, cand }, opener.current ?? '')} />
      </div>
    );
  }

  if (view.k === 'amount' && share) {
    return (
      <AmountStep
        r={r}
        share={share}
        cand={view.cand}
        titleId={titleId}
        busy={busy}
        error={error}
        root={root}
        onClose={onClose}
        onBack={() => open({ k: 'pick', shareId: share.id }, opener.current ?? '')}
        onLink={(cents) =>
          void write(async () => {
            const res = await api.linkRepayment(view.cand.transactionId, [{ shareId: share.id, amount: cents }]);
            return res.receivables.find((x) => x.id === r.id) ?? res.receivables[0];
          }, 'Gekoppeld')
        }
      />
    );
  }

  // ---------- The advance ----------

  const prog = progress({ owed: r.owed, linked: r.linked, paid: r.paid });
  const anyLink = r.shares.some((s) => s.links.length > 0);
  return (
    <div className="vd-detail" ref={root}>
      <SheetHeader id={titleId} title={r.counterparty} description={dateYear(r.bookingDate) + ' · ' + eur(Math.abs(r.amount)) + ' betaald'} onClose={onClose} />
      {!edit && <span className="chip chip--readonly vd-ro">Alleen lezen</span>}
      <div className="vd-facts">
        <p>
          Jouw deel <span className="mono vd-fig">{eur(r.ownShare)}</span> <span className="vd-dim">· telt als uitgave</span>
        </p>
        {r.forgiven > 0 && (
          <p>
            Kwijtgescholden <span className="mono vd-fig">{eur(r.forgiven)}</span> <span className="vd-dim">· telt ook als uitgave op {dayMonth(r.bookingDate)}</span>
          </p>
        )}
        {r.outstanding > 0 && (
          <p>
            Nog open <span className="mono vd-fig">{eur(r.outstanding)}</span>
          </p>
        )}
      </div>
      <div className="vd-progress">
        <Bar now={prog.now} max={prog.max} text={prog.text} label="Terugbetaald" />
        {prog.max > 0 && <p className="vd-dim">{prog.line}</p>}
      </div>

      <ul className="vd-shares" aria-label="Personen">
        {r.shares.map((s) => (
          <li className="vd-share" key={s.id}>
            <div className="vd-share-head">
              <span className="vd-share-name">{s.person.name}</span>
              <span className="mono vd-share-amount">{eur(s.amount)}</span>
              <StateChip share={s} />
            </div>
            {s.links.length > 0 && (
              <ul className="vd-links" aria-label={'Betalingen van ' + s.person.name}>
                {s.links.map((k) => (
                  <li key={k.id}>
                    <span>
                      <span className="mono">{eur(k.amount)}</span> · {dateShort(k.bookingDate)} · {k.source === 'auto' ? 'automatisch' : 'handmatig'} gekoppeld
                    </span>
                    {edit && (
                      <button
                        type="button"
                        className="btn btn--ghost vd-btn vd-btn--sm"
                        aria-label={'Ontkoppelen ' + eur(k.amount) + ' van ' + s.person.name}
                        disabled={busy}
                        aria-disabled={!online || undefined}
                        onClick={act(() => void write(() => api.unlinkRepayment(k.id)))}
                      >
                        Ontkoppelen
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {edit && <ShareActions s={s} busy={busy} online={online} act={act} open={open} onRemind={onRemind} onUndo={() => void write(() => api.unsettleShare(s.id), 'Ongedaan gemaakt')} />}
          </li>
        ))}
      </ul>
      {edit && anyLink && <p className="vd-help">Een ontkoppelde betaling wordt niet opnieuw automatisch gekoppeld.</p>}

      {error && <FormError>{error}</FormError>}
      {edit && <OfflineHint action="Wijzigen" />}
      <div className="vd-foot">
        {edit && (
          <button type="button" className="btn btn--secondary vd-btn" data-key="adjust" aria-haspopup="dialog" disabled={busy} aria-disabled={!online || undefined} onClick={act(onAdjust)}>
            <Icon name="edit" size={16} stroke={2.2} />
            Voorschot aanpassen
          </button>
        )}
        <Link className="btn btn--ghost vd-btn" to={'/transacties?rekening=' + r.accountId + '&periode=' + r.bookingDate.slice(0, 7)}>
          <Icon name="receipt" size={16} stroke={2.2} />
          Bekijk transactie
        </Link>
      </div>
    </div>
  );
}

/** The buttons of one share: an open one can be linked (the main action), marked as paid or forgiven; a settled one can be undone. */
function ShareActions({
  s,
  busy,
  online,
  act,
  open,
  onRemind,
  onUndo,
}: {
  s: ReceivableShare;
  busy: boolean;
  online: boolean;
  act: (fn: () => void) => () => void;
  open: (v: View, key: string) => void;
  onRemind?: (share: ReceivableShare) => void;
  onUndo: () => void;
}) {
  const who = ' voor ' + s.person.name;
  const off = !online || undefined;
  if (s.settlement) {
    return (
      <div className="vd-acts">
        <button type="button" className="btn btn--secondary vd-btn vd-btn--wide" aria-label={'Ongedaan maken' + who} disabled={busy} aria-disabled={off} onClick={act(onUndo)}>
          <Icon name="undo" size={16} stroke={2.2} />
          Ongedaan maken
        </button>
      </div>
    );
  }
  if (s.state !== 'open') return null;
  return (
    <div className="vd-acts">
      <button
        type="button"
        className="btn btn--primary vd-btn vd-btn--wide"
        aria-label={'Koppel een betaling' + who}
        data-key={'pick-' + s.id}
        disabled={busy}
        aria-disabled={off}
        onClick={act(() => open({ k: 'pick', shareId: s.id }, 'pick-' + s.id))}
      >
        <Icon name="link" size={16} stroke={2.2} />
        Koppel een betaling
      </button>
      <button
        type="button"
        className="btn btn--secondary vd-btn"
        aria-label={'Markeer als betaald' + who}
        data-key={'paid-' + s.id}
        disabled={busy}
        aria-disabled={off}
        onClick={act(() => open({ k: 'confirm', kind: 'paid', shareId: s.id }, 'paid-' + s.id))}
      >
        <Icon name="check" size={16} stroke={2.4} />
        Markeer als betaald
      </button>
      {onRemind && (
        // Nothing is written and nothing waits for the network (the text is only copied or opened in the user's own app), so no offline guard.
        <button type="button" className="btn btn--secondary vd-btn" aria-label={'Stuur bericht aan ' + s.person.name} aria-haspopup="dialog" data-key={'remind-' + s.id} onClick={() => onRemind(s)}>
          <Icon name="message" size={16} stroke={2.2} />
          Stuur bericht
        </button>
      )}
      <button
        type="button"
        className="btn vd-btn vd-btn--quiet vd-btn--neg"
        aria-label={'Kwijtschelden' + who}
        data-key={'forgiven-' + s.id}
        disabled={busy}
        aria-disabled={off}
        onClick={act(() => open({ k: 'confirm', kind: 'forgiven', shareId: s.id }, 'forgiven-' + s.id))}
      >
        Kwijtschelden
      </button>
    </div>
  );
}

/** Whoever paid, it is the money of the account that counts: someone else may have paid for the person. */
const payerNote = (name: string) => 'De betaler hoeft niet ' + name + ' zelf te zijn: elke ontvangst op de rekening telt, ook als iemand anders voor ' + name + ' betaalde.';

/** The 30 newest incoming rows of the advance's account that can repay the share, and the way to the account's own list when the payment is not among them. */
function Candidates({ share, accountId, onPick }: { share: ReceivableShare; accountId: number; onPick: (c: RepaymentCandidate) => void }) {
  const list = useAsync((signal) => api.repaymentCandidates(share.id, signal), [share.id]);
  if (list.error && !list.data) {
    return (
      <div className="vd-step">
        <FormError>{list.error}</FormError>
        <button type="button" className="btn btn--secondary" onClick={list.reload}>
          Opnieuw proberen
        </button>
      </div>
    );
  }
  if (!list.data) return <SkelList rows={3} label="Betalingen laden" />;
  const items = list.data.items;
  // The account's transactions, newest first, without a period: the payment may be older than the 30 shown here.
  const recent = (
    <Link className="btn btn--ghost vd-btn vd-btn--wide" to={'/transacties?rekening=' + accountId}>
      <Icon name="list" size={16} stroke={2.2} />
      Bekijk recente transacties
    </Link>
  );
  if (items.length === 0) {
    return (
      <div className="vd-more">
        <p className="vd-help">Er is geen betaling die hierbij past. Alleen ontvangsten op dezelfde rekening, op of na de datum van de uitgave, komen in aanmerking.</p>
        <p className="vd-help">{payerNote(share.person.name)}</p>
        {recent}
      </div>
    );
  }
  return (
    <>
      <p className="vd-help">{payerNote(share.person.name)}</p>
      <ul className="vd-cands" aria-label="Betalingen">
        {items.map((c, i) => (
          <li key={c.transactionId}>
            <button type="button" className="vd-cand" data-autofocus={i === 0 || undefined} onClick={() => onPick(c)}>
              <span className="vd-cand-main">
                <span className="vd-cand-name">{c.counterparty}</span>
                <span className="vd-cand-sub">
                  {dateShort(c.bookingDate)}
                  {c.remaining < c.amount && ' · nog ' + eur(c.remaining) + ' te koppelen'}
                </span>
              </span>
              <span className="mono vd-cand-amount">{eur(c.amount)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="vd-more">
        <p className="vd-help">Staat de betaling er niet bij?</p>
        {recent}
      </div>
    </>
  );
}

/** How much of the chosen payment goes to the share: at most what is left of both. */
function AmountStep({
  r,
  share,
  cand,
  titleId,
  busy,
  error,
  root,
  onClose,
  onBack,
  onLink,
}: {
  r: Receivable;
  share: ReceivableShare;
  cand: RepaymentCandidate;
  titleId: string;
  busy: boolean;
  error: string | null;
  root: Ref<HTMLDivElement>;
  onClose: () => void;
  onBack: () => void;
  onLink: (cents: number) => void;
}) {
  const { online } = useApp();
  const max = Math.min(cand.remaining, share.outstanding);
  const [text, setText] = useState(fmtIn(max));
  const cents = parseMoney(text);
  const valid = cents > 0 && cents <= max;
  return (
    <div className="vd-detail" ref={root}>
      <SheetHeader id={titleId} title="Hoeveel koppelen?" description={share.person.name + ' · ' + r.counterparty} lead={<BackButton onClick={onBack} disabled={busy} />} busy={busy} onClose={onClose} />
      <p className="vd-confirm">
        {cand.counterparty} stuurde <span className="mono">{eur(cand.amount)}</span> op {dayMonth(cand.bookingDate)}.
        {cand.remaining < cand.amount && ' Daarvan is ' + eur(cand.amount - cand.remaining) + ' al gekoppeld.'} Wat je niet koppelt, blijft inkomen.
      </p>
      <AmountInput
        label={'Bedrag voor ' + share.person.name}
        name="link-amount"
        value={text}
        invalid={text.trim() !== '' && !valid}
        hint={'Maximaal ' + eur(max) + ' (wat nog open staat of van de betaling over is).'}
        onChange={setText}
      />
      {error && <FormError>{error}</FormError>}
      <OfflineHint action="Koppelen" />
      <SheetActions>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onBack}>
          Terug
        </button>
        <button type="button" className="btn btn--primary" disabled={busy || !valid} aria-busy={busy || undefined} aria-disabled={!online || undefined} onClick={() => onLink(cents)}>
          Koppelen
        </button>
      </SheetActions>
    </div>
  );
}

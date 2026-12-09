// "Koppel aan vordering" (1.1): the other way round of Vorderingen's "Koppel een betaling". From the detail of an incoming booked row
// of a current account: pick the open share of that account the payment repays, then how much of it. Cross-account linking is not
// supported (the server refuses it): only the open shares of the payment's own account are offered. A repayment cannot lie before
// the expense it repays ("De terugbetaling ligt voor de uitgave."), so the shares of later expenses are left out.
// A sheet on a phone, a side panel from 1024 px. The server owns every figure; its refusals show as they are in a FormError.
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { api, errorMessage } from '../lib/api';
import { dateShort, eur, parseMoney } from '../lib/format';
import type { Receivable, ReceivableShare } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { AmountInput } from '../ui';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader, SkelList, useIsDesktop } from './ui';
import './LinkToReceivable.css';

export interface LinkToReceivableProps {
  /** The incoming booked row to link. */
  transactionId: number;
  /** Its account: only the open shares of this account can be linked. */
  accountId: number;
  /** Its booking date (ISO): a share of an expense booked after it cannot be repaid by it. */
  bookingDate: string;
  counterparty: string;
  /** The row's amount, positive cents. */
  amount: number;
  /** What of it is not linked yet, positive cents (the amount minus its earlier links). */
  remaining: number;
  onClose: () => void;
  /** After the server linked it: the receivables it touched, the share and the cents. The caller closes the sheet and updates its row. */
  onLinked: (result: { receivables: Receivable[]; share: ReceivableShare; amount: number }) => void;
}

/** An open share with the expense it belongs to. */
interface Option {
  share: ReceivableShare;
  r: Receivable;
}

const OFFLINE_TOAST = 'Je bent offline · wijzigen kan weer zodra je verbinding hebt';
/** Cents as typed in an amount field: 1234 gives "12,34". */
const fmtIn = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

/** The open, unsettled shares with money outstanding on the account, in the server's order (newest expense first). */
function openShares(list: Receivable[], accountId: number): Option[] {
  return list
    .filter((r) => r.accountId === accountId)
    .flatMap((r) => r.shares.filter((s) => s.state === 'open' && s.outstanding > 0 && !s.settlement).map((share) => ({ share, r })));
}

export function LinkToReceivable(props: LinkToReceivableProps) {
  const desktop = useIsDesktop();
  const titleId = useId() + '-title';
  const [busy, setBusy] = useState(false);
  // A request that runs keeps the sheet open; closing is the caller's after the answer.
  return (
    <Sheet onClose={() => !busy && props.onClose()} labelledBy={titleId} variant={desktop ? 'panel' : 'sheet'} className="ltr-sheet">
      <Body {...props} titleId={titleId} busy={busy} setBusy={setBusy} />
    </Sheet>
  );
}

function Body({ transactionId, accountId, bookingDate, counterparty, amount, remaining, onClose, onLinked, titleId, busy, setBusy }: LinkToReceivableProps & { titleId: string; busy: boolean; setBusy: (b: boolean) => void }) {
  const { online, toast } = useApp();
  const list = useAsync((signal) => api.receivables({ account: accountId, state: 'open' }, signal), [accountId]);
  const [chosen, setChosen] = useState<Option | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Focus follows the step: the amount field when it opens, the share that was chosen when the list comes back. A selector, set before the render that shows its target.
  const root = useRef<HTMLDivElement>(null);
  const focusSel = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sel = focusSel.current;
    if (!sel) return;
    focusSel.current = null;
    root.current?.querySelector<HTMLElement>(sel)?.focus();
  });

  const all = openShares(list.data?.receivables ?? [], accountId);
  const usable = all.filter((o) => o.r.bookingDate <= bookingDate);
  const left = all.length - usable.length;
  const what = counterparty + ' · ' + eur(amount);

  const choose = (o: Option) => {
    setChosen(o);
    setText(fmtIn(Math.min(remaining, o.share.outstanding)));
    setError(null);
    focusSel.current = 'input[name="link-amount"]';
  };
  const back = () => {
    focusSel.current = chosen ? '[data-key="share-' + chosen.share.id + '"]' : null;
    setChosen(null);
    setError(null);
  };

  const link = async (o: Option, cents: number) => {
    if (busy) return;
    if (!online) return toast(OFFLINE_TOAST);
    setError(null);
    setBusy(true);
    try {
      const res = await api.linkRepayment(transactionId, [{ shareId: o.share.id, amount: cents }]);
      onLinked({ receivables: res.receivables, share: o.share, amount: cents });
    } catch (e) {
      setError(errorMessage(e));
      // Linked meanwhile by someone else, or the advance changed: show what is true now.
      list.reload();
    } finally {
      setBusy(false);
    }
  };

  // ---------- The amount ----------

  if (chosen) {
    const max = Math.min(remaining, chosen.share.outstanding);
    const cents = parseMoney(text);
    const valid = cents > 0 && cents <= max;
    return (
      <div className="ltr-root" ref={root}>
        <SheetHeader
          id={titleId}
          title="Hoeveel koppelen?"
          description={chosen.share.person.name + ' · ' + chosen.r.counterparty}
          lead={
            <button type="button" className="sheet-close sheet-back" aria-label="Terug" disabled={busy} onClick={back}>
              <Icon name="back" size={20} stroke={2.4} />
            </button>
          }
          busy={busy}
          onClose={onClose}
        />
        <p className="ltr-text">
          Deze betaling is <span className="mono">{eur(amount)}</span> ({counterparty}, {dateShort(bookingDate)}).
          {remaining < amount && ' Daarvan is ' + eur(amount - remaining) + ' al gekoppeld.'} Wat je niet koppelt, blijft inkomen.
        </p>
        <AmountInput
          label={'Bedrag voor ' + chosen.share.person.name}
          name="link-amount"
          value={text}
          invalid={text.trim() !== '' && !valid}
          hint={'Maximaal ' + eur(max) + ' (wat nog open staat of van de betaling over is).'}
          onChange={setText}
        />
        {error && <FormError>{error}</FormError>}
        <OfflineHint action="Koppelen" />
        <SheetActions>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={back}>
            Terug
          </button>
          <button type="button" className="btn btn--primary" disabled={busy || !valid} aria-busy={busy || undefined} aria-disabled={!online || undefined} onClick={() => void link(chosen, cents)}>
            Koppelen
          </button>
        </SheetActions>
      </div>
    );
  }

  // ---------- The open shares ----------

  const toVorderingen = (
    <Link className="btn btn--secondary ltr-btn" to="/vorderingen">
      <Icon name="people" size={16} stroke={2.2} />
      Naar Vorderingen
    </Link>
  );
  let body;
  if (list.error && !list.data) {
    body = (
      <div className="ltr-state">
        <FormError>{list.error}</FormError>
        <button type="button" className="btn btn--secondary" onClick={list.reload}>
          Opnieuw proberen
        </button>
      </div>
    );
  } else if (!list.data) {
    body = <SkelList rows={3} label="Vorderingen laden" />;
  } else if (usable.length === 0) {
    body = (
      <div className="ltr-state">
        <p className="ltr-text">{all.length === 0 ? 'Er staat geen open vordering op deze rekening.' : 'Alle open vorderingen van deze rekening gaan over uitgaven na deze betaling.'}</p>
        <p className="ltr-help">
          Alleen vorderingen van dezelfde rekening kunnen aan een betaling gekoppeld worden.
          {all.length > 0 && ' Een terugbetaling kan niet voor de uitgave liggen.'}
        </p>
        {toVorderingen}
      </div>
    );
  } else {
    body = (
      <>
        <ul className="ltr-opts" aria-label="Open vorderingen">
          {usable.map((o, i) => (
            <li key={o.share.id}>
              <button type="button" className="ltr-opt" data-key={'share-' + o.share.id} data-autofocus={i === 0 || undefined} onClick={() => choose(o)}>
                <span className="ltr-opt-main">
                  <span className="ltr-opt-name">{o.share.person.name}</span>
                  <span className="ltr-opt-sub">
                    {o.r.counterparty} · {dateShort(o.r.bookingDate)}
                  </span>
                </span>
                <span className="ltr-opt-end">
                  <span className="mono ltr-opt-amount">{eur(o.share.outstanding)}</span>
                  <span className="ltr-opt-sub">nog open</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {left > 0 && <p className="ltr-help">Vorderingen van uitgaven na de datum van deze betaling staan er niet bij.</p>}
      </>
    );
  }

  return (
    <div className="ltr-root" ref={root}>
      <SheetHeader id={titleId} title="Koppel aan vordering" description={what} onClose={onClose} />
      <p className="ltr-help">
        Kies wie met deze betaling terugbetaalt. De betaler hoeft niet de persoon zelf te zijn.
        {remaining < amount && ' Nog te koppelen: ' + eur(remaining) + '.'}
      </p>
      {body}
    </div>
  );
}

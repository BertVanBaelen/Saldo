// What Saxo does not say (2.0), typed on the account it feeds: which price an ETF or share follows, what a difference in pieces was, the
// costs that are not in what Saxo booked, and what was really paid for a "Beginstand" or a difference.
// Contract: docs/api.md, "Positions", "Prices" and "Saxo"; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 9.
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { RadioCards, type RadioCard } from '../components/RadioCards';
import { Sheet } from '../components/Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader } from '../components/ui';
import { answerLost, api, ApiError, errorMessage } from '../lib/api';
import { cap, dateShort, dateYear, eur, parseMoney } from '../lib/format';
import type { Account, Position, Trade } from '../lib/types';
import { useMutationGuard } from '../lib/useMutationGuard';
import { differenceOf, isEstimate, lineGone, lineName, piecesText, PRICES_PRIVACY, validIsin } from '../lib/wealth';
import { KoersenLink } from './Koersen';
import { amountProblem, cleanIsin, codeOf, dayProblem, FieldMessage, Found, isinProblem, IsinField, keyProblem, LookupHelp, noIsin, oversold, showErrors, TextField, useLookup } from './TradeForm';

interface Props {
  position: Position;
  onClose: () => void;
  /** Saved, or there was nothing left to save: the form closes and the page is asked again. */
  onDone: () => void;
  /** What is on the account may be something else: an answer got lost, or a line or ETF is gone. */
  onStale: () => void;
}

/** The sheet around these forms: "Annuleren" beside the one button that saves. */
function FormSheet({ title, name, action, busy, disabled, form, children, foot, onSave, onClose }: { title: string; name: string; action: string; busy: boolean; disabled?: boolean; form?: Ref<HTMLFormElement>; children: ReactNode; foot?: ReactNode; onSave: () => void; onClose: () => void }) {
  const { online } = useApp();
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Sheet onClose={close} labelledBy="sx-title" className="rk-sheet rk-add-sheet" backdropClassName="rk-backdrop">
      <SheetHeader id="sx-title" title={title} description={name} busy={busy} onClose={close} />
      <form
        className="rk-editor tf-form"
        ref={form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        {children}
        <SheetActions>
          <button type="button" className="rk-btn rk-btn--ghost" disabled={busy} onClick={close}>
            Annuleren
          </button>
          <button type="submit" className="rk-btn rk-btn--primary" disabled={!online || busy || disabled} aria-busy={busy || undefined}>
            {busy ? 'Opslaan…' : action}
          </button>
        </SheetActions>
        {foot}
        <OfflineHint action={action} />
      </form>
    </Sheet>
  );
}

// ---------- Koers kiezen ----------

const NO_EURO = 'Voor deze ISIN vond Saldo geen koers in euro.';
/** For an ISIN without a price in euro the server says to keep the total value, which an account of Saxo cannot. */
const priceProblem = (message: string, priced: boolean) =>
  message.startsWith(NO_EURO) ? NO_EURO + (priced ? ' De koers die er nu is, blijft.' : ' Deze ETF of dit aandeel telt dan mee voor wat je ervoor betaalde, zonder groei.') : message;

/** Which price an ETF or share follows: the proposal, asked for once when the form opens, or that of an ISIN you type. */
export function PriceForm({ position, today, onClose, onDone, onStale }: Props & { today: string }) {
  const { toast } = useApp();
  const [busy, run] = useMutationGuard();
  const proposal = useLookup(position.id, today);
  const [other, setOther] = useState(false);
  const [isinText, setIsinText] = useState('');
  const [wrong, setWrong] = useState<string>();
  const [refusal, setRefusal] = useState<unknown>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const status = useRef<HTMLDivElement>(null);

  const none = codeOf(proposal.error) === 'not_found';
  const typing = other || none;
  const isin = cleanIsin(isinText);
  const lookup = useLookup(typing && validIsin(isin) ? isin : null, today);
  const found = typing ? lookup.found : proposal.found;
  const says = (message: string) => priceProblem(message, position.priced);
  const typo = isinProblem(isin, lookup.error);
  const problem = wrong ?? (typo && says(typo));
  // The button that was tapped is gone, or the answer came after the sheet had opened.
  useEffect(() => {
    if (typing) document.getElementById('sx-isin')?.focus();
  }, [typing]);

  const fail = (message: string) => showErrors(formRef.current, () => setWrong(message));
  const save = () => {
    setRefusal(null);
    if (!found) return fail(problem ?? noIsin(isin));
    setWrong(undefined);
    void run(() =>
      api.linkPrice(position.id, typing ? isin : undefined).then(
        () => {
          toast('Koers gekozen');
          onDone();
        },
        (e) => {
          const message = errorMessage(e);
          const asksIsin = message.endsWith('Vul de ISIN in.');
          if (e instanceof ApiError && e.status === 404 && !asksIsin) {
            toast('Deze ETF of dit aandeel staat niet meer op je rekening');
            onDone();
            return;
          }
          // Linking twice gives the same, so it can simply be tried again.
          if (answerLost(e)) onStale();
          if (typing && codeOf(e) === 'invalid') return fail(says(message));
          if (asksIsin) setOther(true);
          setRefusal(e);
        },
      ),
    );
  };

  return (
    <FormSheet title="Koers kiezen" name={position.name} action="Deze koers kiezen" busy={busy} disabled={lookup.waiting || (!typing && !found)} form={formRef} onSave={save} onClose={onClose}>
      <p className="rk-help">
        {position.priced
          ? 'Nu volgt Saldo ' + [position.isin, position.exchange].filter(Boolean).join(' · ') + '. Een andere koers komt in de plaats, ook voor de voorbije dagen.'
          : 'Saxo geeft geen koersen door. Kies één keer welke koers Saldo volgt, dan komt hij daarna elke nacht vanzelf.'}
      </p>
      {typing ? (
        <>
          {none && <p className="rk-note">{errorMessage(proposal.error)}</p>}
          <IsinField
            id="sx-isin"
            value={isinText}
            problem={problem}
            lookup={lookup}
            found={found}
            onText={(v) => {
              setIsinText(v);
              setWrong(undefined);
            }}
            onRetry={() => setWrong(undefined)}
          />
        </>
      ) : (
        <>
          <div role="status" tabIndex={-1} ref={status}>
            {proposal.waiting && <span className="rk-help">Even zoeken…</span>}
            {found && (
              <>
                <Found found={found} note={'slotkoers ' + dateShort(found.date)} />
                <p className="rk-help tf-check">Kijk na of de naam en de beurs dezelfde zijn als bij Saxo.</p>
              </>
            )}
          </div>
          {!!proposal.error && <FormError>{says(errorMessage(proposal.error))}</FormError>}
          <LookupHelp
            error={proposal.error}
            onRetry={() => {
              proposal.retry();
              // This button goes while it looks.
              status.current?.focus();
            }}
          />
          {!keyProblem(proposal.error) && (
            <button type="button" className="btn btn--ghost" onClick={() => setOther(true)}>
              Andere ISIN invullen
            </button>
          )}
        </>
      )}
      <p className="rk-note">
        <Icon name="lock" size={14} stroke={2.2} /> {PRICES_PRIVACY}
      </p>
      {!!refusal && <FormError>{says(errorMessage(refusal))}</FormError>}
      {keyProblem(refusal) && <KoersenLink />}
    </FormSheet>
  );
}

// ---------- Verschil toevoegen ----------

type Reason = 'free' | 'paid';
const MORE: RadioCard<Reason>[] = [
  { key: 'free', title: 'Splitsing of gratis stukken', sub: 'Je betaalde er niets voor.' },
  { key: 'paid', title: 'Gekocht of overgebracht', sub: 'Je kocht ze, of ze kwamen van een andere bank of broker.' },
];
const FEWER: RadioCard<Reason>[] = [
  { key: 'free', title: 'Omgekeerde splitsing', sub: 'Je kreeg minder stukken, die elk meer waard zijn.' },
  { key: 'paid', title: 'Verkocht of overgebracht', sub: 'Je verkocht ze, of ze gingen naar een andere bank of broker.' },
];
/** "Voor alle 60 stuks samen": an amount is never that of one piece. */
const together = (quantity: number) => (Math.abs(quantity) === 1_000_000 ? 'Voor dit ene stuk' : 'Voor alle ' + piecesText(Math.abs(quantity)) + ' samen');

/** Settles what Saxo counts more or less than Saldo: never by itself, and only for the difference that is on screen. */
export function DifferenceForm({ account, position, today, onClose, onDone, onStale }: Props & { account: Account; today: string }) {
  const { toast } = useApp();
  const [busy, run] = useMutationGuard();
  // As it was when the form opened. The page can have newer figures by now, but the amount below was typed for these: the server compares.
  const [shown, setShown] = useState(position);
  const [moved, setMoved] = useState<string | null>(null);
  const [reason, setReason] = useState<Reason | null>(null);
  const [date, setDate] = useState('');
  const [amountText, setAmountText] = useState('');
  const [err, setErr] = useState<{ reason?: string; date?: string; amount?: string }>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const figures = useRef<HTMLDivElement>(null);

  const difference = differenceOf(shown);
  const more = difference > 0;
  const paid = reason === 'paid';
  const settled = (message: string) => {
    toast(message);
    onDone();
  };
  const fail = (e: typeof err) => showErrors(formRef.current, () => setErr(e));

  /** The difference is another one: shows it and waits for a new tap. */
  const lookAgain = async (message: string) => {
    let now: Position | undefined;
    try {
      now = (await api.positions(account.id)).positions.find((p) => p.id === shown.id);
    } catch {
      onStale();
      setRefusal(message + ' De nieuwe aantallen ophalen lukt niet. Probeer het opnieuw.');
      return;
    }
    if (now?.brokerQuantity === null) return settled('Saxo gaf nu geen aantal door. Kijk later opnieuw.');
    if (!now || !differenceOf(now)) return settled('Er is geen verschil meer met Saxo');
    onStale();
    const turned = differenceOf(now) > 0 !== more;
    flushSync(() => {
      setShown(now);
      setMoved(message);
      if (turned) {
        // What was paid is not what they brought in.
        setReason(null);
        setAmountText('');
      }
    });
    figures.current?.focus();
  };

  const save = () => {
    const nothing = 'Vul een bedrag in van meer dan € 0, bijvoorbeeld 1.250,00.' + (more ? ' Kreeg je ze gratis? Kies dan "Splitsing of gratis stukken".' : '');
    const amount = paid ? parseMoney(amountText) : 0;
    const e: typeof err = {
      reason: reason ? undefined : 'Kies wat het was.',
      date: reason ? dayProblem(date, today) : undefined,
      amount: paid ? (amount > 0 ? amountProblem(amountText, nothing) : nothing) : undefined,
    };
    setRefusal(null);
    if (Object.values(e).some(Boolean)) return fail(e);
    setErr({});
    setMoved(null);
    // One at a time, and never again by itself.
    void run(() =>
      api.addDifference(account.id, { positionId: shown.id, quantity: difference, date, amount }).then(
        () => settled('Verschil toegevoegd'),
        (x) => {
          const message = errorMessage(x);
          // No difference, or no number from Saxo to compare with: the server says the same for both.
          if (codeOf(x) === 'conflict' || message.startsWith('Er is nu geen verschil met Saxo')) return lookAgain(message);
          if (oversold(message)) return fail({ date: message + ' Kies een andere dag.' });
          if (message.startsWith('Kies vandaag')) return fail({ date: message });
          const lost = answerLost(x);
          if (lost || (x instanceof ApiError && x.status === 404)) onStale();
          setRefusal(lost ? 'Saldo kreeg geen antwoord. Misschien is het verschil toch toegevoegd. Sluit dit venster en kijk bij Posities of het er nog staat voor je het opnieuw toevoegt.' : message);
        },
      ),
    );
  };

  return (
    <FormSheet title="Verschil toevoegen" name={shown.name} action="Toevoegen" busy={busy} form={formRef} onSave={save} onClose={onClose}>
      <div className="tf-figures" tabIndex={-1} ref={figures}>
        <dl>
          <div>
            <dt>Saxo telt</dt>
            <dd className="mono">{piecesText(shown.brokerQuantity ?? 0)}</dd>
          </div>
          <div>
            <dt>Saldo telt</dt>
            <dd className="mono">{piecesText(shown.quantity)}</dd>
          </div>
          <div>
            <dt>Verschil</dt>
            <dd className="mono">{piecesText(difference, true)}</dd>
          </div>
        </dl>
        {moved && <FormError>{moved}</FormError>}
      </div>
      {!more && <p className="rk-note">Net verkocht? Wacht dan een dag. Saxo maakt zijn lijst één keer per dag, dus het verschil kan vanzelf verdwijnen.</p>}
      <div className="rk-field rk-field--tight">
        <span className="rk-label" id="sx-reason">
          Wat was het?
        </span>
        <RadioCards
          aria-labelledby="sx-reason"
          aria-describedby={err.reason ? 'sx-reason-msg' : undefined}
          aria-invalid={err.reason ? true : undefined}
          autoFocus
          options={more ? MORE : FEWER}
          value={reason}
          onChange={(v) => {
            setReason(v);
            setErr({});
          }}
        />
        <FieldMessage id="sx-reason-msg" error={err.reason} />
      </div>
      {paid && (
        <TextField
          id="sx-amount"
          label={more ? 'Wat je ervoor betaalde' : 'Wat je ervoor kreeg'}
          euro
          value={amountText}
          error={err.amount}
          help={
            together(difference) +
            (more ? ', met kosten. Weet je het niet meer? Vul dan in wat ze die dag waard waren.' : ', na kosten. Overgebracht? Vul dan in wat ze die dag waard waren.')
          }
          onText={(v) => {
            setAmountText(v);
            setErr((x) => ({ ...x, amount: undefined }));
          }}
        />
      )}
      {reason && (
        <TextField
          id="sx-date"
          label={!paid ? 'Dag van de splitsing' : more ? 'Dag waarop ze erbij kwamen' : 'Dag waarop ze weggingen'}
          type="date"
          className="rkd-date"
          max={today}
          value={date}
          error={err.date}
          onText={(v) => {
            setDate(v);
            setErr((x) => ({ ...x, date: undefined }));
          }}
        />
      )}
      {refusal && <FormError>{refusal}</FormError>}
    </FormSheet>
  );
}

// ---------- Kosten, en wat er betaald is ----------

/** The one thing that can be typed of a line of Saxo: the costs of a trade, or the amount of a "Beginstand" or difference. */
export function AmountForm({ trade: t, position, onClose, onDone, onStale, onDelete }: Props & { trade: Trade; onDelete: () => void }) {
  const { toast } = useApp();
  const [busy, run] = useMutationGuard();
  const costs = t.origin === 'saxo';
  const estimate = isEstimate(t);
  const before = costs ? t.costs : t.amount;
  // An estimate, or costs that nobody typed, is not proposed as what the user says.
  const [text, setText] = useState(estimate || (costs && !before) ? '' : eur(before).replace('€ ', ''));
  const [error, setError] = useState<string>();
  const [refusal, setRefusal] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const sold = t.kind === 'sell';

  const save = () => {
    const wrong = amountProblem(text, costs ? 'Vul de kosten in, of 0 als er geen zijn.' : 'Vul een bedrag in zoals 7,50, of 0.');
    // With 0 all of a "Beginstand" would be a gain, so that is not proposed to who does not know the amount.
    const problem = t.origin === 'opening' ? wrong?.replace(', of 0.', '.') : wrong;
    setRefusal(null);
    showErrors(formRef.current, () => setError(problem));
    if (problem) return;
    const cents = parseMoney(text);
    void run(() =>
      api.updateTrade(t.id, costs ? { costs: cents } : { amount: cents }).then(
        () => {
          toast(costs ? 'Kosten opgeslagen' : 'Bedrag opgeslagen');
          onDone();
        },
        (e) => {
          const gone = e instanceof ApiError && e.status === 404;
          if (gone || answerLost(e)) onStale();
          if (gone) {
            toast(lineGone(t));
            onClose();
            return;
          }
          setRefusal(errorMessage(e));
        },
      ),
    );
  };

  return (
    <FormSheet
      title={costs ? 'Kosten van je ' + lineName(t) : cap(lineName(t)) + ' wijzigen'}
      name={position.name + ' · ' + dateYear(t.date)}
      action="Opslaan"
      busy={busy}
      form={formRef}
      onSave={save}
      onClose={onClose}
      foot={
        t.origin === 'difference' && (
          <button type="button" className="btn btn--danger btn--block" aria-haspopup="dialog" disabled={busy} onClick={onDelete}>
            <Icon name="trash" size={18} stroke={2.2} />
            Verschil verwijderen
          </button>
        )
      }
    >
      <div className="rk-note">
        {costs && <p>{'Saxo boekte ' + eur(t.amount) + '. Daar zitten de kosten en de beurstaks al in.'}</p>}
        {t.origin === 'opening' && (
          <>
            <p>
              {'Wat Saxo doorgeeft, begint op ' + dateYear(t.date) + '. Je had toen al ' + piecesText(t.quantity) + '.'}
              {estimate && (t.price ? ' Saldo telt nu ' + eur(t.amount) + ', een schatting met de koers van toen, of de eerste die Saldo kent.' : ' Een schatting is er nog niet, want Saldo kent nog geen koers.')}
            </p>
            <p>De winst van voor die dag telt alleen mee in "Alles".</p>
          </>
        )}
        {t.origin === 'difference' && <p>{'Je voegde dit verschil met Saxo zelf toe: ' + piecesText(sold ? -t.quantity : t.quantity, true) + '.'}</p>}
      </div>
      <TextField
        id="sx-amount"
        label={costs ? 'Kosten die er niet in zitten' : sold ? 'Wat je ervoor kreeg' : 'Wat je ervoor betaalde'}
        euro
        data-autofocus
        value={text}
        error={error}
        help={
          costs
            ? 'Alleen wat je apart betaalde.'
            : together(t.quantity) + (sold ? ', na kosten.' : ', met kosten.') + (estimate && t.price ? ' Weet je het niet meer? Laat de schatting dan staan.' : '') + (t.origin === 'difference' ? (sold ? ' 0 voor een omgekeerde splitsing.' : ' 0 voor een splitsing of gratis stukken.') : '')
        }
        onText={(v) => {
          setText(v);
          setError(undefined);
        }}
      />
      {refusal && <FormError>{refusal}</FormError>}
    </FormSheet>
  );
}

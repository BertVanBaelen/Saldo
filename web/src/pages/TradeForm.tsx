// "Aankoop toevoegen" (2.0): typing a purchase or sale of an ETF or share, or changing one. A new ISIN is looked up once, so the form says
// what it is before anything is saved; the total is counted as the server stores it. The lookup and the fields are also those of SaxoForms.
// Design: design/project/sparen-en-beleggen/Telefoon-Aankoop; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 3 and 4.
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { Select } from '../components/Select';
import { Sheet } from '../components/Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader } from '../components/ui';
import { answerLost, api, ApiError, errorMessage } from '../lib/api';
import { cap, eur, parseMoney } from '../lib/format';
import type { Account, Position, PriceLookup, Trade } from '../lib/types';
import { useMutationGuard } from '../lib/useMutationGuard';
import { parseScaled, PRICES_PRIVACY, scaledProblem, scaledText, tradeTotal, validIsin } from '../lib/wealth';
import { SegmentedControl } from '../ui';
import { KoersenLink } from './Koersen';
import './TradeForm.css';

// What the server takes at most (docs/api.md, "Positions"); above it a number may not be whole any more either.
const MAX_QUANTITY = 1_000_000_000_000_000; // 1.000.000.000 pieces
const MAX_PRICE = 100_000_000_000; // € 10.000.000
const MAX_AMOUNT = 1_000_000_000_000; // € 10.000.000.000

const KINDS: { value: Trade['kind']; label: string }[] = [
  { value: 'buy', label: 'Aankoop' },
  { value: 'sell', label: 'Verkoop' },
];
/** The choice "another one than those on the account". */
const NEW = 'new';
const WRONG_ISIN = 'Dit is geen geldige ISIN. Kijk ze na op je overzicht.';

export const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : '');
export const keyProblem = (e: unknown) => ['no_price_key', 'price_key_refused'].includes(codeOf(e));
/** "Op 3 maart had je er 5.": the server refuses to sell more than there was on that day. */
export const oversold = (message: string) => /^Op .* had je er /.test(message);
/** That refusal with its reason, for who sold nothing now but makes a purchase smaller or deletes it. Any other message stays as it is. */
export const laterSale = (message: string) => (oversold(message) ? 'Dat kan niet: dan verkocht je later meer dan je had. ' : '') + message;
/** Asking again helps today, unlike with a missing key, the daily limit, an ISIN without a price in euro or an ETF without a proposal. */
const canRetry = (e: unknown) => !keyProblem(e) && !['price_limit', 'invalid', 'not_found'].includes(codeOf(e));

export const dayProblem = (date: string, today: string) => (!date || date > today ? 'Kies vandaag of een dag in het verleden.' : undefined);
/** Why a typed amount cannot be stored; `empty` when there is none. 0 can. */
export function amountProblem(text: string, empty: string): string | undefined {
  const cents = parseMoney(text);
  if (cents >= 0) return cents > MAX_AMOUNT ? 'Dit bedrag is te groot.' : undefined;
  return text.trim() ? 'Vul een bedrag in zoals 7,50, of 0.' : empty;
}
export const cleanIsin = (text: string) => text.replace(/\s/g, '').toUpperCase();
/** Why a typed ISIN cannot be used; `error` is that of its lookup. It has 12 characters: a shorter one is still being typed. */
export const isinProblem = (isin: string, error: unknown) => (isin.length >= 12 && !validIsin(isin) ? WRONG_ISIN : error ? errorMessage(error) : undefined);
export const noIsin = (isin: string) => (isin ? WRONG_ISIN : 'Vul de ISIN in. Je vindt ze op je overzicht.');

// Every lookup costs the owner 1 of 20 calls a day. So the answer for an ISIN is kept for the day, whatever happens to the form, and so is a failure
// that may have cost a call, until the owner asks again.
const asked = new Map<string, Promise<PriceLookup>>();

function ask(key: string, what: string | number): Promise<PriceLookup> {
  // The server remembers a proposal for an hour, and links the one it knows then. Kept any longer here, it could be another than on screen.
  if (typeof what === 'number') return api.lookupPosition(what);
  const before = asked.get(key);
  if (before) return before;
  const answer = api.lookup(what);
  asked.set(key, answer);
  answer.catch((e: unknown) => {
    if (!['invalid', 'unavailable'].includes(codeOf(e))) asked.delete(key);
  });
  return answer;
}

/**
 * What an ISIN is, or the proposal for the position from Saxo with this number; `null` asks nothing. The answer for an ISIN typed before
 * never counts for this one.
 */
export function useLookup(what: string | number | null, day: string) {
  const { me } = useApp();
  const key = what && [me.user.id, day, what].join(' ');
  const [answer, setAnswer] = useState<{ key: string; found?: PriceLookup; error?: unknown } | null>(null);
  const current = answer && answer.key === key ? answer : null;
  const waiting = !!key && !current;
  useEffect(() => {
    if (!key || !what || !waiting) return;
    let on = true;
    ask(key, what).then(
      (found) => on && setAnswer({ key, found }),
      (error: unknown) => on && setAnswer({ key, error }),
    );
    return () => {
      on = false;
    };
  }, [key, what, waiting]);
  const retry = () => {
    if (key) asked.delete(key);
    setAnswer(null);
  };
  return { found: current?.found, error: current?.error, waiting, retry };
}

// ---------- The fields ----------

// A radiogroup takes no focus itself.
const FIRST_WRONG = '[aria-invalid="true"]:not([role="radiogroup"]), [role="radiogroup"][aria-invalid="true"] [role="radio"]';
/** Draws the errors first, for an answer of the server can come later than the next frame, and goes to the first of them. */
export function showErrors(form: HTMLElement | null, draw: () => void) {
  flushSync(draw);
  form?.querySelector<HTMLElement>(FIRST_WRONG)?.focus();
}

/** What is wrong with a field, or else how to fill it in; the field names it with `aria-describedby`. */
export function FieldMessage({ id, error, help }: { id: string; error?: string; help?: string }) {
  const text = error ?? help;
  return (
    text && (
      <span className={error ? 'rk-err' : 'rk-help'} id={id}>
        {text}
      </span>
    )
  );
}

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'onChange'> {
  id: string;
  label: string;
  error?: string;
  help?: string;
  /** An amount or a price: with the euro sign in front. */
  euro?: boolean;
  onText: (value: string) => void;
}

/** An input with its label, and its message below it. */
export function TextField({ id, label, error, help, euro, onText, className = '', ...rest }: TextFieldProps) {
  const input = (
    <input
      autoComplete="off"
      inputMode={euro ? 'decimal' : undefined}
      {...rest}
      id={id}
      className={'input ' + (euro ? 'rk-money-input rk-money-input--left' : className) + (error ? ' rk-input--err' : '')}
      aria-invalid={error ? true : undefined}
      aria-describedby={(error ?? help) ? id + '-msg' : undefined}
      onChange={(e) => onText(e.target.value)}
    />
  );
  return (
    <div className="rk-field rk-field--tight">
      <label className="rk-label" htmlFor={id}>
        {label}
      </label>
      {euro ? (
        <div className="rk-money">
          <span aria-hidden="true">€</span>
          {input}
        </div>
      ) : (
        input
      )}
      <FieldMessage id={id + '-msg'} error={error} help={help} />
    </div>
  );
}

/** What was found, before anything is saved. `note`: the day of its price. */
export function Found({ found, note }: { found: Pick<Position, 'name' | 'exchange' | 'price'>; note?: string }) {
  return (
    <div className="tf-found">
      <Icon name="check" size={20} stroke={2.6} />
      <span className="tf-found-main">
        <strong>{found.name}</strong>
        <span className="visually-hidden"> · </span>
        <span>{found.exchange + (note ? ' · ' + note : '')}</span>
      </span>
      {found.price !== null && (
        <span className="mono tf-found-price">
          <span className="visually-hidden"> · </span>
          {'€ ' + scaledText(found.price, 4)}
        </span>
      )}
    </div>
  );
}

/** What helps after a lookup that failed: the way to the key, or asking again. */
export function LookupHelp({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (keyProblem(error)) return <KoersenLink />;
  if (!error || !canRetry(error)) return null;
  return (
    <button type="button" className="btn btn--secondary" onClick={onRetry}>
      Opnieuw proberen
    </button>
  );
}

/** The ISIN of another ETF or share, and below it what it is. */
export function IsinField({ id, value, problem, lookup, found, onText, onRetry }: { id: string; value: string; problem?: string; lookup: ReturnType<typeof useLookup>; found?: Pick<Position, 'name' | 'exchange' | 'price'>; onText: (value: string) => void; onRetry: () => void }) {
  return (
    <div className="rk-field rk-field--tight">
      <label className="rk-label" htmlFor={id}>
        ISIN
      </label>
      <input
        id={id}
        className={'input rk-iban-input' + (problem ? ' rk-input--err' : '')}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder="IE00 0000 0000"
        data-autofocus
        value={value}
        aria-invalid={problem ? true : undefined}
        aria-describedby={id + '-msg'}
        onChange={(e) => onText(e.target.value)}
      />
      <div role="status" id={id + '-msg'}>
        {problem ? <span className="rk-err">{problem}</span> : lookup.waiting ? <span className="rk-help">Even zoeken…</span> : found && <Found found={found} />}
      </div>
      <LookupHelp
        error={lookup.error}
        onRetry={() => {
          onRetry();
          lookup.retry();
          // This button goes while it looks.
          document.getElementById(id)?.focus();
        }}
      />
    </div>
  );
}

type Field = 'choice' | 'isin' | 'date' | 'quantity' | 'price' | 'costs';

interface Props {
  account: Account;
  /** What is on the account, sold ones included. */
  positions: Position[];
  /** The purchase or sale to change; its ETF stays. */
  trade?: Trade;
  /** The server's day, when the page knows a newer one than the app (an app left open past midnight). */
  today?: string;
  onClose: () => void;
  onSaved: (p: Position) => void;
  /** What is on the account may be something else: an answer got lost, or a purchase or ETF is gone. */
  onStale: () => void;
  /** Wants the stored purchase or sale to go. */
  onDelete?: () => void;
}

export function TradeForm({ account, positions, trade, today: pageDay, onClose, onSaved, onStale, onDelete }: Props) {
  const app = useApp();
  const { online, toast } = app;
  const today = pageDay ?? app.today;
  const [busy, run] = useMutationGuard();
  const [kind, setKind] = useState<Trade['kind']>(trade?.kind ?? 'buy');
  const [choice, setChoice] = useState('');
  const [isinText, setIsinText] = useState('');
  // null until you choose: then it is today, also when that becomes another day.
  const [chosen, setChosen] = useState<string | null>(trade?.date ?? null);
  const [quantityText, setQuantityText] = useState(trade ? scaledText(trade.quantity, 6) : '');
  const [priceText, setPriceText] = useState(trade ? scaledText(trade.price, 4) : '');
  const [costsText, setCostsText] = useState(trade ? eur(trade.costs).replace('€ ', '') : '');
  const [err, setErr] = useState<Partial<Record<Field, string>>>({});
  const [refusal, setRefusal] = useState<unknown>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const selling = kind === 'sell';
  const stored = trade?.kind === 'sell' ? 'verkoop' : 'aankoop';
  const held = positions.filter((p) => p.quantity > 0);
  const choices = [...(selling ? held : positions).map((p) => ({ value: String(p.id), label: p.name })), ...(selling ? [] : [{ value: NEW, label: 'Nieuwe ETF of nieuw aandeel' }])];
  const picked = choices.length === 1 ? choices[0].value : choices.some((c) => c.value === choice) ? choice : '';
  const asksIsin = !trade && picked === NEW;
  const isin = cleanIsin(isinText);
  const position = trade ? positions.find((p) => p.trades.some((t) => t.id === trade.id)) : positions.find((p) => (asksIsin ? p.isin === isin : String(p.id) === picked));
  const lookup = useLookup(asksIsin && !position && validIsin(isin) ? isin : null, today);
  const found = asksIsin ? (position ?? lookup.found) : undefined;
  const wrongIsin = err.isin ?? (asksIsin ? isinProblem(isin, lookup.error) : undefined);

  const date = chosen ?? today;
  const quantity = parseScaled(quantityText, 6);
  const price = parseScaled(priceText, 4);
  const costs = costsText.trim() ? parseMoney(costsText) : NaN;
  const extra = costs >= 0 && costs <= MAX_AMOUNT ? costs : 0;
  const total = quantity <= MAX_QUANTITY && price <= MAX_PRICE ? eur(tradeTotal(quantity, price) + (selling ? -extra : extra)) : '–';

  const fail = (e: typeof err) => showErrors(formRef.current, () => setErr(e));
  const save = (event: FormEvent) => {
    event.preventDefault();
    const e: typeof err = { date: dayProblem(date, today), costs: amountProblem(costsText, 'Vul de kosten in, of 0 als er geen zijn.') };
    if (!trade && !picked) e.choice = 'Kies een ETF of aandeel.';
    if (asksIsin && !found) e.isin = wrongIsin ?? noIsin(isin);
    if (!(quantity > 0)) e.quantity = scaledProblem(quantityText, 6, 'het aantal');
    else if (quantity > MAX_QUANTITY) e.quantity = 'Dit aantal is te groot.';
    if (isNaN(price)) e.price = scaledProblem(priceText, 4, 'de prijs');
    else if (price > MAX_PRICE) e.price = 'Deze prijs is te hoog.';
    setRefusal(null);
    if (Object.values(e).some(Boolean)) return fail(e);
    setErr({});
    const body = { kind, date, quantity, price, costs };
    // One at a time: a double tap would make two purchases.
    void run(() =>
      (trade ? api.updateTrade(trade.id, body) : api.addTrade(account.id, { ...body, ...(position ? { positionId: position.id } : { isin }) })).then(
        (p) => {
          toast((selling ? 'Verkoop' : 'Aankoop') + (trade ? ' gewijzigd' : ' toegevoegd'));
          onSaved(p);
        },
        (x) => {
          const gone = x instanceof ApiError && x.status === 404;
          if (gone || answerLost(x)) onStale();
          if (gone && trade) {
            toast('Deze ' + stored + ' was al verwijderd');
            onClose();
            return;
          }
          const message = errorMessage(x);
          // The server names no field.
          const at: Field | undefined = oversold(message) ? 'quantity' : /^Kies vandaag/.test(message) ? 'date' : asksIsin && /\bISIN\b/.test(message) ? 'isin' : undefined;
          if (at) fail({ [at]: selling ? message : laterSale(message) });
          else setRefusal(x);
        },
      ),
    );
  };
  const close = () => {
    if (!busy) onClose();
  };

  /** What a field does with what you type: keep it, and drop its error. */
  const typed = (key: Field, set: (v: string) => void) => (v: string) => {
    set(v);
    setErr((x) => ({ ...x, [key]: undefined }));
  };
  const inStock = selling && !trade && position ? 'Je hebt er nu ' + scaledText(position.quantity, 6) + '.' : undefined;
  const which = position && !asksIsin && [position.isin, position.exchange].filter(Boolean).join(' · ');

  return (
    <Sheet onClose={close} labelledBy="tf-title" className="rk-sheet rk-add-sheet" backdropClassName="rk-backdrop">
      <SheetHeader id="tf-title" title={(selling ? 'Verkoop' : 'Aankoop') + (trade ? ' wijzigen' : ' toevoegen')} description={account.name} busy={busy} onClose={close} />
      <form className="rk-editor tf-form" ref={formRef} onSubmit={save} noValidate>
        {(trade || held.length > 0) && <SegmentedControl aria-label="Soort" className="tw:w-full" options={KINDS} value={kind} onChange={setKind} />}

        {trade && position && (
          <div className="rk-field rk-field--tight">
            <strong>{position.name}</strong>
            <span className="rk-help">{which}</span>
            <span className="rk-help">{'Klopt de ISIN niet? Verwijder dan deze ' + stored + ' en typ ze opnieuw.'}</span>
          </div>
        )}
        {!trade && (selling || choices.length > 1) && (
          <div className="rk-field rk-field--tight">
            <label className="rk-label" htmlFor="tf-choice">
              ETF of aandeel
            </label>
            <Select
              id="tf-choice"
              value={picked}
              options={picked ? choices : [{ value: '', label: 'Kies een ETF of aandeel' }, ...choices]}
              invalid={!!err.choice}
              describedBy={err.choice || which ? 'tf-choice-msg' : undefined}
              onChange={typed('choice', setChoice)}
            />
            <FieldMessage id="tf-choice-msg" error={err.choice} help={which || undefined} />
          </div>
        )}
        {asksIsin && (
          <IsinField id="tf-isin" value={isinText} problem={wrongIsin} lookup={lookup} found={found} onText={typed('isin', setIsinText)} onRetry={() => setErr((x) => ({ ...x, isin: undefined }))} />
        )}

        <div className="tf-two">
          <TextField id="tf-date" label="Datum" type="date" className="rkd-date" max={today} value={date} error={err.date} onText={typed('date', setChosen)} />
          <TextField id="tf-quantity" label="Aantal" className="mono" inputMode="decimal" value={quantityText} error={err.quantity} help={inStock} onText={typed('quantity', setQuantityText)} />
          {/* Pieces of a split count from the first price of their day or later. */}
          <TextField
            id="tf-price"
            label="Prijs per stuk"
            euro
            value={priceText}
            error={err.price}
            help={price === 0 ? 'Door een split? Kies de dag van de split als datum.' : undefined}
            onText={typed('price', setPriceText)}
          />
          <TextField id="tf-costs" label="Kosten" euro value={costsText} error={err.costs} help="Met de beurstaks." onText={typed('costs', setCostsText)} />
        </div>

        <div className="tf-total">
          <span>{selling ? 'Totaal na kosten' : 'Totaal'}</span>
          <span className="mono">{total}</span>
        </div>
        {!trade && (
          <p className="rk-note">
            <Icon name="lock" size={14} stroke={2.2} /> {PRICES_PRIVACY}
          </p>
        )}
        {!!refusal && (
          <FormError>
            {/* Saving a change again is safe, but a new purchase would be there twice. */}
            {!trade && answerLost(refusal)
              ? 'Saldo kreeg geen antwoord. Misschien is je ' + (selling ? 'verkoop' : 'aankoop') + ' toch bewaard. Sluit dit venster en kijk of ze bij Posities staat voor je ze opnieuw toevoegt.'
              : errorMessage(refusal)}
          </FormError>
        )}
        {keyProblem(refusal) && <KoersenLink />}
        <SheetActions>
          <button type="button" className="rk-btn rk-btn--ghost" disabled={busy} onClick={close}>
            Annuleren
          </button>
          <button type="submit" className="rk-btn rk-btn--primary" disabled={!online || busy || lookup.waiting} aria-busy={busy || undefined}>
            {busy ? 'Opslaan…' : trade ? 'Opslaan' : 'Toevoegen'}
          </button>
        </SheetActions>
        {trade && onDelete && (
          <button type="button" className="btn btn--danger btn--block" aria-haspopup="dialog" disabled={busy} onClick={onDelete}>
            <Icon name="trash" size={18} stroke={2.2} />
            {cap(stored) + ' verwijderen'}
          </button>
        )}
        <OfflineHint action={trade ? 'Opslaan' : 'Toevoegen'} />
      </form>
    </Sheet>
  );
}

// Rekening, an investment kept per ETF or share (2.0): its value on top, why a price stands still, and the card "Posities": what each one is
// worth and earned, with its purchases and sales, and for those of Saxo what is still to be said (SaxoForms). The card "Groei" is that of
// RekeningSparen.
// Every figure is the server's: after a split the pieces at the last price are not the value.
// Design: design/project/sparen-en-beleggen/Telefoon-Belegging; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 3 and 4.
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { AsyncButton, delay, FormError, InlineNotice, OfflineHint, SheetActions, SheetHeader } from '../components/ui';
import { answerLost, api, ApiError, errorMessage } from '../lib/api';
import { plural } from '../lib/categories';
import { cap, dateNear, dateShort, dateYear, daysBetween, eur } from '../lib/format';
import type { Account, Growth, Position, Positions, SaxoLink, Trade } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { averageCost, differenceOf, fromSaxo, isEstimate, lineGone, lineName, percentText, piecesText, scaledText, totalText } from '../lib/wealth';
import { KoersenLink } from './Koersen';
import { AmountForm, DifferenceForm, PriceForm } from './SaxoForms';
import { NOTHING_LOST, SaxoSignIn, SIGN_IN_AGAIN, Skipped } from './SaxoParts';
import { laterSale, TradeForm } from './TradeForm';

const RETRY_MS = 5000;

/**
 * Why the list could not be loaded, until it can. One that is on screen may miss what was just saved, so it is asked again by itself;
 * `onBack` then loads what hangs on it.
 */
export function useKeepTrying({ data, error, loading, reload }: Omit<AsyncState<unknown>, 'setData'>, onBack: () => void): string | null {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (loading) return;
    setFailed(error);
    if (!error && failed) onBack();
    if (!error || !data) return;
    const timer = window.setTimeout(reload, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [data, error, loading, reload, failed, onBack]);
  return failed;
}

const isHeld = (p: Position) => p.quantity > 0;
/** Not under "Verkocht": held, or Saxo counts another number, also when Saldo has none left. */
const isListed = (p: Position) => isHeld(p) || differenceOf(p) !== 0;
/** No closing price for more than 6 days: a long weekend stays quiet. */
const isBehind = (p: Position, today: string) => isHeld(p) && p.closeDate !== null && daysBetween(p.closeDate, today) > 6;
/** Then it is said once, above the figures, and not at every ETF. */
function allBehind({ positions }: Positions, today: string): boolean {
  const held = positions.filter(isHeld);
  return held.length > 0 && held.every((p) => isBehind(p, today));
}

const NO_NEW_PRICE = 'Geen nieuwe koers sinds ';

// ---------- On top ----------

/** "3 posities", those that were sold left out. */
export function heldText({ positions }: Positions): string {
  const n = positions.filter(isHeld).length;
  return n ? plural(n, 'positie', 'posities') : 'Geen posities';
}

/**
 * The value and what it earned since the beginning. The growth is asked apart, so it can be of before the last purchase: one that is not
 * that of the positions is left out.
 */
export function HoldingsValue({ a, data, growth: g, today }: { a: Account; data?: Positions; growth?: Growth; today: string }) {
  // The newest price can also be that of an own purchase.
  const from = data && a.balanceDate ? (data.prices.newest === a.balanceDate ? ' · slotkoers ' : ' op ') + dateNear(a.balanceDate, today) : '';
  const current = g?.value === a.balance && g.total === data?.positions.reduce((sum, p) => sum + p.growth, 0);
  return (
    <div className="rkd-hero-bal">
      <span className="rkd-bal-label">{'Waarde' + from}</span>
      <span className="mono rkd-bal">{eur(a.balance)}</span>
      {current && g.from && (
        <span className="rkd-state">
          {g.percentTenths !== null && !g.totalUnknown && <span className={'mono chip ' + (g.total > 0 ? 'chip--ok' : g.total < 0 ? 'chip--neg' : 'rkd-chip-plain')}>{percentText(g.percentTenths)}</span>}
          <span className="rkd-state-text">
            {g.totalUnknown && !g.total ? 'groei onbekend' : eur(g.total, true) + (g.total < 0 ? ' verlies' : ' groei') + ' sinds het begin' + (g.totalUnknown ? ' · deels onbekend' : '')}
          </span>
        </span>
      )}
    </div>
  );
}

/** What keeps new prices away, and what follows from it. An outage only counts once prices are behind. */
function priceProblem({ prices, positions }: Positions, today: string): [title: string, next: string] | null {
  if (!prices.configured) return ['Je hebt geen sleutel voor koersen', 'Zonder sleutel haalt Saldo geen nieuwe koersen op.'];
  if (prices.outcome === 'key') return ['De koersdienst weigert je sleutel', 'Vervang hem om weer koersen te krijgen.'];
  if (prices.outcome === 'limit') return ['Daglimiet van de koersdienst bereikt', 'Saldo haalt de rest de volgende nacht op.'];
  if (prices.outcome === 'offline' && positions.some((p) => isBehind(p, today))) return ['De koersdienst was niet bereikbaar', 'Saldo probeert het later opnieuw.'];
  return null;
}

/** Why the prices stand still, while something is held; nothing when they do not. */
export function PricesNotice({ data, today }: { data: Positions; today: string }) {
  if (!data.positions.some(isHeld)) return null;
  const { configured, outcome, newest } = data.prices;
  const problem = priceProblem(data, today);
  const stale = newest && allBehind(data, today) ? NO_NEW_PRICE + dateNear(newest, today) : null;
  const title = stale ?? problem?.[0];
  if (!title) return null;
  return (
    <InlineNotice tone="warn" icon="clock" title={title}>
      {problem && <p>{stale ? problem.join('. ') : problem[1]}</p>}
      {(!configured || outcome === 'key') && <KoersenLink />}
    </InlineNotice>
  );
}

/** Why the purchases may not be the last ones, on an account that Saxo feeds: one thing at a time, what the user can do first. */
export function SaxoNotice({ link }: { link: SaxoLink }) {
  // Also with a new key that was not signed in with yet: nothing comes in until then.
  if (link.state !== 'on') {
    return (
      <InlineNotice tone="warn" icon="key" title={SIGN_IN_AGAIN}>
        <p>{NOTHING_LOST}</p>
        <SaxoSignIn className="btn btn--primary" />
      </InlineNotice>
    );
  }
  if (link.fetchError) {
    return (
      <InlineNotice tone="warn" icon="clock" title="Saxo was niet bereikbaar">
        <p>Saldo probeert het later vanzelf opnieuw. Wat je intussen kocht of verkocht, kan hier nog ontbreken.</p>
      </InlineNotice>
    );
  }
  if (!link.fetching) return null;
  return (
    <InlineNotice icon="download" title="Saldo haalt je aankopen en verkopen op bij Saxo">
      <p>Deze pagina volgt vanzelf.</p>
    </InlineNotice>
  );
}

/** What of Saxo is not in the positions. */
export function SaxoSkipped({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <div className="card">
      <details className="rkb-skipped">
        <summary>Niet overgenomen uit Saxo ({list.length})</summary>
        <Skipped list={list} />
      </details>
    </div>
  );
}

// ---------- Posities ----------

/**
 * "14 apr 2026 · 12 × € 106,50"; a narrow line breaks before the pieces. Only the pieces when that is not the sum of the amount beside it:
 * a price of 0 is none, and what you typed for a "Beginstand" or a difference is not what the pieces were worth that day.
 */
function tradeText(t: Trade): string {
  const on = dateShort(t.date) + ' ' + t.date.slice(0, 4) + ' · ';
  if (t.origin === 'difference') return on + piecesText(t.kind === 'sell' ? -t.quantity : t.quantity, true);
  if (!t.price || (t.origin === 'opening' && !isEstimate(t))) return on + piecesText(t.quantity);
  return on + scaledText(t.quantity, 6) + '\u00a0×\u00a0€\u00a0' + scaledText(t.price, 4);
}
const lineText = (t: Trade) =>
  (t.origin === 'opening' || t.origin === 'difference' || t.kind === 'sell' ? cap(lineName(t)) + ' · ' : '') + tradeText(t) + (isEstimate(t) ? (t.price ? ' · geschat' : ' · nog geen schatting') : '');

/** What is open above the list; without a position "Aankoop toevoegen". */
interface Opened {
  /** `typed`: a purchase or sale of your own. `saxo`: a line of which only the costs or the amount can be typed. */
  what: 'typed' | 'saxo' | 'price' | 'difference';
  position?: Position;
  trade?: Trade;
  /** Takes the focus after a save: Safari gives a tapped button none to return to, and the button may be gone. */
  from?: HTMLElement | null;
}

/** One ETF or share, which opens to its purchases and sales. `onOpen`: who may change them. */
function PositionRow({ p, today, quiet, onOpen }: { p: Position; today: string; quiet: boolean; onOpen?: (form: Opened) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const row = useRef<HTMLButtonElement>(null);
  const held = isHeld(p);
  const listed = isListed(p);
  const differs = differenceOf(p) !== 0;
  const behind = !quiet && isBehind(p, today);
  // On one day a closing price goes before the price of an own purchase or sale.
  const own = p.priceDate !== p.closeDate;
  const last = p.trades[p.trades.length - 1];
  const onlyBought = p.trades.every((t) => t.kind === 'buy');
  const estimate = p.trades.find(isEstimate);
  // These buttons go once it is saved.
  const start = (what: Opened['what'], trade?: Trade) => onOpen?.({ what, position: p, trade, from: row.current });
  return (
    <li>
      <button type="button" className="rkb-row" ref={row} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="rkb-text">
          <span className="rkb-line">
            <span className="rkb-name">{p.name}</span>
            {listed && <span className="mono rkb-value">{eur(p.value)}</span>}
          </span>
          <span className="rkb-line rkb-line--wrap">
            <span className="rkb-sub">
              {listed ? (
                <>
                  <span>{piecesText(p.quantity) + (held && p.price !== null ? ' · € ' + scaledText(p.price, 4) : '')}</span>
                  {held && p.priceDate && (own || !behind) && <span>{(own ? 'jouw prijs van ' : 'slotkoers ') + dateNear(p.priceDate, today)}</span>}
                  {behind && <span className="rkd-sync--warn">{NO_NEW_PRICE + dateNear(p.closeDate!, today)}</span>}
                </>
              ) : (
                last && <span>{'Verkocht op ' + dateShort(last.date) + ' ' + last.date.slice(0, 4)}</span>
              )}
              {!p.priced && <span className="rkd-sync--warn">Nog geen koers</span>}
              {differs && <span className="rkd-sync--warn">{'Saxo telt ' + piecesText(p.brokerQuantity!) + ', Saldo ' + piecesText(p.quantity).split(' ')[0]}</span>}
            </span>
            {/* Without a price it counts for its own money: that it earned nothing would not be true. What was sold did earn this. */}
            {(p.priced || !listed) && (
              <span className={'mono rkb-gain' + (p.growth > 0 ? ' pos' : p.growth < 0 ? ' neg' : ' muted')}>
                {(p.growth !== 0 || !p.oversold) && <span className="visually-hidden">groei </span>}
                {totalText(p.growth, p.percentTenths, 'investment', p.oversold !== null)}
              </span>
            )}
          </span>
        </span>
        <span className="rkb-chev">
          <Icon name="chevronDown" size={18} />
        </span>
      </button>
      {open && (
        <div className="rkb-detail" id={id}>
          {p.oversold && <p>{'Op ' + dateYear(p.oversold) + ' verkocht je meer stuks dan Saldo had. Tot de ontbrekende aankoop erbij staat, op die dag of vroeger, is de groei niet helemaal bekend.'}</p>}
          {differs && onOpen && (
            <button type="button" className="btn btn--secondary" aria-haspopup="dialog" onClick={() => start('difference')}>
              Verschil toevoegen
            </button>
          )}
          {!p.priced && (
            <>
              <p>
                {!listed
                  ? 'Zonder koers kent Saldo de groei per periode niet.'
                  : estimate && !estimate.price
                    ? 'Je beginstand telt nog voor € 0 mee, tot je een koers kiest of het bedrag invult.'
                    : 'Dit telt mee voor wat je ervoor betaalde, zonder groei, tot je een koers kiest.'}
              </p>
              {onOpen && (
                <button type="button" className="btn btn--secondary" aria-haspopup="dialog" onClick={() => start('price')}>
                  Koers kiezen
                </button>
              )}
            </>
          )}
          <dl>
            {p.isin && (
              <div>
                <dt>ISIN</dt>
                <dd>
                  <span className="mono">{p.isin}</span>
                  {p.priced && fromSaxo(p) && onOpen && (
                    <button type="button" className="rkb-quiet" aria-label="Andere koers kiezen" aria-haspopup="dialog" onClick={() => start('price')}>
                      Andere koers
                    </button>
                  )}
                </dd>
              </div>
            )}
            {/* With pieces missing it would move with the price, without any money going in. */}
            {held && !p.oversold && (
              <div>
                <dt>{onlyBought ? 'Zelf ingelegd, met kosten' : 'Ingelegd min verkocht, met kosten'}</dt>
                <dd className="mono">{eur(p.own)}</dd>
              </div>
            )}
            {/* After a sale own money is no longer what the pieces cost, and with a "Beginstand" that counts for nothing yet it never was. */}
            {held && onlyBought && (!estimate || estimate.price > 0) && (
              <div>
                <dt>Gemiddeld per stuk</dt>
                <dd className="mono">{eur(averageCost(p.own, p.quantity))}</dd>
              </div>
            )}
          </dl>
          {estimate && onOpen && (
            <>
              <p>
                {'Wat betaalde je echt voor je beginstand? Wat Saxo doorgeeft, begint op ' + dateYear(estimate.date) + ', dus ' + (estimate.price ? 'het bedrag is een schatting.' : 'Saldo kent het bedrag niet.')}
              </p>
              <button type="button" className="btn btn--secondary" aria-haspopup="dialog" onClick={() => start('saxo', estimate)}>
                Betaald bedrag invullen
              </button>
            </>
          )}
          {p.trades.length > 0 && (
            <ul aria-label={'Aankopen en verkopen van ' + p.name}>
              {[...p.trades].reverse().map((t) => {
                const cells = (
                  <>
                    <span>{lineText(t)}</span>
                    {!(isEstimate(t) && !t.price) && <span className="mono">{eur(t.kind === 'sell' ? t.amount - t.costs : t.amount + t.costs)}</span>}
                  </>
                );
                return (
                  <li key={t.id}>
                    {onOpen ? (
                      <button type="button" className="rkb-trade" aria-haspopup="dialog" onClick={(e) => onOpen({ what: t.origin === 'typed' ? 'typed' : 'saxo', position: p, trade: t, from: e.currentTarget })}>
                        {cells}
                      </button>
                    ) : (
                      <div className="rkb-trade">{cells}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {onOpen && p.trades.length > 0 && (
            <p className="rkd-help">{fromSaxo(p) ? 'Tik op een lijn om kosten of een bedrag aan te vullen.' : 'Tik op een aankoop of verkoop om ze te wijzigen of te verwijderen.'}</p>
          )}
        </div>
      )}
    </li>
  );
}

/** Asks before a purchase or sale goes. `onStale`: it may be gone although the answer never came. */
function DeleteTrade({ trade, position, onClose, onDone, onStale }: { trade: Trade; position: Position; onClose: () => void; onDone: () => void; onStale: () => void }) {
  const { online, toast } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const close = () => {
    if (!busy) onClose();
  };
  const what = lineName(trade);
  const remove = () =>
    api.deleteTrade(trade.id).then(
      () => {
        toast(cap(what) + ' verwijderd');
        onDone();
      },
      (e) => {
        if (e instanceof ApiError && e.status === 404) {
          toast(lineGone(trade));
          onDone();
          return;
        }
        if (answerLost(e)) onStale();
        setError(laterSale(errorMessage(e)));
      },
    );
  return (
    <Sheet onClose={close} labelledBy="rkb-del-title" className="rk-sheet rkd-dialog" backdropClassName="rk-backdrop">
      <SheetHeader id="rkb-del-title" title={cap(what) + ' verwijderen?'} lead={<span className="rkd-dlg-icon"><Icon name="trash" size={20} stroke={2.2} /></span>} busy={busy} onClose={close} />
      <p className="rkd-dlg-text">
        {tradeText(trade) +
          ' van ' +
          position.name +
          '. Saldo berekent de waarde en de groei opnieuw. ' +
          (trade.origin === 'difference' && position.brokerQuantity !== null ? 'Het verschil met Saxo staat daarna weer bij Posities.' : 'Dit kan je niet ongedaan maken.')}
      </p>
      {/* One from Saxo stays, also without a line. */}
      {position.trades.length === 1 && !fromSaxo(position) && <p className="rkd-dlg-text">{'Het is de enige van ' + position.name + ', dus die verdwijnt ook uit je posities.'}</p>}
      {error && <FormError>{error}</FormError>}
      <OfflineHint action="Verwijderen" />
      <SheetActions>
        <button type="button" className="rk-btn rk-btn--ghost" disabled={busy} onClick={close}>
          Annuleren
        </button>
        <AsyncButton className="rk-btn rkd-btn--neg" disabled={!online} busyText="Verwijderen…" onClick={() => run(remove)}>
          Verwijderen
        </AsyncButton>
      </SheetActions>
    </Sheet>
  );
}

/**
 * `today`: the day of the server. `linked`: the purchases come from Saxo, so none is typed. `onChanged`: something changed or may have, so
 * everything that follows from it is asked again.
 */
export function PositionsCard({ a, data, today, linked, onChanged }: { a: Account; data: Positions; today: string; linked: boolean; onChanged: () => void }) {
  // The form, and above it the question whether a line may go.
  const [form, setForm] = useState<Opened | null>(null);
  const [removing, setRemoving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const edits = a.permission === 'edit';
  // The largest first, as on the board.
  const listed = data.positions.filter(isListed).sort((x, y) => y.value - x.value);
  const sold = data.positions.filter((p) => !isListed(p));
  const quiet = allBehind(data, today);
  const add = () => setForm({ what: 'typed' });
  const list = (positions: Position[]) => (
    <ul className="rkb-list">
      {positions.map((p) => (
        <PositionRow key={p.id} p={p} today={today} quiet={quiet} onOpen={edits ? setForm : undefined} />
      ))}
    </ul>
  );
  /** Closes what is open and moves the focus: the row or the button that was tapped goes, and Safari gives a tapped button no focus to return to. */
  const finish = (to: HTMLElement | null) => {
    flushSync(() => {
      setForm(null);
      setRemoving(false);
    });
    (to ?? title.current)?.focus();
    onChanged();
  };
  // With none left at Saxo the row moves to "Verkocht", and is another one there.
  const leaves = form?.what === 'difference' && form.position?.brokerQuantity === 0;
  const ofSaxo = form?.position && { position: form.position, onClose: () => setForm(null), onDone: () => finish((!leaves && form.from) || null), onStale: onChanged };
  return (
    <section className="card rkd-card anim-in" style={delay(80)} id="posities" aria-labelledby="rkd-h-pos">
      <div className="rkd-card-head">
        <span className="rkd-card-titles">
          <h2 className="rkd-card-title" id="rkd-h-pos" tabIndex={-1} ref={title}>
            Posities
          </h2>
          {data.positions.length > 0 && <span className="rkd-card-meta">Groei sinds je aankoop, met kosten</span>}
        </span>
        {edits && !linked && data.positions.length > 0 && (
          <button ref={addButton} type="button" className="btn btn--secondary rkb-add" aria-label="Aankoop toevoegen" aria-haspopup="dialog" onClick={add}>
            <Icon name="plus" size={16} stroke={2.4} />
            Aankoop
          </button>
        )}
      </div>
      {!data.positions.length && (
        <div className="rkd-empty">
          <p>{linked ? 'Nog geen aankopen. Ze komen vanzelf binnen van Saxo.' : 'Nog geen aankopen. Zodra er een is, haalt Saldo elke nacht de slotkoers op.'}</p>
          {edits && !linked && (
            <button type="button" className="btn btn--primary" aria-haspopup="dialog" onClick={add}>
              Eerste aankoop toevoegen
            </button>
          )}
        </div>
      )}
      {listed.length > 0 && list(listed)}
      {sold.length > 0 && (
        <div className="rkd-sub">
          <h3 className="label rkd-sub-label">Verkocht</h3>
          {list(sold)}
        </div>
      )}
      {form?.what === 'typed' && (
        <TradeForm
          account={a}
          positions={data.positions}
          trade={form.trade}
          today={today}
          onClose={() => setForm(null)}
          onSaved={() => {
            if (!form.trade) return finish(addButton.current);
            setForm(null);
            onChanged();
          }}
          onStale={onChanged}
          onDelete={() => setRemoving(true)}
        />
      )}
      {ofSaxo && form?.what === 'saxo' && form.trade && <AmountForm {...ofSaxo} trade={form.trade} onDelete={() => setRemoving(true)} />}
      {ofSaxo && form?.what === 'price' && <PriceForm {...ofSaxo} today={today} />}
      {ofSaxo && form?.what === 'difference' && <DifferenceForm {...ofSaxo} account={a} today={today} />}
      {removing && form?.trade && form.position && <DeleteTrade trade={form.trade} position={form.position} onClose={() => setRemoving(false)} onDone={() => finish(null)} onStale={onChanged} />}
    </section>
  );
}

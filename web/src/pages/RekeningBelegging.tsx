// Rekening, an investment kept per ETF or share (2.0): its value on top, why a price stands still, and the card "Posities": what each one is
// worth and earned, with its purchases and sales. The card "Groei" is that of RekeningSparen.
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
import { cap, dateShort, daysBetween, eur } from '../lib/format';
import type { Account, Growth, Position, Positions, SaxoLink, Trade } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { averageCost, percentText, scaledText, totalText } from '../lib/wealth';
import { KoersenLink } from './Koersen';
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
/** No closing price for more than 6 days: a long weekend stays quiet. */
const isBehind = (p: Position, today: string) => isHeld(p) && p.closeDate !== null && daysBetween(p.closeDate, today) > 6;
/** Then it is said once, above the figures, and not at every ETF. */
function allBehind({ positions }: Positions, today: string): boolean {
  const held = positions.filter(isHeld);
  return held.length > 0 && held.every((p) => isBehind(p, today));
}

/** "17 nov", with its year when that is another one. */
const day = (d: string, today: string) => dateShort(d) + (d.slice(0, 4) === today.slice(0, 4) ? '' : ' ' + d.slice(0, 4));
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
  const from = data && a.balanceDate ? (data.prices.newest === a.balanceDate ? ' · slotkoers ' : ' op ') + day(a.balanceDate, today) : '';
  const current = g?.value === a.balance && g.total === data?.positions.reduce((sum, p) => sum + p.growth, 0);
  return (
    <div className="rkd-hero-bal">
      <span className="rkd-bal-label">{'Waarde' + from}</span>
      <span className="mono rkd-bal">{eur(a.balance)}</span>
      {current && g.from && (
        <span className="rkd-state">
          {g.percentTenths !== null && <span className={'mono chip ' + (g.total > 0 ? 'chip--ok' : g.total < 0 ? 'chip--neg' : 'rkd-chip-plain')}>{percentText(g.percentTenths)}</span>}
          <span className="rkd-state-text">{eur(g.total, true) + (g.total < 0 ? ' verlies' : ' groei') + ' sinds het begin'}</span>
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
  const stale = newest && allBehind(data, today) ? NO_NEW_PRICE + day(newest, today) : null;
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

/** "14 apr 2026 · 12 × € 106,50"; a narrow line breaks before the pieces. */
const tradeText = (t: Trade) => dateShort(t.date) + ' ' + t.date.slice(0, 4) + ' · ' + scaledText(t.quantity, 6) + '\u00a0×\u00a0€\u00a0' + scaledText(t.price, 4);

/** One ETF or share, which opens to its purchases and sales. `onEdit`: who may change them. */
function PositionRow({ p, today, quiet, onEdit }: { p: Position; today: string; quiet: boolean; onEdit?: (t: Trade) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const held = isHeld(p);
  const behind = !quiet && isBehind(p, today);
  // On one day a closing price goes before the price of an own purchase or sale.
  const own = p.priceDate !== p.closeDate;
  const last = p.trades[p.trades.length - 1];
  const onlyBought = p.trades.every((t) => t.kind === 'buy');
  return (
    <li>
      <button type="button" className="rkb-row" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="rkb-text">
          <span className="rkb-line">
            <span className="rkb-name">{p.name}</span>
            {held && <span className="mono rkb-value">{eur(p.value)}</span>}
          </span>
          <span className="rkb-line rkb-line--wrap">
            <span className="rkb-sub">
              {held ? (
                <>
                  <span>{scaledText(p.quantity, 6) + (p.quantity === 1_000_000 ? ' stuk' : ' stuks') + (p.price === null ? '' : ' · € ' + scaledText(p.price, 4))}</span>
                  {p.priceDate && (own || !behind) && <span>{(own ? 'jouw prijs van ' : 'slotkoers ') + day(p.priceDate, today)}</span>}
                  {behind && <span className="rkd-sync--warn">{NO_NEW_PRICE + day(p.closeDate!, today)}</span>}
                </>
              ) : (
                last && <span>{'Verkocht op ' + dateShort(last.date) + ' ' + last.date.slice(0, 4)}</span>
              )}
            </span>
            <span className={'mono rkb-gain' + (p.growth > 0 ? ' pos' : p.growth < 0 ? ' neg' : ' muted')}>
              <span className="visually-hidden">groei </span>
              {totalText(p.growth, p.percentTenths, 'investment', false)}
            </span>
          </span>
        </span>
        <span className="rkb-chev">
          <Icon name="chevronDown" size={18} />
        </span>
      </button>
      {open && (
        <div className="rkb-detail" id={id}>
          <dl>
            {p.isin && (
              <div>
                <dt>ISIN</dt>
                <dd className="mono">{p.isin}</dd>
              </div>
            )}
            {held && (
              <div>
                <dt>{onlyBought ? 'Zelf ingelegd, met kosten' : 'Ingelegd min verkocht, met kosten'}</dt>
                <dd className="mono">{eur(p.own)}</dd>
              </div>
            )}
            {/* After a sale own money is no longer what the pieces cost. */}
            {held && onlyBought && (
              <div>
                <dt>Gemiddeld per stuk</dt>
                <dd className="mono">{eur(averageCost(p.own, p.quantity))}</dd>
              </div>
            )}
          </dl>
          <ul aria-label={'Aankopen en verkopen van ' + p.name}>
            {[...p.trades].reverse().map((t) => {
              const cells = (
                <>
                  <span>{(t.kind === 'sell' ? 'Verkoop · ' : '') + tradeText(t)}</span>
                  <span className="mono">{eur(t.kind === 'sell' ? t.amount - t.costs : t.amount + t.costs)}</span>
                </>
              );
              return (
                <li key={t.id}>
                  {onEdit ? (
                    <button type="button" className="rkb-trade" aria-haspopup="dialog" onClick={() => onEdit(t)}>
                      {cells}
                    </button>
                  ) : (
                    <div className="rkb-trade">{cells}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {onEdit && <p className="rkd-help">Tik op een aankoop of verkoop om ze te wijzigen of te verwijderen.</p>}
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
  const what = trade.kind === 'sell' ? 'verkoop' : 'aankoop';
  const remove = () =>
    api.deleteTrade(trade.id).then(
      () => {
        toast(cap(what) + ' verwijderd');
        onDone();
      },
      (e) => {
        if (e instanceof ApiError && e.status === 404) {
          toast('Deze ' + what + ' was al verwijderd');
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
      <p className="rkd-dlg-text">{tradeText(trade) + ' van ' + position.name + '. Saldo berekent de waarde en de groei opnieuw. Dit kan je niet ongedaan maken.'}</p>
      {position.trades.length === 1 && <p className="rkd-dlg-text">{'Het is de enige van ' + position.name + ', dus die verdwijnt ook uit je posities.'}</p>}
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
  // The form, for a new purchase or a stored one, and above it the question whether that may go.
  const [form, setForm] = useState<{ trade?: Trade; position?: Position } | null>(null);
  const [removing, setRemoving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const edits = a.permission === 'edit';
  // The largest first, as on the board.
  const held = data.positions.filter(isHeld).sort((x, y) => y.value - x.value);
  const sold = data.positions.filter((p) => !isHeld(p));
  const quiet = allBehind(data, today);
  const add = () => setForm({});
  const list = (positions: Position[]) => (
    <ul className="rkb-list">
      {positions.map((p) => (
        <PositionRow key={p.id} p={p} today={today} quiet={quiet} onEdit={edits ? (trade) => setForm({ trade, position: p }) : undefined} />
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
      {held.length > 0 && list(held)}
      {sold.length > 0 && (
        <div className="rkd-sub">
          <h3 className="label rkd-sub-label">Verkocht</h3>
          {list(sold)}
        </div>
      )}
      {form && (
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
      {removing && form?.trade && form.position && <DeleteTrade trade={form.trade} position={form.position} onClose={() => setRemoving(false)} onDone={() => finish(null)} onStale={onChanged} />}
    </section>
  );
}

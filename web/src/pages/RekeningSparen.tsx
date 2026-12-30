// Rekening, savings and investments kept by hand (2.0): the card "Rente" or "Groei" (value against your own money, over a period) and
// "Saldo bijwerken", whose form asks how much of the new balance you put in yourself and says what is left as interest before you save.
// A row of the history opens the same form. A manual current account uses the form too, without the question about your own money.
// Design: design/project/sparen-en-beleggen/Telefoon-Spaarrekening; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 1 and 2.
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app/AppContext';
import { GrowthChart, GrowthStat } from '../components/GrowthChart';
import { Sheet } from '../components/Sheet';
import { AsyncButton, delay, ErrorState, FormError, OfflineHint, SheetActions, SheetHeader, Skel } from '../components/ui';
import { canManage, grows, isCurrent, isShared } from '../lib/accounts';
import { api, errorMessage } from '../lib/api';
import { dateShort, dateYear, dayMonth, eur, isoDate, parseMoney } from '../lib/format';
import type { Account, BalancePoint, DayTransfers, Growth, GrowthPeriod } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { gainLine, interest, overText, ownOver, PERIODS, proposal, totalText } from '../lib/wealth';
import { SegmentedControl } from '../ui';

/** What the page calls things: you save on a savings account and put in on an investment, alone or together. */
function words(a: Account) {
  const fund = a.type === 'investment';
  const who = isShared(a) ? 'Samen' : 'Zelf';
  return {
    kind: fund ? ('investment' as const) : ('savings' as const),
    value: fund ? 'Waarde' : 'Saldo',
    growth: fund ? 'Groei' : 'Rente',
    unknown: fund ? 'groei onbekend' : 'rente onbekend',
    /** Your own money in the account, and as a verb: "wat je zelf spaarde". */
    own: who + (fund ? ' ingelegd' : ' gespaard'),
    did: fund ? 'je zelf inlegde' : isShared(a) ? 'jullie samen spaarden' : 'je zelf spaarde',
    /** Your own money since the update before, and as a verb. */
    put: who + (fund ? ' ingelegd' : ' gestort'),
    didPut: fund ? 'je zelf inlegde' : isShared(a) ? 'jullie samen stortten' : 'je zelf stortte',
  };
}

// ---------- Rente / Groei ----------

/**
 * The growth of an account over the chosen period, one year to begin with; no request for an account that has none.
 * `reloadRest`: load the account and its history again too, when it turns out to be another day.
 */
export function useGrowth(a: Account | undefined, reloadRest: () => void) {
  const { dataVersion } = useApp();
  const [period, setPeriod] = useState<GrowthPeriod>('1y');
  const id = a && grows(a) ? a.id : 0;
  // The IBAN is in the deps: a newly saved one recognises other transfers.
  const state: AsyncState<Growth | undefined> = useAsync((signal) => (id ? api.growth(id, period, signal) : Promise.resolve(undefined)), [id, a?.iban, period, dataVersion]);
  // The answer says which day it is for the form below: an app left open past midnight asks again when it comes back, or in the form.
  const { data, reload } = state;
  const checkDay = useCallback(() => {
    if (!data || document.hidden || isoDate(new Date()) === data.today) return;
    reload();
    reloadRest();
  }, [data, reload, reloadRest]);
  useEffect(() => {
    document.addEventListener('visibilitychange', checkDay);
    window.addEventListener('focus', checkDay);
    return () => {
      document.removeEventListener('visibilitychange', checkDay);
      window.removeEventListener('focus', checkDay);
    };
  }, [checkDay]);
  return { ...state, period, setPeriod, checkDay };
}

const signed = (cents: number) => (cents > 0 ? ' pos' : cents < 0 ? ' neg' : '');

export function GrowthCard({ a, growth }: { a: Account; growth: ReturnType<typeof useGrowth> }) {
  const w = words(a);
  const perPiece = a.tracking === 'positions';
  const g = growth.data;
  let figure;
  let body;
  if (growth.error) body = <ErrorState message={growth.error} onRetry={growth.reload} />;
  else if (!g) body = <Skel w="100%" h={150} />;
  else if (!g.from) {
    const it = w.kind === 'investment' ? 'de waarde' : 'het saldo';
    body = (
      <div className="rkd-empty">
        <p>{perPiece ? 'Na je eerste aankoop zie je hier hoeveel je belegging groeit.' : 'Nog geen ' + w.value.toLowerCase() + '. Vul ' + it + ' in bij ' + w.value + ' bijwerken.'}</p>
      </div>
    );
  } else {
    const last = g.points[g.points.length - 1];
    const unknown = g.unknown && g.growth === 0;
    // Per ETF or share there is no history to fill in: one from Saxo misses its price, or the purchase of pieces that were sold.
    const way = perPiece ? a.permission === 'edit' && 'Kijk bij Posities wat er nog ontbreekt.' : canManage(a) && 'Vul bij Geschiedenis in wat ' + w.didPut + '.';
    const hint = [g.unknown && !unknown && 'Deels onbekend.', g.unknown && way].filter(Boolean).join(' ');
    figure = (
      <>
        <span className={(unknown ? '' : 'mono ') + 'rkg-big' + signed(g.growth)}>{unknown ? w.unknown : eur(g.growth, true)}</span>
        {/* The period of the figures on screen, which stay until those of a newly chosen one are in. */}
        {!unknown && <small>{overText(g.period, g.from, last.date) + (g.growth < 0 ? ' verloren, los van wat ' : ', boven op wat ') + w.did}</small>}
        {hint && <small>{hint}</small>}
        {/* Growth lands on the day you typed the balance. */}
        {a.balanceDate && !perPiece && <small>Laatst bijgewerkt op {dateYear(a.balanceDate)}</small>}
      </>
    );
    body = (
      <>
        <GrowthChart points={g.points} label={w.value + ' tegenover wat ' + w.did} value={w.value} own={w.own} growth={w.growth} />
        <div className="rkd-stats rkg-stats">
          <GrowthStat label={w.own} cents={ownOver(g.period, g.points)} />
          <GrowthStat label={w.growth} cents={g.growth} unknown={g.unknown} />
        </div>
        {/* Per ETF that stands on top of the page. */}
        {g.percentTenths !== null && !perPiece && <p className="rkd-help">{'Sinds het begin: ' + totalText(g.total, g.percentTenths, w.kind, g.totalUnknown)}</p>}
        {g.pricesFrom && g.from < g.pricesFrom && <p className="rkd-help">Vóór {dateYear(g.pricesFrom)} kent Saldo alleen je aankoopprijzen.</p>}
      </>
    );
  }
  return (
    <section className="card rkd-card anim-in" style={delay(60)} id="groei" aria-labelledby="rkd-h-growth">
      <div className="rkg-head">
        <div className="rkg-figure">
          <h2 className="rkd-card-title" id="rkd-h-growth">
            {w.growth}
          </h2>
          {figure}
        </div>
        <SegmentedControl aria-label="Periode" options={PERIODS.map((p) => ({ value: p.id, label: p.label }))} value={growth.period} onChange={growth.setPeriod} />
      </div>
      {body}
    </section>
  );
}

// ---------- Saldo bijwerken ----------

/** An amount as it stands in a field: "1.500,00", with a minus for money taken out. */
const typed = (cents: number) => eur(cents).replace('€ ', '');

/** The start of the server's refusal of a new balance between two others without own money (docs/api.md, `PUT /api/accounts/{id}/balance`): it belongs at that field. */
const OWN_NEEDED = 'Vul in hoeveel je zelf stortte.';

/** Why the form cannot save yet: the points, the transfers or the day may not be the last ones, so it would measure from an older balance. */
interface Wait {
  /** `null` while they load. */
  error: string | null;
  retry: () => void;
}

interface FormProps {
  a: Account;
  points: BalancePoint[];
  transfers: DayTransfers[];
  /** The server's today. */
  today: string;
  wait?: Wait;
  /** A field gets the focus. Not a button: a reload then would switch "Opslaan" off between the press and the click. */
  onField?: () => void;
  /** The tapped row of the history: the form starts from it and its date is fixed. */
  row?: BalancePoint;
  onSaved: (a: Account) => void;
  onCancel?: () => void;
}

function BalanceForm({ a, points, transfers, today, wait, onField, row, onSaved, onCancel }: FormProps) {
  const { online, toast } = useApp();
  const w = words(a);
  const id = row ? 'rkd-row' : 'rkd-upd';
  const [amount, setAmount] = useState(row ? typed(row.balance) : '');
  // null until you choose: then it is today, also when that becomes another day.
  const [chosen, setChosen] = useState<string | null>(row?.date ?? null);
  const date = chosen ?? today;
  // null until you type: what Saldo fills in follows the date.
  const [own, setOwn] = useState<string | null>(null);
  const [err, setErr] = useState<{ amount?: string; date?: string; own?: string; save?: string }>({});
  const formRef = useRef<HTMLDivElement>(null);

  const previous = points.filter((p) => p.date < date).pop();
  const first = !previous;
  // The first balance of a savings account is own money as a whole, so there is nothing to ask. A fund may have earned something before.
  const asksOwn = !isCurrent(a) && (!first || w.kind === 'investment');
  const recognised = proposal(transfers, previous?.date ?? null, date);
  const stored = points.find((p) => p.date === date)?.ownIn ?? null;
  const balance = parseMoney(amount);
  // Own money you saved before is not lowered to what Saldo recognises: the rest would turn into interest. Unless it gives a loss, which
  // savings do not have, and what Saldo recognises gives no interest either.
  const gives = (cents: number | null) => interest(balance, previous?.balance ?? 0, cents) ?? NaN;
  const lower = w.kind === 'savings' && gives(stored) < 0 && gives(recognised) <= 0;
  const filled = stored === null || lower ? recognised : Math.max(stored, recognised ?? stored);
  const ownText = own ?? (filled === null ? '' : typed(filled));
  const ownIn = ownText.trim() ? parseMoney(ownText) : null;
  const gain = interest(balance, previous?.balance ?? 0, ownIn);

  const day = (d: string) => (d.slice(0, 4) === today.slice(0, 4) ? dayMonth(d) : dateYear(d));
  let line = '';
  if (!isNaN(balance)) {
    if (gain === null) line = 'Zo blijft de ' + w.growth.toLowerCase() + ' onbekend: alles telt als ' + w.put.toLowerCase() + '.';
    else if (!isNaN(gain)) line = gainLine(gain, w.kind, w.didPut);
  }
  const help =
    (first ? 'Alles wat je tot en met die dag inlegde. ' : '') +
    (recognised !== null && recognised !== ownIn ? 'Saldo herkende ' + eur(recognised) + ' aan overschrijvingen. ' : '') +
    'Zet een min voor een opname. Weet je het niet, laat het dan leeg.';

  /** Draws the errors first: after an answer of the server that can come later than the next frame. */
  const fail = (e: typeof err) => {
    flushSync(() => setErr(e));
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };
  const save = () => {
    const e: typeof err = {};
    if (isNaN(balance)) e.amount = 'Vul ' + (w.kind === 'investment' ? 'de waarde' : 'het saldo') + ' in, bijvoorbeeld 12.900,00.';
    if (!date || date > today) e.date = 'Kies vandaag of een dag in het verleden.';
    if (asksOwn && ownIn !== null && isNaN(ownIn)) e.own = 'Vul een bedrag in, bijvoorbeeld 500,00. Zet een min voor een opname.';
    if (Object.keys(e).length) return fail(e);
    setErr({});
    // Own money goes along also when it is untouched or unknown; on a current account the server refuses it.
    return api.setBalance(a.id, { balance, date, ...(!isCurrent(a) && { ownIn: asksOwn ? ownIn : null }) }).then(
      (x) => {
        setAmount('');
        setChosen(null);
        setOwn(null);
        toast(w.value + ' bijgewerkt · ' + eur(balance));
        onSaved(x);
      },
      (x) => {
        const message = errorMessage(x);
        if (asksOwn && message.startsWith(OWN_NEEDED)) fail({ own: message });
        else if (!row && /^Kies vandaag/.test(message)) fail({ date: message });
        else fail({ save: message });
      },
    );
  };

  const errLine = (key: 'amount' | 'date' | 'own') =>
    err[key] && (
      <span className="rk-err" id={id + '-' + key + '-err'}>
        {err[key]}
      </span>
    );
  const button = { disabled: !online || !!wait, onClick: save, children: wait && !wait.error ? 'Even laden…' : 'Opslaan' };
  return (
    <>
      <div onFocus={(e) => e.target instanceof HTMLInputElement && onField?.()} className={'rkd-upd-form' + (row ? ' rkd-upd-form--row' : '') + (isCurrent(a) ? '' : ' rkd-upd-form--own')} ref={formRef}>
        <div className="rk-field rk-field--tight">
          <label className="rk-label" htmlFor={id + '-amount'}>
            {w.value}
          </label>
          <div className="rk-money">
            <span aria-hidden="true">€</span>
            <input
              className={'input rk-money-input rk-money-input--left' + (err.amount ? ' rk-input--err' : '')}
              id={id + '-amount'}
              inputMode="decimal"
              autoComplete="off"
              placeholder={a.balanceDate ? typed(a.balance) : '0,00'}
              value={amount}
              aria-invalid={err.amount ? true : undefined}
              aria-describedby={err.amount ? id + '-amount-err' : undefined}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          {errLine('amount')}
        </div>
        {!row && (
          <div className="rk-field rk-field--tight">
            <label className="rk-label" htmlFor={id + '-date'}>
              Datum
            </label>
            <input
              className={'input rkd-date' + (err.date ? ' rk-input--err' : '')}
              type="date"
              id={id + '-date'}
              max={today}
              value={date}
              aria-invalid={err.date ? true : undefined}
              aria-describedby={err.date ? id + '-date-err' : undefined}
              onChange={(e) => setChosen(e.target.value)}
            />
            {errLine('date')}
          </div>
        )}
        {asksOwn && (
          <div className="rk-field rk-field--tight rkd-upd-wide">
            <label className="rk-label" htmlFor={id + '-own'}>
              {w.put + (previous ? ' sinds ' + day(previous.date) : '')}
            </label>
            <div className="rk-money">
              <span aria-hidden="true">€</span>
              {/* No inputMode: the keypad for decimals has no minus on an iPhone, and a withdrawal needs one. */}
              <input
                className={'input rk-money-input rk-money-input--left' + (err.own ? ' rk-input--err' : '')}
                id={id + '-own'}
                autoComplete="off"
                value={ownText}
                aria-invalid={err.own ? true : undefined}
                aria-describedby={id + (err.own ? '-own-err' : '-own-help')}
                onChange={(e) => setOwn(e.target.value)}
              />
            </div>
            {errLine('own') || (
              <span className="rk-help" id={id + '-own-help'}>
                {help}
              </span>
            )}
            <p className="rkd-gain" role="status">
              {line}
            </p>
          </div>
        )}
        {!asksOwn && !isCurrent(a) && <p className="rk-help rkd-upd-wide">Het eerste saldo telt helemaal als eigen geld.</p>}
        {!onCancel && <AsyncButton className="btn btn--primary rkd-upd-save" {...button} />}
      </div>
      {err.save && <FormError>{err.save}</FormError>}
      {wait?.error && (
        <div className="rkd-wait">
          <FormError>{'Laden lukt niet. ' + wait.error}</FormError>
          <button type="button" className="btn btn--secondary" onClick={wait.retry}>
            Opnieuw proberen
          </button>
        </div>
      )}
      {onCancel && (
        <SheetActions>
          <button type="button" className="rk-btn rk-btn--ghost" onClick={onCancel}>
            Annuleren
          </button>
          <AsyncButton className="rk-btn rk-btn--primary" {...button} />
        </SheetActions>
      )}
      <OfflineHint action="Bijwerken" />
    </>
  );
}

/**
 * "Saldo bijwerken" with the history below it; for who may not change the balance the history alone, without a button.
 * `growth`: its recognised transfers and its day; without one there is no proposal and the day is the app's.
 */
export function UpdateCard({ a, points, growth, onSaved, ...rest }: { a: Account; points: BalancePoint[]; growth?: Growth; onSaved: (a: Account) => void } & Pick<FormProps, 'wait' | 'onField'>) {
  const app = useApp();
  const [row, setRow] = useState<BalancePoint | null>(null);
  const w = words(a);
  const current = isCurrent(a);
  const edits = canManage(a);
  const rows = points
    .map((p, i) => {
      const prev = points[i - 1];
      return {
        p,
        // The first amount has nothing to compare with, but a fund may already have earned something then.
        unknown: !current && p.ownIn === null && (!!prev || w.kind === 'investment'),
        gain: !prev ? null : current ? p.balance - prev.balance : interest(p.balance, prev.balance, p.ownIn),
      };
    })
    .reverse();
  if (!edits && !rows.length) return null;

  const title = edits ? w.value + ' bijwerken' : 'Geschiedenis';
  const meta = !edits
    ? undefined
    : current
      ? a.balanceDate
        ? 'Laatst bijgewerkt op ' + dateYear(a.balanceDate)
        : 'Nog niet bijgewerkt'
      : 'Wat meer is dan wat ' + w.didPut + ', telt als ' + (w.kind === 'investment' ? 'winst' : 'rente');
  const list = rows.length > 0 && (
    <ul className="rkd-upd-list">
      {rows.map(({ p, unknown, gain }) => {
        const cells = (
          <>
            <span className="rkd-upd-date">{dateShort(p.date) + ' ' + p.date.slice(0, 4)}</span>
            <span className="mono rkd-upd-amount">{eur(p.balance)}</span>
            {gain === null ? (
              <span className="rkd-upd-diff muted">{unknown ? w.unknown : 'begin'}</span>
            ) : (
              <span className={'mono rkd-upd-diff' + (signed(gain) || ' muted')}>
                {eur(gain, true)}
                {!current && <span className="visually-hidden"> {w.growth.toLowerCase()}</span>}
              </span>
            )}
          </>
        );
        return (
          <li key={p.date}>
            {edits && !current ? (
              <button type="button" className="rkd-upd-row" aria-haspopup="dialog" onClick={() => setRow(p)}>
                {cells}
              </button>
            ) : (
              <div className="rkd-upd-row">{cells}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
  const saved = (x: Account) => {
    setRow(null);
    onSaved(x);
  };
  const form = { a, points, transfers: growth?.transfers ?? [], today: growth?.today ?? app.today, onSaved: saved, ...rest };
  return (
    <section className="card rkd-card anim-in" style={delay(80)} id="bijwerken" aria-labelledby="rkd-h-upd">
      <div className="rkd-card-head">
        <span className="rkd-card-titles">
          <h2 className="rkd-card-title" id="rkd-h-upd">
            {title}
          </h2>
          {meta && <span className="rkd-card-meta">{meta}</span>}
        </span>
      </div>
      {edits && <BalanceForm {...form} />}
      {edits && list ? (
        <div className="rkd-sub">
          <h3 className="label rkd-sub-label">Geschiedenis</h3>
          {!current && (
            <p className="rkd-help">
              {rows.some((r) => r.unknown)
                ? 'Tik op een rij met “' + w.unknown + '” en vul in wat ' + w.didPut + '.'
                : 'Tik op een rij om ze te verbeteren.'}
            </p>
          )}
          {list}
        </div>
      ) : (
        list
      )}
      {row && (
        <Sheet onClose={() => setRow(null)} labelledBy="rkd-row-title" className="rk-sheet" backdropClassName="rk-backdrop">
          <SheetHeader id="rkd-row-title" title={w.value + ' van ' + dateYear(row.date)} onClose={() => setRow(null)} />
          <BalanceForm key={row.date} {...form} row={row} onCancel={() => setRow(null)} />
        </Sheet>
      )}
    </section>
  );
}

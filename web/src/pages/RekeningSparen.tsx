// Rekening, savings and investments kept by hand (2.0): the card "Rente" or "Groei" (value against your own money, over a period) and
// "Saldo bijwerken", whose form asks how much of the new balance you put in yourself and says what is left as interest before you save.
// A row of the history opens the same form. A manual current account uses the form too, without the question about your own money.
// Design: design/project/sparen-en-beleggen/Telefoon-Spaarrekening; spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 1 and 2.
import { useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { BalanceLine } from '../components/BalanceLine';
import { Sheet } from '../components/Sheet';
import { AsyncButton, delay, ErrorState, FormError, OfflineHint, SheetActions, SheetHeader, Skel } from '../components/ui';
import { canManage, grows, isCurrent, isShared } from '../lib/accounts';
import { api, errorMessage } from '../lib/api';
import { amountTicks, plotPercent, plotRange } from '../lib/balanceChart';
import { dateShort, dateYear, dayMonth, eur, eur0, parseMoney } from '../lib/format';
import type { Account, BalancePoint, DayTransfers, Growth, GrowthPeriod } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { gainLine, interest, percentText, PERIODS, proposal } from '../lib/wealth';
import { SegmentedControl } from '../ui';

/** What the page calls things: you save on a savings account and put in on an investment, alone or together. */
function words(a: Account) {
  const fund = a.type === 'investment';
  const who = isShared(a) ? 'Samen' : 'Zelf';
  return {
    kind: fund ? ('investment' as const) : ('savings' as const),
    value: fund ? 'Waarde' : 'Saldo',
    growth: fund ? 'Groei' : 'Rente',
    /** Your own money in the account, and as a verb: "wat je zelf spaarde". */
    own: who + (fund ? ' ingelegd' : ' gespaard'),
    did: fund ? 'je zelf inlegde' : isShared(a) ? 'jullie samen spaarden' : 'je zelf spaarde',
    /** Your own money since the update before, and as a verb. */
    put: who + (fund ? ' ingelegd' : ' gestort'),
    didPut: fund ? 'je zelf inlegde' : isShared(a) ? 'jullie samen stortten' : 'je zelf stortte',
  };
}

// ---------- Rente / Groei ----------

/** The growth of an account over the chosen period, one year to begin with; no request for an account that has none. */
export function useGrowth(a: Account | undefined) {
  const { dataVersion } = useApp();
  const [period, setPeriod] = useState<GrowthPeriod>('1y');
  const id = a && grows(a) ? a.id : 0;
  // The IBAN is in the deps: a newly saved one recognises other transfers.
  const state: AsyncState<Growth | undefined> = useAsync((signal) => (id ? api.growth(id, period, signal) : Promise.resolve(undefined)), [id, a?.iban, period, dataVersion]);
  return { ...state, period, setPeriod };
}

const signed = (cents: number) => (cents > 0 ? ' pos' : cents < 0 ? ' neg' : '');

/** Value against own money, one point a week. The figures it rests on are its text alternative. */
function GrowthChart({ a, g }: { a: Account; g: Growth }) {
  const w = words(a);
  const value = g.points.map((p) => ({ date: p.date, balance: p.value }));
  const own = g.points.map((p) => ({ date: p.date, balance: p.own }));
  const ends = [g.points[0], g.points[g.points.length - 1]];
  const [lo, hi] = plotRange([...value, ...own].map((p) => p.balance));
  const top = (cents: number) => ((hi - cents) / (hi - lo)) * 100 + '%';
  return (
    <>
      <div className="rkg-plot">
        <div
          className="rkg-plot-in"
          role="img"
          aria-label={w.value + ' tegenover wat ' + w.did + '. ' + ends.map((p) => dateYear(p.date) + ': ' + eur(p.value) + ', waarvan ' + eur(p.own) + ' ' + w.own.toLowerCase() + '.').join(' ')}
        >
          {amountTicks(lo, hi).map((c) => (
            <span className="rkg-tick" style={{ top: top(c) }} key={c}>
              <span>{eur0(c)}</span>
            </span>
          ))}
          <BalanceLine points={value} compare={own} start={ends[0].date} end={ends[1].date} buffer={null} />
          <span className="rkg-dot" style={{ left: plotPercent(1) + '%', top: top(ends[1].value) }} />
        </div>
        <div className="rkg-axis" aria-hidden="true">
          {ends.map((p) => (
            <span key={p.date}>{dateShort(p.date) + ' ' + p.date.slice(0, 4)}</span>
          ))}
        </div>
      </div>
      <div className="legend rkd-legend">
        <span>
          <i className="rkg-key-line" />
          {w.value}
        </span>
        <span>
          <i className="rkd-key-dash" />
          {w.own}
        </span>
        <span>
          <i className="rkg-key-gap" />
          {w.growth}
        </span>
      </div>
    </>
  );
}

export function GrowthCard({ a, growth }: { a: Account; growth: ReturnType<typeof useGrowth> }) {
  const w = words(a);
  const g = growth.data;
  let figure;
  let body;
  if (growth.error) body = <ErrorState message={growth.error} onRetry={growth.reload} />;
  else if (!g) body = <Skel w="100%" h={150} />;
  else if (!g.from) {
    const it = w.kind === 'investment' ? 'de waarde' : 'het saldo';
    body = (
      <div className="rkd-empty">
        <p>{'Nog geen ' + w.value.toLowerCase() + '. Vul ' + it + ' in bij ' + w.value + ' bijwerken.'}</p>
      </div>
    );
  } else {
    const put = g.points[g.points.length - 1].own - g.points[0].own;
    // The period of the figures on screen, which stay until those of a newly chosen one are in.
    const over = { '6m': 'in 6 maanden', '1y': 'in 1 jaar', all: 'sinds ' + dateYear(g.from) }[g.period];
    figure = (
      <>
        <span className={'mono rkg-big' + signed(g.growth)}>{eur(g.growth, true)}</span>
        <small>{over + (g.growth < 0 ? ', minder dan wat ' : ', boven op wat ') + w.did}</small>
        {/* Growth lands on the day you typed the balance. */}
        {a.balanceDate && <small>Laatst bijgewerkt op {dateYear(a.balanceDate)}</small>}
      </>
    );
    body = (
      <>
        {g.points.length > 1 ? (
          <GrowthChart a={a} g={g} />
        ) : (
          <div className="rkd-empty">
            <p>Na je volgende update zie je hier het verloop.</p>
          </div>
        )}
        <div className="rkd-stats rkg-stats">
          <span className="rkd-stat">
            <span className="rkd-stat-label">{w.own}</span>
            <span className="mono rkd-stat-value">{eur(put, true)}</span>
          </span>
          <span className="rkd-stat">
            <span className="rkd-stat-label">{w.growth}</span>
            <span className="mono rkd-stat-value">{eur(g.growth, true)}</span>
          </span>
        </div>
        {g.percentTenths !== null && <p className="rkd-help">{'Sinds het begin: ' + eur(g.total, true) + ' · ' + percentText(g.percentTenths)}</p>}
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

interface FormProps {
  a: Account;
  points: BalancePoint[];
  transfers: DayTransfers[];
  /** The tapped row of the history: the form starts from it and its date is fixed. */
  row?: BalancePoint;
  onSaved: (a: Account) => void;
  onCancel?: () => void;
}

function BalanceForm({ a, points, transfers, row, onSaved, onCancel }: FormProps) {
  const { today, online, toast } = useApp();
  const w = words(a);
  const id = row ? 'rkd-row' : 'rkd-upd';
  const [amount, setAmount] = useState(row ? typed(row.balance) : '');
  const [date, setDate] = useState(row?.date ?? today);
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
  // Own money you saved before is not lowered to what Saldo recognises: the rest would turn into interest.
  const filled = stored === null ? recognised : Math.max(stored, recognised ?? stored);
  const ownText = own ?? (filled === null ? '' : typed(filled));
  const ownIn = ownText.trim() ? parseMoney(ownText) : null;
  const balance = parseMoney(amount);
  const gain = interest(balance, previous?.balance ?? 0, ownIn);

  const day = (d: string) => (d.slice(0, 4) === today.slice(0, 4) ? dayMonth(d) : dateYear(d));
  let line = '';
  if (!isNaN(balance)) {
    if (gain === null) line = 'Zo blijft de ' + w.growth.toLowerCase() + ' onbekend: alles telt als ' + w.put.toLowerCase() + '.';
    else if (!isNaN(gain)) line = gainLine(gain, w.kind);
  }
  const help =
    (first ? 'Alles wat je tot en met die dag inlegde. ' : '') +
    (recognised !== null && recognised !== ownIn ? 'Saldo herkende ' + eur(recognised) + ' aan overschrijvingen. ' : '') +
    'Zet een min voor een opname. Weet je het niet, laat het dan leeg.';

  const fail = (e: typeof err) => {
    setErr(e);
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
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
        setDate(today);
        setOwn(null);
        toast(w.value + ' bijgewerkt · ' + eur(balance));
        onSaved(x);
      },
      (x) => {
        const message = errorMessage(x);
        fail(asksOwn && message.startsWith(OWN_NEEDED) ? { own: message } : { save: message });
      },
    );
  };

  const errLine = (key: 'amount' | 'date' | 'own') =>
    err[key] && (
      <span className="rk-err" id={id + '-' + key + '-err'}>
        {err[key]}
      </span>
    );
  return (
    <>
      <div className={'rkd-upd-form' + (row ? ' rkd-upd-form--row' : '') + (isCurrent(a) ? '' : ' rkd-upd-form--own')} ref={formRef}>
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
              onChange={(e) => setDate(e.target.value)}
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
        {!onCancel && (
          <AsyncButton className="btn btn--primary rkd-upd-save" disabled={!online} onClick={save}>
            Opslaan
          </AsyncButton>
        )}
      </div>
      {err.save && <FormError>{err.save}</FormError>}
      {onCancel && (
        <SheetActions>
          <button type="button" className="rk-btn rk-btn--ghost" onClick={onCancel}>
            Annuleren
          </button>
          <AsyncButton className="rk-btn rk-btn--primary" disabled={!online} onClick={save}>
            Opslaan
          </AsyncButton>
        </SheetActions>
      )}
      <OfflineHint action="Bijwerken" />
    </>
  );
}

/** "Saldo bijwerken" with the history below it; for who may not change the balance the history alone, without a button. */
export function UpdateCard({ a, points, transfers, onSaved }: { a: Account; points: BalancePoint[]; transfers: DayTransfers[]; onSaved: (a: Account) => void }) {
  const [row, setRow] = useState<BalancePoint | null>(null);
  const w = words(a);
  const current = isCurrent(a);
  const edits = canManage(a);
  const unknown = w.growth.toLowerCase() + ' onbekend';
  const rows = points
    .map((p, i) => {
      const prev = points[i - 1];
      return { p, first: !prev, gain: !prev ? null : current ? p.balance - prev.balance : interest(p.balance, prev.balance, p.ownIn) };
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
      {rows.map(({ p, first, gain }) => {
        const cells = (
          <>
            <span className="rkd-upd-date">{dateYear(p.date)}</span>
            <span className="mono rkd-upd-amount">{eur(p.balance)}</span>
            {gain === null ? (
              <span className="rkd-upd-diff muted">{first ? 'begin' : unknown}</span>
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
      {edits && <BalanceForm a={a} points={points} transfers={transfers} onSaved={saved} />}
      {edits && list ? (
        <div className="rkd-sub">
          <h3 className="label rkd-sub-label">Geschiedenis</h3>
          {!current && (
            <p className="rkd-help">
              {rows.some((r) => !r.first && r.gain === null)
                ? 'Tik op een rij met “' + unknown + '” en vul in wat ' + w.didPut + '.'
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
          <BalanceForm key={row.date} a={a} points={points} transfers={transfers} row={row} onSaved={saved} onCancel={() => setRow(null)} />
        </Sheet>
      )}
    </section>
  );
}

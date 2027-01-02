// Instellingen → Saxo (2.0): the viewer's own app at the broker Saxo, whose key and secret are typed here once and never come back, signing in,
// and how the link stands; and the page Saxo sends you back to. Saldo only reads there.
// Spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 9; contract: docs/api.md, "Saxo".
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon, type IconName } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { delay, ErrorState, FormError, InlineNotice, SheetActions, SheetHeader, SkelList, useTitle } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { momentLabel } from '../lib/format';
import type { SaxoLink } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { Mark, Wizard } from './Bankkoppelingen';
import { RedirectUrl, Steps, type Step } from './InstellingenParts';
import { NOTHING_LOST, SaxoSignIn, SIGN_IN_AGAIN, Skipped, useFetching } from './SaxoParts';

/** How the link stands, for the list of Instellingen and on the card. */
export const saxoStatus = ({ state }: SaxoLink) =>
  state === null ? 'Nog niet ingesteld' : state === 'new' ? 'Nog niet aangemeld' : state === 'on' ? 'Aangemeld' : 'Meld je opnieuw aan';

type Field = 'key' | 'secret';

function KeyForm({ link, onSaved, onCancel }: { link: SaxoLink; onSaved: (l: SaxoLink) => void; onCancel: () => void }) {
  const replacing = link.state !== null;
  const [error, setError] = useState<{ at: Field; text: string } | null>(null);
  const [busy, run] = useMutationGuard();
  // What is typed stands in the fields alone and goes with them: never in a state or an attribute of the page.
  const key = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const fail = (at: Field, text: string) => {
      setError({ at, text });
      (at === 'key' ? key : secret).current?.focus();
    };
    const k = key.current!.value.trim();
    const s = secret.current!.value.trim();
    if (!k) return fail('key', 'Plak eerst de App Key van je Live-app.');
    if (!s) return fail('secret', 'Plak ook het App Secret van je Live-app.');
    void run(() => {
      setError(null);
      return api.saveSaxo(k, s).then(onSaved, (x) => fail('key', errorMessage(x)));
    });
  };

  // `one-time-code`: see Koersen.
  const field = (at: Field, ref: RefObject<HTMLInputElement | null>) => (
    <input
      ref={ref}
      className="input"
      type="password"
      id={'in-saxo-' + at}
      autoComplete="one-time-code"
      autoCapitalize="off"
      spellCheck={false}
      aria-invalid={error?.at === at || undefined}
      aria-describedby={error?.at === at ? 'in-saxo-err' : undefined}
    />
  );
  const request: Step = {
    title: 'Vraag een app aan bij Saxo',
    text: 'Maak eerst een app in de testomgeving van Saxo. Vraag daarna de Live-app aan, voor je echte rekening. Kies Code als soort aanmelding (grant type) en zet handelen (trading) uit: dan kan de app alleen lezen.',
    extra: (
      <a className="in-btn in-btn--ghost in-step-btn" href="https://www.developer.saxo/openapi/appmanagement" target="_blank" rel="noopener noreferrer">
        <Icon name="external" size={16} stroke={2.2} />
        Saxo openen
      </a>
    ),
  };
  return (
    <form className="in-form" onSubmit={submit} noValidate>
      <Steps
        list={[
          ...(replacing ? [] : [request]),
          { title: 'Zet dit terugkeeradres in je app', text: 'Bij Saxo heet het redirect URL. Na het aanmelden stuurt Saxo je naar dit adres terug.', extra: <RedirectUrl of="saxo" url={link.redirectUrl} /> },
          { title: <label htmlFor="in-saxo-key">Plak de App Key</label>, text: 'Van je Live-app, niet van je testapp.', extra: field('key', key) },
          { title: <label htmlFor="in-saxo-secret">Plak het App Secret</label>, text: 'Ook van je Live-app. Saldo bewaart ze allebei versleuteld.', extra: field('secret', secret) },
        ]}
      />
      {error && <FormError id="in-saxo-err">{error.text}</FormError>}
      <div className="in-actions">
        {replacing && (
          <button type="button" className="in-btn in-btn--ghost" disabled={busy} onClick={onCancel}>
            Annuleren
          </button>
        )}
        <button type="submit" className="in-btn in-btn--primary" disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Testen bij Saxo…' : 'Opslaan en testen'}
        </button>
      </div>
      {busy && (
        <p className="in-help" role="status">
          Dit kan een halve minuut duren.
        </p>
      )}
    </form>
  );
}

function UnlinkSheet({ account, onDone, onClose }: { account: boolean; onDone: () => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Sheet onClose={close} labelledBy="in-sh-t" className="in-sheet">
      <SheetHeader id="in-sh-t" title="Saxo ontkoppelen?" onClose={close} busy={busy} />
      <p className="in-text">
        Saldo wist je App Key, je App Secret en je aanmelding bij Saxo.{account && ' Je rekening blijft, met al haar aankopen en verkopen. Nieuwe typ je vanaf dan zelf in.'}
      </p>
      {error && <FormError>{error}</FormError>}
      <SheetActions>
        <button type="button" className="in-btn in-btn--ghost" disabled={busy} onClick={close}>
          Annuleren
        </button>
        <button type="button" className="in-btn in-btn--danger" disabled={busy} aria-busy={busy || undefined} onClick={() => void run(() => api.removeSaxo().then(onDone, (x) => setError(errorMessage(x))))}>
          {busy ? 'Ontkoppelen…' : 'Ontkoppelen'}
        </button>
      </SheetActions>
    </Sheet>
  );
}

/** What there is to say about a link that is there, and to do. */
function Status({ link }: { link: SaxoLink }) {
  const { today } = useApp();
  const { state, accountId, lastFetch, fetching, fetchError, skipped } = link;
  return (
    <>
      {state === 'on' ? (
        <>
          <p className="in-text" role="status">
            {fetching
              ? 'Saldo haalt nu je aankopen en verkopen op. De eerste keer kan dat enkele minuten duren.'
              : lastFetch
                ? 'Laatst opgehaald: ' + momentLabel(lastFetch, today)
                : 'Er is nog niets opgehaald. Saldo probeert het later vanzelf.'}
          </p>
          {fetchError && <p className="in-text">Saxo was niet bereikbaar. Saldo probeert het later vanzelf opnieuw.</p>}
          {!fetching && !fetchError && <p className="in-text">Saldo kijkt elke nacht na 4 uur wat je kocht en verkocht.</p>}
        </>
      ) : (
        <>
          {state === 'ended' ? (
            <p className="in-text">
              <strong>{SIGN_IN_AGAIN}</strong>
              <span className="in-koers-next">{NOTHING_LOST}</span>
            </p>
          ) : (
            <p className="in-text">Je App Key en App Secret zijn opgeslagen. Meld je nu aan bij Saxo, dan haalt Saldo je aankopen en verkopen op.</p>
          )}
          <p className="in-text">Saxo vraagt je wachtwoord op zijn eigen pagina. Saldo ziet het nooit.</p>
          {link.redirectUrl ? <SaxoSignIn className="in-btn in-btn--primary saxo-btn" /> : <RedirectUrl of="saxo" url={null} />}
        </>
      )}
      {skipped.length > 0 && (
        <div className="in-text">
          <strong>Niet overgenomen</strong>
          <Skipped list={skipped} />
        </div>
      )}
      {accountId !== null && (
        <Link className="in-btn in-btn--ghost saxo-btn" to={'/rekeningen/' + accountId}>
          Naar de rekening
        </Link>
      )}
    </>
  );
}

export function SaxoSection({ link }: { link: AsyncState<SaxoLink> }) {
  const { toast } = useApp();
  const [replacing, setReplacing] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useFetching(link);
  const data = link.data;
  const view = data && (data.state === null ? 'new' : replacing ? 'replace' : 'status');

  // The card changes under the button that was pressed: the focus goes to its title.
  const before = useRef(view);
  useEffect(() => {
    if (before.current && before.current !== view) title.current?.focus();
    before.current = view;
  }, [view]);

  if (!data) return link.error ? <ErrorState message={link.error} onRetry={link.reload} /> : <SkelList rows={2} label="Saxo laden" />;

  const changed = (l: SaxoLink, said: string) => {
    link.setData(l);
    // An answer still on its way is of before the change.
    link.reload();
    setReplacing(false);
    setUnlinking(false);
    toast(said);
  };
  return (
    <>
      <section className="in-card anim-in" style={delay(60)} aria-labelledby="in-saxo-t">
        <span className="in-card-text">
          <h3 className="in-card-title" id="in-saxo-t" tabIndex={-1} ref={title}>
            Koppeling met Saxo
          </h3>
          <span className={'chip in-status chip--' + (data.state === 'on' ? 'ok' : 'warn')}>{saxoStatus(data)}</span>
        </span>
        {view === 'new' && <p className="in-text">Je aankopen en verkopen bij Saxo komen vanzelf in Saldo. Daarvoor vraag je één keer een eigen, gratis app aan bij Saxo.</p>}
        {view === 'replace' && <p className="in-text">Daarna meld je je opnieuw aan bij Saxo. Je rekening en je aankopen blijven.</p>}
        {view === 'status' ? (
          <>
            <Status link={data} />
            <div className="in-actions in-actions--stack">
              <button
                type="button"
                className="in-btn in-btn--danger-line"
                aria-haspopup="dialog"
                onClick={(e) => {
                  // Safari gives a tapped button no focus, and the sheet gives back what it found.
                  e.currentTarget.focus();
                  setUnlinking(true);
                }}
              >
                Ontkoppelen
              </button>
              {data.redirectUrl && (
                <button type="button" className="in-btn in-btn--ghost" onClick={() => setReplacing(true)}>
                  Sleutel vervangen
                </button>
              )}
            </div>
          </>
        ) : data.redirectUrl ? (
          <KeyForm key={view} link={data} onSaved={(l) => changed(l, replacing ? 'Sleutel vervangen' : 'Sleutel opgeslagen')} onCancel={() => setReplacing(false)} />
        ) : (
          // Saxo refuses every key without the address to return to.
          <RedirectUrl of="saxo" url={null} />
        )}
      </section>
      <div className="in-notes">
        <InlineNotice icon="lock">Saldo kan alleen lezen en nooit iets kopen of verkopen.</InlineNotice>
      </div>
      {unlinking && (
        <UnlinkSheet
          account={data.accountId !== null}
          onDone={() => changed({ ...data, state: null, sessionUntil: null, fetching: false, fetchError: null }, 'Saxo is ontkoppeld')}
          onClose={() => setUnlinking(false)}
        />
      )}
    </>
  );
}

// ---------- Back from Saxo ----------

type View = 'busy' | 'fetching' | 'refused' | 'stopped' | 'missing' | 'failed' | 'empty' | 'again';

const ENDS: Record<Exclude<View, 'busy' | 'fetching' | 'refused'>, { icon: IconName; tone?: 'warn' | 'muted'; title: string; text: string }> = {
  stopped: { icon: 'close', tone: 'muted', title: 'Aanmelden gestopt', text: 'Het aanmelden bij Saxo is gestopt. Er is niets veranderd.' },
  missing: {
    icon: 'info',
    tone: 'muted',
    title: 'Deze aanmelding is verlopen of al gebruikt.',
    text: 'Was je al aangemeld, dan blijft dat zo. Kijk het na bij Saxo in Instellingen, of begin daar opnieuw.',
  },
  failed: { icon: 'clock', tone: 'warn', title: 'Aangemeld, ophalen lukt nog niet', text: 'Saldo kreeg je aankopen en verkopen nog niet van Saxo. Saldo probeert het vanzelf opnieuw.' },
  empty: { icon: 'check', title: 'Aangemeld, nog geen aankopen', text: 'Saldo vond bij Saxo nog niets om bij te houden. Wat je er koopt, komt later vanzelf binnen.' },
  again: { icon: 'warning', tone: 'warn', title: SIGN_IN_AGAIN, text: 'De aanmelding lukte, maar Saxo beëindigde ze meteen. Begin opnieuw bij Saxo in Instellingen.' },
};

/**
 * /instellingen/saxo/terug?code=…&state=…: where Saxo sends the browser back. As BankTerug: reads the answer once, takes it out of the address
 * at once and posts it exactly once; the code and the state are never shown or logged. Then it waits for the purchases, and opens their account.
 */
export function SaxoTerug() {
  useTitle('Aanmelden bij Saxo');
  const navigate = useNavigate();
  const { refreshShell } = useApp();
  const [params] = useSearchParams();
  // As the first render saw the address, without keeping what is in it. `error` is how Saxo says that signing in was stopped.
  const [answer] = useState<'stopped' | 'code' | 'missing'>(() => (params.has('error') ? 'stopped' : params.get('code') && params.get('state') ? 'code' : 'missing'));
  const [refusal, setRefusal] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const link = useAsync<SaxoLink | undefined>((signal) => (signedIn ? api.saxo(signal) : Promise.resolve(undefined)), [signedIn]);
  useFetching(link);
  const sent = useRef(false);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // React's StrictMode runs this effect twice; the code works once, so it is posted once.
    if (sent.current) return;
    sent.current = true;
    const [code, state] = [params.get('code') ?? '', params.get('state') ?? ''];
    if (params.toString()) navigate('/instellingen/saxo/terug', { replace: true });
    // Stopped: without a code, only to spend the state. Whatever comes back, nothing changed.
    if (answer === 'stopped') return void api.saxoCallback('', state).catch(() => undefined);
    if (answer === 'missing') return;
    api.saxoCallback(code, state).then(
      (l) => {
        link.setData(l);
        setSignedIn(true);
      },
      (e) => setRefusal(errorMessage(e)),
    );
    // Runs once on purpose: `answer` is fixed and `params` changes when the address is cleaned.
  }, []);

  const over = signedIn && link.data && !link.data.fetching ? link.data : undefined;
  const account = over && !over.fetchError ? over.accountId : null;
  useEffect(() => {
    if (!over) return;
    refreshShell();
    if (account !== null) navigate('/rekeningen/' + account, { replace: true });
  }, [!!over, account, navigate, refreshShell]);

  let view: View = 'busy';
  if (answer !== 'code') view = answer;
  else if (refusal !== null) view = 'refused';
  else if (over && account === null) view = over.state !== 'on' ? 'again' : over.fetchError || !over.lastFetch ? 'failed' : 'empty';
  else if (signedIn) view = 'fetching';

  // What replaces the waiting screen is read out: its heading takes the focus.
  const first = useRef(view);
  useEffect(() => {
    if (view !== first.current) body.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [view]);

  const waiting = view === 'busy' || view === 'fetching';
  const end = waiting || view === 'refused' ? undefined : ENDS[view as keyof typeof ENDS];
  return (
    <Wizard kicker="Saxo" close={false}>
      <div className="bk-body anim-in" ref={body}>
        {waiting ? (
          <div className="bk-redirect">
            <span className="bk-ring" aria-hidden="true">
              <span className="bk-tile bk-tile--lg">
                <Icon name="chart" size={28} />
              </span>
            </span>
            <h1 className="bk-h1" tabIndex={-1}>
              {signedIn ? 'Je bent aangemeld' : 'Saldo rondt je aanmelding af'}
            </h1>
            <p className="bk-lead">
              {signedIn
                ? 'Saldo haalt nu je aankopen en verkopen op. De eerste keer kan dat enkele minuten duren. Je mag deze pagina verlaten: het ophalen gaat door.'
                : 'Dat duurt maar even.'}
            </p>
          </div>
        ) : (
          <>
            <Mark tone={end ? end.tone : 'warn'} icon={end?.icon ?? 'warning'} />
            <h1 className="bk-h1" tabIndex={-1}>
              {end?.title ?? 'Aanmelden lukt niet'}
            </h1>
            <p className="bk-lead" role={end ? undefined : 'alert'}>
              {end?.text ?? refusal}
            </p>
          </>
        )}
      </div>
      {view !== 'busy' && (
        <div className="bk-foot">
          <Link className="bk-btn bk-btn--primary" to={waiting ? '/' : '/instellingen/saxo'}>
            {waiting ? 'Naar Start' : 'Naar Saxo in Instellingen'}
          </Link>
        </div>
      )}
    </Wizard>
  );
}

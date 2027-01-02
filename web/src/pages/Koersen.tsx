// Instellingen → Koersen (2.0): the viewer's own key for the closing prices of ETFs and shares, how to get a free one, and how the last
// night went. The key is typed here once and never comes back. Spec: docs/superpowers/specs/2026-12-25-sparen-en-beleggen-design.md, 4.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { delay, ErrorState, FormError, InlineNotice, SheetActions, SheetHeader, SkelList } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { dateShort } from '../lib/format';
import type { PriceKey } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { PRICES_PRIVACY } from '../lib/wealth';
import { Steps } from './InstellingenParts';

/** The way to this section, for a form that needs the key. */
export function KoersenLink() {
  return (
    <Link className="btn btn--secondary" to="/instellingen/koersen">
      Naar Koersen in Instellingen
    </Link>
  );
}

function KeyForm({ replacing, onSaved, onCancel }: { replacing: boolean; onSaved: (k: PriceKey) => void; onCancel: () => void }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const input = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const fail = (message: string) => {
      setError(message);
      input.current?.focus();
    };
    if (!key.trim()) return fail('Plak eerst je sleutel.');
    void run(() => api.savePriceKey(key.trim()).then(onSaved, (x) => fail(errorMessage(x))));
  };

  // `one-time-code`: a browser takes no such field for a password of Saldo, to fill in or to keep; `off` it ignores on a password field.
  const field = (
    <input
      ref={input}
      className="input"
      type="password"
      id="in-koers-key"
      autoComplete="one-time-code"
      autoCapitalize="off"
      spellCheck={false}
      value={key}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? 'in-koers-err' : undefined}
      onChange={(e) => setKey(e.target.value)}
    />
  );
  const tested = 'Saldo test hem eerst en bewaart hem versleuteld.';
  return (
    <form className="in-form" onSubmit={submit} noValidate>
      {replacing ? (
        <div className="in-field">
          <label className="in-label" htmlFor="in-koers-key">
            Plak je nieuwe sleutel
          </label>
          {field}
          <span className="in-help">{tested}</span>
        </div>
      ) : (
        <Steps
          list={[
            {
              title: 'Maak een gratis account bij EODHD',
              text: "Met een gratis sleutel volg je tot 18 ETF's of aandelen.",
              extra: (
                <a className="in-btn in-btn--ghost in-step-btn" href="https://eodhd.com/register" target="_blank" rel="noopener noreferrer">
                  <Icon name="external" size={16} stroke={2.2} />
                  EODHD openen
                </a>
              ),
            },
            { title: 'Kopieer je sleutel', text: 'Je vindt hem op je dashboard bij EODHD. Daar heet hij API token.' },
            { title: <label htmlFor="in-koers-key">Plak je sleutel</label>, text: tested, extra: field },
          ]}
        />
      )}
      {error && <FormError id="in-koers-err">{error}</FormError>}
      <div className="in-actions">
        {replacing && (
          <button type="button" className="in-btn in-btn--ghost" disabled={busy} onClick={onCancel}>
            Annuleren
          </button>
        )}
        <button type="submit" className="in-btn in-btn--primary" disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Testen…' : 'Opslaan en testen'}
        </button>
      </div>
    </form>
  );
}

/** How the last night went, and what follows from it. */
function lastNight(k: PriceKey): [line: string, next?: string] | null {
  if (k.outcome === 'ok') return ['Koersen opgehaald' + (k.day ? ' op ' + dateShort(k.day) : '')];
  if (k.outcome === 'key') return ['De koersdienst weigert je sleutel', 'Vervang hem om weer koersen te krijgen.'];
  if (k.outcome === 'limit') return ['Daglimiet bereikt', 'Saldo haalt de rest de volgende nacht op.'];
  if (k.outcome === 'offline') return ['De koersdienst was niet bereikbaar. Saldo probeert het later opnieuw.'];
  return null;
}

function RemoveSheet({ onRemoved, onClose }: { onRemoved: () => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Sheet onClose={close} labelledBy="in-sh-t" className="in-sheet">
      <SheetHeader id="in-sh-t" title="Sleutel verwijderen?" onClose={close} busy={busy} />
      <p className="in-text">Saldo haalt dan geen nieuwe koersen meer op. De koersen die er al zijn, blijven.</p>
      {error && <FormError>{error}</FormError>}
      <SheetActions>
        <button type="button" className="in-btn in-btn--ghost" onClick={close}>
          Annuleren
        </button>
        <button type="button" className="in-btn in-btn--danger" disabled={busy} onClick={() => void run(() => api.removePriceKey().then(onRemoved, (x) => setError(errorMessage(x))))}>
          Verwijderen
        </button>
      </SheetActions>
    </Sheet>
  );
}

export function Koersen({ prices }: { prices: AsyncState<PriceKey> }) {
  const { toast } = useApp();
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const data = prices.data;
  const view = data && (!data.configured ? 'new' : replacing ? 'replace' : 'status');

  // The card changes under the button that was pressed: the focus goes to its title.
  const before = useRef(view);
  useEffect(() => {
    if (before.current && before.current !== view) title.current?.focus();
    before.current = view;
  }, [view]);

  if (!data) return prices.error ? <ErrorState message={prices.error} onRetry={prices.reload} /> : <SkelList rows={2} label="Koersen laden" />;

  const saved = (k: PriceKey) => {
    prices.setData(k);
    setReplacing(false);
    toast(replacing ? 'Sleutel vervangen' : 'Sleutel opgeslagen');
  };
  const removed = () => {
    prices.setData({ configured: false, outcome: null, day: null });
    setRemoving(false);
    toast('Sleutel verwijderd');
  };
  const refused = data.outcome === 'key';
  const night = lastNight(data);
  return (
    <>
      <section className="in-card anim-in" style={delay(60)} aria-labelledby="in-koers-t">
        <span className="in-card-text">
          <h3 className="in-card-title" id="in-koers-t" tabIndex={-1} ref={title}>
            Sleutel voor koersen
          </h3>
          <span className={'chip in-status chip--' + (data.configured && !refused ? 'ok' : 'warn')}>{!data.configured ? 'Nog niet ingesteld' : refused ? 'Geweigerd' : 'Ingesteld'}</span>
        </span>
        {view === 'new' && (
          <p className="in-text">
            Saldo haalt elke nacht de slotkoersen van je ETF's en aandelen op bij de koersdienst EODHD. Daarvoor heb je een eigen sleutel nodig. Met een gratis sleutel mag Saldo 20 keer per dag iets
            opvragen.
          </p>
        )}
        {view === 'status' ? (
          <>
            {!refused && <p className="in-text">Je sleutel is opgeslagen. Saldo haalt de koersen elke nacht na 4 uur op.</p>}
            {night && (
              <p className="in-text">
                <strong>{night[0]}</strong>
                {night[1] && <span className="in-koers-next">{night[1]}</span>}
              </p>
            )}
            <div className="in-actions in-actions--stack">
              <button type="button" className="in-btn in-btn--danger-line" aria-haspopup="dialog" onClick={() => setRemoving(true)}>
                Sleutel verwijderen
              </button>
              <button type="button" className="in-btn in-btn--ghost" onClick={() => setReplacing(true)}>
                Sleutel vervangen
              </button>
            </div>
          </>
        ) : (
          <KeyForm key={view} replacing={replacing} onSaved={saved} onCancel={() => setReplacing(false)} />
        )}
      </section>
      <div className="in-notes">
        <InlineNotice icon="lock">{PRICES_PRIVACY}</InlineNotice>
        <InlineNotice icon="people" title="Elke gebruiker gebruikt een eigen sleutel.">
          De koersdienst laat niet toe dat je een sleutel deelt. Wie Saldo mee gebruikt, vult een eigen sleutel in bij de eigen login.
        </InlineNotice>
      </div>
      {removing && <RemoveSheet onRemoved={removed} onClose={() => setRemoving(false)} />}
    </>
  );
}

// Saxo (2.0), for the three places that need it (Instellingen → Saxo, the page Saxo sends you back to, the account it feeds): signing in,
// following a fetch, and what was left out. Contract: docs/api.md, "Saxo".
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Sheet } from '../components/Sheet';
import { FormError, SheetActions, SheetHeader } from '../components/ui';
import { api, ApiError, browser, errorMessage } from '../lib/api';
import type { SaxoLink } from '../lib/types';
import type { AsyncState } from '../lib/useAsync';
import './Instellingen.css';

export const SIGN_IN_AGAIN = 'Saxo vraagt om je opnieuw aan te melden';
export const NOTHING_LOST = 'Er is niets verloren. Na het aanmelden haalt Saldo op wat je intussen kocht en verkocht.';

const ASK_MS = 3000;

/** While Saldo fetches at Saxo, asks again every 3 seconds, also after an error in between; `onDone` when the fetch is over. */
export function useFetching({ data, loading, reload }: Pick<AsyncState<SaxoLink | undefined>, 'data' | 'loading' | 'reload'>, onDone?: () => void) {
  const fetching = !!data?.fetching;
  const before = useRef(false);
  useEffect(() => {
    if (before.current && !fetching) onDone?.();
    before.current = fetching;
  }, [fetching, onDone]);
  useEffect(() => {
    if (!fetching || loading) return;
    const timer = window.setTimeout(reload, ASK_MS);
    return () => window.clearTimeout(timer);
  }, [fetching, loading, reload]);
}

/** "Aanmelden bij Saxo": off to Saxo's own page. What was typed on the account is only replaced after a yes. */
export function SaxoSignIn({ className }: { className: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server's text when typed purchases would go; the sheet is open then.
  const [question, setQuestion] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  // Back with the browser's own button: it can bring this page back as it was left, busy.
  useEffect(() => {
    const back = () => setBusy(false);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);

  const signIn = (replaceTyped?: true) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api.saxoLogin(replaceTyped).then(
      // Still busy: the browser takes a moment to leave.
      ({ url }) => browser.go(url),
      (e) => {
        flushSync(() => setBusy(false));
        // Disabled it lost the focus: it takes it back, and so does the sheet when it closes.
        if (!question) button.current?.focus();
        if (e instanceof ApiError && e.code === 'typed_trades') setQuestion(e.message);
        else setError(errorMessage(e));
      },
    );
  };
  const close = () => {
    if (busy) return;
    setQuestion(null);
    setError(null);
  };
  return (
    <>
      {error && !question && <FormError>{error}</FormError>}
      <button ref={button} type="button" className={className} disabled={busy} aria-busy={busy || undefined} onClick={() => signIn()}>
        {busy ? 'Naar Saxo…' : 'Aanmelden bij Saxo'}
      </button>
      {question && (
        <Sheet onClose={close} labelledBy="saxo-typed-t" className="in-sheet">
          <SheetHeader id="saxo-typed-t" title="Je eigen aankopen vervangen?" onClose={close} busy={busy} />
          <p className="in-text">{question}</p>
          <p className="in-text">Wat je zelf intikte, verdwijnt zodra de aankopen van Saxo binnen zijn.</p>
          {error && <FormError>{error}</FormError>}
          <SheetActions>
            <button type="button" className="in-btn in-btn--ghost" disabled={busy} onClick={close}>
              Annuleren
            </button>
            <button type="button" className="in-btn in-btn--danger" disabled={busy} aria-busy={busy || undefined} onClick={() => signIn(true)}>
              {busy ? 'Naar Saxo…' : 'Vervangen en aanmelden'}
            </button>
          </SheetActions>
        </Sheet>
      )}
    </>
  );
}

/** What Saldo left out, by name, and why. */
export function Skipped({ list }: { list: string[] }) {
  return (
    <>
      <p>Saldo neemt alleen aankopen en verkopen over van aandelen, ETF's en fondsen, voor het bedrag in euro dat Saxo boekte. Dit telt niet mee:</p>
      <ul className="saxo-skipped" aria-label="Niet overgenomen">
        {list.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </>
  );
}

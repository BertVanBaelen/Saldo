// Kassabon koppelen (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md, "D"): a till receipt PDF arrives from the share
// sheet of an Android phone (the service worker keeps it, web/sw/sw.js) or from a file picker; the server reads it without storing it and
// lists the booked rows it could belong to; a tap stores the PDF on that row and opens the review (ReceiptSheet).
// The file is held in memory only. URL: `?delen=1` (a PDF was just shared), `?delen=fout` (the share was no usable PDF).
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { ReceiptSheet } from '../components/ReceiptSheet';
import { FormError, InlineNotice, SkelList, useTitle } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { dateFull, eur } from '../lib/format';
import type { ReceiptCandidate, ReceiptMatch, ReceiptView } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import './Kassabon.css';

// Keep in step with web/sw/sw.js (SHARE_CACHE, SHARE_KEY).
const SHARE_CACHE = 'saldo-share';
const SHARE_KEY = '/__share/file';
const SHARE_FAILED = 'Het gedeelde bestand is geen bruikbare PDF. Kies hieronder een andere.';
const SHARE_GONE = 'Het gedeelde bestand is niet meer te vinden. Deel het opnieuw of kies het hieronder.';
const OFFLINE = 'Je bent offline · de kassabon kan weer gelezen worden zodra je verbinding hebt';

/** The PDF the service worker kept from a share, taken out of its cache; `null` when there is none. */
async function takeSharedPdf(): Promise<File | null> {
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(SHARE_CACHE);
  const res = await cache.match(SHARE_KEY);
  if (!res) return null;
  await cache.delete(SHARE_KEY);
  return new File([await res.blob()], decodeURIComponent(res.headers.get('X-File-Name') || 'kassabon.pdf'), { type: 'application/pdf' });
}

export function Kassabon() {
  useTitle('Kassabon koppelen');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { online, dataVersion, refreshShell } = useApp();
  const cats = useAsync((signal) => api.categories(signal), [dataVersion]);
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [match, setMatch] = useState<ReceiptMatch | null>(null);
  const [error, setError] = useState<string | null>(params.get('delen') === 'fout' ? SHARE_FAILED : null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ c: ReceiptCandidate; view: ReceiptView } | null>(null);

  const read = async (f: File) => {
    setFile(f);
    setMatch(null);
    if (!online) return setError(OFFLINE);
    setError(null);
    setBusy(true);
    try {
      setMatch(await api.matchReceipt(f));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // A PDF that was just shared: taken once (the effect runs twice in development).
  const taken = useRef(false);
  useEffect(() => {
    if (params.get('delen') !== '1' || taken.current) return;
    taken.current = true;
    takeSharedPdf().then(
      (f) => (f ? read(f) : setError(SHARE_GONE)),
      () => setError(SHARE_GONE),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = async (c: ReceiptCandidate) => {
    if (!file || lock.current) return;
    if (!online) return setError(OFFLINE);
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      setOpen({ c, view: await api.uploadReceipt(c.transactionId, file) });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const pickFile = () => input.current?.click();

  return (
    <div className="page kb-page">
      <header className="kb-head anim-fade">
        <h1>Kassabon koppelen</h1>
        <span className="kb-help only-desktop">Kies bij welke betaling een kassabon hoort</span>
      </header>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="PDF van een kassabon kiezen"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void read(f);
        }}
      />

      {!file && !busy && (
        <div className="kb-card anim-in">
          <p>Kies de PDF van een kassabon. Dan zoek ik de betaling die erbij hoort.</p>
          <p className="kb-help">Op een Android-telefoon kan je een PDF ook delen: kies Saldo in het deelmenu van je bestanden-app. Saldo moet dan als app geïnstalleerd zijn.</p>
          <button type="button" className="btn btn--primary" onClick={pickFile}>
            PDF kiezen
          </button>
        </div>
      )}
      {busy && !match && <SkelList rows={3} label="Kassabon lezen" />}
      {error && <FormError>{error}</FormError>}
      {file && !busy && !match && error && (
        <button type="button" className="btn btn--secondary" onClick={() => void read(file)}>
          Opnieuw proberen
        </button>
      )}

      {match && (
        <>
          <section className="kb-card anim-in" aria-label="Wat er op de kassabon staat">
            <h2 className="kb-h">{match.merchant || match.fileName}</h2>
            <p className="kb-help">{[match.date ? dateFull(match.date) : null, match.totalCents !== null ? eur(match.totalCents) : null].filter(Boolean).join(' · ') || 'Geen datum of totaal gevonden'}</p>
          </section>
          {match.totalCents === null ? (
            <InlineNotice tone="warn" icon="warning">
              <p>Op deze kassabon staat geen totaal. Daarom kan ik er geen betaling bij zoeken.</p>
            </InlineNotice>
          ) : match.candidates.length === 0 ? (
            <InlineNotice icon="info">
              <p>Er is geen geboekte betaling van {eur(match.totalCents)} zonder kassabon. Staat ze er nog niet? Wacht dan tot de bank ze boekt.</p>
            </InlineNotice>
          ) : (
            <>
              <p className="kb-help">Tik de betaling aan waar deze kassabon bij hoort.</p>
              <ul className="kb-list" aria-label="Betalingen">
                {match.candidates.map((c) => (
                  <li key={c.transactionId}>
                    <button type="button" className="kb-row" disabled={busy} aria-busy={busy || undefined} onClick={() => void choose(c)}>
                      <span className="kb-row-main">
                        <span className="kb-row-name">{c.counterparty}</span>
                        <span className={'kb-row-sub' + (c.dateFits ? '' : ' kb-row-sub--warn')}>{dateFull(c.bookingDate) + ' · ' + c.accountName + (c.dateFits ? '' : ' · andere datum')}</span>
                      </span>
                      <span className="mono kb-row-amt">{eur(c.amount)}</span>
                      <Icon name="chevron" size={18} stroke={2} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={pickFile}>
            Andere PDF kiezen
          </button>
        </>
      )}

      {open && (
        <ReceiptSheet
          transactionId={open.c.transactionId}
          bookingDate={open.c.bookingDate}
          categoryId={open.c.categoryId}
          cats={cats}
          initial={open.view}
          onClose={() => navigate('/transacties')}
          onApplied={refreshShell}
          onRemoved={() => setOpen(null)}
        />
      )}
    </div>
  );
}

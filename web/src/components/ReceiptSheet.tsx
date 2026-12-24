// The review of a till receipt (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md): the lines the server read from the
// PDF with the category it prefilled (and where that came from), the "rest" the lines do not cover, the preview of the parts and
// "Toepassen". A sheet on a phone (full height), a side panel from 1024 px. Opened from the detail of a booked outgoing transaction.
// The server owns every rule: `groups`, `applyBlocked` and `canApply` are shown as they come. An applied receipt is read-only.
// A fresh upload (`initial`) first checks that the ticket fits the transaction ("fit"), then walks the open lines one by one ("steps"),
// then shows the overview ("review"); a stored receipt opens on the overview.
// "Vraag AI voor …" (1.4.4) asks Home AI about the lines nobody knows, only on a tap; its answers are suggestions until the user takes them.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { receiptAIText } from '../lib/ai';
import { api, ApiError, errorMessage, receiptFileUrl } from '../lib/api';
import { CATEGORY_ARCHIVED, categoryLabel } from '../lib/categories';
import { dateFull, eur, MINUS } from '../lib/format';
import { canAskAgain, commonRoot, isOpen, isSettled, keepAI, needsAI, receiptFit, rootOf, withAnswer } from '../lib/till';
import type { ReceiptItem, ReceiptView, Transaction, TreeCategory } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { CategoryField } from './CategoryField';
import { Icon } from './Icon';
import { ReceiptAI } from './ReceiptAI';
import { ReceiptSteps } from './ReceiptSteps';
import { Sheet } from './Sheet';
import { FormActions, FormError, InlineNotice, OfflineHint, SheetActions, SheetHeader, Skel, useIsDesktop } from './ui';
import './ReceiptSheet.css';

export interface ReceiptSheetProps {
  transactionId: number;
  /** The booking date of the transaction (`YYYY-MM-DD`), for the check that the ticket fits it. */
  bookingDate: string;
  /** The category the transaction has now: its top-level category is the main category of the steps. */
  categoryId?: number | null;
  /** The categories, loaded by the page: only the live expense ones are offered. */
  cats: AsyncState<TreeCategory[]>;
  /** The view an upload just answered; absent: the sheet loads the stored receipt. */
  initial?: ReceiptView;
  onClose: () => void;
  /** After "Toepassen": the transaction as the server has it now (its split or category). The sheet stays open, read-only. */
  onApplied: (t: Transaction) => void;
  /** After "Kassabon verwijderen" went through; the caller closes the sheet and clears the row's `hasReceipt`. */
  onRemoved: () => void;
}

const OFFLINE_TOAST = 'Je bent offline · wijzigen kan weer zodra je verbinding hebt';
/** Stable, so the category fields do not rebuild their list on every render. */
const isExpense = (c: TreeCategory) => c.type === 'expense';

export function ReceiptSheet(props: ReceiptSheetProps) {
  const desktop = useIsDesktop();
  const titleId = useId() + '-title';
  const [busy, setBusy] = useState(false);
  // A request that runs keeps the sheet open.
  return (
    <Sheet onClose={() => !busy && props.onClose()} labelledBy={titleId} variant={desktop ? 'panel' : 'sheet'} className="rcp-sheet">
      <Body {...props} titleId={titleId} busy={busy} setBusy={setBusy} />
    </Sheet>
  );
}

type Step = 'fit' | 'steps' | 'review' | 'remove';
/** Where a view goes once it is accepted: the steps when lines are still open and can be edited, else the overview. */
const firstStep = (v: ReceiptView): Step => (v.canEdit && v.state === 'review' && v.items.some(isOpen) ? 'steps' : 'review');

function Body({ transactionId, bookingDate, categoryId, cats, initial, onApplied, onRemoved, onClose, titleId, busy, setBusy }: ReceiptSheetProps & { titleId: string; busy: boolean; setBusy: (b: boolean) => void }) {
  const { online, toast } = useApp();
  const blockedId = useId() + '-blocked';
  // `undefined` while loading, `null` when the row has no receipt (any more).
  const rec = useAsync<ReceiptView | null>((signal) => (initial ? Promise.resolve(initial) : api.getReceipt(transactionId, signal)), [transactionId]);
  const view = rec.data;
  const byId = useMemo(() => new Map((cats.data ?? []).map((c) => [c.id, c])), [cats.data]);
  const [error, setError] = useState<string | null>(null);
  /** The line (or `rest`) whose category is being saved: its field shows the pick at once. */
  const [saving, setSaving] = useState<number | 'rest' | null>(null);
  const [step, setStep] = useState<Step>(() => {
    if (!initial) return 'review';
    const fit = receiptFit(initial, bookingDate);
    return fit.amount || fit.date ? 'fit' : firstStep(initial);
  });
  // The lines of the steps are fixed when the review starts, so a line that was just chosen does not vanish from under the progress bar.
  const [todoIds] = useState<number[]>(() => (initial && initial.canEdit && initial.state === 'review' ? initial.items.filter(isOpen).map((i) => i.id) : []));
  const [idx, setIdx] = useState(0);
  // `undefined`: the user has not chosen; the transaction's own category, else what the lines already have, is the main category.
  const [mainPick, setMainPick] = useState<number | null | undefined>(undefined);
  const lock = useRef(false);

  // Every change goes through `show`: a pick and an AI answer can cross, and `latest` is what the round below reads between two questions.
  const latest = useRef(view);
  latest.current = view;
  const show = (next: ReceiptView) => {
    latest.current = latest.current ? keepAI(next, latest.current) : next;
    rec.setData(latest.current);
  };

  // Focus follows the view: into the confirmation, back to its button, onto the lines after one was removed. A selector, set before the render that shows its target.
  const rootRef = useRef<HTMLDivElement>(null);
  const focusSel = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sel = focusSel.current;
    if (!sel) return;
    focusSel.current = null;
    rootRef.current?.querySelector<HTMLElement>(sel)?.focus();
  });

  /** One request at a time (also a double tap in one tick); the server's refusal shows as it is. */
  const run = async (key: number | 'rest' | null, work: () => Promise<void>) => {
    if (lock.current) return;
    if (!online) return toast(OFFLINE_TOAST);
    lock.current = true;
    setBusy(true);
    setSaving(key);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
      // The category was archived meanwhile (by someone else): the picker's tree is stale.
      if (e instanceof ApiError && e.message === CATEGORY_ARCHIVED) cats.reload();
    } finally {
      lock.current = false;
      setBusy(false);
      setSaving(null);
    }
  };
  const pick = (itemId: number, categoryId: number) => run(itemId, async () => show(await api.setReceiptItemCategory(transactionId, itemId, categoryId)));
  // "Gebruik voorstel" in the overview: the button is gone after it, so its line takes the focus.
  const takeOffer = (itemId: number, categoryId: number) =>
    run(itemId, async () => {
      show(await api.setReceiptItemCategory(transactionId, itemId, categoryId));
      focusSel.current = `[data-key="line-${itemId}"]`;
    });
  const pickRest = (categoryId: number) => run('rest', async () => show(await api.setReceiptRest(transactionId, categoryId)));
  // A pick in the steps: on to the next line still to do (after this one, else from the start); none left: the overview.
  const pickStep = (itemId: number, categoryId: number) =>
    run(itemId, async () => {
      const v = await api.setReceiptItemCategory(transactionId, itemId, categoryId);
      show(v);
      const left = todoIds.flatMap((id, i) => (v.items.some((x) => x.id === id && !isSettled(x)) ? [i] : []));
      const next = left.find((i) => i > idx) ?? left[0];
      if (next === undefined) setStep('review');
      else {
        setIdx(next);
        focusSel.current = '[data-key="step-line"]';
      }
    });
  const dropItem = (itemId: number) =>
    run(null, async () => {
      show(await api.deleteReceiptItem(transactionId, itemId));
      focusSel.current = '[data-key="lines"]'; // the pressed button is gone
    });
  const apply = () =>
    run(null, async () => {
      const r = await api.applyReceipt(transactionId);
      show(r.receipt);
      onApplied(r.transaction);
      toast('Kassabon toegepast');
    });
  const remove = () =>
    run(null, async () => {
      await api.deleteReceipt(transactionId);
      onRemoved();
    });

  const ai = useAsync((signal) => api.aiStatus(signal), []);
  const aiReady = !!(ai.data?.enabled && ai.data.ready);
  /** The line AI thinks about now, and how far the round is. */
  const [round, setRound] = useState<{ id: number; n: number; total: number } | null>(null);
  /** Why the last round stopped: `at` is the line of ↻ AI, `null` the button for all lines. */
  const [aiError, setAiError] = useState<{ at: number | null; text: string } | null>(null);
  const asking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Asks AI about these lines, one after another. Not under `run`: a question can take 45 s and the review stays usable meanwhile. A line that got
   * a category or was removed by then is skipped, the first error ends the round, and once the sheet or the review is over it ends in silence.
   */
  const askAI = async (ids: number[], at: number | null) => {
    if (asking.current) return;
    if (!online) return toast(OFFLINE_TOAST);
    asking.current = true;
    setAiError(null);
    const over = () => !mounted.current || latest.current?.state !== 'review';
    const lineNow = (id: number) => latest.current?.items.find((i) => i.id === id);
    try {
      for (const [i, id] of ids.entries()) {
        if (over()) return;
        const before = lineNow(id);
        if (!before || !(needsAI(before) || canAskAgain(before))) continue;
        setRound({ id, n: i + 1, total: ids.length });
        try {
          const answer = await api.askReceiptItem(transactionId, id);
          if (over()) return;
          show(withAnswer(latest.current as ReceiptView, answer));
        } catch (e) {
          if (over()) return;
          if (!lineNow(id)) continue; // removed while AI thought: its 404 is no news
          setAiError({ at, text: errorMessage(e) });
          return;
        }
        // The button the user pressed may be gone with this answer: its focus goes to what came instead. A user who is elsewhere stays there.
        const key = document.activeElement?.getAttribute('data-key');
        const line = lineNow(id);
        if (key === 'ask-ai' && !latest.current?.items.some(needsAI)) focusSel.current = '[data-key="step-line"], [data-key="lines"]';
        else if (key === 'ask-' + id && line && !canAskAgain(line)) focusSel.current = `[data-key="${line.aiCategoryId === line.categoryId ? 'line' : 'use'}-${id}"]`;
      }
    } finally {
      asking.current = false;
      if (mounted.current) setRound(null);
    }
  };

  const header = (title: string, description?: string, aside?: number) => (
    <SheetHeader id={titleId} title={title} description={description} aside={aside === undefined ? undefined : <span className="mono rcp-total">{eur(aside)}</span>} busy={busy} onClose={onClose} />
  );

  if (!view) {
    return (
      <div className="rcp-root" ref={rootRef}>
        {header('Kassabon')}
        {rec.error ? (
          <>
            <FormError>{rec.error}</FormError>
            <button type="button" className="btn btn--secondary" onClick={rec.reload}>
              Opnieuw proberen
            </button>
          </>
        ) : view === null ? (
          <p className="rcp-help">Er is geen kassabon bij deze transactie.</p>
        ) : (
          <div className="rcp-skel" role="status" aria-label="Kassabon laden">
            <Skel w="100%" h={64} />
            <Skel w="100%" h={64} />
            <Skel w="100%" h={64} />
          </div>
        )}
      </div>
    );
  }

  const title = view.merchant || 'Kassabon';
  const off = !online || busy;

  if (step === 'remove') {
    return (
      <div className="rcp-root" ref={rootRef}>
        {header('Kassabon verwijderen?', title)}
        <ul className="rcp-list">
          <li>De kassabon en de PDF worden gewist.</li>
          <li>Een verdeling die je al toepaste blijft staan.</li>
        </ul>
        {error && <FormError>{error}</FormError>}
        <OfflineHint action="Verwijderen" />
        <SheetActions>
          <button
            type="button"
            className="btn btn--ghost"
            data-key="back"
            disabled={busy}
            onClick={() => {
              setStep('review');
              setError(null);
              focusSel.current = '[data-key="remove"]';
            }}
          >
            Annuleren
          </button>
          <button type="button" className="btn btn--danger" aria-busy={busy || undefined} disabled={off} onClick={() => void remove()}>
            Verwijderen
          </button>
        </SheetActions>
      </div>
    );
  }

  const editable = view.canEdit && view.state === 'review';
  /** The category of a line or part as text, for the read-only views. */
  const catText = (id: number | null) => {
    const c = id === null ? undefined : byId.get(id);
    return c ? categoryLabel(c, byId) : '–';
  };
  // A negative amount: the drawer opens on the expense categories.
  const field = (value: number | null, key: number | 'rest', label: string, onPick: (id: number) => void) => (
    <CategoryField tree={cats.data} error={cats.error} onRetry={cats.reload} amount={-view.transactionCents} only={isExpense} value={value} label={label} onPick={onPick} disabled={off} busy={saving === key} />
  );

  const unknown = view.items.filter(needsAI);
  // As long as a line can be asked, also only with its own ↻ AI, the sentence says where its text goes.
  const aiBar = editable && aiReady && ai.data && (unknown.length > 0 || view.items.some(canAskAgain)) && (
    <div className="rcp-ask">
      {unknown.length > 0 && (
        <button
          type="button"
          className="btn btn--secondary"
          data-key="ask-ai"
          aria-disabled={!online || round !== null || undefined}
          aria-busy={round !== null || undefined}
          onClick={() =>
            void askAI(
              unknown.map((i) => i.id),
              null,
            )
          }
        >
          {round ? `AI denkt na… ${round.n} van ${round.total}` : `Vraag AI voor ${unknown.length} ${unknown.length === 1 ? 'regel' : 'regels'}`}
        </button>
      )}
      <p className="rcp-help">{receiptAIText(ai.data, unknown.length === 0)}</p>
      {unknown.length > 0 && aiError?.at === null && <FormError>{aiError.text}</FormError>}
    </div>
  );
  const aiLine = (item: ReceiptItem) =>
    editable && (
      <>
        <ReceiptAI
          item={item}
          byId={byId}
          ready={aiReady}
          disabled={off}
          round={round !== null}
          asking={round?.id === item.id}
          onUse={(id) => void (step === 'steps' ? pickStep(item.id, id) : takeOffer(item.id, id))}
          onAsk={() => void askAI([item.id], item.id)}
        />
        {aiError?.at === item.id && <FormError>{aiError.text}</FormError>}
      </>
    );

  if (step === 'fit') {
    const fit = receiptFit(view, bookingDate);
    const diff = (on: boolean) => 'rcp-v' + (on ? ' rcp-diff' : '');
    return (
      <div className="rcp-root" ref={rootRef}>
        {header('Past deze kassabon bij deze transactie?', title)}
        <InlineNotice tone="warn" icon="warning">
          {fit.amount && <p>Het bedrag op de kassabon is anders dan dat van de transactie.</p>}
          {fit.date && <p>De datum van de kassabon ligt ver van die van de transactie.</p>}
        </InlineNotice>
        <div className="rcp-compare" role="group" aria-label="Kassabon en transactie">
          <span className="rcp-help">Kassabon</span>
          <span className={'mono ' + diff(fit.amount)}>{view.totalCents === null ? '–' : eur(view.totalCents)}</span>
          <span className={diff(fit.date)}>{view.date ? dateFull(view.date) : '–'}</span>
          <span className="rcp-help">Transactie</span>
          <span className="mono rcp-v">{eur(view.transactionCents)}</span>
          <span className="rcp-v">{dateFull(bookingDate)}</span>
        </div>
        <p className="rcp-help">Met "Andere kiezen" wordt deze kassabon weer verwijderd en kies je een andere PDF.</p>
        {error && <FormError>{error}</FormError>}
        <OfflineHint action="Verwijderen" />
        <SheetActions>
          <button type="button" className="btn btn--ghost" aria-busy={busy || undefined} disabled={off} onClick={() => void remove()}>
            Andere kiezen
          </button>
          <button type="button" className="btn btn--primary" data-key="use" disabled={busy} onClick={() => setStep(firstStep(view))}>
            Toch gebruiken
          </button>
        </SheetActions>
      </div>
    );
  }

  /** The lines of the steps as they are now; one the user removed meanwhile is gone. */
  const todo = todoIds.flatMap((id) => view.items.filter((i) => i.id === id));
  const todoLeft = todo.filter((i) => !isSettled(i));
  if (step === 'steps' && editable && todo.length > 0) {
    const main = mainPick !== undefined ? mainPick : (rootOf(categoryId, byId) ?? commonRoot(view.items, byId));
    return (
      <div className="rcp-root" ref={rootRef}>
        {header(title, view.date ? dateFull(view.date) : undefined, view.totalCents ?? undefined)}
        {aiBar}
        <ReceiptSteps
          todo={todo}
          idx={Math.min(idx, todo.length - 1)}
          main={main}
          cats={cats}
          byId={byId}
          amount={-view.transactionCents}
          disabled={off}
          saving={typeof saving === 'number' ? saving : null}
          onPick={(itemId, id) => void pickStep(itemId, id)}
          onMain={setMainPick}
          onGo={setIdx}
          aiLine={aiLine}
          onOverview={() => setStep('review')}
        />
        {error && <FormError>{error}</FormError>}
      </div>
    );
  }

  return (
    <div className="rcp-root" ref={rootRef}>
      {header(title, view.date ? dateFull(view.date) : undefined, view.totalCents ?? undefined)}
      {editable && todoLeft.length > 0 && (
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => {
            setIdx(todo.indexOf(todoLeft[0]));
            setStep('steps');
          }}
        >
          Verder met de regels ({todoLeft.length} te doen)
        </button>
      )}
      {view.state === 'applied' && (
        <InlineNotice icon="check" title="Toegepast">
          <p>De verdeling staat op de transactie. Je kan haar daar nog aanpassen.</p>
        </InlineNotice>
      )}
      {view.warnings.length > 0 && (
        <InlineNotice tone="warn" icon="warning">
          {view.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </InlineNotice>
      )}

      {aiBar}
      <ul className="rcp-lines" aria-label="Regels" tabIndex={-1} data-key="lines">
        {view.items.map((it) => (
          <li className="rcp-line" key={it.id} tabIndex={-1} data-key={'line-' + it.id}>
            <div className="rcp-line-head">
              <span className="rcp-line-text">
                <span className="rcp-line-name">{(it.quantity > 1 ? it.quantity + ' × ' : '') + it.text}</span>
                {it.discountCents !== 0 && (
                  <span className="rcp-calc">
                    <span className="mono">{eur(it.cents) + ' ' + MINUS + ' ' + eur(-it.discountCents) + ' korting = ' + eur(it.netCents)}</span>
                    {it.discountText && <span>{it.discountText}</span>}
                  </span>
                )}
                {it.source && <span className="rcp-src">{it.source}</span>}
              </span>
              <span className="mono rcp-cents">{eur(it.netCents)}</span>
              {editable && (
                <button type="button" className="rcp-del" aria-label={'Regel verwijderen: ' + it.text} disabled={off} onClick={() => void dropItem(it.id)}>
                  <Icon name="trash" size={18} stroke={2} />
                </button>
              )}
            </div>
            {aiLine(it)}
            {editable ? field(it.categoryId, it.id, 'Categorie van ' + it.text, (id) => void pick(it.id, id)) : <span className="rcp-cat">{catText(it.categoryId)}</span>}
          </li>
        ))}
      </ul>

      {view.restCents !== 0 && (
        <div className="rcp-line rcp-rest">
          <div className="rcp-line-head">
            <span className="rcp-line-text">
              <span className="rcp-line-name">Rest</span>
              <span className="rcp-help">Dit deel van het bedrag staat niet op de regels.</span>
            </span>
            <span className="mono rcp-cents">{eur(view.restCents)}</span>
          </div>
          {view.restCents < 0 ? (
            <p className="rcp-help">De regels tellen {eur(-view.restCents)} meer op dan de transactie. Verwijder een verkeerd gelezen regel.</p>
          ) : editable ? (
            field(view.restCategoryId, 'rest', 'Categorie van de rest', (id) => void pickRest(id))
          ) : (
            <span className="rcp-cat">{catText(view.restCategoryId)}</span>
          )}
        </div>
      )}

      {view.groups.length > 0 && (
        <div className="rcp-groups">
          <h3 className="rcp-h">{view.state === 'applied' ? 'Toegepaste verdeling' : 'Zo wordt het verdeeld'}</h3>
          <ul>
            {view.groups.map((g) => (
              <li key={g.categoryId}>
                <span>{catText(g.categoryId)}</span>
                <span className="mono">{eur(g.cents)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <FormError>{error}</FormError>}
      {editable && (
        <div className="rcp-apply">
          {view.applyBlocked && (
            <p className="rcp-help" id={blockedId}>
              {view.applyBlocked}
            </p>
          )}
          <OfflineHint action="Toepassen" />
          <button type="button" className="btn btn--primary" data-key="apply" disabled={!view.canApply || off} aria-describedby={view.applyBlocked ? blockedId : undefined} aria-busy={busy || undefined} onClick={() => void apply()}>
            Toepassen
          </button>
        </div>
      )}
      <FormActions mobileStack>
        <a className="btn btn--ghost" href={receiptFileUrl(transactionId)} target="_blank" rel="noopener noreferrer">
          <Icon name="external" size={16} stroke={2.2} />
          PDF openen
        </a>
        {view.canEdit && (
          <button
            type="button"
            className="btn btn--danger"
            data-key="remove"
            disabled={busy}
            onClick={() => {
              setError(null);
              setStep('remove');
              focusSel.current = '[data-key="back"]';
            }}
          >
            Kassabon verwijderen
          </button>
        )}
      </FormActions>
    </div>
  );
}

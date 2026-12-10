// The review of a till receipt (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md): the lines the server read from the
// PDF with the category it prefilled (and where that came from), the "rest" the lines do not cover, the preview of the parts and
// "Toepassen". A sheet on a phone (full height), a side panel from 1024 px. Opened from the detail of a booked outgoing transaction.
// The server owns every rule: `groups`, `applyBlocked` and `canApply` are shown as they come. An applied receipt is read-only.
// A fresh upload (`initial`) first checks that the ticket fits the transaction ("fit"), then walks the open lines one by one ("steps"),
// then shows the overview ("review"); a stored receipt opens on the overview.
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { api, ApiError, errorMessage, receiptFileUrl } from '../lib/api';
import { CATEGORY_ARCHIVED, categoryLabel } from '../lib/categories';
import { dateFull, eur, MINUS } from '../lib/format';
import { commonRoot, isOpen, isSettled, receiptFit, rootOf } from '../lib/till';
import type { ReceiptView, Transaction, TreeCategory } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { CategoryField } from './CategoryField';
import { Icon } from './Icon';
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
  const pick = (itemId: number, categoryId: number) => run(itemId, async () => rec.setData(await api.setReceiptItemCategory(transactionId, itemId, categoryId)));
  const pickRest = (categoryId: number) => run('rest', async () => rec.setData(await api.setReceiptRest(transactionId, categoryId)));
  // A pick in the steps: on to the next line still to do (after this one, else from the start); none left: the overview.
  const pickStep = (itemId: number, categoryId: number) =>
    run(itemId, async () => {
      const v = await api.setReceiptItemCategory(transactionId, itemId, categoryId);
      rec.setData(v);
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
      rec.setData(await api.deleteReceiptItem(transactionId, itemId));
      focusSel.current = '[data-key="lines"]'; // the pressed button is gone
    });
  const apply = () =>
    run(null, async () => {
      const r = await api.applyReceipt(transactionId);
      rec.setData(r.receipt);
      onApplied(r.transaction);
      toast('Kassabon toegepast');
    });
  const remove = () =>
    run(null, async () => {
      await api.deleteReceipt(transactionId);
      onRemoved();
    });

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

      <ul className="rcp-lines" aria-label="Regels" tabIndex={-1} data-key="lines">
        {view.items.map((it) => (
          <li className="rcp-line" key={it.id}>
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

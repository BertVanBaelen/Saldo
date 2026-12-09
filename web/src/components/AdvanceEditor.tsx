// The editor of "Geld voorgeschoten" (1.1, plan section 7): pick the people who owe you money for one outgoing booked
// row (the anchor), divide the amount equally or by hand, and save. A sheet on a phone, a side panel from 1024 px. Opened
// from the detail of a transaction (new advance) and from Vorderingen ("Voorschot aanpassen": pass `receivable`).
// People belong to the account of the anchor; a new one is added inline (name, phone and e-mail optional).
// The division is previewed with `divisionPreview`: the same rule as the server's `EqualShares`, which refuses any other
// equal division. Everything else the server validates (texts in docs/api.md "Receivables (1.1)") ends up in the FormError.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { api, errorMessage } from '../lib/api';
import { eur, parseMoney } from '../lib/format';
import { divisionPreview, MAX_PEOPLE } from '../lib/receivables';
import type { Receivable, ReceivableInput, ReceivableMode, ReceivablePersonRef } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { AmountInput, Input, SegmentedControl, Switch, type Segment } from '../ui';
import { Icon } from './Icon';
import { Sheet, useSheetClose } from './Sheet';
import { AsyncButton, FormError, OfflineHint, SheetActions, SheetHeader, Skel, useIsDesktop } from './ui';
import './AdvanceEditor.css';

export interface AdvanceEditorProps {
  /** The anchor: the outgoing booked row the money was advanced on. */
  transactionId: number;
  /** Its account: the people of the advance belong to it. */
  accountId: number;
  /** The amount of the row as booked (negative cents); only its absolute value is used. */
  amount: number;
  counterparty: string;
  /** The advance as it is now, when it is changed: the editor opens as it was saved and offers "Voorschot verwijderen". Absent: a new advance. */
  receivable?: Receivable;
  onClose: () => void;
  /** The server's answer after a save; the caller closes the editor and loads its lists again (a later payment may have been linked elsewhere). */
  onSaved: (r: Receivable) => void;
  /** After "Voorschot verwijderen" went through; the caller closes the editor and loads its lists again. */
  onRemoved?: () => void;
}

const MODES: Segment<ReceivableMode>[] = [
  { value: 'equal', label: 'Gelijk verdelen' },
  { value: 'custom', label: 'Zelf invullen' },
];
const MSG_PEOPLE = 'Kies minstens één persoon.';
const MSG_REPAY = 'Vul het voorgeschoten bedrag in.';
const MSG_CUSTOM = 'Vul bij elke persoon een bedrag in.';
const MSG_TOO_SMALL = 'Elk deel moet minstens € 0,01 zijn.';

/** Cents as typed in an amount field: 1234 gives "12,34". */
const fmtIn = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export function AdvanceEditor(props: AdvanceEditorProps) {
  const desktop = useIsDesktop();
  const titleId = useId() + '-title';
  const [busy, setBusy] = useState(false);
  // A save or removal that runs keeps the sheet open; closing is the caller's after the answer.
  return (
    <Sheet onClose={() => !busy && props.onClose()} labelledBy={titleId} variant={desktop ? 'panel' : 'sheet'} className="adv-sheet">
      <Editor {...props} titleId={titleId} busy={busy} setBusy={setBusy} />
    </Sheet>
  );
}

function Editor({ transactionId, accountId, amount, counterparty, receivable, onClose, onSaved, onRemoved, titleId, busy, setBusy }: AdvanceEditorProps & { titleId: string; busy: boolean; setBusy: (b: boolean) => void }) {
  const { online } = useApp();
  const closeSheet = useSheetClose();
  const uid = useId();
  const total = Math.abs(amount);
  const people = useAsync((signal) => api.receivablePeople(accountId, signal), [accountId]);

  const [mode, setMode] = useState<ReceivableMode>(receivable?.mode ?? 'equal');
  const [payer, setPayer] = useState(receivable?.payerIncluded ?? false);
  // "Voorgeschoten bedrag": what is divided when the payer takes no part. A saved equal advance without the payer divided `owed`.
  const [repay, setRepay] = useState(fmtIn(receivable && receivable.mode === 'equal' && !receivable.payerIncluded ? receivable.owed : total));
  // The chosen people in the order of the division: a saved advance keeps its order, so a remainder cent stays where it was.
  const [order, setOrder] = useState<number[]>(() => receivable?.shares.map((s) => s.person.id) ?? []);
  const [custom, setCustom] = useState<Record<number, string>>(() => Object.fromEntries((receivable?.shares ?? []).map((s) => [s.person.id, fmtIn(s.amount)])));
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<'form' | 'remove'>('form');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', phone: '', email: '' });
  const [addError, setAddError] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  // Focus follows the view: the first person (or the name field when there is nobody yet) once they are loaded, and back to the
  // button that opened a part of the form when it closes. A selector, set before the render that shows its target.
  const rootRef = useRef<HTMLDivElement>(null);
  const focusSel = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sel = focusSel.current;
    if (!sel) return;
    focusSel.current = null;
    rootRef.current?.querySelector<HTMLElement>(sel)?.focus();
  });
  const inited = useRef(false);
  useEffect(() => {
    if (!people.data || inited.current) return;
    inited.current = true;
    // Only from the sheet's own start position: never take focus from where the user has gone already.
    const a = document.activeElement;
    if (a && a !== document.body && !a.closest('.sheet-head')) return;
    if (people.data.people.length === 0 && !receivable) {
      setAdding(true);
      focusSel.current = '[name="name"]';
    } else rootRef.current?.querySelector<HTMLElement>('[data-key="person"]')?.focus();
  }, [people.data, receivable]);

  const options: ReceivablePersonRef[] = [
    ...(people.data?.people ?? []).map((p) => ({ id: p.id, name: p.name })),
    // A person of the saved advance the list does not show (it should): still part of the division.
    ...(receivable?.shares ?? []).map((s) => s.person).filter((p) => !(people.data?.people ?? []).some((x) => x.id === p.id)),
  ];
  const chosen = order.map((id) => options.find((p) => p.id === id)).filter((p): p is ReceivablePersonRef => p !== undefined);

  // ---------- The division ----------

  const rc = parseMoney(repay);
  const preview = divisionPreview({ total, people: chosen, payerIncluded: payer, repayable: rc > 0 ? rc : 0 });
  const typed = chosen.map((p) => parseMoney(custom[p.id] ?? ''));
  const typedSum = typed.reduce((a, c) => a + (c > 0 ? c : 0), 0);
  const equal = mode === 'equal';
  /** What the payer keeps; negative when too much is divided. */
  const own = equal ? preview.ownShare : total - typedSum;
  let issue = '';
  if (chosen.length === 0) issue = MSG_PEOPLE;
  else if (equal) {
    if (!payer && !(rc > 0)) issue = MSG_REPAY;
    else if (own >= 0 && !preview.valid) issue = MSG_TOO_SMALL;
  } else if (typed.some((c) => !(c > 0))) issue = MSG_CUSTOM;
  const canSave = online && !busy && issue === '' && own >= 0;

  const shares = equal ? preview.rows.map((r) => ({ personId: r.personId, amount: r.amount })) : chosen.map((p, i) => ({ personId: p.id, amount: typed[i] }));

  const edited = () => setError(null);
  const toggle = (id: number) => {
    edited();
    setOrder((o) => (o.includes(id) ? o.filter((x) => x !== id) : o.length >= MAX_PEOPLE ? o : [...o, id]));
  };
  const chooseMode = (next: ReceivableMode) => {
    edited();
    // "Zelf invullen" starts from the division on screen.
    if (next === 'custom' && equal) setCustom(Object.fromEntries(preview.rows.map((r) => [r.personId, r.amount > 0 ? fmtIn(r.amount) : ''])));
    setMode(next);
  };

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const body: ReceivableInput = { mode, payerIncluded: equal && payer, shares };
      onSaved(await api.saveReceivable(transactionId, body));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.removeReceivable(transactionId);
      onRemoved?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // ---------- A new person ----------

  const openAdd = () => {
    setAdding(true);
    setAddError(null);
    focusSel.current = '[name="name"]';
  };
  const closeAdd = () => {
    setAdding(false);
    setAddError(null);
    setDraft({ name: '', phone: '', email: '' });
    focusSel.current = '[data-key="add"]';
  };
  const addPerson = async () => {
    const name = draft.name.trim();
    if (!name || addBusy || !online) return;
    setAddBusy(true);
    setAddError(null);
    try {
      const phone = draft.phone.trim();
      const email = draft.email.trim();
      const p = await api.addReceivablePerson(accountId, { name, ...(phone ? { phone } : {}), ...(email ? { email } : {}) });
      people.setData({ people: [...(people.data?.people ?? []), p] });
      // The new person takes part at once, last in line.
      setOrder((o) => (o.length >= MAX_PEOPLE ? o : [...o, p.id]));
      closeAdd();
    } catch (e) {
      setAddError(errorMessage(e));
    } finally {
      setAddBusy(false);
    }
  };

  // ---------- Remove ----------

  const close = closeSheet ?? onClose;
  const header = (title: string, description?: string) => (
    <SheetHeader id={titleId} title={title} description={description} aside={<span className="mono neg adv-total">{eur(-total)}</span>} busy={busy} onClose={onClose} />
  );
  const removable = receivable !== undefined && receivable.linked === 0 && receivable.shares.every((s) => s.links.length === 0);

  if (step === 'remove') {
    return (
      <div className="adv-root" ref={rootRef}>
        {header('Voorschot verwijderen?', counterparty)}
        <ul className="adv-list">
          <li>De uitgave telt weer helemaal als jouw uitgave. De transactie zelf blijft staan.</li>
          <li>Wat je al als betaald of kwijtgescholden markeerde, verdwijnt mee.</li>
        </ul>
        {error && <FormError>{error}</FormError>}
        <OfflineHint action="Verwijderen" />
        <SheetActions>
          <button type="button" className="btn btn--ghost" data-key="back" disabled={busy} onClick={() => {
            setStep('form');
            setError(null);
            focusSel.current = '[data-key="remove"]';
          }}>
            Annuleren
          </button>
          <AsyncButton className="btn adv-btn--neg" busyText="Verwijderen…" disabled={!online} onClick={remove}>
            Verwijderen
          </AsyncButton>
        </SheetActions>
      </div>
    );
  }

  // ---------- The form ----------

  const peopleId = uid + '-people';
  const loadingPeople = people.loading && !people.data;
  return (
    <div className="adv-root" ref={rootRef}>
      {header('Geld voorgeschoten', counterparty)}
      <p className="adv-help">Kies wie jou iets moet terugbetalen. Alleen jouw deel telt als uitgave.</p>

      <div className="adv-group" role="group" aria-labelledby={peopleId}>
        <span className="adv-label" id={peopleId}>
          Personen
        </span>
        {loadingPeople ? (
          <div className="adv-skel" role="status" aria-label="Personen laden">
            <Skel w="30%" h={44} round />
            <Skel w="26%" h={44} round />
            <Skel w="34%" h={44} round />
          </div>
        ) : people.error && !people.data ? (
          <div className="adv-group">
            <FormError>{people.error}</FormError>
            <button type="button" className="btn btn--secondary" onClick={people.reload}>
              Opnieuw proberen
            </button>
          </div>
        ) : (
          <>
            {options.length > 0 && (
              <ul className="adv-people">
                {options.map((p, i) => {
                  const on = order.includes(p.id);
                  const full = !on && order.length >= MAX_PEOPLE;
                  return (
                    <li key={p.id}>
                      <label className={'adv-chip' + (on ? ' adv-chip--on' : '') + (full ? ' adv-chip--off' : '')}>
                        <input type="checkbox" data-key={i === 0 ? 'person' : undefined} checked={on} disabled={full} onChange={() => toggle(p.id)} />
                        <span>{p.name}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {options.length === 0 && !adding && <p className="adv-help">Je hebt hier nog niemand toegevoegd.</p>}
            {adding ? (
              <div
                className="adv-add"
                role="group"
                aria-label="Nieuwe persoon"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void addPerson();
                  }
                }}
              >
                <Input label="Naam" name="name" value={draft.name} maxLength={60} onChange={(v) => setDraft((d) => ({ ...d, name: v }))} />
                <Input label="Telefoon (optioneel)" name="phone" type="tel" value={draft.phone} maxLength={20} onChange={(v) => setDraft((d) => ({ ...d, phone: v }))} />
                <Input label="E-mail (optioneel)" name="email" type="email" value={draft.email} maxLength={254} onChange={(v) => setDraft((d) => ({ ...d, email: v }))} />
                {addError && <FormError>{addError}</FormError>}
                <OfflineHint action="Toevoegen" />
                <div className="adv-add-actions">
                  <button type="button" className="btn btn--ghost" disabled={addBusy} onClick={closeAdd}>
                    Annuleren
                  </button>
                  <button type="button" className="btn btn--secondary" disabled={!online || addBusy || draft.name.trim() === ''} aria-busy={addBusy || undefined} onClick={() => void addPerson()}>
                    {addBusy ? 'Toevoegen…' : 'Toevoegen'}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="adv-addbtn" data-key="add" onClick={openAdd}>
                <Icon name="plus" size={16} stroke={2.6} />
                Persoon toevoegen
              </button>
            )}
          </>
        )}
      </div>

      <SegmentedControl aria-label="Verdeling" className="tw:w-full" options={MODES} value={mode} onChange={chooseMode} />

      {equal ? (
        <>
          <Switch isSelected={payer} onChange={(v) => { edited(); setPayer(v); }} hint="Jij telt mee als één van de personen.">
            Ik betaal ook een deel
          </Switch>
          {!payer && (
            <AmountInput
              label="Voorgeschoten bedrag"
              name="repay"
              value={repay}
              invalid={repay.trim() !== '' && !(rc > 0 && rc <= total)}
              hint={'Hoeveel krijg je terug? Maximaal ' + eur(total) + '.'}
              onChange={(v) => {
                edited();
                setRepay(v);
              }}
            />
          )}
          {chosen.length > 0 && (
            <ul className="adv-rows" aria-label="Verdeling per persoon">
              {preview.rows.map((r) => (
                <li key={r.personId}>
                  <span className="adv-row-name">{r.name}</span>
                  <span className="mono">{eur(r.amount)}</span>
                  {r.extraCent && <span className="adv-cent">(+1 ct)</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        chosen.length > 0 && (
          <div className="adv-group">
            {chosen.map((p) => (
              <AmountInput
                key={p.id}
                label={'Bedrag van ' + p.name}
                name={'amount-' + p.id}
                value={custom[p.id] ?? ''}
                invalid={(custom[p.id] ?? '') !== '' && !(parseMoney(custom[p.id] ?? '') > 0)}
                onChange={(v) => {
                  edited();
                  setCustom((c) => ({ ...c, [p.id]: v }));
                }}
              />
            ))}
          </div>
        )
      )}

      <div className="adv-summary" aria-live="polite">
        {chosen.length > 0 && (
          <div className={'adv-own' + (own < 0 ? ' adv-own--neg' : '')}>
            <span>{own < 0 ? 'Te veel verdeeld' : 'Jouw deel'}</span>
            {own >= 0 && <span className="adv-own-sub">telt als uitgave</span>}
            <span className="mono adv-own-amount">{eur(Math.abs(own))}</span>
          </div>
        )}
        {issue && <p className="adv-help">{issue}</p>}
      </div>

      {error && <FormError>{error}</FormError>}
      <OfflineHint action="Opslaan" />
      <SheetActions>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={close}>
          Annuleren
        </button>
        <AsyncButton className="btn btn--primary" disabled={!canSave} onClick={save}>
          Opslaan
        </AsyncButton>
      </SheetActions>
      {receivable !== undefined &&
        (removable ? (
          <button
            type="button"
            className="adv-remove"
            data-key="remove"
            disabled={busy}
            onClick={() => {
              setError(null);
              setStep('remove');
              focusSel.current = '[data-key="back"]';
            }}
          >
            Voorschot verwijderen
          </button>
        ) : (
          <p className="adv-help">Ontkoppel eerst de terugbetalingen om het voorschot te verwijderen.</p>
        ))}
    </div>
  );
}

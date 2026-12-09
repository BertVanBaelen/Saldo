import { useId, useRef, useState, type FormEvent } from 'react';
import { useApp } from '../app/AppContext';
import { CategoryDrawer } from '../components/CategoryDrawer';
import { Sheet } from '../components/Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { eur, parseMoney } from '../lib/format';
import type { BudgetExtra } from '../lib/planning';
import { diffText, impactMonth } from '../lib/planningImpact';
import { centsText, monthYear } from '../lib/planningItems';
import type { Account, TreeCategory } from '../lib/types';
import { AmountInput } from '../ui';
import type { BudgetEditor } from './PlanningInstellenBudget';
import { FixedAccount } from './PlanningParts';

const eligible = (c: TreeCategory) => c.parentId === null && c.type === 'expense' && !c.saving && !c.archived;

export interface BudgetExtraTarget {
  account: Account;
  month: string;
  categoryId: number | null;
}

export function BudgetExtraList({ account, month, extras, tree, onEdit }: {
  account: Account; month: string; extras: BudgetExtra[]; tree: TreeCategory[]; onEdit: (categoryId: number | null) => void;
}) {
  const { online } = useApp();
  const editable = account.permission === 'edit';
  const rows = extras.filter((b) => b.accountId === account.id && b.month === month);
  return (
    <div className="pin-stack">
      {rows.length > 0 && (
        <div className="pin-card pin-add">
          <span className="pin-add-title">Tijdelijke extra bedragen · {monthYear(month)}</span>
          {rows.map((b) => {
            const category = tree.find((c) => c.id === b.categoryId);
            const name = category?.name ?? 'Categorie';
            const paused = !category || !eligible(category);
            const content = <><span className="pin-add-text">{name}{paused && ' · gepauzeerd'}</span><span className="mono">+{eur(b.amount)}</span></>;
            return editable && !paused
              ? <button key={b.categoryId} type="button" className="pin-add-row" aria-label={'Tijdelijk extra aanpassen: ' + name} disabled={!online} onClick={() => onEdit(b.categoryId)}>{content}</button>
              : <div key={b.categoryId} className="pin-add-row">{content}</div>;
          })}
        </div>
      )}
      {editable && (
        <button type="button" className="btn btn--dashed btn--block" aria-haspopup="dialog" disabled={!online} onClick={() => onEdit(null)}>
          Tijdelijk extra budget
        </button>
      )}
      <p className="pin-note">Een tijdelijk extra bedrag telt alleen in de gekozen maand. Je gewone budget en latere budgetwijzigingen blijven behouden.</p>
    </div>
  );
}

export function BudgetExtraForm({ target, extras, tree, editor, editable, onClose, onSaved }: {
  target: BudgetExtraTarget; extras: BudgetExtra[]; tree: TreeCategory[]; editor: BudgetEditor; editable: boolean; onClose: () => void; onSaved: () => void;
}) {
  const { online, toast } = useApp();
  const uid = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const stored = (id: number | null) => extras.find((b) => b.accountId === target.account.id && b.categoryId === id && b.month === target.month);
  const [categoryId, setCategoryId] = useState(target.categoryId);
  const [amount, setAmount] = useState(() => stored(target.categoryId) ? centsText(stored(target.categoryId)!.amount) : '');
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const category = tree.find((c) => c.id === categoryId && eligible(c));
  const cents = parseMoney(amount);
  const valid = amount.trim() !== '' && Number.isSafeInteger(cents) && cents >= 0;
  const base = category ? editor.baseForExtra(target.account.id, category.id, target.month) : null;
  const impact = category && valid ? editor.impactOf(target.account.id, { categoryId: category.id, month: target.month, extra: cents }) : null;
  const can = online && editable && !busy;
  const close = () => { if (!busy) onClose(); };
  const save = async (value: number) => {
    if (!can) return;
    if (!category || !Number.isSafeInteger(value) || value < 0) {
      setError('Kies een categorie en vul een positief bedrag in, of 0 om het extra te verwijderen.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setBudgetExtra({ accountId: target.account.id, categoryId: category.id, month: target.month, amount: value });
      toast(value === 0 ? 'Tijdelijk extra verwijderd' : 'Tijdelijk extra voor ' + category.name + ' in ' + monthYear(target.month) + ' opgeslagen');
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) {
      setError('Vul een positief bedrag in, of 0 om het extra te verwijderen.');
      return;
    }
    void save(cents);
  };

  return (
    <Sheet onClose={close} labelledBy={uid}>
      <SheetHeader id={uid} title="Tijdelijk extra budget" onClose={close} busy={busy} />
      <form className="pi-form" aria-labelledby={uid} onSubmit={submit} noValidate>
        <FixedAccount name={target.account.name} />
        <p className="pi-note">Alleen {monthYear(target.month)}</p>
        <button ref={anchor} type="button" className="btn btn--secondary" aria-haspopup="dialog" disabled={!can || target.categoryId !== null} onClick={() => setPicker(true)}>
          {category ? 'Categorie: ' + category.name : 'Categorie kiezen'}
        </button>
        <AmountInput label="Extra bedrag (€)" name="amount" value={amount} isDisabled={busy} onChange={(v) => { setAmount(v); setError(null); }} />
        {base && (
          <div aria-live="polite">
            <p className="pi-note">Normaal budget: {eur(base.amount)}</p>
            {valid && <p className="pi-preview">Totaal {monthYear(target.month)}: {eur(base.amount + cents)}</p>}
            {base.average && <p className="pi-note">Het gemiddelde blijft meebewegen; vaste kosten zijn in dit totaal inbegrepen.</p>}
          </div>
        )}
        {category && !base && <p className="pi-note">Geen berekening beschikbaar voor deze rekening en maand.</p>}
        {impact && <p className="pi-preview" aria-live="polite">Effect op de planning: {impactMonth(impact.month)} · {eur(impact.end)} · {diffText(impact.diff)}</p>}
        {error && <FormError>{error}</FormError>}
        {!editable && <p className="pi-note">Je hebt alleen leesrechten op deze rekening.</p>}
        <OfflineHint action="Opslaan" />
        {stored(categoryId) && <button type="button" className="btn btn--ghost" disabled={!can} onClick={() => void save(0)}>Extra verwijderen</button>}
        <SheetActions>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={close}>Annuleren</button>
          <button type="submit" className="btn btn--primary" disabled={!can} aria-busy={busy || undefined}>Opslaan</button>
        </SheetActions>
      </form>
      <CategoryDrawer
        mode="budget" open={picker} onClose={() => setPicker(false)} anchor={anchor} title="Categorie voor tijdelijk budget"
        tree={tree} amount={-1} value={categoryId} only={eligible} disabled={!can}
        onPick={(id) => {
          if (!can || id === categoryId) return;
          setCategoryId(id);
          setAmount(stored(id) ? centsText(stored(id)!.amount) : '');
          setError(null);
        }}
      />
    </Sheet>
  );
}

// "Personen" (1.1, plan section 7): the people an account lends money to. Add, change and remove them, and forget a sending bank
// account Saldo learned from a repayment. People belong to one account, so an account picker shows when the viewer edits several.
// A person with a share on a receivable cannot be removed: the row says so, and when removal is tried anyway the server's Dutch refusal shows.
import { useId, useState } from 'react';
import { useApp } from '../app/AppContext';
import { api, errorMessage } from '../lib/api';
import { MAX_PEOPLE } from '../lib/receivables';
import type { Account, ReceivablePerson } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { Input, Select } from '../ui';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { FormError, OfflineHint, SheetActions, SheetHeader, SkelList } from './ui';
import './ReceivablePeopleSheet.css';

const OFFLINE_TOAST = 'Je bent offline · wijzigen kan weer zodra je verbinding hebt';

type Mode = { k: 'list' } | { k: 'add' } | { k: 'edit'; id: number } | { k: 'remove'; id: number };
interface Draft {
  name: string;
  phone: string;
  email: string;
}
const EMPTY: Draft = { name: '', phone: '', email: '' };

export interface ReceivablePeopleSheetProps {
  /** The current accounts the viewer may edit (the ones people can be added to). */
  accounts: Account[];
  /** The account shown first. */
  accountId?: number;
  onClose: () => void;
  /** After any change: a name on a receivable may have changed. */
  onChanged?: () => void;
}

export function ReceivablePeopleSheet(props: ReceivablePeopleSheetProps) {
  const titleId = useId() + '-title';
  return (
    <Sheet onClose={props.onClose} labelledBy={titleId} className="ppl-sheet">
      <Body {...props} titleId={titleId} />
    </Sheet>
  );
}

function Body({ accounts, accountId: first, onClose, onChanged, titleId }: ReceivablePeopleSheetProps & { titleId: string }) {
  const { online, toast } = useApp();
  const [accountId, setAccountId] = useState(() => (first !== undefined && accounts.some((a) => a.id === first) ? first : accounts[0]?.id));
  const [mode, setMode] = useState<Mode>({ k: 'list' });
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useMutationGuard();

  // The answer carries its account: useAsync keeps the last answer on screen while another account loads.
  const list = useAsync(async (signal) => ({ accountId, people: (await api.receivablePeople(accountId!, signal)).people }), [accountId]);
  const people = list.data && list.data.accountId === accountId ? list.data.people : undefined;

  const go = (m: Mode, d: Draft = EMPTY) => {
    setError(null);
    setDraft(d);
    setMode(m);
  };
  const write = (work: () => Promise<unknown>, after?: () => void) =>
    run(async () => {
      if (!online) {
        toast(OFFLINE_TOAST);
        return;
      }
      setError(null);
      try {
        await work();
        after?.();
        list.reload();
        onChanged?.();
      } catch (e) {
        setError(errorMessage(e));
        list.reload();
      }
    });

  const name = draft.name.trim();
  const save = () =>
    write(
      () => {
        const phone = draft.phone.trim();
        const email = draft.email.trim();
        return mode.k === 'edit'
          ? api.updateReceivablePerson(accountId!, mode.id, { name, phone: phone || null, email: email || null })
          : api.addReceivablePerson(accountId!, { name, phone: phone || undefined, email: email || undefined });
      },
      () => setMode({ k: 'list' }),
    );

  const form = (heading: string, submit: string) => (
    <div
      className="ppl-form"
      role="group"
      aria-label={heading}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && name && online && !busy) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <Input label="Naam" name="name" value={draft.name} maxLength={60} autoFocus onChange={(v) => setDraft((d) => ({ ...d, name: v }))} />
      <Input label="Telefoon (optioneel)" name="phone" type="tel" value={draft.phone} maxLength={20} onChange={(v) => setDraft((d) => ({ ...d, phone: v }))} />
      <Input label="E-mail (optioneel)" name="email" type="email" value={draft.email} maxLength={254} onChange={(v) => setDraft((d) => ({ ...d, email: v }))} />
      {error && <FormError>{error}</FormError>}
      <OfflineHint action="Opslaan" />
      <SheetActions>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => go({ k: 'list' })}>
          Annuleren
        </button>
        <button type="button" className="btn btn--primary" disabled={!online || busy || name === ''} aria-busy={busy || undefined} onClick={() => void save()}>
          {busy ? 'Opslaan…' : submit}
        </button>
      </SheetActions>
    </div>
  );

  const editors = accounts.length;
  return (
    <div className="ppl-root">
      <SheetHeader id={titleId} title="Personen" description="Wie geld van je terugkrijgt" onClose={onClose} />
      {editors > 1 && (
        <Select
          label="Rekening"
          value={String(accountId)}
          options={accounts.map((a) => ({ value: String(a.id), label: a.name }))}
          onChange={(v) => {
            setAccountId(Number(v));
            go({ k: 'list' });
          }}
        />
      )}

      {list.error && !people ? (
        <div className="ppl-state">
          <FormError>{list.error}</FormError>
          <button type="button" className="btn btn--secondary" onClick={list.reload}>
            Opnieuw proberen
          </button>
        </div>
      ) : !people ? (
        <SkelList rows={3} label="Personen laden" />
      ) : (
        <>
          {people.length === 0 && mode.k !== 'add' && <p className="ppl-help">Je hebt hier nog niemand toegevoegd. Personen komen ook vanzelf bij als je geld voorschiet.</p>}
          <ul className="ppl-list" aria-label="Personen">
            {people.map((p) => (
              <li className="ppl-person" key={p.id}>
                {mode.k === 'edit' && mode.id === p.id ? (
                  form('Persoon aanpassen', 'Opslaan')
                ) : (
                  <Person
                    p={p}
                    confirming={mode.k === 'remove' && mode.id === p.id}
                    busy={busy}
                    error={mode.k === 'remove' && mode.id === p.id ? error : null}
                    onEdit={() => go({ k: 'edit', id: p.id }, { name: p.name, phone: p.phone ?? '', email: p.email ?? '' })}
                    onAskRemove={() => go({ k: 'remove', id: p.id })}
                    onCancel={() => go({ k: 'list' })}
                    onRemove={() => void write(() => api.removeReceivablePerson(accountId!, p.id), () => setMode({ k: 'list' }))}
                    onForget={(senderId) => void write(() => api.forgetReceivableSender(accountId!, p.id, senderId))}
                  />
                )}
              </li>
            ))}
          </ul>
          {mode.k === 'add' ? (
            form('Nieuwe persoon', 'Toevoegen')
          ) : people.length >= MAX_PEOPLE ? (
            <p className="ppl-help">Je kan hier hoogstens {MAX_PEOPLE} personen bewaren.</p>
          ) : (
            <button type="button" className="ppl-add" disabled={busy || mode.k !== 'list'} onClick={() => go({ k: 'add' })}>
              <Icon name="plus" size={16} stroke={2.6} />
              Persoon toevoegen
            </button>
          )}
          {error && mode.k === 'list' && <FormError>{error}</FormError>}
        </>
      )}
    </div>
  );
}

function Person({
  p,
  confirming,
  busy,
  error,
  onEdit,
  onAskRemove,
  onCancel,
  onRemove,
  onForget,
}: {
  p: ReceivablePerson;
  confirming: boolean;
  busy: boolean;
  error: string | null;
  onEdit: () => void;
  onAskRemove: () => void;
  onCancel: () => void;
  onRemove: () => void;
  onForget: (senderId: number) => void;
}) {
  const contact = [p.phone, p.email].filter(Boolean).join(' · ');
  const used = p.shares > 0;
  return (
    <>
      <div className="ppl-head">
        <div className="ppl-text">
          <span className="ppl-name">{p.name}</span>
          {contact && <span className="ppl-sub">{contact}</span>}
          <span className="ppl-sub">{used ? 'Staat op ' + p.shares + (p.shares === 1 ? ' voorschot' : ' voorschotten') : 'Staat op geen voorschotten'}</span>
        </div>
        <div className="ppl-btns">
          <button type="button" className="ppl-btn" aria-label={'Aanpassen ' + p.name} disabled={busy} onClick={onEdit}>
            Aanpassen
          </button>
          <button type="button" className="ppl-btn ppl-btn--neg" aria-label={'Verwijderen ' + p.name} disabled={busy} aria-describedby={used ? 'ppl-used-' + p.id : undefined} onClick={onAskRemove}>
            Verwijderen
          </button>
        </div>
      </div>
      {used && (
        <p className="ppl-sub" id={'ppl-used-' + p.id}>
          Verwijderen lukt pas als {p.name} op geen enkel voorschot meer staat.
        </p>
      )}
      {p.senders.length > 0 && (
        <ul className="ppl-senders" aria-label={'Bankrekeningen van ' + p.name}>
          {p.senders.map((s) => (
            <li key={s.id}>
              <span>
                <Icon name="bank" size={14} stroke={2.2} /> <span className="mono">{s.iban}</span> <span className="ppl-sub">· herkend als betaling van {p.name}</span>
              </span>
              <button type="button" className="ppl-btn" aria-label={'Vergeet ' + s.iban + ' van ' + p.name} disabled={busy} onClick={() => onForget(s.id)}>
                Vergeet
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirming && (
        <div className="ppl-confirm" role="group" aria-label={p.name + ' verwijderen'}>
          <p>{p.name} verwijderen? Saldo vergeet dan ook de bankrekeningen die bij deze persoon horen.</p>
          {error && <FormError>{error}</FormError>}
          <SheetActions>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={onCancel}>
              Annuleren
            </button>
            <button type="button" className="btn btn--primary" data-autofocus disabled={busy} aria-busy={busy || undefined} onClick={onRemove}>
              Verwijder {p.name}
            </button>
          </SheetActions>
        </div>
      )}
    </>
  );
}

// Vorderingen (1.1, plan section 7): money advanced for others and what came back. A list per expense or per person, filtered on
// open or all, the repayments the server proposes ("Ja, koppelen" / "Nee": never applied by itself), a detail sheet per advance
// (VorderingenDetail.tsx) and the people of an account (ReceivablePeopleSheet). The server owns every figure; after any write the
// list is loaded again (and the shell, which counts the uncategorised rows). Members who only read see everything without actions.
// URL: `?weergave=persoon` (per person), `?toon=alles` (also the settled ones), `?uitgave=<transaction id>` (opens that advance once).
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { AdvanceEditor } from '../components/AdvanceEditor';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { ReceivablePeopleSheet } from '../components/ReceivablePeopleSheet';
import { ReminderSheet } from '../components/ReminderSheet';
import { delay, ErrorState, ScopeSwitch, SkelList, useTitle } from '../components/ui';
import { api, errorMessage, isAbort } from '../lib/api';
import { inScope } from '../lib/accounts';
import { eur, names } from '../lib/format';
import { reminderItemOf, type ReminderItem } from '../lib/receivableMessage';
import { byPerson, progress, type PersonGroup } from '../lib/receivables';
import type { Receivable, ReceivableLinkInput, ReceivablePersonRef, ReceivableShare, RepaymentProposal } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { useMutationGuard } from '../lib/useMutationGuard';
import { SegmentedControl } from '../ui';
import './Vorderingen.css';
import { ReceivableDetail } from './VorderingenDetail';
import { Bar, dayMonth, Initial, OFFLINE_TOAST, plural, StateChip } from './VorderingenParts';
import { Proposals } from './VorderingenProposals';

type View = 'uitgave' | 'persoon';
type Show = 'open' | 'alles';

export function Vorderingen() {
  useTitle('Vorderingen');
  const { scope, dataVersion, online, toast, refreshShell } = useApp();
  const [params, setParams] = useSearchParams();
  const view: View = params.get('weergave') === 'persoon' ? 'persoon' : 'uitgave';
  const show: Show = params.get('toon') === 'alles' ? 'alles' : 'open';
  const state = show === 'alles' ? 'all' : 'open';
  const want = params.get('uitgave');

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  // The list per scope and state; the answer carries its key, because useAsync keeps the last answer on screen while another one loads.
  const key = scope + '|' + state;
  const list = useAsync(async (signal) => ({ key, ...(await api.receivables({ scope, state }, signal)) }), [key, dataVersion], 'receivables:' + key);
  const data = list.data?.key === key ? list.data : undefined;
  const receivables = data?.receivables ?? [];

  // "Open" cannot tell "nothing yet" from "all repaid": with nothing open, one more request counts the settled ones too.
  const [rev, setRev] = useState(0);
  const openEmpty = !!data && state === 'open' && receivables.length === 0;
  const ek = openEmpty + '|' + scope + '|' + rev;
  const everything = useAsync(
    async (signal) => ({ ek, n: openEmpty ? (await api.receivables({ scope, state: 'all' }, signal)).receivables.length : 0 }),
    [ek, dataVersion],
  );
  const everythingCount = openEmpty && everything.data?.ek === ek ? everything.data.n : undefined;

  const accounts = useAsync((signal) => api.accounts(signal), [dataVersion], 'accounts');
  const editable = (accounts.data ?? []).filter((a) => a.type === 'current' && a.permission === 'edit' && inScope(a, scope));

  // The advance in the detail sheet is kept as the server last answered it: it stays right when a write makes it leave the Open list.
  const [detail, setDetail] = useState<Receivable | null>(null);
  const [adjust, setAdjust] = useState<Receivable | null>(null);
  const [people, setPeople] = useState(false);
  // "Stuur bericht" (CLAIM-5): the message sheet of one share or of all the open shares of a person. "Contactgegevens toevoegen" in it opens
  // the people sheet on that account (`peopleAccount`); `peopleRev` makes the message sheet read the contact details again after a change.
  const [reminder, setReminder] = useState<{ accountId: number; person: ReceivablePersonRef; items: ReminderItem[] } | null>(null);
  const [peopleAccount, setPeopleAccount] = useState<number | undefined>(undefined);
  const [peopleRev, setPeopleRev] = useState(0);
  const [busy, run] = useMutationGuard();

  const changed = () => {
    setRev((n) => n + 1);
    list.reload();
    refreshShell();
  };

  // `?uitgave=<transaction id>` (the entry on a transaction): open that advance once, then drop the parameter.
  useEffect(() => {
    if (!want) return;
    const drop = () => setParam('uitgave', null);
    const id = Number(want);
    if (!Number.isInteger(id) || id <= 0) {
      drop();
      return;
    }
    const ctl = new AbortController();
    api.receivableOf(id, ctl.signal).then(
      (r) => {
        setDetail(r);
        drop();
      },
      (e) => {
        if (isAbort(e)) return;
        toast(errorMessage(e));
        drop();
      },
    );
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);

  /**
   * Links cents of an incoming row to shares. No undo in the toast: unlinking stores a rejection (the pair is never proposed again),
   * which is not "back to before"; a wrong link is undone with "Ontkoppelen" in the detail, which says so.
   */
  const link = (transactionId: number, links: ReceivableLinkInput[], who: string) =>
    run(async () => {
      if (!online) {
        toast(OFFLINE_TOAST);
        return;
      }
      try {
        await api.linkRepayment(transactionId, links);
        toast('Gekoppeld aan ' + who);
      } catch (e) {
        toast(errorMessage(e));
      }
      changed();
    });

  const accept = (p: RepaymentProposal) =>
    link(
      p.transactionId,
      p.links.map((l) => ({ shareId: l.shareId, amount: l.amount })),
      names(p.links.map((l) => l.person.name)),
    );
  const other = (p: RepaymentProposal, s: ReceivableShare) => link(p.transactionId, [{ shareId: s.id, amount: Math.min(p.remaining, s.outstanding) }], s.person.name);
  /** "Nee": every share of the proposal is rejected, or a shared payment would come back with the shares that are left. */
  const reject = (p: RepaymentProposal) =>
    run(async () => {
      if (!online) {
        toast(OFFLINE_TOAST);
        return;
      }
      try {
        for (const l of p.links) await api.rejectProposal(p.transactionId, l.shareId);
        toast('Niet gekoppeld · Saldo stelt dit niet opnieuw voor');
      } catch (e) {
        toast(errorMessage(e));
      }
      changed();
    });

  const totals = data?.totals;
  const prog = totals ? progress({ owed: totals.owed, linked: totals.linked, paid: totals.paid }) : undefined;

  return (
    <div className="page vd-page">
      <header className="vd-head anim-fade">
        <div className="vd-head-title">
          <h1>Vorderingen</h1>
          <span className="vd-head-sub only-desktop">Wat je voor anderen betaalde en nog terugkrijgt</span>
        </div>
        {editable.length > 0 && (
          <button type="button" className="btn btn--secondary vd-people-btn" aria-haspopup="dialog" onClick={() => setPeople(true)}>
            <Icon name="people" size={18} stroke={2.2} />
            Personen
          </button>
        )}
      </header>
      <ScopeSwitch className="vd-scope anim-in" style={delay(30)} />
      <div className="vd-controls anim-in" style={delay(60)}>
        <SegmentedControl<View>
          aria-label="Weergave"
          options={[
            { value: 'uitgave', label: 'Per uitgave' },
            { value: 'persoon', label: 'Per persoon' },
          ]}
          value={view}
          onChange={(v) => setParam('weergave', v === 'persoon' ? 'persoon' : null)}
        />
        <SegmentedControl<Show>
          aria-label="Tonen"
          options={[
            { value: 'open', label: 'Open' },
            { value: 'alles', label: 'Alles' },
          ]}
          value={show}
          onChange={(v) => setParam('toon', v === 'alles' ? 'alles' : null)}
        />
      </div>

      {list.error && !data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !data ? (
        <SkelList rows={4} label="Vorderingen laden" />
      ) : receivables.length === 0 ? (
        <Empty show={show} everything={everythingCount} onShowAll={() => setParam('toon', 'alles')} />
      ) : (
        <>
          {totals && prog && (
            <section className="card vd-sum anim-in" aria-label="Samenvatting">
              <span className="label">Nog open</span>
              <span className="mono vd-sum-amt">{eur(totals.outstanding)}</span>
              <Bar now={prog.now} max={prog.max} text={prog.text} label="Terugbetaald, alle vorderingen" />
              <p className="vd-dim">
                {prog.line}
                {totals.forgiven > 0 && ' · ' + eur(totals.forgiven) + ' kwijtgescholden'}
              </p>
            </section>
          )}
          <Proposals proposals={data.proposals} receivables={receivables} busy={busy} onAccept={accept} onReject={reject} onOther={other} />
          {view === 'uitgave' ? (
            <PerExpense receivables={receivables} onOpen={setDetail} />
          ) : (
            <PerPerson
              groups={byPerson(receivables, { openOnly: show === 'open' })}
              onOpen={setDetail}
              onRemind={(g) =>
                setReminder({
                  accountId: g.accountId,
                  person: g.person,
                  items: openShares(g).map(({ receivable: r, share: s }) => reminderItemOf(r, s)),
                })
              }
            />
          )}
        </>
      )}

      {detail && (
        <ReceivableDetail
          key={detail.id}
          receivable={detail}
          onClose={() => setDetail(null)}
          onChanged={(r) => {
            setDetail(r);
            changed();
          }}
          onAdjust={() => setAdjust(detail)}
          onRemind={(s) => setReminder({ accountId: detail.accountId, person: s.person, items: [reminderItemOf(detail, s)] })}
        />
      )}
      {adjust && (
        <AdvanceEditor
          transactionId={adjust.transactionId}
          accountId={adjust.accountId}
          amount={adjust.amount}
          counterparty={adjust.counterparty}
          receivable={adjust}
          onClose={() => setAdjust(null)}
          onSaved={(r) => {
            setAdjust(null);
            setDetail(r);
            changed();
          }}
          onRemoved={() => {
            setAdjust(null);
            setDetail(null);
            changed();
          }}
        />
      )}
      {reminder && (
        <ReminderSheet
          accountId={reminder.accountId}
          person={reminder.person}
          items={reminder.items}
          reloadKey={peopleRev}
          onAddContacts={() => {
            setPeopleAccount(reminder.accountId);
            setPeople(true);
          }}
          onClose={() => setReminder(null)}
        />
      )}
      {people && editable.length > 0 && (
        <ReceivablePeopleSheet
          accounts={editable}
          accountId={peopleAccount ?? detail?.accountId}
          onClose={() => {
            setPeople(false);
            setPeopleAccount(undefined);
          }}
          onChanged={() => {
            setPeopleRev((n) => n + 1);
            changed();
          }}
        />
      )}
    </div>
  );
}

/** Nothing to list. `everything`: how many there are with the settled ones (undefined while that is counted, or when it is not asked). */
function Empty({ show, everything, onShowAll }: { show: Show; everything: number | undefined; onShowAll: () => void }) {
  if (show === 'open' && everything === undefined) return <SkelList rows={1} label="Vorderingen laden" />;
  const settled = show === 'open' && !!everything;
  return (
    <EmptyState
      visual={
        <span className="group-head-icon group-head-icon--pers" aria-hidden="true">
          <Icon name={settled ? 'check' : 'people'} size={17} stroke={2.2} />
        </span>
      }
      title={settled ? 'Alles is terugbetaald' : 'Nog geen vorderingen'}
      description={
        settled
          ? 'Er staat niets meer open.'
          : 'Betaalde je iets voor anderen? Open de uitgave bij Transacties en kies Geld voorgeschoten. Saldo houdt dan bij wie nog moet terugbetalen.'
      }
      actions={
        settled ? (
          <button type="button" className="btn btn--secondary" onClick={onShowAll}>
            Toon alles
          </button>
        ) : (
          <Link className="btn btn--secondary" to="/transacties">
            Naar Transacties
          </Link>
        )
      }
    />
  );
}

function PerExpense({ receivables, onOpen }: { receivables: Receivable[]; onOpen: (r: Receivable) => void }) {
  return (
    <ul className="vd-list anim-in" aria-label="Uitgaven met voorgeschoten geld" style={delay(90)}>
      {receivables.map((r) => {
        const prog = progress({ owed: r.owed, linked: r.linked, paid: r.paid });
        const open = r.outstanding > 0;
        return (
          <li key={r.id}>
            <button type="button" className="vd-row" onClick={() => onOpen(r)}>
              <Initial name={r.counterparty} />
              <span className="vd-row-main">
                <span className="vd-row-title">{r.counterparty}</span>
                <span className="vd-row-sub">
                  {dayMonth(r.bookingDate)} · {names(r.shares.map((s) => s.person.name))}
                </span>
                <Bar now={prog.now} max={prog.max} text={prog.text} label={'Terugbetaald voor ' + r.counterparty} />
              </span>
              <span className="vd-row-end">
                {open ? (
                  <>
                    <span className="mono vd-row-amt">{eur(r.outstanding)}</span>
                    <span className="vd-row-sub">nog open</span>
                  </>
                ) : (
                  <span className="chip chip--ok">{r.forgiven > 0 ? 'Afgesloten' : 'Terugbetaald'}</span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The shares of a person that an editor can still ask money for: money open, on an advance the viewer may change (read-only members get none). */
const openShares = (g: PersonGroup) => g.shares.filter(({ receivable: r, share: s }) => r.canEdit && s.outstanding > 0);

function PerPerson({ groups, onOpen, onRemind }: { groups: PersonGroup[]; onOpen: (r: Receivable) => void; onRemind: (g: PersonGroup) => void }) {
  return (
    <ul className="vd-list vd-list--people anim-in" aria-label="Personen met voorgeschoten geld" style={delay(90)}>
      {groups.map((g) => {
        const prog = progress({ owed: g.owed, linked: g.linked, paid: g.paid });
        const canRemind = g.outstanding > 0 && openShares(g).length > 0;
        return (
          <li key={g.person.id} className="vd-person">
            <div className="vd-person-head">
              <Initial name={g.person.name} />
              <div className="vd-row-main">
                <h2 className="vd-row-title">{g.person.name}</h2>
                <span className="vd-row-sub">{plural(g.expenses, 'uitgave', 'uitgaven')}</span>
              </div>
              <span className="vd-row-end">
                {g.outstanding > 0 ? (
                  <>
                    <span className="mono vd-row-amt">{eur(g.outstanding)}</span>
                    <span className="vd-row-sub">nog open</span>
                  </>
                ) : (
                  <span className="chip chip--ok">Afgerond</span>
                )}
              </span>
            </div>
            <Bar now={prog.now} max={prog.max} text={prog.text} label={'Terugbetaald door ' + g.person.name} />
            {canRemind && (
              <button type="button" className="btn btn--secondary vd-remind" aria-label={'Stuur bericht aan ' + g.person.name} aria-haspopup="dialog" data-key={'remind-' + g.person.id} onClick={() => onRemind(g)}>
                <Icon name="message" size={16} stroke={2.2} />
                Stuur bericht
              </button>
            )}
            <ul className="vd-person-shares" aria-label={'Uitgaven van ' + g.person.name}>
              {g.shares.map(({ receivable: r, share: s }) => (
                <li key={s.id}>
                  <button type="button" className="vd-share-row" onClick={() => onOpen(r)}>
                    <span className="vd-row-main">
                      <span className="vd-row-title">{r.counterparty}</span>
                      <span className="vd-row-sub">{dayMonth(r.bookingDate)}</span>
                    </span>
                    {s.state === 'open' ? (
                      // The amount is what is still open; the line under it says so (and of how much, once part is repaid).
                      <span className="vd-row-end">
                        <span className="mono vd-row-amt">{eur(s.outstanding)}</span>
                        <span className="vd-row-sub">{s.outstanding < s.amount ? 'nog open van ' + eur(s.amount) : 'nog open'}</span>
                      </span>
                    ) : (
                      <>
                        <StateChip share={s} />
                        <span className="mono vd-row-amt">{eur(s.amount)}</span>
                      </>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

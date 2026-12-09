// Vorderingen (1.1-8): the list per expense and per person with Open and Alles, the proposals ("Ja, koppelen" links exactly the
// server's shares, "Nee" rejects every share of a shared payment), the detail with its confirmations, and a member who only reads.
// The API is stubbed per call; invented names only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../lib/api';
import { eur } from '../lib/format';
import type { Receivable, ReceivableList, ReceivablePerson, ReceivableQuery, ReceivableShare, RepaymentProposal } from '../lib/types';
import { asMember, renderAt, stubApi, ZICHT } from '../test/helpers';

const share = (id: number, person: { id: number; name: string }, amount: number, over: Partial<ReceivableShare> = {}): ReceivableShare => ({
  id,
  person,
  amount,
  linked: 0,
  paid: 0,
  forgiven: 0,
  outstanding: amount,
  state: 'open',
  settlement: null,
  links: [],
  ...over,
});
const ANNA = { id: 1, name: 'Anna' };
const BRAM = { id: 2, name: 'Bram' };

/** € 30,00 at a restaurant, the payer takes part: Anna and Bram owe € 10,00 each. */
const RESTAURANT: Receivable = {
  id: 7,
  transactionId: 50,
  accountId: 1,
  bookingDate: '2026-11-17',
  counterparty: 'Restaurant De Gans',
  amount: -3000,
  mode: 'equal',
  payerIncluded: true,
  owed: 2000,
  ownShare: 1000,
  ownExpense: 1000,
  linked: 0,
  paid: 0,
  forgiven: 0,
  outstanding: 2000,
  canEdit: true,
  shares: [share(11, ANNA, 1000), share(12, BRAM, 1000)],
};
/** € 12,00 at a pizzeria, Anna repaid her € 4,00 already. */
const PIZZA: Receivable = {
  id: 8,
  transactionId: 51,
  accountId: 1,
  bookingDate: '2026-11-03',
  counterparty: 'Pizzeria Roma',
  amount: -1200,
  mode: 'equal',
  payerIncluded: true,
  owed: 400,
  ownShare: 800,
  ownExpense: 800,
  linked: 400,
  paid: 0,
  forgiven: 0,
  outstanding: 0,
  canEdit: true,
  shares: [share(21, ANNA, 400, { linked: 400, outstanding: 0, state: 'repaid', links: [{ id: 5, transactionId: 80, bookingDate: '2026-11-05', counterparty: 'Anna Peeters', amount: 400, source: 'auto' }] })],
};

const PROPOSAL: RepaymentProposal = {
  transactionId: 90,
  accountId: 1,
  bookingDate: '2026-11-20',
  counterparty: 'Anna Peeters',
  amount: 1000,
  remaining: 1000,
  evidence: 'sender',
  links: [{ shareId: 11, receivableId: 7, person: ANNA, amount: 1000 }],
  rest: 0,
};
/** One payment of € 20,00 that covers both shares: it is rejected per share. */
const SHARED: RepaymentProposal = {
  ...PROPOSAL,
  evidence: 'combined',
  amount: 2000,
  remaining: 2000,
  links: [
    { shareId: 11, receivableId: 7, person: ANNA, amount: 1000 },
    { shareId: 12, receivableId: 7, person: BRAM, amount: 1000 },
  ],
};

const totalsOf = (rs: Receivable[]) => ({
  owed: rs.reduce((a, r) => a + r.owed, 0),
  linked: rs.reduce((a, r) => a + r.linked, 0),
  paid: rs.reduce((a, r) => a + r.paid, 0),
  forgiven: rs.reduce((a, r) => a + r.forgiven, 0),
  outstanding: rs.reduce((a, r) => a + r.outstanding, 0),
});

/** The server's list: `open` leaves out the receivables that are settled, `all` has them. */
function answer(all: Receivable[], proposals: RepaymentProposal[]) {
  return (q: ReceivableQuery = {}): ReceivableList => {
    const receivables = structuredClone(q.state === 'all' ? all : all.filter((r) => r.outstanding > 0));
    return { receivables, proposals: structuredClone(proposals), totals: totalsOf(receivables) };
  };
}

function setup(all: Receivable[] = [RESTAURANT, PIZZA], proposals: RepaymentProposal[] = [PROPOSAL], accounts = [ZICHT]) {
  stubApi({ accounts });
  const list = answer(all, proposals);
  return {
    receivables: vi.spyOn(api, 'receivables').mockImplementation(async (q) => list(q)),
    people: vi.spyOn(api, 'receivablePeople').mockResolvedValue({ people: [] }),
    link: vi.spyOn(api, 'linkRepayment').mockResolvedValue({ receivables: [] }),
    reject: vi.spyOn(api, 'rejectProposal').mockResolvedValue(null),
    settle: vi.spyOn(api, 'settleShare'),
    unsettle: vi.spyOn(api, 'unsettleShare'),
  };
}

const expensesList = () => screen.findByRole('list', { name: 'Uitgaven met voorgeschoten geld' });
const radio = (name: string) => screen.getByRole('radio', { name });

describe('Vorderingen: the list', () => {
  it('shows the open advances, then the settled ones under Alles, and groups them per person', async () => {
    const s = setup();
    renderAt('/vorderingen');

    // Open: the restaurant with what is still owed; the settled pizzeria is not asked for.
    const list = await expensesList();
    expect(within(list).getByText('Restaurant De Gans')).toBeTruthy();
    expect(within(list).getByText(eur(2000))).toBeTruthy();
    expect(within(list).queryByText('Pizzeria Roma')).toBeNull();
    expect(screen.getByRole('region', { name: 'Samenvatting' }).textContent).toContain(eur(2000));
    expect(s.receivables).toHaveBeenCalledWith(expect.objectContaining({ state: 'open' }), expect.anything());

    // Alles: also the settled one, with its state in words.
    fireEvent.click(radio('Alles'));
    await within(await expensesList()).findByText('Pizzeria Roma');
    expect(s.receivables).toHaveBeenCalledWith(expect.objectContaining({ state: 'all' }), expect.anything());
    expect(within(await expensesList()).getByText('Terugbetaald')).toBeTruthy();

    // Per persoon: Anna stands on two expenses, Bram on one.
    fireEvent.click(radio('Per persoon'));
    const people = await screen.findByRole('list', { name: 'Personen met voorgeschoten geld' });
    const anna = within(people).getByRole('heading', { name: 'Anna' }).closest('li')!;
    expect(within(anna).getByText('2 uitgaven')).toBeTruthy();
    expect(within(anna).getByText('Terugbetaald')).toBeTruthy();
    const bram = within(people).getByRole('heading', { name: 'Bram' }).closest('li')!;
    expect(within(bram).getByText('1 uitgave')).toBeTruthy();
    // The header and the row each show the open amount with 'nog open' under it; no chip repeats it.
    expect(within(bram).getAllByText(eur(1000))).toHaveLength(2);
    expect(within(bram).getAllByText('nog open')).toHaveLength(2);
    expect(within(bram).queryByText(/^Open/)).toBeNull();
  });

  it('tells nothing-yet from all-repaid when nothing is open', async () => {
    setup([PIZZA], []);
    renderAt('/vorderingen');
    expect(await screen.findByRole('heading', { name: 'Alles is terugbetaald' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Toon alles' }));
    await within(await expensesList()).findByText('Pizzeria Roma');
  });

  it('asks to add an advance when there is none at all', async () => {
    setup([], []);
    renderAt('/vorderingen');
    expect(await screen.findByRole('heading', { name: 'Nog geen vorderingen' })).toBeTruthy();
  });
});

describe('Vorderingen: proposals', () => {
  it('says why a repayment is proposed and links it only on "Ja, koppelen", with the server\'s shares and nothing else', async () => {
    const s = setup();
    renderAt('/vorderingen');

    const card = await screen.findByRole('group', { name: 'Anna Peeters stuurde ' + eur(1000) });
    expect(within(card).getByText('Zelfde afzender als eerder')).toBeTruthy();
    expect(within(card).getByText('Restaurant De Gans')).toBeTruthy();
    // Nothing is applied by itself.
    expect(s.link).not.toHaveBeenCalled();
    const loaded = s.receivables.mock.calls.length;

    fireEvent.click(within(card).getByRole('button', { name: 'Ja, koppelen' }));
    // Only shareId and amount: the server refuses the other fields of a proposal's link.
    await waitFor(() => expect(s.link).toHaveBeenCalledWith(90, [{ shareId: 11, amount: 1000 }]));
    // The list is loaded again after the write.
    await waitFor(() => expect(s.receivables.mock.calls.length).toBeGreaterThan(loaded));
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('Gekoppeld aan Anna'));
  });

  it('rejects every share of a shared payment on "Nee"', async () => {
    const s = setup([RESTAURANT, PIZZA], [SHARED]);
    renderAt('/vorderingen');

    const card = await screen.findByRole('group', { name: 'Anna Peeters stuurde ' + eur(2000) });
    expect(within(card).getByText('Gedeelde betaling')).toBeTruthy();
    const loaded = s.receivables.mock.calls.length;
    fireEvent.click(within(card).getByRole('button', { name: 'Nee' }));

    await waitFor(() => expect(s.reject).toHaveBeenCalledTimes(2));
    expect(s.reject).toHaveBeenCalledWith(90, 11);
    expect(s.reject).toHaveBeenCalledWith(90, 12);
    expect(s.link).not.toHaveBeenCalled();
    await waitFor(() => expect(s.receivables.mock.calls.length).toBeGreaterThan(loaded));
  });
});

describe('Vorderingen: the detail', () => {
  it('forgives only after a confirmation that names the original date, and loads the list again', async () => {
    const s = setup([RESTAURANT], []);
    const forgiven: Receivable = {
      ...RESTAURANT,
      forgiven: 1000,
      ownExpense: 2000,
      outstanding: 1000,
      shares: [share(11, ANNA, 1000, { forgiven: 1000, outstanding: 0, state: 'forgiven', settlement: { kind: 'forgiven', amount: 1000, createdAt: '2026-11-21T10:00:00+01:00' } }), share(12, BRAM, 1000)],
    };
    s.settle.mockResolvedValue(forgiven);
    s.unsettle.mockResolvedValue(RESTAURANT);
    renderAt('/vorderingen');

    fireEvent.click(within(await expensesList()).getByRole('button', { name: /Restaurant De Gans/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Restaurant De Gans' });
    fireEvent.click(within(sheet).getByRole('button', { name: /Kwijtschelden.*Anna/ }));

    // The confirmation says what happens: the unpaid part becomes an own expense on the original date, earlier months change.
    const confirm = await screen.findByRole('dialog', { name: 'Kwijtschelden?' });
    expect(confirm.textContent).toContain(eur(1000) + ' telt dan als jouw uitgave op 17 november 2026');
    expect(confirm.textContent).toContain('Eerdere maanden');
    expect(s.settle).not.toHaveBeenCalled();
    const loaded = s.receivables.mock.calls.length;

    fireEvent.click(within(confirm).getByRole('button', { name: 'Kwijtschelden' }));
    await waitFor(() => expect(s.settle).toHaveBeenCalledWith(11, 'forgiven'));
    await waitFor(() => expect(s.receivables.mock.calls.length).toBeGreaterThan(loaded));

    // The sheet stays on the server's answer and offers the undo.
    const after = await screen.findByRole('dialog', { name: 'Restaurant De Gans' });
    fireEvent.click(await within(after).findByRole('button', { name: /Ongedaan maken.*Anna/ }));
    await waitFor(() => expect(s.unsettle).toHaveBeenCalledWith(11));
  });
});

describe('Vorderingen: linking a payment by hand', () => {
  const openPicker = async () => {
    const sheet = await screen.findByRole('dialog', { name: 'Restaurant De Gans' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Koppel een betaling voor Anna' }));
    return screen.findByRole('dialog', { name: 'Koppel een betaling' });
  };
  const CAND = { transactionId: 90, accountId: 1, bookingDate: '2026-11-20', counterparty: 'Anna Peeters', amount: 1000, remaining: 1000 };

  it('offers the actions of an open share as buttons: link (main), mark as paid, forgive', async () => {
    setup([RESTAURANT], []);
    renderAt('/vorderingen');
    fireEvent.click(within(await expensesList()).getByRole('button', { name: /Restaurant De Gans/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Restaurant De Gans' });
    const link = within(sheet).getByRole('button', { name: 'Koppel een betaling voor Anna' });
    expect(link.className).toContain('btn--primary');
    expect(link.getAttribute('data-key')).toBe('pick-11');
    expect(within(sheet).getByRole('button', { name: 'Markeer als betaald voor Anna' }).className).toContain('btn--secondary');
    expect(within(sheet).getByRole('button', { name: 'Kwijtschelden voor Anna' }).getAttribute('data-key')).toBe('forgiven-11');
    expect(within(sheet).getByRole('button', { name: 'Voorschot aanpassen' }).className).toContain('btn--secondary');
    expect(within(sheet).getByRole('link', { name: 'Bekijk transactie' }).getAttribute('href')).toBe('/transacties?rekening=1&periode=2026-11');
  });

  it('says that anyone may have paid and leads to the recent transactions of the account, under a list and when nothing fits', async () => {
    setup([RESTAURANT], []);
    const cands = vi.spyOn(api, 'repaymentCandidates').mockResolvedValue({ items: [CAND] });
    renderAt('/vorderingen');
    fireEvent.click(within(await expensesList()).getByRole('button', { name: /Restaurant De Gans/ }));
    let picker = await openPicker();
    expect(await within(picker).findByRole('list', { name: 'Betalingen' })).toBeTruthy();
    expect(within(picker).getByText(/De betaler hoeft niet Anna zelf te zijn.*iemand anders voor Anna betaalde/)).toBeTruthy();
    expect(within(picker).getByText('Staat de betaling er niet bij?')).toBeTruthy();
    expect(within(picker).getByRole('link', { name: 'Bekijk recente transacties' }).getAttribute('href')).toBe('/transacties?rekening=1');

    // Nothing fits: the same way out, under the old text.
    cands.mockResolvedValue({ items: [] });
    fireEvent.click(within(picker).getAllByRole('button', { name: 'Terug' })[0]);
    picker = await openPicker();
    expect(await within(picker).findByText(/Er is geen betaling die hierbij past/)).toBeTruthy();
    expect(within(picker).getByText(/De betaler hoeft niet Anna zelf te zijn/)).toBeTruthy();
    expect(within(picker).getByRole('link', { name: 'Bekijk recente transacties' }).getAttribute('href')).toBe('/transacties?rekening=1');
    expect(within(picker).queryByText('Staat de betaling er niet bij?')).toBeNull();
  });
});

describe('Vorderingen: the people', () => {
  const person = (id: number, name: string, shares: number, over: Partial<ReceivablePerson> = {}): ReceivablePerson => ({ id, accountId: 1, name, phone: null, email: null, shares, senders: [], ...over });

  it('shows the refusal of the server for a person with shares, removes one without, forgets a sender and clears a phone number with null', async () => {
    const s = setup();
    s.people.mockResolvedValue({ people: [person(1, 'Anna', 2, { phone: '0470 12 34 56', senders: [{ id: 4, iban: 'BE68 •••• •••• 4821' }] }), person(3, 'Chris', 0)] });
    const remove = vi.spyOn(api, 'removeReceivablePerson').mockResolvedValue(null);
    const forget = vi.spyOn(api, 'forgetReceivableSender').mockResolvedValue(null);
    const update = vi.spyOn(api, 'updateReceivablePerson').mockImplementation(async (_a, id, patch) => person(id, patch.name ?? '', 2));
    renderAt('/vorderingen');

    fireEvent.click(await screen.findByRole('button', { name: 'Personen' }));
    const sheet = await screen.findByRole('dialog', { name: 'Personen' });
    // Anna stands on two advances: the row says so, and the server's refusal shows when removal is tried anyway.
    fireEvent.click(await within(sheet).findByRole('button', { name: /Verwijderen Anna/ }));
    expect(within(sheet).getByText(/Verwijderen lukt pas als Anna op geen enkel voorschot meer staat/)).toBeTruthy();
    remove.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Anna staat nog op 2 voorschotten.'));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Verwijder Anna' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(1, 1));
    expect(await within(sheet).findByText('Anna staat nog op 2 voorschotten.')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Annuleren' }));

    fireEvent.click(within(sheet).getByRole('button', { name: /Vergeet BE68/ }));
    await waitFor(() => expect(forget).toHaveBeenCalledWith(1, 1, 4));

    fireEvent.click(within(sheet).getByRole('button', { name: /Aanpassen Anna/ }));
    fireEvent.change(within(sheet).getByLabelText('Telefoon (optioneel)'), { target: { value: '' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, 1, { name: 'Anna', phone: null, email: null }));

    // Chris stands on nothing: removed after a confirmation.
    fireEvent.click(await within(sheet).findByRole('button', { name: /Verwijderen Chris/ }));
    expect(remove).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Verwijder Chris' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(1, 3));
  });
});

describe('Vorderingen: a member who only reads', () => {
  it('sees the advances without any action', async () => {
    const readOnly = { ...RESTAURANT, canEdit: false };
    const s = setup([readOnly], [], [asMember('read')]);
    renderAt('/vorderingen');

    const row = within(await expensesList()).getByRole('button', { name: /Restaurant De Gans/ });
    expect(screen.queryByRole('button', { name: 'Personen' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Ja, koppelen/ })).toBeNull();

    fireEvent.click(row);
    const sheet = await screen.findByRole('dialog', { name: 'Restaurant De Gans' });
    expect(within(sheet).getByText('Alleen lezen')).toBeTruthy();
    expect(within(sheet).getByText('Anna')).toBeTruthy();
    for (const name of [/Kwijtschelden/, /Markeer als betaald/, /Koppel een betaling/, /Voorschot aanpassen/, /Ontkoppelen/]) {
      expect(within(sheet).queryByRole('button', { name })).toBeNull();
    }
    expect(s.settle).not.toHaveBeenCalled();
  });
});

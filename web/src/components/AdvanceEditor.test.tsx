// The "Geld voorgeschoten" editor (1.1-9): the equal division with its +1 ct, the payer's share, a custom division that is too
// much, a person added inline, and changing or removing a saved advance. The API is stubbed per call; invented names only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../app/AppContext';
import { api, ApiError } from '../lib/api';
import type { Receivable, ReceivablePerson } from '../lib/types';
import { ME, stubApi } from '../test/helpers';
import { AdvanceEditor, type AdvanceEditorProps } from './AdvanceEditor';

const person = (id: number, name: string): ReceivablePerson => ({ id, name, phone: null, email: null, shares: 0, senders: [] });
const PEOPLE = [person(1, 'Anna'), person(2, 'Bram'), person(3, 'Chris')];

const share = (id: number, name: string, amount: number, links: Receivable['shares'][number]['links'] = []) => ({
  id,
  person: { id, name },
  amount,
  linked: links.reduce((a, l) => a + l.amount, 0),
  paid: 0,
  forgiven: 0,
  outstanding: amount - links.reduce((a, l) => a + l.amount, 0),
  state: 'open' as const,
  links,
});
/** An advance of € 10,00 for Anna, Bram and Chris (3,34 / 3,33 / 3,33), the payer takes no part. */
const SAVED = (links: Receivable['shares'][number]['links'] = []): Receivable => ({
  id: 7,
  transactionId: 50,
  accountId: 1,
  bookingDate: '2026-11-17',
  counterparty: 'Restaurant De Gans',
  amount: -1000,
  mode: 'equal',
  payerIncluded: false,
  owed: 1000,
  ownShare: 0,
  ownExpense: 0,
  linked: links.reduce((a, l) => a + l.amount, 0),
  paid: 0,
  forgiven: 0,
  outstanding: 1000,
  canEdit: true,
  shares: [share(1, 'Anna', 334, links), share(2, 'Bram', 333), share(3, 'Chris', 333)],
});

function setup(props: Partial<AdvanceEditorProps> = {}, people: ReceivablePerson[] = PEOPLE) {
  stubApi();
  const spies = {
    people: vi.spyOn(api, 'receivablePeople').mockResolvedValue({ people: structuredClone(people) }),
    save: vi.spyOn(api, 'saveReceivable').mockImplementation(async (id) => ({ ...SAVED(), transactionId: id })),
    remove: vi.spyOn(api, 'removeReceivable').mockResolvedValue(null),
    add: vi.spyOn(api, 'addReceivablePerson').mockImplementation(async (_account, body) => ({ ...person(9, body.name), phone: body.phone ?? null, email: body.email ?? null })),
  };
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const onRemoved = vi.fn();
  render(
    <AppProvider me={ME}>
      <AdvanceEditor transactionId={50} accountId={1} amount={-1000} counterparty="Restaurant De Gans" onClose={onClose} onSaved={onSaved} onRemoved={onRemoved} {...props} />
    </AppProvider>,
  );
  return { ...spies, onClose, onSaved, onRemoved };
}

const check = async (name: string) => fireEvent.click(await screen.findByRole('checkbox', { name }));
const rows = () => within(screen.getByRole('list', { name: 'Verdeling per persoon' })).getAllByRole('listitem').map((li) => li.textContent);
const own = () => document.querySelector('.adv-own')?.textContent;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement;

describe('AdvanceEditor', () => {
  it('divides € 10,00 equally over three people: 3,34 with a +1 ct marker, then 3,33 twice, and the payer keeps nothing', async () => {
    const s = setup();
    expect(screen.getByRole('dialog', { name: 'Geld voorgeschoten' })).toBeTruthy();
    // Nobody chosen yet: the way to go on is explained and Opslaan waits.
    await screen.findByRole('checkbox', { name: 'Anna' });
    expect(screen.getByText('Kies minstens één persoon.')).toBeTruthy();
    expect(save().disabled).toBe(true);
    // Focus is on the first person once they are loaded.
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Anna' }));

    await check('Anna');
    await check('Bram');
    await check('Chris');
    expect(rows()).toEqual(['Anna€ 3,34(+1 ct)', 'Bram€ 3,33', 'Chris€ 3,33']);
    expect(own()).toContain('Jouw deel');
    expect(own()).toContain('€ 0,00');
    expect(own()).toContain('telt als uitgave');

    fireEvent.click(save());
    await waitFor(() => expect(s.onSaved).toHaveBeenCalledTimes(1));
    expect(s.save).toHaveBeenCalledWith(50, {
      mode: 'equal',
      payerIncluded: false,
      shares: [
        { personId: 1, amount: 334 },
        { personId: 2, amount: 333 },
        { personId: 3, amount: 333 },
      ],
    });
  });

  it('keeps the rest as "Jouw deel": € 10,00 of € 12,00 gives 2,00, and with the payer in the division € 3,00 each', async () => {
    const s = setup({ amount: -1200 });
    await check('Anna');
    await check('Bram');
    await check('Chris');
    expect(screen.getByLabelText('Voorgeschoten bedrag')).toBeTruthy();
    type('Voorgeschoten bedrag', '10,00');
    expect(rows()).toEqual(['Anna€ 3,34(+1 ct)', 'Bram€ 3,33', 'Chris€ 3,33']);
    expect(own()).toContain('€ 2,00');

    // Too much for the row: red, and no save.
    type('Voorgeschoten bedrag', '13,00');
    expect(own()).toContain('Te veel verdeeld');
    expect(save().disabled).toBe(true);

    // The payer takes a share: the whole amount is divided over four, the amount field goes away.
    fireEvent.click(screen.getByRole('switch', { name: /Ik betaal ook een deel/ }));
    expect(screen.queryByLabelText('Voorgeschoten bedrag')).toBeNull();
    expect(rows()).toEqual(['Anna€ 3,00', 'Bram€ 3,00', 'Chris€ 3,00']);
    expect(own()).toContain('€ 3,00');
    fireEvent.click(save());
    await waitFor(() => expect(s.save).toHaveBeenCalled());
    expect(s.save.mock.calls[0][1]).toEqual({
      mode: 'equal',
      payerIncluded: true,
      shares: [
        { personId: 1, amount: 300 },
        { personId: 2, amount: 300 },
        { personId: 3, amount: 300 },
      ],
    });
  });

  it('blocks Opslaan when the typed amounts are together more than the row, and sends them in the order chosen otherwise', async () => {
    const s = setup();
    await check('Bram');
    await check('Anna');
    fireEvent.click(screen.getByRole('radio', { name: 'Zelf invullen' }));
    // It starts from the equal division on screen, in the order chosen.
    expect((screen.getByLabelText('Bedrag van Bram') as HTMLInputElement).value).toBe('5,00');
    expect((screen.getByLabelText('Bedrag van Anna') as HTMLInputElement).value).toBe('5,00');
    type('Bedrag van Bram', '7,00');
    expect(own()).toContain('Te veel verdeeld');
    expect(own()).toContain('€ 2,00');
    expect(save().disabled).toBe(true);
    fireEvent.click(save());
    expect(s.save).not.toHaveBeenCalled();

    type('Bedrag van Bram', '6,00');
    type('Bedrag van Anna', '2,50');
    expect(own()).toContain('Jouw deel');
    expect(own()).toContain('€ 1,50');
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(s.save).toHaveBeenCalledWith(50, { mode: 'custom', payerIncluded: false, shares: [{ personId: 2, amount: 600 }, { personId: 1, amount: 250 }] }));
  });

  it('adds a person inline (phone and e-mail only when filled in), picks them at once, and shows a refusal of the server', async () => {
    const s = setup({}, []);
    // Nobody in this account yet: the form to add one is open and has the focus.
    const name = await screen.findByLabelText('Naam');
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect((screen.getByRole('button', { name: 'Toevoegen' }) as HTMLButtonElement).disabled).toBe(true);

    type('Naam', 'Dirk');
    type('Telefoon (optioneel)', '+32 000 00 00 00');
    s.add.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Dit telefoonnummer klopt niet.'));
    fireEvent.click(screen.getByRole('button', { name: 'Toevoegen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Dit telefoonnummer klopt niet.');
    expect(screen.queryByRole('checkbox', { name: 'Dirk' })).toBeNull();

    type('Telefoon (optioneel)', '');
    fireEvent.click(screen.getByRole('button', { name: 'Toevoegen' }));
    expect(((await screen.findByRole('checkbox', { name: 'Dirk' })) as HTMLInputElement).checked).toBe(true);
    expect(s.add).toHaveBeenLastCalledWith(1, { name: 'Dirk' });
    expect(rows()).toEqual(['Dirk€ 10,00']);
    expect(screen.queryByLabelText('Naam')).toBeNull();
    // The way to add somebody else is back, and has the focus.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Persoon toevoegen' })));
  });

  it('shows the message of the server and keeps the sheet when a save is refused', async () => {
    const s = setup();
    s.save.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Anna betaalde al € 3,00 terug.'));
    await check('Anna');
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toBe('Anna betaalde al € 3,00 terug.');
    expect(s.onSaved).not.toHaveBeenCalled();
    expect(save().disabled).toBe(false);
  });

  it('opens a saved advance as it was, and removes it after a confirmation', async () => {
    const s = setup({ receivable: SAVED() });
    expect(((await screen.findByRole('checkbox', { name: 'Chris' })) as HTMLInputElement).checked).toBe(true);
    expect(rows()).toEqual(['Anna€ 3,34(+1 ct)', 'Bram€ 3,33', 'Chris€ 3,33']);
    expect((screen.getByLabelText('Voorgeschoten bedrag') as HTMLInputElement).value).toBe('10,00');

    fireEvent.click(screen.getByRole('button', { name: 'Voorschot verwijderen' }));
    expect(screen.getByRole('heading', { name: 'Voorschot verwijderen?' })).toBeTruthy();
    // Back to the form, then through the confirmation.
    fireEvent.click(screen.getByRole('button', { name: 'Annuleren' }));
    expect(screen.getByRole('heading', { name: 'Geld voorgeschoten' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Voorschot verwijderen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(s.onRemoved).toHaveBeenCalledTimes(1));
    expect(s.remove).toHaveBeenCalledWith(50);
  });

  it('does not offer to remove an advance that has a repayment linked', async () => {
    const link = { id: 3, transactionId: 61, bookingDate: '2026-11-18', counterparty: 'Anna P.', amount: 100, source: 'manual' as const };
    setup({ receivable: SAVED([link]) });
    await screen.findByRole('checkbox', { name: 'Anna' });
    expect(screen.queryByRole('button', { name: 'Voorschot verwijderen' })).toBeNull();
    expect(screen.getByText('Ontkoppel eerst de terugbetalingen om het voorschot te verwijderen.')).toBeTruthy();
  });
});

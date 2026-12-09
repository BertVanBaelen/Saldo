// "Koppel aan vordering" (1.1): the open shares of the payment's own account, the amount capped at what is left of both, the exact
// link the server gets, and what shows when there is nothing to link or the server refuses. The API is stubbed per call; invented names only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../app/AppContext';
import { api, ApiError } from '../lib/api';
import type { Receivable, ReceivableList, ReceivableShare } from '../lib/types';
import { ME, stubApi } from '../test/helpers';
import { LinkToReceivable, type LinkToReceivableProps } from './LinkToReceivable';

const share = (id: number, name: string, amount: number, over: Partial<ReceivableShare> = {}): ReceivableShare => ({
  id,
  person: { id, name },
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
const receivable = (id: number, counterparty: string, bookingDate: string, shares: ReceivableShare[], accountId = 1): Receivable => ({
  id,
  transactionId: 50 + id,
  accountId,
  bookingDate,
  counterparty,
  amount: -3000,
  mode: 'equal',
  payerIncluded: true,
  owed: shares.reduce((a, s) => a + s.amount, 0),
  ownShare: 1000,
  ownExpense: 1000,
  linked: 0,
  paid: 0,
  forgiven: 0,
  outstanding: shares.reduce((a, s) => a + s.outstanding, 0),
  canEdit: true,
  shares,
});

/** Anna and Bram owe € 10,00 each on 17 November; Chris was forgiven. A later expense (25 November) and another account's share must not show. */
const RESTAURANT = receivable(7, 'Restaurant De Gans', '2026-11-17', [
  share(11, 'Anna', 1000),
  share(12, 'Bram', 1000),
  share(13, 'Chris', 1000, { forgiven: 1000, outstanding: 0, state: 'forgiven', settlement: { kind: 'forgiven', amount: 1000, createdAt: '2026-11-18T10:00:00+01:00' } }),
]);
const LATER = receivable(8, 'Pizzeria Roma', '2026-11-25', [share(21, 'Dora', 500)]);
const ELSEWHERE = receivable(9, 'Camping Zon', '2026-11-10', [share(31, 'Eva', 700)], 2);

function setup(receivables: Receivable[] = [RESTAURANT, LATER, ELSEWHERE], props: Partial<LinkToReceivableProps> = {}) {
  stubApi();
  const spies = {
    receivables: vi.spyOn(api, 'receivables').mockImplementation(async () => ({ receivables: structuredClone(receivables), proposals: [], totals: { outstanding: 0, owed: 0, linked: 0, paid: 0, forgiven: 0 } }) satisfies ReceivableList),
    link: vi.spyOn(api, 'linkRepayment').mockResolvedValue({ receivables: [] }),
  };
  const onClose = vi.fn();
  const onLinked = vi.fn();
  render(
    <AppProvider me={ME}>
      <MemoryRouter>
        <LinkToReceivable transactionId={60} accountId={1} bookingDate="2026-11-20" counterparty="Anna Peeters" amount={2500} remaining={2500} onClose={onClose} onLinked={onLinked} {...props} />
      </MemoryRouter>
    </AppProvider>,
  );
  return { ...spies, onClose, onLinked };
}

const options = async () => within(await screen.findByRole('list', { name: 'Open vorderingen' })).getAllByRole('listitem');

describe('LinkToReceivable', () => {
  it('lists the open shares of the payment\'s account, each with its amount and expense, and leaves out settled, later and other-account ones', async () => {
    const s = setup();
    expect(screen.getByRole('dialog', { name: 'Koppel aan vordering' })).toBeTruthy();
    const rows = await options();
    expect(rows.map((li) => li.textContent)).toEqual(['AnnaRestaurant De Gans · 17 nov€ 10,00nog open', 'BramRestaurant De Gans · 17 nov€ 10,00nog open']);
    expect(s.receivables).toHaveBeenCalledWith({ account: 1, state: 'open' }, expect.anything());
    expect(screen.queryByText('Chris')).toBeNull();
    expect(screen.queryByText('Dora')).toBeNull();
    expect(screen.queryByText('Eva')).toBeNull();
    // Said once: the payer need not be the person, and why the later expense is missing.
    expect(screen.getByText(/De betaler hoeft niet de persoon zelf te zijn/)).toBeTruthy();
    expect(screen.getByText('Vorderingen van uitgaven na de datum van deze betaling staan er niet bij.')).toBeTruthy();
  });

  it('caps the amount at the smaller of what is left of the payment and what the share owes, and links exactly that', async () => {
    // € 25,00 paid, € 19,00 of it linked before: € 6,00 left, less than Anna's € 10,00.
    const s = setup(undefined, { remaining: 600 });
    fireEvent.click((await options())[0].querySelector('button')!);
    const input = (await screen.findByLabelText('Bedrag voor Anna')) as HTMLInputElement;
    expect(input.value).toBe('6,00');
    expect(screen.getByText(/Daarvan is € 19,00 al gekoppeld\. Wat je niet koppelt, blijft inkomen\./)).toBeTruthy();
    expect(screen.getByText('Maximaal € 6,00 (wat nog open staat of van de betaling over is).')).toBeTruthy();

    // More than the cap: no link.
    const link = screen.getByRole('button', { name: 'Koppelen' }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: '7,00' } });
    expect(link.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '4,50' } });
    expect(link.disabled).toBe(false);

    fireEvent.click(link);
    await waitFor(() => expect(s.link).toHaveBeenCalledWith(60, [{ shareId: 11, amount: 450 }]));
    await waitFor(() => expect(s.onLinked).toHaveBeenCalledTimes(1));
    expect(s.onLinked.mock.calls[0][0]).toMatchObject({ amount: 450, share: { id: 11, person: { name: 'Anna' } } });
  });

  it('prefills what the share owes when the payment has more left than that', async () => {
    setup();
    fireEvent.click((await options())[1].querySelector('button')!);
    expect(((await screen.findByLabelText('Bedrag voor Bram')) as HTMLInputElement).value).toBe('10,00');
    expect(screen.queryByText(/al gekoppeld/)).toBeNull();
    // Back to the list.
    fireEvent.click(screen.getAllByRole('button', { name: 'Terug' })[0]);
    expect(await options()).toHaveLength(2);
  });

  it('shows the refusal of the server as it is, keeps the sheet open and loads the shares again', async () => {
    const s = setup();
    s.link.mockRejectedValueOnce(new ApiError(422, 'invalid', 'De terugbetaling ligt voor de uitgave.'));
    fireEvent.click((await options())[0].querySelector('button')!);
    await screen.findByLabelText('Bedrag voor Anna');
    const loaded = s.receivables.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Koppelen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('De terugbetaling ligt voor de uitgave.');
    expect(s.onLinked).not.toHaveBeenCalled();
    await waitFor(() => expect(s.receivables.mock.calls.length).toBeGreaterThan(loaded));
    expect(screen.getByLabelText('Bedrag voor Anna')).toBeTruthy();
  });

  it('says there is nothing to link, that only the same account counts, and leads to Vorderingen', async () => {
    setup([ELSEWHERE]);
    expect(await screen.findByText('Er staat geen open vordering op deze rekening.')).toBeTruthy();
    expect(screen.getByText(/Alleen vorderingen van dezelfde rekening kunnen aan een betaling gekoppeld worden\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Naar Vorderingen' }).getAttribute('href')).toBe('/vorderingen');
    expect(screen.queryByRole('list', { name: 'Open vorderingen' })).toBeNull();
  });

  it('explains when every open share is for an expense after the payment', async () => {
    setup([LATER]);
    expect(await screen.findByText('Alle open vorderingen van deze rekening gaan over uitgaven na deze betaling.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Naar Vorderingen' })).toBeTruthy();
  });
});

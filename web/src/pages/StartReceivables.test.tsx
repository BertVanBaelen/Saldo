// Start · Vorderingen (1.3-5): the card with the progress, the first repayment to confirm (Koppelen / Niet dit) and the people.
// Start.test.tsx covers the request, the scope and the feature switch. Invented names only; today is 18 Nov 2026 (ME.today).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider, useApp } from '../app/AppContext';
import { api, ApiError } from '../lib/api';
import type { Receivable, ReceivableList, RepaymentProposal } from '../lib/types';
import { ME, receivable, receivableList, stubApi } from '../test/helpers';
import { ReceivablesCard } from './StartReceivables';

/** The toasts on screen (the Shell that shows them is not rendered here). */
function Toasts() {
  const { toasts } = useApp();
  return (
    <ul aria-label="Toasts">
      {toasts.map((t) => (
        <li key={t.id}>{t.title}</li>
      ))}
    </ul>
  );
}

const draw = (list: ReceivableList, onChanged = vi.fn()) => {
  stubApi();
  return render(
    <AppProvider me={ME}>
      <MemoryRouter>
        <ReceivablesCard list={list} onChanged={onChanged} />
        <Toasts />
      </MemoryRouter>
    </AppProvider>,
  );
};
const card = () => screen.getByRole('heading', { name: 'Vorderingen' }).closest('section') as HTMLElement;
const people = () =>
  Array.from(card().querySelectorAll('.vw-person')).map((r) => [r.querySelector('.vw-person-name')!.textContent, r.querySelector('.vw-person-sub, .vw-chip')!.textContent, r.querySelector('.vw-person-amt')!.textContent]);

/** The design's story: Restaurant Het Hoekje (24 Oct, € 75,50) over Bram, Chris and Anna; Anna paid € 10,00 back. */
const hoekje = (): Receivable => {
  const r = receivable(1, [['Bram', 2517], ['Chris', 2516], ['Anna', 2517]]);
  r.bookingDate = '2026-10-24';
  r.counterparty = 'Restaurant Het Hoekje';
  r.shares[2] = { ...r.shares[2], linked: 1000, outstanding: 1517 };
  return { ...r, linked: 1000, outstanding: 6550 };
};
const bramPays = (r: Receivable): RepaymentProposal => ({
  transactionId: 140,
  accountId: 1,
  bookingDate: '2026-10-28',
  counterparty: 'B. Peeters',
  amount: 2517,
  remaining: 2517,
  evidence: 'amount',
  links: [{ shareId: r.shares[0].id, receivableId: r.id, person: r.shares[0].person, amount: 2517 }],
  rest: 0,
});
const story = (more: RepaymentProposal[] = []): ReceivableList => {
  const r = hoekje();
  return { receivables: [r], proposals: [bramPays(r), ...more], totals: { owed: 7550, linked: 1000, paid: 0, forgiven: 0, outstanding: 6550 } };
};

describe('ReceivablesCard', () => {
  it('shows what is open, the progress and the people with what is going on', () => {
    draw(story());
    const meta = within(card()).getByRole('link', { name: '€ 65,50 open' });
    expect(meta.getAttribute('href')).toBe('/vorderingen');
    const bar = within(card()).getByRole('progressbar');
    expect(bar.getAttribute('aria-valuetext')).toBe('€ 10,00 van € 75,50 terug');
    expect(card().querySelector('.vw-dim')!.textContent).toBe('€ 10,00 van € 75,50 terug · 3 personen');
    expect(people()).toEqual([
      ['Bram', 'Te koppelen', '€ 25,17'],
      ['Chris', 'Restaurant Het Hoekje\u00a0· 25 dagen open', '€ 25,16'],
      ['Anna', '€ 10,00 van € 25,17 terug', '€ 15,17'],
    ]);
    // From 14 days the age is a warning; every row is a link to Vorderingen.
    expect(card().querySelectorAll('.vw-person')[1].querySelector('.vw-person-sub--warn')).toBeTruthy();
    for (const a of card().querySelectorAll('.vw-person')) expect(a.getAttribute('href')).toBe('/vorderingen');
    expect(within(card()).getByRole('link', { name: 'Alle vorderingen' }).getAttribute('href')).toBe('/vorderingen');
  });

  it('shows a young share without the warning colour, and the oldest open share of a person', () => {
    const young = receivable(1, [['Anna', 1000]]);
    young.bookingDate = '2026-11-10';
    young.counterparty = 'Bakkerij Mie';
    const old = receivable(2, [['Anna', 500]]);
    old.bookingDate = '2026-11-08';
    old.counterparty = 'Cinema Lux';
    draw(receivableList([young, old]));
    expect(people()).toEqual([['Anna', 'Cinema Lux\u00a0· 10 dagen open', '€ 15,00']]);
    expect(card().querySelector('.vw-person-sub--warn')).toBeNull();
    expect(card().querySelector('.vw-dim')!.textContent).toBe('€ 0,00 van € 15,00 terug · 1 persoon');
  });

  it('shows the top three and "+ N anderen" with their total', () => {
    draw(receivableList([receivable(1, [['Anna', 1000], ['Bram', 5000], ['Carla', 3000], ['Dirk', 2000], ['Els', 500]])]));
    expect(people().map((p) => p[0])).toEqual(['Bram', 'Carla', 'Dirk']);
    expect(card().querySelector('.vw-more')!.textContent).toBe('+ 2 anderen · € 15,00');
  });

  it('says "+ 1 ander" for a fourth person, and nothing for exactly three', () => {
    const three = draw(receivableList([receivable(1, [['Anna', 1000], ['Bram', 2000], ['Carla', 3000]])]));
    expect(card().querySelector('.vw-more')).toBeNull();
    three.unmount();
    draw(receivableList([receivable(1, [['Anna', 1000], ['Bram', 2000], ['Carla', 3000], ['Dirk', 4000]])]));
    expect(card().querySelector('.vw-more')!.textContent).toBe('+ 1 ander · € 10,00');
  });

  it('shows the first repayment that waits, with who, how much, when and for what', () => {
    draw(story());
    const block = within(card()).getByRole('group', { name: 'Mogelijke terugbetaling van Bram' });
    expect(within(block).getByText('Betaling gevonden')).toBeTruthy();
    expect(block.querySelector('.vw-match-title')!.textContent).toBe('Bram stuurde € 25,17');
    expect(block.querySelector('.vw-match-sub')!.textContent).toBe('28 okt · voor Restaurant Het Hoekje · bedrag komt overeen');
    expect(within(block).getByRole('button', { name: 'Koppelen' })).toBeTruthy();
    expect(within(block).getByRole('button', { name: 'Niet dit' })).toBeTruthy();
    expect(within(block).queryByText(/meer te bevestigen/)).toBeNull();
  });

  it('shows only the first proposal and says how many more wait', () => {
    const r = hoekje();
    draw(story([{ ...bramPays(r), transactionId: 141 }, { ...bramPays(r), transactionId: 142 }]));
    expect(within(card()).getAllByRole('group')).toHaveLength(1);
    expect(within(card()).getByText('+ 2 meer te bevestigen')).toBeTruthy();
  });

  it('Koppelen links the proposal as it stands, says so, and Ongedaan maken removes the link', async () => {
    const onChanged = vi.fn();
    draw(story(), onChanged);
    const linked = hoekje();
    linked.shares[0] = { ...linked.shares[0], linked: 2517, outstanding: 0, state: 'repaid', links: [{ id: 501, transactionId: 140, bookingDate: '2026-10-28', counterparty: 'B. Peeters', amount: 2517, source: 'manual' }] };
    const link = vi.spyOn(api, 'linkRepayment').mockResolvedValue({ receivables: [linked] });
    const unlink = vi.spyOn(api, 'unlinkRepayment').mockResolvedValue(linked);
    fireEvent.click(screen.getByRole('button', { name: 'Koppelen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Koppelen' }));
    const note = (await screen.findByText('Gekoppeld. Bram heeft terugbetaald.')).closest('[role="status"]') as HTMLElement;
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith(140, [{ shareId: linked.shares[0].id, amount: 2517 }]);
    expect(screen.queryByRole('group')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(within(note).getByRole('button', { name: 'Ongedaan maken' }));
    await waitFor(() => expect(unlink).toHaveBeenCalledWith(501));
    await waitFor(() => expect(screen.queryByText(/Gekoppeld\./)).toBeNull());
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('Niet dit rejects every share of the proposal and says the payment stays at Vorderingen, without an undo', async () => {
    const onChanged = vi.fn();
    draw(story(), onChanged);
    const reject = vi.spyOn(api, 'rejectProposal').mockResolvedValue(null);
    fireEvent.click(screen.getByRole('button', { name: 'Niet dit' }));
    await waitFor(() => expect(screen.getByText('Niet gekoppeld. De betaling blijft bij Vorderingen.')).toBeTruthy());
    expect(reject).toHaveBeenCalledWith(140, hoekje().shares[0].id);
    expect(screen.getByText(/Niet gekoppeld/).closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ongedaan maken' })).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('toasts the server message when Koppelen fails and keeps the proposal', async () => {
    draw(story());
    vi.spyOn(api, 'linkRepayment').mockRejectedValue(new ApiError(409, 'conflict', 'Dit bedrag is al gekoppeld.'));
    fireEvent.click(screen.getByRole('button', { name: 'Koppelen' }));
    expect(await screen.findByText('Dit bedrag is al gekoppeld.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Mogelijke terugbetaling van Bram' })).toBeTruthy();
  });

  it('offline: both buttons are disabled and nothing is sent', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    draw(story());
    const link = vi.spyOn(api, 'linkRepayment');
    const reject = vi.spyOn(api, 'rejectProposal');
    for (const name of ['Koppelen', 'Niet dit']) {
      const b = screen.getByRole('button', { name });
      expect(b.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(b);
    }
    expect(link).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
  });

  it('shows no block without a proposal (a member who only reads gets none)', () => {
    const s = story();
    draw({ ...s, proposals: [] });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Te koppelen')).toBeNull();
  });

  it('still shows a waiting repayment when nothing is outstanding (no people rows)', () => {
    const s = story();
    draw({ ...s, totals: { owed: 0, linked: 0, paid: 0, forgiven: 0, outstanding: 0 } });
    expect(screen.getByRole('group', { name: 'Mogelijke terugbetaling van Bram' })).toBeTruthy();
  });

  it('renders nothing when nothing is outstanding and no repayment waits', () => {
    draw(receivableList([]));
    expect(screen.queryByRole('heading', { name: 'Vorderingen' })).toBeNull();
  });
});

// The review of a till receipt (1.2): the lines with their category and where it came from, the rest, the reason apply is blocked,
// and "Toepassen" turning the sheet read-only. The API is stubbed per call; invented merchant and amounts only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../app/AppContext';
import { api } from '../lib/api';
import type { ReceiptView } from '../lib/types';
import { CATEGORIES, ME, RECEIPT_VIEW, stubApi, TRANSACTIONS } from '../test/helpers';
import { ReceiptSheet } from './ReceiptSheet';

/** A stored receipt opens on the overview; `fresh` is a just uploaded one: the fit check and the steps come first. */
function setup(view: ReceiptView, over: { fresh?: boolean; bookingDate?: string; categoryId?: number | null } = {}) {
  stubApi();
  const onApplied = vi.fn();
  const onRemoved = vi.fn();
  if (!over.fresh) vi.spyOn(api, 'getReceipt').mockResolvedValue(view);
  const cats = { data: CATEGORIES, error: null, loading: false, reload: vi.fn(), setData: vi.fn() };
  render(
    <AppProvider me={ME}>
      <ReceiptSheet transactionId={112} bookingDate={over.bookingDate ?? '2026-11-17'} categoryId={over.categoryId} cats={cats} initial={over.fresh ? view : undefined} onClose={vi.fn()} onApplied={onApplied} onRemoved={onRemoved} />
    </AppProvider>,
  );
  return { onApplied, onRemoved };
}

/** The ticket total equals the transaction and the date is the booking date: nothing to warn about. */
const FITS: ReceiptView = { ...RECEIPT_VIEW, totalCents: 1000 };
/** The server's answer to a pick: that line is now the user's own choice. */
const picked = (view: ReceiptView) => async (_tx: number, itemId: number, categoryId: number | null): Promise<ReceiptView> => ({
  ...view,
  items: view.items.map((i) => (i.id === itemId ? { ...i, categoryId, source: 'zelf' as const } : i)),
});

describe('ReceiptSheet', () => {
  it('shows identical lines as one line with a quantity and their total', async () => {
    setup({ ...RECEIPT_VIEW, items: [{ ...RECEIPT_VIEW.items[0], quantity: 2, cents: 258, netCents: 258 }] });
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    const line = within(sheet).getByText('2 × MELK HALFVOL 1L').closest('li') as HTMLElement;
    expect(within(line).getByText('€ 2,58')).toBeTruthy();
  });

  it('shows the lines with category and source, the rest, the parts, and the reason Toepassen is disabled', async () => {
    setup(RECEIPT_VIEW);
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    expect(within(sheet).getByText('€ 6,53')).toBeTruthy();
    expect(within(sheet).getByText('De bedragen van de regels tellen niet op tot het totaal.')).toBeTruthy();

    const line = (text: string) => within(sheet).getByText(text).closest('li') as HTMLElement;
    const known = line('MELK HALFVOL 1L');
    expect(within(known).getByRole('button', { name: 'Categorie van MELK HALFVOL 1L: Boodschappen' })).toBeTruthy();
    expect(within(known).getByText('geleerd')).toBeTruthy();
    expect(within(known).getByText('€ 1,29')).toBeTruthy();
    expect(within(line('BRUIN BROOD 800G')).getByText('gelijkaardig')).toBeTruthy();
    // A discount belongs to the line above it: the calculation, its text, the net amount, and no picker of its own.
    const bacon = line('BACON 125G');
    expect(within(bacon).getByRole('button', { name: 'Categorie van BACON 125G: Kies een categorie' })).toBeTruthy();
    expect(within(bacon).getByText('€ 5,70 − € 2,85 korting = € 2,85')).toBeTruthy();
    expect(within(bacon).getByText('Appel korting 4678 50%')).toBeTruthy();
    expect(within(bacon).getAllByText('€ 2,85')).toHaveLength(1);
    expect(within(known).queryByText(/korting/)).toBeNull();
    expect(within(line('LEEGGOED RETOUR')).getByText('−€ 0,50')).toBeTruthy();

    // The rest takes a category too; the preview of the parts and the server's reason for the blocked button come as they are.
    expect(within(sheet).getByRole('button', { name: 'Categorie van de rest: Kies een categorie' })).toBeTruthy();
    expect(within(sheet).getByText('€ 3,47')).toBeTruthy();
    expect(within(within(sheet).getByRole('heading', { name: 'Zo wordt het verdeeld' }).parentElement!).getByText('€ 4,18')).toBeTruthy();
    const apply = within(sheet).getByRole('button', { name: 'Toepassen' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(document.getElementById(apply.getAttribute('aria-describedby')!)?.textContent).toBe('Kies nog een categorie voor 2 regels.');
    expect(within(sheet).getByRole('link', { name: 'PDF openen' }).getAttribute('href')).toBe('/api/transactions/112/receipt/file');
  });

  it('applies on Toepassen: the API is called, the row follows and the sheet turns read-only', async () => {
    const ready: ReceiptView = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => ({ ...i, categoryId: 2 })), restCents: 0, canApply: true, applyBlocked: null };
    const apply = vi.spyOn(api, 'applyReceipt').mockResolvedValue({ transaction: TRANSACTIONS[1], receipt: { ...ready, state: 'applied', canApply: false } });
    const { onApplied } = setup(ready);
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });

    fireEvent.click(within(sheet).getByRole('button', { name: 'Toepassen' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith(112));
    expect(await within(sheet).findByText('Toegepast')).toBeTruthy();
    expect(onApplied).toHaveBeenCalledWith(TRANSACTIONS[1]);
    expect(within(sheet).queryByRole('button', { name: 'Toepassen' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: /^Regel verwijderen/ })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: /^Categorie van / })).toBeNull();
  });

  it('warns before the review when the total does not fit, and can drop the receipt again', async () => {
    const del = vi.spyOn(api, 'deleteReceipt').mockResolvedValue(null);
    const { onRemoved } = setup(RECEIPT_VIEW, { fresh: true }); // total € 6,53, transaction € 10,00
    const sheet = await screen.findByRole('dialog', { name: 'Past deze kassabon bij deze transactie?' });
    expect(within(sheet).getByText('Het bedrag op de kassabon is anders dan dat van de transactie.')).toBeTruthy();
    expect(within(sheet).queryByText(/datum van de kassabon/)).toBeNull();
    expect(within(sheet).getByText('€ 6,53')).toBeTruthy();
    expect(within(sheet).getByText('€ 10,00')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Andere kiezen' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(112));
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
  });

  it('warns about the date alone, and "Toch gebruiken" goes on to the lines', async () => {
    setup(FITS, { fresh: true, bookingDate: '2026-11-30' });
    const sheet = await screen.findByRole('dialog', { name: 'Past deze kassabon bij deze transactie?' });
    expect(within(sheet).getByText('De datum van de kassabon ligt ver van die van de transactie.')).toBeTruthy();
    expect(within(sheet).queryByText(/Het bedrag op de kassabon/)).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Toch gebruiken' }));
    expect(await within(sheet).findByText('Regel 1 van 3')).toBeTruthy();
  });

  it('walks the open lines one by one: a chip sets the category, the bar counts and Vorige goes back', async () => {
    const set = vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(picked(FITS));
    setup(FITS, { fresh: true, categoryId: 1 }); // main category Wonen, subcategory Energie
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    const bar = () => within(sheet).getByRole('progressbar', { name: 'Voortgang' }).getAttribute('aria-valuetext');
    // Open: the suggestion (BRUIN BROOD) and the two without a category; the learned line (MELK) is skipped.
    expect(within(sheet).getByText('Regel 1 van 3')).toBeTruthy();
    expect(within(sheet).getByText('BRUIN BROOD 800G')).toBeTruthy();
    expect(bar()).toBe('0 van 3 klaar');
    fireEvent.click(within(sheet).getByRole('button', { name: /Energie/ }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(112, 2, 10));
    expect(await within(sheet).findByText('Regel 2 van 3')).toBeTruthy();
    expect(within(sheet).getByText('BACON 125G')).toBeTruthy();
    expect(within(sheet).getByText('€ 5,70 − € 2,85 korting = € 2,85')).toBeTruthy();
    expect(bar()).toBe('1 van 3 klaar');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Vorige' }));
    expect(within(sheet).getByText('Regel 1 van 3')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: /Energie/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('goes to the overview after the last line, which offers to continue while lines are left', async () => {
    let view = FITS;
    vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(async (tx, itemId, categoryId) => (view = await picked(view)(tx, itemId, categoryId)));
    setup(FITS, { fresh: true, categoryId: 1 });
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    for (const n of [1, 2, 3]) {
      expect(await within(sheet).findByText(`Regel ${n} van 3`)).toBeTruthy();
      fireEvent.click(within(sheet).getByRole('button', { name: /Energie/ }));
    }
    expect(await within(sheet).findByRole('button', { name: 'Toepassen' })).toBeTruthy();
    expect(within(sheet).queryByRole('button', { name: /Verder met de regels/ })).toBeNull();
  });

  it('can leave the steps early and come back to the lines still to do', async () => {
    setup(FITS, { fresh: true, categoryId: 1 });
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Naar overzicht' }));
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Verder met de regels (3 te doen)' }));
    expect(await within(sheet).findByText('Regel 1 van 3')).toBeTruthy();
  });

  it('asks for the main category first when the transaction and the lines have none', async () => {
    const none: ReceiptView = { ...FITS, items: FITS.items.map((i) => ({ ...i, categoryId: null, source: null })) };
    setup(none, { fresh: true, categoryId: null });
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    expect(within(sheet).getByText('Kies de hoofdcategorie')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: /Wonen/ }));
    expect(await within(sheet).findByText('Regel 1 van 4')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: /Energie/ })).toBeTruthy();
    expect(within(sheet).getByText('Hoofdcategorie: Wonen')).toBeTruthy();
  });
});

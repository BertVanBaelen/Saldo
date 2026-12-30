// The review of a till receipt (1.2): the lines with their category and where it came from, the rest, the reason apply is blocked,
// and "Toepassen" turning the sheet read-only. The API is stubbed per call; invented merchant and amounts only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../app/AppContext';
import { api, ApiError } from '../lib/api';
import type { AIStatus, ReceiptItem, ReceiptView } from '../lib/types';
import { CATEGORIES, ME, RECEIPT_VIEW, stubApi, TRANSACTIONS } from '../test/helpers';
import { ReceiptSheet } from './ReceiptSheet';

/** A stored receipt opens on the overview; `fresh` is a just uploaded one: the fit check and the steps come first. */
function setup(view: ReceiptView, over: { fresh?: boolean; bookingDate?: string; categoryId?: number | null; aiStatus?: AIStatus; ask?: (id: number, itemId: number) => Promise<ReceiptItem> } = {}) {
  const stubs = stubApi({ aiStatus: over.aiStatus, askReceiptItem: over.ask });
  const onApplied = vi.fn();
  const onRemoved = vi.fn();
  if (!over.fresh) vi.spyOn(api, 'getReceipt').mockResolvedValue(view);
  const cats = { data: CATEGORIES, error: null, loading: false, reload: vi.fn(), setData: vi.fn() };
  const { unmount } = render(
    <AppProvider me={ME}>
      <ReceiptSheet transactionId={112} bookingDate={over.bookingDate ?? '2026-11-17'} categoryId={over.categoryId} cats={cats} initial={over.fresh ? view : undefined} onClose={vi.fn()} onApplied={onApplied} onRemoved={onRemoved} />
    </AppProvider>,
  );
  return { onApplied, onRemoved, ask: stubs.askReceiptItem, unmount };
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

describe('AI on the lines of a receipt (1.4.4)', () => {
  const on: AIStatus = { enabled: true, ready: true, provider: 'gemini', model: 'm', leavesNetwork: true };
  const answered = (itemId: number, aiCategoryId: number | null): ReceiptItem => ({ ...(RECEIPT_VIEW.items.find((i) => i.id === itemId) as ReceiptItem), aiAsked: true, aiCategoryId });
  const line = (text: string) => screen.getByText(text).closest('li') as HTMLElement;
  const askAll = (n: number) => screen.findByRole('button', { name: 'Vraag AI voor ' + n + (n === 1 ? ' regel' : ' regels') });
  /** An answer that waits until the test gives it. */
  const held = () => {
    let done!: (i: ReceiptItem) => void;
    let fail!: (e: unknown) => void;
    const promise = new Promise<ReceiptItem>((res, rej) => ((done = res), (fail = rej)));
    return { promise, done, fail };
  };

  it('asks nothing by itself and says where the lines would go', async () => {
    const { ask } = setup(FITS, { fresh: true, categoryId: 1, aiStatus: on });
    expect(await askAll(2)).toBeTruthy();
    expect(screen.getByText('De winkelnaam en de tekst van deze regels gaan naar Google Gemini. Bedragen niet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Naar overzicht' }));
    expect(await askAll(2)).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['AI is off', RECEIPT_VIEW, { ...on, enabled: false }],
    ['AI is not ready', RECEIPT_VIEW, { ...on, ready: false }],
    ['a reader', { ...RECEIPT_VIEW, canEdit: false }, on],
    ['an applied receipt', { ...RECEIPT_VIEW, state: 'applied' as const }, on],
  ])('has no AI button: %s', async (_name, view, aiStatus) => {
    setup(view, { aiStatus });
    await screen.findByText('BACON 125G');
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r));
    expect(screen.queryByRole('button', { name: /Vraag AI/ })).toBeNull();
  });

  it('asks the unknown lines one by one and shows each answer, which is no choice yet', async () => {
    const first = held();
    const { ask } = setup(RECEIPT_VIEW, { aiStatus: on, ask: (_id, itemId) => (itemId === 3 ? first.promise : Promise.resolve(answered(4, null))) });
    const button = await askAll(2);
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: 'AI denkt na… 1 van 2' })).toBe(button);
    fireEvent.click(button);
    expect(ask.mock.calls).toEqual([[112, 3]]);
    first.done(answered(3, 2));
    expect(await within(line('LEEGGOED RETOUR')).findByText('AI vond geen voorstel.')).toBeTruthy();
    expect(ask.mock.calls).toEqual([[112, 3], [112, 4]]);
    expect(within(line('BACON 125G')).getByText('Voorstel van AI: Boodschappen')).toBeTruthy();
    expect(within(line('BACON 125G')).getByRole('button', { name: 'Gebruik voorstel' })).toBeTruthy();
    expect(within(line('BACON 125G')).queryByRole('button', { name: 'Vraag AI opnieuw' })).toBeNull();
    expect(within(line('LEEGGOED RETOUR')).getByRole('button', { name: 'Vraag AI opnieuw' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Vraag AI voor|^AI denkt na/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('list', { name: 'Regels' })); // the pressed button is gone
    expect((screen.getByRole('button', { name: 'Toepassen' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('uses a suggestion in the steps and goes to the next line', async () => {
    const set = vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(picked(FITS));
    setup({ ...FITS, items: FITS.items.map((i) => (i.id === 3 ? answered(3, 2) : i)) }, { fresh: true, categoryId: 1, aiStatus: on });
    fireEvent.click(await screen.findByRole('button', { name: 'Volgende' }));
    expect(screen.getByText('Regel 2 van 3')).toBeTruthy();
    expect(screen.getByText('Voorstel van AI: Boodschappen')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gebruik voorstel' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(112, 3, 2));
    expect(await screen.findByText('Regel 3 van 3')).toBeTruthy();
  });

  it('uses a suggestion in the overview: the line keeps the focus of the button that is gone', async () => {
    const view = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => (i.id === 3 ? answered(3, 2) : i)) };
    const set = vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(picked(view));
    setup(view, { aiStatus: on });
    const use = await screen.findByRole('button', { name: 'Gebruik voorstel' });
    use.focus();
    fireEvent.click(use);
    expect(await within(line('BACON 125G')).findByText('zelf')).toBeTruthy();
    expect(set).toHaveBeenCalledWith(112, 3, 2);
    expect(screen.queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(document.activeElement).toBe(line('BACON 125G'));
  });

  it('shows a stored suggestion when AI is off, and nothing for a category the tree does not know', async () => {
    setup({ ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => (i.id === 3 ? answered(3, 2) : i.id === 4 ? answered(4, 999) : i)) });
    expect(await screen.findByText('Voorstel van AI: Boodschappen')).toBeTruthy();
    expect(screen.getAllByText(/Voorstel van AI|AI vond/)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Vraag AI/ })).toBeNull();
  });

  it('stops at the daily limit, keeps what came and says why beside the button', async () => {
    const limit = 'De daglimiet van AI is bereikt. Probeer het morgen opnieuw.';
    setup(RECEIPT_VIEW, { aiStatus: on, ask: async (_id, itemId) => (itemId === 3 ? answered(3, 2) : Promise.reject(new ApiError(429, 'ai_limit', limit))) });
    fireEvent.click(await askAll(2));
    const said = await screen.findByText(limit);
    expect((await askAll(1)).parentElement?.contains(said)).toBe(true);
    expect(screen.getByText('Voorstel van AI: Boodschappen')).toBeTruthy();
  });

  it('uses a suggestion while AI still thinks about the next line', async () => {
    const set = vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(picked(RECEIPT_VIEW));
    const second = held();
    setup(RECEIPT_VIEW, { aiStatus: on, ask: (_id, itemId) => (itemId === 3 ? Promise.resolve(answered(3, 2)) : second.promise) });
    fireEvent.click(await askAll(2));
    const use = await within(line('BACON 125G')).findByRole('button', { name: 'Gebruik voorstel' });
    expect(screen.getByRole('button', { name: 'AI denkt na… 2 van 2' })).toBeTruthy();
    expect(within(line('BRUIN BROOD 800G')).getByRole('button', { name: 'Vraag AI opnieuw' }).getAttribute('aria-disabled')).toBe('true');
    expect(use.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(use);
    expect(await within(line('BACON 125G')).findByText('zelf')).toBeTruthy();
    expect(set).toHaveBeenCalledWith(112, 3, 2);
    second.done(answered(4, null));
    expect(await within(line('LEEGGOED RETOUR')).findByText('AI vond geen voorstel.')).toBeTruthy();
    expect(within(line('BACON 125G')).getByText('zelf')).toBeTruthy();
  });

  it('says where a line goes when only the small AI button is left', async () => {
    const known = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => (i.id === 2 ? i : { ...i, categoryId: 2, source: 'geleerd' as const })) };
    setup(known, { aiStatus: on });
    await screen.findByRole('button', { name: 'Vraag AI opnieuw' });
    expect(screen.getByText('Met de AI-knop gaan de winkelnaam en de tekst van die regel naar Google Gemini. Bedragen niet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Vraag AI voor/ })).toBeNull();
  });

  it('a pick during the round stays, and that line is not asked any more', async () => {
    vi.spyOn(api, 'setReceiptItemCategory').mockImplementation(picked(RECEIPT_VIEW));
    const first = held();
    const { ask } = setup(RECEIPT_VIEW, { aiStatus: on, ask: () => first.promise });
    fireEvent.click(await askAll(2));
    fireEvent.click(within(line('LEEGGOED RETOUR')).getByRole('button', { name: /^Categorie van LEEGGOED/ }));
    fireEvent.click(within(await screen.findByRole('tabpanel')).getByRole('button', { name: 'Energie' }));
    expect(await within(line('LEEGGOED RETOUR')).findByText('zelf')).toBeTruthy();
    first.done(answered(3, 2));
    expect(await screen.findByText('Voorstel van AI: Boodschappen')).toBeTruthy();
    expect(within(line('LEEGGOED RETOUR')).getByText('zelf')).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a line removed while AI thinks is no error: the round goes on', async () => {
    const without = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.filter((i) => i.id !== 3) };
    vi.spyOn(api, 'deleteReceiptItem').mockResolvedValue(without);
    const first = held();
    const { ask } = setup(RECEIPT_VIEW, { aiStatus: on, ask: (_id, itemId) => (itemId === 3 ? first.promise : Promise.resolve(answered(4, null))) });
    fireEvent.click(await askAll(2));
    fireEvent.click(screen.getByRole('button', { name: 'Regel verwijderen: BACON 125G' }));
    await waitFor(() => expect(screen.queryByText('BACON 125G')).toBeNull());
    first.fail(new ApiError(404, 'not_found', 'Kassabon niet gevonden.'));
    expect(await screen.findByText('AI vond geen voorstel.')).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Kassabon niet gevonden.')).toBeNull();
  });

  it('closing the sheet stops the round', async () => {
    const first = held();
    const { ask, unmount } = setup(RECEIPT_VIEW, { aiStatus: on, ask: () => first.promise });
    fireEvent.click(await askAll(2));
    unmount();
    first.done(answered(3, 2));
    await new Promise((r) => setTimeout(r));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a receipt applied while AI thinks shows no error', async () => {
    const view: ReceiptView = { ...RECEIPT_VIEW, items: RECEIPT_VIEW.items.map((i) => ({ ...i, categoryId: 2, source: i.id === 2 ? ('gelijkaardig' as const) : ('zelf' as const) })), restCents: 0, canApply: true, applyBlocked: null };
    vi.spyOn(api, 'applyReceipt').mockResolvedValue({ transaction: TRANSACTIONS[1], receipt: { ...view, state: 'applied', canApply: false } });
    const first = held();
    setup(view, { aiStatus: on, ask: () => first.promise });
    fireEvent.click(await screen.findByRole('button', { name: 'Vraag AI opnieuw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toepassen' }));
    expect(await screen.findByText('Toegepast')).toBeTruthy();
    first.fail(new ApiError(409, 'conflict', 'Deze kassabon is al toegepast. Verwijder hem om opnieuw te beginnen.'));
    await new Promise((r) => setTimeout(r));
    expect(screen.queryByText(/al toegepast/)).toBeNull();
  });

  it('asks again beside a similar line: the same answer says so, a failure shows on that line', async () => {
    const { ask } = setup(RECEIPT_VIEW, { aiStatus: on, ask: () => Promise.reject(new ApiError(502, 'ai_unavailable', 'AI antwoordt nu niet. Probeer het later opnieuw.')) });
    await askAll(2);
    const again = () => within(line('BRUIN BROOD 800G')).getByRole('button', { name: 'Vraag AI opnieuw' });
    fireEvent.click(again());
    expect(await within(line('BRUIN BROOD 800G')).findByText('AI antwoordt nu niet. Probeer het later opnieuw.')).toBeTruthy();
    ask.mockResolvedValue(answered(2, 2));
    fireEvent.click(again());
    expect(await within(line('BRUIN BROOD 800G')).findByText('AI stelt hetzelfde voor.')).toBeTruthy();
    expect(within(line('BRUIN BROOD 800G')).queryByRole('button', { name: /Vraag AI opnieuw|Gebruik voorstel/ })).toBeNull();
    expect(within(line('BRUIN BROOD 800G')).queryByText(/antwoordt nu niet/)).toBeNull();
  });
});

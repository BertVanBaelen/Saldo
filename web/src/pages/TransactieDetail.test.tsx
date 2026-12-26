// The editable detail of Transacties (phase 0.4-3): category field and drawer (0.9.2-5), source strip, apply to similar, note, split,
// read-only members, offline, loading and errors. Phone sheet by default (jsdom has no matchMedia): the drawer is a Sheet stacked above
// the detail and closes after its 300 ms exit, so a test waits for it with `gone()`.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TABS } from '../app/nav';
import { api as client, ApiError } from '../lib/api';
import { readRecents } from '../lib/recentCategories';
import type { AIState, Me, Split, Suggestion, Transaction } from '../lib/types';
import { ACCOUNTS, CATEGORIES, GEDEELD, ME, RECEIPT_VIEW, renderAt, RULES, stubApi, TRANSACTIONS } from '../test/helpers';

const toast = () => document.querySelector('.toast')?.textContent;
const row = (name: string) => screen.getByText(name, { selector: '.tx-name' }).closest('.tx-row') as HTMLElement;

async function open(name: string) {
  fireEvent.click((await screen.findByText(name, { selector: '.tx-name' })).closest('button')!);
  return screen.findByRole('dialog');
}

/** The rows with one changed (by id). */
const withRow = (id: number, patch: Partial<Transaction>) => TRANSACTIONS.map((t) => (t.id === id ? { ...t, ...patch } : t));

/** The category field of a detail (its button reads "Categorie: <name>") and the pills ("Voorstel: …") under it. */
const fieldOf = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: /^Categorie: / });
const pillsOf = (dialog: HTMLElement) => within(dialog).queryAllByRole('button', { name: /^(Voorstel|Meestal): / }).map((b) => b.getAttribute('aria-label'));
/** The drawer a field or a split part opens, its tabs and the tiles of the open tab. */
const drawer = (title = 'Categorie kiezen') => screen.getByRole('dialog', { name: title });
const tabIn = (name: string, title?: string) => within(drawer(title)).getByRole('tab', { name });
const tileIn = (name: string, title?: string) => within(within(drawer(title)).getByRole('tabpanel')).getByRole('button', { name });
const chipsOf = () => {
  const group = within(drawer()).queryByRole('group', { name: 'Voorgesteld en recent' });
  return group ? within(group).getAllByRole('button').map((b) => b.getAttribute('aria-label')) : [];
};
/** The drawer has closed: on the phone its exit plays first. */
const gone = (title = 'Categorie kiezen') => waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull());
const desktop = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));

// The drawer's recents live in localStorage, per user.
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Transactie detail · category', () => {
  it('saves a category picked in the drawer at once, updates the row, shows "Zelf gekozen" and gives focus back to the field', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const field = fieldOf(dialog);
    expect(field.textContent).toBe('Kies een categorieNog niet gecategoriseerdKies');
    expect(field.getAttribute('data-key')).toBe('cat');
    expect(field.getAttribute('aria-haspopup')).toBe('dialog');
    // Expense row, nothing chosen: the drawer opens on the expense tops in server order (no income categories), focus on the selected tab.
    fireEvent.click(field);
    expect(within(drawer()).getAllByRole('tab').map((b) => b.textContent)).toEqual(['🏠Wonen', '🏷️Boodschappen', '🏷️Vrije tijd', '🏷️Vervoer', '🏷️Abonnementen', '🏷️Overig']);
    expect(document.activeElement).toBe(tabIn('Wonen'));
    const counts = api.transactions.mock.calls.length;

    // "Vrije tijd" has no subcategories: its tile picks at once.
    fireEvent.click(tabIn('Vrije tijd'));
    expect(tileIn('Vrije tijd').getAttribute('data-key')).toBe('pick-3');
    fireEvent.click(tileIn('Vrije tijd'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 3 }));
    expect(await within(dialog).findByText('Zelf gekozen')).toBeTruthy();
    expect(within(row('Bakkerij De Graankorrel')).getAllByText('Vrije tijd')).toHaveLength(2);
    await gone();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-label')).toBe('Categorie: Vrije tijd');
    // The count chip and the shell badge are asked again.
    await waitFor(() => expect(api.transactions.mock.calls.slice(counts).filter(([q]) => q?.uncategorised && q.limit === 1).length).toBeGreaterThanOrEqual(2));
  });

  it('reaches a subcategory through its tab, shows it as "Wonen › Energie", and marks it with the pick under "recent" the next time', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(fieldOf(dialog).textContent).toBe('🏷️BoodschappenHoofdcategorieWijzig');
    fireEvent.click(fieldOf(dialog));
    // It opens on the tab and the tile of the current category, which has the focus.
    expect(tabIn('Boodschappen').getAttribute('aria-selected')).toBe('true');
    expect(tileIn('Boodschappen').getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(tileIn('Boodschappen'));
    fireEvent.click(tabIn('Wonen'));
    // The main category first, as "Geen subcategorie", then its subcategories.
    expect(within(within(drawer()).getByRole('tabpanel')).getAllByRole('button').map((b) => b.textContent)).toEqual(['🏠Geen subcategorie', '⚡Energie']);
    expect(api.updateTransaction).not.toHaveBeenCalled();
    fireEvent.click(tileIn('Energie'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(115, { categoryId: 10 }));
    expect(await within(dialog).findByText('Wonen › Energie', { selector: 'dd' })).toBeTruthy();
    await gone();
    expect(fieldOf(dialog).textContent).toBe('⚡EnergieWonenWijzig');

    // The next open: on that tab, the tile marked, and the pick first under "Voorgesteld en recent".
    fireEvent.click(fieldOf(dialog));
    expect(tabIn('Wonen').getAttribute('aria-selected')).toBe('true');
    expect(tileIn('Energie').getAttribute('aria-pressed')).toBe('true');
    expect(chipsOf()).toEqual(['Wonen › Energie']);
  });

  it('picks a main category alone with its "Geen subcategorie" tile', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tabIn('Wonen'));
    fireEvent.click(tileIn('Wonen, geen subcategorie'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(115, { categoryId: 1 }));
    expect(await within(dialog).findByText('Wonen', { selector: 'dd' })).toBeTruthy();
    await gone();
    expect(fieldOf(dialog).textContent).toBe('🏠WonenWonen · geen subcategorieWijzig');
  });

  it('shows the other type with the "Soort" switch and picks an income category', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(fieldOf(dialog));
    const kind = (name: string) => within(drawer()).getByRole('radio', { name });
    fireEvent.click(kind('Inkomsten'));
    expect(within(drawer()).getAllByRole('tab').map((b) => b.textContent)).toEqual(['🏷️Loon', '🏷️Terugbetaling', '🏷️Gespaard']);
    fireEvent.click(kind('Uitgaven'));
    expect(tabIn('Boodschappen')).toBeTruthy();
    fireEvent.click(kind('Inkomsten'));
    fireEvent.click(tileIn('Loon'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(115, { categoryId: 7 }));
  });

  it('makes the same category manual when picked by hand over a rule, and does nothing for a manual one', async () => {
    const api = stubApi();
    renderAt('/transacties');
    let dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tileIn('Boodschappen'));
    await within(dialog).findByText('Zelf gekozen');
    expect(api.updateTransaction).toHaveBeenCalledWith(115, { categoryId: 2 });
    await gone();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sluiten' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await open('TotalEnergies');
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tileIn('Vervoer'));
    await gone();
    expect(api.updateTransaction).toHaveBeenCalledTimes(1);
  });

  it('toasts the server message when a pick fails and gives the previous choice back', async () => {
    const api = stubApi();
    api.updateTransaction.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Die categorie bestaat niet.'));
    renderAt('/transacties');
    const dialog = await open('TotalEnergies');
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tabIn('Wonen'));
    fireEvent.click(tileIn('Wonen, geen subcategorie'));
    await waitFor(() => expect(toast()).toBe('Die categorie bestaat niet.'));
    await gone();
    expect(fieldOf(dialog).getAttribute('aria-label')).toBe('Categorie: Vervoer');
    expect(fieldOf(dialog).hasAttribute('aria-busy')).toBe(false);
    expect(within(dialog).getByText('Zelf gekozen')).toBeTruthy();
  });

  it('sends one request for a double press and shows the tapped category with aria-busy until the answer is there', async () => {
    const api = stubApi();
    let done: (t: Transaction) => void = () => {};
    api.updateTransaction.mockImplementation(() => new Promise((r) => (done = r)));
    renderAt('/transacties');
    const dialog = await open('TotalEnergies');
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tabIn('Wonen'));
    const wonen = tileIn('Wonen, geen subcategorie');
    fireEvent.click(wonen);
    fireEvent.click(wonen);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    expect(api.updateTransaction).toHaveBeenCalledTimes(1);
    expect(fieldOf(dialog).getAttribute('aria-busy')).toBe('true');
    expect(fieldOf(dialog).getAttribute('aria-label')).toBe('Categorie: Wonen');
    await act(async () => done({ ...TRANSACTIONS[2], category: { id: 1, name: 'Wonen', colour: 'c1' } }));
    expect(fieldOf(dialog).hasAttribute('aria-busy')).toBe(false);
    expect(fieldOf(dialog).getAttribute('aria-label')).toBe('Categorie: Wonen');
  });

  it('confirms a suggestion with the same category, and marks that category as a pressed chip in the drawer', async () => {
    const api = stubApi({ transactions: withRow(115, { categoryOrigin: 'suggestion', ruleId: null }) });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByText('Saldo leerde dit uit je eerdere keuzes')).toBeTruthy();
    // It is the current category, so the field shows no pill; the drawer lists it first, pressed.
    expect(pillsOf(dialog)).toEqual([]);
    fireEvent.click(fieldOf(dialog));
    expect(chipsOf()).toEqual(['Boodschappen']);
    expect(within(within(drawer()).getByRole('group', { name: 'Voorgesteld en recent' })).getByRole('button', { name: 'Boodschappen' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(drawer()).getByRole('button', { name: 'Sluiten' }));
    await gone();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(toast()).toBe('Suggestie bevestigd · Boodschappen'));
    expect(api.updateTransaction).toHaveBeenCalledWith(115, { categoryId: 2 });
    expect(within(dialog).getByText('Zelf gekozen')).toBeTruthy();
  });

  it('keeps the transfer note and no field for a transfer without a category', async () => {
    stubApi({ transactions: withRow(111, { category: null, categoryOrigin: null }) });
    renderAt('/transacties');
    const dialog = await open('Naar spaarrekening');
    expect(within(dialog).getByText('Overschrijving naar je spaarrekening of belegging. Telt als gespaard, niet als uitgave.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /^Categorie: / })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Niet meetellen in Overzicht' })).toBeNull();
  });

  it('shows the category list loading, then an error with retry', async () => {
    const api = stubApi();
    api.categories.mockRejectedValueOnce(new ApiError(0, 'network', 'Saldo is niet bereikbaar.'));
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    expect(await within(dialog).findByText('Saldo is niet bereikbaar.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /^Categorie: / })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Splitsen' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await within(dialog).findByRole('button', { name: /^Categorie: / })).toBeTruthy();
  });

  it('shows the skeleton while the list loads and a link when there are no categories', async () => {
    const api = stubApi({ categories: [] });
    let done: () => void = () => {};
    api.categories.mockImplementationOnce(() => new Promise((r) => (done = () => r([]))));
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    expect(within(dialog).getByRole('status', { name: 'Categorieën laden' })).toBeTruthy();
    await act(async () => done());
    expect(within(dialog).getByText(/Nog geen categorieën/)).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Categorieën maken' }).getAttribute('href')).toBe('/categorieen');
  });

  it('says on the field that the category is archived, and offers the live ones only', async () => {
    stubApi({ categories: CATEGORIES.map((c) => (c.id === 2 ? { ...c, archived: true } : c)) });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(fieldOf(dialog).textContent).toBe('🏷️BoodschappenGearchiveerd · kies een andereWijzig');
    fireEvent.click(fieldOf(dialog));
    // The archived value is not among the tabs, so the drawer opens on the first live one.
    expect(within(drawer()).getAllByRole('tab').map((b) => b.textContent)).toEqual(['🏠Wonen', '🏷️Vrije tijd', '🏷️Vervoer', '🏷️Abonnementen', '🏷️Overig']);
    expect(tabIn('Wonen').getAttribute('aria-selected')).toBe('true');
  });

  it('shows the server’s message and loads the categories again when a pick is refused because the category was archived meanwhile', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const before = api.categories.mock.calls.length;
    api.updateTransaction.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Die categorie is gearchiveerd.'));
    // The partner archived Vrije tijd: the next list has it flagged.
    api.categories.mockImplementation(async () => structuredClone(CATEGORIES.map((c) => (c.id === 3 ? { ...c, archived: true } : c))));
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tabIn('Vrije tijd'));
    fireEvent.click(tileIn('Vrije tijd'));
    await waitFor(() => expect(toast()).toBe('Die categorie is gearchiveerd.'));
    await waitFor(() => expect(api.categories.mock.calls.length).toBeGreaterThan(before));
    await gone();
    // Nothing was saved, and the reloaded tree no longer offers it.
    expect(fieldOf(dialog).getAttribute('aria-label')).toBe('Categorie: Kies een categorie');
    fireEvent.click(fieldOf(dialog));
    expect(within(drawer()).getAllByRole('tab').map((b) => b.textContent)).toEqual(['🏠Wonen', '🏷️Boodschappen', '🏷️Vervoer', '🏷️Abonnementen', '🏷️Overig']);
  });

  it('keeps the categories as they are for any other refusal of a pick', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const before = api.categories.mock.calls.length;
    api.updateTransaction.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Die categorie bestaat niet.'));
    fireEvent.click(fieldOf(dialog));
    fireEvent.click(tabIn('Vrije tijd'));
    fireEvent.click(tileIn('Vrije tijd'));
    await waitFor(() => expect(toast()).toBe('Die categorie bestaat niet.'));
    await gone();
    expect(api.categories.mock.calls.length).toBe(before);
  });

  it('opens a popover under the field on a desktop: a pick closes it at once and focus is on the field', async () => {
    desktop();
    const api = stubApi();
    renderAt('/transacties');
    await screen.findByText('Bol.com', { selector: '.tx-name' });
    fireEvent.click(row('Bakkerij De Graankorrel'));
    const panel = within(document.querySelector('.tx-panel') as HTMLElement);
    const field = await panel.findByRole('button', { name: /^Categorie: / });
    fireEvent.click(field);
    const pop = drawer();
    expect(pop.className).toContain('cat-pop');
    expect(within(pop).getByRole('tablist', { name: 'Hoofdcategorieën' }).getAttribute('aria-orientation')).toBe('vertical');
    fireEvent.click(tabIn('Vervoer'));
    fireEvent.click(tileIn('Vervoer'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 4 }));
    expect(screen.queryByRole('dialog', { name: 'Categorie kiezen' })).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});

// The offer of an uncategorised row (README decision 17, 1.4.1): GET /api/suggestions is fetched once for the page and matched on the folded
// counterparty. The detail says it in a line ("Voorstel: …", "Voorstel van AI: …") with one button; the field shows no pill for it.
// Each case runs in the phone sheet and in the desktop panel.
describe.each(['phone', 'desktop'] as const)('Transactie detail · suggestion offer (%s)', (mode) => {
  const sugg = (counterpartyKey: string, categoryId: number): Suggestion => ({ counterpartyKey, counterparty: counterpartyKey, categoryId, confidence: 80, level: 'high', seen: 5, open: 1 });
  // home-ai (1.4): row 112 is money going out; an AI item of the other direction is not offered for it.
  const ai = (categoryId: number, direction: 'in' | 'out', key = 'bakkerij de graankorrel'): Suggestion => ({ ...sugg(key, categoryId), confidence: 0, level: 'low', seen: 0, source: 'ai', direction });

  /** Opens the detail of a row: the phone sheet, or the panel of a desktop. `tweak` can change a stub before the page loads. */
  async function show(name: string, state: Parameters<typeof stubApi>[0] = {}, tweak: (api: ReturnType<typeof stubApi>) => void = () => {}) {
    if (mode === 'desktop') desktop();
    const api = stubApi(state);
    tweak(api);
    renderAt('/transacties');
    if (mode === 'phone') return { api, el: await open(name) };
    await screen.findByText(name, { selector: '.tx-name' });
    const panel = document.querySelector('.tx-panel') as HTMLElement;
    fireEvent.click(row(name));
    await waitFor(() => expect(panel.textContent?.replace(/\s+/g, ' ')).toContain(name));
    return { api, el: panel };
  }
  /** Both answers the page waits for have come in and been processed, so an absent offer is absent for good. */
  const settled = async (api: ReturnType<typeof stubApi>) => {
    await waitFor(() => expect(api.suggestions).toHaveBeenCalled());
    await waitFor(() => expect(api.categories).toHaveBeenCalled());
    await act(async () => {});
    await act(async () => {});
  };
  const useOffer = (d: ReturnType<typeof within>) => d.getByRole('button', { name: 'Gebruik voorstel' });
  const checkbox = (d: ReturnType<typeof within>) => d.getByRole('checkbox', { name: 'Toepassen op vergelijkbare en regel maken' }) as HTMLInputElement;

  it('says a frequency offer as "Voorstel: …" with one button that categorises this row only, and leaves the rule box alone', async () => {
    const { api, el } = await show('Bakkerij DE Graankörrel', { transactions: withRow(112, { counterparty: 'Bakkerij  DE Graankörrel' }), suggestions: [sugg('bakkerij de graankorrel', 2)] });
    const d = within(el);
    expect(await d.findByText('Voorstel: Boodschappen')).toBeTruthy();
    const use = useOffer(d);
    expect(use.getAttribute('data-key')).toBe('use-offer');
    expect(use.getAttribute('type')).toBe('button');
    // One offer, one control: the field has no pill for it, and the rule box is unchecked.
    expect(pillsOf(el)).toEqual([]);
    expect(checkbox(d).checked).toBe(false);

    fireEvent.click(use);
    await waitFor(() => expect(toast()).toBe('Suggestie bevestigd · Boodschappen'));
    expect(api.updateTransaction).toHaveBeenCalledTimes(1);
    expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 2 });
    expect(await d.findByText('Zelf gekozen')).toBeTruthy();
    // The pressed button is gone: focus goes to the category field, not to <body> (a modal sheet on the phone).
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(fieldOf(el));
    // This row only: no suggestion confirmed, no rule made, nothing applied to other rows. The box does that, and it stays unchecked.
    expect(api.confirmSuggestion).not.toHaveBeenCalled();
    expect(api.createRule).not.toHaveBeenCalled();
    expect(api.applySimilar).not.toHaveBeenCalled();
    expect(checkbox(d).checked).toBe(false);
    // The category is chosen now: the offer is gone.
    expect(d.queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(d.queryByText('Voorstel: Boodschappen')).toBeNull();
  });

  it('says an AI offer as "Voorstel van AI: …" with the full path of a subcategory', async () => {
    const { api, el } = await show('Bakkerij De Graankorrel', { suggestions: [ai(10, 'out')] });
    const d = within(el);
    expect(await d.findByText('Voorstel van AI: Wonen › Energie')).toBeTruthy();
    expect(d.queryByText(/^Voorstel: /)).toBeNull();
    fireEvent.click(useOffer(d));
    await waitFor(() => expect(toast()).toBe('Suggestie bevestigd · Wonen › Energie'));
    expect(api.updateTransaction).toHaveBeenCalledTimes(1);
    expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 10 });
    expect(api.applySimilar).not.toHaveBeenCalled();
    expect(api.createRule).not.toHaveBeenCalled();
  });

  it('offers the AI item of the row\'s own direction only', async () => {
    const first = await show('Bakkerij De Graankorrel', { suggestions: [ai(10, 'in'), ai(2, 'out')] });
    expect(await within(first.el).findByText('Voorstel van AI: Boodschappen')).toBeTruthy();
  });

  it('shows nothing for an AI item of the other direction', async () => {
    const { api, el } = await show('Bakkerij De Graankorrel', { suggestions: [ai(10, 'in')] });
    await settled(api);
    expect(within(el).queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(within(el).queryByText(/^Voorstel/)).toBeNull();
  });

  it('keeps the drawer without a chip for an offer the line already makes', async () => {
    const { el } = await show('Bakkerij De Graankorrel', { suggestions: [sugg('bakkerij de graankorrel', 2)] });
    await within(el).findByText('Voorstel: Boodschappen');
    fireEvent.click(fieldOf(el));
    expect(chipsOf()).toEqual([]);
  });

  const none: [string, string, () => Parameters<typeof stubApi>[0]][] = [
    ['another counterparty', 'Bakkerij De Graankorrel', () => ({ suggestions: [sugg('andere winkel', 2)] })],
    ['a category that is not in the tree', 'Bakkerij De Graankorrel', () => ({ suggestions: [sugg('bakkerij de graankorrel', 999)] })],
    ['an archived category', 'Bakkerij De Graankorrel', () => ({ suggestions: [sugg('bakkerij de graankorrel', 2)], categories: CATEGORIES.map((c) => (c.id === 2 ? { ...c, archived: true } : c)) })],
    ['a categorised row', 'TotalEnergies', () => ({ suggestions: [sugg('totalenergies', 1)] })],
    ['a row categorised by a rule', 'Colruyt Laagste Prijzen', () => ({ suggestions: [sugg('colruyt laagste prijzen', 4)] })],
    ['a row whose category is a suggestion', 'Colruyt Laagste Prijzen', () => ({ transactions: withRow(115, { categoryOrigin: 'suggestion', ruleId: null }), suggestions: [sugg('colruyt laagste prijzen', 4)] })],
    ['an uncategorised transfer', 'Naar spaarrekening', () => ({ transactions: withRow(111, { category: null, categoryOrigin: null }), suggestions: [sugg('naar spaarrekening', 2)] })],
    [
      'a split row',
      'Bakkerij De Graankorrel',
      () => ({
        transactions: withRow(112, { splits: [{ category: { id: 2, name: 'Boodschappen', colour: 'c2' }, amount: -400 }, { category: { id: 3, name: 'Vrije tijd', colour: 'c3' }, amount: -440 }] }),
        suggestions: [sugg('bakkerij de graankorrel', 2)],
      }),
    ],
  ];
  it.each(none)('shows no offer for %s', async (_what, name, state) => {
    const { api, el } = await show(name, state());
    await settled(api);
    expect(within(el).queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(within(el).queryByText(/^Voorstel/)).toBeNull();
  });

  it('shows no offer and no error when the request fails, and the rest of the detail works', async () => {
    const { api, el } = await show('Bakkerij De Graankorrel', {}, (a) => a.suggestions.mockRejectedValue(new ApiError(500, 'internal', 'Het ging mis met de voorstellen.')));
    await settled(api);
    expect(within(el).queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(screen.queryByText('Het ging mis met de voorstellen.')).toBeNull();
    fireEvent.click(fieldOf(el));
    fireEvent.click(tabIn('Vrije tijd'));
    fireEvent.click(tileIn('Vrije tijd'));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 3 }));
  });

  it('shows no offer to a read-only member, where the category cannot be changed', async () => {
    const { api, el } = await show('Colruyt Laagste Prijzen', {
      accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)),
      transactions: withRow(115, { category: null, categoryOrigin: null, ruleId: null }),
      suggestions: [sugg('colruyt laagste prijzen', 4)],
    });
    await settled(api);
    expect(within(el).getByText('Alleen lezen')).toBeTruthy();
    expect(within(el).queryByRole('button', { name: 'Gebruik voorstel' })).toBeNull();
    expect(within(el).queryByText(/^Voorstel/)).toBeNull();
  });

  it('still calls the pick offline (the toast says why) and marks the button', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { api, el } = await show('Bakkerij De Graankorrel', { suggestions: [sugg('bakkerij de graankorrel', 2)] });
    const use = await within(el).findByRole('button', { name: 'Gebruik voorstel' });
    expect(use.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(use);
    expect(toast()).toBe('Je bent offline · wijzigen kan weer zodra je verbinding hebt');
    expect(api.updateTransaction).not.toHaveBeenCalled();
  });

  // Using the offer is a pick: it goes to the drawer's "recent" categories, as the old pill and a pick in the drawer do.
  it('adds the category of the offer to the recents, like a pick in the drawer', async () => {
    const { api, el } = await show('Bakkerij De Graankorrel', { suggestions: [ai(10, 'out')] });
    expect(readRecents(1)).toEqual([]);
    fireEvent.click(await within(el).findByRole('button', { name: 'Gebruik voorstel' }));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 10 }));
    expect(readRecents(1)).toEqual([10]);
  });

  it('adds nothing to the recents offline, where the pick does not go through', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { el } = await show('Bakkerij De Graankorrel', { suggestions: [sugg('bakkerij de graankorrel', 2)] });
    fireEvent.click(await within(el).findByRole('button', { name: 'Gebruik voorstel' }));
    expect(toast()).toBe('Je bent offline · wijzigen kan weer zodra je verbinding hebt');
    expect(readRecents(1)).toEqual([]);
  });

  // 1.4.3: what AI said about the row, and asking it now. Only for a row that has no AI offer, while the add-on is on and ready.
  describe('Vraag AI', () => {
    const NAME = 'Bakkerij De Graankorrel';
    const on = { enabled: true, provider: 'gemini', model: 'm', leavesNetwork: true, ready: true };
    const at = '2026-12-21T23:30:00Z'; // 22 December in Brussels
    const none: AIState = { state: 'none', askedAt: at, categoryId: null };
    const answer = (categoryId: number): AIState => ({ state: 'answer', askedAt: at, categoryId });
    const askBtn = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-key="ask-ai"]');
    /** How often the state of a row was read: a desktop opens the first row by itself, which reads its own. */
    const reads = (api: ReturnType<typeof stubApi>, name: string) => api.aiState.mock.calls.filter(([id]) => id === TRANSACTIONS.find((t) => t.counterparty === name)!.id).length;
    /** The detail with its ask button on screen. */
    const asking = async (state: Parameters<typeof stubApi>[0] = {}, tweak?: (api: ReturnType<typeof stubApi>) => void) => {
      const r = await show(NAME, { aiStatus: on, ...state }, tweak);
      await waitFor(() => expect(askBtn(r.el)).toBeTruthy());
      return { ...r, d: within(r.el) };
    };

    it.each([
      ['unasked', { state: 'unasked', askedAt: null, categoryId: null }, 'AI heeft dit nog niet bekeken.', 'Vraag AI'],
      ['none', none, 'AI vond geen voorstel (22 dec).', 'Vraag AI opnieuw'],
      ['answer', answer(10), 'AI stelde Wonen › Energie voor (22 dec).', 'Vraag AI opnieuw'],
    ] as [string, AIState, string, string][])('says the state "%s" with one button', async (_state, aiState, line, button) => {
      const { api, el, d } = await asking({ aiState });
      expect(d.getByText(line)).toBeTruthy();
      expect(askBtn(el)).toBe(d.getByRole('button', { name: button }));
      expect(askBtn(el)?.textContent).toBe(button);
      expect(reads(api, NAME)).toBe(1);
      expect(api.askAI).not.toHaveBeenCalled();
    });

    const absent: [string, string, () => Parameters<typeof stubApi>[0]][] = [
      ['AI that is off', NAME, () => ({ aiStatus: { enabled: false } })],
      ['AI that is not ready', NAME, () => ({ aiStatus: { ...on, ready: false } })],
      ['an AI offer on the row', NAME, () => ({ suggestions: [ai(2, 'out')] })],
      ['a categorised row', 'TotalEnergies', () => ({})],
      ['an uncategorised transfer', 'Naar spaarrekening', () => ({ transactions: withRow(111, { category: null, categoryOrigin: null }) })],
      [
        'a read-only row',
        'Colruyt Laagste Prijzen',
        () => ({
          accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)),
          transactions: withRow(115, { category: null, categoryOrigin: null, ruleId: null }),
        }),
      ],
    ];
    it.each(absent)('shows nothing for %s and does not read a state', async (_what, name, state) => {
      const { api, el } = await show(name, { aiStatus: on, ...state() });
      await waitFor(() => expect(api.aiStatus).toHaveBeenCalled());
      await settled(api);
      expect(askBtn(el)).toBeNull();
      expect(within(el).queryByText(/^AI /)).toBeNull();
      expect(reads(api, name)).toBe(0);
    });

    it('shows nothing when the state cannot be read', async () => {
      const { api, el } = await show(NAME, { aiStatus: on }, (a) => a.aiState.mockRejectedValue(new ApiError(400, 'invalid', 'Voor deze transactie kan AI geen voorstel doen.')));
      await waitFor(() => expect(api.aiState).toHaveBeenCalled());
      await settled(api);
      expect(askBtn(el)).toBeNull();
      expect(screen.queryByText('Voor deze transactie kan AI geen voorstel doen.')).toBeNull();
    });

    it('loads the suggestions again when AI answered after the page had them (the step after a sync), and leaves the focus alone', async () => {
      const { api, d } = await show(NAME, { aiStatus: on, aiState: answer(10) }, (a) => a.suggestions.mockResolvedValueOnce([]).mockResolvedValue([ai(10, 'out')])).then((r) => ({ ...r, d: within(r.el) }));
      expect(await d.findByText('Voorstel van AI: Wonen › Energie')).toBeTruthy();
      expect(document.activeElement).not.toBe(useOffer(d));
      expect(api.askAI).not.toHaveBeenCalled();
    });

    it('loads them once for an answer the user decided before', async () => {
      const { api, d } = await asking({ aiState: answer(2) });
      expect(d.getByText('AI stelde Boodschappen voor (22 dec).')).toBeTruthy();
      await settled(api);
      const lists = api.suggestions.mock.calls.length;
      await settled(api);
      expect(api.suggestions).toHaveBeenCalledTimes(lists);
      expect(reads(api, NAME)).toBe(1);
    });

    it('asks once, says it is busy, then shows the offer with the focus on "Gebruik voorstel"', async () => {
      let reply!: (s: AIState) => void;
      const { api, el, d } = await asking({ askAI: () => new Promise((r) => (reply = r)) });
      const btn = askBtn(el)!;
      btn.focus();
      fireEvent.click(btn);
      fireEvent.click(btn); // a double tap
      expect(api.askAI).toHaveBeenCalledTimes(1);
      expect(api.askAI).toHaveBeenCalledWith(112);
      expect(btn.textContent).toBe('AI denkt na…');
      expect(btn.getAttribute('aria-busy')).toBe('true');
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      // A question can take long: the rest of the detail stays usable.
      expect(fieldOf(el).getAttribute('aria-disabled')).toBeNull();

      const lists = api.suggestions.mock.calls.length;
      api.suggestions.mockResolvedValue([ai(10, 'out')]);
      await act(async () => reply(answer(10)));
      expect(await d.findByText('Voorstel van AI: Wonen › Energie')).toBeTruthy();
      expect(api.suggestions).toHaveBeenCalledTimes(lists + 1);
      expect(askBtn(el)).toBeNull();
      expect(d.queryByText(/^AI /)).toBeNull();
      expect(document.activeElement).toBe(useOffer(d));
    });

    it('leaves the focus where the user went meanwhile', async () => {
      let reply!: (s: AIState) => void;
      const { api, el, d } = await asking({ askAI: () => new Promise((r) => (reply = r)) });
      fireEvent.click(askBtn(el)!);
      fieldOf(el).focus();
      api.suggestions.mockResolvedValue([ai(10, 'out')]);
      await act(async () => reply(answer(10)));
      await d.findByText('Voorstel van AI: Wonen › Energie');
      expect(document.activeElement).toBe(fieldOf(el));
    });

    it('says so when AI finds nothing, and can be asked again', async () => {
      const { api, el, d } = await asking({ askAI: async () => none });
      fireEvent.click(askBtn(el)!);
      expect(await d.findByText('AI vond geen voorstel (22 dec).')).toBeTruthy();
      expect(askBtn(el)?.textContent).toBe('Vraag AI opnieuw');
      fireEvent.click(askBtn(el)!);
      await waitFor(() => expect(api.askAI).toHaveBeenCalledTimes(2));
    });

    it('keeps the line and shows the message when asking fails', async () => {
      const { api, el, d } = await asking({ aiState: none, askAI: async () => Promise.reject(new ApiError(429, 'ai_limit', 'De daglimiet van AI is bereikt. Probeer het morgen opnieuw.')) });
      const lists = api.suggestions.mock.calls.length;
      fireEvent.click(askBtn(el)!);
      await waitFor(() => expect(toast()).toBe('De daglimiet van AI is bereikt. Probeer het morgen opnieuw.'));
      expect(d.getByText('AI vond geen voorstel (22 dec).')).toBeTruthy();
      expect(askBtn(el)?.textContent).toBe('Vraag AI opnieuw');
      expect(askBtn(el)?.getAttribute('aria-busy')).toBeNull();
      expect(api.suggestions).toHaveBeenCalledTimes(lists);
    });

    it('asks nothing offline', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const { api, el } = await asking();
      expect(askBtn(el)?.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(askBtn(el)!);
      expect(toast()).toBe('Je bent offline · wijzigen kan weer zodra je verbinding hebt');
      expect(api.askAI).not.toHaveBeenCalled();
    });

    it('asks AI from the suggestion line', async () => {
      const { api, el, d } = await asking({ suggestions: [sugg('bakkerij de graankorrel', 2)], askAI: async () => answer(10) });
      const line = d.getByText('Voorstel: Boodschappen').closest('.tx-offer') as HTMLElement;
      const btn = within(line).getByRole('button', { name: 'Vraag AI' });
      expect(btn).toBe(askBtn(el));
      expect(btn.textContent).toBe('AI');
      expect(btn.querySelector('svg')).toBeTruthy();
      expect(d.queryByText('AI heeft dit nog niet bekeken.')).toBeNull();
      btn.focus();
      fireEvent.click(btn);
      // The list keeps Saldo's own suggestion: the answer replaces it in this detail only.
      expect(await d.findByText('Voorstel van AI: Wonen › Energie')).toBeTruthy();
      expect(d.queryByText('Voorstel: Boodschappen')).toBeNull();
      expect(askBtn(el)).toBeNull();
      expect(document.activeElement).toBe(useOffer(d));
      fireEvent.click(useOffer(d));
      await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 10 }));
    });

    it("keeps Saldo's own suggestion first beside an earlier answer of AI, and names that one", async () => {
      // Only this row has an answer: a desktop opens the first row by itself.
      const { api, d } = await asking({ suggestions: [sugg('bakkerij de graankorrel', 2)] }, (a) => a.aiState.mockImplementation(async (id: number) => (id === 112 ? answer(10) : none)));
      expect(d.getByText('Voorstel: Boodschappen')).toBeTruthy();
      expect(d.getByText('AI stelde Wonen › Energie voor (22 dec).')).toBeTruthy();
      await settled(api);
      expect(api.suggestions).toHaveBeenCalledTimes(1); // nothing newer to expect: the list never holds both
    });

    it('offers a category the user refused before when AI gives it now', async () => {
      const { el, d } = await asking({ askAI: async () => answer(10) }); // the list does not offer it
      fireEvent.click(askBtn(el)!);
      expect(await d.findByText('Voorstel van AI: Wonen › Energie')).toBeTruthy();
    });

    it('says so when AI agrees', async () => {
      const { api, el, d } = await asking({ suggestions: [sugg('bakkerij de graankorrel', 2)], askAI: async () => answer(2) });
      fireEvent.click(askBtn(el)!);
      expect(await d.findByText('AI stelt hetzelfde voor (22 dec).')).toBeTruthy();
      expect(d.getByText('Voorstel: Boodschappen')).toBeTruthy();
      expect(askBtn(el)).toBe(d.getByRole('button', { name: 'Vraag AI opnieuw' }));
      fireEvent.click(useOffer(d));
      await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(112, { categoryId: 2 }));
    });

    it('says under the suggestion line that AI found nothing', async () => {
      const { d } = await asking({ suggestions: [sugg('bakkerij de graankorrel', 2)], aiState: none });
      expect(d.getByText('AI vond geen voorstel (22 dec).')).toBeTruthy();
      expect(d.getAllByRole('button', { name: /Vraag AI/ })).toHaveLength(1);
    });
  });
});

describe('Transactie detail · suggestion offer, fetched once', () => {
  it('is fetched once for the page, not once per opened row', async () => {
    desktop();
    const api = stubApi({ suggestions: [{ counterpartyKey: 'bakkerij de graankorrel', counterparty: 'Bakkerij De Graankorrel', categoryId: 2, confidence: 80, level: 'high', seen: 5, open: 1 }] });
    renderAt('/transacties');
    await screen.findByText('Bol.com', { selector: '.tx-name' });
    const panel = within(document.querySelector('.tx-panel') as HTMLElement);
    fireEvent.click(row('Bakkerij De Graankorrel'));
    expect(await panel.findByText('Voorstel: Boodschappen')).toBeTruthy();
    fireEvent.click(row('TotalEnergies'));
    await panel.findByText('Zelf gekozen');
    fireEvent.click(row('Bakkerij De Graankorrel'));
    expect(await panel.findByText('Voorstel: Boodschappen')).toBeTruthy();
    expect(api.suggestions).toHaveBeenCalledTimes(1);
  });
});

describe('Transactie detail · source strip', () => {
  it('names the rule and links editors to it', async () => {
    stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(await within(dialog).findByText('Via regel ‘Colruyt’')).toBeTruthy();
    expect(within(dialog).getByText('Geldt ook voor nieuwe transacties')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Regel aanpassen' }).getAttribute('href')).toBe('/categorieen?tab=regels&regel=3');
  });

  it('says "Via een regel" without a link when the rule is not visible', async () => {
    stubApi({ transactions: withRow(115, { ruleId: null }) });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByText('Via een regel')).toBeTruthy();
    expect(within(dialog).queryByRole('link', { name: 'Regel aanpassen' })).toBeNull();
  });

  it('shows the import origin', async () => {
    stubApi({ transactions: withRow(115, { categoryOrigin: 'import', ruleId: null }) });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByText('Uit je importbestand')).toBeTruthy();
  });
});

describe('Transactie detail · read-only member', () => {
  it('shows no edit controls, the note read-only and the rule without a link', async () => {
    const api = stubApi({
      accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)),
      transactions: withRow(115, { note: 'Weekboodschappen' }),
    });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(await within(dialog).findByText('Via regel ‘Colruyt’')).toBeTruthy();
    expect(within(dialog).getByText('Alleen lezen')).toBeTruthy();
    expect(within(dialog).getByText('Weekboodschappen', { selector: 'dd' })).toBeTruthy();
    expect(within(dialog).queryByRole('link')).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    // The transfer mark is the viewer's own setting, so it stays.
    expect(within(dialog).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Sluiten', 'Niet meetellen in Overzicht']);
    expect(api.similarPreview).not.toHaveBeenCalled();
  });

  it('shows a split read-only', async () => {
    stubApi({
      accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const } : a)),
      transactions: withRow(115, {
        category: null,
        categoryOrigin: null,
        ruleId: null,
        splits: [
          { category: { id: 2, name: 'Boodschappen', colour: 'c2' }, amount: -6492 },
          { category: { id: 3, name: 'Vrije tijd', colour: 'c3' }, amount: -2150 },
        ],
      }),
    });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByText('Verdeling')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Splitsing aanpassen/ })).toBeNull();
  });
});

describe('Transactie detail · apply to similar', () => {
  it('previews how many other rows change, with the cases that stay', async () => {
    stubApi({ similar: { count: 14, skipped: { manual: 2, import: 0, split: 0, rule: 0 } } });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    const box = await within(dialog).findByRole('checkbox', { name: 'Toepassen op vergelijkbare en regel maken' });
    expect((box as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(box.getAttribute('aria-describedby')).toContain('-skip'));
    expect(within(dialog).getByText('Ook 14 andere transacties van Colruyt Laagste Prijzen krijgen deze categorie.')).toBeTruthy();
    expect(within(dialog).getByText('2 overgeslagen: 2 zelf gekozen · die blijven staan.')).toBeTruthy();
  });

  it('says only new rows follow when there are no others, and mentions the members for an account rule', async () => {
    stubApi({ similar: { count: 0, scope: 'account' } });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(
      await within(dialog).findByText('Nieuwe transacties van Colruyt Laagste Prijzen krijgen deze categorie. De regel geldt voor alle leden van de Gedeelde rekening.'),
    ).toBeTruthy();
  });

  it('hides the checkbox without a counterparty and disables it without a category', async () => {
    stubApi({ similar: { counterparty: '' } });
    const { unmount } = renderAt('/transacties');
    let dialog = await open('Colruyt Laagste Prijzen');
    await waitFor(() => expect(within(dialog).queryByRole('checkbox')).toBeNull());
    unmount();

    stubApi();
    renderAt('/transacties');
    dialog = await open('Bakkerij De Graankorrel');
    const box = within(dialog).getByRole('checkbox', { name: 'Toepassen op vergelijkbare en regel maken' }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(within(dialog).getByText('Kies eerst een categorie.')).toBeTruthy();
  });

  it('applies on save, toasts the result, reloads the list and closes the sheet', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Toepassen op vergelijkbare en regel maken' }));
    const pages = api.transactions.mock.calls.filter(([q]) => q?.limit === 50).length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt · 14 andere bijgewerkt'));
    expect(api.applySimilar).toHaveBeenCalledWith(115);
    expect(api.updateTransaction).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.transactions.mock.calls.filter(([q]) => q?.limit === 50).length).toBe(pages + 1));
  });

  it('loads the rules again after the apply, so the rows the new rule changed name it', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(await within(dialog).findByRole('checkbox'));
    // On the server now: rule 12 exists and gave TotalEnergies its category.
    const rows = withRow(114, { categoryOrigin: 'rule', ruleId: 12 });
    api.rules.mockResolvedValue([...RULES, { ...RULES[0], id: 12, accountId: null, counterparty: 'TotalEnergies', categoryId: 4 }]);
    api.transactions.mockImplementation(async (q = {}) => {
      const items = rows.filter((t) => !q.uncategorised || (!t.category && !t.transfer));
      return { items: items.slice(0, q.limit ?? 50), next: null, total: items.length };
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt · 14 andere bijgewerkt'));
    await waitFor(() => expect(api.rules).toHaveBeenCalledTimes(2));
    const other = await open('TotalEnergies');
    expect(await within(other).findByText('Via regel ‘TotalEnergies’')).toBeTruthy();
  });

  it('toasts a reused rule and the skipped rows', async () => {
    stubApi({ applied: { ruleCreated: false, updated: 3 } });
    renderAt('/transacties');
    let dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(await within(dialog).findByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel bijgewerkt · 3 andere bijgewerkt'));

    stubApi({ applied: { skipped: { manual: 2, import: 0, split: 0, rule: 0 } } });
    dialog = await open('Colruyt Laagste Prijzen');
    // Unchecked again each time a row is opened.
    const box = await within(dialog).findByRole('checkbox');
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt · 14 andere bijgewerkt · 2 overgeslagen: 2 zelf gekozen'));
  });

  it('keeps the desktop panel open with "Via nieuwe regel" until another row is chosen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    stubApi();
    renderAt('/transacties');
    await screen.findByText('Bol.com', { selector: '.tx-name' });
    fireEvent.click(row('Colruyt Laagste Prijzen'));
    const panel = within(document.querySelector('.tx-panel') as HTMLElement);
    fireEvent.click(await panel.findByRole('checkbox'));
    fireEvent.click(panel.getByRole('button', { name: 'Opslaan' }));
    expect(await panel.findByText('Via nieuwe regel ‘Colruyt Laagste Prijzen’')).toBeTruthy();
    expect(panel.getByRole('link', { name: 'Regel bekijken' }).getAttribute('href')).toBe('/categorieen?tab=regels&regel=12');
    expect(row('Colruyt Laagste Prijzen').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(row('TotalEnergies'));
    fireEvent.click(row('Colruyt Laagste Prijzen'));
    // The row is manual now (the server answer); the "new rule" strip is gone.
    expect(await panel.findByText('Zelf gekozen')).toBeTruthy();
    expect(panel.queryByText(/Via nieuwe regel/)).toBeNull();
  });
});

describe('Transactie detail · note', () => {
  it('saves a cleaned note, and "" clears it', async () => {
    const api = stubApi({ transactions: withRow(114, { note: 'Tanken' }) });
    renderAt('/transacties');
    let dialog = await open('Bakkerij De Graankorrel');
    const input = within(dialog).getByRole('textbox', { name: 'Notitie' });
    expect(input.getAttribute('maxlength')).toBe('200');
    expect(input.getAttribute('placeholder')).toBe('Bijvoorbeeld: verjaardagscadeau');
    fireEvent.change(input, { target: { value: '  voor het   feest ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Opgeslagen'));
    expect(api.updateTransaction).toHaveBeenCalledWith(112, { note: 'voor het feest' });
    expect(screen.queryByRole('dialog')).toBeNull();

    dialog = await open('TotalEnergies');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Notitie' }), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalledWith(114, { note: '' }));
  });

  it('tells members of a shared account who sees the note', async () => {
    stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByRole('textbox', { name: 'Notitie' }).getAttribute('aria-describedby')).toBeTruthy();
    expect(within(dialog).getByText('Zichtbaar voor iedereen met toegang tot deze rekening')).toBeTruthy();
  });
});

describe('Transactie detail · offline', () => {
  it('disables the controls and explains, without sending anything', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('TotalEnergies');
    expect(within(dialog).getByText('Je bent offline. Opslaan kan weer zodra je verbinding hebt.')).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: 'Notitie' }).hasAttribute('readonly')).toBe(true);
    const save = within(dialog).getByRole('button', { name: 'Opslaan' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(save);
    // Browsing the drawer still works offline; picking toasts and keeps the drawer open, so nobody loses their place.
    fireEvent.click(await within(dialog).findByRole('button', { name: /^Categorie: / }));
    fireEvent.click(tabIn('Wonen'));
    const alone = tileIn('Wonen, geen subcategorie');
    expect(alone.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(alone);
    expect(toast()).toBe('Je bent offline · wijzigen kan weer zodra je verbinding hebt');
    expect(drawer()).toBeTruthy();
    expect((within(dialog).getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    expect(api.updateTransaction).not.toHaveBeenCalled();
    expect(api.applySimilar).not.toHaveBeenCalled();
  });
});

// Opslaan stays in view while the detail scrolls (1.4.1): the sticky rule of `.tx-bar` in Transacties.css, which needs the bar to be a
// child of .tx-detail inside the scrolling sheet or panel (a wrapper in between must not clip). jsdom has no layout: this pins the
// structure, the CSS test pins the rule, and the demo shows the result. The bar is a wrapper, not the button, so that the button
// can be dimmed (aria-disabled) without the content scrolling under it showing through.
describe.each(['phone', 'desktop'] as const)('Transactie detail · Opslaan footer (%s)', (mode) => {
  /** The detail of a row: the phone sheet, or the panel of a desktop. */
  async function show(name: string, state: Parameters<typeof stubApi>[0] = {}) {
    if (mode === 'desktop') desktop();
    stubApi(state);
    renderAt('/transacties');
    if (mode === 'phone') return open(name);
    await screen.findByText(name, { selector: '.tx-name' });
    fireEvent.click(row(name));
    const panel = document.querySelector('.tx-panel') as HTMLElement;
    await within(panel).findByRole('button', { name: 'Opslaan' });
    return panel;
  }
  const scroller = mode === 'phone' ? '.tx-sheet' : '.tx-panel';

  it('puts the save button in a .tx-bar that is the last child of .tx-detail, which sits in the scrolling ' + (mode === 'phone' ? 'sheet' : 'panel'), async () => {
    const el = await show('Bakkerij De Graankorrel');
    const save = within(el).getByRole('button', { name: 'Opslaan' });
    expect(save.classList.contains('tx-save')).toBe(true);
    const bar = save.parentElement as HTMLElement;
    expect(bar.classList.contains('tx-bar')).toBe(true);
    const detail = bar.parentElement as HTMLElement;
    expect(detail.classList.contains('tx-detail--' + (mode === 'phone' ? 'sheet' : 'panel'))).toBe(true);
    expect(detail.lastElementChild).toBe(bar);
    expect(detail.closest(scroller)).not.toBeNull();
  });

  it('makes the buttons of the split editor a .tx-bar too, a direct child of .tx-detail', async () => {
    const el = await show('Colruyt Laagste Prijzen');
    fireEvent.click(await within(el).findByRole('button', { name: 'Splitsen' }));
    const save = within(el).getByRole('button', { name: 'Opslaan' });
    expect(save.getAttribute('data-key')).toBe('ssave');
    const bar = save.parentElement as HTMLElement;
    expect(bar.classList.contains('tx-btns')).toBe(true);
    expect(bar.classList.contains('tx-bar')).toBe(true);
    expect(bar.parentElement?.classList.contains('tx-detail')).toBe(true);
    expect(bar.closest(scroller)).not.toBeNull();
  });

  // The shadow of a stuck .tx-bar paints surface colour up to 110 px below it, over every later sibling that is not positioned: the
  // unsplit button and the offline hint would be blank (and still clickable). So the bar must be the last child, as in the detail view.
  it('keeps the unsplit button and the offline hint above the bar of an already split row, the bar being the last child of .tx-detail', async () => {
    const splits: Split[] = [
      { category: { id: 2, name: 'Boodschappen', colour: 'c2' }, amount: -6492 },
      { category: { id: 3, name: 'Vrije tijd', colour: 'c3' }, amount: -2150 },
    ];
    const el = await show('Colruyt Laagste Prijzen', { transactions: withRow(115, { splits }) });
    fireEvent.click(await within(el).findByRole('button', { name: 'Splitsing aanpassen' }));
    const save = await within(el).findByRole('button', { name: 'Opslaan' });
    expect(save.getAttribute('data-key')).toBe('ssave');
    // The editor is open; losing the connection now shows the hint (opening it offline is refused).
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    const bar = save.parentElement as HTMLElement;
    const detail = bar.parentElement as HTMLElement;
    const unsplit = within(el).getByRole('button', { name: 'Splitsing ongedaan maken' });
    const hint = el.querySelector('.offline-hint') as HTMLElement;
    expect(hint).not.toBeNull();
    expect(unsplit.parentElement).toBe(detail);
    expect(hint.parentElement).toBe(detail);
    expect(detail.lastElementChild).toBe(bar);
    for (const sibling of [unsplit, hint]) expect(sibling.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('Transactie detail · split', () => {
  it('validates the parts, saves them signed and undoes the split', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Splitsen' }));
    const cat1 = within(dialog).getByRole('button', { name: 'Categorie van deel 1: Boodschappen' });
    expect(document.activeElement).toBe(cat1);
    expect(cat1.textContent).toBe('🏷️Boodschappen');
    const rest = () => dialog.querySelector('.tx-rest-wrap') as HTMLElement;
    expect(rest().getAttribute('aria-live')).toBe('polite');
    expect(rest().textContent).toBe('Nog te verdelen€ 86,42Verdeel het hele bedrag om op te slaan.');
    const save = () => within(dialog).getByRole('button', { name: 'Opslaan' });
    expect(save().getAttribute('aria-disabled')).toBe('true');

    const amount2 = within(dialog).getByLabelText('Bedrag van deel 2');
    expect(amount2.getAttribute('inputmode')).toBe('decimal');
    fireEvent.change(within(dialog).getByLabelText('Bedrag van deel 1'), { target: { value: '64,92' } });
    fireEvent.change(amount2, { target: { value: '30' } });
    expect(rest().textContent).toBe('Te veel verdeeld€ 8,50Samen is dat meer dan het bedrag van de transactie.');
    fireEvent.change(amount2, { target: { value: '21,50' } });
    expect(rest().textContent).toBe('Nog te verdelen€ 0,00Kies voor elk deel een categorie.');
    fireEvent.click(save());
    expect(toast()).toBe('Kies voor elk deel een categorie.');
    expect(api.splitTransaction).not.toHaveBeenCalled();
    const cat2 = within(dialog).getByRole('button', { name: 'Categorie van deel 2: Kies een categorie' });
    expect(cat2.getAttribute('aria-expanded')).toBe('false');
    expect(cat2.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(cat2);
    expect(cat2.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(tabIn('Vrije tijd', 'Categorie van deel 2'));
    fireEvent.click(tileIn('Vrije tijd', 'Categorie van deel 2'));
    // Choosing closes the drawer and puts focus back on the part's button.
    await gone('Categorie van deel 2');
    expect(cat2.getAttribute('aria-expanded')).toBe('false');
    expect(cat2.textContent).toBe('🏷️Vrije tijd');
    expect(document.activeElement).toBe(cat2);
    expect(save().getAttribute('aria-disabled')).toBe('false');
    fireEvent.click(save());

    await waitFor(() => expect(toast()).toBe('Gesplitst over 2 categorieën'));
    expect(api.splitTransaction).toHaveBeenCalledWith(115, [
      { categoryId: 2, amount: -6492 },
      { categoryId: 3, amount: -2150 },
    ]);
    expect(within(dialog).getByText('Verdeling')).toBeTruthy();
    // Focus is back on the button that opened the editor in the same commit, not a tick later.
    expect(document.activeElement?.textContent).toBe('Splitsing aanpassen');
    expect(within(dialog).getByText('Gesplitst · 2 categorieën', { selector: 'dd' })).toBeTruthy();
    // Phone: the split chip in the sub line; desktop: the split chip in the category column.
    expect(within(row('Colruyt Laagste Prijzen')).getAllByText('Gesplitst · 2 categorieën').map((x) => x.className)).toEqual(['tx-splitchip only-phone', 'tx-cat tx-cat--split']);
    expect(within(dialog).queryByRole('button', { name: /^Categorie: / })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Splitsing aanpassen' }));
    expect((within(dialog).getByLabelText('Bedrag van deel 2') as HTMLInputElement).value).toBe('21,50');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Splitsing ongedaan maken' }));
    await waitFor(() => expect(toast()).toBe('Splitsing ongedaan gemaakt'));
    expect(api.unsplitTransaction).toHaveBeenCalledWith(115);
    expect(within(dialog).getByRole('button', { name: /^Categorie: / })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Splitsen');
  });

  it('picks a subcategory for a part in the drawer of its button and sends it', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Splitsen' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Categorie van deel 1: Kies een categorie' }));
    fireEvent.click(tabIn('Wonen', 'Categorie van deel 1'));
    fireEvent.click(tileIn('Energie', 'Categorie van deel 1'));
    const cat1 = within(dialog).getByRole('button', { name: 'Categorie van deel 1: Wonen › Energie' });
    expect(cat1.textContent).toBe('⚡Wonen › Energie');
    await gone('Categorie van deel 1');
    expect(document.activeElement).toBe(cat1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Categorie van deel 2: Kies een categorie' }));
    fireEvent.click(tabIn('Overig', 'Categorie van deel 2'));
    fireEvent.click(tileIn('Overig', 'Categorie van deel 2'));
    await gone('Categorie van deel 2');
    fireEvent.change(within(dialog).getByLabelText('Bedrag van deel 1'), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText('Bedrag van deel 2'), { target: { value: '3,40' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Gesplitst over 2 categorieën'));
    expect(api.splitTransaction).toHaveBeenCalledWith(112, [
      { categoryId: 10, amount: -500 },
      { categoryId: 6, amount: -340 },
    ]);
  });

  it('adds parts up to ten and never removes below two; cancel goes back', async () => {
    stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Splitsen' }));
    expect(within(dialog).getByRole('button', { name: 'Deel 1 verwijderen' }).hasAttribute('disabled')).toBe(true);
    const add = within(dialog).getByRole('button', { name: 'Deel toevoegen' });
    for (let i = 0; i < 8; i++) fireEvent.click(add);
    expect(within(dialog).getAllByLabelText(/^Bedrag van deel/)).toHaveLength(10);
    expect(add.hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deel 3 verwijderen' }));
    expect(within(dialog).getAllByLabelText(/^Bedrag van deel/)).toHaveLength(9);
    expect(add.hasAttribute('disabled')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Annuleren' }));
    expect(within(dialog).getByRole('button', { name: /^Categorie: / })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Splitsen');
  });

  it('cannot split a pending row', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bol.com');
    const split = await within(dialog).findByRole('button', { name: 'Splitsen' });
    expect(split.getAttribute('aria-disabled')).toBe('true');
    expect(within(dialog).getByText('Splitsen kan pas als de bank de transactie boekt.').id).toBe(split.getAttribute('aria-describedby'));
    fireEvent.click(split);
    expect(within(dialog).queryByLabelText('Categorie van deel 1')).toBeNull();
    expect(api.splitTransaction).not.toHaveBeenCalled();
  });
});

// Phase 0.6-3: the kind of a transfer and the viewer's own "is / is not a transfer" mark.
describe('Transactie detail · transfer', () => {
  /** Row 111 as an uncategorised transfer of that kind. */
  const transferRow = (transferKind: Transaction['transferKind']) => withRow(111, { category: null, categoryOrigin: null, transferKind });

  it.each([
    ['saved', 'Gespaard', 'Overschrijving naar je spaarrekening of belegging. Telt als gespaard, niet als uitgave.'],
    ['shared', 'Naar gedeelde rekening', 'Overschrijving naar de gedeelde rekening. Telt niet als uitgave van je persoonlijke rekening in Alles.'],
    ['internal', 'Tussen je eigen rekeningen', 'Je verplaatst eigen geld tussen twee van je rekeningen. Het telt niet mee in het totaal van Overzicht; per rekening zie je het wel.'],
    // An answer without a kind counts as between own accounts.
    [null, 'Tussen je eigen rekeningen', 'Je verplaatst eigen geld tussen twee van je rekeningen. Het telt niet mee in het totaal van Overzicht; per rekening zie je het wel.'],
  ] as const)('names a transfer of kind %s in the row and explains it in the detail', async (kind, label, note) => {
    stubApi({ transactions: transferRow(kind) });
    renderAt('/transacties');
    const dialog = await open('Naar spaarrekening');
    // The phone line and the desktop chip of the row.
    expect(within(row('Naar spaarrekening')).getAllByText(label)).toHaveLength(2);
    expect(within(dialog).getByText(note)).toBeTruthy();
    expect(within(dialog).getByText(label, { selector: 'dd' })).toBeTruthy();
    expect(within(dialog).queryByText('Kies een categorie')).toBeNull();
  });

  it('marks a transfer as no transfer at once: saves, toasts, updates the row and refreshes the counts', async () => {
    const api = stubApi({ transactions: transferRow('saved') });
    renderAt('/transacties');
    const dialog = await open('Naar spaarrekening');
    expect(within(dialog).queryByRole('button', { name: 'Terug naar automatisch' })).toBeNull();
    const counts = api.transactions.mock.calls.length;
    const alerts = api.alerts.mock.calls.length;

    fireEvent.click(within(dialog).getByRole('button', { name: 'Wel meetellen' }));
    await waitFor(() => expect(api.setTransfer).toHaveBeenCalledWith(111, false));
    await waitFor(() => expect(toast()).toBe('Telt weer mee'));
    // An uncategorised expense now: the picker, the label and the red amount.
    expect(await within(dialog).findByText('Kies een categorie')).toBeTruthy();
    expect(within(row('Naar spaarrekening')).getAllByText('Niet gecategoriseerd').length).toBeGreaterThan(0);
    expect(row('Naar spaarrekening').querySelector('.tx-amount')!.classList.contains('neg')).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Terug naar automatisch' })).toBeTruthy();
    // The count chip and the shell (badge, alerts) are asked again.
    await waitFor(() => expect(api.transactions.mock.calls.slice(counts).filter(([q]) => q?.uncategorised && q.limit === 1).length).toBeGreaterThanOrEqual(2));
    expect(api.alerts.mock.calls.length).toBeGreaterThan(alerts);
  });

  it('marks a row as a transfer and goes back to automatic, keeping focus on the toggle', async () => {
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    expect(within(dialog).queryByRole('button', { name: 'Terug naar automatisch' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' }));
    await waitFor(() => expect(api.setTransfer).toHaveBeenCalledWith(112, true));
    expect(await within(dialog).findByText('Je verplaatst eigen geld tussen twee van je rekeningen. Het telt niet mee in het totaal van Overzicht; per rekening zie je het wel.')).toBeTruthy();
    await waitFor(() => expect(toast()).toBe('Telt niet meer mee in Overzicht'));
    expect(within(dialog).queryByText('Kies een categorie')).toBeNull();
    expect(row('Bakkerij De Graankorrel').querySelector('.tx-amount')!.classList.contains('neg')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Terug naar automatisch' }));
    await waitFor(() => expect(api.setTransfer).toHaveBeenLastCalledWith(112, null));
    await waitFor(() => expect(toast()).toBe('Weer automatisch'));
    expect(await within(dialog).findByText('Kies een categorie')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Terug naar automatisch' })).toBeNull();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' }));
  });

  it('offers the way back for a row the viewer marked as no transfer', async () => {
    const api = stubApi({ transactions: withRow(111, { category: null, categoryOrigin: null, transfer: false, transferKind: null, transferOverride: false }) });
    renderAt('/transacties');
    const dialog = await open('Naar spaarrekening');
    expect(within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Terug naar automatisch' }));
    await waitFor(() => expect(api.setTransfer).toHaveBeenCalledWith(111, null));
  });

  it('lets a read-only member mark a transfer too, it is their own setting', async () => {
    const api = stubApi({ accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)) });
    renderAt('/transacties');
    const dialog = await open('Colruyt Laagste Prijzen');
    expect(within(dialog).getByText('Alleen lezen')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' }));
    await waitFor(() => expect(api.setTransfer).toHaveBeenCalledWith(115, true));
    expect(await within(dialog).findByRole('button', { name: 'Wel meetellen' })).toBeTruthy();
    expect(api.updateTransaction).not.toHaveBeenCalled();
  });

  it('toasts the server message when marking fails and keeps the button', async () => {
    const api = stubApi();
    api.setTransfer.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Deze transactie bestaat niet meer.'));
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const mark = within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' });
    fireEvent.click(mark);
    await waitFor(() => expect(toast()).toBe('Deze transactie bestaat niet meer.'));
    expect(mark.getAttribute('aria-disabled')).toBeNull();
    expect(mark.getAttribute('aria-busy')).toBeNull();
    expect(mark.textContent).toBe('Niet meetellen in Overzicht');
  });

  it('sends one request for a double press and shows it is busy', async () => {
    const api = stubApi();
    let done: (t: Transaction) => void = () => {};
    api.setTransfer.mockImplementation(() => new Promise((r) => (done = r)));
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const mark = within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' });
    fireEvent.click(mark);
    fireEvent.click(mark);
    expect(api.setTransfer).toHaveBeenCalledTimes(1);
    expect(mark.getAttribute('aria-disabled')).toBe('true');
    expect(mark.getAttribute('aria-busy')).toBe('true');
    await act(async () => done({ ...TRANSACTIONS[3], transfer: true, transferKind: 'internal', transferOverride: true }));
    expect(mark.getAttribute('aria-busy')).toBeNull();
  });

  it('does not send the mark offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const api = stubApi();
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    const mark = within(dialog).getByRole('button', { name: 'Niet meetellen in Overzicht' });
    expect(mark.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(mark);
    expect(toast()).toBe('Je bent offline · wijzigen kan weer zodra je verbinding hebt');
    expect(api.setTransfer).not.toHaveBeenCalled();
  });
});

describe('Transactie detail · contribution (0.6-5)', () => {
  /** An incoming payment of € 450 on the shared account (id 4), from a sender nobody declared yet. */
  const INCOMING: Transaction = { ...TRANSACTIONS[1], id: 118, amount: 45000, counterparty: 'Partner Janssens', communication: 'Bijdrage november', category: null, categoryOrigin: null, ruleId: null };
  const rows = (extra: Transaction[]) => [...TRANSACTIONS, ...extra];

  it('claims the sender of an incoming payment on a shared account, and the row becomes "Jouw bijdrage"', async () => {
    const api = stubApi({ transactions: rows([INCOMING]) });
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    expect(within(row('Partner Janssens')).queryByText('Jouw bijdrage')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'mij' }));
    await waitFor(() => expect(api.addContributionSender).toHaveBeenCalledWith(4, { transactionId: 118 }));
    await waitFor(() => expect(toast()).toBe('Opgeslagen: deze afzender telt voortaan als jouw bijdrage'));
    // The label is on the row and in the detail, and the button is gone: a second press would be refused.
    expect(within(row('Partner Janssens')).getByText('Jouw bijdrage')).toBeTruthy();
    expect(within(dialog).getByText('Jouw bijdrage')).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
  });

  it('shows the server’s message when the sender cannot be claimed, and the button stays', async () => {
    const api = stubApi({ transactions: rows([INCOMING]) });
    api.addContributionSender.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Deze afzender hoort al bij Partner.'));
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    const claim = within(dialog).getByRole('button', { name: 'mij' });
    fireEvent.click(claim);
    await waitFor(() => expect(toast()).toBe('Deze afzender hoort al bij Partner.'));
    expect(claim.getAttribute('aria-busy')).toBeNull();
    expect(within(row('Partner Janssens')).queryByText('Jouw bijdrage')).toBeNull();
  });

  it('makes the payment the contribution of someone without Saldo: a name only, the server takes the IBAN from the row (0.8.1-7)', async () => {
    const api = stubApi({ transactions: rows([INCOMING]) });
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    const group = within(dialog).getByRole('group', { name: 'Dit is de bijdrage van …' });
    expect(within(group).getByRole('button', { name: 'mij' })).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: 'iemand zonder Saldo' }));
    const sheet = await screen.findByRole('dialog', { name: 'Bijdrager toevoegen' });
    // No IBAN field: the row gives it, and the transactions API never shows it.
    expect(within(sheet).queryByLabelText('IBAN')).toBeNull();
    fireEvent.change(within(sheet).getByLabelText('Naam'), { target: { value: 'Mama' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.addContributor).toHaveBeenCalledWith(4, { name: 'Mama', transactionId: 118 }));
    await waitFor(() => expect(toast()).toBe('Mama toegevoegd als bijdrager'));
    expect(screen.queryByRole('dialog', { name: 'Bijdrager toevoegen' })).toBeNull();
    expect(within(row('Partner Janssens')).getByText('Bijdrage van Mama')).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
  });

  it('shows the server’s message in the sheet when the IBAN of the row cannot be used, and the choice stays', async () => {
    const api = stubApi({ transactions: rows([INCOMING]) });
    api.addContributor.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Deze IBAN kan je hier niet gebruiken.'));
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    fireEvent.click(within(dialog).getByRole('button', { name: 'iemand zonder Saldo' }));
    const sheet = await screen.findByRole('dialog', { name: 'Bijdrager toevoegen' });
    fireEvent.change(within(sheet).getByLabelText('Naam'), { target: { value: 'Mama' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Opslaan' }));
    expect((await within(sheet).findByRole('alert')).textContent).toBe('Deze IBAN kan je hier niet gebruiken.');
    expect(within(row('Partner Janssens')).queryByText(/^Bijdrage van/)).toBeNull();
    expect(within(dialog).getByRole('group', { name: 'Dit is de bijdrage van …' })).toBeTruthy();
  });

  it('labels a row that matches a member’s sender, without the button', async () => {
    stubApi({
      transactions: rows([
        { ...INCOMING, contribution: { name: 'Partner', me: false } },
        { ...INCOMING, id: 119, counterparty: 'Eigen rekening', contribution: { name: 'Bert', me: true } },
      ]),
    });
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    expect(within(row('Partner Janssens')).getAllByText('Bijdrage van Partner')).toHaveLength(1);
    expect(within(row('Eigen rekening')).getAllByText('Jouw bijdrage')).toHaveLength(1);
    expect(within(dialog).getByText('Bijdrage van Partner')).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
  });

  it('offers no claim for an expense, a transfer, a personal account or a read-only member', async () => {
    stubApi({ transactions: rows([{ ...INCOMING, id: 120, counterparty: 'Van eigen rekening', transfer: true, transferKind: 'internal' }]) });
    renderAt('/transacties');
    // An expense on the shared account.
    expect(within(await open('Colruyt Laagste Prijzen')).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
    // A transfer for you: its sender is your own account.
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(within(await open('Van eigen rekening')).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
    // Income on a personal account.
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(within(await open('CM Ziekenfonds')).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
  });

  it('offers no claim to a member who may only read the shared account', async () => {
    stubApi({ accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)), transactions: rows([INCOMING]) });
    renderAt('/transacties');
    const dialog = await open('Partner Janssens');
    expect(within(dialog).getByText('Alleen lezen')).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: 'Dit is de bijdrage van …' })).toBeNull();
  });
});

// Phase 1.1-9: "Geld voorgeschoten" (an advance on an outgoing row), the notes of an advance and of a repayment.
describe('Transactie detail · geld voorgeschoten (1.1-9)', () => {
  const editor = () => screen.findByRole('dialog', { name: 'Geld voorgeschoten' });
  const stubPeople = () => vi.spyOn(client, 'receivablePeople').mockResolvedValue({ people: [{ id: 1, name: 'Anna', phone: null, email: null, shares: 0, senders: [] }] });

  it('cannot start an advance on a pending row: the button is disabled and the help says why', async () => {
    stubApi();
    const people = stubPeople();
    renderAt('/transacties');
    const dialog = await open('Bol.com');
    const button = await within(dialog).findByRole('button', { name: 'Geld voorgeschoten' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(within(dialog).getByText('Een voorschot kan pas als de bank de transactie boekt.').id).toBe(button.getAttribute('aria-describedby'));
    fireEvent.click(button);
    expect(toast()).toBe('Een voorschot kan pas als de bank de transactie boekt.');
    expect(screen.queryByRole('dialog', { name: 'Geld voorgeschoten' })).toBeNull();
    expect(people).not.toHaveBeenCalled();
  });

  it('offers the button on an outgoing booked row only: not on an incoming one, a transfer or a row the viewer may only read', async () => {
    stubApi({ accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)) });
    renderAt('/transacties');
    expect(within(await open('Bakkerij De Graankorrel')).getByRole('button', { name: 'Geld voorgeschoten' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(within(await open('CM Ziekenfonds')).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(within(await open('Naar spaarrekening')).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    const readOnly = await open('Colruyt Laagste Prijzen');
    expect(within(readOnly).getByText('Alleen lezen')).toBeTruthy();
    expect(within(readOnly).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
  });

  it('saves an advance: the row gets its note and chip, the split button goes, the list loads again and the note’s link has the focus', async () => {
    const api = stubApi();
    stubPeople();
    const save = vi.spyOn(client, 'saveReceivable').mockResolvedValue({
      id: 7,
      transactionId: 112,
      accountId: 1,
      bookingDate: '2026-11-17',
      counterparty: 'Bakkerij De Graankorrel',
      amount: -840,
      mode: 'equal',
      payerIncluded: false,
      owed: 840,
      ownShare: 0,
      ownExpense: 0,
      linked: 0,
      paid: 0,
      forgiven: 0,
      outstanding: 840,
      canEdit: true,
      shares: [{ id: 1, person: { id: 1, name: 'Anna' }, amount: 840, linked: 0, paid: 0, forgiven: 0, outstanding: 840, state: 'open', links: [] }],
    });
    renderAt('/transacties');
    const dialog = await open('Bakkerij De Graankorrel');
    expect(within(dialog).getByRole('button', { name: 'Splitsen' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Geld voorgeschoten' }));
    const sheet = await editor();
    fireEvent.click(await within(sheet).findByRole('checkbox', { name: 'Anna' }));
    const loads = api.transactions.mock.calls.length;
    fireEvent.click(within(sheet).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(112, { mode: 'equal', payerIncluded: false, shares: [{ personId: 1, amount: 840 }] }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Geld voorgeschoten' })).toBeNull());

    expect(within(dialog).getByText('€ 8,40 voorgeschoten')).toBeTruthy();
    expect(within(dialog).getByText('€ 8,40 open · jouw deel € 0,00')).toBeTruthy();
    const link = within(dialog).getByRole('link', { name: 'Bekijk in Vorderingen' });
    expect(link.getAttribute('href')).toBe('/vorderingen?uitgave=112');
    expect(document.activeElement).toBe(link);
    expect(within(dialog).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Splitsen' })).toBeNull();
    expect(within(row('Bakkerij De Graankorrel')).getByText('Voorschot')).toBeTruthy();
    expect(toast()).toBe('Voorschot opgeslagen');
    await waitFor(() => expect(api.transactions.mock.calls.length).toBeGreaterThan(loads));
  });

  it('shows the figures of an advance and of a repayment, without a split button', async () => {
    stubApi({
      transactions: TRANSACTIONS.map((t) =>
        t.id === 114
          ? { ...t, receivable: { owed: 4000, ownExpense: 2210, outstanding: 2500 } }
          : t.id === 110
            ? { ...t, repayment: { linked: 1000, people: ['Anna', 'Bram'] } }
            : t,
      ),
    });
    renderAt('/transacties');
    const anchor = await open('TotalEnergies');
    expect(within(anchor).getByText('€ 40,00 voorgeschoten')).toBeTruthy();
    expect(within(anchor).getByText('€ 25,00 open · jouw deel € 22,10')).toBeTruthy();
    expect(within(anchor).getByRole('link', { name: 'Bekijk in Vorderingen' }).getAttribute('href')).toBe('/vorderingen?uitgave=114');
    expect(within(anchor).queryByRole('button', { name: 'Splitsen' })).toBeNull();
    expect(within(anchor).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
    expect(within(row('TotalEnergies')).getByText('Voorschot')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));

    const repaid = await open('CM Ziekenfonds');
    expect(within(repaid).getByText('Terugbetaling van Anna en Bram · € 10,00 · telt niet als inkomen · € 8,50 blijft inkomen')).toBeTruthy();
    // The fixture's category is called "Terugbetaling" too: the chip is the one with its own class.
    expect(row('CM Ziekenfonds').querySelector('.tx-tag')?.textContent).toBe('Terugbetaling');
  });
});

// "Koppel aan vordering" (1.1): the other way round of Vorderingen's "Koppel een betaling", from an incoming booked row.
describe('Transactie detail · koppel aan vordering', () => {
  const button = (dialog: HTMLElement) => within(dialog).queryByRole('button', { name: 'Koppel aan vordering' });
  const RESTAURANT = {
    id: 7,
    transactionId: 50,
    accountId: 1,
    bookingDate: '2026-11-10',
    counterparty: 'Restaurant De Gans',
    amount: -3000,
    mode: 'equal' as const,
    payerIncluded: true,
    owed: 2000,
    ownShare: 1000,
    ownExpense: 1000,
    linked: 0,
    paid: 0,
    forgiven: 0,
    outstanding: 2000,
    canEdit: true,
    shares: [
      { id: 11, person: { id: 1, name: 'Anna' }, amount: 1000, linked: 0, paid: 0, forgiven: 0, outstanding: 1000, state: 'open' as const, settlement: null, links: [] },
      { id: 12, person: { id: 2, name: 'Bram' }, amount: 1000, linked: 0, paid: 0, forgiven: 0, outstanding: 1000, state: 'open' as const, settlement: null, links: [] },
    ],
  };

  it('is on an incoming booked row of an account the viewer edits, and not on an outgoing row, a transfer or a row the viewer may only read', async () => {
    stubApi({
      accounts: ACCOUNTS.map((a) => (a.id === GEDEELD.id ? { ...a, permission: 'read' as const, role: 'member' as const } : a)),
      transactions: withRow(115, { amount: 8642 }), // Colruyt on the shared account, now incoming
    });
    renderAt('/transacties');
    const incoming = await open('CM Ziekenfonds');
    expect(button(incoming)?.getAttribute('data-key')).toBe('link-receivable');
    expect(button(incoming)?.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(button(await open('Bakkerij De Graankorrel'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(button(await open('Naar spaarrekening'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    const readOnly = await open('Colruyt Laagste Prijzen');
    expect(within(readOnly).getByText('Alleen lezen')).toBeTruthy();
    expect(button(readOnly)).toBeNull();
  });

  it('waits on a pending incoming row: disabled, with the help that says why', async () => {
    stubApi({ transactions: withRow(110, { status: 'pending' }) });
    const receivables = vi.spyOn(client, 'receivables');
    renderAt('/transacties');
    const dialog = await open('CM Ziekenfonds');
    const b = button(dialog)!;
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(within(dialog).getByText('Een terugbetaling kan pas als de bank de transactie boekt.').id).toBe(b.getAttribute('aria-describedby'));
    fireEvent.click(b);
    expect(toast()).toBe('Een terugbetaling kan pas als de bank de transactie boekt.');
    expect(screen.queryByRole('dialog', { name: 'Koppel aan vordering' })).toBeNull();
    expect(receivables).not.toHaveBeenCalled();
  });

  it('is gone when the whole payment is already linked', async () => {
    stubApi({ transactions: withRow(110, { repayment: { linked: 1850, people: ['Anna'] } }) });
    renderAt('/transacties');
    expect(button(await open('CM Ziekenfonds'))).toBeNull();
  });

  it('stays on a row of which only a part is linked', async () => {
    stubApi({ transactions: withRow(110, { repayment: { linked: 1000, people: ['Anna'] } }) });
    renderAt('/transacties');
    expect(button(await open('CM Ziekenfonds'))).toBeTruthy();
  });

  it('is not offered for a contribution', async () => {
    stubApi({ transactions: withRow(110, { contribution: { name: 'Bert', me: true } }) });
    renderAt('/transacties');
    expect(button(await open('CM Ziekenfonds'))).toBeNull();
  });

  it('links the payment to a share, shows the note of the repayment, says so and loads the list again', async () => {
    const api = stubApi();
    vi.spyOn(client, 'receivables').mockResolvedValue({ receivables: [structuredClone(RESTAURANT)], proposals: [], totals: { outstanding: 2000, owed: 2000, linked: 0, paid: 0, forgiven: 0 } });
    const link = vi.spyOn(client, 'linkRepayment').mockResolvedValue({ receivables: [] });
    renderAt('/transacties');
    const dialog = await open('CM Ziekenfonds');
    fireEvent.click(button(dialog)!);
    const sheet = await screen.findByRole('dialog', { name: 'Koppel aan vordering' });
    fireEvent.click((await within(sheet).findByRole('list', { name: 'Open vorderingen' })).querySelector('button')!);
    // € 18,50 came in and Anna owes € 10,00: the field starts at the smaller.
    expect(((await within(sheet).findByLabelText('Bedrag voor Anna')) as HTMLInputElement).value).toBe('10,00');
    const loads = api.transactions.mock.calls.length;
    fireEvent.click(within(sheet).getByRole('button', { name: 'Koppelen' }));

    await waitFor(() => expect(link).toHaveBeenCalledWith(110, [{ shareId: 11, amount: 1000 }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Koppel aan vordering' })).toBeNull());
    expect(within(dialog).getByText('Terugbetaling van Anna · € 10,00 · telt niet als inkomen · € 8,50 blijft inkomen')).toBeTruthy();
    expect(toast()).toBe('Gekoppeld');
    await waitFor(() => expect(api.transactions.mock.calls.length).toBeGreaterThan(loads));
    // € 8,50 is still free: it can be linked again.
    expect(button(dialog)).toBeTruthy();
  });
});

// 1.3-3: with Vorderingen off, the controls that create receivables are gone; what explains an existing number stays.
describe('Transactie detail · Vorderingen uit (1.3-3)', () => {
  const OFF: Me = { ...ME, preferences: { ...ME.preferences, tabs: { order: DEFAULT_TABS.order, disabled: ['vorderingen'] } } };

  it('has no "Geld voorgeschoten" on an outgoing row and no "Koppel aan vordering" on an incoming one, and keeps the rest', async () => {
    stubApi();
    renderAt('/transacties', OFF);
    const outgoing = await open('Bakkerij De Graankorrel');
    expect(within(outgoing).queryByRole('button', { name: 'Geld voorgeschoten' })).toBeNull();
    expect(within(outgoing).getByRole('button', { name: 'Splitsen' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    const incoming = await open('CM Ziekenfonds');
    expect(within(incoming).queryByRole('button', { name: 'Koppel aan vordering' })).toBeNull();
  });

  it('keeps the figures of an advance and the note of a repayment, without the link to Vorderingen', async () => {
    stubApi({
      transactions: TRANSACTIONS.map((t) =>
        t.id === 114 ? { ...t, receivable: { owed: 4000, ownExpense: 2210, outstanding: 2500 } } : t.id === 110 ? { ...t, repayment: { linked: 1000, people: ['Anna', 'Bram'] } } : t,
      ),
    });
    renderAt('/transacties', OFF);
    const anchor = await open('TotalEnergies');
    expect(within(anchor).getByText('€ 40,00 voorgeschoten')).toBeTruthy();
    expect(within(anchor).getByText('€ 25,00 open · jouw deel € 22,10')).toBeTruthy();
    expect(within(anchor).queryByRole('link', { name: 'Bekijk in Vorderingen' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    const repaid = await open('CM Ziekenfonds');
    expect(within(repaid).getByText('Terugbetaling van Anna en Bram · € 10,00 · telt niet als inkomen · € 8,50 blijft inkomen')).toBeTruthy();
    // € 8,50 is still free, but linking creates a receivable's repayment: no button.
    expect(within(repaid).queryByRole('button', { name: 'Koppel aan vordering' })).toBeNull();
  });
});

// Phase 1.2: "Kassabon toevoegen" (a PDF on a booked outgoing row), the server's refusal, and "Kassabon bekijken" once there is one.
describe('Transactie detail · kassabon', () => {
  const add = (dialog: HTMLElement) => within(dialog).queryByRole('button', { name: 'Kassabon toevoegen' });

  it('is offered on a booked outgoing row only, shows the server’s refusal, and opens the review after an upload', async () => {
    stubApi();
    const message = 'Dit PDF-bestand bevat geen tekst. Een scan wordt nog niet gelezen.';
    const upload = vi.spyOn(client, 'uploadReceipt').mockRejectedValueOnce(new ApiError(400, 'bad_request', message)).mockResolvedValueOnce(RECEIPT_VIEW);
    renderAt('/transacties');
    expect(add(await open('Bol.com'))).toBeNull(); // pending
    expect(add(await open('CM Ziekenfonds'))).toBeNull(); // incoming
    const dialog = await open('Bakkerij De Graankorrel');
    const pick = () => fireEvent.change(within(dialog).getByLabelText('Kassabon (PDF) kiezen'), { target: { files: [new File(['%PDF-1.4'], 'appel.pdf', { type: 'application/pdf' })] } });

    pick();
    expect((await within(dialog).findByRole('alert')).textContent).toBe(message);
    expect(add(dialog)).toBeTruthy();
    pick();
    // The ticket's total (€ 6,53) is not the row's amount: the fit warning comes before the review.
    const fit = await screen.findByRole('dialog', { name: 'Past deze kassabon bij deze transactie?' });
    fireEvent.click(within(fit).getByRole('button', { name: 'Toch gebruiken' }));
    expect(await screen.findByRole('dialog', { name: 'Winkel De Appel' })).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    // The row knows it has one now.
    expect(within(dialog).getByRole('button', { name: 'Kassabon bekijken' })).toBeTruthy();
  });
});

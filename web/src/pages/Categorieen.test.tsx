// Categorieën en regels (phase 0.4-4): the tree, the rules with preview and reorder, the suggestions,
// the deep links, offline and the states. Phone sheet by default (jsdom has no matchMedia); `desktop()`
// switches to the side panel.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../lib/api';
import { SPLIT_REFUSED } from '../lib/categoryOps';
import type { SavedBudget } from '../lib/planning';
import type { Account, BackfillPreview, ReportBudgets, ReportMonths, Rule, Suggestion, Transaction, TreeCategory } from '../lib/types';
import { ACCOUNTS, asMember, CATEGORIES, ME, renderAt, RULES, stubApi, TRANSACTIONS } from '../test/helpers';
import { choose } from '../test/select';
import { draftOf, inputOf, previewText } from './CategorieenEditors';

const toast = () => document.querySelector('.toast')?.textContent;
const undoLink = () => within(document.querySelector('.toast') as HTMLElement).getByRole('button', { name: 'Ongedaan maken' });
const noUndo = () => expect(within(document.querySelector('.toast') as HTMLElement).queryByRole('button', { name: 'Ongedaan maken' })).toBeNull();
const live = () => document.querySelector('[aria-live="polite"]')?.textContent;
const desktop = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
const panel = () => within(document.getElementById('ct-panel') as HTMLElement);
const NO_SKIPS = { manual: 0, import: 0, split: 0, rule: 0 };

afterEach(() => vi.unstubAllGlobals());

// Invented: a shared account the viewer may only read.
const POT: Account = { ...asMember('read'), id: 6, name: 'Huishoudpot', colour: 'teal' };
const ACCS = [...ACCOUNTS, POT];

const TREE: TreeCategory[] = CATEGORIES.map((c) => ({ ...c, count: { 1: 0, 10: 12, 2: 41, 4: 26, 8: 3 }[c.id] ?? 0 }));

const rule = (over: Partial<Rule>): Rule => ({ ...RULES[0], ...over });
// Server order: priority DESC, id DESC. Rule 8 belongs to the read-only account.
const LIST: Rule[] = [
  rule({ id: 3, accountId: 4, priority: 9, counterparty: 'Colruyt', amountMin: 2000, amountMax: 20000, categoryId: 2 }),
  rule({ id: 8, accountId: 6, priority: 8, counterparty: null, communication: 'bijdrage', categoryId: 7, permission: 'read' }),
  rule({ id: 5, accountId: null, priority: 4, counterparty: 'TotalEnergies', categoryId: 4 }),
  rule({ id: 9, accountId: null, priority: 0, counterparty: null, communication: 'netflix|spotify', communicationRegex: true, categoryId: 5 }),
];

const SUGG: Suggestion[] = [
  { counterpartyKey: 'bakkerij de graankorrel', counterparty: 'Bakkerij De Graankorrel', categoryId: 2, confidence: 92, level: 'high', seen: 11, open: 2 },
  { counterpartyKey: "frituur 't pleintje", counterparty: "Frituur 't Pleintje", categoryId: 3, confidence: 64, level: 'low', seen: 7, open: 1 },
  { counterpartyKey: 'apotheek van damme', counterparty: 'Apotheek Van Damme', categoryId: 6, confidence: 41, level: 'low', seen: 5, open: 1 },
];

// home-ai (1.4): an add-on answer for a counterparty without history (`seen` 0, no percentage).
const AI: Suggestion = { counterpartyKey: 'nieuwe winkel', counterparty: 'Nieuwe Winkel', categoryId: 2, confidence: 0, level: 'low', seen: 0, open: 2, source: 'ai', direction: 'out' };

// What Bevestigen makes (the stub answers rule 12): the Regels list has it after the reload.
const NEW_RULE = rule({ id: 12, accountId: null, priority: 0, counterparty: 'Bakkerij De Graankorrel', counterpartyExact: true, categoryId: 2 });

// The dialogs of a main category read the viewer's budgets (scope alles) when they open; none unless a test sets some.
const budgets = (rows: Omit<SavedBudget, 'id'>[] = []) => vi.spyOn(api, 'planningBudgets').mockResolvedValue({ budgets: rows.map((r, i) => ({ id: i + 1, ...r })), extras: [] });
// A category's detail (0.9.2-12) asks for its latest transactions; none unless a test says so.
const stub = (over: Parameters<typeof stubApi>[0] = {}) => {
  budgets();
  return stubApi({ categories: TREE, rules: LIST, suggestions: SUGG, accounts: ACCS, transactions: () => ({ items: [], next: null }), ...over });
};

/** The list column (the tree), apart from the desktop panel and the detail in it. */
const list = () => within(document.querySelector('.ct-col') as HTMLElement);
/** The name of what the desktop panel shows: a category's detail or editor. */
const shown = () => document.querySelector('#ct-panel .ct-ed-name, #ct-panel .sheet-title')?.textContent;

const kind = (name: 'Uitgaven' | 'Inkomsten') => fireEvent.click(screen.getByRole('radio', { name }));
const expand = async (top: string) => fireEvent.click(await screen.findByRole('button', { name: 'Subcategorieën van ' + top }));

/** The lines the open dialog says about what happens (its impact box). */
const lines = () => Array.from(document.querySelectorAll('.ct-impact p')).map((p) => p.textContent);

/** Opens ⋯ of a category (the first row of that name) and returns its menu; a dialog after it is the same Sheet, so this stays valid. */
async function menuOf(name: string) {
  fireEvent.click((await screen.findAllByRole('button', { name: 'Acties voor ' + name }))[0]);
  return within(await screen.findByRole('dialog', { name: 'Acties voor ' + name }));
}

/** The entries of the open ⋯ menu: [label, note]. */
const entries = () => Array.from(document.querySelectorAll('.ct-menu-act')).map((b) => [b.querySelector('.ct-menu-label')!.textContent, b.querySelector('.ct-menu-note')!.textContent]);

async function sheetFor(name: RegExp | string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  return within(await screen.findByRole('dialog'));
}

/** Phone: a row opens the category's detail, "Bewerken" there opens the editor (the dialog this returns). */
async function editorFor(name: RegExp | string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  fireEvent.click(await screen.findByRole('button', { name: 'Bewerken' }));
  return within(await screen.findByRole('dialog'));
}

/** Desktop: a row shows the detail in the panel, "Bewerken" the editor (the panel, returned). */
async function panelEditor(name: RegExp) {
  // The skeleton has a column of its own: wait for the loaded list before looking in it.
  await screen.findByRole('searchbox', { name: 'Zoek een categorie' });
  fireEvent.click(await list().findByRole('button', { name }));
  await waitFor(() => expect(list().getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true'));
  fireEvent.click(await panel().findByRole('button', { name: 'Bewerken' }));
  await panel().findByRole('textbox', { name: 'Naam' });
  return panel();
}

describe('Categorieën en regels · screen', () => {
  it('shows a skeleton, then the tree with the tabs and their counts', async () => {
    stub();
    renderAt('/categorieen');
    expect(screen.getByRole('status', { name: 'Categorieën en regels laden' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Categorieën en regels', level: 1 })).toBeTruthy();
    await screen.findByText('Wonen');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Categorieën', 'Regels4', 'Suggesties3']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('link', { name: 'Terug naar Meer' }).getAttribute('href')).toBe('/meer');
    // The tree is the new list: search, the segments and the tops of Uitgaven.
    expect(screen.getByRole('searchbox', { name: 'Zoek een categorie' })).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Uitgaven', 'Inkomsten']);
    expect(screen.getByRole('button', { name: 'Volgorde' })).toBeTruthy();
  });

  it('moves between tabs with the arrow keys, Home and End, and keeps the tab in the URL', async () => {
    stub();
    renderAt('/categorieen');
    const first = await screen.findByRole('tab', { name: 'Categorieën' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Regels/ }).getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Regels/ }));
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=regels');
    expect(screen.getByRole('tab', { name: /^Regels/ }).tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Suggesties/ })));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Categorieën' })));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=suggesties'));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=categorieen'));
  });

  it('shows the error with retry when loading fails', async () => {
    const api = stub();
    api.categories.mockRejectedValueOnce(new ApiError(0, 'network', 'Saldo is niet bereikbaar.'));
    renderAt('/categorieen');
    expect(await screen.findByText('Saldo is niet bereikbaar.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await screen.findByText('Wonen')).toBeTruthy();
  });

  it('opens a rule from ?regel= (Transacties "Regel aanpassen") and drops it when the sheet closes', async () => {
    stub();
    renderAt('/categorieen?tab=regels&regel=5');
    const dialog = within(await screen.findByRole('dialog', { name: 'Regel bewerken' }));
    expect((dialog.getByRole('textbox', { name: 'Tegenpartij' }) as HTMLInputElement).value).toBe('TotalEnergies');
    fireEvent.click(dialog.getByRole('button', { name: 'Sluiten' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=regels'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a rule from ?regel= in the desktop panel, and an unknown one shows the list', async () => {
    desktop();
    stub();
    renderAt('/categorieen?tab=regels&regel=9');
    await waitFor(() => expect((panel().getByRole('textbox', { name: 'Mededeling' }) as HTMLInputElement).value).toBe('netflix|spotify'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /Mededeling past op \/netflix\|spotify\// }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Categorieën en regels · Categorieën', () => {
  it('lists the tops of one segment with the viewer’s own counts, and opens the subcategories with the chevron', async () => {
    stub();
    renderAt('/categorieen');
    const list = within((await screen.findByRole('heading', { name: 'Alle categorieën' })).closest('section')!);
    // A top counts its subcategories too; the counts are announced with their unit. (jsdom's accessible
    // name drops the spaces at the edges of the hidden parts; compare without white space.)
    const named = (name: string) => (n: string) => n.replace(/\s/g, '') === name.replace(/\s/g, '');
    expect(list.getByRole('button', { name: named('Wonen, 1 subcategorie · 12 transacties') })).toBeTruthy();
    expect(list.getByRole('button', { name: named('Vrije tijd, 0 transacties') })).toBeTruthy();
    expect(list.queryByRole('button', { name: 'Subcategorieën van Vrije tijd' })).toBeNull();
    // Collapsed at the start; income is the other segment.
    expect(list.queryByRole('button', { name: /^Energie/ })).toBeNull();
    expect(list.queryByRole('button', { name: /^Terugbetaling/ })).toBeNull();
    const chev = list.getByRole('button', { name: 'Subcategorieën van Wonen' });
    expect(chev.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(chev);
    expect(chev.getAttribute('aria-expanded')).toBe('true');
    expect(list.getByRole('button', { name: named('Energie, 12 transacties · 0 regels') })).toBeTruthy();
    kind('Inkomsten');
    expect(screen.getByRole('button', { name: named('Terugbetaling, 3 transacties') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Wonen/ })).toBeNull();
    expect(screen.getByText('De aantallen tellen alleen jouw eigen transacties.')).toBeTruthy();
  });

  it('counts the rules of a subcategory by its own category', async () => {
    stub({ rules: [rule({ id: 21, categoryId: 10 }), rule({ id: 22, categoryId: 10, counterparty: 'Engie' }), rule({ id: 23, categoryId: 4 })] });
    renderAt('/categorieen');
    await expand('Wonen');
    expect(screen.getByRole('button', { name: /^Energie.*12 transacties · 2 regels/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Subcategorieën van Wonen' }));
    expect(screen.queryByRole('button', { name: /^Energie/ })).toBeNull();
  });

  it('hides the counts for a viewer without accounts, and shows an empty tree', async () => {
    stub({ accounts: [], categories: [] });
    renderAt('/categorieen');
    expect(await screen.findByText('Nog geen categorieën')).toBeTruthy();
    expect(screen.getByText(/De aantallen verschijnen zodra je een rekening koppelt/)).toBeTruthy();
    expect(screen.queryByText('Jouw transacties')).toBeNull();
  });

  it('shows no transaction counts for a viewer without accounts', async () => {
    stub({ accounts: [] });
    renderAt('/categorieen');
    expect(await screen.findByRole('button', { name: /^Wonen.*1 subcategorie/ })).toBeTruthy();
    expect(screen.queryByText(/transacties/, { selector: '.ct-crow-sub' })).toBeNull();
    await expand('Wonen');
    expect(screen.getByRole('button', { name: /^Energie.*0 regels/ }).textContent).not.toMatch(/transacties/);
  });

  it('adds a top category with a colour picked by keyboard, then closes the sheet', async () => {
    const api = stub();
    renderAt('/categorieen');
    const dialog = await sheetFor('Categorie toevoegen');
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Sluiten' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    expect(await dialog.findByText('Geef de categorie een naam.')).toBeTruthy();
    expect(dialog.getByRole('textbox', { name: 'Naam' }).getAttribute('aria-invalid')).toBe('true');
    expect(api.createCategory).not.toHaveBeenCalled();

    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Eten & Drinken, buiten' } });
    expect(dialog.getAllByText('Eten & Drinken, buiten').length).toBeGreaterThan(0);
    const group = dialog.getByRole('radiogroup', { name: 'Kleur' });
    const first = within(group).getByRole('radio', { name: 'Lichtblauw' });
    expect(first.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'Abrikoos' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Eten & Drinken, buiten toegevoegd'));
    expect(api.createCategory).toHaveBeenCalledWith({ name: 'Eten & Drinken, buiten', type: 'expense', colour: 'c2' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.categories).toHaveBeenCalledTimes(2));
  });

  it('adds a subcategory from its top category and an income category without colour', async () => {
    const api = stub();
    renderAt('/categorieen');
    let dialog = await editorFor(/^Vervoer/);
    fireEvent.click(dialog.getByRole('button', { name: 'Subcategorie toevoegen' }));
    await waitFor(() => expect(dialog.getByText('Nieuwe subcategorie · voor alle gebruikers')).toBeTruthy());
    expect(dialog.getByText('In Vervoer · kleur van Vervoer')).toBeTruthy();
    expect(dialog.queryByRole('combobox', { name: 'Plaats' })).toBeNull();
    expect(dialog.queryByRole('radio', { name: 'Inkomst' })).toBeNull();
    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Parking' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: 'Parking', parentId: 4 }));

    // The detail of Vervoer is behind the editor: back to the list for the add button.
    fireEvent.click(await screen.findByRole('button', { name: 'Categorieën' }));
    dialog = await sheetFor('Categorie toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Huurinkomsten' } });
    fireEvent.click(dialog.getByRole('radio', { name: 'Inkomst' }));
    // Income takes the same colour control with Groen (soft) as the default; untouched, it is not sent.
    expect(within(dialog.getByRole('radiogroup', { name: 'Kleur' })).getByRole('radio', { checked: true }).getAttribute('aria-label')).toBe('Groen');
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createCategory).toHaveBeenLastCalledWith({ name: 'Huurinkomsten', type: 'income' }));
  });

  it('offers sixteen named swatches and an own colour', async () => {
    stub();
    renderAt('/categorieen');
    const dialog = await sheetFor('Categorie toevoegen');
    const swatches = within(dialog.getByRole('radiogroup', { name: 'Kleur' })).getAllByRole('radio');
    expect(swatches.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Lichtblauw', 'Abrikoos', 'Roze', 'Lavendel', 'Geel', 'Grijs', 'Mint', 'Limoen', 'Turquoise', 'Koraal', 'Perzik', 'Lila', 'Oudroze', 'Zand', 'Olijf', 'Denim',
    ]);
    const own = dialog.getByLabelText('Eigen kleur') as HTMLInputElement;
    expect(own.type).toBe('color');
    expect(own.tabIndex).toBe(0);
  });

  it('creates a category with a palette swatch beyond the first six', async () => {
    const api = stub();
    renderAt('/categorieen');
    const dialog = await sheetFor('Categorie toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Huisdieren' } });
    fireEvent.click(within(dialog.getByRole('radiogroup', { name: 'Kleur' })).getByRole('radio', { name: 'Koraal' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: 'Huisdieren', type: 'expense', colour: 'c10' }));
  });

  it('creates a category with an own colour, shown in the preview and sent as the hex', async () => {
    const api = stub();
    renderAt('/categorieen');
    const dialog = await sheetFor('Categorie toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Huisdieren' } });
    fireEvent.change(dialog.getByLabelText('Eigen kleur'), { target: { value: '#12AB34' } });
    const group = dialog.getByRole('radiogroup', { name: 'Kleur' });
    expect(within(group).queryByRole('radio', { checked: true })).toBeNull();
    const preview = document.querySelector('.ct-preview-strip .ct-chip') as HTMLElement;
    expect(preview.getAttribute('style')).toContain('--tint-l-min');
    expect(preview.getAttribute('style')).toContain('#12ab34');
    // The first swatch is the way back into the group by keyboard.
    expect(within(group).getByRole('radio', { name: 'Lichtblauw' }).tabIndex).toBe(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: 'Huisdieren', type: 'expense', colour: '#12ab34' }));
  });

  it('recolours an income top category, with a palette swatch and with an own colour', async () => {
    desktop();
    const api = stub();
    renderAt('/categorieen');
    fireEvent.click(await screen.findByRole('radio', { name: 'Inkomsten' }));
    let p = await panelEditor(/^Terugbetaling/);
    expect((p.getByRole('textbox', { name: 'Naam' }) as HTMLInputElement).value).toBe('Terugbetaling');
    fireEvent.click(within(p.getByRole('radiogroup', { name: 'Kleur' })).getByRole('radio', { name: 'Mint' }));
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateCategory).toHaveBeenLastCalledWith(8, { colour: 'c7' }));

    p = await panelEditor(/^Loon/);
    expect((p.getByRole('textbox', { name: 'Naam' }) as HTMLInputElement).value).toBe('Loon');
    fireEvent.change(p.getByLabelText('Eigen kleur'), { target: { value: '#ff8800' } });
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateCategory).toHaveBeenLastCalledWith(7, { colour: '#ff8800' }));
  });

  it('offers Groen to an income category only, so it can go back to green', async () => {
    desktop();
    stub();
    renderAt('/categorieen');
    fireEvent.click(await screen.findByRole('radio', { name: 'Inkomsten' }));
    const p = await panelEditor(/^Loon/);
    const income = within(p.getByRole('radiogroup', { name: 'Kleur' }));
    expect(income.getByRole('radio', { name: 'Groen' }).getAttribute('aria-checked')).toBe('true');
    expect(income.getAllByRole('radio')).toHaveLength(17);
    fireEvent.click(income.getByRole('radio', { name: 'Mint' }));
    expect(income.getByRole('radio', { name: 'Groen' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(income.getByRole('radio', { name: 'Groen' }));
    expect(income.getByRole('radio', { name: 'Groen' }).getAttribute('aria-checked')).toBe('true');
  });

  it('does not offer Groen to an expense category', async () => {
    desktop();
    stub();
    renderAt('/categorieen');
    const p = await panelEditor(/^Wonen/);
    const expense = within(p.getByRole('radiogroup', { name: 'Kleur' }));
    expect(expense.queryByRole('radio', { name: 'Groen' })).toBeNull();
    expect(expense.getAllByRole('radio')).toHaveLength(16);
  });

  it('renames and recolours in the desktop panel, sending only what changed, and gives the rename an undo', async () => {
    desktop();
    const spies = stub();
    renderAt('/categorieen');
    // The first top category is selected at the start, as in the mockup: its detail, and Bewerken for the editor.
    await waitFor(() => expect(shown()).toBe('Wonen'));
    expect(list().getByRole('button', { name: /^Wonen/ }).getAttribute('aria-pressed')).toBe('true');
    let p = await panelEditor(/^Wonen/);

    fireEvent.click(within(p.getByRole('radiogroup', { name: 'Kleur' })).getByRole('radio', { name: 'Roze' }));
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(1, { colour: 'c3' }));
    // A save with more than a name has no undo; the panel goes back to the detail.
    await waitFor(() => expect(toast()).toBe('Wonen opgeslagen'));
    await waitFor(() => expect(panel().queryByRole('textbox', { name: 'Naam' })).toBeNull());
    expect(shown()).toBe('Wonen');

    await expand('Wonen');
    p = await panelEditor(/^Energie/);
    expect((p.getByRole('textbox', { name: 'Naam' }) as HTMLInputElement).value).toBe('Energie');
    // The place is no longer a field of the editor: a move is the menu's (it shows its impact), the soort is only for a main category.
    expect(p.queryByRole('combobox', { name: 'Plaats' })).toBeNull();
    expect(p.queryByRole('radio', { name: 'Inkomst' })).toBeNull();
    fireEvent.change(p.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Gas en elektriciteit' } });
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { name: 'Gas en elektriciteit' }));
    // The editor toasts nothing itself: the one toast is the page's, with the undo, and it is the last.
    await waitFor(() => expect(toast()).toBe('Gas en elektriciteit opgeslagen Ongedaan maken'));
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { name: 'Energie' }));
    await waitFor(() => expect(toast()).toBe('Ongedaan gemaakt'));
    await waitFor(() => expect(spies.categories).toHaveBeenCalledTimes(4));
  });

  it('changes the soort of a main category without subcategories, sending the colour of the new soort', async () => {
    const spies = stub();
    renderAt('/categorieen');
    const dialog = await editorFor(/^Overig/);
    // The emoji picker has a tile named "Uitgave" too: the Soort control is the group.
    const soort = within(dialog.getByRole('radiogroup', { name: 'Soort' }));
    expect(soort.getByRole('radio', { name: 'Uitgave' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(soort.getByRole('radio', { name: 'Inkomst' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(6, { type: 'income', colour: 'soft' }));
  });

  it('lets a top with subcategories change its colour but not its soort, and be removed with them', async () => {
    stub();
    renderAt('/categorieen');
    const dialog = await editorFor(/^Wonen/);
    expect(dialog.getByRole('radio', { name: 'Inkomst' }).hasAttribute('data-disabled')).toBe(true);
    expect(dialog.getByText('Het soort kan pas veranderen als er geen subcategorieën meer onder hangen.')).toBeTruthy();
    expect(dialog.queryByText('Verwijderen kan pas als er geen subcategorieën meer onder hangen.')).toBeNull();
    const remove = dialog.getByRole('button', { name: 'Verwijderen' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    expect(await dialog.findByText('Wonen verwijderen?')).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    // Annuleren closes the one dialog; the focus is back on the Bewerken of the detail that opened the editor.
    fireEvent.click(dialog.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Bewerken' }));
  });

  it('shows the server’s message on the name field', async () => {
    const api = stub();
    api.updateCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Er is al een categorie met die naam op die plaats.'));
    renderAt('/categorieen');
    const dialog = await editorFor(/^Overig/);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Vervoer' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    expect(await dialog.findByText('Er is al een categorie met die naam op die plaats.')).toBeTruthy();
    expect(dialog.getByRole('textbox', { name: 'Naam' }).getAttribute('aria-describedby')).toBe('ct-p-name-err');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('Categorieën en regels · lijst', () => {
  it('searches case- and diacritics-insensitively, opens the top of a matching subcategory and says when nothing matches', async () => {
    stub();
    renderAt('/categorieen');
    const q = await screen.findByRole('searchbox', { name: 'Zoek een categorie' });
    fireEvent.change(q, { target: { value: 'énergie' } });
    expect(screen.getByRole('button', { name: 'Subcategorieën van Wonen' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /^Energie/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Boodschappen/ })).toBeNull();
    expect(screen.getByText('2 categorieën gevonden')).toBeTruthy();

    fireEvent.change(q, { target: { value: 'loon' } });
    expect(screen.getByText('Geen categorie gevonden.')).toBeTruthy();
    kind('Inkomsten');
    expect(screen.getByRole('button', { name: /^Loon/ })).toBeTruthy();
    kind('Uitgaven');

    fireEvent.change(q, { target: { value: 'zzz' } });
    expect(screen.getByText('Geen categorie gevonden.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zoekopdracht wissen' }));
    expect((q as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(q);
    expect(screen.getByRole('button', { name: /^Boodschappen/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zoekopdracht wissen' })).toBeNull();
  });

  it('keeps the opened tops when the tab changes', async () => {
    stub();
    renderAt('/categorieen');
    await expand('Wonen');
    expect(screen.getByRole('button', { name: /^Energie/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Regels/ }));
    await screen.findByText('Op volgorde van prioriteit');
    fireEvent.click(screen.getByRole('tab', { name: 'Categorieën' }));
    expect((await screen.findByRole('button', { name: 'Subcategorieën van Wonen' })).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /^Energie/ })).toBeTruthy();
  });

  describe('the ⋯ menu', () => {
    it('opens one dialog with the entries of a top, hands over to the editor in the same dialog and returns focus to ⋯', async () => {
      stub();
      renderAt('/categorieen');
      const more = await screen.findByRole('button', { name: 'Acties voor Wonen' });
      expect(more.getAttribute('aria-haspopup')).toBe('dialog');
      fireEvent.click(more);
      const dialog = within(await screen.findByRole('dialog', { name: 'Acties voor Wonen' }));
      expect(dialog.getByText('Hoofdcategorie')).toBeTruthy();
      expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Sluiten' }));
      expect(dialog.getByRole('button', { name: /^Bewerken.*Naam, emoji, kleur en soort/ })).toBeTruthy();
      expect(dialog.getByRole('button', { name: /^Subcategorie toevoegen.*Onder Wonen/ })).toBeTruthy();
      // A top with subcategories is removed with them (the branch delete).
      expect((dialog.getByRole('button', { name: /^Verwijderen/ }) as HTMLButtonElement).disabled).toBe(false);

      fireEvent.click(dialog.getByRole('button', { name: /^Bewerken/ }));
      expect((await dialog.findByRole('textbox', { name: 'Naam' }) as HTMLInputElement).value).toBe('Wonen');
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      fireEvent.click(dialog.getByRole('button', { name: 'Sluiten' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Acties voor Wonen' })));
    });

    it('adds a subcategory from the menu and opens its top, so the new row can take the focus', async () => {
      const api = stub();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Acties voor Wonen' }));
      const dialog = within(await screen.findByRole('dialog'));
      fireEvent.click(dialog.getByRole('button', { name: /^Subcategorie toevoegen/ }));
      await dialog.findByText('Nieuwe subcategorie · voor alle gebruikers');
      fireEvent.change(dialog.getByRole('textbox', { name: 'Naam' }), { target: { value: 'Gas' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
      await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: 'Gas', parentId: 1 }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByRole('button', { name: 'Subcategorieën van Wonen' }).getAttribute('aria-expanded')).toBe('true');
    });

    it('offers a subcategory its seven entries with the board’s notes, none of them promising a budget for a copy', async () => {
      stub();
      renderAt('/categorieen');
      await expand('Wonen');
      fireEvent.click(screen.getByRole('button', { name: 'Acties voor Energie' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Acties voor Energie' }));
      expect(dialog.getByText('in Wonen')).toBeTruthy();
      expect(entries()).toEqual([
        ['Bewerken', 'Naam, emoji'],
        ['Verplaats naar…', 'Knippen: transacties en regels gaan mee'],
        ['Kopieer naar…', 'Nieuwe subcategorie met dezelfde naam en emoji'],
        ['Maak hoofdcategorie', 'Haalt Energie uit Wonen'],
        ['Samenvoegen met…', 'Alles van Energie gaat naar een andere categorie'],
        ['Archiveren', 'Verbergen in de kiezer. Regels en budget pauzeren, ook die van anderen.'],
        ['Verwijderen', 'Kies waar de transacties naartoe gaan'],
      ]);
      expect(entries()[2][1]).not.toMatch(/budget/i);
      expect(dialog.queryByRole('button', { name: /^Subcategorie toevoegen/ })).toBeNull();
    });

    it('offers a main category without subcategories Maak subcategorie van…, and one with subcategories not', async () => {
      stub();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Acties voor Boodschappen' }));
      await screen.findByRole('dialog', { name: 'Acties voor Boodschappen' });
      expect(entries()).toEqual([
        ['Bewerken', 'Naam, emoji, kleur en soort'],
        ['Subcategorie toevoegen', 'Onder Boodschappen'],
        ['Maak subcategorie van…', 'Wordt een subcategorie onder een andere hoofdcategorie'],
        ['Samenvoegen met…', 'Alles van Boodschappen gaat naar een andere categorie'],
        ['Archiveren', 'Verbergen in de kiezer. Regels en budget pauzeren, ook die van anderen.'],
        ['Verwijderen', 'Kies waar de transacties naartoe gaan'],
      ]);
      fireEvent.click(screen.getByRole('button', { name: /^Sluiten/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Acties voor Wonen' }));
      await screen.findByRole('dialog', { name: 'Acties voor Wonen' });
      expect(entries().map((e) => e[0])).toEqual(['Bewerken', 'Subcategorie toevoegen', 'Samenvoegen met…', 'Archiveren', 'Verwijderen']);
      expect(entries()[4][1]).toBe('Met de subcategorieën. Kies waar de transacties naartoe gaan');
      expect(entries()[3][1]).toBe('Verbergen in de kiezer, met de subcategorieën. Regels en budget pauzeren, ook die van anderen.');
    });

    it('opens the delete dialog in the same dialog', async () => {
      stub();
      renderAt('/categorieen');
      await expand('Wonen');
      fireEvent.click(screen.getByRole('button', { name: 'Acties voor Energie' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Acties voor Energie' }));
      fireEvent.click(dialog.getByRole('button', { name: /^Verwijderen/ }));
      expect(await dialog.findByText('Energie verwijderen?')).toBeTruthy();
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
    });

    it('switches the entries that write at once off while offline and says why', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      stub();
      renderAt('/categorieen');
      await expand('Wonen');
      fireEvent.click(screen.getByRole('button', { name: 'Acties voor Energie' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Acties voor Energie' }));
      expect((dialog.getByRole('button', { name: /^Archiveren/ }) as HTMLButtonElement).disabled).toBe(true);
      expect((dialog.getByRole('button', { name: /^Maak hoofdcategorie/ }) as HTMLButtonElement).disabled).toBe(true);
      expect(dialog.getByText('Je bent offline. Wijzigen kan weer zodra je verbinding hebt.')).toBeTruthy();
      // The dialogs open and carry the offline line at their own button.
      expect((dialog.getByRole('button', { name: /^Verplaats naar/ }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('is a centred dialog on the desktop: the panel keeps its detail behind it, and Bewerken continues in the panel', async () => {
      desktop();
      stub();
      renderAt('/categorieen');
      await waitFor(() => expect(shown()).toBe('Wonen'));
      const more = await screen.findByRole('button', { name: 'Acties voor Boodschappen' });
      fireEvent.click(more);
      await screen.findByRole('dialog', { name: 'Acties voor Boodschappen' });
      expect(shown()).toBe('Wonen');
      // Escape closes it and gives the focus back to the button.
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement).toBe(more);
      expect(shown()).toBe('Wonen');

      fireEvent.click(more);
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Bewerken/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect((panel().getByRole('textbox', { name: 'Naam' }) as HTMLInputElement).value).toBe('Boodschappen'));
    });
  });

  describe('Volgorde', () => {
    const HUUR: TreeCategory = { ...TREE[1], id: 11, name: 'Huur', icon: '🏠' };
    const names = () => Array.from(document.querySelectorAll('.ct-row .ct-crow-name')).map((n) => n.textContent);
    const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

    it('swaps ⋯ for up and down, hides search, segments and add, and lists both types', async () => {
      stub();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Volgorde' }));
      expect(button('Klaar').getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Categorie toevoegen' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Acties voor/ })).toBeNull();
      expect(screen.getByRole('heading', { name: 'Uitgaven' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Inkomsten' })).toBeTruthy();
      // The ends of a set cannot move further.
      expect(button('Wonen omhoog').disabled).toBe(true);
      expect(button('Wonen omlaag').disabled).toBe(false);
      expect(button('Overig omlaag').disabled).toBe(true);
      expect(button('Loon omhoog').disabled).toBe(true);
      fireEvent.click(button('Klaar'));
      expect(screen.getByRole('searchbox')).toBeTruthy();
      expect(button('Volgorde').getAttribute('aria-pressed')).toBe('false');
    });

    it('moves a top with the whole set, announces it and keeps the focus on the button (the other one at the end)', async () => {
      const api = stub();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Volgorde' }));
      const up = button('Vrije tijd omhoog');
      up.focus();
      fireEvent.click(up);
      await waitFor(() => expect(api.reorderCategories).toHaveBeenCalledWith({ parentId: null, type: 'expense', ids: [1, 3, 2, 4, 5, 6] }));
      await waitFor(() => expect(live()).toBe('‘Vrije tijd’ staat nu op positie 2 van 6.'));
      expect(names().slice(0, 3)).toEqual(['Wonen', 'Vrije tijd', 'Boodschappen']);
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Vrije tijd omhoog');

      // To the top: its up button is disabled there, so the focus goes to the down button.
      fireEvent.click(document.activeElement!);
      await waitFor(() => expect(api.reorderCategories).toHaveBeenLastCalledWith({ parentId: null, type: 'expense', ids: [3, 1, 2, 4, 5, 6] }));
      await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Vrije tijd omlaag'));
      await waitFor(() => expect(live()).toBe('‘Vrije tijd’ staat nu op positie 1 van 6.'));

      // Income is its own set.
      fireEvent.click(button('Loon omlaag'));
      await waitFor(() => expect(api.reorderCategories).toHaveBeenLastCalledWith({ parentId: null, type: 'income', ids: [8, 7, 9] }));
    });

    it('moves a subcategory within its top, without a type', async () => {
      const api = stub({ categories: [TREE[0], TREE[1], HUUR, ...TREE.slice(2)] });
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Volgorde' }));
      await expand('Wonen');
      // The chevron stays in Volgorde: Energie, Huur.
      expect(button('Energie omhoog').disabled).toBe(true);
      fireEvent.click(button('Huur omhoog'));
      await waitFor(() => expect(api.reorderCategories).toHaveBeenCalledWith({ parentId: 1, ids: [11, 10] }));
      await waitFor(() => expect(live()).toBe('‘Huur’ staat nu op positie 1 van 2.'));
      expect(names().slice(0, 3)).toEqual(['Wonen', 'Huur', 'Energie']);
    });

    it('loads the tree again when the server says it changed meanwhile', async () => {
      const api = stub();
      api.reorderCategories.mockRejectedValueOnce(new ApiError(400, 'invalid', 'De lijst met categorieën is veranderd. Laad ze opnieuw.'));
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Volgorde' }));
      fireEvent.click(button('Vrije tijd omhoog'));
      await waitFor(() => expect(toast()).toBe('De lijst met categorieën is veranderd. Laad ze opnieuw.'));
      await waitFor(() => expect(api.categories).toHaveBeenCalledTimes(2));
    });

    it('is switched off while offline and leaves Volgorde when the tab changes', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const api = stub();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('button', { name: 'Volgorde' }));
      expect(screen.getByText('Je bent offline. Wijzigen kan weer zodra je verbinding hebt.')).toBeTruthy();
      expect(button('Vrije tijd omhoog').disabled).toBe(true);
      expect(api.reorderCategories).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('tab', { name: /^Regels/ }));
      fireEvent.click(await screen.findByRole('tab', { name: 'Categorieën' }));
      expect((await screen.findByRole('button', { name: 'Volgorde' })).getAttribute('aria-pressed')).toBe('false');
    });
  });

  describe('archived categories', () => {
    // Wonen and its subcategory Energie are archived together; Overig is archived on its own.
    const ARCHIVED = TREE.map((c) => (c.id === 1 || c.id === 10 || c.id === 6 ? { ...c, archived: true } : c));
    const stubArchived = () => stub({ categories: ARCHIVED });

    it('has no Gearchiveerd segment while nothing is archived', async () => {
      stub();
      renderAt('/categorieen');
      await screen.findByRole('radio', { name: 'Uitgaven' });
      expect(screen.queryByRole('radio', { name: /^Gearchiveerd/ })).toBeNull();
    });

    it('lists them with their place and count, and blocks a subcategory whose top is archived', async () => {
      stubArchived();
      renderAt('/categorieen');
      expect(await screen.findByRole('radio', { name: 'Gearchiveerd 3' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Wonen/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Overig/ })).toBeNull();
      expect(screen.getByRole('button', { name: /^Boodschappen/ })).toBeTruthy();

      fireEvent.click(screen.getByRole('radio', { name: 'Gearchiveerd 3' }));
      expect(screen.getByText(/Gearchiveerde categorieën blijven in je overzichten en oude transacties/)).toBeTruthy();
      const list = within(screen.getByRole('list', { name: 'Gearchiveerde categorieën' }));
      expect(list.getAllByRole('listitem').map((li) => li.querySelector('.ct-crow-name')?.textContent)).toEqual(['Wonen', 'Energie', 'Overig']);
      expect(list.getByText('Hoofdcategorie · 12 transacties')).toBeTruthy();
      expect(list.getByText('in Wonen · 12 transacties')).toBeTruthy();
      // Only Terugzetten, no menu; the subcategory waits for its top.
      expect(list.queryByRole('button', { name: /^Acties voor/ })).toBeNull();
      const blocked = list.getByRole('button', { name: 'Terugzetten: Energie' }) as HTMLButtonElement;
      expect(blocked.disabled).toBe(true);
      expect(blocked.getAttribute('aria-describedby')).toBe(list.getByText('Zet eerst ‘Wonen’ terug.').id);
      expect((list.getByRole('button', { name: 'Terugzetten: Wonen' }) as HTMLButtonElement).disabled).toBe(false);

      // The search covers the archived rows too.
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'overig' } });
      expect(list.queryByText('Wonen')).toBeNull();
      expect(list.getByText('Overig')).toBeTruthy();
    });

    it('restores with a plain PATCH, says so, reloads and focuses the next archived row', async () => {
      const api = stubArchived();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 3' }));
      fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
      await waitFor(() => expect(toast()).toBe('Overig teruggezet'));
      expect(api.updateCategory).toHaveBeenCalledWith(6, { archived: false });
      await waitFor(() => expect(api.categories).toHaveBeenCalledTimes(2));
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Terugzetten: Wonen');
    });

    it('shows the server’s refusal and leaves the row', async () => {
      const api = stubArchived();
      api.updateCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Er is al een categorie ‘Overig’ op die plaats.'));
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 3' }));
      fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
      await waitFor(() => expect(toast()).toBe('Er is al een categorie ‘Overig’ op die plaats.'));
      expect(screen.getByRole('button', { name: 'Terugzetten: Overig' })).toBeTruthy();
      expect(api.categories).toHaveBeenCalledTimes(1);
    });

    it('drops the segment with the last archived category and focuses the search field', async () => {
      const api = stub({ categories: TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c)) });
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 1' }));
      api.categories.mockImplementation(async () => structuredClone(TREE));
      fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
      await waitFor(() => expect(screen.queryByRole('radio', { name: /^Gearchiveerd/ })).toBeNull());
      expect(await screen.findByRole('button', { name: /^Overig/ })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    });

    it('disables Terugzetten while offline', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      stubArchived();
      renderAt('/categorieen');
      fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 3' }));
      expect((screen.getByRole('button', { name: 'Terugzetten: Overig' }) as HTMLButtonElement).disabled).toBe(true);
    });
  });
});

// The strip of suggested categories above the tree (0.9.2-10b, reworded in 1.4.1): the first three of GET /api/suggestions, Bevestigen = the Suggesties tab's own `decide`.
describe('Categorieën en regels · voorgestelde categorieën', () => {
  const heading = (n: number) => screen.findByRole('heading', { name: 'Voorgestelde categorieën · ' + n, level: 2 });
  const stripOf = async (n = 3) => within((await heading(n)).closest('section')!);
  const none = () => expect(screen.queryByRole('heading', { name: /^Voorgestelde categorieën/ })).toBeNull();
  const ruleBox = (c: ReturnType<typeof within>, name: string) => c.getByRole('checkbox', { name: 'Ook een regel maken voor ' + name }) as HTMLInputElement;
  const MORE: Suggestion = { counterpartyKey: 'proximus', counterparty: 'Proximus', categoryId: 5, confidence: 90, level: 'high', seen: 12, open: 1 };

  it('shows the first three under the segments: the path, how often seen, and the caveat of a low certainty', async () => {
    stub();
    renderAt('/categorieen');
    const head = await heading(3);
    const strip = within(head.closest('section')!);
    // Between the segments and the list.
    const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByRole('radio', { name: 'Inkomsten' }), head)).toBe(true);
    expect(after(head, screen.getByRole('heading', { name: 'Alle categorieën' }))).toBe(true);

    expect(strip.getAllByRole('listitem')).toHaveLength(3);
    const row = (name: string) => within(strip.getByText(name).closest('li')!);
    expect(row('Bakkerij De Graankorrel').getByText('Boodschappen · 11×')).toBeTruthy();
    expect(row('Bakkerij De Graankorrel').queryByText(/Alleen bevestigen/)).toBeNull();
    expect(row("Frituur 't Pleintje").getByText('Vrije tijd · 7×')).toBeTruthy();
    // The same caveat as the Suggesties tab, on the rows of low certainty only.
    expect(row("Frituur 't Pleintje").getByText('Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.')).toBeTruthy();
    expect(row('Apotheek Van Damme').getByText('Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.')).toBeTruthy();
    // The tab's own verb, named for the proposal (it promises no rule); no link while everything is on the strip.
    expect(row('Bakkerij De Graankorrel').getByRole('button', { name: 'Bevestig voorstel voor Bakkerij De Graankorrel' }).textContent).toBe('Bevestigen');
    expect(row('Bakkerij De Graankorrel').getByRole('button', { name: 'Negeren: Bakkerij De Graankorrel' })).toBeTruthy();
    // The rule is a choice: the compact box on every row, unticked.
    for (const name of ['Bakkerij De Graankorrel', "Frituur 't Pleintje", 'Apotheek Van Damme']) expect(ruleBox(row(name), name).checked).toBe(false);
    expect(strip.queryByRole('link', { name: 'Alle suggesties' })).toBeNull();
    // Also under Inkomsten.
    kind('Inkomsten');
    expect(await heading(3)).toBeTruthy();
  });

  it('names an AI item as such instead of counting how often it was seen', async () => {
    stub({ suggestions: [AI, SUGG[0]] });
    renderAt('/categorieen');
    const strip = await stripOf(2);
    const row = (name: string) => within(strip.getByText(name).closest('li')!);
    expect(row('Nieuwe Winkel').getByText('Boodschappen · Voorstel van AI')).toBeTruthy();
    expect(row('Nieuwe Winkel').getByText('Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.')).toBeTruthy();
    expect(row('Bakkerij De Graankorrel').getByText('Boodschappen · 11×')).toBeTruthy();
  });

  it('confirms like the Suggesties tab with the box ticked: the same call and toast, the row goes, the focus moves to the next one', async () => {
    const api = stub();
    renderAt('/categorieen');
    const strip = await stripOf();
    const shell = api.transactions.mock.calls.length;
    api.rules.mockImplementation(async () => structuredClone([...LIST, NEW_RULE]));
    fireEvent.click(ruleBox(strip, 'Bakkerij De Graankorrel'));
    expect(ruleBox(strip, 'Bakkerij De Graankorrel').checked).toBe(true);
    expect(ruleBox(strip, "Frituur 't Pleintje").checked).toBe(false);
    fireEvent.click(strip.getByRole('button', { name: 'Bevestig voorstel voor Bakkerij De Graankorrel' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt: Bakkerij De Graankorrel wordt Boodschappen · 2 transacties gecategoriseerd Regel openen'));
    expect(api.confirmSuggestion).toHaveBeenCalledWith('bakkerij de graankorrel', 2, true);
    expect(screen.getByRole('link', { name: 'Regel openen' }).getAttribute('href')).toBe('/categorieen?tab=regels&regel=12');
    expect(await heading(2)).toBeTruthy();
    expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull();
    expect(screen.getByRole('tab', { name: /^Suggesties/ }).textContent).toBe('Suggesties2');
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Regels/ }).textContent).toBe('Regels5'));
    await waitFor(() => expect(api.transactions.mock.calls.length).toBeGreaterThan(shell));
    expect(api.categories).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe("Bevestig voorstel voor Frituur 't Pleintje"));
    // The tick went with the row: the next one is unticked.
    expect(ruleBox(strip, "Frituur 't Pleintje").checked).toBe(false);
  });

  it('confirms without a rule when the box stays unticked: createRule false, "N transacties naar …", no link to a rule', async () => {
    const api = stub();
    renderAt('/categorieen');
    const strip = await stripOf();
    fireEvent.click(strip.getByRole('button', { name: 'Bevestig voorstel voor Bakkerij De Graankorrel' }));
    await waitFor(() => expect(toast()).toBe('2 transacties naar Boodschappen'));
    expect(api.confirmSuggestion).toHaveBeenCalledWith('bakkerij de graankorrel', 2, false);
    expect(screen.queryByRole('link', { name: 'Regel openen' })).toBeNull();
    expect(await heading(2)).toBeTruthy();
    expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull();
  });

  it('dismisses with Negeren and refreshes nothing else', async () => {
    const api = stub();
    renderAt('/categorieen');
    const strip = await stripOf();
    fireEvent.click(strip.getByRole('button', { name: "Negeren: Frituur 't Pleintje" }));
    await waitFor(() => expect(toast()).toBe('Genegeerd'));
    expect(api.dismissSuggestion).toHaveBeenCalledWith("frituur 't pleintje", 3);
    expect(api.confirmSuggestion).not.toHaveBeenCalled();
    expect(await heading(2)).toBeTruthy();
    expect(screen.queryByText("Frituur 't Pleintje")).toBeNull();
    expect(api.categories).toHaveBeenCalledTimes(1);
  });

  it('counts all of them, shows three, and "Alle suggesties" leads to the tab', async () => {
    stub({ suggestions: [...SUGG, MORE] });
    renderAt('/categorieen');
    const strip = await stripOf(4);
    expect(strip.getAllByRole('listitem')).toHaveLength(3);
    expect(strip.queryByText('Proximus')).toBeNull();
    fireEvent.click(strip.getByRole('link', { name: 'Alle suggesties' }));
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=suggesties');
    expect(screen.getByRole('tab', { name: /^Suggesties/ }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Proximus', { selector: '.ct-sugg-name' })).toBeTruthy();
  });

  it('clears the category the desktop panel shows when it leads to the tab', async () => {
    desktop();
    stub({ suggestions: [...SUGG, MORE] });
    renderAt('/categorieen');
    await screen.findByRole('searchbox', { name: 'Zoek een categorie' });
    fireEvent.click(await list().findByRole('button', { name: /^Boodschappen/ }));
    await waitFor(() => expect(shown()).toBe('Boodschappen'));
    fireEvent.click(screen.getByRole('link', { name: 'Alle suggesties' }));
    await waitFor(() => expect(panel().getByText('Zo kiest Saldo een categorie')).toBeTruthy());
  });

  it('says in the desktop panel that a confirm makes a rule only with the box, as the cards beside it do', async () => {
    desktop();
    stub({ suggestions: [...SUGG, MORE] });
    renderAt('/categorieen?tab=suggesties');
    await waitFor(() => expect(panel().getByText('Zo kiest Saldo een categorie')).toBeTruthy());
    expect(panel().getByText(/Bevestig je ze, dan krijgen de open transacties die categorie\. Met het vakje ‘Ook een regel maken’ geldt ze ook voor nieuwe transacties op je persoonlijke rekeningen\./)).toBeTruthy();
    expect(panel().queryByText(/maakt Saldo er een regel/)).toBeNull();
  });

  it('is hidden in Volgorde and under Gearchiveerd', async () => {
    stub({ categories: TREE.map((c) => (c.id === 4 ? { ...c, archived: true } : c)) });
    renderAt('/categorieen');
    await heading(3);
    fireEvent.click(screen.getByRole('button', { name: 'Volgorde' }));
    none();
    fireEvent.click(screen.getByRole('button', { name: 'Klaar' }));
    await heading(3);
    fireEvent.click(screen.getByRole('radio', { name: 'Gearchiveerd 1' }));
    none();
  });

  it('is not there without suggestions', async () => {
    stub({ suggestions: [] });
    renderAt('/categorieen');
    await screen.findByRole('button', { name: /^Wonen/ });
    none();
  });

  it('leaves the tree alone when the suggestions cannot be loaded', async () => {
    const api = stub();
    api.suggestions.mockRejectedValue(new ApiError(500, 'internal', 'Er ging iets mis op de server (500). Probeer het opnieuw.'));
    renderAt('/categorieen');
    await screen.findByRole('button', { name: /^Wonen/ });
    await waitFor(() => expect(api.suggestions).toHaveBeenCalled());
    none();
  });

  it('disables both buttons while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const api = stub();
    renderAt('/categorieen');
    const strip = await stripOf();
    expect((strip.getByRole('button', { name: 'Bevestig voorstel voor Bakkerij De Graankorrel' }) as HTMLButtonElement).disabled).toBe(true);
    expect((strip.getByRole('button', { name: 'Negeren: Bakkerij De Graankorrel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(ruleBox(strip, 'Bakkerij De Graankorrel').disabled).toBe(true);
    expect(api.confirmSuggestion).not.toHaveBeenCalled();
  });
});

// Invented: Sparen and Beleggen are saving top categories, Pensioensparen sits under Sparen (a subcategory reads its parent's flag).
const SPAREN: TreeCategory = { ...TREE[0], id: 11, name: 'Sparen', colour: 'c9', icon: '🏦', saving: true };
const PENSIOEN: TreeCategory = { ...TREE[0], id: 12, name: 'Pensioensparen', colour: 'c9', icon: null, parentId: 11, saving: true };
const BELEGGEN: TreeCategory = { ...SPAREN, id: 13, name: 'Beleggen', icon: '📈' };

describe('Categorieën en regels · Telt als gespaard', () => {
  const stubSaving = () => stub({ categories: [...TREE, SPAREN, PENSIOEN, BELEGGEN] });
  const SWITCH = { name: 'Telt als gespaard' };
  /** The editor of a category in the desktop panel (the row, then Bewerken in its detail). */
  const select = panelEditor;

  it('shows the switch on a top expense category only: inherited on a subcategory, nothing on income', async () => {
    desktop();
    stubSaving();
    renderAt('/categorieen');
    await expand('Wonen');
    await expand('Sparen');
    // [category, the switch (null: none), the line "Telt als gespaard via …"]; income is its own segment, so Loon comes last
    const cases: [RegExp, boolean | null, boolean][] = [
      [/^Wonen/, false, false],
      [/^Sparen/, true, false],
      [/^Pensioensparen/, null, true],
      [/^Energie/, null, false],
      [/^Loon/, null, false],
    ];
    for (const [name, on, inherited] of cases) {
      if (name.source === '^Loon') kind('Inkomsten');
      const p = await select(name);
      const sw = p.queryByRole('switch', SWITCH);
      expect(sw && sw.getAttribute('aria-checked') === 'true').toBe(on === null ? null : on);
      expect(!!p.queryByText('Telt als gespaard via Sparen.')).toBe(inherited);
    }
    kind('Uitgaven');
    const p = await select(/^Wonen/);
    const help = p.getByText('Wat je in deze categorie boekt, telt in Overzicht mee als gespaard, niet als uitgave. Ook de subcategorieën.');
    expect(p.getByRole('switch', SWITCH).getAttribute('aria-describedby')).toBe(help.id);
  });

  it('saves the flag with a change and with a new category', async () => {
    desktop();
    const api = stubSaving();
    renderAt('/categorieen');
    const p = await select(/^Wonen/);
    fireEvent.click(p.getByRole('switch', SWITCH));
    expect(p.getByRole('switch', SWITCH).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateCategory).toHaveBeenLastCalledWith(1, { saving: true }));
    // A move is the menu's now: its dialog sends the new parent and no flag (the server clears the stored one by itself).

    fireEvent.click(document.querySelector<HTMLElement>('[data-key="head-add"]')!);
    await waitFor(() => expect(panel().getByText('Nieuwe hoofdcategorie · voor alle gebruikers')).toBeTruthy());
    fireEvent.change(panel().getByRole('textbox', { name: 'Naam' }), { target: { value: 'Spaarpot' } });
    fireEvent.click(panel().getByRole('switch', SWITCH));
    fireEvent.click(panel().getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createCategory).toHaveBeenCalledWith({ name: 'Spaarpot', type: 'expense', colour: 'c1', saving: true }));
  });

  it('shows the server’s refusal at the switch, not at the name', async () => {
    desktop();
    const api = stubSaving();
    api.updateCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Een subcategorie telt mee via haar hoofdcategorie.'));
    renderAt('/categorieen');
    const p = await select(/^Wonen/);
    fireEvent.click(p.getByRole('switch', SWITCH));
    fireEvent.click(p.getByRole('button', { name: 'Opslaan' }));
    const alert = await p.findByRole('alert');
    expect(alert.textContent).toBe('Een subcategorie telt mee via haar hoofdcategorie.');
    expect(p.getByRole('switch', SWITCH).getAttribute('aria-describedby')).toContain(alert.id);
    expect(p.getByRole('textbox', { name: 'Naam' }).getAttribute('aria-invalid')).toBeNull();
  });

  it('marks saving categories in the tree, a subcategory as inherited', async () => {
    stubSaving();
    renderAt('/categorieen');
    await expand('Sparen');
    const mark = async (row: RegExp) => (await screen.findByRole('button', { name: row })).querySelector('.ct-saving-chip')?.getAttribute('aria-label');
    expect(await mark(/^Sparen/)).toBe('Telt als gespaard');
    expect(await mark(/^Pensioensparen/)).toBe('Telt als gespaard via Sparen');
    expect(await mark(/^Wonen/)).toBeUndefined();
    // The marker is part of the row's name.
    expect(screen.getByRole('button', { name: /^Sparen.*Telt als gespaard/ })).toBeTruthy();
  });
});

// The dialogs behind the ⋯ menu (0.9.2-11): move, copy, promote, demote, merge, archive, delete and the one name clash. Every number
// is the viewer's own: the tree's count (Energie 12, Boodschappen 41) and the rules the viewer sees (rule 3 points at Boodschappen).
describe('Categorieën en regels · verplaatsen, kopiëren en onderbrengen', () => {
  // The same Energie under Vervoer too (12 transacties).
  const CLASH = [...TREE, { ...TREE[1], id: 14, parentId: 4 }];
  const MOVED = TREE.map((c) => (c.id === 10 ? { ...c, parentId: 2 } : c));

  it('moves a subcategory: the list of main categories, its impact in the viewer’s own numbers, the body, the open top and an undo', async () => {
    const spies = stub({ rules: [...LIST, rule({ id: 21, categoryId: 10 })] });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verplaats naar/ }));
    await menu.findByText('Energie verplaatsen naar…');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const group = within(menu.getByRole('group', { name: 'Hoofdcategorie' }));
    expect(Array.from(document.querySelectorAll('.ct-choice-name')).map((n) => n.textContent)).toEqual(['Wonen', 'Boodschappen', 'Vrije tijd', 'Vervoer', 'Abonnementen', 'Overig']);
    // The current one is greyed; the others say how many subcategories they have.
    const current = group.getByRole('button', { name: /^Wonen/ }) as HTMLButtonElement;
    expect(current.disabled).toBe(true);
    expect(current.textContent).toContain('huidige');
    expect(group.getByRole('button', { name: /^Boodschappen/ }).textContent).toContain('0 sub');
    const go = menu.getByRole('button', { name: 'Verplaatsen' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);

    fireEvent.click(group.getByRole('button', { name: /^Boodschappen/ }));
    expect(go.disabled).toBe(false);
    expect(lines()).toEqual([
      'Jouw 12 transacties gaan mee.',
      'Jouw 1 regel gaat mee.',
      'Telde mee in het budget van Wonen, voortaan in dat van Boodschappen.',
      'Eerdere maanden in Overzicht volgen de nieuwe indeling.',
      'Transacties op rekeningen die je niet ziet, gaan ook mee.',
      'Regels van anderen gaan ook mee.',
    ]);
    expect(api.planningBudgets).not.toHaveBeenCalled();

    spies.categories.mockImplementation(async () => structuredClone(MOVED));
    fireEvent.click(go);
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(10, { parentId: 2 }));
    await waitFor(() => expect(toast()).toBe('Energie verplaatst naar Boodschappen Ongedaan maken'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // The new top is open and the focus is on the moved row, not on a ⋯ that may be gone.
    expect((await screen.findByRole('button', { name: 'Subcategorieën van Boodschappen' })).getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('cat-10'));

    // The undo is a new request with the old parent; then everything is read again.
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { parentId: 1 }));
    await waitFor(() => expect(toast()).toBe('Ongedaan gemaakt'));
  });

  it('copies a subcategory with its name and emoji and no budget, and has no undo', async () => {
    const spies = stub();
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Kopieer naar/ }));
    await menu.findByText('Energie kopiëren naar…');
    fireEvent.click(menu.getByRole('button', { name: /^Boodschappen/ }));
    expect(lines()).toEqual(['Nieuwe, lege subcategorie met dezelfde naam en emoji.', 'Transacties en regels blijven bij Wonen › Energie.']);
    fireEvent.click(menu.getByRole('button', { name: 'Kopiëren' }));
    await waitFor(() => expect(spies.createCategory).toHaveBeenCalledWith({ name: 'Energie', parentId: 2, icon: '⚡' }));
    await waitFor(() => expect(toast()).toBe('Energie gekopieerd naar Boodschappen'));
    noUndo();
    expect(spies.updateCategory).not.toHaveBeenCalled();
    expect(api.planningBudgets).not.toHaveBeenCalled();
  });

  it('makes a subcategory a main category at once, without a colour, with an undo', async () => {
    const spies = stub();
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Maak hoofdcategorie/ }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(10, { parentId: null }));
    expect(spies.updateCategory.mock.calls[0][1]).not.toHaveProperty('colour');
    await waitFor(() => expect(toast()).toBe('Energie is nu een hoofdcategorie Ongedaan maken'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { parentId: 1 }));
  });

  it('puts a main category without subcategories under another one: both budgets add up, € 300 + € 40 = € 340, and no undo', async () => {
    const spies = stub();
    budgets([
      { accountId: 1, categoryId: 4, fromMonth: '2026-01', amount: 30000 },
      { accountId: 1, categoryId: 2, fromMonth: '2026-03', amount: 4000 },
    ]);
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Maak subcategorie van/ }));
    await menu.findByText('Boodschappen onderbrengen in…');
    const group = within(menu.getByRole('group', { name: 'Hoofdcategorie' }));
    expect((group.getByRole('button', { name: /^Boodschappen/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(group.getByRole('button', { name: /^Vervoer/ }));
    await menu.findByText('Het budget van Boodschappen wordt opgeteld bij dat van Vervoer: € 300 + € 40 = € 340 per maand, vanaf deze maand.');
    expect(api.planningBudgets).toHaveBeenCalledWith('alles', expect.anything());
    expect(lines()).toEqual([
      'Jouw 41 transacties gaan mee.',
      'Jouw 1 regel gaat mee.',
      'Het budget van Boodschappen wordt opgeteld bij dat van Vervoer: € 300 + € 40 = € 340 per maand, vanaf deze maand.',
      'Eerdere maanden in Overzicht volgen de nieuwe indeling.',
      'Transacties op rekeningen die je niet ziet, gaan ook mee.',
      'Regels van anderen gaan ook mee.',
      'Budgetten op rekeningen die je niet ziet, worden ook opgeteld.',
    ]);
    fireEvent.click(menu.getByRole('button', { name: 'Onderbrengen' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(2, { parentId: 4 }));
    await waitFor(() => expect(toast()).toBe('Boodschappen is nu een subcategorie van Vervoer'));
    noUndo();
  });

  it('shows the line about the hidden budgets also when the viewer sees none', async () => {
    stub();
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Maak subcategorie van/ }));
    await menu.findByText('Boodschappen onderbrengen in…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    expect(lines().filter((l) => /budget/i.test(l!))).toEqual(['Budgetten op rekeningen die je niet ziet, worden ook opgeteld.']);
  });

  it('sends a move to a place with the name to the one clash dialog in the same sheet; Samenvoegen merges into the one that is there, without undo', async () => {
    const spies = stub({ categories: CLASH });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verplaats naar/ }));
    await menu.findByText('Energie verplaatsen naar…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    expect(menu.getByText('Vervoer heeft al Energie. Je kiest zo samenvoegen of een andere naam.')).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: 'Verplaatsen' }));
    expect(await menu.findByText('Vervoer heeft al Energie')).toBeTruthy();
    expect(spies.updateCategory).not.toHaveBeenCalled();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(menu.getByText('Je verplaatst Wonen › Energie naar Vervoer. Daar bestaat Energie al, met 12 transacties.')).toBeTruthy();
    expect((menu.getByRole('radio', { name: /^Samenvoegen/ }) as HTMLInputElement).checked).toBe(true);
    expect(menu.getByText('Eén ‘Energie’ onder Vervoer')).toBeTruthy();
    expect(menu.getByText('Twee aparte subcategorieën onder dezelfde hoofdcategorie')).toBeTruthy();
    expect(menu.getByText('Energie verdwijnt.')).toBeTruthy();

    fireEvent.click(menu.getByRole('button', { name: 'Samenvoegen' }));
    await waitFor(() => expect(spies.mergeCategory).toHaveBeenCalledWith(10, 14));
    await waitFor(() => expect(toast()).toBe('Energie samengevoegd met Energie'));
    noUndo();
    expect(spies.updateCategory).not.toHaveBeenCalled();
  });

  it('renames instead with Andere naam: the parent and the name go in one body, a refusal shows at the field, the undo takes both back', async () => {
    const spies = stub({ categories: CLASH });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verplaats naar/ }));
    await menu.findByText('Energie verplaatsen naar…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    fireEvent.click(menu.getByRole('button', { name: 'Verplaatsen' }));
    await menu.findByText('Vervoer heeft al Energie');
    fireEvent.click(menu.getByRole('radio', { name: /^Andere naam/ }));
    const field = menu.getByRole('textbox', { name: 'Nieuwe naam' }) as HTMLInputElement;
    expect(field.value).toBe('Energie (vervoer)');
    expect(menu.queryByText('Energie verdwijnt.')).toBeNull();

    spies.updateCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Er is al een categorie ‘Energie (vervoer)’ op die plaats.'));
    fireEvent.click(menu.getByRole('button', { name: 'Verplaatsen' }));
    expect(await menu.findByText('Er is al een categorie ‘Energie (vervoer)’ op die plaats.')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.change(field, { target: { value: 'Energie vervoer' } });
    fireEvent.click(menu.getByRole('button', { name: 'Verplaatsen' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { parentId: 4, name: 'Energie vervoer' }));
    await waitFor(() => expect(toast()).toBe('Energie vervoer verplaatst naar Vervoer Ongedaan maken'));
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { parentId: 1, name: 'Energie' }));
  });

  it('offers a copy with a taken name the new name only and creates it with the emoji', async () => {
    const spies = stub({ categories: CLASH });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Kopieer naar/ }));
    await menu.findByText('Energie kopiëren naar…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    expect(menu.getByText('Vervoer heeft al Energie. Je kiest zo een andere naam.')).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: 'Kopiëren' }));
    await menu.findByText('Vervoer heeft al Energie');
    // Two copies of one name make no sense: nothing to choose between.
    expect(menu.queryByRole('radio')).toBeNull();
    expect((menu.getByRole('textbox', { name: 'Nieuwe naam' }) as HTMLInputElement).value).toBe('Energie (vervoer)');
    fireEvent.click(menu.getByRole('button', { name: 'Kopiëren' }));
    await waitFor(() => expect(spies.createCategory).toHaveBeenCalledWith({ name: 'Energie (vervoer)', parentId: 4, icon: '⚡' }));
    await waitFor(() => expect(toast()).toBe('Energie (vervoer) gekopieerd naar Vervoer'));
    noUndo();
    expect(spies.mergeCategory).not.toHaveBeenCalled();
  });

  it('meets a main category of the same name on a promote: Samenvoegen offered, "Eén ‘X’ in de hoofdcategorieën"', async () => {
    const spies = stub({ categories: [...TREE, { ...TREE[2], id: 30, name: 'Energie', count: 2 }] });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Maak hoofdcategorie/ }));
    expect(await menu.findByText('Er is al een hoofdcategorie ‘Energie’')).toBeTruthy();
    expect(spies.updateCategory).not.toHaveBeenCalled();
    expect(menu.getByText('Je maakt Wonen › Energie een hoofdcategorie. Onder de hoofdcategorieën bestaat Energie al, met 2 transacties.')).toBeTruthy();
    expect(menu.getByText('Eén ‘Energie’ in de hoofdcategorieën')).toBeTruthy();
    expect(menu.getByText('Twee aparte hoofdcategorieën')).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: 'Samenvoegen' }));
    await waitFor(() => expect(spies.mergeCategory).toHaveBeenCalledWith(10, 30));
    await waitFor(() => expect(toast()).toBe('Energie samengevoegd met Energie'));
    noUndo();
  });

  it('hides Samenvoegen on a promote when the main category of that name is of the other type, and gives the rename an undo', async () => {
    const spies = stub({ categories: [...TREE, { ...TREE[7], id: 31, name: 'Energie' }] });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Maak hoofdcategorie/ }));
    await menu.findByText('Er is al een hoofdcategorie ‘Energie’');
    expect(menu.queryByRole('radio')).toBeNull();
    expect((menu.getByRole('textbox', { name: 'Nieuwe naam' }) as HTMLInputElement).value).toBe('Energie (2)');
    fireEvent.click(menu.getByRole('button', { name: 'Maak hoofdcategorie' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(10, { parentId: null, name: 'Energie (2)' }));
    await waitFor(() => expect(toast()).toBe('Energie (2) is nu een hoofdcategorie Ongedaan maken'));
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(10, { parentId: 1, name: 'Energie' }));
  });

  it('meets the name on a demote too', async () => {
    const spies = stub({ categories: [...TREE, { ...TREE[1], id: 33, name: 'Boodschappen', parentId: 4, count: 0 }] });
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Maak subcategorie van/ }));
    await menu.findByText('Boodschappen onderbrengen in…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    expect(menu.getByText('Vervoer heeft al Boodschappen. Je kiest zo samenvoegen of een andere naam.')).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: 'Onderbrengen' }));
    await menu.findByText('Vervoer heeft al Boodschappen');
    fireEvent.click(menu.getByRole('radio', { name: /^Andere naam/ }));
    fireEvent.click(menu.getByRole('button', { name: 'Onderbrengen' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(2, { parentId: 4, name: 'Boodschappen (vervoer)' }));
    await waitFor(() => expect(toast()).toBe('Boodschappen (vervoer) is nu een subcategorie van Vervoer'));
    noUndo();
  });
});

describe('Categorieën en regels · samenvoegen', () => {
  it('merges through the picker’s panel: a main category with subcategories into main categories only, never an archived one or the other type', async () => {
    const spies = stub({ categories: TREE.map((c) => (c.id === 5 ? { ...c, archived: true } : c)) });
    renderAt('/categorieen');
    const menu = await menuOf('Wonen');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Wonen samenvoegen met…');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(menu.getByText('Kies wat overblijft', { selector: '.ct-q' })).toBeTruthy();
    for (const name of ['Boodschappen', 'Vrije tijd', 'Vervoer', 'Overig']) expect(menu.getByRole('tab', { name })).toBeTruthy();
    expect(menu.getAllByRole('tab')).toHaveLength(4); // not itself, not Abonnementen (archived), not Loon (income)
    expect(menu.queryByRole('radio', { name: 'Inkomsten' })).toBeNull();
    const go = menu.getByRole('button', { name: 'Samenvoegen' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(menu.getByText('Kies de categorie die overblijft.')).toBeTruthy();

    fireEvent.click(menu.getByRole('tab', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Vervoer' }));
    expect(go.disabled).toBe(false);
    // Wonen has Energie (12 transacties); no rule of the viewer points at either; Wonen is a main category, so the hidden budgets are named.
    expect(lines()).toEqual([
      'Wonen verdwijnt.',
      'Jouw 12 transacties gaan naar Vervoer.',
      'Eerdere maanden in Overzicht volgen de nieuwe indeling.',
      'Transacties op rekeningen die je niet ziet, gaan ook mee.',
      'Regels van anderen gaan ook mee.',
      'Budgetten op rekeningen die je niet ziet, worden ook opgeteld.',
    ]);
    fireEvent.click(go);
    await waitFor(() => expect(spies.mergeCategory).toHaveBeenCalledWith(1, 4));
    await waitFor(() => expect(toast()).toBe('Wonen samengevoegd met Vervoer'));
    noUndo();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lets a subcategory merge into a subcategory of another main category, starting on its own main category', async () => {
    const spies = stub({ categories: [...TREE, { ...TREE[1], id: 14, name: 'Brandstof', parentId: 4, count: 5 }] });
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Energie samenvoegen met…');
    expect(menu.getByRole('tab', { name: 'Wonen' }).getAttribute('aria-selected')).toBe('true');
    expect(menu.queryByRole('button', { name: 'Energie' })).toBeNull();
    fireEvent.click(menu.getByRole('tab', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Brandstof' }));
    expect(lines().slice(0, 2)).toEqual(['Energie verdwijnt.', 'Jouw 12 transacties gaan naar Vervoer › Brandstof.']);
    // A subcategory has no budget to add and no line about the hidden budgets.
    expect(lines().join(' ')).not.toMatch(/budget/i);
    fireEvent.click(menu.getByRole('button', { name: 'Samenvoegen' }));
    await waitFor(() => expect(spies.mergeCategory).toHaveBeenCalledWith(10, 14));
    await waitFor(() => expect(toast()).toBe('Energie samengevoegd met Brandstof'));
  });

  it('says the average applies when only one of the two has a budget', async () => {
    stub();
    budgets([{ accountId: 1, categoryId: 4, fromMonth: '2026-01', amount: 30000 }]);
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Boodschappen samenvoegen met…');
    fireEvent.click(menu.getByRole('tab', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Vervoer' }));
    expect(await menu.findByText('Het budget van Vervoer vervalt, het gemiddelde geldt.')).toBeTruthy();
    expect(lines().slice(0, 3)).toEqual(['Boodschappen verdwijnt.', 'Jouw 41 transacties gaan naar Vervoer.', 'Jouw 1 regel gaat mee.']);
  });

  it('shows a refusal of the server in the dialog and keeps it open', async () => {
    const spies = stub();
    spies.mergeCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Kies een categorie van hetzelfde type.'));
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Boodschappen samenvoegen met…');
    fireEvent.click(menu.getByRole('tab', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Samenvoegen' }));
    expect((await menu.findByRole('alert')).textContent).toBe('Kies een categorie van hetzelfde type.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('Categorieën en regels · verwijderen', () => {
  const alertText = async (menu: ReturnType<typeof within>) => (await menu.findByRole('alert')).textContent;

  it('defaults to Niet gecategoriseerd with today’s words, never mentions Categoriseren, and says what goes with it in the viewer’s numbers', async () => {
    const spies = stub();
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Boodschappen verwijderen?');
    expect(menu.getByText('Jouw 41 transacties in Boodschappen moeten ergens heen.')).toBeTruthy();
    expect((menu.getByRole('radio', { name: /^Niet gecategoriseerd/ }) as HTMLInputElement).checked).toBe(true);
    expect(menu.getByText('Ze komen bij Te categoriseren in Transacties')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Categoriseren/);
    expect(menu.queryByRole('tab')).toBeNull(); // the picker only opens with "Naar een andere categorie"
    expect(lines()).toEqual([
      'Jouw 1 regel wordt verwijderd.',
      'Transacties op rekeningen die je niet ziet, gaan ook mee.',
      'Regels van anderen worden ook verwijderd.',
      'Budgetten op rekeningen die je niet ziet, vervallen ook.',
      'Terugkerende posten van Boodschappen krijgen geen categorie.',
    ]);
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(spies.deleteCategory).toHaveBeenCalledWith(2, 'none'));
    await waitFor(() => expect(toast()).toBe('Boodschappen verwijderd'));
    noUndo();
    expect(screen.queryByRole('dialog')).toBeNull();
    // The focus is on the neighbouring row (Vrije tijd), as the old delete editor did.
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('cat-3'));
    await waitFor(() => expect(spies.rules).toHaveBeenCalledTimes(2));
    expect(spies.suggestions).toHaveBeenCalledTimes(2);
  });

  it('names the budget that goes away from the viewer’s own budgets, read for every account (scope alles)', async () => {
    stub();
    budgets([
      { accountId: 1, categoryId: 2, fromMonth: '2026-01', amount: 30000 },
      { accountId: 2, categoryId: 2, fromMonth: '2026-01', amount: 5000 },
    ]);
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    expect(await menu.findByText('Jouw 1 regel wordt verwijderd, het budget van € 350 vervalt.')).toBeTruthy();
    expect(api.planningBudgets).toHaveBeenCalledWith('alles', expect.anything());
  });

  it('moves to another category chosen in the picker’s panel; the parent of a subcategory is a tile of it', async () => {
    const spies = stub();
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Energie verwijderen?');
    const go = menu.getByRole('button', { name: 'Verwijderen' }) as HTMLButtonElement;
    fireEvent.click(menu.getByRole('radio', { name: /^Naar een andere categorie/ }));
    expect(menu.getByText('Kies hieronder een categorie')).toBeTruthy();
    expect(go.disabled).toBe(true);
    // It opens on the tab of its own main category, where Energie itself is not offered but Wonen is.
    expect(menu.getByRole('tab', { name: 'Wonen' }).getAttribute('aria-selected')).toBe('true');
    expect(menu.queryByRole('button', { name: 'Energie' })).toBeNull();
    fireEvent.click(menu.getByRole('button', { name: 'Wonen' }));
    expect(go.disabled).toBe(false);
    expect(menu.getByText('Terugkerende posten van Energie gaan mee naar Wonen.')).toBeTruthy();
    fireEvent.click(go);
    await waitFor(() => expect(spies.deleteCategory).toHaveBeenCalledWith(10, 1));
    await waitFor(() => expect(toast()).toBe('Energie verwijderd'));
  });

  it('deletes a main category with its subcategories to one target outside the branch', async () => {
    const spies = stub();
    renderAt('/categorieen');
    const menu = await menuOf('Wonen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Wonen verwijderen?');
    expect(menu.getByText('Jouw 12 transacties in Wonen en zijn subcategorie moeten ergens heen.')).toBeTruthy();
    fireEvent.click(menu.getByRole('radio', { name: /^Naar een andere categorie/ }));
    expect(menu.queryByRole('tab', { name: 'Wonen' })).toBeNull();
    fireEvent.click(menu.getByRole('tab', { name: 'Overig' }));
    fireEvent.click(menu.getByRole('button', { name: 'Overig' }));
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(spies.deleteCategory).toHaveBeenCalledWith(1, 6));
  });

  it('says when the viewer has no transactions in it', async () => {
    stub();
    renderAt('/categorieen');
    const menu = await menuOf('Vrije tijd');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    expect(await menu.findByText('Je hebt geen transacties in Vrije tijd. Kies waar die van andere gebruikers naartoe gaan.')).toBeTruthy();
    expect(lines().join(' ')).not.toMatch(/Jouw/);
  });

  it('switches to the other category when a split part uses it: the server’s exact refusal, shown, and the first option off', async () => {
    const spies = stub();
    spies.deleteCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', SPLIT_REFUSED));
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Boodschappen verwijderen?');
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    expect(await alertText(menu)).toBe('Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie.');
    expect(spies.deleteCategory).toHaveBeenCalledWith(2, 'none');
    expect((menu.getByRole('radio', { name: /^Niet gecategoriseerd/ }) as HTMLInputElement).disabled).toBe(true);
    expect((menu.getByRole('radio', { name: /^Naar een andere categorie/ }) as HTMLInputElement).checked).toBe(true);
    expect((menu.getByRole('button', { name: 'Verwijderen' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(menu.getByRole('tab', { name: 'Overig' }));
    fireEvent.click(menu.getByRole('button', { name: 'Overig' }));
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(spies.deleteCategory).toHaveBeenLastCalledWith(2, 6));
    await waitFor(() => expect(toast()).toBe('Boodschappen verwijderd'));
  });

  it('shows any other refusal in the dialog, and a network failure as a toast', async () => {
    const spies = stub();
    spies.deleteCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Die categorie is gearchiveerd.'));
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Boodschappen verwijderen?');
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    expect(await alertText(menu)).toBe('Die categorie is gearchiveerd.');
    spies.deleteCategory.mockRejectedValueOnce(new ApiError(0, 'network', 'Saldo is niet bereikbaar.'));
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(toast()).toBe('Saldo is niet bereikbaar.'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('Categorieën en regels · archiveren, terugzetten en de rest van de dialogen', () => {
  const ARCH_CLASH = [...TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c)), { ...TREE[6], id: 32 }];

  it('archives at once without a dialog, with an undo, and puts the focus on the neighbouring row', async () => {
    const spies = stub();
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Archiveren/ }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(2, { archived: true }));
    await waitFor(() => expect(toast()).toBe('Boodschappen gearchiveerd Ongedaan maken'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('cat-3'));
    fireEvent.click(undoLink());
    await waitFor(() => expect(spies.updateCategory).toHaveBeenLastCalledWith(2, { archived: false }));
    await waitFor(() => expect(toast()).toBe('Ongedaan gemaakt'));
    await waitFor(() => expect(spies.categories).toHaveBeenCalledTimes(3));
  });

  it('toasts the server’s message when the inverse is refused', async () => {
    const spies = stub();
    renderAt('/categorieen');
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Archiveren/ }));
    await waitFor(() => expect(toast()).toBe('Boodschappen gearchiveerd Ongedaan maken'));
    spies.updateCategory.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Er is al een categorie ‘Boodschappen’ op die plaats.'));
    fireEvent.click(undoLink());
    await waitFor(() => expect(toast()).toBe('Er is al een categorie ‘Boodschappen’ op die plaats.'));
  });

  it('puts the focus on the top when its only subcategory is archived', async () => {
    stub();
    renderAt('/categorieen');
    await expand('Wonen');
    const menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Archiveren/ }));
    await waitFor(() => expect(toast()).toBe('Energie gearchiveerd Ongedaan maken'));
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('cat-1'));
  });

  it('restores through the clash dialog when the name is taken: Andere naam sends the name with the restore, with no undo', async () => {
    const spies = stub({ categories: ARCH_CLASH });
    renderAt('/categorieen');
    fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Er is al een hoofdcategorie ‘Overig’')).toBeTruthy();
    expect(dialog.getByText('Je zet Overig terug. Onder de hoofdcategorieën bestaat Overig al.')).toBeTruthy();
    expect(spies.updateCategory).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('radio', { name: /^Andere naam/ }));
    expect((dialog.getByRole('textbox', { name: 'Nieuwe naam' }) as HTMLInputElement).value).toBe('Overig (2)');
    fireEvent.click(dialog.getByRole('button', { name: 'Terugzetten' }));
    await waitFor(() => expect(spies.updateCategory).toHaveBeenCalledWith(6, { archived: false, name: 'Overig (2)' }));
    await waitFor(() => expect(toast()).toBe('Overig (2) teruggezet'));
    noUndo();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('restores through the clash dialog with Samenvoegen: the archived one is merged into the live one', async () => {
    const spies = stub({ categories: ARCH_CLASH });
    renderAt('/categorieen');
    fireEvent.click(await screen.findByRole('radio', { name: 'Gearchiveerd 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByText('Er is al een hoofdcategorie ‘Overig’');
    expect((dialog.getByRole('radio', { name: /^Samenvoegen/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Samenvoegen' }));
    await waitFor(() => expect(spies.mergeCategory).toHaveBeenCalledWith(6, 32));
    await waitFor(() => expect(toast()).toBe('Overig samengevoegd met Overig'));
    noUndo();
  });

  it('opens the delete dialog from the editor’s own Verwijderen, and Annuleren goes back to the detail', async () => {
    stub();
    renderAt('/categorieen');
    const dialog = await editorFor(/^Boodschappen/);
    fireEvent.click(dialog.getByRole('button', { name: 'Verwijderen' }));
    expect(await dialog.findByText('Boodschappen verwijderen?')).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Bewerken' })));
  });

  it('is a dialog over the desktop panel, which keeps its detail, and shows the neighbour afterwards', async () => {
    desktop();
    const spies = stub();
    renderAt('/categorieen');
    await waitFor(() => expect(shown()).toBe('Wonen'));
    const menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Boodschappen verwijderen?');
    expect(shown()).toBe('Wonen');
    fireEvent.click(menu.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(spies.deleteCategory).toHaveBeenCalledWith(2, 'none'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(shown()).toBe('Vrije tijd'));
    expect(toast()).toBe('Boodschappen verwijderd');
  });

  it('turns the button of every dialog off while offline, also with a target chosen, with the offline line', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const spies = stub();
    renderAt('/categorieen');
    const offline = (menu: ReturnType<typeof within>) => expect(menu.getByText('Je bent offline. Opslaan kan weer zodra je verbinding hebt.')).toBeTruthy();
    const off = (menu: ReturnType<typeof within>, name: string) => expect((menu.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    const cancel = async (menu: ReturnType<typeof within>) => {
      fireEvent.click(menu.getByRole('button', { name: 'Annuleren' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };

    let menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Maak subcategorie van/ }));
    await menu.findByText('Boodschappen onderbrengen in…');
    fireEvent.click(menu.getByRole('button', { name: /^Vervoer/ }));
    offline(menu);
    off(menu, 'Onderbrengen');
    await cancel(menu);

    menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Boodschappen samenvoegen met…');
    fireEvent.click(menu.getByRole('tab', { name: 'Vervoer' }));
    fireEvent.click(menu.getByRole('button', { name: 'Vervoer' }));
    offline(menu);
    off(menu, 'Samenvoegen');
    await cancel(menu);

    menu = await menuOf('Boodschappen');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Boodschappen verwijderen?');
    offline(menu);
    off(menu, 'Verwijderen');
    await cancel(menu);
    expect(spies.updateCategory).not.toHaveBeenCalled();
    expect(spies.mergeCategory).not.toHaveBeenCalled();
    expect(spies.deleteCategory).not.toHaveBeenCalled();
  });

  it('offers no archived category as a target of a move, a merge or a delete', async () => {
    stub({ categories: TREE.map((c) => (c.id === 4 ? { ...c, archived: true } : c)) });
    renderAt('/categorieen');
    await expand('Wonen');
    let menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verplaats naar/ }));
    await menu.findByText('Energie verplaatsen naar…');
    expect(Array.from(document.querySelectorAll('.ct-choice-name')).map((n) => n.textContent)).toEqual(['Wonen', 'Boodschappen', 'Vrije tijd', 'Abonnementen', 'Overig']);
    fireEvent.click(menu.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Samenvoegen met/ }));
    await menu.findByText('Energie samenvoegen met…');
    expect(menu.queryByRole('tab', { name: 'Vervoer' })).toBeNull();
    expect(menu.getByRole('tab', { name: 'Overig' })).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    menu = await menuOf('Energie');
    fireEvent.click(menu.getByRole('button', { name: /^Verwijderen/ }));
    await menu.findByText('Energie verwijderen?');
    fireEvent.click(menu.getByRole('radio', { name: /^Naar een andere categorie/ }));
    expect(menu.queryByRole('tab', { name: 'Vervoer' })).toBeNull();
    expect(menu.getByRole('tab', { name: 'Overig' })).toBeTruthy();
  });
});

// The detail of a category (0.9.2-12): the phone's screen and the desktop panel. Every number is the viewer's own at scope `alles`; each block
// loads and fails on its own. Today is 18 Nov 2026 (a Wednesday), so the month is 2026-11.
describe('Categorieën en regels · detail', () => {
  const month = (over: Partial<ReportMonths['months'][number]>): ReportMonths => ({
    accounts: [1, 4],
    firstMonth: '2026-05',
    firstDate: '2026-05-01',
    months: [{ month: '2026-11', income: 0, saved: 0, expenses: {}, ...over }],
  });
  // This month: Wonen 423 (Energie 123 of it), Boodschappen 86, Loon 1.000, Sparen 120 (Pensioensparen 70 of it).
  const REPORT = month({
    income: 100000,
    detail: { income: { '7': 100000 }, saved: { '11': 5000, '12': 7000 }, expenses: { '1': { '1': 30000, '10': 12345 }, '2': { '2': 8642 } } },
  });
  // The server's capped averages per account: Wonen 70, Boodschappen 90 + 5 (one spike capped on the first account), Vervoer 50.
  const AVG: ReportBudgets = {
    months: [
      {
        month: '2026-11',
        accounts: [
          { id: 1, categories: [{ categoryId: 1, reference: 0, source: 'average', average: 7000 }, { categoryId: 2, reference: 9000, source: 'average', average: 9000, capped: 1 }, { categoryId: 4, reference: 5000, source: 'average', average: 5000 }] },
          { id: 4, categories: [{ categoryId: 2, reference: 500, source: 'average', average: 500 }] },
        ],
      },
    ],
  };
  const tx = (id: number, bookingDate: string, accountId: number, amount: number, counterparty: string): Transaction => ({ ...TRANSACTIONS[0], id, bookingDate, accountId, amount, counterparty });
  const RECENT = [tx(114, '2026-11-17', 1, -6210, 'TotalEnergies'), tx(113, '2026-11-12', 4, -4000, 'Shell'), tx(101, '2026-11-03', 1, -1500, 'Q8')];
  const stubDetail = (over: Parameters<typeof stubApi>[0] = {}) =>
    stub({ reports: REPORT, budgets: AVG, ruleCounts: { 3: 64, 5: 7 }, transactions: (q) => ({ items: q.category === '4' ? RECENT : [], next: null }), ...over });

  /** The three tiles: label → value. */
  const tiles = () => Object.fromEntries(Array.from(document.querySelectorAll('.ct-d-tile')).map((t) => [t.querySelector('dt')!.textContent, t.querySelector('dd')!.textContent]));
  /** The rows of the budget card: the note, a line per group, the link (not the transactions' rows). */
  const budgetRows = () => Array.from(document.querySelectorAll('.ct-d-row:not(.ct-d-row--tx)')).map((r) => r.textContent);
  const detail = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
  const back = () => fireEvent.click(screen.getByRole('button', { name: 'Categorieën' }));
  const heading = (name: string) => screen.findByRole('heading', { name, level: 1 });

  it('opens from a row in the place of the list, with its own back control and ⋯, and puts ?categorie= on the history', async () => {
    stubDetail();
    renderAt('/categorieen');
    const row = await screen.findByRole('button', { name: /^Vervoer/ });
    // The row goes to a screen, it opens no dialog.
    expect(row.getAttribute('aria-haspopup')).toBeNull();
    fireEvent.click(row);
    expect(await heading('Vervoer')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?categorie=4');
    expect(screen.getByText('Hoofdcategorie')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Categorieën en regels' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Acties voor Vervoer' }).getAttribute('aria-haspopup')).toBe('dialog');
    // The list is gone from the screen, so the focus goes to the back control.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Categorieën' })));
  });

  it('shows this month, the capped average with its spike note and the number of transactions of a main category', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Boodschappen/);
    await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 86', Gemiddeld: '€ 95', Transacties: '41' }));
    expect(screen.getByText('Gemiddeld: 1 uitschieter genegeerd')).toBeTruthy();
    // The average is the one of Budgetten and Overzicht, as the server caps it: summed over the accounts, never computed here.
    expect(api.reportBudgets).toHaveBeenCalledWith({ scope: 'alles', from: '2026-11', to: '2026-11', average: true }, expect.anything());
    expect(api.reportMonths).toHaveBeenCalledWith({ scope: 'alles', from: '2026-11', to: '2026-11', detail: true }, expect.anything());
    // No spike, no note.
    back();
    await detail(/^Wonen/);
    await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 423', Gemiddeld: '€ 70', Transacties: '12' }));
    expect(screen.queryByText(/uitschieter/)).toBeNull();
  });

  it('reads a subcategory, a saving and an income category from their own part of the report, without an average', async () => {
    stubDetail({ categories: [...TREE, SPAREN, PENSIOEN, BELEGGEN] });
    renderAt('/categorieen');
    await expand('Wonen');
    await expand('Sparen');
    const cases: [RegExp, Record<string, string>][] = [
      [/^Energie/, { 'Deze maand': '€ 123', Transacties: '12' }],
      [/^Sparen/, { 'Deze maand': '€ 120', Transacties: '0' }],
      [/^Pensioensparen/, { 'Deze maand': '€ 70', Transacties: '0' }],
    ];
    for (const [name, expected] of cases) {
      await detail(name);
      await waitFor(() => expect(tiles()).toEqual(expected));
      back();
    }
    kind('Inkomsten');
    await detail(/^Loon/);
    await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 1.000', Transacties: '0' }));
  });

  it('keeps the chip and the explanation of a saving category, a subcategory through its main category', async () => {
    stubDetail({ categories: [...TREE, SPAREN, PENSIOEN, BELEGGEN] });
    renderAt('/categorieen');
    await detail(/^Sparen/);
    expect(await screen.findByText('Telt als gespaard')).toBeTruthy();
    expect(screen.getByText('Wat je in deze categorie boekt, telt in Overzicht mee als gespaard, niet als uitgave.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Pensioensparen/ }));
    expect(await screen.findByText('Telt als gespaard via Sparen')).toBeTruthy();
  });

  it('reads every number at scope alles, whatever the app’s scope is: the tiles never mix scopes', async () => {
    const personal = month({ expenses: { '2': 1000 }, detail: { income: {}, saved: {}, expenses: { '2': { '2': 1000 } } } });
    const spies = stubDetail({
      reports: (q) => (q.scope === 'persoonlijk' ? personal : REPORT),
      budgets: (q) => (q.scope === 'persoonlijk' ? { months: [] } : AVG),
      transactions: (q) => ({ items: q.category === '4' && q.scope !== 'persoonlijk' ? RECENT : [], next: null }),
    });
    budgets([{ accountId: 4, categoryId: 4, fromMonth: '2026-01', amount: 30000 }]);
    renderAt('/categorieen', { ...ME, preferences: { ...ME.preferences, scope: 'persoonlijk' } });
    await detail(/^Boodschappen/);
    // Deze maand, Gemiddeld and Transacties are all the whole viewer's, not the personal accounts'.
    await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 86', Gemiddeld: '€ 95', Transacties: '41' }));
    back();
    await detail(/^Vervoer/);
    // The shared account's budget and the recent transactions are there too, though the app shows only the personal accounts.
    expect(await screen.findByText('€ 300 / mnd')).toBeTruthy();
    expect(await screen.findByText('Shell')).toBeTruthy();
    expect(spies.reportMonths.mock.calls.every(([q]) => q?.scope === 'alles')).toBe(true);
    expect(spies.reportBudgets.mock.calls.every(([q]) => q?.scope === 'alles')).toBe(true);
    expect(api.planningBudgets).toHaveBeenCalledWith('alles', expect.anything());
    const recent = spies.transactions.mock.calls.filter(([q]) => q?.category);
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.every(([q]) => q?.scope === 'alles')).toBe(true);
  });

  it('lists the budget per group of the viewer’s own accounts, never a partner’s, and says where a subcategory falls', async () => {
    stubDetail();
    budgets([
      { accountId: 1, categoryId: 4, fromMonth: '2026-01', amount: 50000 },
      { accountId: 1, categoryId: 4, fromMonth: '2026-11', amount: 80000 },
      { accountId: 4, categoryId: 4, fromMonth: '2026-01', amount: 30000 },
      { accountId: 9, categoryId: 4, fromMonth: '2026-01', amount: 99900 }, // an account of the partner: not in the viewer's list
      { accountId: 1, categoryId: 1, fromMonth: '2026-01', amount: 20000 },
    ]);
    renderAt('/categorieen');
    await expand('Wonen');
    await detail(/^Vervoer/);
    await waitFor(() => expect(budgetRows()).toEqual(['Persoonlijk€ 800 / mnd', 'Gedeeld€ 300 / mnd', 'Budgetten aanpassen in Planning instellen']));
    expect(screen.getByRole('link', { name: 'Budgetten aanpassen in Planning instellen' }).getAttribute('href')).toBe('/planning/instellen#budgetten');

    back();
    await detail(/^Energie/);
    await waitFor(() => expect(budgetRows()).toEqual(['Heeft geen eigen budget', 'Persoonlijkvalt onder Wonen (€ 200)', 'Gedeeldgeen budget', 'Budgetten aanpassen in Planning instellen']));

    back();
    kind('Inkomsten');
    await detail(/^Loon/);
    await waitFor(() => expect(budgetRows()).toEqual(['Geen budget voor deze soort']));
    expect(screen.queryByRole('link', { name: /Budgetten aanpassen/ })).toBeNull();
  });

  it('lists the rules of this category only, with the number of the Regels tab, owner and how often they applied, from the page’s one request', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    const item = (await screen.findByText('Tegenpartij bevat ‘TotalEnergies’')).closest('li')!;
    // Rule 5 is the third of the four rules the viewer sees.
    expect(item.querySelector('.ct-prio')?.textContent).toBe('3');
    expect(within(item).getByText('Jij')).toBeTruthy();
    expect(within(item).getByText('7× toegepast')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Regels · 1' })).toBeTruthy();
    expect(screen.queryByText('Tegenpartij bevat ‘Colruyt’')).toBeNull();
    expect(api.rules).toHaveBeenCalledTimes(1);
    expect(api.rules).toHaveBeenCalledWith(expect.anything(), { applied: true });
    back();
    await detail(/^Boodschappen/);
    const colruyt = (await screen.findByText('Tegenpartij bevat ‘Colruyt’')).closest('li')!;
    expect(colruyt.querySelector('.ct-prio')?.textContent).toBe('1');
    expect(within(colruyt).getByText('64× toegepast')).toBeTruthy();
    expect(colruyt.querySelector('.ct-rule-more')?.textContent).toBe(', en bedrag tussen € 20 en € 200');
    expect(api.rules).toHaveBeenCalledTimes(1);
  });

  it('shows a rule of a read-only account with its lock and opens it read-only, and says so when there are no rules', async () => {
    stubDetail();
    renderAt('/categorieen');
    await screen.findByRole('searchbox', { name: 'Zoek een categorie' });
    kind('Inkomsten');
    await detail(/^Loon/);
    const item = (await screen.findByText('Mededeling bevat ‘bijdrage’')).closest('li')!;
    expect(within(item).getByText('Alleen lezen')).toBeTruthy();
    expect(within(item).getByText('Huishoudpot')).toBeTruthy();
    expect(item.querySelector('.ct-prio')?.textContent).toBe('2');
    fireEvent.click(within(item).getByRole('button'));
    const view = within(await screen.findByRole('dialog', { name: 'Regel bekijken' }));
    fireEvent.click(view.getAllByRole('button', { name: 'Sluiten' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    back();
    kind('Uitgaven');
    await detail(/^Overig/);
    expect(await screen.findByText('Nog geen regels. Transacties komen hier alleen als je ze zelf kiest.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Regels · 0' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Regel toevoegen' })).toBeTruthy();
    // Nothing to order here.
    expect(screen.queryByRole('link', { name: /De volgorde van alle regels/ })).toBeNull();
  });

  it('opens a rule in the existing editor, whose save is unchanged, and returns to the detail', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    const item = (await screen.findByText('Tegenpartij bevat ‘TotalEnergies’')).closest('li')!;
    fireEvent.click(within(item).getByRole('button'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Regel bewerken' }));
    expect((dialog.getByRole('textbox', { name: 'Tegenpartij' }) as HTMLInputElement).value).toBe('TotalEnergies');
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel opgeslagen'));
    expect(api.updateRule).toHaveBeenCalledWith(5, { counterparty: 'TotalEnergies', counterpartyExact: false, counterpartyIban: null, communication: null, communicationRegex: false, amountMin: null, amountMax: null, categoryId: 4 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Not on to the Regels tab's panel: the detail is still there, its rule row in focus.
    expect(screen.getByRole('heading', { name: 'Vervoer', level: 1 })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('drule-5'));
  });

  it('starts a new rule on this category, which stays changeable, and creates it with it', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    fireEvent.click(await screen.findByRole('button', { name: 'Regel toevoegen' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nieuwe regel' }));
    expect(dialog.getByRole('combobox', { name: 'Categorie' }).textContent).toBe('Vervoer');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Tegenpartij' }), { target: { value: 'Shell' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.createRule).toHaveBeenCalledWith({ counterparty: 'Shell', counterpartyExact: false, counterpartyIban: null, communication: null, communicationRegex: false, amountMin: null, amountMax: null, categoryId: 4, accountId: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { name: 'Vervoer', level: 1 })).toBeTruthy();
  });

  it('leads to the Regels tab for the order of all rules, which stays there', async () => {
    stubDetail();
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    const link = await screen.findByRole('link', { name: 'De volgorde van alle regels pas je aan in Regels' });
    expect(link.getAttribute('href')).toBe('/categorieen?tab=regels');
    fireEvent.click(link);
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=regels');
    expect(screen.getByRole('tab', { name: /^Regels/ }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('button', { name: 'Regel 3 hoger zetten' })).toBeTruthy();
  });

  it('lists the subcategories of a main category and opens one; Naar <hoofdcategorie> goes back up and one Back still reaches the list', async () => {
    stubDetail();
    renderAt('/categorieen');
    await detail(/^Wonen/);
    expect(await screen.findByRole('heading', { name: 'Subcategorieën', level: 2 })).toBeTruthy();
    expect(screen.getByText('Hoofdcategorie · 1 subcategorie')).toBeTruthy();
    const sub = screen.getByRole('button', { name: /^Energie/ });
    expect(sub.textContent).toContain('12 transacties');
    fireEvent.click(sub);
    expect(await heading('Energie')).toBeTruthy();
    expect(screen.getByText('Subcategorie van Wonen')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?categorie=10');
    // A subcategory has no subcategories of its own.
    expect(screen.queryByRole('heading', { name: 'Subcategorieën' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Naar Wonen' }));
    expect(await heading('Wonen')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?categorie=1');
    back();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen'));
    expect(await screen.findByRole('searchbox')).toBeTruthy();
  });

  it('shows the three latest transactions as plain rows, with one link to all of them in Transacties', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    const block = within((await screen.findByRole('heading', { name: 'Recente transacties' })).closest('section')!);
    expect(block.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['TotalEnergiesdi 17 nov · Persoonlijk−€ 62,10', 'Shelldo 12 nov · Gedeeld−€ 40,00', 'Q8di 3 nov · Persoonlijk−€ 15,00']);
    expect(block.queryAllByRole('button')).toHaveLength(0);
    expect(api.transactions).toHaveBeenCalledWith({ scope: 'alles', category: '4', limit: 3 }, expect.anything());
    expect(block.getByRole('link', { name: 'Alle transacties' }).getAttribute('href')).toBe('/transacties?categorie=4');
    // A category without transactions leaves the block out.
    back();
    await detail(/^Overig/);
    await waitFor(() => expect(api.transactions).toHaveBeenCalledWith({ scope: 'alles', category: '6', limit: 3 }, expect.anything()));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Transacties laden' })).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Recente transacties' })).toBeNull();
  });

  it('links an income category and a subcategory to the filter Transacties reads for them', async () => {
    const api = stubDetail({ transactions: (q) => ({ items: [tx(110, '2026-11-16', 1, 1850, 'CM Ziekenfonds')], next: null, total: q.category ? 1 : 0 }) });
    renderAt('/categorieen');
    await expand('Wonen');
    await detail(/^Energie/);
    expect((await screen.findByRole('link', { name: 'Alle transacties' })).getAttribute('href')).toBe('/transacties?categorie=10');
    expect(api.transactions).toHaveBeenCalledWith({ scope: 'alles', category: '10', limit: 3 }, expect.anything());
    back();
    kind('Inkomsten');
    await detail(/^Loon/);
    // An income row is `income-<id>` for the API and `inkomen-<id>` in the URL (a bare id is an expense or saving row).
    expect((await screen.findByRole('link', { name: 'Alle transacties' })).getAttribute('href')).toBe('/transacties?categorie=inkomen-7');
    expect(api.transactions).toHaveBeenCalledWith({ scope: 'alles', category: 'income-7', limit: 3 }, expect.anything());
    expect(screen.getByText('+€ 18,50')).toBeTruthy();
  });

  it('goes back to the list as it was: the opened top, the segment and the row in focus', async () => {
    stubDetail();
    renderAt('/categorieen');
    await expand('Wonen');
    await detail(/^Boodschappen/);
    await heading('Boodschappen');
    back();
    expect((await screen.findByRole('button', { name: 'Subcategorieën van Wonen' })).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('location').textContent).toBe('/categorieen');
    await waitFor(() => expect(document.activeElement?.getAttribute('data-key')).toBe('cat-2'));

    kind('Inkomsten');
    await detail(/^Loon/);
    await heading('Loon');
    back();
    expect(await screen.findByRole('radio', { name: 'Inkomsten', checked: true })).toBeTruthy();
  });

  it('shows the list for an unknown or an archived id and leaves it out of the URL, so a restore does not open it', async () => {
    stubDetail();
    const { unmount } = renderAt('/categorieen?categorie=99');
    expect(await screen.findByRole('searchbox')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen'));
    unmount();

    stubDetail({ categories: TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c)) });
    renderAt('/categorieen?categorie=6');
    expect(await screen.findByRole('searchbox')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Overig', level: 1 })).toBeNull();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen'));
  });

  it('is the ⋯ menu of the list from the detail, and an archived category falls back to the list', async () => {
    const api = stubDetail();
    renderAt('/categorieen');
    await detail(/^Overig/);
    fireEvent.click(await screen.findByRole('button', { name: 'Acties voor Overig' }));
    const menu = within(await screen.findByRole('dialog', { name: 'Acties voor Overig' }));
    api.categories.mockImplementation(async () => structuredClone(TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c))));
    fireEvent.click(menu.getByRole('button', { name: /^Archiveren/ }));
    await waitFor(() => expect(api.updateCategory).toHaveBeenCalledWith(6, { archived: true }));
    await waitFor(() => expect(toast()).toBe('Overig gearchiveerd Ongedaan maken'));
    expect(await screen.findByRole('radio', { name: 'Gearchiveerd 1' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/categorieen'));

    // Restored, it comes back in the list: the detail does not open by itself.
    api.categories.mockImplementation(async () => structuredClone(TREE));
    fireEvent.click(screen.getByRole('radio', { name: 'Gearchiveerd 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terugzetten: Overig' }));
    await waitFor(() => expect(toast()).toBe('Overig teruggezet'));
    expect(await screen.findByRole('searchbox')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Overig', level: 1 })).toBeNull();
  });

  it('keeps the rules and the budget on screen when the figures fail, and retries only those', async () => {
    const api = stubDetail();
    api.reportMonths.mockRejectedValueOnce(new ApiError(500, 'internal', 'Er ging iets mis op de server (500). Probeer het opnieuw.'));
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Er ging iets mis op de server (500). Probeer het opnieuw.');
    expect(screen.getByText('Tegenpartij bevat ‘TotalEnergies’')).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Budgetten aanpassen in Planning instellen' })).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button', { name: 'Opnieuw proberen' }));
    await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 0', Gemiddeld: '€ 50', Transacties: '26' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.reportMonths).toHaveBeenCalledTimes(2);
  });

  it('shows no figures and no transactions for a viewer without accounts, and asks the server for none', async () => {
    const api = stubDetail({ accounts: [] });
    renderAt('/categorieen');
    await detail(/^Vervoer/);
    await screen.findByRole('heading', { name: 'Regels · 1' });
    expect(tiles()).toEqual({});
    expect(screen.queryByRole('heading', { name: 'Recente transacties' })).toBeNull();
    expect(api.reportMonths).not.toHaveBeenCalled();
    expect(api.transactions.mock.calls.filter(([q]) => q?.category)).toHaveLength(0);
  });

  describe('on the desktop', () => {
    it('is the side panel: the first main category at the start or the one of the link, a row swaps it, Bewerken and × go there and back', async () => {
      desktop();
      stubDetail();
      renderAt('/categorieen?categorie=4');
      await waitFor(() => expect(shown()).toBe('Vervoer'));
      expect(list().getByRole('button', { name: /^Vervoer/ }).getAttribute('aria-pressed')).toBe('true');
      // The list and the tabs stay; no back control in the panel.
      expect(screen.getByRole('tablist')).toBeTruthy();
      expect(panel().queryByRole('button', { name: 'Categorieën' })).toBeNull();
      await waitFor(() => expect(tiles()['Transacties']).toBe('26'));

      fireEvent.click(list().getByRole('button', { name: /^Boodschappen/ }));
      await waitFor(() => expect(shown()).toBe('Boodschappen'));
      expect(screen.getByTestId('location').textContent).toBe('/categorieen?categorie=2');
      expect(list().getByRole('button', { name: /^Boodschappen/ }).getAttribute('aria-pressed')).toBe('true');
      expect(list().getByRole('button', { name: /^Vervoer/ }).getAttribute('aria-pressed')).toBe('false');

      fireEvent.click(panel().getByRole('button', { name: 'Bewerken' }));
      await panel().findByRole('textbox', { name: 'Naam' });
      fireEvent.click(panel().getByRole('button', { name: 'Sluiten' }));
      await waitFor(() => expect(panel().queryByRole('textbox', { name: 'Naam' })).toBeNull());
      expect(shown()).toBe('Boodschappen');

      // The ⋯ of the panel is the same menu as the list's, a dialog over the panel.
      fireEvent.click(panel().getByRole('button', { name: 'Acties voor Boodschappen' }));
      await screen.findByRole('dialog', { name: 'Acties voor Boodschappen' });
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(shown()).toBe('Boodschappen');
    });

    it('numbers a rule as the Regels tab does, opens it in the panel and comes back to the detail after saving', async () => {
      desktop();
      const api = stubDetail();
      renderAt('/categorieen?categorie=4');
      await waitFor(() => expect(shown()).toBe('Vervoer'));
      const item = (await panel().findByText('Tegenpartij bevat ‘TotalEnergies’')).closest('li')!;
      expect(item.querySelector('.ct-prio')?.textContent).toBe('3');
      fireEvent.click(within(item).getByRole('button'));
      await panel().findByRole('textbox', { name: 'Tegenpartij' });
      fireEvent.click(panel().getByRole('button', { name: 'Opslaan' }));
      await waitFor(() => expect(api.updateRule).toHaveBeenCalledWith(5, expect.objectContaining({ categoryId: 4 })));
      await waitFor(() => expect(panel().queryByRole('textbox', { name: 'Tegenpartij' })).toBeNull());
      expect(shown()).toBe('Vervoer');

      // The same rule has the same number on the Regels tab.
      fireEvent.click(screen.getByRole('tab', { name: /^Regels/ }));
      const rows = (await screen.findAllByRole('listitem')).filter((li) => li.classList.contains('ct-rule'));
      expect(rows.find((li) => li.textContent?.includes('TotalEnergies'))?.querySelector('.ct-prio')?.textContent).toBe('3');
    });

    it('shows the detail of the first main category with its figures and rules at the start', async () => {
      desktop();
      stubDetail();
      renderAt('/categorieen');
      await waitFor(() => expect(shown()).toBe('Wonen'));
      await waitFor(() => expect(tiles()).toEqual({ 'Deze maand': '€ 423', Gemiddeld: '€ 70', Transacties: '12' }));
      expect(panel().getByRole('heading', { name: 'Subcategorieën', level: 3 })).toBeTruthy();
      fireEvent.click(panel().getByRole('button', { name: /^Energie/ }));
      await waitFor(() => expect(shown()).toBe('Energie'));
      expect(panel().getByRole('button', { name: 'Naar Wonen' })).toBeTruthy();
    });
  });
});

describe('Categorieën en regels · Regels', () => {
  it('lists the rules in server order with conditions, category, owner and the read-only lock', async () => {
    stub();
    renderAt('/categorieen?tab=regels');
    const items = (await screen.findAllByRole('listitem')).filter((li) => li.classList.contains('ct-rule'));
    expect(items.map((li) => li.querySelector('.ct-prio')?.textContent)).toEqual(['1', '2', '3', '4']);
    const first = within(items[0]);
    expect(first.getByText('Tegenpartij bevat ‘Colruyt’')).toBeTruthy();
    expect(items[0].querySelector('.ct-rule-more')?.textContent).toBe(', en bedrag tussen € 20 en € 200');
    expect(first.getByText('Gedeelde rekening')).toBeTruthy();
    expect(within(items[2]).getByText('Jij')).toBeTruthy();
    expect(within(items[1]).getByText('Alleen lezen')).toBeTruthy();
    expect(within(items[1]).queryByRole('button', { name: /zetten$/ })).toBeNull();
    // Moving skips the read-only rule: the first editable can't go up, the last can't go down.
    expect((screen.getByRole('button', { name: 'Regel 1 hoger zetten' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Regel 3 hoger zetten' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Regel 4 lager zetten' }) as HTMLButtonElement).disabled).toBe(true);
    // No "Past op N transacties" per row: that would cost a preview per rule.
    expect(screen.queryByText(/^Past op/)).toBeNull();
  });

  it('moves a rule past a read-only one, announces it and keeps the focus on it', async () => {
    const api = stub();
    renderAt('/categorieen?tab=regels');
    const down = await screen.findByRole('button', { name: 'Regel 1 lager zetten' });
    down.focus();
    fireEvent.click(down);
    await waitFor(() => expect(api.reorderRules).toHaveBeenCalledWith([5, 3, 9]));
    await waitFor(() => expect(live()).toBe('Regel ‘Colruyt’ staat nu op positie 3 van 4.'));
    const items = screen.getAllByRole('listitem').filter((li) => li.classList.contains('ct-rule'));
    expect(items.map((li) => li.querySelector('.ct-rule-cond')?.textContent)).toEqual(['Tegenpartij bevat ‘TotalEnergies’', 'Mededeling bevat ‘bijdrage’', 'Tegenpartij bevat ‘Colruyt’', 'Mededeling past op /netflix|spotify/']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Regel 3 lager zetten');

    // To the bottom: the down button is disabled there, so the focus goes to its up button.
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(api.reorderRules).toHaveBeenLastCalledWith([5, 9, 3]));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Regel 4 hoger zetten'));
  });

  it('loads the list again when the server says it changed meanwhile', async () => {
    const api = stub();
    api.reorderRules.mockRejectedValueOnce(new ApiError(400, 'invalid', 'De lijst met regels is veranderd. Laad ze opnieuw.'));
    renderAt('/categorieen?tab=regels');
    fireEvent.click(await screen.findByRole('button', { name: 'Regel 3 hoger zetten' }));
    await waitFor(() => expect(toast()).toBe('De lijst met regels is veranderd. Laad ze opnieuw.'));
    await waitFor(() => expect(api.rules).toHaveBeenCalledTimes(2));
  });

  it('shows a rule of a read-only account without controls', async () => {
    stub();
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor(/^Prioriteit 2:/);
    expect(screen.getByRole('dialog', { name: 'Regel bekijken' })).toBeTruthy();
    expect(dialog.getByText('Huishoudpot · prioriteit 2')).toBeTruthy();
    expect(dialog.getByText('Alleen lezen')).toBeTruthy();
    expect(dialog.getByText('Partner beheert Huishoudpot en gaf je Lezen. Je ziet deze regel, maar wijzigen kan alleen met Bewerken.')).toBeTruthy();
    expect(dialog.getByText('2 van 4')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Opslaan' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    // Closing a sheet is asynchronous: the exit plays first.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the empty state', async () => {
    stub({ rules: [] });
    renderAt('/categorieen?tab=regels');
    expect(await screen.findByText('Nog geen regels')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Regels' })).toBeTruthy();
  });
});

describe('Categorieën en regels · rule editor', () => {
  it('asks for a condition and a category before anything is sent', async () => {
    const api = stub();
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor('Regel toevoegen');
    expect(dialog.getByText('Vul minstens één voorwaarde in.', { selector: '.ct-preview span' })).toBeTruthy();
    expect(dialog.queryByRole('combobox', { name: 'Prioriteit' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    expect(await dialog.findByText('Vul minstens één voorwaarde in.', { selector: '.form-error' })).toBeTruthy();
    expect(dialog.getByText('Kies een categorie.')).toBeTruthy();
    expect(dialog.getByRole('combobox', { name: 'Categorie' }).getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole('textbox', { name: 'Tegenpartij' })));
    expect(api.createRule).not.toHaveBeenCalled();
    expect(api.previewRule).not.toHaveBeenCalled();
  });

  it('creates a rule with the exact input, applies it and toasts the result', async () => {
    const api = stub({ preview: { matches: 9, changes: 2, skipped: { ...NO_SKIPS, manual: 1 } } });
    api.applyRule.mockResolvedValue({ updated: 2, skipped: { ...NO_SKIPS, manual: 1 } });
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor('Regel toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Tegenpartij' }), { target: { value: ' Delhaize ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'is gelijk aan' }));
    expect(dialog.getByRole('button', { name: 'is gelijk aan' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Bedrag van' }), { target: { value: '19,99' } });
    fireEvent.click(dialog.getByRole('combobox', { name: 'Categorie' }));
    let list = within(screen.getByRole('listbox'));
    expect(list.getByRole('group', { name: 'Uitgaven' })).toBeTruthy();
    expect(list.getByRole('group', { name: 'Inkomsten' })).toBeTruthy();
    expect(list.getByRole('option', { name: 'Wonen › Energie' })).toBeTruthy();
    fireEvent.click(list.getByRole('option', { name: 'Boodschappen' }));
    fireEvent.click(dialog.getByRole('combobox', { name: 'Geldt voor' }));
    list = within(screen.getByRole('listbox'));
    expect(list.getAllByRole('option').map((o) => [o.textContent, o.getAttribute('aria-disabled') === 'true'])).toEqual([
      ['Al je persoonlijke rekeningen', false],
      ['Zichtrekening', false],
      ['Gedeelde rekening · met Partner', false],
      ['Huishoudpot · met Partner (alleen lezen)', true],
    ]);
    fireEvent.click(list.getByRole('option', { name: 'Gedeelde rekening · met Partner' }));
    expect(dialog.getByText('Geldt voor Gedeelde rekening. Leden met Bewerken, zoals Partner, zien en wijzigen deze regel ook.')).toBeTruthy();
    expect(await dialog.findByText('Past op 9 transacties · 2 krijgen een andere categorie · 1 overgeslagen: 1 zelf gekozen')).toBeTruthy();
    fireEvent.click(dialog.getByRole('checkbox', { name: /Ook toepassen op bestaande transacties/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt · 2 bijgewerkt · 1 overgeslagen: 1 zelf gekozen'));
    expect(api.createRule).toHaveBeenCalledWith({
      counterparty: 'Delhaize',
      counterpartyExact: true,
      counterpartyIban: null,
      communication: null,
      communicationRegex: false,
      amountMin: 1999,
      amountMax: null,
      categoryId: 2,
      accountId: 4,
    });
    expect(api.applyRule).toHaveBeenCalledWith(30);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('edits a rule: nulls clear conditions, the owner stays, a new place reorders', async () => {
    const api = stub();
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor(/^Prioriteit 1:/);
    expect(dialog.getByText('Gedeelde rekening · prioriteit 1')).toBeTruthy();
    expect((dialog.getByRole('combobox', { name: 'Geldt voor' }) as HTMLButtonElement).disabled).toBe(true);
    expect((dialog.getByRole('textbox', { name: 'Bedrag van' }) as HTMLInputElement).value).toBe('20');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Bedrag van' }), { target: { value: '' } });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Bedrag tot' }), { target: { value: '' } });
    fireEvent.click(dialog.getByRole('combobox', { name: 'Prioriteit' }));
    // The places of the editable rules, in the list's numbers.
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['1 · hoogste', '3', '4 · laagste']);
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: '3' }));
    await waitFor(() => expect(api.previewRule).toHaveBeenCalledWith(expect.objectContaining({ ruleId: 3, accountId: 4, amountMin: null }), expect.anything()));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel opgeslagen'));
    expect(api.updateRule).toHaveBeenCalledWith(3, { counterparty: 'Colruyt', counterpartyExact: false, counterpartyIban: null, communication: null, communicationRegex: false, amountMin: null, amountMax: null, categoryId: 2 });
    expect(api.reorderRules).toHaveBeenCalledWith([5, 3, 9]);
    expect(api.applyRule).not.toHaveBeenCalled();
  });

  it('deletes a rule and selects the next one in the desktop panel', async () => {
    desktop();
    const api = stub();
    renderAt('/categorieen?tab=regels');
    await waitFor(() => expect(panel().getByText('Regel 1')).toBeTruthy());
    expect(panel().getByText('Verwijder je een regel, dan houden transacties de categorie die ze ervan kregen.')).toBeTruthy();
    fireEvent.click(panel().getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(toast()).toBe('Regel verwijderd'));
    expect(api.deleteRule).toHaveBeenCalledWith(3);
    // The read-only rule is next: shown read-only.
    await waitFor(() => expect(panel().getByText('Alleen lezen')).toBeTruthy());
    expect(screen.getAllByRole('listitem').filter((li) => li.classList.contains('ct-rule'))).toHaveLength(3);
  });

  it('sends one request for a double press on Opslaan', async () => {
    const api = stub();
    let finish: (r: Rule) => void = () => {};
    api.createRule.mockImplementation(() => new Promise((res) => (finish = res)));
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor('Regel toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Tegenpartij' }), { target: { value: 'Delhaize' } });
    choose(dialog.getByRole('combobox', { name: 'Categorie' }), 'Boodschappen');
    const save = dialog.getByRole('button', { name: 'Opslaan' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(true));
    expect(api.createRule).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ...LIST[2], id: 30 }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt'));
  });

  it('prefills "Maak regel" from a suggestion, applies it on save and refreshes the suggestions', async () => {
    desktop();
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    // The info panel by default on this tab.
    await waitFor(() => expect(panel().getByText('Zo kiest Saldo een categorie')).toBeTruthy());
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    fireEvent.click(card.getByRole('button', { name: 'Maak regel' }));
    await waitFor(() => expect(panel().getByText('Regel uit suggestie')).toBeTruthy());
    expect((panel().getByRole('textbox', { name: 'Tegenpartij' }) as HTMLInputElement).value).toBe('Bakkerij De Graankorrel');
    // Focus moves into the panel when opened on request.
    expect(document.activeElement).toBe(panel().getByRole('textbox', { name: 'Tegenpartij' }));
    expect(panel().getByRole('button', { name: 'is gelijk aan' }).getAttribute('aria-pressed')).toBe('true');
    expect(panel().getByRole('button', { name: 'bevat' }).getAttribute('aria-pressed')).toBe('false');
    expect(panel().getByRole('combobox', { name: 'Categorie' }).textContent).toBe('Boodschappen');
    expect((panel().getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!.className).toContain('is-on');
    fireEvent.click(panel().getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt · 3 bijgewerkt'));
    expect(api.createRule).toHaveBeenCalledWith(expect.objectContaining({ counterparty: 'Bakkerij De Graankorrel', counterpartyExact: true, categoryId: 2, accountId: null }));
    await waitFor(() => expect(api.suggestions).toHaveBeenCalledTimes(2));
    expect(await panel().findByText('Zo kiest Saldo een categorie')).toBeTruthy();
  });
});

// Archived categories (0.9.2-10b): not offered as a target or a place, and the rules that point at one are paused, not lost.
describe('Categorieën en regels · gearchiveerde categorieën in keuzelijsten en regels', () => {
  // Vervoer (the category of rule 5) and Overig are archived, and Loon (the category of the read-only rule 8).
  const ARCH = TREE.map((c) => ([4, 6, 7].includes(c.id) ? { ...c, archived: true } : c));
  const ruleDialog = (order: number) => sheetFor(new RegExp('^Prioriteit ' + order + ':'));

  it('marks the rules of an archived category as gepauzeerd, in the list and in the editor, and keeps the current category as an option', async () => {
    stub({ categories: ARCH });
    renderAt('/categorieen?tab=regels');
    const items = (await screen.findAllByRole('listitem')).filter((li) => li.classList.contains('ct-rule'));
    // Rule 8 (Loon) and rule 5 (Vervoer) are paused; the Colruyt and Netflix rules are not.
    expect(items.map((li) => within(li).queryByText('gepauzeerd') !== null)).toEqual([false, true, true, false]);

    const dialog = await ruleDialog(3);
    expect(dialog.getByText('gepauzeerd')).toBeTruthy();
    const field = dialog.getByRole('combobox', { name: 'Categorie' });
    expect(field.textContent).toBe('Vervoer (gearchiveerd)');
    expect(dialog.getByText(/‘Vervoer’ is gearchiveerd, dus de regel is gepauzeerd/)).toBeTruthy();
    fireEvent.click(field);
    // The rule's own archived category stays; Overig and Loon, also archived, are not offered.
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Kies een categorie',
      'Wonen',
      'Wonen › Energie',
      'Boodschappen',
      'Vrije tijd',
      'Vervoer (gearchiveerd)',
      'Abonnementen',
      'Terugbetaling',
      'Gespaard',
    ]);
  });

  it('marks a read-only rule of an archived category too', async () => {
    stub({ categories: ARCH });
    renderAt('/categorieen?tab=regels');
    const dialog = await ruleDialog(2);
    expect(screen.getByRole('dialog', { name: 'Regel bekijken' })).toBeTruthy();
    expect(dialog.getByText('gepauzeerd')).toBeTruthy();
    expect(dialog.getByText('Alleen lezen')).toBeTruthy();
  });

  it('saves the conditions of a paused rule without naming its category, and previews without it', async () => {
    const api = stub({ categories: ARCH });
    renderAt('/categorieen?tab=regels');
    const dialog = await ruleDialog(3);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Tegenpartij' }), { target: { value: 'TotalEnergies NV' } });
    // The server refuses a request that names an archived category: the preview is a rule without a category, so it says to choose one.
    expect(await dialog.findByText('Past op 14 transacties · kies een categorie')).toBeTruthy();
    expect(api.previewRule.mock.calls.at(-1)![0]).toMatchObject({ ruleId: 5, counterparty: 'TotalEnergies NV' });
    expect(api.previewRule.mock.calls.at(-1)![0]).not.toHaveProperty('categoryId');
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel opgeslagen'));
    expect(api.updateRule).toHaveBeenCalledTimes(1);
    expect(api.updateRule.mock.calls[0][0]).toBe(5);
    expect(api.updateRule.mock.calls[0][1]).toMatchObject({ counterparty: 'TotalEnergies NV' });
    expect(api.updateRule.mock.calls[0][1]).not.toHaveProperty('categoryId');
    expect(api.applyRule).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal to apply a paused rule as the form error, before anything is saved', async () => {
    const api = stub({ categories: ARCH });
    renderAt('/categorieen?tab=regels');
    const dialog = await ruleDialog(3);
    fireEvent.click(dialog.getByRole('checkbox', { name: /Ook toepassen op bestaande transacties/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('Die categorie is gearchiveerd. Zet haar terug om de regel toe te passen.');
    expect(api.updateRule).not.toHaveBeenCalled();
    expect(api.applyRule).not.toHaveBeenCalled();
    // Unticking takes the message away, and the rule saves.
    fireEvent.click(dialog.getByRole('checkbox', { name: /Ook toepassen op bestaande transacties/ }));
    expect(dialog.queryByRole('alert')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel opgeslagen'));
  });

  it('shows the 400 of a category that was archived while the editor was open as the form error', async () => {
    const api = stub();
    api.updateRule.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Die categorie is gearchiveerd.'));
    renderAt('/categorieen?tab=regels');
    const dialog = await ruleDialog(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('Die categorie is gearchiveerd.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('lifts the pause in the editor when another category is chosen, and then names it', async () => {
    const api = stub({ categories: ARCH });
    renderAt('/categorieen?tab=regels');
    const dialog = await ruleDialog(3);
    choose(dialog.getByRole('combobox', { name: 'Categorie' }), 'Boodschappen');
    expect(dialog.queryByText('gepauzeerd')).toBeNull();
    expect(dialog.queryByText(/is gearchiveerd, dus de regel is gepauzeerd/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Regel opgeslagen'));
    expect(api.updateRule).toHaveBeenCalledWith(5, expect.objectContaining({ categoryId: 2 }));
  });
});

describe('Categorieën en regels · preview', () => {
  it('writes the mockup’s preview lines from the server’s answer', () => {
    const p = (matches: number, changes: number, skipped = NO_SKIPS) => ({ matches, changes, skipped });
    expect(previewText(p(0, 0), true)).toBe('Past nog op geen enkele transactie. Nieuwe transacties die passen, krijgen deze categorie.');
    expect(previewText(p(1, 0), false)).toBe('Past op 1 transactie · kies een categorie');
    expect(previewText(p(14, 0), true)).toBe('Past op 14 transacties · ze hebben deze categorie al');
    expect(previewText(p(14, 1), true)).toBe('Past op 14 transacties · 1 krijgt een andere categorie');
    expect(previewText(p(14, 3), true)).toBe('Past op 14 transacties · 3 krijgen een andere categorie');
    // Rows that stay are named, never "they have this category already".
    expect(previewText(p(4, 0, { ...NO_SKIPS, manual: 2, import: 1 }), true)).toBe('Past op 4 transacties · 3 overgeslagen: 2 zelf gekozen, 1 uit een import');
  });

  it('keeps a masked IBAN out of a PATCH unless it was changed', () => {
    const r = { ...LIST[0], counterpartyIban: 'BE90 •••• •••• 0453' };
    const d = draftOf(r);
    expect(inputOf(d, r)).toMatchObject({ ibanHidden: true });
    expect('counterpartyIban' in inputOf(d, r).input).toBe(false);
    expect(inputOf({ ...d, iban: '' }, r).input.counterpartyIban).toBeNull();
    expect(inputOf({ ...d, iban: 'BE71096123456769' }, r).input.counterpartyIban).toBe('BE71096123456769');
  });

  it('leaves the category out of the body of a paused rule', () => {
    const r = LIST[2];
    expect(inputOf(draftOf(r), r).input.categoryId).toBe(4);
    expect('categoryId' in inputOf(draftOf(r), r, true).input).toBe(false);
  });

  it('previews a rule with a masked IBAN by its id, without the IBAN', async () => {
    const api = stub({ rules: LIST.map((r) => (r.id === 5 ? { ...r, counterpartyIban: 'BE90 •••• •••• 0453' } : r)) });
    renderAt('/categorieen?tab=regels&regel=5');
    const dialog = within(await screen.findByRole('dialog', { name: 'Regel bewerken' }));
    expect(await dialog.findByText('Past op 14 transacties · 3 krijgen een andere categorie')).toBeTruthy();
    const body = api.previewRule.mock.calls[0][0];
    expect(body).toMatchObject({ ruleId: 5, counterparty: 'TotalEnergies' });
    expect(body).not.toHaveProperty('counterpartyIban');
    expect(dialog.queryByText(/Typ het IBAN opnieuw/)).toBeNull();
  });

  it('debounces the preview, aborts the stale one and shows a bad pattern inline', async () => {
    const api = stub();
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor('Regel toevoegen');
    const comm = dialog.getByRole('textbox', { name: 'Mededeling' });
    fireEvent.click(dialog.getByRole('switch', { name: 'Reguliere expressie' }));
    expect(dialog.getByRole('switch', { name: 'Reguliere expressie' }).getAttribute('aria-checked')).toBe('true');
    api.previewRule.mockImplementation(async (b) => {
      if (b.communication === 'net(') throw new ApiError(400, 'invalid', 'Deze reguliere expressie klopt niet.');
      return { matches: 3, changes: 3, skipped: NO_SKIPS };
    });
    for (const v of ['n', 'ne', 'net', 'net(']) fireEvent.change(comm, { target: { value: v } });
    expect(await dialog.findByText('Deze reguliere expressie klopt niet.', { selector: '.form-error' })).toBeTruthy();
    expect(api.previewRule).toHaveBeenCalledTimes(1);
    expect(comm.getAttribute('aria-invalid')).toBe('true');
    expect(comm.getAttribute('aria-describedby')).toBe('ct-p-comm-err');
    expect(dialog.getByRole('status').textContent).toBe('Deze reguliere expressie klopt niet.');

    fireEvent.change(comm, { target: { value: 'netflix' } });
    expect(await dialog.findByText('Past op 3 transacties · kies een categorie')).toBeTruthy();
    expect(comm.getAttribute('aria-invalid')).toBeNull();
    expect(api.previewRule).toHaveBeenLastCalledWith(expect.objectContaining({ communication: 'netflix', communicationRegex: true, accountId: null }), expect.anything());
  });

  it('shows a small retry when the preview cannot load', async () => {
    const api = stub();
    api.previewRule.mockRejectedValueOnce(new ApiError(0, 'network', 'Saldo is niet bereikbaar.'));
    renderAt('/categorieen?tab=regels');
    const dialog = await sheetFor('Regel toevoegen');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Tegenpartij' }), { target: { value: 'Delhaize' } });
    expect(await dialog.findByText('Het voorbeeld laden lukt niet.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Opnieuw' }));
    expect(await dialog.findByText('Past op 14 transacties · kies een categorie')).toBeTruthy();
  });
});

describe('Categorieën en regels · Suggesties', () => {
  it('shows the level on each card: Maak regel only for high certainty, Alleen bevestigen for low', async () => {
    stub();
    renderAt('/categorieen?tab=suggesties');
    const card = (name: string) => within((screen.getByText(name, { selector: '.ct-sugg-name' })).closest('article')!);
    await screen.findByText('Bakkerij De Graankorrel');
    expect(card('Bakkerij De Graankorrel').getByText('11 keer gezien · 2 transacties wachten')).toBeTruthy();
    expect(card('Bakkerij De Graankorrel').getByText('Hoge zekerheid · 92 %')).toBeTruthy();
    expect(card('Bakkerij De Graankorrel').getByRole('button', { name: 'Maak regel' })).toBeTruthy();
    expect(card('Bakkerij De Graankorrel').queryByText(/Alleen bevestigen/)).toBeNull();
    expect(card("Frituur 't Pleintje").getByText('7 keer gezien · 1 transactie wacht')).toBeTruthy();
    expect(card("Frituur 't Pleintje").getByText('Lage zekerheid · 64 %')).toBeTruthy();
    expect(card('Apotheek Van Damme').getByText('Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.')).toBeTruthy();
    expect(card('Apotheek Van Damme').queryByRole('button', { name: 'Maak regel' })).toBeNull();
    expect(card('Apotheek Van Damme').getByRole('button', { name: 'Bevestigen' })).toBeTruthy();
    // Bevestigen no longer promises a rule: the box does (1.4.1).
    const intro = screen.getByText(/Bevestigen categoriseert de transacties die nu wachten/).textContent;
    expect(intro).toMatch(/Ook een regel maken/);
    expect(intro).toMatch(/nieuwe transacties op je persoonlijke rekeningen/);
    expect(intro).toMatch(/‘Maak regel’/);
    expect(intro).not.toMatch(/maakt een regel/);
  });

  // 1.4.1: the rule is a choice, per card, unticked by default.
  const card = async (name: string) => within((await screen.findByText(name, { selector: '.ct-sugg-name' })).closest('article')!);
  const ruleBox = (c: Awaited<ReturnType<typeof card>>, name: string) => c.getByRole('checkbox', { name: 'Ook een regel maken voor ' + name }) as HTMLInputElement;

  it('offers "Ook een regel maken voor …" on every card, unticked, above the buttons', async () => {
    stub({ suggestions: [...SUGG, AI] });
    renderAt('/categorieen?tab=suggesties');
    for (const name of ['Bakkerij De Graankorrel', "Frituur 't Pleintje", 'Apotheek Van Damme', 'Nieuwe Winkel']) {
      const c = await card(name);
      const box = ruleBox(c, name);
      expect(box.checked).toBe(false);
      const actions = c.getByRole('button', { name: 'Bevestigen' }).closest('.ct-sugg-actions')!;
      expect(!!(box.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    }
  });

  it('ticks one card only', async () => {
    stub();
    renderAt('/categorieen?tab=suggesties');
    const a = await card('Bakkerij De Graankorrel');
    const b = await card("Frituur 't Pleintje");
    fireEvent.click(ruleBox(a, 'Bakkerij De Graankorrel'));
    expect(ruleBox(a, 'Bakkerij De Graankorrel').checked).toBe(true);
    expect(ruleBox(b, "Frituur 't Pleintje").checked).toBe(false);
    expect(ruleBox(await card('Apotheek Van Damme'), 'Apotheek Van Damme').checked).toBe(false);
    fireEvent.click(ruleBox(a, 'Bakkerij De Graankorrel'));
    expect(ruleBox(a, 'Bakkerij De Graankorrel').checked).toBe(false);
  });

  it('confirms without a rule when the box stays unticked: createRule false, "N transacties naar …", no link to a rule', async () => {
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    fireEvent.click((await card('Bakkerij De Graankorrel')).getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(toast()).toBe('2 transacties naar Boodschappen'));
    expect(api.confirmSuggestion).toHaveBeenCalledWith('bakkerij de graankorrel', 2, false);
    expect(screen.queryByRole('link', { name: 'Regel openen' })).toBeNull();
    expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull();
    expect(screen.getByRole('tab', { name: /^Suggesties/ }).textContent).toBe('Suggesties2');
    // No rule was made: the Regels are not read again.
    expect(api.rules).toHaveBeenCalledTimes(1);
  });

  it('is unticked again for the next suggestion after a confirm', async () => {
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    fireEvent.click(ruleBox(await card('Bakkerij De Graankorrel'), 'Bakkerij De Graankorrel'));
    fireEvent.click((await card('Bakkerij De Graankorrel')).getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(api.confirmSuggestion).toHaveBeenCalledWith('bakkerij de graankorrel', 2, true));
    await waitFor(() => expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull());
    const next = await card("Frituur 't Pleintje");
    expect(ruleBox(next, "Frituur 't Pleintje").checked).toBe(false);
    fireEvent.click(next.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(api.confirmSuggestion).toHaveBeenLastCalledWith("frituur 't pleintje", 3, false));
  });

  // A stale list (another device, or a confirm without a rule that already categorised the rows): the server's message once, then the list is read again.
  it('shows the server message once on a 404 and reads the list again', async () => {
    desktop(); // the Shell shows up to 3 toasts on desktop, 1 on a phone: only here can "once" fail
    const api = stub();
    api.confirmSuggestion.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Deze suggestie bestaat niet meer.'));
    renderAt('/categorieen?tab=suggesties');
    const a = await card('Bakkerij De Graankorrel');
    api.suggestions.mockImplementation(async () => structuredClone(SUGG.slice(1)));
    fireEvent.click(a.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(toast()).toBe('Deze suggestie bestaat niet meer.'));
    await waitFor(() => expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull());
    expect(api.suggestions).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: /^Suggesties/ }).textContent).toBe('Suggesties2');
    expect((await card("Frituur 't Pleintje")).getByRole('button', { name: 'Bevestigen' })).toBeTruthy();
  });

  it('forgets a tick when the list is read again', async () => {
    const api = stub();
    api.confirmSuggestion.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Deze suggestie bestaat niet meer.'));
    renderAt('/categorieen?tab=suggesties');
    const a = await card('Bakkerij De Graankorrel');
    fireEvent.click(ruleBox(a, 'Bakkerij De Graankorrel'));
    fireEvent.click(ruleBox(await card("Frituur 't Pleintje"), "Frituur 't Pleintje"));
    fireEvent.click(a.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(api.suggestions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(ruleBox(a, 'Bakkerij De Graankorrel').checked).toBe(false));
    expect(ruleBox(await card("Frituur 't Pleintje"), "Frituur 't Pleintje").checked).toBe(false);
  });

  it('confirms and dismisses, removing the card and refreshing the lists and counts', async () => {
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    const shell = api.transactions.mock.calls.length;
    api.rules.mockImplementation(async () => structuredClone([...LIST, NEW_RULE]));
    fireEvent.click(card.getByRole('checkbox', { name: 'Ook een regel maken voor Bakkerij De Graankorrel' }));
    fireEvent.click(card.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(toast()).toBe('Regel gemaakt: Bakkerij De Graankorrel wordt Boodschappen · 2 transacties gecategoriseerd Regel openen'));
    expect(screen.getByRole('link', { name: 'Regel openen' }).getAttribute('href')).toBe('/categorieen?tab=regels&regel=12');
    expect(api.confirmSuggestion).toHaveBeenCalledWith('bakkerij de graankorrel', 2, true);
    expect(screen.queryByText('Bakkerij De Graankorrel')).toBeNull();
    expect(screen.getByRole('tab', { name: /^Suggesties/ }).textContent).toBe('Suggesties2');
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Regels/ }).textContent).toBe('Regels5'));
    await waitFor(() => expect(api.transactions.mock.calls.length).toBeGreaterThan(shell));
    expect(api.categories).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Bevestigen'));

    fireEvent.click(within(screen.getByText("Frituur 't Pleintje").closest('article')!).getByRole('button', { name: 'Negeren' }));
    await waitFor(() => expect(toast()).toBe('Genegeerd'));
    expect(api.dismissSuggestion).toHaveBeenCalledWith("frituur 't pleintje", 3);
    expect(screen.queryByText("Frituur 't Pleintje")).toBeNull();
  });

  it('says so when the viewer already has a rule for that counterparty with another category', async () => {
    const api = stub();
    api.confirmSuggestion.mockResolvedValueOnce({ updated: 2, rule: { id: 5, created: false, conflict: true } });
    renderAt('/categorieen?tab=suggesties');
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    fireEvent.click(card.getByRole('checkbox', { name: 'Ook een regel maken voor Bakkerij De Graankorrel' }));
    fireEvent.click(card.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(toast()).toBe('Er is al een regel voor Bakkerij De Graankorrel met een andere categorie. Die blijft staan · 2 transacties gecategoriseerd Regel openen'));
    expect(screen.getByRole('link', { name: 'Regel openen' }).getAttribute('href')).toBe('/categorieen?tab=regels&regel=5');
  });

  // The toast link is a plain route change while this page is open: Suggesties becomes Regels, the rule opens.
  it.each([
    ['phone', false],
    ['wide screen', true],
  ])('opens the rule from the toast link on the Regels tab (%s)', async (_, wide) => {
    if (wide) desktop();
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    api.rules.mockImplementation(async () => structuredClone([...LIST, NEW_RULE]));
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    fireEvent.click(card.getByRole('checkbox', { name: 'Ook een regel maken voor Bakkerij De Graankorrel' }));
    fireEvent.click(card.getByRole('button', { name: 'Bevestigen' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Regel openen' }));
    expect(screen.getByTestId('location').textContent).toBe('/categorieen?tab=regels&regel=12');
    expect(screen.getByRole('tab', { name: /^Regels/ }).getAttribute('aria-selected')).toBe('true');
    const ed = wide ? panel() : within(await screen.findByRole('dialog', { name: 'Regel bewerken' }));
    await waitFor(() => expect((ed.getByRole('textbox', { name: 'Tegenpartij' }) as HTMLInputElement).value).toBe('Bakkerij De Graankorrel'));
  });

  // home-ai (1.4): one key can come once per direction; each card is its own (React key, busy state).
  it.each([
    ['the Suggesties tab', '/categorieen?tab=suggesties', 'article', 'Bevestigen'],
    ['the strip', '/categorieen', 'li', 'Bevestig voorstel voor '],
  ])('keeps two AI items of one key apart on %s', async (_, path, box, verb) => {
    const errors = vi.spyOn(console, 'error');
    const both: Suggestion[] = [
      { counterpartyKey: 'winkel proef', counterparty: 'Winkel Proef', categoryId: 2, confidence: 0, level: 'low', seen: 0, open: 2, source: 'ai', direction: 'out' },
      { counterpartyKey: 'winkel proef', counterparty: 'WINKEL PROEF', categoryId: 3, confidence: 0, level: 'low', seen: 0, open: 1, source: 'ai', direction: 'in' },
    ];
    const api = stub({ suggestions: both });
    api.confirmSuggestion.mockImplementation(() => new Promise(() => {}));
    renderAt(path);
    const card = async (name: string) => within((await screen.findByText(name, { exact: true })).closest(box)!);
    const out = await card('Winkel Proef');
    const inn = await card('WINKEL PROEF');
    fireEvent.click(out.getByRole('button', { name: verb === 'Bevestigen' ? 'Bevestigen' : verb + 'Winkel Proef' }));
    const busy = (c: typeof out, name: string) => c.getByRole('button', { name }).getAttribute('aria-busy');
    await waitFor(() => expect(busy(out, verb === 'Bevestigen' ? 'Bevestigen' : verb + 'Winkel Proef')).toBe('true'));
    expect(busy(inn, verb === 'Bevestigen' ? 'Bevestigen' : verb + 'WINKEL PROEF')).toBeNull();
    expect(api.confirmSuggestion).toHaveBeenCalledWith('winkel proef', 2, false);
    expect(errors.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  // home-ai (1.4): an add-on answer has no history behind it, so no percentage, meter or rule: confirm or dismiss only.
  it('shows an AI item as "Voorstel van AI" without a percentage, meter or Maak regel, and keeps confirm and dismiss', async () => {
    const api = stub({ suggestions: [AI, { ...AI, counterpartyKey: 'tweede winkel', counterparty: 'Tweede Winkel', categoryId: 3, open: 1, direction: 'in' }] });
    renderAt('/categorieen?tab=suggesties');
    const article = (await screen.findByText('Nieuwe Winkel', { selector: '.ct-sugg-name' })).closest('article')!;
    const card = within(article);
    expect(card.getByText('Voorstel van AI')).toBeTruthy();
    expect(card.queryByText('Voorstel', { exact: true })).toBeNull();
    expect(card.getByText('Nieuwe tegenpartij · 2 transacties wachten')).toBeTruthy();
    expect(within(screen.getByText('Tweede Winkel').closest('article')!).getByText('Nieuwe tegenpartij · 1 transactie wacht')).toBeTruthy();
    expect(card.getByText('Boodschappen')).toBeTruthy();
    expect(article.textContent).not.toMatch(/%|zekerheid|keer gezien/i);
    expect(article.querySelector('.ct-meter')).toBeNull();
    expect(card.queryByRole('button', { name: 'Maak regel' })).toBeNull();
    expect(card.getByText('Alleen bevestigen: Saldo past dit niet toe zonder jouw bevestiging.')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Negeren' })).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Bevestigen' }));
    await waitFor(() => expect(api.confirmSuggestion).toHaveBeenCalledWith('nieuwe winkel', 2, false));
  });

  // The card's data-key holds a tab (suggestionId), so the focus lookup must find it.
  it('moves the focus to the next AI card after a decision', async () => {
    stub({ suggestions: [AI, { ...AI, counterpartyKey: 'tweede winkel', counterparty: 'Tweede Winkel', direction: 'in' }] });
    renderAt('/categorieen?tab=suggesties');
    const articleOf = async (name: string) => (await screen.findByText(name, { selector: '.ct-sugg-name' })).closest('article')!;
    fireEvent.click(within(await articleOf('Nieuwe Winkel')).getByRole('button', { name: 'Negeren' }));
    await waitFor(() => expect(document.activeElement).toBe(within(document.querySelector('article')!).getByRole('button', { name: 'Bevestigen' })));
    expect(document.querySelector('article .ct-sugg-name')?.textContent).toBe('Tweede Winkel');
  });

  it('shows the frequency card as before next to an AI item', async () => {
    stub({ suggestions: [AI, SUGG[0]] });
    renderAt('/categorieen?tab=suggesties');
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    expect(card.getByText('Voorstel')).toBeTruthy();
    expect(card.queryByText('Voorstel van AI')).toBeNull();
    expect(card.getByText('11 keer gezien · 2 transacties wachten')).toBeTruthy();
    expect(card.getByText('Hoge zekerheid · 92 %')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Maak regel' })).toBeTruthy();
  });

  // 1.4.3: an AI answer is listed beside a frequency suggestion of another category. Both are about the same waiting rows.
  describe('two cards for one counterparty', () => {
    const freq = SUGG[0]; // Bakkerij De Graankorrel, 2 rows wait
    const same: Suggestion = { ...AI, counterpartyKey: freq.counterpartyKey, counterparty: freq.counterparty, categoryId: 3, open: 2 };
    const cards = () => Array.from(document.querySelectorAll('article'));
    const openCards = async (suggestions: Suggestion[]) => {
      const api = stub({ suggestions });
      renderAt('/categorieen?tab=suggesties');
      await screen.findAllByText(freq.counterparty, { selector: '.ct-sugg-name' });
      return api;
    };

    it('does not call the counterparty new on the AI card', async () => {
      await openCards([freq, same]);
      expect(within(cards()[0]).getByText('11 keer gezien · 2 transacties wachten')).toBeTruthy();
      expect(within(cards()[1]).getByText('2 transacties wachten')).toBeTruthy();
    });

    it.each([
      ['the frequency card', 0],
      ['the AI card', 1],
    ])('confirming %s takes the other one away when no row waits any more', async (_what, i) => {
      await openCards([freq, same, AI]);
      fireEvent.click(within(cards()[i]).getByRole('button', { name: 'Bevestigen' }));
      await waitFor(() => expect(cards()).toHaveLength(1));
      expect(within(cards()[0]).getByText(AI.counterparty)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(within(cards()[0]).getByRole('button', { name: 'Bevestigen' })));
    });

    it('keeps the frequency card for the rows of the other direction, with their count', async () => {
      const api = await openCards([{ ...freq, open: 3 }, same]);
      api.confirmSuggestion.mockResolvedValue({ updated: 2, rule: null });
      fireEvent.click(within(cards()[1]).getByRole('button', { name: 'Bevestigen' }));
      await waitFor(() => expect(cards()).toHaveLength(1));
      expect(within(cards()[0]).getByText('11 keer gezien · 1 transactie wacht')).toBeTruthy();
    });

    it('ignoring one keeps the other', async () => {
      await openCards([freq, same]);
      fireEvent.click(within(cards()[1]).getByRole('button', { name: 'Negeren' }));
      await waitFor(() => expect(cards()).toHaveLength(1));
      expect(within(cards()[0]).getByText('11 keer gezien · 2 transacties wachten')).toBeTruthy();
    });
  });

  it('shows the empty state, and the error with retry', async () => {
    const api = stub({ suggestions: [] });
    api.suggestions.mockRejectedValueOnce(new ApiError(500, 'internal', 'Er ging iets mis op de server (500). Probeer het opnieuw.'));
    renderAt('/categorieen?tab=suggesties');
    expect(await screen.findByText('Er ging iets mis op de server (500). Probeer het opnieuw.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await screen.findByText('Geen suggesties')).toBeTruthy();
  });
});

// Invented groups: one of high certainty (ticked by default) and one of low (not).
const BACKFILL: BackfillPreview = {
  groups: [
    {
      counterpartyKey: 'bakkerij de graankorrel',
      counterparty: 'Bakkerij De Graankorrel',
      category: { id: 2, name: 'Boodschappen', icon: null, colour: 'c2' },
      level: 'high',
      confidence: 92,
      rows: 4,
      examples: [
        { date: '2026-11-12', amount: -450 },
        { date: '2026-11-05', amount: -380 },
        { date: '2026-10-29', amount: -510 },
      ],
    },
    {
      counterpartyKey: 'apotheek van damme',
      counterparty: 'Apotheek Van Damme',
      category: { id: 6, name: 'Gezondheid', icon: null, colour: 'c4' },
      level: 'low',
      confidence: 57,
      rows: 2,
      examples: [{ date: '2026-11-03', amount: -1250 }],
    },
  ],
  rows: 6,
  left: 3,
  limit: 2000,
  groupLimit: 200,
};

describe('Categorieën en regels · Geschiedenis toepassen', () => {
  it('lists the groups, ticks the high ones, counts, and posts only the ticked groups', async () => {
    const api = stub();
    api.backfillPreview.mockResolvedValue(structuredClone(BACKFILL));
    api.applyBackfill.mockResolvedValue({ categorised: 4, groups: 1, stale: 1 });
    renderAt('/categorieen?tab=suggesties');
    fireEvent.click(await screen.findByRole('button', { name: 'Geschiedenis toepassen' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Geschiedenis toepassen' }));
    expect(await dialog.findByText(/Er wordt niets overschreven/)).toBeTruthy();
    const tick = (name: string) => dialog.getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement;
    expect(tick('Bakkerij De Graankorrel').checked).toBe(true);
    expect(tick('Apotheek Van Damme').checked).toBe(false);
    expect(dialog.getByText(/4 transacties · bv\. 12 nov −€ 4,50, 5 nov −€ 3,80, 29 okt −€ 5,10/)).toBeTruthy();
    expect(dialog.getByText('4 transacties krijgen een categorie, 5 blijven zonder.')).toBeTruthy();
    fireEvent.click(tick('Apotheek Van Damme'));
    expect(dialog.getByText('6 transacties krijgen een categorie, 3 blijven zonder.')).toBeTruthy();
    fireEvent.click(tick('Apotheek Van Damme'));
    fireEvent.click(dialog.getByRole('button', { name: 'Toepassen' }));
    await waitFor(() => expect(toast()).toBe('4 transacties gecategoriseerd · 1 groep was niet meer geldig'));
    expect(api.applyBackfill).toHaveBeenCalledWith([{ counterpartyKey: 'bakkerij de graankorrel', categoryId: 2 }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.suggestions).toHaveBeenCalledTimes(2));
  });
});

describe('Categorieën en regels · offline', () => {
  it('disables every write and says why', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const api = stub();
    renderAt('/categorieen?tab=suggesties');
    const card = within((await screen.findByText('Bakkerij De Graankorrel')).closest('article')!);
    expect((card.getByRole('button', { name: 'Bevestigen' }) as HTMLButtonElement).disabled).toBe(true);
    expect((card.getByRole('button', { name: 'Negeren' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Je bent offline. Wijzigen kan weer zodra je verbinding hebt.')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /^Regels/ }));
    expect((await screen.findByRole('button', { name: 'Regel 3 hoger zetten' }) as HTMLButtonElement).disabled).toBe(true);
    const dialog = await sheetFor(/^Prioriteit 1:/);
    expect(dialog.getByText('Je bent offline. Opslaan kan weer zodra je verbinding hebt.')).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement).disabled).toBe(true);
    expect((dialog.getByRole('button', { name: 'Verwijderen' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Sluiten' }));

    fireEvent.click(screen.getByRole('tab', { name: 'Categorieën' }));
    const cat = await editorFor(/^Vervoer/);
    expect((cat.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement).disabled).toBe(true);
    expect((cat.getByRole('button', { name: 'Verwijderen' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.updateCategory).not.toHaveBeenCalled();
    expect(api.confirmSuggestion).not.toHaveBeenCalled();
  });
});

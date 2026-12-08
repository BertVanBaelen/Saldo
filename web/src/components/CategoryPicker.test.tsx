import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TreeCategory } from '../lib/types';
import { CategoryPicker, type CategoryPickerProps } from './CategoryPicker';

const cat = (id: number, name: string, parentId: number | null = null, type: TreeCategory['type'] = 'expense', icon: string | null = null): TreeCategory => ({
  id,
  name,
  type,
  colour: type === 'income' ? 'soft' : 'c1',
  icon,
  parentId,
  count: 0,
  saving: false,
});
// Wonen (with Huur and Energie), Boodschappen, Overig and Café alone; income: Loon with Bonus, Terugbetaling alone.
const TREE = [
  cat(1, 'Wonen', null, 'expense', '🏠'),
  cat(11, 'Huur', 1, 'expense', '🔑'),
  cat(12, 'Energie', 1, 'expense', '⚡'),
  cat(2, 'Boodschappen'),
  cat(6, 'Overig'),
  cat(4, 'Café'),
  cat(7, 'Loon', null, 'income'),
  cat(13, 'Bonus', 7, 'income'),
  cat(8, 'Terugbetaling', null, 'income'),
];
const EXPENSE_TABS = ['🏠Wonen', '🏷️Boodschappen', '🏷️Overig', '🏷️Café'];
const INCOME_TABS = ['🏷️Loon', '🏷️Terugbetaling'];

function setup(over: Partial<CategoryPickerProps> = {}) {
  const onPick = vi.fn();
  const props: CategoryPickerProps = { tree: TREE, amount: -840, value: null, onPick, ...over };
  const ui = (p: CategoryPickerProps) => (
    <MemoryRouter>
      <CategoryPicker {...p} />
    </MemoryRouter>
  );
  const view = render(ui(props));
  return { onPick, rerender: (next: Partial<CategoryPickerProps>) => view.rerender(ui({ ...props, ...next })), view };
}

const tabs = () => screen.getAllByRole('tab');
const tabNames = () => tabs().map((t) => t.textContent);
const selected = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;
const tab = (name: string) => screen.getByRole('tab', { name });
const panel = () => screen.getByRole('tabpanel');
const tiles = () => within(panel()).getAllByRole('button').map((b) => b.textContent);
const tile = (name: string) => within(panel()).getByRole('button', { name });
const btn = (name: string) => screen.getByRole('button', { name });
const radio = (name: string) => screen.getByRole('radio', { name });
const search = () => screen.getByRole('searchbox', { name: 'Zoek een categorie' });
const type = (text: string) => fireEvent.change(search(), { target: { value: text } });
const chips = () => {
  const group = screen.queryByRole('group', { name: 'Voorgesteld en recent' });
  return group ? within(group).getAllByRole('button').map((b) => b.getAttribute('aria-label')) : [];
};
const chip = (name: string) => within(screen.getByRole('group', { name: 'Voorgesteld en recent' })).getByRole('button', { name });
const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
const touch = (el: Element, from: [number, number], to: [number, number], pointerType = 'touch') => {
  fireEvent.pointerDown(el, { pointerId: 1, pointerType, clientX: from[0], clientY: from[1] });
  fireEvent.pointerUp(el, { pointerId: 1, pointerType, clientX: to[0], clientY: to[1] });
};

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe('CategoryPicker · kind', () => {
  it('opens on the expense tabs for a negative amount and on the income tabs for a positive one', () => {
    setup({ amount: -840 });
    expect(tabNames()).toEqual(EXPENSE_TABS);
  });

  it('shows the income tabs for a positive amount', () => {
    setup({ amount: 1850 });
    expect(tabNames()).toEqual(INCOME_TABS);
    expect(radio('Inkomsten').getAttribute('aria-checked')).toBe('true');
  });

  it('reaches the other kind with the switch and back, on the first tab of each', () => {
    setup({ amount: -840 });
    expect(screen.getByRole('radiogroup', { name: 'Soort' })).toBeTruthy();
    fireEvent.click(radio('Inkomsten'));
    expect(tabNames()).toEqual(INCOME_TABS);
    expect(selected()).toBe('🏷️Loon');
    fireEvent.click(radio('Uitgaven'));
    expect(tabNames()).toEqual(EXPENSE_TABS);
    expect(selected()).toBe('🏠Wonen');
  });

  it('opens on the kind of a value of the other kind, whatever the sign of the amount', () => {
    setup({ amount: -840, value: 13 });
    expect(radio('Inkomsten').getAttribute('aria-checked')).toBe('true');
    expect(tabNames()).toEqual(INCOME_TABS);
    expect(selected()).toBe('🏷️Loon');
  });

  it('has no switch with `only`, where the tabs hold the accepted tops of both types, expense first', () => {
    setup({ only: (c) => c.id !== 4 });
    expect(screen.queryByRole('radiogroup', { name: 'Soort' })).toBeNull();
    expect(tabNames()).toEqual(['🏠Wonen', '🏷️Boodschappen', '🏷️Overig', '🏷️Loon', '🏷️Terugbetaling']);
  });

  it('has no switch in budget mode either', () => {
    setup({ mode: 'budget', only: (c) => c.parentId === null && c.type === 'expense' });
    expect(screen.queryByRole('radiogroup', { name: 'Soort' })).toBeNull();
  });

  it('says so when a kind has no categories', () => {
    setup({ tree: TREE.filter((c) => c.type === 'expense'), amount: 1850 });
    expect(screen.getByText('Nog geen inkomstencategorieën.')).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    fireEvent.click(radio('Uitgaven'));
    expect(tabNames()).toEqual(EXPENSE_TABS);
  });
});

describe('CategoryPicker · tabs', () => {
  it('has one tab per top, the first one selected', () => {
    setup();
    expect(screen.getByRole('tablist', { name: 'Hoofdcategorieën' })).toBeTruthy();
    expect(tabNames()).toEqual(EXPENSE_TABS);
    expect(selected()).toBe('🏠Wonen');
  });

  it('opens on the tab of the top of a subcategory value', () => {
    setup({ value: 12 });
    expect(selected()).toBe('🏠Wonen');
    expect(tiles()).toEqual(['🏠Geen subcategorie', '🔑Huur', '⚡Energie']);
  });

  it('opens on the tab of a value that is a top, and on `initial` without a value; the value wins over `initial`', () => {
    const a = setup({ value: 6 });
    expect(selected()).toBe('🏷️Overig');
    a.view.unmount();
    const b = setup({ initial: 4 });
    expect(selected()).toBe('🏷️Café');
    b.view.unmount();
    setup({ value: 2, initial: 4 });
    expect(selected()).toBe('🏷️Boodschappen');
  });

  it('does not move the tab when the value changes from outside', () => {
    const { rerender } = setup({ value: 12 });
    expect(selected()).toBe('🏠Wonen');
    rerender({ value: 2 });
    expect(selected()).toBe('🏠Wonen');
  });

  it('opens on the first top when the value is archived (it is not offered), and offers no archived tab', () => {
    const tree = TREE.map((c) => (c.id === 2 ? { ...c, archived: true } : c));
    setup({ tree, value: 2 });
    expect(tabNames()).toEqual(['🏠Wonen', '🏷️Overig', '🏷️Café']);
    expect(selected()).toBe('🏠Wonen');
    expect(document.querySelector('[aria-pressed="true"]')).toBeNull();
  });

  it('opens on the first top for the value of an archived top, and skips the subcategories of one', () => {
    const tree = TREE.map((c) => (c.id === 1 ? { ...c, archived: true } : c));
    setup({ tree, value: 12 });
    expect(tabNames()).toEqual(['🏷️Boodschappen', '🏷️Overig', '🏷️Café']);
    expect(selected()).toBe('🏷️Boodschappen');
  });

  it('makes only the selected tab a tab stop and gives only its tab the panel id in aria-controls', () => {
    setup({ value: 6 });
    const on = tab('Overig');
    expect(on.getAttribute('tabindex')).toBe('0');
    expect(on.getAttribute('aria-controls')).toBe(panel().id);
    for (const t of tabs().filter((x) => x !== on)) {
      expect(t.getAttribute('tabindex')).toBe('-1');
      expect(t.hasAttribute('aria-controls')).toBe(false);
    }
  });

  it('steps one tab per arrow in the vertical layout, for all four arrows, and wraps', () => {
    setup({ orientation: 'vertical' });
    act(() => tabs()[0].focus());
    for (const [key, want] of [
      ['ArrowDown', '🏷️Boodschappen'],
      ['ArrowRight', '🏷️Overig'],
      ['ArrowUp', '🏷️Boodschappen'],
      ['ArrowLeft', '🏠Wonen'],
      ['ArrowLeft', '🏷️Café'], // wraps to the last
      ['ArrowRight', '🏠Wonen'], // and to the first
      ['ArrowUp', '🏷️Café'],
      ['ArrowDown', '🏠Wonen'],
    ]) {
      press(key);
      expect(selected(), key).toBe(want);
    }
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('vertical');
  });

  it('steps with Left and Right in the horizontal layout, ignores Up and Down, and jumps with Home and End', () => {
    setup();
    act(() => tabs()[0].focus());
    press('ArrowRight');
    expect(selected()).toBe('🏷️Boodschappen');
    press('ArrowDown');
    press('ArrowUp');
    expect(selected()).toBe('🏷️Boodschappen');
    press('ArrowLeft');
    expect(selected()).toBe('🏠Wonen');
    press('End');
    expect(selected()).toBe('🏷️Café');
    press('Home');
    expect(selected()).toBe('🏠Wonen');
  });

  it('wraps around with the "Vorige" and "Volgende hoofdcategorie" buttons', () => {
    setup();
    fireEvent.click(btn('Vorige hoofdcategorie'));
    expect(selected()).toBe('🏷️Café');
    fireEvent.click(btn('Volgende hoofdcategorie'));
    expect(selected()).toBe('🏠Wonen');
    fireEvent.click(btn('Volgende hoofdcategorie'));
    expect(selected()).toBe('🏷️Boodschappen');
  });

  it('keeps focus on "Volgende" after a press and says the new main category in its status', () => {
    setup();
    const next = btn('Volgende hoofdcategorie');
    act(() => next.focus());
    const head = document.querySelector('.cat-pick-title') as HTMLElement;
    expect(head.getAttribute('role')).toBe('status');
    expect(head.textContent).toBe('Wonen2 subcategorieën');
    fireEvent.click(next);
    expect(document.activeElement).toBe(next);
    expect(btn('Volgende hoofdcategorie')).toBe(next);
    expect(document.querySelector('.cat-pick-title')).toBe(head);
    expect(head.textContent).toBe('Boodschappengeen subcategorieën');
    // The header is not inside the tab panel.
    expect(panel().contains(next)).toBe(false);
  });

  it('has no arrow buttons and no swipe hint with a single top', () => {
    setup({ only: (c) => c.id === 2 });
    expect(screen.queryByRole('button', { name: 'Volgende hoofdcategorie' })).toBeNull();
    expect(screen.queryByText(/Veeg opzij/)).toBeNull();
  });

  it('hints at the swipe with the next and the previous top in the horizontal layout only', () => {
    const { view } = setup();
    expect(screen.getByText('Veeg opzij voor Boodschappen of Café')).toBeTruthy();
    view.unmount();
    setup({ orientation: 'vertical' });
    expect(screen.queryByText(/Veeg opzij/)).toBeNull();
  });

  it('scrolls the selected tab into view whenever it changes', () => {
    const spy = vi.fn();
    (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = spy;
    setup({ value: 6 });
    expect(spy.mock.contexts.at(-1)).toBe(tab('Overig'));
    expect(spy).toHaveBeenLastCalledWith({ inline: 'nearest', block: 'nearest' });
    fireEvent.click(btn('Volgende hoofdcategorie'));
    expect(spy.mock.contexts.at(-1)).toBe(tab('Café'));
  });
});

describe('CategoryPicker · tiles', () => {
  it('lists "Geen subcategorie" first, then each subcategory, for a top with subcategories', () => {
    const { onPick } = setup();
    expect(tiles()).toEqual(['🏠Geen subcategorie', '🔑Huur', '⚡Energie']);
    expect(tile('Wonen, geen subcategorie').getAttribute('data-key')).toBe('pick-1');
    expect(tile('Huur').getAttribute('data-key')).toBe('pick-11');
    fireEvent.click(tile('Wonen, geen subcategorie'));
    expect(onPick).toHaveBeenLastCalledWith(1);
    fireEvent.click(tile('Energie'));
    expect(onPick).toHaveBeenLastCalledWith(12);
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it('shows one tile, the top itself, for a top without subcategories', () => {
    const { onPick } = setup({ value: 2 });
    expect(tiles()).toEqual(['🏷️Boodschappen']);
    fireEvent.click(tile('Boodschappen'));
    expect(onPick).toHaveBeenCalledWith(2);
  });

  it('marks the current tile with aria-pressed and a check, and no other', () => {
    const { rerender } = setup({ value: 12 });
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('true');
    expect(tile('Energie').querySelector('svg')).toBeTruthy();
    expect(tile('Huur').getAttribute('aria-pressed')).toBe('false');
    expect(tile('Huur').querySelector('svg')).toBeNull();
    expect(tile('Wonen, geen subcategorie').getAttribute('aria-pressed')).toBe('false');
    rerender({ value: 1 });
    expect(tile('Wonen, geen subcategorie').getAttribute('aria-pressed')).toBe('true');
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('false');
  });

  it('shows a tile as disabled when picking is off, but a pick still calls onPick and browsing works', () => {
    const { onPick } = setup({ disabled: true });
    expect(tile('Huur').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledWith(11);
    fireEvent.click(tab('Boodschappen'));
    expect(selected()).toBe('🏷️Boodschappen');
    expect(tile('Boodschappen').getAttribute('aria-disabled')).toBe('true');
  });

  it('marks the tapped tile while a save runs (aria-busy) and gives the old choice back when it fails', () => {
    const { rerender } = setup({ value: 2 });
    fireEvent.click(tab('Wonen'));
    fireEvent.click(tile('Energie'));
    rerender({ value: 2, busy: true, disabled: true });
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('true');
    expect(tile('Energie').getAttribute('aria-busy')).toBe('true');
    expect(tile('Energie').getAttribute('aria-disabled')).toBe('true');
    expect(tile('Huur').getAttribute('aria-busy')).toBeNull();
    expect(document.querySelector('.cat-pick-grid')?.getAttribute('aria-busy')).toBe('true');
    // Saved: the value is the new category.
    rerender({ value: 12, busy: false, disabled: false });
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('true');
    expect(tile('Energie').getAttribute('aria-busy')).toBeNull();
    // Failed: the old category is current again.
    rerender({ value: 2, busy: true });
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('true');
    rerender({ value: 2, busy: false });
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('false');
  });

  it('offers what `only` accepts, subcategories included', () => {
    const saved = TREE.map((c) => (c.id === 2 ? { ...c, saving: true } : c));
    setup({ tree: saved, only: (c) => c.type === 'expense' && !c.saving && c.id !== 12 });
    expect(tabNames()).toEqual(['🏠Wonen', '🏷️Overig', '🏷️Café']);
    expect(tiles()).toEqual(['🏠Geen subcategorie', '🔑Huur']);
  });

  it('shows a note when nothing is accepted', () => {
    setup({ only: (c) => c.saving });
    expect(screen.getByText('Geen passende categorieën.')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('puts data-autofocus on the current tile, else on the selected tab (never both)', () => {
    const { view } = setup({ value: 12 });
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
    expect(tile('Energie').hasAttribute('data-autofocus')).toBe(true);
    view.unmount();
    setup();
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
    expect(tab('Wonen').hasAttribute('data-autofocus')).toBe(true);
  });

  it('moves focus to that element when asked to (autoFocus): the current tile, else the selected tab', () => {
    const { view } = setup({ value: 12, autoFocus: true });
    expect(document.activeElement).toBe(tile('Energie'));
    view.unmount();
    setup({ amount: 100, autoFocus: true });
    expect(document.activeElement).toBe(tab('Loon'));
  });

  it('takes no focus without autoFocus', () => {
    setup({ value: 12 });
    expect(document.activeElement).toBe(document.body);
  });
});

describe('CategoryPicker · search', () => {
  it('finds a category by its own name, case and accents folded, and picks it', () => {
    const { onPick } = setup();
    type('cafe');
    const results = within(screen.getByRole('group', { name: 'Zoekresultaten' }));
    expect(results.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Resultaten' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('1 categorie gevonden');
    fireEvent.click(results.getByRole('button', { name: /^Café/ }));
    expect(onPick).toHaveBeenCalledWith(4);
  });

  it('says "in Wonen" under a subcategory and "Hoofdcategorie" under a top, with its number of subcategories', () => {
    const { onPick } = setup();
    type('huur');
    const row = within(screen.getByRole('group', { name: 'Zoekresultaten' })).getByRole('button');
    expect(row.textContent).toBe('🔑Huurin Wonen');
    fireEvent.click(row);
    expect(onPick).toHaveBeenCalledWith(11);
    type('won');
    const top = within(screen.getByRole('group', { name: 'Zoekresultaten' })).getByRole('button');
    expect(top.textContent).toBe('🏠WonenHoofdcategorie · 2 subcategorieën');
    fireEvent.click(top);
    expect(onPick).toHaveBeenLastCalledWith(1); // a top picks the top itself
  });

  it('marks the current category in the results', () => {
    setup({ value: 12 });
    type('energ');
    const row = within(screen.getByRole('group', { name: 'Zoekresultaten' })).getByRole('button');
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(row.querySelector('svg')).toBeTruthy();
  });

  it('replaces the chips and the tabs while it has text, and brings them back when cleared', () => {
    setup({ suggestions: [2] });
    expect(chips()).toEqual(['Boodschappen']);
    type('o');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Voorgesteld en recent' })).toBeNull();
    fireEvent.click(btn('Zoekopdracht wissen'));
    expect((search() as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(search());
    expect(tabNames()).toEqual(EXPENSE_TABS);
    expect(chips()).toEqual(['Boodschappen']);
    expect(screen.queryByRole('button', { name: 'Zoekopdracht wissen' })).toBeNull();
  });

  it('says so, with a link to Categorieën en regels, when nothing is found', () => {
    setup();
    type('zzz');
    expect(screen.getByText(/Geen categorie gevonden\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Categorieën en regels' }).getAttribute('href')).toBe('/categorieen');
    expect(screen.getByRole('status').textContent).toBe('0 categorieën gevonden');
    expect(screen.queryByRole('group', { name: 'Zoekresultaten' })).toBeNull();
  });

  it('treats a blank query as no query', () => {
    setup();
    type('   ');
    expect(screen.getByRole('tab', { name: 'Wonen' })).toBeTruthy();
  });

  it('keeps the kind switch while searching, and searches the kind in view', () => {
    setup();
    type('loon');
    expect(screen.getByText(/Geen categorie gevonden\./)).toBeTruthy();
    fireEvent.click(radio('Inkomsten'));
    expect(within(screen.getByRole('group', { name: 'Zoekresultaten' })).getAllByRole('button')).toHaveLength(1);
  });

  it('searches both kinds with `only`, and no archived or refused category', () => {
    const tree = TREE.map((c) => (c.id === 4 ? { ...c, archived: true } : c));
    setup({ tree, only: (c) => c.id !== 11 });
    type('loon');
    expect(within(screen.getByRole('group', { name: 'Zoekresultaten' })).getAllByRole('button')).toHaveLength(1);
    type('cafe');
    expect(screen.getByText(/Geen categorie gevonden\./)).toBeTruthy();
    type('huur');
    expect(screen.getByText(/Geen categorie gevonden\./)).toBeTruthy();
  });

  it('has a placeholder and a label', () => {
    setup();
    expect(search().getAttribute('placeholder')).toBe('Zoek een categorie');
    expect(search().getAttribute('autocomplete')).toBe('off');
  });
});

describe('CategoryPicker · chips "Voorgesteld en recent"', () => {
  it('puts the suggestions before the recents, without duplicates, at most four, each with its full path', () => {
    const { onPick } = setup({ suggestions: [2, 12], recents: [12, 11, 6, 4] });
    expect(screen.getByRole('heading', { name: 'Voorgesteld en recent' })).toBeTruthy();
    expect(chips()).toEqual(['Boodschappen', 'Wonen › Energie', 'Wonen › Huur', 'Overig']);
    fireEvent.click(chip('Wonen › Energie'));
    expect(onPick).toHaveBeenCalledWith(12);
    // A chip shows the category's own name.
    expect(chip('Wonen › Energie').textContent).toBe('⚡Energie');
  });

  it('drops ids that are not in the tree, of the other kind, refused by `only`, or archived, without losing a slot to them', () => {
    const tree = TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c));
    setup({ tree, suggestions: [999, 7, 6, 2], recents: [11, 12, 4] });
    expect(chips()).toEqual(['Boodschappen', 'Wonen › Huur', 'Wonen › Energie', 'Café']);
  });

  it('applies `only` to the chips', () => {
    setup({ suggestions: [2, 11], only: (c) => c.id !== 2 });
    expect(chips()).toEqual(['Wonen › Huur']);
  });

  it('shows the chips of the kind in view', () => {
    setup({ suggestions: [7, 2] });
    expect(chips()).toEqual(['Boodschappen']);
    fireEvent.click(radio('Inkomsten'));
    expect(chips()).toEqual(['Loon']);
  });

  it('shows no heading and no chips when the list is empty, and none in budget mode', () => {
    const { view } = setup({ suggestions: [999], recents: [] });
    expect(screen.queryByRole('heading', { name: 'Voorgesteld en recent' })).toBeNull();
    view.unmount();
    setup({ mode: 'budget', suggestions: [1, 2], recents: [6], only: (c) => c.parentId === null });
    expect(screen.queryByRole('heading', { name: 'Voorgesteld en recent' })).toBeNull();
  });

  it('marks the current category and makes a chip disabled while picking is off', () => {
    const { onPick } = setup({ value: 2, suggestions: [2, 6], disabled: true });
    expect(chip('Boodschappen').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Overig').getAttribute('aria-pressed')).toBe('false');
    expect(chip('Overig').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(chip('Overig'));
    expect(onPick).toHaveBeenCalledWith(6);
  });
});

describe('CategoryPicker · swipe', () => {
  it('goes to the next top on a swipe to the left and to the previous one on a swipe to the right', () => {
    setup();
    touch(tile('Huur'), [200, 100], [120, 110]);
    expect(selected()).toBe('🏷️Boodschappen');
    touch(tile('Boodschappen'), [100, 100], [180, 100]);
    expect(selected()).toBe('🏠Wonen');
  });

  it('does nothing for a short swipe, a mostly vertical one, or a mouse', () => {
    setup();
    touch(tile('Huur'), [200, 100], [170, 100]);
    touch(tile('Huur'), [200, 100], [120, 160]);
    touch(tile('Huur'), [200, 100], [100, 100], 'mouse');
    expect(selected()).toBe('🏠Wonen');
  });

  it('works for a pen, and a cancelled gesture is forgotten', () => {
    setup();
    touch(tile('Huur'), [200, 100], [100, 100], 'pen');
    expect(selected()).toBe('🏷️Boodschappen');
    fireEvent.pointerDown(tile('Boodschappen'), { pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 100 });
    fireEvent.pointerCancel(tile('Boodschappen'), { pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(tile('Boodschappen'), { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    expect(selected()).toBe('🏷️Boodschappen');
  });

  it('swallows the one click that follows a swipe, and the next click picks again', () => {
    const { onPick } = setup();
    touch(tile('Huur'), [200, 100], [120, 100]);
    fireEvent.click(tile('Boodschappen'));
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(tile('Boodschappen'));
    expect(onPick).toHaveBeenCalledWith(2);
  });

  it('forgets the swallowed click at the next pointerdown', () => {
    const { onPick } = setup();
    touch(tile('Huur'), [200, 100], [120, 100]);
    fireEvent.pointerDown(tile('Boodschappen'), { pointerId: 1, pointerType: 'mouse', clientX: 10, clientY: 10 });
    fireEvent.click(tile('Boodschappen'));
    expect(onPick).toHaveBeenCalledWith(2);
  });
});

describe('CategoryPicker · budget mode', () => {
  const tops = (c: TreeCategory) => c.parentId === null && c.type === 'expense' && [1, 2].includes(c.id);
  const meta = (c: TreeCategory) => (c.id === 1 ? 'Vast € 730 per maand' : 'Gemiddeld € 40 per maand');

  it('shows only the tops that pass `only`, with their meta line, and no tabs, switch or chips', () => {
    const { onPick } = setup({ mode: 'budget', only: tops, meta, suggestions: [2], recents: [1] });
    const grid = within(screen.getByRole('group', { name: 'Hoofdcategorieën' }));
    expect(grid.getAllByRole('button').map((b) => b.textContent)).toEqual(['🏠WonenVast € 730 per maand', '🏷️BoodschappenGemiddeld € 40 per maand']);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Voorgesteld en recent' })).toBeNull();
    expect(document.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
    fireEvent.click(grid.getByRole('button', { name: /^Boodschappen/ }));
    expect(onPick).toHaveBeenCalledWith(2);
  });

  it('puts data-autofocus on the tile of `initial`, else on the first tile', () => {
    const { view } = setup({ mode: 'budget', only: tops, initial: 2 });
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Boodschappen/ }).hasAttribute('data-autofocus')).toBe(true);
    view.unmount();
    setup({ mode: 'budget', only: tops });
    expect(screen.getByRole('button', { name: /^Wonen/ }).hasAttribute('data-autofocus')).toBe(true);
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
  });

  it('puts data-autofocus on the first tile when `initial` is not among the tiles', () => {
    setup({ mode: 'budget', only: tops, initial: 6 });
    expect(screen.getByRole('button', { name: /^Wonen/ }).hasAttribute('data-autofocus')).toBe(true);
  });

  it('moves focus to that tile when asked to (autoFocus)', () => {
    setup({ mode: 'budget', only: tops, initial: 2, autoFocus: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Boodschappen/ }));
  });

  it('says so when no top is left', () => {
    setup({ mode: 'budget', only: () => false });
    expect(screen.getByText('Alle categorieën hebben een budget.')).toBeTruthy();
  });

  it('keeps the search, which finds tops only', () => {
    const { onPick } = setup({ mode: 'budget', only: tops, meta });
    type('boodsch');
    const row = within(screen.getByRole('group', { name: 'Zoekresultaten' })).getByRole('button');
    expect(row.textContent).toBe('🏷️BoodschappenHoofdcategorieGemiddeld € 40 per maand');
    fireEvent.click(row);
    expect(onPick).toHaveBeenCalledWith(2);
    type('huur');
    expect(screen.getByText(/Geen categorie gevonden\./)).toBeTruthy();
  });
});

describe('CategoryPicker · none', () => {
  it('shows "Geen categorie" only with `none`, and calls it', () => {
    const { view } = setup();
    expect(screen.queryByRole('button', { name: 'Geen categorie' })).toBeNull();
    view.unmount();
    const onNone = vi.fn();
    const { onPick } = setup({ none: { onPick: onNone } });
    fireEvent.click(btn('Geen categorie'));
    expect(onNone).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('CategoryPicker · loading, error and empty', () => {
  it('shows a skeleton while the tree loads', () => {
    setup({ tree: undefined });
    expect(screen.getByRole('status', { name: 'Categorieën laden' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the error with "Opnieuw proberen" that calls onRetry', () => {
    const onRetry = vi.fn();
    setup({ tree: undefined, error: 'Saldo is niet bereikbaar.', onRetry });
    expect(screen.getByRole('alert').textContent).toContain('Saldo is niet bereikbaar.');
    fireEvent.click(btn('Opnieuw proberen'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps showing the categories when a reload fails but data is there', () => {
    setup({ error: 'Saldo is niet bereikbaar.' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(tabs()).toHaveLength(4);
  });

  it('shows the empty state with a link to Categorieën', () => {
    setup({ tree: [] });
    expect(screen.getByText(/Nog geen categorieën/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Categorieën maken' }).getAttribute('href')).toBe('/categorieen');
  });

  it('names the browsing region by `label` or by `labelledBy`', () => {
    const { view } = setup({ label: 'Kies een categorie' });
    expect(screen.getByRole('group', { name: 'Kies een categorie' })).toBeTruthy();
    view.unmount();
    render(
      <MemoryRouter>
        <span id="lbl">Categorie van deel 2</span>
        <CategoryPicker tree={TREE} amount={-1} value={null} onPick={() => {}} labelledBy="lbl" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('group', { name: 'Categorie van deel 2' })).toBeTruthy();
  });
});

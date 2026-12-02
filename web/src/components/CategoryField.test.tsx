import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecents } from '../lib/recentCategories';
import type { TreeCategory } from '../lib/types';
import { CategoryField, type CategoryFieldProps } from './CategoryField';
import { Sheet } from './Sheet';

// The recents belong to the viewer (user 5) and live in localStorage.
vi.mock('../app/AppContext', () => ({ useApp: () => ({ me: { user: { id: 5 } } }) }));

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
const TREE = [
  cat(1, 'Wonen', null, 'expense', '🏠'),
  cat(11, 'Huur', 1, 'expense', '🔑'),
  cat(12, 'Energie', 1, 'expense', '⚡'),
  cat(2, 'Boodschappen'),
  cat(6, 'Overig'),
  cat(4, 'Café'),
  cat(7, 'Loon', null, 'income'),
];

// jsdom has no matchMedia: a phone sheet by default, and `desktop()` for the popover (it closes at once, no exit to wait for).
const desktop = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));

function setup(over: Partial<CategoryFieldProps> = {}) {
  const onPick = vi.fn();
  const props: CategoryFieldProps = { tree: TREE, amount: -840, value: null, onPick, ...over };
  const ui = (p: CategoryFieldProps) => (
    <MemoryRouter>
      <CategoryField {...p} />
    </MemoryRouter>
  );
  const view = render(ui(props));
  return { onPick, view, rerender: (next: Partial<CategoryFieldProps>) => view.rerender(ui({ ...props, ...next })) };
}

const field = () => screen.getByRole('button', { name: /^Categorie[^:]*: / });
const dialog = (name = 'Categorie kiezen') => screen.getByRole('dialog', { name });
const pills = () => screen.queryAllByRole('button', { name: /^(Voorstel|Meestal): / }).map((b) => b.getAttribute('aria-label'));
const tile = (name: string) => within(screen.getByRole('tabpanel')).getByRole('button', { name });
const chips = () => {
  const group = screen.queryByRole('group', { name: 'Voorgesteld en recent' });
  return group ? within(group).getAllByRole('button').map((b) => b.getAttribute('aria-label')) : [];
};
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CategoryField · the button', () => {
  it('shows the icon, the name, the parent and "Wijzig" for a subcategory', () => {
    setup({ value: 12, dataKey: 'cat' });
    expect(field().textContent).toBe('⚡EnergieWonenWijzig');
    expect(field().getAttribute('aria-label')).toBe('Categorie: Wonen › Energie');
    expect(field().getAttribute('aria-haspopup')).toBe('dialog');
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(field().getAttribute('data-key')).toBe('cat');
  });

  it('says "geen subcategorie" for a top that has some and "Hoofdcategorie" for one that has none', () => {
    const { rerender } = setup({ value: 1 });
    expect(field().textContent).toBe('🏠WonenWonen · geen subcategorieWijzig');
    rerender({ value: 2 });
    expect(field().textContent).toBe('🏷️BoodschappenHoofdcategorieWijzig');
  });

  it('says "Gearchiveerd · kies een andere" on the second line when the value is an archived category, for a top and for a sub', () => {
    const { rerender } = setup({ tree: TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c)), value: 6 });
    expect(field().textContent).toBe('🏷️OverigGearchiveerd · kies een andereWijzig');
    rerender({ tree: TREE.map((c) => (c.id === 12 ? { ...c, archived: true } : c)), value: 12 });
    expect(field().textContent).toBe('⚡EnergieGearchiveerd · kies een andereWijzig');
    expect(field().getAttribute('aria-label')).toBe('Categorie: Wonen › Energie');
  });

  it('shows `empty` and "Kies" without a category, and names the field by its label', () => {
    const { view } = setup();
    expect(field().textContent).toBe('Kies een categorieNog niet gecategoriseerdKies');
    expect(field().getAttribute('aria-label')).toBe('Categorie: Kies een categorie');
    view.unmount();
    setup({ empty: { title: 'Zonder categorie', sub: 'Telt in geen budget' }, label: 'Categorie van deel 2' });
    expect(field().textContent).toBe('Zonder categorieTelt in geen budgetKies');
    expect(field().getAttribute('aria-label')).toBe('Categorie van deel 2: Zonder categorie');
  });

  it('shows the skeleton, the error with a retry and the empty state instead of the button', () => {
    const onRetry = vi.fn();
    const { view } = setup({ tree: undefined });
    expect(screen.getByRole('status', { name: 'Categorieën laden' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    const err = setup({ tree: undefined, error: 'Saldo is niet bereikbaar.', onRetry });
    expect(screen.getByRole('alert').textContent).toContain('Saldo is niet bereikbaar.');
    fireEvent.click(screen.getByRole('button', { name: 'Opnieuw proberen' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    err.view.unmount();
    setup({ tree: [] });
    expect(screen.getByRole('link', { name: 'Categorieën maken' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('CategoryField · suggestion pills', () => {
  it('shows at most two, in order, with the full path and the head "Voorstel"', () => {
    setup({ suggestions: [12, 2, 6] });
    expect(pills()).toEqual(['Voorstel: Wonen › Energie', 'Voorstel: Boodschappen']);
    expect(screen.getByText('Voorstel:')).toBeTruthy();
    const energie = screen.getByRole('button', { name: 'Voorstel: Wonen › Energie' });
    expect(energie.textContent).toBe('⚡Energie'); // the pill shows the category's own name
  });

  it('drops the current category, so the next suggestion takes its place', () => {
    setup({ value: 12, suggestions: [12, 2, 6] });
    expect(pills()).toEqual(['Voorstel: Boodschappen', 'Voorstel: Overig']);
  });

  it('drops ids that are not in the tree, refused by `only` or archived, and takes its head from `suggestionLabel`', () => {
    const tree = TREE.map((c) => (c.id === 6 ? { ...c, archived: true } : c));
    setup({ tree, suggestions: [999, 2, 6, 11], only: (c) => c.id !== 2, suggestionLabel: 'Meestal' });
    expect(pills()).toEqual(['Meestal: Wonen › Huur']);
    expect(screen.getByText('Meestal:')).toBeTruthy();
  });

  it('shows none, and no head, without a usable suggestion', () => {
    setup({ suggestions: [999] });
    expect(pills()).toEqual([]);
    expect(screen.queryByText('Voorstel:')).toBeNull();
  });

  it('picks at once, remembers the pick, and leaves the drawer closed', () => {
    const { onPick } = setup({ suggestions: [12, 2] });
    fireEvent.click(screen.getByRole('button', { name: 'Voorstel: Boodschappen' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(2);
    expect(readRecents(5)).toEqual([2]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('still calls onPick while disabled, and remembers nothing', () => {
    const { onPick } = setup({ suggestions: [2], disabled: true });
    expect(screen.getByRole('button', { name: 'Voorstel: Boodschappen' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Voorstel: Boodschappen' }));
    expect(onPick).toHaveBeenCalledWith(2);
    expect(readRecents(5)).toEqual([]);
  });

  it('shows the suggestions as chips in the drawer too', () => {
    desktop();
    setup({ suggestions: [12] });
    fireEvent.click(field());
    expect(chips()).toEqual(['Wonen › Energie']);
  });
});

describe('CategoryField · the drawer', () => {
  beforeEach(() => desktop());

  it('opens on the button and closes on a second press', () => {
    setup({ title: 'Categorie van deel 2' });
    fireEvent.click(field());
    expect(dialog('Categorie van deel 2')).toBeTruthy();
    expect(field().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(field());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on a pick, calls onPick once and returns focus to the field', () => {
    const { onPick } = setup({ value: 2 });
    fireEvent.click(field());
    fireEvent.click(screen.getByRole('tab', { name: 'Wonen' }));
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(11);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('opens on the tab of the value, with the current tile focused', () => {
    setup({ value: 12 });
    fireEvent.click(field());
    expect(tile('Energie').getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(tile('Energie'));
  });

  it('still calls onPick while disabled, and stays open', () => {
    const { onPick } = setup({ disabled: true });
    fireEvent.click(field());
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledWith(11);
    expect(dialog()).toBeTruthy();
    expect(readRecents(5)).toEqual([]);
  });

  it('offers "Geen categorie" with `none`, calls it and closes', () => {
    const onNone = vi.fn();
    const { onPick } = setup({ value: 2, none: { onPick: onNone } });
    fireEvent.click(field());
    fireEvent.click(screen.getByRole('button', { name: 'Geen categorie' }));
    expect(onNone).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers only what `only` accepts, and no switch', () => {
    setup({ only: (c) => c.type === 'expense' && c.id !== 4 });
    fireEvent.click(field());
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['🏠Wonen', '🏷️Boodschappen', '🏷️Overig']);
    expect(screen.queryByRole('radiogroup', { name: 'Soort' })).toBeNull();
  });

  it('shows the tapped category on the field with aria-busy while a save runs, and the old one after a failure', () => {
    const { rerender } = setup({ value: 2, suggestions: [6] });
    fireEvent.click(screen.getByRole('button', { name: 'Voorstel: Overig' }));
    rerender({ busy: true });
    expect(field().getAttribute('aria-label')).toBe('Categorie: Overig');
    expect(field().getAttribute('aria-busy')).toBe('true');
    rerender({ busy: false });
    expect(field().getAttribute('aria-label')).toBe('Categorie: Boodschappen');
    expect(field().hasAttribute('aria-busy')).toBe(false);
  });

  it('shows a pick as a recent the next time, and the fifth pick pushes out the oldest', () => {
    setup();
    for (const [query, name] of [['huur', 'Huur'], ['energie', 'Energie'], ['boodsch', 'Boodschappen'], ['overig', 'Overig'], ['cafe', 'Café']]) {
      fireEvent.click(field());
      fireEvent.change(screen.getByRole('searchbox', { name: 'Zoek een categorie' }), { target: { value: query } });
      fireEvent.click(within(screen.getByRole('group', { name: 'Zoekresultaten' })).getByRole('button', { name: new RegExp('^' + name) }));
      expect(screen.queryByRole('dialog'), name).toBeNull();
    }
    expect(readRecents(5)).toEqual([4, 6, 2, 12]);
    fireEvent.click(field());
    expect(chips()).toEqual(['Café', 'Overig', 'Boodschappen', 'Wonen › Energie']);
  });
});

describe('CategoryField · defaultOpen', () => {
  it('starts closed and opens from an effect, on top of the sheet that holds it, with focus in the drawer', () => {
    const onOuterClose = vi.fn();
    render(
      <MemoryRouter>
        <Sheet onClose={onOuterClose} label="Terugkerende post">
          <CategoryField tree={TREE} amount={-1} value={null} onPick={() => {}} defaultOpen />
        </Sheet>
      </MemoryRouter>,
    );
    const drawer = dialog();
    expect(field().getAttribute('aria-expanded')).toBe('true');
    // The first thing in the drawer that takes focus: the selected tab (there is no value).
    expect(drawer.querySelector('[data-autofocus]')).toBe(screen.getByRole('tab', { name: 'Wonen' }));
    expect(document.activeElement).toBe(drawer.querySelector('[data-autofocus]'));

    vi.useFakeTimers();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(drawer.className).toContain('sheet--closing');
    expect(dialog('Terugkerende post').className).not.toContain('sheet--closing');
    tick(300);
    expect(screen.queryByRole('dialog', { name: 'Categorie kiezen' })).toBeNull();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it('opens on the current tile when there is a value', () => {
    render(
      <MemoryRouter>
        <Sheet onClose={() => {}} label="Terugkerende post">
          <CategoryField tree={TREE} amount={-1} value={12} onPick={() => {}} defaultOpen />
        </Sheet>
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(tile('Energie'));
  });

  it('closes only the popover on Escape on a desktop, with the item sheet staying open', () => {
    desktop();
    const onOuterClose = vi.fn();
    render(
      <MemoryRouter>
        <Sheet onClose={onOuterClose} label="Terugkerende post">
          <CategoryField tree={TREE} amount={-1} value={null} onPick={() => {}} defaultOpen />
        </Sheet>
      </MemoryRouter>,
    );
    const pop = dialog();
    expect(pop.parentElement).toBe(dialog('Terugkerende post'));
    expect(document.activeElement).toBe(pop.querySelector('[data-autofocus]'));
    vi.useFakeTimers();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    tick(1000);
    expect(screen.queryByRole('dialog', { name: 'Categorie kiezen' })).toBeNull();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(dialog('Terugkerende post').className).not.toContain('sheet--closing');
    expect(document.activeElement).toBe(field());
  });
});

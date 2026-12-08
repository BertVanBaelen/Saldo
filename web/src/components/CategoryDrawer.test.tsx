import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecents, rememberCategory } from '../lib/recentCategories';
import type { TreeCategory } from '../lib/types';
import { CategoryDrawer, type CategoryDrawerProps } from './CategoryDrawer';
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
  cat(7, 'Loon', null, 'income'),
];

/** jsdom has no matchMedia: the phone sheet by default. `media(true)` is a desktop; the returned function resizes while open. */
function media(desktop: boolean) {
  let matches = desktop;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
  return (next: boolean) => {
    matches = next;
    act(() => listeners.forEach((fn) => fn()));
  };
}

type Extra = Partial<Omit<CategoryDrawerProps, 'anchor' | 'open'>> & { startOpen?: boolean };

/** An anchor button that toggles the drawer, like the field does. `inSheet`: both inside a Sheet below it (an item sheet). */
function Harness({ startOpen = false, inSheet, onOuterClose, ...over }: Extra & { inSheet?: boolean; onOuterClose?: () => void }) {
  const [open, setOpen] = useState(startOpen);
  const anchor = useRef<HTMLButtonElement>(null);
  const drawer = (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen(!open)}>
        Anker
      </button>
      <button type="button">Ander</button>
      <CategoryDrawer
        tree={TREE}
        amount={-840}
        value={null}
        onPick={() => {}}
        {...over}
        open={open}
        onClose={() => {
          setOpen(false);
          over.onClose?.();
        }}
        anchor={anchor}
      />
    </>
  );
  return <MemoryRouter>{inSheet ? <Sheet onClose={onOuterClose ?? (() => {})} label="Buiten">{drawer}</Sheet> : drawer}</MemoryRouter>;
}

function setup(over: Extra & { inSheet?: boolean; onOuterClose?: () => void } = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const view = render(<Harness onPick={onPick} onClose={onClose} {...over} />);
  return { onPick, onClose, view };
}

const anchor = () => screen.getByRole('button', { name: 'Anker' });
const open = () => fireEvent.click(anchor());
const drawer = (name = 'Categorie kiezen') => screen.getByRole('dialog', { name });
const tab = (name: string) => screen.getByRole('tab', { name });
const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;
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
  vi.restoreAllMocks();
});

describe('CategoryDrawer · phone', () => {
  it('renders nothing while closed, then a Sheet with the title, a close button and the panel', () => {
    setup();
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    const sheet = drawer();
    expect(sheet.className).toContain('cat-drawer');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(within(sheet).getByRole('heading', { name: 'Categorie kiezen' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Sluiten' })).toBeTruthy();
    expect(within(sheet).getByRole('tablist', { name: 'Hoofdcategorieën' }).getAttribute('aria-orientation')).toBe('horizontal');
    expect(within(sheet).queryByText(/Pijltjes wisselen/)).toBeNull();
  });

  it('takes the title from its props', () => {
    setup({ title: 'Categorie van deel 2', startOpen: true });
    expect(drawer('Categorie van deel 2')).toBeTruthy();
  });

  it('puts focus on the current tile, else on the selected tab, never on the search box', () => {
    const { view } = setup({ value: 12, startOpen: true });
    expect(document.activeElement).toBe(tile('Energie'));
    view.unmount();
    setup({ startOpen: true });
    expect(document.activeElement).toBe(tab('Wonen'));
  });

  it('plays the exit on the close button, then calls onClose once, and returns focus to the anchor', () => {
    const { onClose } = setup();
    act(() => anchor().focus());
    open();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(drawer().className).toContain('sheet--closing');
    expect(onClose).not.toHaveBeenCalled();
    tick(300);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(anchor());
  });

  it('calls the owner\'s onPick, then closes with the exit, and remembers the pick', () => {
    const { onPick, onClose } = setup();
    act(() => anchor().focus());
    open();
    vi.useFakeTimers();
    fireEvent.click(tile('Energie'));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(12);
    expect(drawer().className).toContain('sheet--closing');
    tick(300);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readRecents(5)).toEqual([12]);
    expect(document.activeElement).toBe(anchor());
  });

  it('stays open while disabled: the owner still gets the pick and nothing is remembered', () => {
    const { onPick, onClose } = setup({ disabled: true, startOpen: true });
    vi.useFakeTimers();
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledWith(11);
    tick(1000);
    expect(onClose).not.toHaveBeenCalled();
    expect(drawer().className).not.toContain('sheet--closing');
    expect(readRecents(5)).toEqual([]);
  });

  it('closes after "Geen categorie" and calls it, not onPick', () => {
    const none = vi.fn();
    const { onPick, onClose } = setup({ none: { onPick: none }, startOpen: true });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Geen categorie' }));
    expect(none).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
    tick(300);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readRecents(5)).toEqual([]);
  });

  it('closes only the drawer on Escape and on the backdrop, not the sheet below it', () => {
    const onOuterClose = vi.fn();
    const { onClose } = setup({ inSheet: true, onOuterClose });
    open(); // opened after the sheet below, so it is the top one
    vi.useFakeTimers();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(drawer().className).toContain('sheet--closing');
    expect(drawer('Buiten').className).not.toContain('sheet--closing');
    tick(300);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Categorie kiezen' })).toBeNull();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(drawer('Buiten')).toBeTruthy();
  });

  it('lists the suggestions and the recents of the store as chips, and the `recents` prop overrides the store', () => {
    rememberCategory(5, 6);
    const { view } = setup({ suggestions: [2], startOpen: true });
    expect(chips()).toEqual(['Boodschappen', 'Overig']);
    view.unmount();
    setup({ suggestions: [2], recents: [12], startOpen: true });
    expect(chips()).toEqual(['Boodschappen', 'Wonen › Energie']);
  });

  it('shows a pick under "recent" the next time it opens (a new instance reads the store)', () => {
    const first = setup({ startOpen: true });
    vi.useFakeTimers();
    fireEvent.click(tile('Huur'));
    tick(300);
    vi.useRealTimers();
    first.view.unmount();
    setup({ startOpen: true });
    expect(chips()).toEqual(['Wonen › Huur']);
  });

  it('keeps the list in memory when the storage is blocked, so a second open still shows the pick', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const first = setup({ startOpen: true });
    vi.useFakeTimers();
    fireEvent.click(tile('Energie')); // the drawer opens on the Wonen tab
    tick(300);
    vi.useRealTimers();
    first.view.unmount();
    setup({ startOpen: true });
    expect(chips()[0]).toBe('Wonen › Energie'); // the session list is per module, so earlier tests may have left older picks behind it
  });

  it('is usable on its own: `open`, `onPick`, `suggestions`, `recents` and `title`, nothing else', () => {
    const onPick = vi.fn();
    const ref = { current: null };
    render(
      <MemoryRouter>
        <CategoryDrawer open onClose={() => {}} anchor={ref} onPick={onPick} tree={TREE} amount={-1} value={null} suggestions={[11]} recents={[6]} title="Categorie voor OKAY" />
      </MemoryRouter>,
    );
    expect(drawer('Categorie voor OKAY')).toBeTruthy();
    expect(chips()).toEqual(['Wonen › Huur', 'Overig']);
    fireEvent.click(screen.getByRole('button', { name: 'Overig' }));
    expect(onPick).toHaveBeenCalledWith(6);
  });
});

describe('CategoryDrawer · budget mode', () => {
  const tops = (c: TreeCategory) => c.parentId === null && c.type === 'expense';

  it('offers the tops, focuses the tile of `initial`, and records no recents', () => {
    const { onPick, onClose } = setup({ mode: 'budget', only: tops, initial: 2, title: 'Budget voor een categorie', startOpen: true });
    expect(drawer('Budget voor een categorie')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Boodschappen' }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Boodschappen' }));
    expect(onPick).toHaveBeenCalledWith(2);
    tick(300);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readRecents(5)).toEqual([]);
  });

  it('focuses the first tile without `initial`', () => {
    setup({ mode: 'budget', only: tops, startOpen: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Wonen' }));
  });

  it('shows no recents even when the store has some', () => {
    rememberCategory(5, 6);
    setup({ mode: 'budget', only: tops, startOpen: true });
    expect(chips()).toEqual([]);
  });
});

describe('CategoryDrawer · desktop', () => {
  beforeEach(() => void media(true));

  it('is a popover, not a modal: a dialog with a vertical tab list, a hint and no sheet', () => {
    setup({ startOpen: true });
    const pop = drawer();
    expect(pop.className).toContain('cat-pop');
    expect(pop.hasAttribute('aria-modal')).toBe(false);
    expect(document.querySelector('.sheet')).toBeNull();
    expect(within(pop).getByRole('tablist', { name: 'Hoofdcategorieën' }).getAttribute('aria-orientation')).toBe('vertical');
    expect(within(pop).getByText('Pijltjes wisselen van hoofdcategorie · Esc sluit')).toBeTruthy();
    expect(pop.parentElement).toBe(document.body);
  });

  it('sits under the anchor, aligned to its right edge, 660 px wide', () => {
    const rect = { top: 100, bottom: 140, left: 300, right: 700, width: 400, height: 40, x: 300, y: 100, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
    setup({ startOpen: true });
    const pop = drawer();
    expect(pop.style.width).toBe('660px');
    expect(pop.style.left).toBe('40px'); // 700 - 660
    expect(pop.style.top).toBe('148px'); // 140 + 8
  });

  it('clamps to 16 px from the viewport edge', () => {
    const rect = { top: 100, bottom: 140, left: 0, right: 300, width: 300, height: 40, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
    setup({ startOpen: true });
    expect(drawer().style.left).toBe('16px');
  });

  it('switches the main category with all four arrows', () => {
    setup({ startOpen: true });
    expect(document.activeElement).toBe(tab('Wonen'));
    for (const [key, want] of [
      ['ArrowDown', '🏷️Boodschappen'],
      ['ArrowRight', '🏷️Overig'],
      ['ArrowUp', '🏷️Boodschappen'],
      ['ArrowLeft', '🏠Wonen'],
    ]) {
      fireEvent.keyDown(document.activeElement as Element, { key });
      expect(selected(), key).toBe(want);
    }
  });

  it('closes on Escape without closing the sheet below it, and returns focus to the anchor', () => {
    const onOuterClose = vi.fn();
    const { onClose } = setup({ inSheet: true, onOuterClose });
    act(() => anchor().focus());
    open();
    expect(drawer().contains(document.activeElement)).toBe(true);
    vi.useFakeTimers();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    tick(1000);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Categorie kiezen' })).toBeNull();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(drawer('Buiten').className).not.toContain('sheet--closing');
    expect(document.activeElement).toBe(anchor());
  });

  it('closes on an outside mousedown without moving focus, and leaves a click on the anchor to the anchor', () => {
    const { onClose } = setup({ startOpen: true });
    fireEvent.mouseDown(anchor());
    expect(onClose).not.toHaveBeenCalled();
    expect(drawer()).toBeTruthy();
    fireEvent.click(anchor()); // the anchor toggles it
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(anchor());
    expect(drawer()).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).not.toBe(anchor());
  });

  it('closes when focus moves to another control (Tab), without taking it back', () => {
    const { onClose } = setup({ startOpen: true });
    act(() => screen.getByRole('button', { name: 'Ander' }).focus());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ander' }));
  });

  it('does not close when focus moves to the anchor itself (its click toggles)', () => {
    const { onClose } = setup({ startOpen: true });
    act(() => anchor().focus());
    expect(onClose).not.toHaveBeenCalled();
    expect(drawer()).toBeTruthy();
  });

  it('closes at once on a pick and on the close button, and returns focus to the anchor', () => {
    const { onPick, onClose } = setup({ startOpen: true });
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledWith(11);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(anchor());
    expect(readRecents(5)).toEqual([11]);

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Sluiten' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(anchor());
  });

  it('stays open while disabled', () => {
    const { onPick, onClose } = setup({ disabled: true, startOpen: true });
    fireEvent.click(tile('Huur'));
    expect(onPick).toHaveBeenCalledWith(11);
    expect(onClose).not.toHaveBeenCalled();
    expect(drawer()).toBeTruthy();
  });

  it('renders inside the dialog of its anchor when there is one, so a modal sheet does not make it inert', () => {
    setup({ inSheet: true, startOpen: true });
    const outer = drawer('Buiten');
    expect(outer.contains(drawer())).toBe(true);
    expect(drawer().parentElement).toBe(outer);
  });

  it('has no hint in budget mode, where there are no tabs', () => {
    setup({ mode: 'budget', only: (c) => c.parentId === null, startOpen: true });
    expect(screen.queryByText(/Pijltjes wisselen/)).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('CategoryDrawer · resize while open', () => {
  it('stays open when the window crosses 1024 px, as a popover or as a sheet', () => {
    const resize = media(false);
    const { onClose } = setup({ startOpen: true });
    expect(drawer().className).toContain('sheet');
    resize(true);
    expect(drawer().className).toContain('cat-pop');
    expect(document.querySelector('.sheet')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    resize(false);
    expect(drawer().className).toContain('cat-drawer');
    expect(document.querySelector('.cat-pop')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

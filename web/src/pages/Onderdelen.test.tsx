// Onderdelen (1.3-1): the screen that switches the optional features and orders the tabs by drag and drop.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TABS } from '../app/nav';
import type { Tabs } from '../lib/types';
import { ME, renderAt, stubApi } from '../test/helpers';
import { reorder } from './Onderdelen';

const withTabs = (tabs: Tabs) => ({
  ...ME,
  preferences: { ...ME.preferences, tabs },
});

async function open(me = ME) {
  const api = stubApi();
  renderAt('/onderdelen', me);
  await screen.findByRole('grid', { name: 'In gebruik' }, { timeout: 5000 });
  return api;
}

/** The names of the rows of a section, top to bottom. */
const names = (section: string) =>
  within(
    screen.getByRole(section === 'In gebruik' ? 'grid' : 'list', {
      name: section,
    }),
  )
    .getAllByRole('switch')
    .map((s) => document.getElementById(s.getAttribute('aria-labelledby')!)!.textContent);

describe('reorder', () => {
  const D = DEFAULT_TABS.order;
  it('drops before or after the target', () => {
    expect(reorder(DEFAULT_TABS, ['vorderingen'], 'start', 'before')).toEqual(['vorderingen', 'start', 'transacties', 'overzicht', 'planning', 'vermogen']);
    expect(reorder(DEFAULT_TABS, ['start'], 'planning', 'after')).toEqual(['transacties', 'overzicht', 'planning', 'start', 'vorderingen', 'vermogen']);
    expect(reorder(DEFAULT_TABS, ['overzicht'], 'vorderingen', 'after')).toEqual(['start', 'transacties', 'planning', 'vorderingen', 'overzicht', 'vermogen']);
  });
  it('leaves the order as it is when dropped on itself', () => {
    expect(reorder(DEFAULT_TABS, ['planning'], 'planning', 'before')).toEqual(D);
  });
  it('keeps the slots of the off tabs', () => {
    const tabs: Tabs = {
      order: ['start', 'overzicht', 'planning', 'transacties', 'vorderingen', 'vermogen'],
      disabled: ['overzicht'],
    };
    expect(reorder(tabs, ['planning'], 'start', 'before')).toEqual(['planning', 'overzicht', 'start', 'transacties', 'vorderingen', 'vermogen']);
  });
});

describe('Onderdelen', () => {
  it('has the head, the intro and lists the six tabs in the saved order, with their explanation and switch state', async () => {
    await open(
      withTabs({
        order: ['transacties', 'start', 'vorderingen', 'overzicht', 'planning', 'vermogen'],
        disabled: ['vorderingen'],
      }),
    );
    expect(screen.getByRole('heading', { name: 'Onderdelen' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Terug naar Meer' }).getAttribute('href')).toBe('/meer');
    expect(screen.getByText('Kies wat je gebruikt en sleep om de volgorde van de tabs te wijzigen.')).toBeTruthy();
    expect(names('In gebruik')).toEqual(['Transacties', 'Start', 'Overzicht', 'Planning', 'Vermogen']);
    expect(names('Uitgeschakeld')).toEqual(['Vorderingen']);
    expect(screen.getByText('Tab, widgets en meldingen staan uit.')).toBeTruthy();
    expect((screen.getAllByRole('switch') as HTMLInputElement[]).map((s) => s.checked)).toEqual([true, true, true, true, true, false]);
    // No handle in the off section.
    expect(within(screen.getByRole('list', { name: 'Uitgeschakeld' })).queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('Zie hoe elke komende maand eindigt, met terugkerende posten, budgetten en waarschuwingen vooraf.')).toBeTruthy();
    expect(screen.getByText('Meer staat altijd onderaan')).toBeTruthy();
    // Each row starts with its drag handle.
    const rows = screen.getAllByRole('row');
    expect(rows.map((r) => within(r).getAllByRole('button')[0].getAttribute('aria-label'))).toEqual([
      'Verplaats Transacties',
      'Verplaats Start',
      'Verplaats Overzicht',
      'Verplaats Planning',
      'Verplaats Vermogen',
    ]);
  });

  it('has no Uitgeschakeld section while everything is on', async () => {
    await open();
    expect(names('In gebruik')).toEqual(['Start', 'Transacties', 'Overzicht', 'Planning', 'Vorderingen', 'Vermogen']);
    expect(screen.queryByText('Uitgeschakeld')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Uitgeschakeld' })).toBeNull();
  });

  it('keeps Start and Transacties on: checked, disabled and marked "Altijd aan"', async () => {
    await open();
    for (const name of ['Start', 'Transacties']) {
      const s = screen.getByRole('switch', { name }) as HTMLInputElement;
      expect(s.checked).toBe(true);
      expect(s.disabled).toBe(true);
    }
    expect(screen.getAllByText('Altijd aan')).toHaveLength(2);
    for (const name of ['Overzicht', 'Planning', 'Vorderingen', 'Vermogen']) expect((screen.getByRole('switch', { name }) as HTMLInputElement).disabled).toBe(false);
  });

  it('says above the sixth tab that is on that the rest is under Meer, and moves that line with it', async () => {
    await open(withTabs({ order: ['start', 'transacties', 'vermogen', 'overzicht', 'planning', 'vorderingen'], disabled: [] }));
    const line = () => screen.queryByText('Vanaf hier onder Meer op je telefoon.');
    expect(line()!.closest('[role="row"]')!.getAttribute('aria-label')).toBe('Vorderingen');
    fireEvent.click(screen.getByRole('switch', { name: 'Planning' }));
    expect(line()).toBeNull();
    expect(document.querySelector('.od-page > [role="status"]')!.textContent).toBe('Planning staat uit');
  });

  it('moves a switched-off feature below and back to its slot, saves the list and keeps the focus on its switch', async () => {
    const api = await open(
      withTabs({
        order: ['start', 'planning', 'transacties', 'overzicht', 'vorderingen', 'vermogen'],
        disabled: [],
      }),
    );
    act(() => screen.getByRole('switch', { name: 'Planning' }).focus());
    fireEvent.click(screen.getByRole('switch', { name: 'Planning' }));
    expect(api.savePreferences).toHaveBeenCalledTimes(1);
    expect(api.savePreferences).toHaveBeenLastCalledWith({
      tabs: {
        order: ['start', 'planning', 'transacties', 'overzicht', 'vorderingen', 'vermogen'],
        disabled: ['planning'],
      },
    });
    expect(names('In gebruik')).toEqual(['Start', 'Transacties', 'Overzicht', 'Vorderingen', 'Vermogen']);
    expect(names('Uitgeschakeld')).toEqual(['Planning']);
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Planning' }));
    expect(document.querySelector('.od-page > [role="status"]')!.textContent).toBe('Planning staat uit');

    // Space on the switch: the list must not swallow it (a native checkbox toggles on the click Space makes).
    const sw = screen.getByRole('switch', { name: 'Planning' });
    fireEvent.keyDown(sw, { key: ' ', code: 'Space' });
    fireEvent.keyUp(sw, { key: ' ', code: 'Space' });
    fireEvent.click(sw);
    await waitFor(() =>
      expect(api.savePreferences).toHaveBeenLastCalledWith({
        tabs: {
          order: ['start', 'planning', 'transacties', 'overzicht', 'vorderingen', 'vermogen'],
          disabled: [],
        },
      }),
    );
    expect(names('In gebruik')).toEqual(['Start', 'Planning', 'Transacties', 'Overzicht', 'Vorderingen', 'Vermogen']);
    expect(screen.queryByRole('list', { name: 'Uitgeschakeld' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Planning' })));
    expect(document.querySelector('.od-page > [role="status"]')!.textContent).toBe('Planning staat aan. Onder Meer op je telefoon: Vermogen.');
  });

  it('moves a tab with the keyboard drag on its handle and saves the new order', async () => {
    const api = await open();
    const handle = screen.getByRole('button', { name: 'Verplaats Overzicht' });
    act(() => handle.focus());
    fireEvent.keyDown(handle, { key: 'Enter' });
    fireEvent.keyUp(handle, { key: 'Enter' });
    const press = (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key });
      fireEvent.keyUp(document.activeElement!, { key });
    };
    // The drag starts a moment later and focuses the first drop target.
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Plaatsen tussen/));
    // jsdom has no layout: the keyboard drag walks the drop targets ("Plaatsen tussen …") one by one.
    for (let i = 0; i < 6 && !/Planning en Vorderingen/.test(document.activeElement?.getAttribute('aria-label') ?? ''); i++) press('ArrowDown');
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/Planning en Vorderingen/);
    press('Enter');
    await waitFor(() =>
      expect(api.savePreferences).toHaveBeenLastCalledWith({
        tabs: {
          order: ['start', 'transacties', 'planning', 'overzicht', 'vorderingen', 'vermogen'],
          disabled: [],
        },
      }),
    );
    expect(names('In gebruik')).toEqual(['Start', 'Transacties', 'Planning', 'Overzicht', 'Vorderingen', 'Vermogen']);
    expect(document.querySelector('.od-page > [role="status"]')!.textContent).toBe('Overzicht verplaatst. Onder Meer op je telefoon: Vermogen.');
  });

  it('restores the default list with "Standaard herstellen"', async () => {
    const api = await open(
      withTabs({
        order: ['vorderingen', 'planning', 'overzicht', 'transacties', 'start', 'vermogen'],
        disabled: ['planning', 'overzicht'],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Standaard herstellen' }));
    expect(api.savePreferences).toHaveBeenCalledTimes(1);
    expect(api.savePreferences).toHaveBeenLastCalledWith({
      tabs: DEFAULT_TABS,
    });
    expect(names('In gebruik')).toEqual(['Start', 'Transacties', 'Overzicht', 'Planning', 'Vorderingen', 'Vermogen']);
    expect(screen.queryByRole('list', { name: 'Uitgeschakeld' })).toBeNull();
  });

  it('disables every control while offline, and saves nothing', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const api = await open(withTabs({ order: DEFAULT_TABS.order, disabled: ['planning'] }));
    for (const s of screen.getAllByRole('switch')) expect((s as HTMLInputElement).disabled).toBe(true);
    for (const b of within(screen.getByRole('grid')).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Standaard herstellen',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Planning' }));
    expect(api.savePreferences).not.toHaveBeenCalled();
  });
});

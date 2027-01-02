import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../app/features';
import { DEFAULT_TABS } from '../app/nav';
import { ME, renderAt, stubApi } from '../test/helpers';

/** A viewer who never chose (1.3-4): the server answers `tabs: null`. */
const NEW_VIEWER = { ...ME, preferences: { ...ME.preferences, tabs: null } };
const go = () => screen.getByRole('button', { name: 'Doorgaan' }) as HTMLButtonElement;
const picker = () => screen.findByRole('heading', { name: 'Welkom bij Saldo', level: 1 });
const tabbar = () => document.querySelector('.tabbar') as HTMLElement | null;

describe('first sign-in picker', () => {
  it('asks which features to use: all on, the always-on line, no navigation, no routes', async () => {
    stubApi();
    renderAt('/', NEW_VIEWER);
    const heading = await picker();
    expect(screen.getByText('Kies wat je wilt gebruiken. Later wijzigen kan bij Onderdelen. Op je telefoon tik je daarvoor rechtsboven op je profiel.')).toBeTruthy();
    expect(screen.getByText('Altijd aan: Start en Transacties.')).toBeTruthy();

    const switches = screen.getAllByRole('switch') as HTMLInputElement[];
    expect(switches).toHaveLength(4);
    expect(switches.every((s) => s.checked)).toBe(true);
    for (const f of FEATURES) {
      expect(screen.getByRole('switch', { name: f.name })).toBeTruthy();
      expect(screen.getByRole('switch', { name: f.name, description: f.explanation })).toBeTruthy();
    }

    expect(go().className).toContain('btn--primary');
    expect(go().disabled).toBe(false);
    expect(tabbar()).toBeNull();
    expect(document.querySelector('.sidebar')).toBeNull();
    expect(screen.queryByText(/^Saldo nu/)).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it('keeps the keyboard order: heading focus, the four switches, Doorgaan last', async () => {
    stubApi();
    renderAt('/', NEW_VIEWER);
    await picker();
    const stops = Array.from(document.querySelectorAll<HTMLElement>('input, button, a[href]'));
    expect(stops.map((el) => el.getAttribute('role') ?? el.tagName.toLowerCase())).toEqual(['switch', 'switch', 'switch', 'switch', 'button']);
    expect(stops[4]).toBe(go());
  });

  it('saves the default list on Doorgaan and shows Start', async () => {
    const api = stubApi();
    renderAt('/', NEW_VIEWER);
    await picker();
    fireEvent.click(go());
    expect(api.savePreferences).toHaveBeenCalledWith({ tabs: { order: DEFAULT_TABS.order, disabled: [] } });
    expect(await screen.findByText(/^Saldo nu/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Welkom bij Saldo' })).toBeNull();
  });

  it('moves the focus to the main content once the app replaces the picker', async () => {
    stubApi();
    renderAt('/', NEW_VIEWER);
    await picker();
    fireEvent.click(go());
    await screen.findByText(/^Saldo nu/);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('main')));
    expect(document.activeElement!.classList.contains('main--bare')).toBe(false);
  });

  it('saves what was unticked, and the tab bar then lacks that feature', async () => {
    const api = stubApi();
    renderAt('/', NEW_VIEWER);
    await picker();
    fireEvent.click(screen.getByRole('switch', { name: 'Planning' }));
    expect((screen.getByRole('switch', { name: 'Planning' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(go());
    expect(api.savePreferences).toHaveBeenCalledWith({ tabs: { order: DEFAULT_TABS.order, disabled: ['planning'] } });
    await screen.findByText(/^Saldo nu/);
    expect(within(tabbar()!).getAllByRole('link').map((a) => a.textContent)).toEqual(['Start', 'Transacties', 'Overzicht', 'Vorderingen', 'Vermogen']);
  });

  it('opens the page of a deep link after Doorgaan', async () => {
    stubApi();
    renderAt('/vorderingen', NEW_VIEWER);
    await picker();
    expect(screen.queryByRole('heading', { name: 'Vorderingen', level: 1 })).toBeNull();
    fireEvent.click(go());
    expect(await screen.findByRole('heading', { name: 'Vorderingen', level: 1 })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/vorderingen');
  });

  it('never shows for a saved list, the default one or another', async () => {
    stubApi();
    const first = renderAt('/');
    await screen.findByText(/^Saldo nu/);
    expect(screen.queryByRole('heading', { name: 'Welkom bij Saldo' })).toBeNull();
    first.unmount();

    renderAt('/', { ...ME, preferences: { ...ME.preferences, tabs: { order: DEFAULT_TABS.order, disabled: ['overzicht', 'planning', 'vorderingen'] } } });
    await screen.findByText(/^Saldo nu/);
    expect(screen.queryByRole('heading', { name: 'Welkom bij Saldo' })).toBeNull();
  });

  it('cannot go on offline and says so', async () => {
    const api = stubApi();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderAt('/', NEW_VIEWER);
    await picker();
    expect(screen.getByText('Je bent offline. Kies zodra je weer verbinding hebt.')).toBeTruthy();
    expect(go().disabled).toBe(true);
    fireEvent.click(go());
    expect(api.savePreferences).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Welkom bij Saldo' })).toBeTruthy();
  });

  it('toasts a failed save and does not roll back: the choice works, the picker returns on the next load', async () => {
    const api = stubApi();
    api.savePreferences.mockRejectedValue(new Error('down'));
    renderAt('/', NEW_VIEWER);
    await picker();
    fireEvent.click(go());
    expect(await screen.findByText('Er ging iets mis. Probeer het opnieuw.')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/^Saldo nu/)).toBeTruthy());
    expect(screen.queryByRole('heading', { name: 'Welkom bij Saldo' })).toBeNull();
  });
});

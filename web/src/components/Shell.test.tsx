import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TABS } from '../app/nav';
import type { Tabs } from '../lib/types';
import { ME, renderAt, stubApi } from '../test/helpers';

const sidebar = () => document.querySelector('.sidebar') as HTMLElement;
const tabbar = () => document.querySelector('.tabbar') as HTMLElement;
const current = (root: HTMLElement) => Array.from(root.querySelectorAll('[aria-current="page"]')).map((el) => el.textContent?.trim());

describe('app shell', () => {
  it('shows the sidebar groups and the bar with all six main tabs, with Start current', async () => {
    stubApi();
    renderAt('/');
    await screen.findByText('Saldo nu · alle rekeningen');

    const side = within(sidebar());
    for (const label of ['Start', 'Transacties', 'Overzicht', 'Planning', 'Vorderingen', 'Vermogen', 'Rekeningen', 'Bankkoppelingen', 'Categorieën', 'Importeren', 'Meldingen', 'Onderdelen', 'Instellingen']) {
      expect(side.getByRole('link', { name: new RegExp('^' + label) })).toBeTruthy();
    }
    expect(side.getByText('Beheer')).toBeTruthy();
    expect(side.getByRole('link', { name: /Bert/ }).getAttribute('href')).toBe('/meer');

    const tabs = within(tabbar()).getAllByRole('link').map((a) => a.textContent);
    expect(tabs).toEqual(['Start', 'Transacties', 'Overzicht', 'Planning', 'Vorderingen', 'Vermogen']);
    // Vorderingen is a tab of its own now: the sidebar and the tab bar link to the same page.
    expect(within(tabbar()).getByRole('link', { name: 'Vorderingen' }).getAttribute('href')).toBe('/vorderingen');
    expect(current(sidebar())).toEqual(['Start']);
    expect(current(tabbar())).toEqual(['Start']);
  });

  describe('follows the user’s tab list', () => {
    const renderWith = async (tabs: Tabs) => {
      stubApi();
      renderAt('/', { ...ME, preferences: { ...ME.preferences, tabs } });
      await screen.findByText(/^Saldo nu/);
    };
    const mainLinks = () => within(within(sidebar()).getByRole('navigation', { name: 'Hoofdmenu' })).getAllByRole('link').map((a) => a.textContent?.replace(/\d+$/, '')); // Transacties carries the uncategorised badge
    const tabTexts = () => within(tabbar()).getAllByRole('link').map((a) => a.textContent);

    it('shows the tabs in the saved order', async () => {
      await renderWith({ order: ['vorderingen', 'planning', 'overzicht', 'transacties', 'start', 'vermogen'], disabled: [] });
      expect(tabTexts()).toEqual(['Vorderingen', 'Planning', 'Overzicht', 'Transacties', 'Start', 'Vermogen']);
      expect(mainLinks()).toEqual(['Vorderingen', 'Planning', 'Overzicht', 'Transacties', 'Start', 'Vermogen']);
    });

    it('leaves a disabled feature out of the tab bar and the sidebar', async () => {
      await renderWith({ order: DEFAULT_TABS.order, disabled: ['planning', 'vorderingen'] });
      expect(tabTexts()).toEqual(['Start', 'Transacties', 'Overzicht', 'Vermogen']);
      expect(within(sidebar()).queryByRole('link', { name: /^Planning/ })).toBeNull();
      expect(within(sidebar()).queryByRole('link', { name: /^Vorderingen/ })).toBeNull();
      expect(within(sidebar()).getByRole('link', { name: /^Overzicht/ })).toBeTruthy();
    });

    it('keeps Start and Transacties when every feature is off', async () => {
      await renderWith({ order: DEFAULT_TABS.order, disabled: ['overzicht', 'planning', 'vorderingen', 'vermogen'] });
      expect(tabTexts()).toEqual(['Start', 'Transacties']);
      expect(mainLinks()).toEqual(['Start', 'Transacties']);
    });
  });

  // The bar has no tab for the rest (Profiel en beheer), so every main tab must hold the way to it.
  it.each([
    ['/', 'Start'],
    ['/transacties', 'Transacties'],
    ['/overzicht', 'Overzicht'],
    ['/planning', 'Planning'],
    ['/vorderingen', 'Vorderingen'],
    ['/vermogen', 'Vermogen'],
  ])('opens Profiel en beheer from the profile on top of %s', async (path, title) => {
    stubApi();
    renderAt(path);
    await screen.findByRole('heading', { level: 1, name: title }, { timeout: 25_000 });
    expect(current(tabbar())).toEqual([title]);
    fireEvent.click(within(document.getElementById('main')!).getByRole('link', { name: 'Profiel en beheer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Profiel en beheer' })).toBeTruthy();
    expect(current(tabbar())).toEqual([]);
  }, 30_000); // Planning is a lazy chunk

  it('has that way without an account too', async () => {
    stubApi({ accounts: [] });
    renderAt('/transacties');
    await screen.findByRole('heading', { level: 1, name: 'Transacties' });
    expect(within(document.getElementById('main')!).getByRole('link', { name: 'Profiel en beheer' }).getAttribute('href')).toBe('/meer');
  });

  it('has a skip link as the first stop of the keyboard, that moves the focus to the page without changing the address', async () => {
    stubApi();
    renderAt('/');
    await screen.findByText('Saldo nu · alle rekeningen');

    const skip = screen.getByRole('link', { name: 'Naar de inhoud' });
    expect(document.querySelector('.app')!.firstElementChild).toBe(skip);
    fireEvent.click(skip);
    expect(document.activeElement).toBe(document.getElementById('main'));
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('shows the uncategorised count and the bank-link dot from the alerts', async () => {
    stubApi();
    renderAt('/');
    const link = within(sidebar()).getByRole('link', { name: /^Transacties/ });
    await waitFor(() => expect(link.querySelector('.side-badge')?.textContent).toBe('2'));
    const bank = within(sidebar()).getByRole('link', { name: /^Bankkoppelingen/ });
    expect(bank.querySelector('.side-dot')).toBeTruthy();
    expect(bank.querySelector('.side-dot--neg')).toBeNull();
  });

  it('lists Onderdelen in Beheer and marks no tab for it on the phone', async () => {
    stubApi();
    renderAt('/onderdelen');
    await screen.findByRole('heading', { level: 1, name: 'Onderdelen' }, { timeout: 5000 });
    expect(within(sidebar()).getByRole('link', { name: /^Onderdelen/ }).getAttribute('href')).toBe('/onderdelen');
    expect(current(sidebar())).toEqual(['Onderdelen']);
    expect(current(tabbar())).toEqual([]);
    // The page is a lazy chunk: its first import is slow when the whole suite runs in parallel, so the test gets more than the default 5 s.
  }, 20000);

  it('navigates with the tab bar and marks no tab for a Beheer page', async () => {
    stubApi();
    renderAt('/');
    await screen.findByText('Saldo nu · alle rekeningen');

    fireEvent.click(within(tabbar()).getByRole('link', { name: 'Transacties' }));
    expect(screen.getByTestId('location').textContent).toBe('/transacties');
    expect(await screen.findByRole('heading', { level: 1, name: 'Transacties' })).toBeTruthy();
    expect(current(tabbar())).toEqual(['Transacties']);

    fireEvent.click(within(sidebar()).getByRole('link', { name: /^Rekeningen/ }));
    expect(screen.getByTestId('location').textContent).toBe('/rekeningen');
    expect(current(tabbar())).toEqual([]);
    expect(current(sidebar())).toEqual(['Rekeningen']);

    fireEvent.click(within(sidebar()).getByRole('link', { name: /^Planning/ }));
    // The lazy route: the page shows its title once the chunk is in.
    expect(await screen.findByRole('heading', { level: 1, name: 'Planning' }, { timeout: 25_000 })).toBeTruthy();
  }, 30_000); // the lazy chunk pulls in react-aria: slow in a full parallel run

  it('filters with the scope switch and saves the choice', async () => {
    const api = stubApi();
    renderAt('/');
    await screen.findByText('Saldo nu · alle rekeningen');
    expect(screen.getByText('Persoonlijke rekeningen')).toBeTruthy();

    const group = screen.getByRole('group', { name: 'Welke rekeningen' });
    const gedeeld = within(group).getByRole('button', { name: 'Gedeeld' });
    expect(gedeeld.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(gedeeld);

    expect(gedeeld.getAttribute('aria-pressed')).toBe('true');
    expect(within(group).getByRole('button', { name: 'Alles' }).getAttribute('aria-pressed')).toBe('false');
    expect(api.savePreferences).toHaveBeenCalledWith({ scope: 'gedeeld' });
    expect(screen.getByText('Saldo nu · Gedeelde rekening')).toBeTruthy();
    expect(screen.queryByText('Persoonlijke rekeningen')).toBeNull();

    // The choice carries across screens.
    fireEvent.click(within(tabbar()).getByRole('link', { name: 'Transacties' }));
    const g2 = await screen.findByRole('group', { name: 'Welke rekeningen' });
    expect(within(g2).getByRole('button', { name: 'Gedeeld' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(api.transactions).toHaveBeenCalledWith(expect.objectContaining({ scope: 'gedeeld' }), expect.anything()));
  });

  it('applies and saves the theme from Weergave', async () => {
    const api = stubApi();
    renderAt('/meer');
    fireEvent.click(await screen.findByRole('button', { name: /Weergave/ }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Weergave' })).getByRole('button', { name: 'Donker' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(api.savePreferences).toHaveBeenCalledWith({ theme: 'dark' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Weergave' })).getByRole('button', { name: 'Systeem' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('shows the offline banner when the connection drops', async () => {
    stubApi();
    renderAt('/');
    await screen.findByText('Saldo nu · alle rekeningen');
    expect(screen.queryByText('Je bent offline.')).toBeNull();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText('Je bent offline.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Synchroniseren kan niet: je bent offline' }).getAttribute('aria-disabled')).toBe('true');
  });
});

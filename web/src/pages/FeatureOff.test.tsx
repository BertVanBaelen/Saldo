// An off feature (1.3-1, decision 7): its pages, sub pages included, show the "staat uit" screen; "Aanzetten" opens the page as it was asked.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TABS } from '../app/nav';
import type { FeatureId, Me } from '../lib/types';
import { ME, renderAt, stubApi } from '../test/helpers';

const off = (...disabled: FeatureId[]): Me => ({ ...ME, preferences: { ...ME.preferences, tabs: { ...DEFAULT_TABS, disabled } } });

describe('FeatureOff', () => {
  it('catches the page and its sub pages of an off feature', async () => {
    stubApi();
    const planning = renderAt('/planning/instellen', off('planning'));
    expect(await screen.findByRole('heading', { name: 'Planning staat uit' })).toBeTruthy();
    expect(screen.getByText('Je hebt dit onderdeel uitgezet. Zet het weer aan om het te gebruiken.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Naar Start' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('status', { name: 'Planning instellen laden' })).toBeNull();
    planning.unmount();

    const bon = renderAt('/overzicht/bon/maand/2026-11', off('overzicht'));
    expect(await screen.findByRole('heading', { name: 'Overzicht staat uit' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Overzichtsbon laden' })).toBeNull();
    bon.unmount();

    renderAt('/vorderingen', off('vorderingen'));
    expect(await screen.findByRole('heading', { name: 'Vorderingen staat uit' })).toBeTruthy();
  });

  it('never wraps Transacties and Meer, and an unknown address still says it does not exist', async () => {
    stubApi();
    const all = off('overzicht', 'planning', 'vorderingen');
    const tx = renderAt('/transacties', all);
    expect(await screen.findByRole('heading', { name: 'Transacties', level: 1 })).toBeTruthy();
    expect(screen.queryByText(/staat uit/)).toBeNull();
    tx.unmount();

    const meer = renderAt('/meer', all);
    expect(await screen.findByRole('heading', { name: 'Profiel en beheer', level: 1 })).toBeTruthy();
    expect(screen.queryByText(/staat uit/)).toBeNull();
    meer.unmount();

    renderAt('/bestaat-niet', all);
    expect(await screen.findByRole('heading', { name: 'Deze pagina bestaat niet' })).toBeTruthy();
  });

  it('catches /vermogen while Vermogen is off', async () => {
    stubApi();
    renderAt('/vermogen', off('vermogen'));
    expect(await screen.findByRole('heading', { name: 'Vermogen staat uit' })).toBeTruthy();
    // The bar has no tab for it, so this screen holds the way to Profiel en beheer too.
    expect(screen.getByRole('link', { name: 'Profiel en beheer' }).getAttribute('href')).toBe('/meer');
  });

  it('turns the feature on and opens the page with its query intact (Review Focus 5)', async () => {
    const api = stubApi();
    renderAt('/planning?maand=2026-12', off('planning'));
    fireEvent.click(await screen.findByRole('button', { name: 'Aanzetten' }));
    expect(api.savePreferences).toHaveBeenCalledWith({ tabs: { order: DEFAULT_TABS.order, disabled: [] } });
    expect(screen.queryByRole('heading', { name: 'Planning staat uit' })).toBeNull();
    // The Planning page is up: it asks for the forecast of the month in the address.
    await waitFor(() => expect(api.planning).toHaveBeenCalledWith(expect.anything(), expect.anything(), '2026-12', expect.anything()), { timeout: 5000 });
    expect(screen.getByTestId('location').textContent).toBe('/planning?maand=2026-12');
  });

  it('cannot turn the feature on offline', async () => {
    stubApi();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderAt('/planning', off('planning'));
    const button = await screen.findByRole('button', { name: 'Aanzetten' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Planning staat uit' })).toBeTruthy());
  });
});

// Meer › Onderdelen (1.3-1): a plain link row to the Onderdelen screen (its tests: Onderdelen.test.tsx); Categoriesuggesties (1.4): the AI status line.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import type { AIStatus } from '../lib/types';
import { DEFAULT_TABS } from '../app/nav';
import { ME, renderAt, stubApi } from '../test/helpers';

describe('Meer · Onderdelen', () => {
  it('is a link row with its sub line, after Meldingen and before Weergave, without an inline panel', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    // The sidebar links to Onderdelen too (Beheer): look in the page.
    const page = within(document.querySelector('.mr-page') as HTMLElement);
    const row = page.getByRole('link', { name: /Onderdelen/ });
    expect(row.getAttribute('href')).toBe('/onderdelen');
    expect(row.textContent).toContain('Wat je gebruikt en in welke volgorde');
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    const meldingen = page.getByRole('link', { name: /^Meldingen/ });
    const weergave = page.getByRole('button', { name: /Weergave/ });
    expect(meldingen.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(weergave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the Onderdelen screen', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    fireEvent.click(within(document.querySelector('.mr-page') as HTMLElement).getByRole('link', { name: /Onderdelen/ }));
    expect(await screen.findByRole('heading', { name: 'Onderdelen' }, { timeout: 5000 })).toBeTruthy();
  });
});

describe('Meer · Instellingen', () => {
  it('names the prices too, in the order of the page itself', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    const row = within(document.querySelector('.mr-page') as HTMLElement).getByRole('link', { name: /^Instellingen/ });
    expect(row.textContent).toContain('Profiel, toestellen, Enable Banking, koersen, gebruikers');
  });
});

describe('Meer · tabs that do not fit in the bar', () => {
  const page = () => within(document.querySelector('.mr-page') as HTMLElement);

  it('has Vermogen on top, in a list of its own', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    const list = page().getByRole('region', { name: 'Andere tabs' });
    expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/vermogen']);
    expect(list.textContent).toContain('Zie wat je spaart en belegt');
    expect(list.compareDocumentPosition(page().getByRole('link', { name: /^Rekeningen/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has nothing extra when all tabs fit', async () => {
    stubApi();
    renderAt('/meer', { ...ME, preferences: { ...ME.preferences, tabs: { ...DEFAULT_TABS, disabled: ['planning'] } } });
    await screen.findByRole('heading', { name: 'Meer' });
    expect(page().queryByRole('region', { name: 'Andere tabs' })).toBeNull();
    expect(page().queryByRole('link', { name: /^Vermogen/ })).toBeNull();
  });
});

// home-ai (1.4): the one line that says which provider makes the suggestions and whether text leaves the network (GET /api/ai/status).
describe('Meer · Categoriesuggesties', () => {
  const on: AIStatus = { enabled: true, provider: 'gemini', model: 'gemini-2.5-flash', leavesNetwork: true, ready: true };
  const page = async () => within(((await screen.findByRole('heading', { name: 'Meer' })).closest('.mr-page') as HTMLElement) ?? document.body);

  it('names the provider and says that names and communications are sent to it', async () => {
    const api = stubApi({ aiStatus: on });
    renderAt('/meer');
    const row = await (await page()).findByRole('link', { name: /^Categoriesuggesties/ });
    expect(row.querySelector('.mr-row-sub')?.textContent).toBe('via Google Gemini · namen en mededelingen worden naar die dienst gestuurd, kassabonregels alleen als je het vraagt');
    expect(row.querySelector('.mr-row-name')?.textContent).toBe('Categoriesuggesties');
    expect(row.getAttribute('href')).toBe('/categorieen?tab=suggesties');
    // Between Categorieën en regels and Importeren.
    const p = await page();
    const cats = p.getByRole('link', { name: /^Categorieën en regels/ });
    const importeren = p.getByRole('link', { name: /^Importeren/ });
    expect(cats.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(importeren) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.aiStatus).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it('says that it stays on the own network when no text leaves it', async () => {
    stubApi({ aiStatus: { ...on, provider: 'local', leavesNetwork: false } });
    renderAt('/meer');
    const row = await (await page()).findByRole('link', { name: /^Categoriesuggesties/ });
    expect(row.querySelector('.mr-row-sub')?.textContent).toBe('via lokaal model · blijft op je eigen netwerk');
  });

  it.each([
    ['openai', 'OpenAI'],
    ['custom', 'eigen server'],
    ['mistral', 'mistral'],
  ])('shows provider %s as "%s"', async (provider, label) => {
    stubApi({ aiStatus: { ...on, provider } });
    renderAt('/meer');
    const row = await (await page()).findByRole('link', { name: /^Categoriesuggesties/ });
    expect(row.querySelector('.mr-row-sub')?.textContent).toBe('via ' + label + ' · namen en mededelingen worden naar die dienst gestuurd, kassabonregels alleen als je het vraagt');
  });

  it('is not there when the add-on is off', async () => {
    const api = stubApi({ aiStatus: { enabled: false } });
    renderAt('/meer');
    const p = await page();
    await p.findByRole('link', { name: /^Rekeningen/ });
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalled());
    expect(p.queryByText('Categoriesuggesties')).toBeNull();
  });

  it('is not there, and nothing is shown or logged, when the status cannot be read', async () => {
    const errors = vi.spyOn(console, 'error');
    const api = stubApi({ aiStatus: on });
    api.aiStatus.mockRejectedValue(new ApiError(500, 'internal', 'Er ging iets mis.'));
    renderAt('/meer');
    const p = await page();
    await p.findByRole('link', { name: /^Rekeningen/ });
    await waitFor(() => expect(api.aiStatus).toHaveBeenCalled());
    expect(p.queryByText('Categoriesuggesties')).toBeNull();
    expect(screen.queryByText('Er ging iets mis.')).toBeNull();
    expect(document.querySelector('.toast')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});

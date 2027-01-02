import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Account, GrowthPeriod, Scope, Wealth } from '../lib/types';
import { ETFS, FONDS, GEDEELD, NEW_MANUAL, NO_WEALTH, renderAt, SPAAR, stubApi, ZICHT } from '../test/helpers';

const ADD = '/rekeningen?toevoegen=handmatig';

/** A fund of € 1.200,00 that earned € 100,00 and a savings account of € 12.900,00 with € 300,00 interest, both since the beginning. */
const TOTALS = {
  value: 1410000,
  own: 1370000,
  total: 40000,
  unknown: false,
  totalUnknown: false,
  accounts: [
    { id: 6, value: 120000, total: 10000, totalUnknown: false, percentTenths: 91 },
    { id: 2, value: 1290000, total: 30000, totalUnknown: false, percentTenths: null },
  ],
};
/** What each period says of its own: over six months the fund lost money. */
const OVER: Record<GrowthPeriod, { from: string; growth: number; koers: number; rente: number; start: [value: number, own: number] }> = {
  '6m': { from: '2026-05-18', growth: 15000, koers: -2000, rente: 17000, start: [1200000, 1175000] },
  '1y': { from: '2025-11-18', growth: 31000, koers: 9000, rente: 22000, start: [1000000, 991000] },
  all: { from: '2024-01-01', growth: 40000, koers: 10000, rente: 30000, start: [500000, 500000] },
};
const wealth = (_scope: Scope, period: GrowthPeriod): Wealth => {
  const { from, growth, koers, rente, start } = OVER[period];
  return {
    ...TOTALS,
    period,
    from,
    growth,
    investments: { value: 120000, growth: koers, total: 10000, unknown: false, totalUnknown: false, percentTenths: 91 },
    savings: { value: 1290000, growth: rente, total: 30000, unknown: false, totalUnknown: false },
    points: [
      { date: from, value: start[0], own: start[1] },
      { date: '2026-11-11', value: 1390000, own: 1365000 },
      { date: '2026-11-18', value: 1410000, own: 1370000 },
    ],
  };
};
const BOTH: Account[] = [ZICHT, FONDS, SPAAR, GEDEELD];

const hero = async () => within(await screen.findByRole('region', { name: 'Sparen en beleggen' }));
const grown = async () => within(await screen.findByRole('region', { name: 'Gegroeid' }));
const text = (el: Element) => el.textContent!.replaceAll('\u00a0', ' ');
/** The tiles or the figures as their texts: "Koerswinst+€ 90,00". */
const figures = (selector: string) => [...document.querySelectorAll(selector)].map(text);
const row = (name: RegExp) => screen.getByRole('link', { name });

describe('Vermogen', () => {
  it('shows what you save and invest together, with the growth since the beginning', async () => {
    const api = stubApi({ accounts: BOTH, wealth });
    renderAt('/vermogen');
    expect(await screen.findByRole('heading', { level: 1, name: 'Vermogen' })).toBeTruthy();
    const top = await hero();
    expect(top.getByText('€ 14.100,00')).toBeTruthy();
    expect(top.getByText('Samen, ter info · zonder zichtrekeningen')).toBeTruthy();
    const tiles = ['Beleggen€ 1.200,00+€ 100,00 · + 9,1 %', 'Sparen€ 12.900,00+€ 300,00 rente'];
    expect(figures('.hero-tile')).toEqual(tiles);
    expect(document.title).toBe('Vermogen · Saldo');
    // The same address as the empty state, on a phone and on a desktop.
    for (const add of screen.getAllByRole('link', { name: 'Rekening toevoegen' })) expect(add.getAttribute('href')).toBe(ADD);

    // They stay those of the beginning when a period is chosen.
    fireEvent.click(screen.getByRole('radio', { name: '6 mnd' }));
    await waitFor(() => expect(api.wealth).toHaveBeenLastCalledWith('alles', '6m', expect.anything()));
    await (await grown()).findByText('+€ 150,00');
    expect(figures('.hero-tile')).toEqual(tiles);
    expect(text(row(/Pensioenfonds/))).toContain('+€ 100,00 · + 9,1 %');
  });

  it('opens on 1 year: the growth over it, with what you put in, the price gain and the interest', async () => {
    const api = stubApi({ accounts: BOTH, wealth });
    renderAt('/vermogen');
    const box = await grown();
    expect(api.wealth).toHaveBeenCalledWith('alles', '1y', expect.anything());
    expect(box.getByRole('radio', { name: '1 jaar' }).getAttribute('aria-checked')).toBe('true');
    expect(box.getByText('+€ 310,00')).toBeTruthy();
    expect(box.getByText('in 1 jaar, zonder wat je zelf inlegde')).toBeTruthy();
    // Own money at the end minus that at the start.
    expect(figures('.rkd-stat')).toEqual(['Zelf ingelegd+€ 3.790,00', 'Koerswinst+€ 90,00', 'Rente+€ 220,00']);
    expect(box.getByRole('img').getAttribute('aria-label')).toBe(
      'Waarde van je spaargeld en beleggingen tegenover wat je zelf inlegde. 18 november 2025: € 10.000,00, waarvan € 9.910,00 zelf ingelegd. 18 november 2026: € 14.100,00, waarvan € 13.700,00 zelf ingelegd.',
    );
    expect(figures('.legend > span')).toEqual(['Waarde', 'Zelf ingelegd', 'Groei']);
  });

  it('keeps the figures on screen while another period loads, and when that fails', async () => {
    const api = stubApi({ accounts: BOTH, wealth });
    renderAt('/vermogen');
    const box = await grown();
    let answer = (_w: Wealth) => {};
    api.wealth.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(box.getByRole('radio', { name: '6 mnd' }));
    await waitFor(() => expect(api.wealth).toHaveBeenLastCalledWith('alles', '6m', expect.anything()));
    // Still the year, and still called that.
    expect(box.getByText('in 1 jaar, zonder wat je zelf inlegde')).toBeTruthy();
    await act(async () => answer(wealth('alles', '6m')));
    expect(box.getByText('in 6 maanden, zonder wat je zelf inlegde')).toBeTruthy();
    // A loss has a word of its own beside the minus.
    expect(figures('.rkd-stat')).toEqual(['Zelf ingelegd+€ 1.950,00', 'Koersverlies−€ 20,00', 'Rente+€ 170,00']);

    api.wealth.mockRejectedValueOnce(new Error('weg'));
    fireEvent.click(box.getByRole('radio', { name: 'Alles' }));
    expect(await box.findByRole('alert')).toBeTruthy();
    expect((await hero()).getByText('€ 14.100,00')).toBeTruthy();
    fireEvent.click(box.getByRole('button', { name: /Opnieuw/ }));
    expect(await box.findByText('sinds het begin, zonder wat je zelf inlegde')).toBeTruthy();
    // Everything adds up to the value: 13.700 + 100 + 300 = 14.100.
    expect(figures('.rkd-stat')).toEqual(['Zelf ingelegd+€ 13.700,00', 'Koerswinst+€ 100,00', 'Rente+€ 300,00']);
  });

  it('asks the chosen scope, and never shows the figures of another one', async () => {
    const api = stubApi({ accounts: BOTH, wealth });
    renderAt('/vermogen');
    await hero();
    api.wealth.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Persoonlijk' }));
    await waitFor(() => expect(api.wealth).toHaveBeenLastCalledWith('persoonlijk', '1y', expect.anything()));
    expect(screen.queryByText('€ 14.100,00')).toBeNull();
    expect(screen.getByRole('status', { name: 'Vermogen laden' })).toBeTruthy();
  });

  it('lists the accounts per kind with their balance, the day of it and their growth', async () => {
    const spare: Account = { ...NEW_MANUAL, id: 8, name: 'Reserve', balance: 420000, balanceDate: '2026-10-02' };
    // A savings account of a bank, with a second balance: its interest is not known.
    const bank: Account = { ...ZICHT, id: 9, name: 'Bankspaarpot', type: 'savings', buffer: 0, state: null };
    stubApi({
      accounts: [...BOTH, spare, bank, NEW_MANUAL],
      wealth: (scope, period) => ({
        ...wealth(scope, period),
        accounts: [...TOTALS.accounts, { id: 8, value: 420000, total: -1200, totalUnknown: false, percentTenths: null }, { id: 9, value: 196882, total: 0, totalUnknown: true, percentTenths: null }, { id: 7, value: 0, total: 0, totalUnknown: false, percentTenths: null }],
      }),
    });
    renderAt('/vermogen');
    await hero();
    expect(within(screen.getByRole('region', { name: 'Beleggen' })).getAllByRole('link')).toHaveLength(1);
    expect(within(screen.getByRole('region', { name: 'Sparen' })).getAllByRole('link')).toHaveLength(4);
    expect(row(/Pensioenfonds/).getAttribute('href')).toBe('/rekeningen/6');
    expect(text(row(/Pensioenfonds/))).toBe('Pensioenfonds€ 1.200,00Bijgewerkt 2 okt+€ 100,00 · + 9,1 %');
    expect(text(row(/Spaarrekening/))).toBe('Spaarrekening€ 12.900,00Geschat · 2 overschrijvingen sinds 2 okt+€ 300,00 rente');
    expect(text(row(/Reserve/))).toBe('Reserve€ 4.200,00Bijgewerkt 2 okt−€ 12,00 rente');
    expect(text(row(/Bankspaarpot/))).toBe('Bankspaarpot€ 1.968,82Argenta · vandaag 04:02rente onbekend');
    expect(text(row(/Vakantiepot/))).toBe('Vakantiepot€ 0,00Nog geen saldo');
  });

  it('gives an investment per ETF its value, the day of the prices and its growth', async () => {
    const figures = { value: 148000, total: 24705, totalUnknown: false, percentTenths: 182 };
    const w = (): Wealth => ({ ...NO_WEALTH, value: 148000, from: '2026-02-02', points: [{ date: '2026-11-18', value: 148000, own: 123295 }], accounts: [{ id: 8, ...figures }], investments: { ...figures, growth: 24705, unknown: false } });
    stubApi({ accounts: [ETFS], wealth: w });
    const first = renderAt('/vermogen');
    await hero();
    expect(text(row(/Effectenrekening/))).toBe('Effectenrekening€ 1.480,00Waarde op 17 nov+€ 247,05 · + 18,2 %');
    first.unmount();

    stubApi({ accounts: [{ ...ETFS, balance: 0, balanceDate: null }], wealth: () => ({ ...NO_WEALTH, accounts: [{ id: 8, value: 0, total: 0, totalUnknown: false, percentTenths: null }] }) });
    renderAt('/vermogen');
    await hero();
    expect(text(row(/Effectenrekening/))).toBe('Effectenrekening€ 0,00Nog geen aankopen');
    expect((await grown()).getByText('Open je belegging en voeg je eerste aankoop toe. Daarna zie je hier hoeveel ze groeit.')).toBeTruthy();
  });

  it('says a loss with a minus and a word', async () => {
    stubApi({
      accounts: [FONDS],
      wealth: (_scope, period) => ({
        ...wealth('alles', period),
        growth: -5000,
        investments: { value: 120000, growth: -5000, total: -5000, unknown: false, totalUnknown: false, percentTenths: -40 },
        savings: { value: 0, growth: 0, total: 0, unknown: false, totalUnknown: false },
        accounts: [{ id: 6, value: 120000, total: -5000, totalUnknown: false, percentTenths: -40 }],
      }),
    });
    renderAt('/vermogen');
    const box = await grown();
    expect(box.getByText('in 1 jaar verloren, los van wat je zelf inlegde')).toBeTruthy();
    // Nothing about interest without a savings account.
    expect(figures('.rkd-stat')).toEqual(['Zelf ingelegd+€ 3.790,00', 'Koersverlies−€ 50,00']);
    expect(figures('.hero-tile')).toEqual(['Beleggen€ 1.200,00−€ 50,00 verlies · − 4,0 %']);
    expect(text(row(/Pensioenfonds/))).toContain('−€ 50,00 verlies · − 4,0 %');
  });

  it('says that the interest is unknown instead of 0 while a balance has no own money filled in', async () => {
    stubApi({
      accounts: [SPAAR],
      wealth: (scope, period) => ({
        ...wealth(scope, period),
        growth: 0,
        unknown: true,
        investments: { value: 0, growth: 0, total: 0, unknown: false, totalUnknown: false, percentTenths: null },
        savings: { value: 1290000, growth: 0, total: 0, unknown: true, totalUnknown: true },
        accounts: [{ id: 2, value: 1290000, total: 0, totalUnknown: true, percentTenths: null }],
      }),
    });
    renderAt('/vermogen');
    const box = await grown();
    expect(figures('.hero-tile')).toEqual(['Sparen€ 12.900,00rente onbekend']);
    expect(text(row(/Spaarrekening/))).toContain('sinds 2 oktrente onbekend');
    expect(box.getByText('groei onbekend')).toBeTruthy();
    expect(figures('.rkd-stat')).toEqual(['Zelf ingelegd+€ 3.790,00', 'Renteonbekend']);
    expect(document.body.textContent).not.toContain('€ 0,00');
  });

  // € 12.000 on 3 June, € 12.500 on 2 October with nothing filled in, € 12.936 on 18 November with € 400 own.
  it('says that growth is only partly known, and gives no percentage of it', async () => {
    const pot: Account = { ...SPAAR, balance: 1293600, balanceDate: '2026-11-18', estimate: null };
    stubApi({
      accounts: [pot, FONDS],
      wealth: (scope, period) => ({
        ...wealth(scope, period),
        from: '2026-06-03',
        value: 1413600,
        own: 1400000,
        growth: 13600,
        total: 13600,
        unknown: true,
        totalUnknown: true,
        investments: { value: 120000, growth: 10000, total: 10000, unknown: false, totalUnknown: true, percentTenths: 91 },
        savings: { value: 1293600, growth: 3600, total: 3600, unknown: true, totalUnknown: true },
        accounts: [
          { id: 2, value: 1293600, total: 3600, totalUnknown: true, percentTenths: null },
          { id: 6, value: 120000, total: 10000, totalUnknown: true, percentTenths: 91 },
        ],
      }),
    });
    renderAt('/vermogen');
    const box = await grown();
    expect(figures('.hero-tile')).toEqual(['Beleggen€ 1.200,00+€ 100,00 · deels onbekend', 'Sparen€ 12.936,00+€ 36,00 rente · deels onbekend']);
    expect(text(row(/Spaarrekening/))).toBe('Spaarrekening€ 12.936,00Bijgewerkt 18 nov+€ 36,00 rente · deels onbekend');
    expect(text(row(/Pensioenfonds/))).toContain('+€ 100,00 · deels onbekend');
    expect(text(box.getByText('+€ 136,00').parentElement!)).toBe('Gegroeid+€ 136,00sinds 3 juni 2026, zonder wat je zelf inlegdedeels onbekend');
    // Over the period the fund is known.
    expect(figures('.rkd-stat').slice(1)).toEqual(['Koerswinst+€ 100,00', 'Rente+€ 36,00deels onbekend']);
  });

  it('says nothing about growth while no account of a kind has an amount', async () => {
    stubApi({ accounts: [{ ...NEW_MANUAL }], wealth: (_scope, period) => ({ ...NO_WEALTH, period, accounts: [{ id: 7, value: 0, total: 0, totalUnknown: false, percentTenths: null }] }) });
    renderAt('/vermogen');
    await hero();
    expect(figures('.hero-tile')).toEqual(['Sparen€ 0,00']);
  });

  it('gives no price gain while no investment has an amount', async () => {
    const fund: Account = { ...FONDS, balance: 0, balanceDate: null };
    stubApi({ accounts: [SPAAR, fund], wealth: (scope, period) => ({ ...wealth(scope, period), investments: NO_WEALTH.investments }) });
    renderAt('/vermogen');
    await grown();
    expect(figures('.rkd-stat-label')).toEqual(['Zelf ingelegd', 'Rente']);
  });

  it('says "Samen ingelegd" when all of it is shared, under Gedeeld and under Alles', async () => {
    const shared: Account = { ...SPAAR, kind: 'shared', members: GEDEELD.members };
    const onlyShared = (scope: Scope, period: GrowthPeriod): Wealth => ({ ...wealth(scope, period), accounts: TOTALS.accounts.slice(scope === 'gedeeld' ? 1 : 0) });
    stubApi({ accounts: [FONDS, shared], wealth: onlyShared });
    const first = renderAt('/vermogen');
    expect((await grown()).getByText('in 1 jaar, zonder wat je zelf inlegde')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gedeeld' }));
    await screen.findByText('in 1 jaar, zonder wat jullie samen inlegden');
    first.unmount();

    stubApi({ accounts: [shared], wealth: (scope, period) => ({ ...wealth(scope, period), accounts: TOTALS.accounts.slice(1) }) });
    renderAt('/vermogen');
    const box = await grown();
    expect(await box.findByText('in 1 jaar, zonder wat jullie samen inlegden')).toBeTruthy();
    expect(figures('.rkd-stat')[0]).toBe('Samen ingelegd+€ 3.790,00');
    expect(figures('.legend > span')).toEqual(['Waarde', 'Samen ingelegd', 'Groei']);
  });

  it('asks for a first amount while no account has one', async () => {
    const fund: Account = { ...FONDS, balance: 0, balanceDate: null };
    stubApi({ accounts: [fund], wealth: (_scope, period) => ({ ...wealth('alles', period), from: null, growth: 0, points: [], accounts: [{ id: 6, value: 0, total: 0, totalUnknown: false, percentTenths: null }] }) });
    renderAt('/vermogen');
    const box = await grown();
    expect(box.getByText('Open een rekening en vul in hoeveel erop staat. Daarna zie je hier hoeveel het groeit.')).toBeTruthy();
    expect(box.queryByRole('img')).toBeNull();
    expect(text(row(/Pensioenfonds/))).toBe('Pensioenfonds€ 0,00Nog geen waarde');
  });

  it('without savings or investments it explains both and leads to the form', async () => {
    stubApi({ accounts: [ZICHT, GEDEELD] });
    renderAt('/vermogen');
    const empty = within(await screen.findByRole('region', { name: 'Nog geen spaargeld of beleggingen' }));
    expect(empty.getByText(/rente/)).toBeTruthy();
    expect(empty.getByText(/ETF/)).toBeTruthy();
    // The one of the empty state, and no second one in the header.
    const add = screen.getByRole('link', { name: 'Rekening toevoegen' });
    expect(add.getAttribute('href')).toBe(ADD);
    fireEvent.click(add);
    expect(await screen.findByRole('dialog', { name: 'Handmatige rekening' })).toBeTruthy();
  });

  it('says that another scope has them, instead of the full empty state', async () => {
    stubApi({ accounts: BOTH, wealth: (scope, period) => (scope === 'gedeeld' ? { ...wealth(scope, period), accounts: [] } : wealth(scope, period)) });
    renderAt('/vermogen');
    await hero();
    fireEvent.click(screen.getByRole('button', { name: 'Gedeeld' }));
    expect(await screen.findByText('Nog geen gedeelde spaarrekening')).toBeTruthy();
    expect(screen.getByText('Je andere spaargeld en beleggingen staan bij Alles.')).toBeTruthy();
    expect(screen.queryByText('Nog geen spaargeld of beleggingen')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Rekening toevoegen' }).length).toBeGreaterThan(0);
  });

  it('gives an error with a way to try again', async () => {
    const api = stubApi({ accounts: BOTH, wealth });
    api.wealth.mockRejectedValueOnce(new Error('weg'));
    renderAt('/vermogen');
    fireEvent.click(await screen.findByRole('button', { name: /Opnieuw/ }));
    expect((await hero()).getByText('€ 14.100,00')).toBeTruthy();
  });
});

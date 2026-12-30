// The page of an investment kept per ETF or share: what each one is worth and earned, its purchases and sales, and why a price stands still.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, browser, NETWORK_MESSAGE } from '../lib/api';
import type { Account, Growth, Position, Positions, Trade } from '../lib/types';
import { ETFS, HOLDINGS, NO_GROWTH, POSITION, renderAt, SAXO, SOLD, stubApi } from '../test/helpers';

/** The account of `HOLDINGS`, that began on 2 February: € 1.480,00 now, € 247,05 earned with the ETF that was sold. */
const growth: Partial<Growth> = {
  from: '2026-02-02',
  value: 148000,
  own: 123295,
  growth: 24705,
  total: 24705,
  percentTenths: 182,
  points: [
    { date: '2026-02-02', value: 125000, own: 125295 },
    { date: '2026-11-18', value: 148000, own: 123295 },
  ],
};
const held = (id: number, name: string, extra: Partial<Position> = {}): Position => ({ ...POSITION, id, name, trades: [{ ...POSITION.trades[0], id: id * 100 }], ...extra });
const holdings = (positions: Position[], prices: Partial<Positions['prices']> = {}) => ({ positions, prices: { ...HOLDINGS.prices, ...prices } });

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replaceAll('\u00a0', ' ');
const hero = () => document.querySelector('.rkd-hero')!;
const notice = () => document.querySelector('.notice');
const card = async () => within((await screen.findByRole('heading', { name: 'Posities' })).closest('section') as HTMLElement);
const row = (name: string) => screen.getByRole('button', { name: new RegExp('^' + name) });
const rows = () => [...document.querySelectorAll('.rkb-row')].map(text);
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function open(s: Parameters<typeof stubApi>[0] = {}) {
  const api = stubApi({ accounts: [ETFS], growth, ...s });
  renderAt('/rekeningen/8');
  await card();
  return api;
}
/** "Aankoop toevoegen", filled in with one piece of an ETF that is there. The tap gives the button no focus, as in Safari. */
async function fillIn() {
  tap('Aankoop toevoegen');
  const form = within(await screen.findByRole('dialog', { name: 'Aankoop toevoegen' }));
  fireEvent.click(form.getByRole('combobox', { name: 'ETF of aandeel' }));
  fireEvent.click(screen.getByRole('option', { name: 'Fonds Wereld' }));
  for (const [label, value] of [['Aantal', '1'], ['Prijs per stuk', '119'], ['Kosten', '0']]) fireEvent.change(form.getByLabelText(label), { target: { value } });
  return form;
}
const save = (form: ReturnType<typeof within>) => fireEvent.click(form.getByRole('button', { name: 'Toevoegen' }));
/** The form of the first purchase of an ETF. */
async function edit(name = 'Fonds Wereld', trade = /^2 feb 2026/) {
  fireEvent.click(row(name));
  tap(trade);
  return screen.findByRole('dialog');
}
/** The question before that purchase goes. */
async function askDelete() {
  await edit();
  tap('Aankoop verwijderen');
  return within(await screen.findByRole('dialog', { name: 'Aankoop verwijderen?' }));
}
afterEach(() => vi.useRealTimers());

describe('Rekening · an investment per ETF', () => {
  it('shows what it is worth and earned, on top and per ETF, without a balance to type', async () => {
    const api = await open();
    await waitFor(() => expect(text(hero())).toContain('+ 18,2 %'));
    expect(text(hero())).toBe('Effectenrekening1 positiePersoonlijk · alleen jijBelegging · per ETF of aandeelWaarde · slotkoers 17 nov€ 1.480,00+ 18,2 %+€ 247,05 groei sinds het begin');
    expect(rows()[0]).toBe('Fonds Wereld€ 1.480,0012,5 stuks · € 118,40slotkoers 17 novgroei +€ 227,05 · + 18,1 %');
    expect(within(screen.getByRole('heading', { name: 'Groei' }).closest('section')!).getAllByText('+€ 247,05')).toHaveLength(2);
    expect(screen.queryByText(/bijwerken|Laatst bijgewerkt|Handmatig/)).toBeNull();
    expect(api.balances).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });

  it('takes the value of the server, also when the pieces at the last price are something else', async () => {
    // A split: 12,5 pieces more, which wait for the first new price.
    await open({ holdings: holdings([held(1, 'Fonds Wereld', { quantity: 25000000 })]) });
    expect(rows()[0]).toContain('€ 1.480,0025 stuks · € 118,40');
  });

  it('opens an ETF: its ISIN, what you put in, and its purchases, the last one first', async () => {
    const more: Trade = { ...POSITION.trades[0], id: 14, date: '2026-10-14', quantity: 1000000, price: 1105000, amount: 11050, costs: 100 };
    await open({ holdings: holdings([{ ...POSITION, quantity: 13500000, own: 136445, trades: [...POSITION.trades, more] }]) });
    const button = row('Fonds Wereld');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('XS0000000009')).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const detail = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect([...detail.querySelectorAll('dl > div')].map(text)).toEqual(['ISINXS0000000009', 'Zelf ingelegd, met kosten€ 1.364,45', 'Gemiddeld per stuk€ 101,07']);
    expect(within(detail).getAllByRole('listitem').map(text)).toEqual(['14 okt 2026 · 1 × € 110,50€ 111,50', '2 feb 2026 · 12,5 × € 100,00€ 1.252,95']);
    // A narrow line breaks before the pieces, never between them and their price.
    expect(within(detail).getAllByRole('listitem')[1].textContent).toContain('2 feb 2026 · 12,5\u00a0×\u00a0€\u00a0100,00');
    fireEvent.click(button);
    expect(screen.queryByText('XS0000000009')).toBeNull();
  });

  it('calls own money after a sale what it is, and gives no average then', async () => {
    const sale: Trade = { id: 15, kind: 'sell', date: '2026-06-02', quantity: 10000000, price: 1500000, amount: 150000, costs: 300, origin: 'typed' };
    await open({ holdings: holdings([{ ...POSITION, quantity: 2500000, own: -24405, trades: [...POSITION.trades, sale] }]) });
    fireEvent.click(row('Fonds Wereld'));
    expect([...document.querySelectorAll('.rkb-detail dl > div')].map(text)).toEqual(['ISINXS0000000009', 'Ingelegd min verkocht, met kosten−€ 244,05']);
    // What the sale brought in, after costs.
    expect(screen.getAllByRole('button', { name: /×/ }).map(text)).toEqual(['Verkoop · 2 jun 2026 · 10 × € 150,00€ 1.497,00', '2 feb 2026 · 12,5 × € 100,00€ 1.252,95']);
  });

  it('keeps what was sold under "Verkocht", with what it earned', async () => {
    await open();
    const sold = within(screen.getByRole('heading', { name: 'Verkocht' }).parentElement!);
    expect(text(sold.getByRole('button'))).toBe('Fonds VerkochtVerkocht op 2 jun 2026groei +€ 20,00 · + 20,0 %');
    fireEvent.click(sold.getByRole('button'));
    expect(sold.getAllByRole('listitem').slice(1).map(text)).toEqual(['Verkoop · 2 jun 2026 · 1 × € 120,00€ 120,00', '2 mrt 2026 · 1 × € 100,00€ 100,00']);
  });

  it('says a loss with a minus and a word, puts the largest first, and does not fall over one without a price', async () => {
    const unpriced = held(3, 'Fonds Zonder', { isin: null, price: null, priceDate: null, closeDate: null, priced: false, value: 5000, own: 5000, growth: 0, percentTenths: null });
    await open({ holdings: holdings([unpriced, held(4, 'Fonds Twee', { quantity: 1000000, value: 9540, growth: -460, percentTenths: -46 }), POSITION]) });
    expect(rows()).toEqual([
      'Fonds Wereld€ 1.480,0012,5 stuks · € 118,40slotkoers 17 novgroei +€ 227,05 · + 18,1 %',
      'Fonds Twee€ 95,401 stuk · € 118,40slotkoers 17 novgroei −€ 4,60 verlies · − 4,6 %',
      'Fonds Zonder€ 50,0012,5 stuksgroei € 0,00',
    ]);
    fireEvent.click(row('Fonds Zonder'));
    expect(text(hero())).toContain('3 posities');
  });

  it('says under a chart that starts earlier from when there are closing prices', async () => {
    const api = await open({ growth: { ...growth, pricesFrom: '2025-12-25' } });
    // The account began after it: nothing to say.
    await screen.findByText('Zelf ingelegd', { selector: '.rkd-stat-label' });
    expect(screen.queryByText(/kent Saldo alleen/)).toBeNull();
    api.growth.mockResolvedValue({ ...NO_GROWTH, ...growth, period: 'all', from: '2024-05-02', pricesFrom: '2025-12-25' });
    fireEvent.click(screen.getByRole('radio', { name: 'Alles' }));
    expect(await screen.findByText('Vóór 25 december 2025 kent Saldo alleen je aankoopprijzen.')).toBeTruthy();
  });

  it('asks for the first purchase with one button', async () => {
    const empty: Account = { ...ETFS, balance: 0, balanceDate: null };
    await open({ accounts: [empty], growth: {}, holdings: holdings([], { newest: null, since: null, configured: false, outcome: null }) });
    expect(text(hero())).toContain('Geen posities');
    expect(await screen.findByText('Na je eerste aankoop zie je hier hoeveel je belegging groeit.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Aankoop toevoegen' })).toBeNull();
    // Nothing is held, so no price stands still.
    expect(notice()).toBeNull();
    tap('Eerste aankoop toevoegen');
    expect(await screen.findByRole('dialog', { name: 'Aankoop toevoegen' })).toBeTruthy();
  });

  it('gives who may not edit the purchases without a button', async () => {
    await open({ accounts: [{ ...ETFS, role: 'member', permission: 'read' }] });
    fireEvent.click(row('Fonds Wereld'));
    expect(text((await card()).getAllByRole('listitem')[1])).toBe('2 feb 2026 · 12,5 × € 100,00€ 1.252,95');
    const names = (await card()).getAllByRole('button').map((b) => text(b).slice(0, 14));
    expect(names).toEqual(['Fonds Wereld€ ', 'Fonds Verkocht']);
  });

  it('says what goes with the account when you delete it', async () => {
    await open();
    expect(screen.getByText('De rekening en al haar aankopen en verkopen worden gewist.')).toBeTruthy();
    tap('Rekening verwijderen');
    expect(text(await screen.findByRole('dialog'))).toContain('De rekening en al haar aankopen en verkopen worden gewist. Dit kan je niet ongedaan maken.');
  });
});

describe('Rekening · linked to Saxo', () => {
  const AGAIN = 'Saxo vraagt om je opnieuw aan te melden';
  const GOES = 'De koppeling met Saxo gaat ook weg, met je App Key, je App Secret en je aanmelding.';
  const titles = () => [...document.querySelectorAll('.rkd-head .notice-title')].map(text);

  it('asks to sign in again when the session has ended, right there, before anything else about Saxo', async () => {
    const go = vi.spyOn(browser, 'go').mockImplementation(() => undefined);
    const api = await open({ saxo: { ...SAXO, state: 'ended', fetchError: 'offline', fetching: true } });
    expect(titles()).toEqual([AGAIN]);
    tap('Aanmelden bij Saxo');
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://saxo.example.com/aanmelden'));
    expect(api.saxoLogin.mock.calls).toEqual([[undefined]]);
  });

  it('asks the same with a new key that was never signed in with: nothing comes in until then', async () => {
    await open({ saxo: { ...SAXO, state: 'new' } });
    expect(titles()).toEqual([AGAIN]);
  });

  it('says that Saxo was not reachable before it says that it fetches, and nothing when all is well', async () => {
    await open({ saxo: { ...SAXO, fetchError: 'offline', fetching: true } });
    expect(titles()).toEqual(['Saxo was niet bereikbaar']);
    cleanup();
    await open({ saxo: SAXO });
    expect(titles()).toEqual([]);
  });

  it('follows a fetch: the rows, the value and the growth come along, and then it stops asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await open({ saxo: { ...SAXO, fetching: true }, holdings: holdings([]) });
    expect(titles()).toEqual(['Saldo haalt je aankopen en verkopen op bij Saxo']);
    await waitFor(() => expect(api.growth).toHaveBeenCalledTimes(1));
    // First the link: once it says that the fetch is over, what that brought is in the rows asked after it.
    expect(api.saxo.mock.invocationCallOrder[0]).toBeLessThan(api.positions.mock.invocationCallOrder[0]);
    api.saxo.mockResolvedValue(SAXO);
    api.positions.mockResolvedValue(holdings([POSITION]));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(api.growth).toHaveBeenCalledTimes(2));
    expect(titles()).toEqual([]);
    const asked = api.saxo.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(api.saxo).toHaveBeenCalledTimes(asked);
  });

  it('never asks to type a purchase', async () => {
    await open({ saxo: SAXO });
    expect(screen.queryByRole('button', { name: 'Aankoop toevoegen' })).toBeNull();
    cleanup();
    await open({ saxo: SAXO, holdings: holdings([]) });
    expect(screen.getByText('Nog geen aankopen. Ze komen vanzelf binnen van Saxo.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /aankoop/i })).toBeNull();
  });

  it('names what was left out below the positions, closed', async () => {
    await open({ saxo: { ...SAXO, skipped: ['Fonds Oost (Option)'] } });
    const details = screen.getByText('Niet overgenomen uit Saxo (1)').closest('details')!;
    expect(details.open).toBe(false);
    expect(text(details)).toContain('Fonds Oost (Option)');
    expect(document.getElementById('posities')!.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says before you delete the account that the link goes too', async () => {
    await open({ saxo: SAXO });
    expect(screen.getByText(/^De rekening en al haar/).textContent).toContain(GOES);
    tap('Rekening verwijderen');
    expect(text(await screen.findByRole('dialog'))).toContain(GOES);
  });

  it.each([
    ['after unlinking', { state: null, skipped: ['Fonds Oost (Option)'], fetchError: 'offline' as const }],
    ['when the link feeds another account', { state: 'ended' as const, accountId: 99 }],
  ])('is an account like any other %s', async (_, saxo) => {
    await open({ saxo: { ...SAXO, ...saxo } });
    expect(titles()).toEqual([]);
    expect(screen.queryByText(/^Niet overgenomen/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Aankoop toevoegen' })).toBeTruthy();
    expect(text(document.querySelector('.rkd-page'))).not.toContain('Saxo');
    tap('Rekening verwijderen');
    expect(text(await screen.findByRole('dialog'))).not.toContain('Saxo');
  });
});

describe('Rekening · why a price stands still', () => {
  const old = { price: 1184000, priceDate: '2026-11-03', closeDate: '2026-11-03' };
  const STALE = 'Geen nieuwe koers sinds 3 nov';

  it('names the ETF without a new price for more than 6 days, and only while you hold it', async () => {
    // 12 November is 6 days ago: a long weekend.
    await open({ holdings: holdings([held(1, 'Fonds Oud', old), held(2, 'Fonds Weekend', { priceDate: '2026-11-12', closeDate: '2026-11-12' }), { ...SOLD, ...old }]) });
    expect(rows().map((r) => r.includes(STALE))).toEqual([true, false, false]);
    expect(rows()[1]).toContain('slotkoers 12 nov');
    expect(notice()).toBeNull();
  });

  it('says it once when none of them has a new price', async () => {
    await open({ holdings: holdings([held(1, 'Fonds Oud', old), held(2, 'Fonds Ouder', { priceDate: '2026-11-02', closeDate: '2026-11-02' })], { newest: '2026-11-03' }) });
    expect(text(notice())).toBe(STALE);
    expect(rows().map((r) => r.includes('Geen nieuwe'))).toEqual([false, false]);
    expect(rows()[1]).toContain('slotkoers 2 nov');
  });

  it('calls a price that is your own what it is', async () => {
    const own = held(1, 'Fonds Wereld', { price: 1190000, priceDate: '2026-11-18' });
    await open({ accounts: [{ ...ETFS, balanceDate: '2026-11-18' }], holdings: holdings([own, held(2, 'Fonds Oud', { ...old, priceDate: '2026-11-18' })]) });
    expect(rows()[0]).toContain('€ 119,00jouw prijs van 18 nov');
    expect(rows()[1]).toContain('jouw prijs van 18 nov' + STALE);
    expect(text(hero())).toContain('Waarde op 18 nov€');
  });

  it.each([
    [{ outcome: 'key' as const }, 'De koersdienst weigert je sleutelVervang hem om weer koersen te krijgen.', true],
    [{ outcome: 'limit' as const }, 'Daglimiet van de koersdienst bereiktSaldo haalt de rest de volgende nacht op.', false],
    [{ configured: false, outcome: null }, 'Je hebt geen sleutel voor koersenZonder sleutel haalt Saldo geen nieuwe koersen op.', true],
  ])('says it at once when the key or the limit is the reason: %o', async (prices, says, links) => {
    await open({ holdings: holdings([POSITION], prices) });
    const link = 'Naar Koersen in Instellingen';
    expect(text(notice())).toBe(says + (links ? link : ''));
    if (links) expect(screen.getByRole('link', { name: link }).getAttribute('href')).toBe('/instellingen/koersen');
    else expect(screen.queryByRole('link', { name: link })).toBeNull();
  });

  it('says that the service was not reachable only when prices are behind, and nothing before the first night', async () => {
    const api = await open({ holdings: holdings([POSITION], { outcome: 'offline' }) });
    expect(notice()).toBeNull();
    api.positions.mockResolvedValue(holdings([held(1, 'Fonds Oud', old)], { outcome: 'offline', newest: '2026-11-03' }));
    fireEvent.click(within(await edit()).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(text(notice())).toBe(STALE + 'De koersdienst was niet bereikbaar. Saldo probeert het later opnieuw.'));
  });
});

describe('Rekening · changing the purchases', () => {
  const loads = (api: ReturnType<typeof stubApi>) => [api.positions, api.growth, api.accounts].map((f) => f.mock.calls.length);

  it('adds a purchase with the ETFs of the account, on the day of the server, and loads everything again', async () => {
    const api = await open({ growth: { ...growth, today: '2026-11-19' } });
    await waitFor(() => expect(text(hero())).toContain('groei'));
    const before = loads(api);
    tap('Aankoop toevoegen');
    const form = within(await screen.findByRole('dialog', { name: 'Aankoop toevoegen' }));
    expect((form.getByLabelText('Datum') as HTMLInputElement).value).toBe('2026-11-19');
    fireEvent.click(form.getByRole('combobox', { name: 'ETF of aandeel' }));
    expect(screen.getAllByRole('option').map(text)).toEqual(['Kies een ETF of aandeel', 'Fonds Wereld', 'Fonds Verkocht', 'Nieuwe ETF of nieuw aandeel']);
    fireEvent.click(screen.getByRole('option', { name: 'Fonds Wereld' }));
    for (const [label, value] of [['Aantal', '1'], ['Prijs per stuk', '119'], ['Kosten', '0']]) fireEvent.change(form.getByLabelText(label), { target: { value } });
    api.positions.mockResolvedValue(holdings([{ ...POSITION, value: 159900 }]));
    api.accounts.mockResolvedValue([{ ...ETFS, balance: 159900 }]);
    fireEvent.click(form.getByRole('button', { name: 'Toevoegen' }));
    await waitFor(() => expect(rows()[0]).toContain('€ 1.599,00'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(text(hero())).toContain('€ 1.599,00');
    expect(loads(api)).toEqual(before.map((n) => n + 1));
  });

  it('opens a purchase to change it, and says how to correct its ISIN', async () => {
    const api = await open();
    const form = within(await edit());
    expect(form.getByRole('heading', { name: 'Aankoop wijzigen' })).toBeTruthy();
    expect(form.getByText('Klopt de ISIN niet? Verwijder dan deze aankoop en typ ze opnieuw.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateTrade).toHaveBeenCalledWith(11, expect.anything()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.positions).toHaveBeenCalledTimes(2);
  });

  it('never puts a new value beside old rows: when only the accounts fail it says so and asks again', async () => {
    const api = await open({ holdings: holdings([POSITION]) });
    const form = await fillIn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.accounts.mockRejectedValueOnce(new ApiError(0, 'network', NETWORK_MESSAGE)).mockResolvedValue([{ ...ETFS, balance: 159900 }]);
    api.positions.mockResolvedValue(holdings([{ ...POSITION, value: 159900 }]));
    save(form);
    expect(await screen.findByText('Je posities bijwerken lukt niet')).toBeTruthy();
    expect([text(hero()).includes('€ 1.480,00'), rows()[0].includes('€ 1.480,00')]).toEqual([true, true]);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await waitFor(() => expect(rows()[0]).toContain('€ 1.599,00'));
    expect(text(hero())).toContain('€ 1.599,00');
    expect(screen.queryByText('Je posities bijwerken lukt niet')).toBeNull();
  });

  it.each([
    ['another value', { value: 159900, own: 137195 }],
    ['the same value and other costs', { own: 125395, growth: 22605 }],
  ])('shows no growth on top while it is that of before: %s', async (_, now) => {
    const api = await open({ holdings: holdings([POSITION]), growth: { ...growth, own: 125295, growth: 22705, total: 22705 } });
    await waitFor(() => expect(text(hero())).toContain('+€ 227,05 groei'));
    const next = { ...POSITION, ...now };
    const form = await fillIn();
    api.accounts.mockResolvedValue([{ ...ETFS, balance: next.value }]);
    api.positions.mockResolvedValue(holdings([next]));
    api.growth.mockRejectedValueOnce(new ApiError(500, 'internal', 'Er ging iets mis.'));
    save(form);
    const failed = await screen.findByText('Er ging iets mis.');
    await waitFor(() => expect(text(hero())).not.toMatch(/groei|%/));
    api.growth.mockResolvedValue({ ...NO_GROWTH, ...growth, value: next.value, own: next.own, growth: next.growth, total: next.growth });
    fireEvent.click(within(failed.closest('section')!).getByRole('button', { name: 'Opnieuw proberen' }));
    await waitFor(() => expect(text(hero())).toContain(' groei sinds het begin'));
  });

  it('puts the focus back on the button, and on the title when that button was for the first purchase', async () => {
    const api = await open({ holdings: holdings([]) });
    tap('Eerste aankoop toevoegen');
    const first = within(await screen.findByRole('dialog', { name: 'Aankoop toevoegen' }));
    fireEvent.change(first.getByLabelText('ISIN'), { target: { value: 'IE00B4L5Y983' } });
    await waitFor(() => expect(first.getByRole('status').textContent).toContain('iShares'));
    for (const [label, value] of [['Aantal', '1'], ['Prijs per stuk', '119'], ['Kosten', '0']]) fireEvent.change(first.getByLabelText(label), { target: { value } });
    api.positions.mockResolvedValue(holdings([POSITION]));
    save(first);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Posities' }));

    save(await fillIn());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Aankoop toevoegen' }));
  });

  it('asks before it deletes, and keeps the question open with the refusal of the server', async () => {
    const api = await open({ holdings: holdings([{ ...POSITION, trades: [...POSITION.trades, { ...POSITION.trades[0], id: 14, date: '2026-03-02' }] }]) });
    const ask = await askDelete();
    expect(ask.getByText(/2 feb 2026 · 12,5 × € 100,00 van Fonds Wereld/)).toBeTruthy();
    expect(ask.queryByText(/verdwijnt/)).toBeNull();
    expect(api.deleteTrade).not.toHaveBeenCalled();
    api.deleteTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Op 3 maart had je er 5.'));
    fireEvent.click(ask.getByRole('button', { name: 'Verwijderen' }));
    expect(text(await ask.findByRole('alert'))).toBe('Dat kan niet: dan verkocht je later meer dan je had. Op 3 maart had je er 5.');
    expect(api.positions).toHaveBeenCalledTimes(1);

    api.positions.mockResolvedValue(holdings([POSITION]));
    fireEvent.click(ask.getByRole('button', { name: 'Verwijderen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deleteTrade).toHaveBeenLastCalledWith(11);
    expect(screen.getByText('Aankoop verwijderd')).toBeTruthy();
    // The row that was tapped may be gone: the focus goes to the title of the card.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Posities' })));
    expect(loads(api).slice(0, 2)).toEqual([2, 2]);
  });

  it('stays open while it deletes, so a refusal is never lost', async () => {
    const api = await open();
    const ask = await askDelete();
    let refuse = (_: Error) => {};
    api.deleteTrade.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    fireEvent.click(ask.getByRole('button', { name: 'Verwijderen' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(() => new Promise((r) => setTimeout(r, 400)));
    refuse(new ApiError(400, 'invalid', 'Op 3 maart had je er 5.'));
    expect(text(await ask.findByRole('alert'))).toContain('Op 3 maart had je er 5.');
    fireEvent.click(ask.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Aankoop verwijderen?' })).toBeNull());
  });

  it('says that the ETF goes with its last purchase', async () => {
    await open();
    expect((await askDelete()).getByText('Het is de enige van Fonds Wereld, dus die verdwijnt ook uit je posities.')).toBeTruthy();
  });

  it('says that a purchase is gone when another device deleted it, and loads again', async () => {
    const api = await open();
    const gone = new ApiError(404, 'not_found', 'Aankoop of verkoop niet gevonden.');
    api.updateTrade.mockRejectedValueOnce(gone);
    const form = within(await edit());
    fireEvent.click(form.getByRole('button', { name: 'Opslaan' }));
    expect(await screen.findByText('Deze aankoop was al verwijderd')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(2));

    api.deleteTrade.mockRejectedValueOnce(gone);
    api.positions.mockResolvedValue(holdings([]));
    tap(/^2 feb 2026/);
    await screen.findByRole('dialog');
    tap('Aankoop verwijderen');
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Aankoop verwijderen?' })).getByRole('button', { name: 'Verwijderen' }));
    expect(await screen.findByRole('button', { name: 'Eerste aankoop toevoegen' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('loads the list again by itself when the answer to a purchase got lost', async () => {
    const api = await open({ holdings: holdings([POSITION]) });
    const form = await fillIn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lost = new ApiError(0, 'network', NETWORK_MESSAGE);
    api.addTrade.mockRejectedValueOnce(lost);
    api.positions.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
    fireEvent.click(form.getByRole('button', { name: 'Toevoegen' }));
    expect(text(await form.findByRole('alert'))).toBe('Saldo kreeg geen antwoord. Misschien is je aankoop toch bewaard. Sluit dit venster en kijk of ze bij Posities staat voor je ze opnieuw toevoegt.');
    // The list says that it may not be the last one, and stays.
    expect(await screen.findByText('Je posities bijwerken lukt niet')).toBeTruthy();
    expect(rows()).toHaveLength(1);

    api.positions.mockResolvedValue(holdings([{ ...POSITION, value: 159900 }]));
    const growths = api.growth.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText('Je posities bijwerken lukt niet')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await waitFor(() => expect(rows()[0]).toContain('€ 1.599,00'));
    expect(screen.queryByText('Je posities bijwerken lukt niet')).toBeNull();
    // What was asked while there was no connection comes along.
    await waitFor(() => expect(api.growth.mock.calls.length).toBe(growths + 1));
    // The form still has what was typed.
    expect((form.getByLabelText('Aantal') as HTMLInputElement).value).toBe('1');
    expect(api.addTrade).toHaveBeenCalledTimes(1);
  });
});

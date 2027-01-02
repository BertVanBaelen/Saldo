// The page of an investment kept per ETF or share: what each one is worth and earned, its purchases and sales, and why a price stands still.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, browser, NETWORK_MESSAGE } from '../lib/api';
import type { Account, Growth, Position, Positions, PriceLookup, Trade } from '../lib/types';
import { ETFS, FONDS, HOLDINGS, LOOKUP, NO_GROWTH, POSITION, renderAt, SAXO, SOLD, stubApi } from '../test/helpers';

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
      'Fonds Zonder€ 50,0012,5 stuksNog geen koers',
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
    const before = { ...ETFS, balance: 0 };
    const api = await open({ accounts: [before], saxo: { ...SAXO, fetching: true }, holdings: holdings([]) });
    expect(titles()).toEqual(['Saldo haalt je aankopen en verkopen op bij Saxo']);
    expect(text(hero())).toContain('€ 0,00');
    await waitFor(() => expect(api.growth).toHaveBeenCalledTimes(1));
    // First the link: once it says that the fetch is over, what that brought is in the rows asked after it.
    expect(api.saxo.mock.invocationCallOrder[0]).toBeLessThan(api.positions.mock.invocationCallOrder[0]);
    api.saxo.mockResolvedValue(SAXO);
    api.positions.mockResolvedValue(holdings([POSITION]));
    // The fetch ends between the list and the link: the value on top must not stay the one of before it.
    api.accounts.mockResolvedValueOnce([before]).mockResolvedValue([ETFS]);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(text(hero())).toContain('€ 1.480,00');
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

// ---------- What Saxo does not say: the price, a difference in pieces, and what something cost ----------

const LOST = new ApiError(0, 'network', NETWORK_MESSAGE);
// An ISIN that was looked up is remembered for the day: every test has its own ETF.
let lastId = 50;
const line = (extra: Partial<Trade>): Trade => ({ ...POSITION.trades[0], id: ++lastId * 100, costs: 0, origin: 'saxo', ...extra });
/** An ETF from Saxo: 12,5 pieces on both sides, and a price. */
const fromSaxo = (name: string, extra: Partial<Position> = {}) => held(++lastId, name, { brokerQuantity: 12500000, trades: [line({})], ...extra });
const UNPRICED: Partial<Position> = { isin: null, exchange: '', price: null, priceDate: null, closeDate: null, priced: false, value: 125000, own: 125000, growth: 0, percentTenths: null };
/** 60 pieces in Saldo and another number at Saxo. */
const sixty = (brokerQuantity: number, extra: Partial<Position> = {}) => fromSaxo('Fonds Wereld', { quantity: 60000000, brokerQuantity, ...extra });
const BEGIN: Partial<Trade> = { origin: 'opening', quantity: 100000000, price: 1065000, amount: 1065000 };
const linkedTo = (positions: Position[], s: Parameters<typeof stubApi>[0] = {}) => open({ saxo: SAXO, holdings: holdings(positions), ...s });
const detail = (name: string) => document.getElementById(row(name).getAttribute('aria-controls')!)!;
const lines = (name: string) => within(detail(name)).getAllByRole('listitem').map(text);
/** Opens an ETF and one of its forms. */
async function sheet(button: string | RegExp, name = 'Fonds Wereld') {
  if (row(name).getAttribute('aria-expanded') === 'false') fireEvent.click(row(name));
  tap(button);
  return within(await screen.findByRole('dialog'));
}
type Sheet = Awaited<ReturnType<typeof sheet>>;
const fill = (form: Sheet, label: string | RegExp, value: string) => fireEvent.change(form.getByLabelText(label), { target: { value } });
const press = (form: Sheet, name: string) => fireEvent.click(form.getByRole('button', { name }));
const problem = (form: Sheet, label: string | RegExp) => text(document.getElementById(form.getByLabelText(label).getAttribute('aria-describedby') ?? ''));
const figures = (form: Sheet) => [...form.getByText('Saxo telt').closest('dl')!.children].map(text);
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('Rekening · the ETFs of Saxo', () => {
  it('says "Nog geen koers" without a price or a result, and asks for one', async () => {
    const api = await linkedTo([fromSaxo('Fonds Zonder', UNPRICED), POSITION], { growth: { ...growth, value: 148000, total: 22705, totalUnknown: true } });
    expect(rows()).toEqual(['Fonds Wereld€ 1.480,0012,5 stuks · € 118,40slotkoers 17 novgroei +€ 227,05 · + 18,1 %', 'Fonds Zonder€ 1.250,0012,5 stuksNog geen koers']);
    // On top neither a percentage of a part.
    await waitFor(() => expect(text(hero())).toContain('€ 1.480,00+€ 227,05 groei sinds het begin · deels onbekend'));
    fireEvent.click(row('Fonds Zonder'));
    expect(within(detail('Fonds Zonder')).getByRole('button', { name: 'Koers kiezen' })).toBeTruthy();
    expect(text(detail('Fonds Zonder'))).toContain('telt mee voor wat je ervoor betaalde, zonder groei');
    // An ETF that you typed has its price by its own ISIN.
    fireEvent.click(row('Fonds Wereld'));
    expect(within(detail('Fonds Wereld')).queryByRole('button', { name: /koers/i })).toBeNull();
    // Nothing is asked before the form opens.
    expect(api.lookupPosition).not.toHaveBeenCalled();
  });

  it('says no growth on top when none is known', async () => {
    await linkedTo([fromSaxo('Fonds Zonder', { ...UNPRICED, value: 148000, own: 148000 })], { growth: { ...growth, value: 148000, own: 148000, growth: 0, total: 0, percentTenths: 0, unknown: true, totalUnknown: true } });
    await waitFor(() => expect(text(hero())).toMatch(/groei onbekend$/));
  });

  it('says a price for a sold ETF is missing too, beside what it earned', async () => {
    await linkedTo([{ ...SOLD, ...UNPRICED, value: 0, growth: 2000, own: -2000, percentTenths: 200, brokerQuantity: 0 }]);
    expect(rows()).toEqual(['Fonds VerkochtVerkocht op 2 jun 2026Nog geen koersgroei +€ 20,00 · + 20,0 %']);
    fireEvent.click(row('Fonds Verkocht'));
    expect(screen.getByRole('button', { name: 'Koers kiezen' })).toBeTruthy();
  });

  it('shows what Saxo counts more or less, and keeps such an ETF among those you hold', async () => {
    await linkedTo([
      sixty(120000000),
      fromSaxo('Fonds Nieuw', { quantity: 0, brokerQuantity: 10000000, value: 0, own: 0, growth: 0, percentTenths: null, trades: [] }),
      fromSaxo('Fonds Min', { quantity: -500000, brokerQuantity: 1000000, value: 0, own: 0, growth: 0, percentTenths: null, oversold: '2026-02-02', trades: [line({ kind: 'sell', quantity: 500000 })] }),
      fromSaxo('Fonds Gelijk'),
      { ...SOLD, brokerQuantity: 0 },
    ]);
    const list = (await card()).getAllByRole('list')[0];
    expect([...list.querySelectorAll('.rkb-name')].map(text)).toEqual(['Fonds Wereld', 'Fonds Gelijk', 'Fonds Nieuw', 'Fonds Min']);
    expect(rows().map((r) => /Saxo telt.*?(?=groei|$)/.exec(r)?.[0])).toEqual(['Saxo telt 120 stuks, Saldo 60', undefined, 'Saxo telt 10 stuks, Saldo 0', 'Saxo telt 1 stuk, Saldo −0,5', undefined]);
    expect(rows()[2]).toContain('Fonds Nieuw€ 0,000 stuks');
    // What is held, not what has a row.
    expect(text(hero())).toContain('2 posities');
    fireEvent.click(row('Fonds Nieuw'));
    expect(within(detail('Fonds Nieuw')).getByRole('button', { name: 'Verschil toevoegen' })).toBeTruthy();
    fireEvent.click(row('Fonds Gelijk'));
    expect(within(detail('Fonds Gelijk')).queryByRole('button', { name: 'Verschil toevoegen' })).toBeNull();
  });

  it('says no percentage when more was sold than Saldo saw bought, and what is missing', async () => {
    await linkedTo([
      fromSaxo('Fonds Min', { quantity: -500000, brokerQuantity: 0, value: 0, own: 0, growth: 0, percentTenths: 0, oversold: '2026-06-02' }),
      fromSaxo('Fonds Terug', { quantity: 12500000, own: 128000, oversold: '2026-06-02' }),
      // After unlinking: no difference shows it any more.
      { ...SOLD, value: 0, own: -2000, growth: 2000, percentTenths: 200, oversold: '2026-06-02' },
    ]);
    expect(rows()[1]).toMatch(/Saldo −0,5groei onbekend$/);
    expect(rows()[2]).toMatch(/groei \+€ 20,00 · deels onbekend$/);
    fireEvent.click(row('Fonds Terug'));
    expect(text(detail('Fonds Terug'))).not.toMatch(/ingelegd/i);
    fireEvent.click(row('Fonds Verkocht'));
    expect(text(detail('Fonds Verkocht'))).toContain('Op 2 juni 2026 verkocht je meer stuks dan Saldo had. Tot de ontbrekende aankoop erbij staat');
  });

  it('names each line, and never says that a piece cost € 0', async () => {
    await linkedTo([
      fromSaxo('Fonds Wereld', {
        trades: [
          line(BEGIN),
          line({ date: '2026-03-02', kind: 'sell', quantity: 1000000, price: 1100000, amount: 11000, costs: 100 }),
          line({ date: '2026-04-02', origin: 'difference', quantity: 60000000, price: 0, amount: 0 }),
          // What was paid is not what they were worth: no sum that is not right.
          line({ date: '2026-05-02', origin: 'difference', quantity: 2000000, price: 1200000, amount: 15000 }),
          line({ date: '2026-06-02', origin: 'difference', kind: 'sell', quantity: 3000000, price: 0, amount: 30000 }),
          line({ date: '2026-07-02', origin: 'typed', quantity: 4000000, price: 0, amount: 0 }),
        ],
      }),
    ]);
    fireEvent.click(row('Fonds Wereld'));
    expect(lines('Fonds Wereld')).toEqual([
      '2 jul 2026 · 4 stuks€ 0,00',
      'Verschil · 2 jun 2026 · −3 stuks€ 300,00',
      'Verschil · 2 mei 2026 · +2 stuks€ 150,00',
      'Verschil · 2 apr 2026 · +60 stuks€ 0,00',
      'Verkoop · 2 mrt 2026 · 1 × € 110,00€ 109,00',
      'Beginstand · 2 feb 2026 · 100 × € 106,50 · geschat€ 10.650,00',
    ]);
  });

  it('asks what was really paid for a "Beginstand" as long as it is an estimate', async () => {
    const ask = 'Betaald bedrag invullen';
    await linkedTo([fromSaxo('Fonds Wereld', { trades: [line(BEGIN)] }), fromSaxo('Fonds Echt', { trades: [line({ ...BEGIN, amount: 800000 })] }), fromSaxo('Fonds Leeg', { ...UNPRICED, value: 0, own: 0, trades: [line({ ...BEGIN, price: 0, amount: 0 })] })]);
    for (const name of ['Fonds Wereld', 'Fonds Echt', 'Fonds Leeg']) fireEvent.click(row(name));
    expect(within(detail('Fonds Wereld')).getByRole('button', { name: ask })).toBeTruthy();
    expect(text(detail('Fonds Wereld'))).toContain('Wat Saxo doorgeeft, begint op 2 februari 2026');
    // Typed: no estimate any more, and the price of that day is not what was paid.
    expect(lines('Fonds Echt')).toEqual(['Beginstand · 2 feb 2026 · 100 stuks€ 8.000,00']);
    expect(within(detail('Fonds Echt')).queryByRole('button', { name: ask })).toBeNull();
    // Without a price there is nothing to estimate with, and nothing to take an average of.
    expect(lines('Fonds Leeg')).toEqual(['Beginstand · 2 feb 2026 · 100 stuks · nog geen schatting']);
    expect(within(detail('Fonds Leeg')).getByRole('button', { name: ask })).toBeTruthy();
    expect(text(detail('Fonds Leeg'))).not.toContain('Gemiddeld');
    // It counts for nothing yet, not for what was paid.
    expect(text(detail('Fonds Leeg'))).toContain('Je beginstand telt nog voor € 0 mee, tot je een koers kiest of het bedrag invult.');
    expect(text(detail('Fonds Leeg'))).not.toContain('wat je ervoor betaalde');
    cleanup();
    // Priced by a later purchase of Saxo: it does count, also while no price is linked.
    await linkedTo([fromSaxo('Fonds Later', { ...UNPRICED, trades: [line(BEGIN)] })]);
    fireEvent.click(row('Fonds Later'));
    expect(text(detail('Fonds Later'))).not.toContain('€ 0 mee');
  });

  it('gives who may not edit the facts without a button', async () => {
    await linkedTo([sixty(120000000, { ...UNPRICED, trades: [line(BEGIN)] })], { accounts: [{ ...ETFS, role: 'member', permission: 'read' }] });
    expect(rows()[0]).toContain('Nog geen koersSaxo telt 120 stuks, Saldo 60');
    fireEvent.click(row('Fonds Wereld'));
    expect(within(detail('Fonds Wereld')).queryAllByRole('button')).toEqual([]);
    expect(lines('Fonds Wereld')[0]).toContain('geschat');
  });

  it('keeps the price and the lines of Saxo after unlinking, without a difference', async () => {
    const api = await linkedTo([fromSaxo('Fonds Wereld', { ...UNPRICED, brokerQuantity: null })], { saxo: { ...SAXO, state: null } });
    const form = await sheet('Koers kiezen');
    await form.findByText(LOOKUP.name);
    press(form, 'Annuleren');
    await closed();
    fireEvent.click(within(detail('Fonds Wereld')).getAllByRole('listitem')[0].querySelector('button')!);
    fill(within(await screen.findByRole('dialog')), 'Kosten die er niet in zitten', '3');
    press(within(screen.getByRole('dialog')), 'Opslaan');
    await waitFor(() => expect(api.updateTrade.mock.calls[0][1]).toEqual({ costs: 300 }));
  });

  it.each([
    ['an ETF from Saxo', ETFS, 'edit', 'Deels onbekend. Kijk bij Posities wat er nog ontbreekt.'],
    ['an ETF from Saxo, only to read', ETFS, 'read', 'Deels onbekend.'],
    ['a fund', FONDS, 'edit', 'Deels onbekend. Vul bij Geschiedenis in wat je zelf inlegde.'],
  ] as const)('says under a growth that is partly unknown what to do: %s', async (_, a, permission, says) => {
    stubApi({ accounts: [{ ...a, permission }], growth: { ...growth, unknown: true }, saxo: SAXO, holdings: holdings([fromSaxo('Fonds Zonder', UNPRICED)]) });
    renderAt('/rekeningen/' + a.id);
    expect(await screen.findByText(/^Deels onbekend/)).toHaveProperty('textContent', says);
  });
});

describe('Rekening · choosing the price of an ETF from Saxo', () => {
  const NO_EURO = new ApiError(400, 'invalid', 'Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde.');
  const NONE = new ApiError(404, 'not_found', 'Saldo vond zelf geen koers voor deze ETF of dit aandeel. Vul de ISIN in.');
  const unpriced = () => fromSaxo('Fonds Wereld', UNPRICED);

  it('shows the proposal, asked for once, and links it', async () => {
    const p = unpriced();
    const api = await linkedTo([p]);
    let answer = (_: PriceLookup) => {};
    api.lookupPosition.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const form = await sheet('Koers kiezen');
    expect(form.getByText('Even zoeken…')).toBeTruthy();
    expect(form.getByRole('button', { name: 'Deze koers kiezen' })).toHaveProperty('disabled', true);
    answer(LOOKUP);
    expect(text((await form.findByText(LOOKUP.name)).closest('.tf-found'))).toBe('iShares Core MSCI World · Euronext Amsterdam · slotkoers 17 nov · € 118,40');
    api.positions.mockResolvedValue(holdings([{ ...p, ...POSITION, id: p.id }]));
    press(form, 'Deze koers kiezen');
    await closed();
    expect(api.linkPrice.mock.calls).toEqual([[p.id, undefined]]);
    expect(api.lookupPosition.mock.calls).toEqual([[p.id]]);
    await waitFor(() => expect(rows()[0]).toContain('€ 118,40'));
    // The button that was tapped is gone.
    expect(document.activeElement).toBe(row('Fonds Wereld'));
  });

  it('asks for the proposal again on the next opening: the server links the one it knows by then', async () => {
    const api = await linkedTo([unpriced()]);
    for (const times of [1, 2]) {
      const form = await sheet('Koers kiezen');
      await form.findByText(LOOKUP.name);
      expect(api.lookupPosition).toHaveBeenCalledTimes(times);
      press(form, 'Annuleren');
      await closed();
    }
  });

  it('takes another ISIN, one tap away, without asking for the proposal again', async () => {
    const p = fromSaxo('Fonds Wereld');
    const api = await linkedTo([p]);
    const form = await sheet('Andere koers kiezen');
    await form.findByText(LOOKUP.name);
    press(form, 'Andere ISIN invullen');
    await waitFor(() => expect(document.activeElement).toBe(form.getByLabelText('ISIN')));
    press(form, 'Deze koers kiezen');
    expect(problem(form, 'ISIN')).toBe('Vul de ISIN in. Je vindt ze op je overzicht.');
    fill(form, 'ISIN', 'xs00 0000 0025');
    await waitFor(() => expect(problem(form, 'ISIN')).toContain(LOOKUP.name));
    press(form, 'Deze koers kiezen');
    await closed();
    expect(api.linkPrice.mock.calls).toEqual([[p.id, 'XS0000000025']]);
    expect([api.lookupPosition.mock.calls.length, api.lookup.mock.calls]).toEqual([1, [['XS0000000025']]]);
  });

  it('asks for the ISIN at once when there is no proposal, and says what an ISIN without a price means here', async () => {
    const api = await linkedTo([unpriced()]);
    api.lookupPosition.mockRejectedValueOnce(NONE);
    const form = await sheet('Koers kiezen');
    expect(await form.findByText(NONE.message)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(form.getByLabelText('ISIN')));
    expect(form.queryByRole('button', { name: 'Opnieuw proberen' })).toBeNull();
    api.lookup.mockRejectedValueOnce(NO_EURO);
    fill(form, 'ISIN', 'XS0000000033');
    await waitFor(() => expect(problem(form, 'ISIN')).toBe('Voor deze ISIN vond Saldo geen koers in euro. Deze ETF of dit aandeel telt dan mee voor wat je ervoor betaalde, zonder groei.'));
    press(form, 'Deze koers kiezen');
    expect(api.linkPrice).not.toHaveBeenCalled();
  });

  it('leads to the key when it is missing, and asks again only when you do', async () => {
    const api = await linkedTo([unpriced(), fromSaxo('Fonds Twee', UNPRICED)]);
    api.lookupPosition.mockRejectedValueOnce(new ApiError(409, 'no_price_key', 'Vul eerst je sleutel voor koersen in bij Instellingen.'));
    let form = await sheet('Koers kiezen');
    expect(text(await form.findByRole('alert'))).toBe('Vul eerst je sleutel voor koersen in bij Instellingen.');
    expect(form.getByRole('link', { name: 'Naar Koersen in Instellingen' })).toBeTruthy();
    press(form, 'Annuleren');
    await closed();
    fireEvent.click(row('Fonds Wereld'));
    api.lookupPosition.mockRejectedValueOnce(new ApiError(503, 'unavailable', 'De koersdienst is nu niet bereikbaar. Probeer het later opnieuw.'));
    form = await sheet('Koers kiezen', 'Fonds Twee');
    expect(text(await form.findByRole('alert'))).toContain('niet bereikbaar');
    expect(api.lookupPosition).toHaveBeenCalledTimes(2);
    press(form, 'Opnieuw proberen');
    expect(await form.findByText(LOOKUP.name)).toBeTruthy();
    expect(api.lookupPosition).toHaveBeenCalledTimes(3);
  });

  it('keeps the form with the refusal of a save, and closes when the ETF is gone', async () => {
    const api = await linkedTo([fromSaxo('Fonds Wereld')]);
    api.linkPrice
      .mockRejectedValueOnce(new ApiError(409, 'price_limit', 'Daglimiet van de koersdienst bereikt. Probeer het morgen opnieuw.'))
      .mockRejectedValueOnce(NO_EURO)
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'ETF of aandeel niet gevonden.'));
    const form = await sheet('Andere koers kiezen');
    await form.findByText(LOOKUP.name);
    press(form, 'Deze koers kiezen');
    expect(text(await form.findByRole('alert'))).toContain('Daglimiet');
    press(form, 'Deze koers kiezen');
    // It has a price already, so it goes on growing with that one.
    await waitFor(() => expect(text(form.getByRole('alert'))).toBe('Voor deze ISIN vond Saldo geen koers in euro. De koers die er nu is, blijft.'));
    expect(api.positions).toHaveBeenCalledTimes(1);
    press(form, 'Deze koers kiezen');
    await closed();
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(2));
  });
});

describe('Rekening · settling a difference with Saxo', () => {
  const MOVED = new ApiError(409, 'conflict', 'Het verschil met Saxo is intussen veranderd. Kijk het opnieuw na.');
  const PAID = 'Wat je ervoor betaalde';
  const GOT = 'Wat je ervoor kreeg';
  const pick = (form: Sheet, name: RegExp) => fireEvent.click(form.getByRole('radio', { name }));
  const add = (form: Sheet) => press(form, 'Toevoegen');

  it('adds the 60 pieces that Saxo has more, for what they cost together', async () => {
    const p = sixty(120000000);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    expect(figures(form)).toEqual(['Saxo telt120 stuks', 'Saldo telt60 stuks', 'Verschil+60 stuks']);
    // Nothing is chosen for you.
    expect(form.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false']);
    expect(document.activeElement).toBe(form.getAllByRole('radio')[0]);
    expect(form.queryByRole('textbox')).toBeNull();
    pick(form, /^Gekocht of overgebracht/);
    expect((form.getByLabelText('Dag waarop ze erbij kwamen') as HTMLInputElement).value).toBe('');
    fill(form, PAID, '1.250');
    fill(form, 'Dag waarop ze erbij kwamen', '2026-11-16');
    api.positions.mockResolvedValue(holdings([{ ...p, quantity: 120000000 }]));
    add(form);
    await closed();
    expect(api.addDifference.mock.calls).toEqual([[ETFS.id, { positionId: p.id, quantity: 60000000, date: '2026-11-16', amount: 125000 }]]);
    await waitFor(() => expect(rows()[0]).not.toContain('Saxo telt'));
    expect(document.activeElement).toBe(row('Fonds Wereld'));
  });

  it('takes away the 60 pieces that Saxo has fewer: what you got for them, or nothing for a reverse split', async () => {
    const p = fromSaxo('Fonds Wereld', { quantity: 120000000, brokerQuantity: 60000000 });
    const api = await linkedTo([p]);
    let form = await sheet('Verschil toevoegen');
    expect(figures(form)[2]).toBe('Verschil−60 stuks');
    expect(form.getByText(/^Net verkocht\?/)).toBeTruthy();
    pick(form, /^Verkocht of overgebracht/);
    fill(form, GOT, '7.000,50');
    // The amount was for a sale: it does not come along with another choice.
    pick(form, /^Omgekeerde splitsing/);
    expect(form.queryByLabelText(GOT)).toBeNull();
    fill(form, 'Dag van de splitsing', '2026-11-10');
    add(form);
    await closed();
    form = await sheet('Verschil toevoegen');
    pick(form, /^Verkocht of overgebracht/);
    fill(form, GOT, '7.000,50');
    fill(form, 'Dag waarop ze weggingen', '2026-11-10');
    add(form);
    await closed();
    const body = { positionId: p.id, quantity: -60000000, date: '2026-11-10' };
    expect(api.addDifference.mock.calls.map((c) => c[1])).toEqual([{ ...body, amount: 0 }, { ...body, amount: 700050 }]);
  });

  it('refuses what is missing at its field: a choice, a day, and more than € 0 for what was bought', async () => {
    const api = await linkedTo([sixty(120000000)]);
    const form = await sheet('Verschil toevoegen');
    add(form);
    expect(text(document.getElementById(form.getByRole('radiogroup').getAttribute('aria-describedby')!))).toBe('Kies wat het was.');
    expect(document.activeElement).toBe(form.getAllByRole('radio')[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(form.getByRole('radio', { name: /^Gekocht of overgebracht/, checked: true }));
    for (const amount of ['', '0', '-5', 'veel', '3,555']) {
      fill(form, PAID, amount);
      add(form);
      expect(problem(form, PAID)).toMatch(/^Vul een bedrag in van meer dan € 0/);
    }
    expect(document.activeElement).toBe(form.getByLabelText(PAID));
    expect(problem(form, 'Dag waarop ze erbij kwamen')).toBe('Kies vandaag of een dag in het verleden.');
    fill(form, PAID, '99999999999');
    fill(form, 'Dag waarop ze erbij kwamen', '2026-11-19');
    add(form);
    expect(problem(form, PAID)).toBe('Dit bedrag is te groot.');
    expect(problem(form, 'Dag waarop ze erbij kwamen')).toBe('Kies vandaag of een dag in het verleden.');
    expect(api.addDifference).not.toHaveBeenCalled();
  });

  it('shows the new figures when the difference changed, keeps what was typed, and posts nothing by itself', async () => {
    const p = sixty(120000000);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Gekocht of overgebracht/);
    fill(form, PAID, '600');
    fill(form, 'Dag waarop ze erbij kwamen', '2026-11-16');
    api.addDifference.mockRejectedValueOnce(MOVED);
    api.positions.mockResolvedValue(holdings([{ ...p, brokerQuantity: 110000000 }]));
    add(form);
    expect(text(await form.findByRole('alert'))).toBe(MOVED.message);
    expect(figures(form)).toEqual(['Saxo telt110 stuks', 'Saldo telt60 stuks', 'Verschil+50 stuks']);
    expect([PAID, 'Dag waarop ze erbij kwamen'].map((l) => (form.getByLabelText(l) as HTMLInputElement).value)).toEqual(['600', '2026-11-16']);
    await waitFor(() => expect(rows()[0]).toContain('Saxo telt 110 stuks'));
    expect(api.addDifference).toHaveBeenCalledTimes(1);
    add(form);
    await closed();
    expect(api.addDifference.mock.calls[1][1]).toEqual({ positionId: p.id, quantity: 50000000, date: '2026-11-16', amount: 60000 });
  });

  it('asks again what it was when Saxo now has fewer in place of more', async () => {
    const p = sixty(120000000);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Gekocht of overgebracht/);
    fill(form, PAID, '600');
    fill(form, 'Dag waarop ze erbij kwamen', '2026-11-16');
    api.addDifference.mockRejectedValueOnce(MOVED);
    api.positions.mockResolvedValue(holdings([{ ...p, brokerQuantity: 50000000 }]));
    add(form);
    await waitFor(() => expect(figures(form)[2]).toBe('Verschil−10 stuks'));
    expect(form.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false']);
    // What was paid is not what you got.
    pick(form, /^Verkocht of overgebracht/);
    expect((form.getByLabelText(GOT) as HTMLInputElement).value).toBe('');
  });

  it('says that it could not ask the new figures, and keeps the old ones on screen', async () => {
    const api = await linkedTo([sixty(120000000)]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Splitsing of gratis stukken/);
    fill(form, 'Dag van de splitsing', '2026-11-16');
    api.addDifference.mockRejectedValueOnce(MOVED);
    api.positions.mockRejectedValueOnce(LOST);
    add(form);
    expect(text(await form.findByRole('alert'))).toBe(MOVED.message + ' De nieuwe aantallen ophalen lukt niet. Probeer het opnieuw.');
    expect(figures(form)[2]).toBe('Verschil+60 stuks');
    expect(api.addDifference).toHaveBeenCalledTimes(1);
  });

  it('says so and closes when there is no difference any more', async () => {
    const p = sixty(120000000);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Splitsing of gratis stukken/);
    fill(form, 'Dag van de splitsing', '2026-11-16');
    api.addDifference.mockRejectedValueOnce(MOVED);
    api.positions.mockResolvedValue(holdings([{ ...p, brokerQuantity: 60000000 }]));
    add(form);
    await closed();
    expect(screen.getByText('Er is geen verschil meer met Saxo')).toBeTruthy();
    await waitFor(() => expect(rows()[0]).not.toContain('Saxo telt'));
    expect(api.addDifference).toHaveBeenCalledTimes(1);
  });

  it.each([MOVED, new ApiError(400, 'invalid', 'Er is nu geen verschil met Saxo om toe te voegen.')])('never says that all is well when Saxo gave no number (%s)', async (refusal) => {
    const p = sixty(120000000);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Splitsing of gratis stukken/);
    fill(form, 'Dag van de splitsing', '2026-11-16');
    api.addDifference.mockRejectedValueOnce(refusal);
    api.positions.mockResolvedValue(holdings([{ ...p, brokerQuantity: null }]));
    add(form);
    await closed();
    expect(screen.getByText('Saxo gaf nu geen aantal door. Kijk later opnieuw.')).toBeTruthy();
    expect(screen.queryByText('Er is geen verschil meer met Saxo')).toBeNull();
  });

  it('keeps the focus on the page when an ETF that is gone at Saxo moves to "Verkocht"', async () => {
    const p = sixty(0);
    const api = await linkedTo([p]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Verkocht of overgebracht/);
    fill(form, GOT, '600');
    fill(form, 'Dag waarop ze weggingen', '2026-11-16');
    api.positions.mockResolvedValue(holdings([{ ...p, quantity: 0, value: 0 }]));
    add(form);
    await closed();
    await screen.findByText('Verkocht');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Posities' }));
  });

  it('posts the difference that it shows, also when the list behind it has another one by now', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const p = sixty(120000000);
    const api = await linkedTo([p], { saxo: { ...SAXO, fetching: true } });
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Gekocht of overgebracht/);
    fill(form, PAID, '600');
    fill(form, 'Dag waarop ze erbij kwamen', '2026-11-16');
    api.positions.mockResolvedValue(holdings([{ ...p, brokerQuantity: 110000000 }]));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(rows()[0]).toContain('Saxo telt 110 stuks'));
    expect(figures(form)[2]).toBe('Verschil+60 stuks');
    add(form);
    await waitFor(() => expect(api.addDifference.mock.calls[0][1].quantity).toBe(60000000));
  });

  it('says to look first when the answer got lost, and puts a refusal of the day at the day', async () => {
    const api = await linkedTo([fromSaxo('Fonds Wereld', { quantity: 120000000, brokerQuantity: 60000000 })]);
    const form = await sheet('Verschil toevoegen');
    pick(form, /^Omgekeerde splitsing/);
    fill(form, 'Dag van de splitsing', '2026-03-03');
    api.addDifference.mockRejectedValueOnce(LOST).mockRejectedValueOnce(new ApiError(400, 'invalid', 'Op 3 maart had je er 5.'));
    add(form);
    expect(text(await form.findByRole('alert'))).toMatch(/^Saldo kreeg geen antwoord\. Misschien is het verschil toch toegevoegd\./);
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(2));
    expect(api.addDifference).toHaveBeenCalledTimes(1);
    add(form);
    await waitFor(() => expect(problem(form, 'Dag van de splitsing')).toBe('Op 3 maart had je er 5. Kies een andere dag.'));
    expect(form.queryByRole('alert')).toBeNull();
  });
});

describe('Rekening · what a line of Saxo cost', () => {
  const value = (form: Sheet, label: string) => (form.getByLabelText(label) as HTMLInputElement).value;

  it('takes only the costs that are not in what Saxo booked', async () => {
    const t = line({ amount: 125000 });
    const api = await linkedTo([fromSaxo('Fonds Wereld', { trades: [t] })]);
    const form = await sheet(/^2 feb 2026/);
    expect(form.getByRole('heading', { name: 'Kosten van je aankoop' })).toBeTruthy();
    expect(text(screen.getByRole('dialog'))).toContain('Saxo boekte € 1.250,00. Daar zitten de kosten en de beurstaks al in.');
    // One field, and nothing that goes.
    expect(form.getAllByRole('textbox')).toHaveLength(1);
    expect(form.queryByRole('button', { name: /verwijderen/ })).toBeNull();
    const field = 'Kosten die er niet in zitten';
    expect(document.activeElement).toBe(form.getByLabelText(field));
    for (const [typed, says] of [['', 'Vul de kosten in, of 0 als er geen zijn.'], ['-3', 'Vul een bedrag in zoals 7,50, of 0.'], ['99999999999', 'Dit bedrag is te groot.']]) {
      fill(form, field, typed);
      press(form, 'Opslaan');
      expect(problem(form, field)).toBe(says);
    }
    expect(api.updateTrade).not.toHaveBeenCalled();
    fill(form, field, '2,95');
    press(form, 'Opslaan');
    await closed();
    expect(api.updateTrade.mock.calls).toEqual([[t.id, { costs: 295 }]]);
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(2));
  });

  it('takes what was really paid for a "Beginstand", and never proposes the estimate as that', async () => {
    const t = line(BEGIN);
    const api = await linkedTo([fromSaxo('Fonds Wereld', { trades: [t] })]);
    const form = await sheet('Betaald bedrag invullen');
    const says = text(screen.getByRole('dialog'));
    expect(says).toContain('begint op 2 februari 2026');
    expect(says).toContain('Saldo telt nu € 10.650,00, een schatting met de koers van toen, of de eerste die Saldo kent.');
    expect(says).toContain('De winst van voor die dag telt alleen mee in "Alles".');
    expect(value(form, 'Wat je ervoor betaalde')).toBe('');
    // With 0 all of it would count as a gain: that is never proposed to who does not know the amount.
    expect(says).toContain('Weet je het niet meer? Laat de schatting dan staan.');
    press(form, 'Opslaan');
    expect(problem(form, 'Wat je ervoor betaalde')).toBe('Vul een bedrag in zoals 7,50.');
    expect(api.updateTrade).not.toHaveBeenCalled();
    expect(form.queryByRole('button', { name: /verwijderen/ })).toBeNull();
    fill(form, 'Wat je ervoor betaalde', '8.000');
    press(form, 'Opslaan');
    await closed();
    expect(api.updateTrade.mock.calls).toEqual([[t.id, { amount: 800000 }]]);
    expect(document.activeElement).toBe(row('Fonds Wereld'));
  });

  it('changes the amount of a "Verschil", or removes it after a question', async () => {
    const t = line({ origin: 'difference', kind: 'sell', quantity: 3000000, price: 0, amount: 30000 });
    const api = await linkedTo([fromSaxo('Fonds Wereld', { trades: [t] })]);
    let form = await sheet(/^Verschil · 2 feb 2026/);
    expect(value(form, 'Wat je ervoor kreeg')).toBe('300,00');
    fill(form, 'Wat je ervoor kreeg', '0');
    press(form, 'Opslaan');
    await closed();
    expect(api.updateTrade.mock.calls).toEqual([[t.id, { amount: 0 }]]);

    form = await sheet(/^Verschil · 2 feb 2026/);
    press(form, 'Verschil verwijderen');
    const ask = within(await screen.findByRole('dialog', { name: 'Verschil verwijderen?' }));
    expect(ask.getByText(/^2 feb 2026 · −3 stuks van Fonds Wereld\./).textContent).toContain('Het verschil met Saxo staat daarna weer bij Posities.');
    // The ETF stays, also without a line.
    expect(ask.queryByText(/verdwijnt/)).toBeNull();
    expect(api.deleteTrade).not.toHaveBeenCalled();
    press(ask, 'Verwijderen');
    await closed();
    expect(api.deleteTrade).toHaveBeenCalledWith(t.id);
    expect(screen.getByText('Verschil verwijderd')).toBeTruthy();
  });

  it('says that a line is gone, and keeps what was typed when the answer got lost', async () => {
    const api = await linkedTo([fromSaxo('Fonds Wereld', { trades: [line({ origin: 'difference', amount: 5000, price: 0 })] })]);
    api.updateTrade.mockRejectedValueOnce(LOST).mockRejectedValueOnce(new ApiError(404, 'not_found', 'Aankoop of verkoop niet gevonden.'));
    const form = await sheet(/^Verschil/);
    fill(form, 'Wat je ervoor betaalde', '60');
    press(form, 'Opslaan');
    expect(text(await form.findByRole('alert'))).toBe(NETWORK_MESSAGE);
    expect(value(form, 'Wat je ervoor betaalde')).toBe('60');
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(2));
    press(form, 'Opslaan');
    await closed();
    expect(screen.getByText('Dit verschil was al verwijderd')).toBeTruthy();
    await waitFor(() => expect(api.positions).toHaveBeenCalledTimes(3));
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

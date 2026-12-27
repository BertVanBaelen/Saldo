// "Aankoop toevoegen": what is looked up and when (every call counts for the owner), what is sent, and which error stands where.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider, useApp } from '../app/AppContext';
import { ApiError, NETWORK_MESSAGE } from '../lib/api';
import type { PriceLookup } from '../lib/types';
import { ETFS, LOOKUP, ME, POSITION, SOLD, stubApi } from '../test/helpers';
import { choose } from '../test/select';
import { TradeForm } from './TradeForm';

const ISIN = LOOKUP.isin;
const FOUND = 'iShares Core MSCI World · Euronext Amsterdam · € 118,40';

function Toast() {
  const { current } = useApp();
  return <output data-testid="toast">{current?.title}</output>;
}
// What was looked up is remembered per user: every test is another one.
let user = 100;
function open(props: Partial<Parameters<typeof TradeForm>[0]> = {}, id = ++user) {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const onStale = vi.fn();
  const view = render(
    <AppProvider me={{ ...ME, user: { ...ME.user, id } }}>
      <MemoryRouter>
        <TradeForm account={ETFS} positions={[]} onSaved={onSaved} onClose={onClose} onStale={onStale} {...props} />
      </MemoryRouter>
      <Toast />
    </AppProvider>,
  );
  return { ...view, onSaved, onClose, onStale };
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const found = () => within(screen.getByRole('dialog')).getByRole('status');
const total = () => document.querySelector('.tf-total')!.textContent;
const problem = (label: string) => document.getElementById(field(label).getAttribute('aria-describedby') ?? '')?.textContent;
const list = () => screen.getByRole('combobox', { name: 'ETF of aandeel' });
const fill = (quantity: string, price: string, costs: string) => {
  type('Aantal', quantity);
  type('Prijs per stuk', price);
  type('Kosten', costs);
};

describe('TradeForm · a new ETF', () => {
  it('looks a complete ISIN up once, says what it is, and saves whole numbers', async () => {
    const api = stubApi();
    const { onSaved } = open();
    expect(screen.getByRole('dialog', { name: 'Aankoop toevoegen' })).toBeTruthy();
    expect(screen.getByText("De koersdienst EODHD ziet welke ETF's je opvraagt en het adres van je server. Nooit hoeveel je ervan hebt.")).toBeTruthy();
    // Nothing is held, so there is nothing to sell or to choose from.
    expect(screen.queryByRole('radio', { name: 'Verkoop' })).toBeNull();

    type('ISIN', ISIN.slice(0, 11));
    expect(api.lookup).not.toHaveBeenCalled();
    type('ISIN', 'ie00 b4l5 y983');
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    expect(api.lookup).toHaveBeenCalledWith(ISIN);
    expect(field('ISIN').getAttribute('aria-describedby')).toBe(found().id);

    type('Datum', '2026-11-16');
    type('Aantal', '2,5');
    type('Prijs per stuk', '118,40');
    expect(total()).toBe('Totaal€ 296,00');
    type('Kosten', '3');
    expect(total()).toBe('Totaal€ 299,00');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(POSITION));
    expect(api.addTrade).toHaveBeenCalledWith(ETFS.id, { isin: ISIN, kind: 'buy', date: '2026-11-16', quantity: 2500000, price: 1184000, costs: 300 });
    expect(screen.getByTestId('toast').textContent).toBe('Aankoop toegevoegd');
    expect(api.lookup).toHaveBeenCalledTimes(1);
  });

  it('asks no second time for the same ISIN: typed again, or in a form opened again', async () => {
    const api = stubApi();
    const first = open();
    type('ISIN', ISIN);
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    type('ISIN', '');
    expect(found().textContent).toBe('');
    type('ISIN', ISIN);
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    first.unmount();
    open({}, user);
    type('ISIN', ISIN);
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    expect(api.lookup).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong check digit without a request', () => {
    const api = stubApi();
    open();
    type('ISIN', 'IE00B4L5Y984');
    expect(found().textContent).toBe('Dit is geen geldige ISIN. Kijk ze na op je overzicht.');
    expect(field('ISIN').getAttribute('aria-invalid')).toBe('true');
    expect(api.lookup).not.toHaveBeenCalled();
  });

  it('ignores an answer for an ISIN that was changed since', async () => {
    const api = stubApi();
    const answers: Record<string, (l: PriceLookup) => void> = {};
    api.lookup.mockImplementation((isin) => new Promise((resolve) => (answers[isin] = resolve)));
    open();
    type('ISIN', ISIN);
    expect(found().textContent).toBe('Even zoeken…');
    type('ISIN', 'XS0000000025');
    answers[ISIN](LOOKUP);
    await new Promise((r) => setTimeout(r));
    expect(found().textContent).toBe('Even zoeken…');
    answers['XS0000000025']({ ...LOOKUP, isin: 'XS0000000025', name: 'Fonds Twee' });
    await waitFor(() => expect(found().textContent).toContain('Fonds Twee'));
  });

  it('leads to the key when it is missing, and asks again only when the owner does', async () => {
    const api = stubApi();
    api.lookup.mockRejectedValueOnce(new ApiError(409, 'no_price_key', 'Vul eerst je sleutel voor koersen in bij Instellingen.'));
    open();
    type('ISIN', ISIN);
    await waitFor(() => expect(found().textContent).toBe('Vul eerst je sleutel voor koersen in bij Instellingen.'));
    expect(screen.getByRole('link', { name: 'Naar Koersen in Instellingen' }).getAttribute('href')).toBe('/instellingen/koersen');
    expect(screen.queryByRole('button', { name: 'Opnieuw proberen' })).toBeNull();

    api.lookup.mockRejectedValueOnce(new ApiError(503, 'unavailable', 'De koersdienst is nu niet bereikbaar. Probeer het later opnieuw.'));
    type('ISIN', 'XS0000000033');
    await waitFor(() => expect(found().textContent).toBe('De koersdienst is nu niet bereikbaar. Probeer het later opnieuw.'));
    fill('5', '10', '0');
    // Not saved before the form could say what it is; and nothing asks by itself.
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(document.activeElement).toBe(field('ISIN')));
    expect(api.addTrade).not.toHaveBeenCalled();
    expect(api.lookup).toHaveBeenCalledTimes(2);
    button('Opnieuw proberen').focus();
    fireEvent.click(button('Opnieuw proberen'));
    // The button goes while it looks.
    expect(document.activeElement).toBe(field('ISIN'));
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    expect(api.lookup).toHaveBeenCalledTimes(3);
  });
});

describe('TradeForm · what is typed', () => {
  it('names every problem at its field and focuses the first', async () => {
    const api = stubApi();
    open({ positions: [POSITION] });
    expect(problem('Kosten')).toBe('Met de beurstaks.');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(document.activeElement).toBe(list()));
    expect(screen.getByText('Kies een ETF of aandeel.')).toBeTruthy();
    expect(problem('Aantal')).toBe('Vul het aantal in, bijvoorbeeld 12,5.');
    expect(problem('Prijs per stuk')).toBe('Vul de prijs in, bijvoorbeeld 118,40.');
    expect(problem('Kosten')).toBe('Vul de kosten in, of 0 als er geen zijn.');

    choose(list(), 'Fonds Wereld');
    fill('1.250', '1.250', '-3');
    type('Datum', '2026-11-19');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(document.activeElement).toBe(field('Datum')));
    expect(problem('Datum')).toBe('Kies vandaag of een dag in het verleden.');
    expect(problem('Aantal')).toBe('Schrijf 1250 of 1,25.');
    expect(problem('Prijs per stuk')).toBe('Schrijf 1250 of 1,25.');
    expect(problem('Kosten')).toBe('Vul een bedrag in zoals 7,50, of 0.');
    type('Kosten', '3,555');
    fireEvent.click(button('Toevoegen'));
    expect(problem('Kosten')).toBe('Vul een bedrag in zoals 7,50, of 0.');

    fill('2000000000', '10000001', '0');
    fireEvent.click(button('Toevoegen'));
    expect(problem('Aantal')).toBe('Dit aantal is te groot.');
    expect(problem('Prijs per stuk')).toBe('Deze prijs is te hoog.');
    // So many digits that it is no whole number any more: refused, not a crash.
    type('Aantal', '9'.repeat(400));
    expect(total()).toBe('Totaal–');
    expect(api.addTrade).not.toHaveBeenCalled();
  });

  it('counts half a cent up, as the server does', () => {
    stubApi();
    open({ positions: [POSITION] });
    fill('0,5', '100,01', '');
    expect(total()).toBe('Totaal€ 50,01');
  });

  it('asks for the day of the split when the price is € 0, and only then', () => {
    stubApi();
    open();
    type('Prijs per stuk', '1');
    expect(problem('Prijs per stuk')).toBeUndefined();
    type('Prijs per stuk', '0');
    expect(problem('Prijs per stuk')).toBe('Door een split? Kies de dag van de split als datum.');
  });

  it('sends one purchase for two taps, and keeps what was typed after a refusal and without a network', async () => {
    const api = stubApi();
    api.addTrade.mockRejectedValueOnce(new ApiError(0, 'network', NETWORK_MESSAGE));
    api.addTrade.mockRejectedValueOnce(new ApiError(429, 'rate_limited', 'Even geduld: probeer het straks opnieuw.'));
    const { onSaved, onClose, onStale } = open({ positions: [POSITION] });
    choose(list(), 'Fonds Wereld');
    fill('2,5', '118,40', '2,95');
    const kept = () => expect(['Aantal', 'Prijs per stuk', 'Kosten'].map((l) => field(l).value)).toEqual(['2,5', '118,40', '2,95']);
    fireEvent.click(button('Toevoegen'));
    fireEvent.submit(document.querySelector('form')!);
    fireEvent.click(button('Annuleren'));
    expect(onClose).not.toHaveBeenCalled();
    // It may be stored: the list behind the form loads again, and the owner looks there first.
    expect((await screen.findByRole('alert')).textContent).toBe('Saldo kreeg geen antwoord. Misschien is je aankoop toch bewaard. Sluit dit venster en kijk of ze bij Posities staat voor je ze opnieuw toevoegt.');
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(api.addTrade).toHaveBeenCalledTimes(1);
    kept();
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Even geduld: probeer het straks opnieuw.'));
    kept();
    // A refusal stored nothing.
    expect(onStale).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(api.addTrade).toHaveBeenLastCalledWith(ETFS.id, { positionId: 1, kind: 'buy', date: ME.today, quantity: 2500000, price: 1184000, costs: 295 });
    expect(api.lookup).not.toHaveBeenCalled();
  });
});

describe('TradeForm · what is on the account', () => {
  it('knows a typed ISIN that is there already, without a request', () => {
    const api = stubApi();
    open({ positions: [POSITION] });
    choose(list(), 'Nieuwe ETF of nieuw aandeel');
    type('ISIN', POSITION.isin!);
    expect(found().textContent).toBe('Fonds Wereld · Euronext Amsterdam · € 118,40');
    fill('1', '100', '0');
    fireEvent.click(button('Toevoegen'));
    expect(api.addTrade).toHaveBeenCalledWith(ETFS.id, expect.objectContaining({ positionId: 1 }));
    expect(api.lookup).not.toHaveBeenCalled();
  });

  it('sells only what is held, says how many there are, and puts a refusal at the quantity', async () => {
    const api = stubApi();
    api.addTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Op 3 maart had je er 5.'));
    open({ positions: [POSITION, SOLD, { ...POSITION, id: 3, name: 'Fonds Twee', isin: 'XS0000000025' }] });
    fireEvent.click(screen.getByRole('radio', { name: 'Verkoop' }));
    fireEvent.click(list());
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Kies een ETF of aandeel', 'Fonds Wereld', 'Fonds Twee']);
    fireEvent.click(screen.getByRole('option', { name: 'Fonds Wereld' }));
    expect(problem('Aantal')).toBe('Je hebt er nu 12,5.');

    fill('6', '100', '3');
    type('Datum', '2026-03-03');
    // The costs come off what a sale brings in.
    expect(total()).toBe('Totaal na kosten€ 597,00');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(problem('Aantal')).toBe('Op 3 maart had je er 5.'));
    await waitFor(() => expect(document.activeElement).toBe(field('Aantal')));
    expect(field('Aantal').value).toBe('6');
    expect(api.addTrade).toHaveBeenCalledWith(ETFS.id, { positionId: 1, kind: 'sell', date: '2026-03-03', quantity: 6000000, price: 1000000, costs: 300 });
  });

  it('goes to the refused field, however late it is drawn', async () => {
    // A slow phone: the next frame comes before React has drawn the error.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => (frame(0), 0));
    stubApi().addTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Kies vandaag of een dag in het verleden.'));
    open({ positions: [POSITION] });
    choose(list(), 'Fonds Wereld');
    fill('1', '100', '0');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(problem('Datum')).toBe('Kies vandaag of een dag in het verleden.'));
    expect(document.activeElement).toBe(field('Datum'));
  });

  it('says that an ETF is gone when another device deleted it, and has the list loaded again', async () => {
    const api = stubApi();
    api.addTrade.mockRejectedValueOnce(new ApiError(404, 'not_found', 'ETF of aandeel niet gevonden.'));
    const { onStale, onClose } = open({ positions: [POSITION] });
    choose(list(), 'Fonds Wereld');
    fill('1', '100', '0');
    fireEvent.click(button('Toevoegen'));
    expect((await screen.findByRole('alert')).textContent).toBe('ETF of aandeel niet gevonden.');
    expect(onStale).toHaveBeenCalledTimes(1);
    // What was typed stays.
    expect(onClose).not.toHaveBeenCalled();
    expect(field('Aantal').value).toBe('1');
  });

  it('puts what the server says about the day at the date, and about the ISIN at the ISIN', async () => {
    const api = stubApi();
    api.addTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Kies vandaag of een dag in het verleden.'));
    open();
    type('ISIN', ISIN);
    await waitFor(() => expect(found().textContent).toBe(FOUND));
    fill('1', '100', '0');
    // A year of two digits, as a desktop lets you type it.
    type('Datum', '0026-03-03');
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(problem('Datum')).toBe('Kies vandaag of een dag in het verleden.'));
    const none = 'Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde.';
    api.addTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', none));
    fireEvent.click(button('Toevoegen'));
    await waitFor(() => expect(found().textContent).toBe(none));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('changes a purchase: its ETF stays, and all five fields are sent', async () => {
    const api = stubApi();
    const { onSaved } = open({ positions: [POSITION, SOLD], trade: POSITION.trades[0] });
    expect(screen.getByRole('dialog', { name: 'Aankoop wijzigen' })).toBeTruthy();
    expect(screen.getByText('Fonds Wereld')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByLabelText('ISIN')).toBeNull();
    expect(['Datum', 'Aantal', 'Prijs per stuk', 'Kosten'].map((l) => field(l).value)).toEqual(['2026-02-02', '12,5', '100,00', '2,95']);
    type('Aantal', '12');
    fireEvent.click(button('Opslaan'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(POSITION));
    expect(api.updateTrade).toHaveBeenCalledWith(11, { kind: 'buy', date: '2026-02-02', quantity: 12000000, price: 1000000, costs: 295 });
    expect(screen.getByTestId('toast').textContent).toBe('Aankoop gewijzigd');
    expect(api.lookup).not.toHaveBeenCalled();
  });

  it('says why a smaller purchase is refused: a later sale would sell more than there was', async () => {
    const api = stubApi();
    api.updateTrade.mockRejectedValueOnce(new ApiError(400, 'invalid', 'Op 3 maart had je er geen.'));
    open({ positions: [POSITION], trade: POSITION.trades[0] });
    type('Aantal', '1');
    fireEvent.click(button('Opslaan'));
    await waitFor(() => expect(problem('Aantal')).toBe('Dat kan niet: dan verkocht je later meer dan je had. Op 3 maart had je er geen.'));
  });

  it('says plainly that a change can be saved again when its answer got lost: that never makes a second one', async () => {
    const api = stubApi();
    api.updateTrade.mockRejectedValueOnce(new ApiError(0, 'network', NETWORK_MESSAGE));
    const { onStale } = open({ positions: [POSITION], trade: POSITION.trades[0] });
    fireEvent.click(button('Opslaan'));
    expect((await screen.findByRole('alert')).textContent).toBe(NETWORK_MESSAGE);
    expect(onStale).toHaveBeenCalledTimes(1);
  });
});

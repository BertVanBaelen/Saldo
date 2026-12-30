// Instellingen → Saxo and the page Saxo sends you back to: the key is typed once and never shown, the code in the address is posted once, and
// typed purchases are never replaced without a yes.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, browser, NETWORK_MESSAGE } from '../lib/api';
import type { SaxoLink } from '../lib/types';
import { ETFS, ME, NO_SAXO, renderAt, SAXO, stubApi } from '../test/helpers';

// Invented, as everything here.
const KEY = 'verzonnen-app-key-123';
const SECRET = 'verzonnen-app-secret-456';
const CODE = 'c0de-7f3a91';
const STATE = 'st4te-b25e04';
const AGAIN = 'Saxo vraagt om je opnieuw aan te melden';
const READS = 'Saldo kan alleen lezen en nooit iets kopen of verkopen.';
const TYPED = 'Op deze rekening staan 3 aankopen die je zelf intikte. Saxo vervangt ze.';
const offline = () => new ApiError(0, 'network', NETWORK_MESSAGE);

const content = () => within(document.getElementById('in-content') as HTMLElement);
const where = () => screen.getByTestId('location').textContent;
const toast = () => document.querySelector('.toast')?.textContent;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (key = KEY, secret = SECRET) => {
  fireEvent.change(field('Plak de App Key'), { target: { value: key } });
  fireEvent.change(field('Plak het App Secret'), { target: { value: secret } });
};
const typed = () => [...document.querySelectorAll('input')].map((i) => i.value).join();
const open = (saxo: Partial<SaxoLink> = {}) => {
  const api = stubApi({ saxo: { ...NO_SAXO, ...saxo }, accounts: [ETFS] });
  const go = vi.spyOn(browser, 'go').mockImplementation(() => undefined);
  return { api, go, ...renderAt('/instellingen/saxo') };
};
/** Moves the clock, for the page that asks again. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
afterEach(() => vi.useRealTimers());

describe('Instellingen · Saxo', () => {
  it('says in the list how the link stands', async () => {
    const lines: [Partial<SaxoLink>, string][] = [
      [{}, 'Nog niet ingesteld'],
      [{ state: 'new' }, 'Nog niet aangemeld'],
      [SAXO, 'Aangemeld'],
      [{ ...SAXO, state: 'ended' }, 'Meld je opnieuw aan'],
    ];
    for (const [saxo, line] of lines) {
      stubApi({ saxo: { ...NO_SAXO, ...saxo } });
      renderAt('/instellingen');
      const row = document.querySelector('.in-row[href="/instellingen/saxo"]')!;
      await waitFor(() => expect(row.querySelector('.in-row-sub')!.textContent).toBe(line));
      cleanup();
    }
  });

  it('takes a key and a secret once, and never shows them again', async () => {
    const { api } = open();
    expect(await content().findByText('Nog niet ingesteld')).toBeTruthy();
    const link = content().getByRole('link', { name: 'Saxo openen' }) as HTMLAnchorElement;
    expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['https://www.developer.saxo/openapi/appmanagement', '_blank', 'noopener noreferrer']);
    expect(content().getByText(READS)).toBeTruthy();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(button('Terugkeeradres kopiëren'));
    await waitFor(() => expect(toast()).toBe('Terugkeeradres gekopieerd'));
    expect(writeText).toHaveBeenCalledWith(NO_SAXO.redirectUrl);
    expect(content().getByText(NO_SAXO.redirectUrl!)).toBeTruthy();

    for (const f of [field('Plak de App Key'), field('Plak het App Secret')]) expect([f.type, f.getAttribute('autocomplete')]).toEqual(['password', 'one-time-code']);
    // Each error stands at its own field.
    const save = () => fireEvent.click(button('Opslaan en testen'));
    save();
    expect(document.activeElement).toBe(field('Plak de App Key'));
    expect(field('Plak de App Key').getAttribute('aria-describedby')).toBe(content().getByRole('alert').id);
    fireEvent.change(field('Plak de App Key'), { target: { value: KEY } });
    save();
    expect(document.activeElement).toBe(field('Plak het App Secret'));
    expect(field('Plak het App Secret').getAttribute('aria-describedby')).toBe(content().getByRole('alert').id);
    expect(field('Plak de App Key').getAttribute('aria-invalid')).toBeNull();
    expect(api.saveSaxo).not.toHaveBeenCalled();

    type(' ' + KEY + ' ', SECRET + '\n');
    save();
    expect(await content().findByText('Nog niet aangemeld')).toBeTruthy();
    expect(api.saveSaxo.mock.calls).toEqual([[KEY, SECRET]]);
    expect(document.body.innerHTML + typed()).not.toMatch(/verzonnen/);
    expect(toast()).toBe('Sleutel opgeslagen');
    expect(document.activeElement).toBe(content().getByRole('heading', { name: 'Koppeling met Saxo' }));
    expect(button('Aanmelden bij Saxo')).toBeTruthy();
    expect(content().getByText(READS)).toBeTruthy();
  });

  it('is busy while Saxo looks at the key, and says at the key why it was refused, without the key', async () => {
    const { api } = open({ ...SAXO });
    fireEvent.click(await screen.findByRole('button', { name: 'Sleutel vervangen' }));
    let refuse!: (e: unknown) => void;
    api.saveSaxo.mockReturnValueOnce(new Promise((_, no) => (refuse = no)));
    type();
    fireEvent.click(button('Opslaan en testen'));
    expect([button('Testen bij Saxo…').disabled, button('Annuleren').disabled]).toEqual([true, true]);
    const no = 'Saxo kent deze sleutel niet. Kopieer de App Key van je Live-app opnieuw.';
    await act(async () => refuse(new ApiError(400, 'invalid', no)));
    expect(content().getByRole('alert').textContent).toBe(no);
    expect(document.activeElement).toBe(field('Plak de App Key'));
    expect(field('Plak de App Key').getAttribute('aria-describedby')).toBe(content().getByRole('alert').id);
    // Neither in a text nor in an attribute.
    expect(document.body.innerHTML).not.toMatch(/verzonnen/);
    expect(button('Opslaan en testen').disabled).toBe(false);
  });

  it('has no form that can only fail while Saldo does not know its address', async () => {
    open({ redirectUrl: null });
    expect(await content().findByText('Saldo kent zijn publieke adres nog niet.')).toBeTruthy();
    expect(document.getElementById('in-content')!.querySelector('input, form')).toBeNull();
    expect(content().getByText(READS)).toBeTruthy();
  });

  it('replaces the key without the first step, says that you sign in again, and can go back', async () => {
    const { api } = open({ ...SAXO });
    fireEvent.click(await screen.findByRole('button', { name: 'Sleutel vervangen' }));
    expect(screen.queryByRole('link', { name: 'Saxo openen' })).toBeNull();
    expect(content().getByText(/^Daarna meld je je opnieuw aan bij Saxo\./)).toBeTruthy();
    type();
    fireEvent.click(button('Annuleren'));
    fireEvent.click(button('Sleutel vervangen'));
    expect(typed()).not.toMatch(/verzonnen/);
    type();
    fireEvent.click(button('Opslaan en testen'));
    await waitFor(() => expect(toast()).toBe('Sleutel vervangen'));
    expect(api.saveSaxo).toHaveBeenCalledTimes(1);
    expect(content().getByText('Nog niet aangemeld')).toBeTruthy();
  });

  it('goes to Saxo to sign in, once, and stays busy until the browser leaves', async () => {
    const { api, go } = open({ state: 'new' });
    expect(await content().findByText('Saxo vraagt je wachtwoord op zijn eigen pagina. Saldo ziet het nooit.')).toBeTruthy();
    fireEvent.click(button('Aanmelden bij Saxo'));
    await waitFor(() => expect(go.mock.calls).toEqual([['https://saxo.example.com/aanmelden']]));
    expect(api.saxoLogin.mock.calls).toEqual([[undefined]]);
    const busy = content().getByRole('button', { name: 'Naar Saxo…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    // Back from Saxo's page with the button of the browser, which can bring the page back as it was.
    act(() => void window.dispatchEvent(new Event('pageshow')));
    expect(button('Aanmelden bij Saxo').disabled).toBe(false);

    api.saxoLogin.mockRejectedValueOnce(new ApiError(503, 'unavailable', 'Saxo is nu niet bereikbaar. Probeer het later opnieuw.'));
    fireEvent.click(button('Aanmelden bij Saxo'));
    expect((await screen.findByRole('alert')).textContent).toBe('Saxo is nu niet bereikbaar. Probeer het later opnieuw.');
    expect(document.activeElement).toBe(button('Aanmelden bij Saxo'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('replaces what was typed only after a yes', async () => {
    const { api, go } = open({ state: 'new', accountId: ETFS.id });
    api.saxoLogin.mockImplementation(async (yes) => {
      if (!yes) throw new ApiError(409, 'typed_trades', TYPED);
      return { url: 'https://saxo.example.com/aanmelden' };
    });
    const ask = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Aanmelden bij Saxo' }));
      return within(await screen.findByRole('dialog', { name: 'Je eigen aankopen vervangen?' }));
    };
    let sheet = await ask();
    expect(sheet.getByText(TYPED)).toBeTruthy();
    expect(sheet.getByText('Wat je zelf intikte, verdwijnt zodra de aankopen van Saxo binnen zijn.')).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Annuleren' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button('Aanmelden bij Saxo'));
    // The no is kept: the next time it asks again.
    sheet = await ask();
    expect(api.saxoLogin.mock.calls).toEqual([[undefined], [undefined]]);
    expect(go).not.toHaveBeenCalled();

    fireEvent.click(sheet.getByRole('button', { name: 'Vervangen en aanmelden' }));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(api.saxoLogin.mock.calls[2]).toEqual([true]);
  });

  it('says when it last fetched, what was left out and why, and leads to the account', async () => {
    open({ ...SAXO, skipped: ['Fonds Wereld (TransferIn)', 'Fonds Oost (Option)'] });
    expect(await content().findByText('Aangemeld')).toBeTruthy();
    expect(content().getByText('Laatst opgehaald: vandaag 04:05')).toBeTruthy();
    expect(within(content().getByRole('list', { name: 'Niet overgenomen' })).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Fonds Wereld (TransferIn)', 'Fonds Oost (Option)']);
    expect(content().getByText(/^Saldo neemt alleen aankopen en verkopen over van/)).toBeTruthy();
    expect(content().getByRole('link', { name: 'Naar de rekening' }).getAttribute('href')).toBe('/rekeningen/8');
    expect(content().getByText(READS)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Aanmelden bij Saxo' })).toBeNull();
  });

  it('says that Saxo could not be reached, and asks to sign in when the session has ended', async () => {
    open({ ...SAXO, fetchError: 'offline' });
    expect(await content().findByText('Saxo was niet bereikbaar. Saldo probeert het later vanzelf opnieuw.')).toBeTruthy();
    expect(content().getByText('Laatst opgehaald: vandaag 04:05')).toBeTruthy();
    cleanup();
    open({ ...SAXO, state: 'ended', sessionUntil: null });
    expect(await content().findByText(AGAIN)).toBeTruthy();
    expect(content().getByText(/^Er is niets verloren\./)).toBeTruthy();
    expect(button('Aanmelden bij Saxo')).toBeTruthy();
  });

  it('asks again every 3 seconds while it fetches, also after an error, until it is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api } = open({ ...SAXO, accountId: null, lastFetch: null, fetching: true });
    expect(await content().findByText(/^Saldo haalt nu je aankopen en verkopen op\./)).toBeTruthy();
    expect(api.saxo).toHaveBeenCalledTimes(1);
    api.saxo.mockRejectedValueOnce(offline()).mockResolvedValue(SAXO);
    await pass(3000);
    expect(api.saxo).toHaveBeenCalledTimes(2);
    expect(content().getByText(/^Saldo haalt nu/)).toBeTruthy();
    await pass(3000);
    expect(await content().findByText('Laatst opgehaald: vandaag 04:05')).toBeTruthy();
    await pass(9000);
    expect(api.saxo).toHaveBeenCalledTimes(3);
  });

  it('stops asking when the page closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api, unmount } = open({ ...SAXO, fetching: true });
    await content().findByText(/^Saldo haalt nu/);
    unmount();
    await pass(9000);
    expect(api.saxo).toHaveBeenCalledTimes(1);
  });

  it('unlinks after asking: the key and the sign-in go, the account stays', async () => {
    const { api } = open({ ...SAXO });
    fireEvent.click(await screen.findByRole('button', { name: 'Ontkoppelen' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuleren' }));
    expect(document.activeElement).toBe(button('Ontkoppelen'));
    fireEvent.click(button('Ontkoppelen'));
    const sheet = within(screen.getByRole('dialog', { name: 'Saxo ontkoppelen?' }));
    expect(screen.getByRole('dialog').textContent).toContain('Saldo wist je App Key, je App Secret en je aanmelding bij Saxo. Je rekening blijft, met al haar aankopen en verkopen. Nieuwe typ je vanaf dan zelf in.');
    let done!: (v: null) => void;
    api.removeSaxo.mockReturnValueOnce(new Promise((yes) => (done = yes)));
    fireEvent.click(sheet.getByRole('button', { name: 'Ontkoppelen' }));
    expect((sheet.getByRole('button', { name: 'Ontkoppelen…' }) as HTMLButtonElement).disabled).toBe(true);
    api.saxo.mockResolvedValue({ ...SAXO, state: null });
    await act(async () => done(null));
    expect(await content().findByText('Nog niet ingesteld')).toBeTruthy();
    expect(field('Plak de App Key').value).toBe('');
    expect(toast()).toBe('Saxo is ontkoppeld');
    expect(api.deleteAccount).not.toHaveBeenCalled();
  });
});

describe('Back from Saxo', () => {
  const back = (query: string, saxo: Partial<SaxoLink> = {}, strict = false) => {
    const api = stubApi({ saxo: { ...NO_SAXO, state: 'new', ...saxo }, accounts: [ETFS] });
    renderAt('/instellingen/saxo/terug' + query, ME, strict);
    return api;
  };
  const answer = '?code=' + CODE + '&state=' + STATE;
  const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
  const way = () => screen.getByRole('link', { name: 'Naar Saxo in Instellingen' }).getAttribute('href');

  it('takes the code out of the address, posts it once (also in StrictMode), and opens the account when the purchases are in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const log = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const api = back(answer, {}, true);
    const title = await heading('Je bent aangemeld');
    await waitFor(() => expect(document.activeElement).toBe(title));
    await waitFor(() => expect(where()).toBe('/instellingen/saxo/terug'));
    expect(screen.getByText(/De eerste keer kan dat enkele minuten duren\. Je mag deze pagina verlaten: het ophalen gaat door\./)).toBeTruthy();
    expect(document.body.innerHTML + JSON.stringify([localStorage, sessionStorage])).not.toMatch(/c0de|st4te/);

    api.saxo.mockResolvedValue(SAXO);
    const alerts = api.alerts.mock.calls.length;
    await pass(3000);
    expect(await screen.findByRole('heading', { name: 'Posities' })).toBeTruthy();
    expect(where()).toBe('/rekeningen/8');
    expect(api.alerts.mock.calls.length).toBeGreaterThan(alerts);
    expect(api.saxoCallback.mock.calls).toEqual([[CODE, STATE]]);
    expect(JSON.stringify(log.flatMap((l) => l.mock.calls))).not.toMatch(/c0de|st4te/);
  });

  it('says so when signing in worked and fetching did not, when there is nothing yet, and when Saxo ended it at once', async () => {
    const ends: [Partial<SaxoLink>, string, RegExp][] = [
      [{ lastFetch: null, accountId: null, fetchError: 'offline' }, 'Aangemeld, ophalen lukt nog niet', /Saldo probeert het vanzelf opnieuw\./],
      // With an account from before too: it would show the old purchases as if they were the last.
      [{ fetchError: 'offline' }, 'Aangemeld, ophalen lukt nog niet', /Saldo probeert het vanzelf opnieuw\./],
      [{ accountId: null }, 'Aangemeld, nog geen aankopen', /Wat je er koopt, komt later vanzelf binnen\./],
      [{ accountId: null, state: 'ended' }, AGAIN, /Begin opnieuw/],
    ];
    for (const [link, title, text] of ends) {
      const api = back(answer);
      api.saxo.mockResolvedValue({ ...SAXO, ...link });
      expect(await heading(title)).toBeTruthy();
      expect(screen.getByText(text)).toBeTruthy();
      expect(way()).toBe('/instellingen/saxo');
      cleanup();
    }
  });

  it('says on a reload that this sign-in is over, and posts nothing', async () => {
    const api = back('');
    expect(await heading('Deze aanmelding is verlopen of al gebruikt.')).toBeTruthy();
    expect(way()).toBe('/instellingen/saxo');
    expect([api.saxoCallback.mock.calls.length, api.saxo.mock.calls.length]).toEqual([0, 0]);
  });

  it('shows why Saldo or Saxo refused it, with the way back', async () => {
    const no = 'Saxo aanvaardt deze aanmelding niet. Kijk het App Secret van je app na en begin opnieuw.';
    const api = stubApi();
    api.saxoCallback.mockRejectedValue(new ApiError(400, 'invalid', no));
    renderAt('/instellingen/saxo/terug' + answer);
    expect(await heading('Aanmelden lukt niet')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(no);
    expect(way()).toBe('/instellingen/saxo');
    expect(api.saxo).not.toHaveBeenCalled();
  });

  it('spends the state when signing in was stopped at Saxo, and says that nothing changed whatever comes back', async () => {
    const api = stubApi();
    api.saxoCallback.mockRejectedValue(new ApiError(400, 'invalid', 'Deze aanmelding is verlopen of ongeldig. Begin opnieuw.'));
    renderAt('/instellingen/saxo/terug?error=access_denied&state=' + STATE, ME, true);
    expect(await heading('Aanmelden gestopt')).toBeTruthy();
    await waitFor(() => expect(where()).toBe('/instellingen/saxo/terug'));
    expect(api.saxoCallback.mock.calls).toEqual([['', STATE]]);
    expect(screen.getByText('Het aanmelden bij Saxo is gestopt. Er is niets veranderd.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(way()).toBe('/instellingen/saxo');
  });
});

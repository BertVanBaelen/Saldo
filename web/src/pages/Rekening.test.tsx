import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNTS, asMember, CONNECTIONS, FONDS, GEDEELD, GROWTH, NEW_MANUAL, renderAt, SPAAR, stubApi, UNLINKED, ZICHT } from '../test/helpers';
import { ApiError } from '../lib/api';
import type { Account, BalancePoint, Growth } from '../lib/types';
import { removalSplit } from './Rekening';

const card = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;

describe('Rekening · a bank account', () => {
  it('shows the balance against its own buffer, the history, recent transactions and the sync source', async () => {
    const api = stubApi();
    renderAt('/rekeningen/1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' })).toBeTruthy();
    expect(screen.getByText('€ 1.968,82')).toBeTruthy();
    expect(screen.getByText('€ 1.068,82 boven je buffer van € 900,00')).toBeTruthy();
    expect(screen.getByText('BE68 •••• •••• 4821')).toBeTruthy();

    const hist = card('Saldoverloop');
    expect(await within(hist).findByText('Onder de buffer')).toBeTruthy();
    expect(within(hist).getByText('1 dag')).toBeTruthy();

    const tx = card('Recente transacties');
    expect(await within(tx).findByText('Bol.com')).toBeTruthy();
    expect(within(tx).getByRole('link', { name: /Alle transacties/ }).getAttribute('href')).toBe('/transacties?rekening=1');
    expect(api.transactions).toHaveBeenCalledWith(expect.objectContaining({ account: 1, limit: 5 }), expect.anything());

    const sync = card('Synchronisatie');
    expect(await within(sync).findByText('tot 30 november 2026 · nog 12 dagen')).toBeTruthy();
    expect(within(sync).getByRole('link', { name: /Opnieuw autoriseren/ }).getAttribute('href')).toBe('/bankkoppelingen/koppelen?koppeling=1');
    // A bank account's balance comes from the bank: no "Saldo bijwerken", no delete.
    expect(screen.queryByRole('heading', { name: 'Saldo bijwerken' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Rekening verwijderen' })).toBeNull();
  });

  it('counts calendar days under the buffer, not balance points, when the history has gaps', async () => {
    // Buffer € 900. One point per sync day, with gaps: under from 4 to 8 Nov (4 days), 12 to 14 Nov (2 days)
    // and from 16 Nov through today, 18 Nov (3 days). Three points are under the buffer, nine days.
    const balances = {
      1: [
        { date: '2026-11-01', balance: 200000, origin: 'bank' as const, ownIn: null },
        { date: '2026-11-04', balance: 50000, origin: 'bank' as const, ownIn: null },
        { date: '2026-11-08', balance: 200000, origin: 'bank' as const, ownIn: null },
        { date: '2026-11-12', balance: 10000, origin: 'bank' as const, ownIn: null },
        { date: '2026-11-14', balance: 150000, origin: 'bank' as const, ownIn: null },
        { date: '2026-11-16', balance: 40000, origin: 'bank' as const, ownIn: null },
      ],
    };
    stubApi({ balances });
    renderAt('/rekeningen/1');
    const hist = await screen.findByRole('heading', { name: 'Saldoverloop' }).then((h) => h.closest('section') as HTMLElement);
    await within(hist).findByText('Onder de buffer');
    expect(within(hist).getByText('9 dagen')).toBeTruthy();
  });

  it('removes the link and keeps the history', async () => {
    const api = stubApi();
    renderAt('/rekeningen/1');
    fireEvent.click(await screen.findByRole('button', { name: /Koppeling verwijderen/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /Geschiedenis bewaren/ }).getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByText(/Zichtrekening en alle transacties en saldi ervan worden gewist\. Gedeelde rekening blijft bestaan/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Koppeling verwijderen' }));
    await waitFor(() => expect(api.removeConnection).toHaveBeenCalledWith(1, 'keep'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('location').textContent).toBe('/rekeningen/1');
  });

  it('asks a second, explicit step before it deletes history', async () => {
    const api = stubApi();
    renderAt('/rekeningen/1');
    fireEvent.click(await screen.findByRole('button', { name: /Koppeling verwijderen/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Geschiedenis verwijderen/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verder' }));
    expect(api.removeConnection).not.toHaveBeenCalled();

    expect(await within(dialog).findByRole('heading', { name: 'Zichtrekening definitief wissen?' })).toBeTruthy();
    const go = within(dialog).getByRole('button', { name: 'Definitief verwijderen' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Ik begrijp dat deze geschiedenis weg is' }));
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(api.removeConnection).toHaveBeenCalledWith(1, 'delete'));
    // The account itself is gone: back to Rekeningen.
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/rekeningen'));
  });

  it('offers "Nu opnieuw proberen" when the sync failed, and not when it works', async () => {
    const api = stubApi({ accounts: [{ ...ZICHT, syncStatus: 'failed' }, SPAAR, GEDEELD] });
    const { unmount } = renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    const retry = await within(card('Synchronisatie')).findByRole('button', { name: 'Nu opnieuw proberen' });
    expect(retry.className).toBe('btn btn--primary btn--block');
    fireEvent.click(retry);
    await waitFor(() => expect(api.sync).toHaveBeenCalledTimes(1));
    unmount();

    stubApi();
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    await within(card('Synchronisatie')).findByRole('button', { name: /Koppeling verwijderen/ });
    expect(within(card('Synchronisatie')).queryByRole('button', { name: 'Nu opnieuw proberen' })).toBeNull();
  });

  it('says why the sync of the account failed: its error code and last attempt', async () => {
    stubApi({ accounts: [{ ...ZICHT, syncStatus: 'failed', syncError: 'ASPSP_ERROR', lastAttempt: ZICHT.lastSync } as typeof ZICHT, SPAAR, GEDEELD] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(within(card('Synchronisatie')).getByText('Foutcode ASPSP_ERROR · laatste poging vandaag 04:02')).toBeTruthy();
  });

  it('shows what the last sync got from the bank and kept', async () => {
    const syncReport = { at: ZICHT.lastSync!, from: '2026-11-02', fetched: 12, added: 0, newest: '2026-11-18', balanceDate: '2026-11-18', idTail: 'a3f9' };
    stubApi({ accounts: [{ ...ZICHT, syncReport }, SPAAR, GEDEELD] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(within(card('Synchronisatie')).getByText('Laatste synchronisatie: de bank gaf 12 transacties vanaf 2 november, 0 nieuw (nieuwste 18 november), saldo van 18 november · bank-id …a3f9')).toBeTruthy();
  });

  it('shows no sync line before the first sync', async () => {
    stubApi({ accounts: [{ ...ZICHT, syncReport: null }, SPAAR, GEDEELD] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(within(card('Synchronisatie')).queryByText(/Laatste synchronisatie:/)).toBeNull();
  });

  it('says when the last consent left the account out', async () => {
    stubApi({ accounts: [{ ...ZICHT, syncStatus: 'failed', syncError: 'not_shared', lastAttempt: ZICHT.lastSync } as typeof ZICHT, SPAAR, GEDEELD] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(within(card('Synchronisatie')).getByText(/Niet gedeeld bij de laatste toestemming/)).toBeTruthy();
  });

  it('shows an account whose link was removed as not linked, with the way back', async () => {
    stubApi({ accounts: [UNLINKED, SPAAR], connections: [] });
    renderAt('/rekeningen/1');
    const sync = await screen.findByRole('heading', { name: 'Synchronisatie' });
    const box = sync.closest('section') as HTMLElement;
    expect(within(box).getByText('Niet meer gekoppeld')).toBeTruthy();
    expect(within(box).getByRole('link', { name: /Bank opnieuw koppelen/ }).getAttribute('href')).toBe('/bankkoppelingen/koppelen');
    expect(within(box).queryByRole('button', { name: /Koppeling verwijderen/ })).toBeNull();
    expect(screen.getByText('Argenta · niet meer gekoppeld · stand van 17 nov')).toBeTruthy();
  });

  it('is read-only for a member with read permission', async () => {
    stubApi({ accounts: [ZICHT, asMember('read')], connections: [] });
    renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    expect((screen.getByLabelText('Naam') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Opslaan' })).toBeNull();
    const sync = within(card('Synchronisatie'));
    expect(sync.getByText('Via de koppeling van Partner')).toBeTruthy();
    expect(sync.getByText('Je beheert alleen je eigen koppelingen.')).toBeTruthy();
    // Without a link of their own: only the carrier line, no role line.
    expect(sync.queryByText(/Je koppeling is reserve/)).toBeNull();
  });

  it('says nothing about sources on a one-link personal account', async () => {
    stubApi();
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    const sync = within(card('Synchronisatie'));
    await sync.findByText(/Alleen jouw koppeling houdt deze rekening bij/);
    expect(sync.getByText('Primair')).toBeTruthy();
    expect(sync.queryByText(/Via de koppeling van/)).toBeNull();
    expect(sync.queryByText(/hoofdkoppeling is gestopt/)).toBeNull();
    expect(sync.queryByText(/Je koppeling is reserve/)).toBeNull();
  });

  it('says whose link carries the account when it is not yours, and that yours is the reserve', async () => {
    const reserve = { ...asMember('edit'), sourceRole: 'reserve' as const };
    stubApi({ accounts: [ZICHT, reserve] });
    renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    const sync = within(card('Synchronisatie'));
    expect(await sync.findByText('Via de koppeling van Partner')).toBeTruthy();
    expect(await sync.findByText('Je koppeling is reserve: ze neemt over als de koppeling van Partner stopt.')).toBeTruthy();
    expect(await sync.findByText('Reserve')).toBeTruthy();
    expect(sync.queryByText('Primair')).toBeNull();
    expect(sync.queryByText(/Alleen jouw koppeling houdt/)).toBeNull();
  });

  it('says plainly that the main link stopped while a reserve link carries the account', async () => {
    const viaOther = { ...GEDEELD, carriedBy: { name: 'Partner', me: false }, viaReserve: true };
    stubApi({ accounts: [ZICHT, viaOther] });
    const first = renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    expect(await within(card('Synchronisatie')).findByText('De hoofdkoppeling is gestopt: de koppeling van Partner houdt deze rekening nu bij.')).toBeTruthy();
    first.unmount();

    // My own reserve link carries it: no reserve sentence, "jouw koppeling".
    const viaMine = { ...GEDEELD, sourceRole: 'reserve' as const, carriedBy: { name: 'Bert', me: true }, viaReserve: true };
    stubApi({ accounts: [ZICHT, viaMine] });
    renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    const sync = within(card('Synchronisatie'));
    expect(await sync.findByText('De hoofdkoppeling is gestopt: jouw koppeling houdt deze rekening nu bij.')).toBeTruthy();
    expect(sync.queryByText(/Je koppeling is reserve/)).toBeNull();
  });

  it('keeps the reserve sentence generic when it cannot name the other link', async () => {
    stubApi({ accounts: [ZICHT, { ...GEDEELD, sourceRole: 'reserve' as const, carriedBy: null }] });
    renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    expect(await within(card('Synchronisatie')).findByText('Je koppeling is reserve: ze neemt over als de andere koppeling stopt.')).toBeTruthy();
  });

  it('says so when the account does not exist (or is not yours)', async () => {
    stubApi();
    renderAt('/rekeningen/99');
    expect(await screen.findByText('Deze rekening bestaat niet (meer)')).toBeTruthy();
  });
});

describe('Rekening · a manual account', () => {
  it('updates the balance of a current account as before, without own money', async () => {
    const contant: Account = { ...ZICHT, id: 3, name: 'Contant', source: 'manual', iban: null, balance: 25000, balanceDate: '2026-10-02', bank: null, lastSync: null, syncStatus: null, sourceRole: null, carriedBy: null };
    const api = stubApi({
      accounts: [contant],
      balances: {
        3: [
          { date: '2026-09-02', balance: 5000, origin: 'manual', ownIn: null },
          { date: '2026-10-02', balance: 25000, origin: 'manual', ownIn: null },
        ],
      },
    });
    renderAt('/rekeningen/3');
    const upd = (await screen.findByRole('heading', { name: 'Saldo bijwerken' })).closest('section') as HTMLElement;
    expect(within(upd).getByText('Laatst bijgewerkt op 2 oktober 2026')).toBeTruthy();
    expect(await within(upd).findByText('+€ 200,00')).toBeTruthy();
    expect(within(upd).queryByLabelText(/gestort/)).toBeNull();
    expect(within(upd).getAllByRole('button').map((b) => b.textContent)).toEqual(['Opslaan']);
    expect(card('Saldoverloop')).toBeTruthy();
    expect(api.growth).not.toHaveBeenCalled();

    fireEvent.click(within(upd).getByRole('button', { name: 'Opslaan' }));
    expect(within(upd).getByText('Vul het saldo in, bijvoorbeeld 12.900,00.')).toBeTruthy();
    expect(api.setBalance).not.toHaveBeenCalled();

    fireEvent.change(within(upd).getByLabelText('Saldo'), { target: { value: '300,00' } });
    // AsyncButton shows "Opslaan…" for the microtask after the first click: wait for the button to be back.
    fireEvent.click(await within(upd).findByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledTimes(1));
    // The server refuses own money on a current account.
    expect(api.setBalance.mock.calls[0]).toStrictEqual([3, { balance: 30000, date: '2026-11-18' }]);
    await waitFor(() => expect(api.balances).toHaveBeenCalledTimes(2));
  });

  it('starts empty for a manual account without a balance yet', async () => {
    stubApi({ accounts: [NEW_MANUAL] });
    renderAt('/rekeningen/7');
    expect(await screen.findByText('Nog geen saldo. Vul het saldo in bij Saldo bijwerken.')).toBeTruthy();
    expect(screen.getByText('Handmatig · nog geen saldo')).toBeTruthy();
    expect(screen.getByText('Geen IBAN')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Synchronisatie' })).toBeNull();
  });

  it('deletes a manual account after confirmation', async () => {
    const api = stubApi();
    renderAt('/rekeningen/2');
    const del = (await screen.findByRole('heading', { name: 'Rekening verwijderen' })).closest('section') as HTMLElement;
    fireEvent.click(within(del).getByRole('button', { name: /Rekening verwijderen/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/saldogeschiedenis \(2 updates\)/)).toBeTruthy();
    expect(api.deleteAccount).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rekening verwijderen' }));
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/rekeningen'));
    // The sidebar badge and the Start alert load again: its transfers no longer count.
    expect(api.alerts).toHaveBeenCalledTimes(2);
    expect(api.transactions).toHaveBeenCalledWith({ uncategorised: true, scope: 'alles', limit: 1 });
  });

  it('refreshes the badge and alerts after a new IBAN, not after a rename', async () => {
    const api = stubApi();
    renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    const set = card('Instellen');
    fireEvent.change(within(set).getByLabelText('Naam'), { target: { value: 'Spaarpot' } });
    fireEvent.click(within(set).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    await screen.findByText('Spaarpot opgeslagen');
    expect(api.alerts).toHaveBeenCalledTimes(1);

    fireEvent.change(within(set).getByLabelText(/IBAN/), { target: { value: 'BE83 3630 1234 5615' } });
    fireEvent.click(within(set).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenLastCalledWith(2, { iban: 'BE83 3630 1234 5615' }));
    await waitFor(() => expect(api.alerts).toHaveBeenCalledTimes(2));
  });
});

describe('Rekening · interest apart from what you put in', () => {
  const point = (date: string, balance: number, ownIn: number | null = null): BalancePoint => ({ date, balance, origin: 'manual', ownIn });
  const update = async (title = 'Saldo bijwerken') => within((await screen.findByRole('heading', { name: title })).closest('section') as HTMLElement);
  type Box = Awaited<ReturnType<typeof update>>;
  const field = (box: Box, label: string | RegExp) => box.getByLabelText(label) as HTMLInputElement;
  const type = (box: Box, label: string | RegExp, value: string) => fireEvent.change(field(box, label), { target: { value } });
  const save = async (box: Box) => fireEvent.click(await box.findByRole('button', { name: 'Opslaan' }));
  const tap = async (box: Box, date: RegExp) => {
    fireEvent.click(await box.findByRole('button', { name: date }));
    return within(await screen.findByRole('dialog'));
  };
  /** The page without an estimate and without transfers: € 1.000,00 typed on 2 October. */
  const plain = { accounts: [{ ...SPAAR, balance: 100000, estimate: null }], balances: { 2: [point('2026-10-02', 100000)] }, growth: { transfers: [] } };

  it('proposes the recognised transfers, follows the date until you type, and saves what stands there', async () => {
    const api = stubApi();
    renderAt('/rekeningen/2');
    const box = await update();
    expect(field(box, 'Zelf gestort sinds 2 oktober').value).toBe('400,00');
    type(box, 'Saldo', '12.936,00');
    expect(box.getByText('Dat geeft € 36,00 rente.')).toBeTruthy();
    type(box, 'Datum', '2026-10-10');
    expect(field(box, /Zelf gestort/).value).toBe('200,00');
    type(box, 'Datum', '2026-11-18');
    await save(box);
    // Untouched, and sent all the same: interest once shown does not change when the bank link goes.
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, { balance: 1293600, date: '2026-11-18', ownIn: 40000 }));
    // What hangs on it loads again: the rows and the growth.
    await waitFor(() => expect(api.balances).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.growth).toHaveBeenCalledTimes(2));

    // Typed: it stays yours, whatever the date.
    type(box, 'Saldo', '12.500');
    type(box, /Zelf gestort/, '−150');
    type(box, 'Datum', '2026-10-10');
    expect(field(box, /Zelf gestort/).value).toBe('−150');
    // Saldo says what it recognised when that is something else.
    expect(box.getByText(/Saldo herkende € 200,00/)).toBeTruthy();
    expect(box.getByText('Dat geeft € 150,00 rente.')).toBeTruthy();
    await save(box);
    await waitFor(() => expect(api.setBalance).toHaveBeenLastCalledWith(2, { balance: 1250000, date: '2026-10-10', ownIn: -15000 }));
  });

  it('shows a deposit that has not arrived as interest before you save, and proposes it on the row afterwards', async () => {
    const api = stubApi(plain);
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Saldo', '1.500');
    type(box, 'Zelf gestort sinds 2 oktober', '0');
    expect(box.getByText('Dat geeft € 500,00 rente.')).toBeTruthy();

    // The bank sends yesterday's transfer after this save.
    api.balances.mockImplementation(async () => [point('2026-10-02', 100000), point('2026-11-18', 150000, 0)]);
    api.growth.mockImplementation(async (_id, period) => ({ ...GROWTH, period, transfers: [{ date: '2026-11-17', amount: 50000, count: 1 }] }));
    await save(box);
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, { balance: 150000, date: '2026-11-18', ownIn: 0 }));

    const sheet = await tap(box, /18 nov 2026/);
    expect(sheet.getByRole('heading', { name: 'Saldo van 18 november 2026' })).toBeTruthy();
    expect(sheet.queryByLabelText('Datum')).toBeNull();
    expect(field(sheet, 'Saldo').value).toBe('1.500,00');
    expect(field(sheet, 'Zelf gestort sinds 2 oktober').value).toBe('500,00');
    expect(sheet.getByText('Dat geeft geen rente.')).toBeTruthy();
    await save(sheet);
    await waitFor(() => expect(api.setBalance).toHaveBeenLastCalledWith(2, { balance: 150000, date: '2026-11-18', ownIn: 50000 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps own money you typed when Saldo recognises less of it', async () => {
    // € 600 of your own, of which € 100 came from someone else's bank.
    stubApi({ ...plain, balances: { 2: [point('2026-10-02', 100000), point('2026-11-02', 163600, 60000)] }, growth: { transfers: [{ date: '2026-10-20', amount: 50000, count: 1 }] } });
    renderAt('/rekeningen/2');
    const box = await update();
    expect(await box.findByText('+€ 36,00')).toBeTruthy();
    const sheet = await tap(box, /2 nov 2026/);
    expect(field(sheet, /Zelf gestort/).value).toBe('600,00');
    expect(sheet.getByText('Dat geeft € 36,00 rente.')).toBeTruthy();
  });

  it('proposes what Saldo recognised instead of own money that gives a loss on savings', async () => {
    // Stored as 0; then € 200 went out and arrived later from the bank.
    stubApi({ ...plain, balances: { 2: [point('2026-10-02', 100000), point('2026-11-18', 80000, 0)] }, growth: { transfers: [{ date: '2026-11-17', amount: -20000, count: 1 }] } });
    renderAt('/rekeningen/2');
    const sheet = await tap(await update(), /18 nov 2026/);
    expect(field(sheet, /Zelf gestort/).value).toBe('−200,00');
    expect(sheet.getByText('Dat geeft geen rente.')).toBeTruthy();
  });

  it('keeps own money that gives a loss when what Saldo recognised would turn a part of it into interest', async () => {
    // € 600 of your own, of which € 500 recognised; the balance is corrected to € 1.550.
    stubApi({ ...plain, balances: { 2: [point('2026-10-02', 100000), point('2026-11-18', 160000, 60000)] }, growth: { transfers: [{ date: '2026-11-17', amount: 50000, count: 1 }] } });
    renderAt('/rekeningen/2');
    const sheet = await tap(await update(), /18 nov 2026/);
    type(sheet, 'Saldo', '1.550');
    expect(field(sheet, /Zelf gestort/).value).toBe('600,00');
    expect(sheet.getByText('Dat is € 50,00 minder dan je zelf stortte.')).toBeTruthy();
  });

  it('saves under the day of the server when the app stayed open past midnight', async () => {
    // 23:00 in Brussels.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T22:00:00Z') });
    try {
      const api = stubApi(plain);
      renderAt('/rekeningen/2');
      const box = await update();
      const comeBack = () => fireEvent(document, new Event('visibilitychange'));
      comeBack();
      fireEvent.focus(field(box, 'Saldo'));
      expect(field(box, 'Datum').value).toBe('2026-11-18');
      expect(api.growth).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-11-18T23:30:00Z'));
      api.growth.mockImplementation(async (_id, period) => ({ ...GROWTH, period, today: '2026-11-19', transfers: [{ date: '2026-11-19', amount: 20000, count: 1 }] }));
      // A phone that wakes up may have no network yet: the old day is not saved, and the next time it asks again.
      api.growth.mockRejectedValueOnce(new Error('weg'));
      comeBack();
      expect(await within(card('Rente')).findByRole('alert')).toBeTruthy();
      expect((box.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement).disabled).toBe(true);
      // Nor does a window that stayed in front all night come back: a field of the form asks too.
      const loads = [api.accounts, api.balances].map((f) => f.mock.calls.length);
      fireEvent.focus(field(box, 'Saldo'));
      await waitFor(() => expect(field(box, 'Datum').value).toBe('2026-11-19'));
      // The amount on top and the rows are of the same day as the chart.
      expect([api.accounts, api.balances].map((f) => f.mock.calls.length)).toEqual(loads.map((n) => n + 1));
      expect(field(box, 'Datum').max).toBe('2026-11-19');
      // The transfer of today is in the proposal, and the balance is saved under its day: nothing counts twice.
      expect(field(box, /Zelf gestort/).value).toBe('200,00');
      type(box, 'Saldo', '1.200');
      await save(box);
      await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, { balance: 120000, date: '2026-11-19', ownIn: 20000 }));

      // A day you chose stays yours.
      type(box, 'Datum', '2026-11-10');
      vi.setSystemTime(new Date('2026-11-20T08:00:00Z'));
      api.growth.mockImplementation(async (_id, period) => ({ ...GROWTH, period, today: '2026-11-20' }));
      comeBack();
      await waitFor(() => expect(field(box, 'Datum').max).toBe('2026-11-20'));
      expect(field(box, 'Datum').value).toBe('2026-11-10');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not save while the history is not the last one, and says when it did not load', async () => {
    const api = stubApi(plain);
    renderAt('/rekeningen/2');
    const box = await update();
    const button = () => box.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement;
    await waitFor(() => expect(button().disabled).toBe(false));
    type(box, 'Saldo', '1.036');
    const waits = () => box.getByRole('button', { name: 'Even laden…' }) as HTMLButtonElement;
    let fail = (_e: Error) => {};
    api.balances.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    fireEvent.click(button());
    // The balance is saved, and the form would still measure from the one before.
    await waitFor(() => expect(api.balances).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(waits().disabled).toBe(true));
    await act(async () => fail(new Error('weg')));
    // Once, in the form.
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Laden lukt niet\. /);
    expect(box.getByRole('alert')).toBeTruthy();
    expect(box.getAllByRole('listitem')).toHaveLength(1);
    expect(button().disabled).toBe(true);
    fireEvent.click(box.getByRole('button', { name: 'Opnieuw proberen' }));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says in the sheet of a row too why it cannot save yet, and keeps what you typed there', async () => {
    const api = stubApi(plain);
    renderAt('/rekeningen/2');
    const sheet = await tap(await update(), /2 okt 2026/);
    type(sheet, 'Saldo', '1.010');
    api.balances.mockRejectedValueOnce(new Error('weg'));
    // The device is on another day than the answer: everything loads again.
    fireEvent(document, new Event('visibilitychange'));
    expect(await sheet.findByRole('alert')).toBeTruthy();
    expect((sheet.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sheet.getByRole('button', { name: 'Opnieuw proberen' }));
    await waitFor(() => expect((sheet.getByRole('button', { name: 'Opslaan' }) as HTMLButtonElement).disabled).toBe(false));
    expect(field(sheet, 'Saldo').value).toBe('1.010');
  });

  it('gives who may only read the error of the history above the rows', async () => {
    const api = stubApi({ accounts: [{ ...SPAAR, kind: 'shared', members: GEDEELD.members, role: 'member', permission: 'read' }] });
    renderAt('/rekeningen/2');
    await update('Geschiedenis');
    api.balances.mockRejectedValueOnce(new Error('weg'));
    fireEvent(document, new Event('visibilitychange'));
    fireEvent.click(await screen.findByRole('button', { name: 'Opnieuw proberen' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('keeps what you typed while the growth is asked again after an error', async () => {
    const api = stubApi(plain);
    api.growth.mockRejectedValueOnce(new Error('weg'));
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Saldo', '1.036');
    let answer = (_g: Growth) => {};
    api.growth.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(await within(card('Rente')).findByRole('button', { name: /Opnieuw/ }));
    await waitFor(() => expect(api.growth).toHaveBeenCalledTimes(2));
    expect(field(box, 'Saldo').value).toBe('1.036');
    expect(box.getByRole('heading', { name: 'Saldo bijwerken' }).isConnected).toBe(true);
    // Without the recognised transfers it would ask for the wrong own money.
    expect((box.getByRole('button', { name: 'Even laden…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => answer(GROWTH));
    expect(field(box, /Zelf gestort/).value).toBe('400,00');
    expect(field(box, 'Saldo').value).toBe('1.036');
  });

  it('sends unknown when the field stays empty, and says so on the row', async () => {
    const api = stubApi({ ...plain, balances: { 2: [point('2026-09-02', 90000), point('2026-10-02', 100000)] } });
    renderAt('/rekeningen/2');
    const box = await update();
    const rows = (await box.findAllByRole('listitem')).map((r) => r.textContent);
    expect(rows[0]).toContain('rente onbekend');
    expect(rows[1]).toContain('begin');
    expect(field(box, 'Zelf gestort sinds 2 oktober').value).toBe('');
    type(box, 'Saldo', '1.500');
    expect(box.getByText('Zo blijft de rente onbekend: alles telt als zelf gestort.')).toBeTruthy();
    await save(box);
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, { balance: 150000, date: '2026-11-18', ownIn: null }));
  });

  it('counts the first balance of a savings account as own money, whatever Saldo recognised before it', async () => {
    const api = stubApi({ ...plain, growth: { transfers: [{ date: '2026-09-01', amount: 60000, count: 1 }, { date: '2026-10-02', amount: 5000, count: 1 }] } });
    renderAt('/rekeningen/2');
    const box = await update();
    const sheet = await tap(box, /2 okt 2026/);
    expect(sheet.queryByLabelText(/Zelf gestort/)).toBeNull();
    type(sheet, 'Saldo', '1.010');
    expect(sheet.queryByText(/^Dat /)).toBeNull();
    await save(sheet);
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, { balance: 101000, date: '2026-10-02', ownIn: null }));

    // A date before it makes that the first one.
    type(box, 'Zelf gestort sinds 2 oktober', '70');
    type(box, 'Datum', '2026-09-15');
    expect(box.queryByLabelText(/Zelf gestort/)).toBeNull();
    type(box, 'Saldo', '800');
    await save(box);
    await waitFor(() => expect(api.setBalance).toHaveBeenLastCalledWith(2, { balance: 80000, date: '2026-09-15', ownIn: null }));
  });

  it('shows at the field that a later balance needs it', async () => {
    const api = stubApi({ ...plain, balances: { 2: [point('2026-10-02', 100000), point('2026-11-02', 163600, 60000)] } });
    const message = 'Vul in hoeveel je zelf stortte. Er staat al een later saldo.';
    api.setBalance.mockRejectedValue(new ApiError(400, 'invalid', message));
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Datum', '2026-10-15');
    type(box, 'Saldo', '1.200');
    await save(box);
    const own = field(box, /Zelf gestort/);
    await waitFor(() => expect(own.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(own.getAttribute('aria-describedby')!)!.textContent).toBe(message);
  });

  it('goes to the refused field, however late it is drawn', async () => {
    // A slow phone: the next frame comes before React has drawn the error.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => (frame(0), 0));
    const api = stubApi({ ...plain, balances: { 2: [point('2026-10-02', 100000), point('2026-11-02', 163600, 60000)] } });
    api.setBalance.mockRejectedValue(new ApiError(400, 'invalid', 'Vul in hoeveel je zelf stortte. Er staat al een later saldo.'));
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Datum', '2026-10-15');
    type(box, 'Saldo', '1.200');
    await save(box);
    const own = field(box, /Zelf gestort/);
    await waitFor(() => expect(own.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(own);
  });

  it('says a date the server refuses at the date, and in general in a row, which has no date to choose', async () => {
    const message = 'Kies vandaag of een dag in het verleden.';
    const api = stubApi(plain);
    api.setBalance.mockRejectedValue(new ApiError(400, 'invalid', message));
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Saldo', '1.200');
    await save(box);
    const date = field(box, 'Datum');
    await waitFor(() => expect(date.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(date.getAttribute('aria-describedby')!)!.textContent).toBe(message);
    expect(document.activeElement).toBe(date);
    expect(box.getAllByText(message)).toHaveLength(1);

    const sheet = await tap(box, /2 okt 2026/);
    type(sheet, 'Saldo', '1.100');
    await save(sheet);
    expect(await sheet.findByText(message)).toBeTruthy();
  });

  it('refuses an amount it cannot read', async () => {
    const api = stubApi(plain);
    renderAt('/rekeningen/2');
    const box = await update();
    type(box, 'Saldo', '1.500');
    type(box, /Zelf gestort/, 'vijf');
    expect(box.queryByText(/^Dat /)).toBeNull();
    await save(box);
    expect(box.getByText('Vul een bedrag in, bijvoorbeeld 500,00. Zet een min voor een opname.')).toBeTruthy();
    expect(api.setBalance).not.toHaveBeenCalled();
  });

  it('says "Samen gestort" on a shared account, and gives who may only read the rows without a button', async () => {
    const shared: Account = { ...SPAAR, kind: 'shared', members: GEDEELD.members };
    stubApi({ accounts: [shared] });
    const first = renderAt('/rekeningen/2');
    expect(field(await update(), 'Samen gestort sinds 2 oktober').value).toBe('400,00');
    first.unmount();

    stubApi({ accounts: [{ ...shared, role: 'member', permission: 'read' }] });
    renderAt('/rekeningen/2');
    const box = await update('Geschiedenis');
    expect(box.getAllByRole('listitem')).toHaveLength(2);
    expect(box.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Saldo bijwerken' })).toBeNull();
  });

  it('shows the interest over a period against what you put in, as a chart that is also text', async () => {
    const api = stubApi({
      growth: {
        from: '2025-11-18',
        growth: 23500,
        points: [
          { date: '2025-11-18', value: 1026500, own: 1020000 },
          { date: '2026-05-18', value: 1160000, own: 1140000 },
          { date: '2026-11-18', value: 1290000, own: 1260000 },
        ],
      },
    });
    renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    expect(screen.queryByRole('heading', { name: 'Saldoverloop' })).toBeNull();
    const box = within(card('Rente'));
    expect(await box.findByText('in 1 jaar, boven op wat je zelf spaarde')).toBeTruthy();
    expect(box.getByText('Laatst bijgewerkt op 2 oktober 2026')).toBeTruthy();
    expect(box.getAllByText('+€ 235,00')).toHaveLength(2);
    // Own money at the end minus that at the start.
    expect(box.getByText('+€ 2.400,00')).toBeTruthy();
    expect(box.getByRole('img').getAttribute('aria-label')).toBe(
      'Saldo tegenover wat je zelf spaarde. 18 november 2025: € 10.265,00, waarvan € 10.200,00 zelf gespaard. 18 november 2026: € 12.900,00, waarvan € 12.600,00 zelf gespaard.',
    );
    expect(api.growth).toHaveBeenCalledWith(2, '1y', expect.anything());

    fireEvent.click(box.getByRole('radio', { name: '6 mnd' }));
    expect(await box.findByText('in 6 maanden, boven op wat je zelf spaarde')).toBeTruthy();
    expect(api.growth).toHaveBeenLastCalledWith(2, '6m', expect.anything());
  });

  it('says that the interest is unknown while a balance has no own money, and where to fill it in', async () => {
    stubApi();
    const first = renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    const box = within(card('Rente'));
    expect(await box.findByText('rente onbekend')).toBeTruthy();
    expect(box.getByText('Vul bij Geschiedenis in wat je zelf stortte.')).toBeTruthy();
    expect([...document.querySelectorAll('.rkd-stat')].map((s) => s.textContent)).toEqual(['Zelf gespaard+€ 12.900,00', 'Renteonbekend']);
    first.unmount();

    // A fund, and who may not fill it in: no percentage of nothing, and no line that sends you to rows without a button.
    stubApi({ accounts: [{ ...FONDS, role: 'member', permission: 'read' }], growth: { ...GROWTH, percentTenths: 0 } });
    renderAt('/rekeningen/6');
    await screen.findByRole('heading', { level: 1, name: 'Pensioenfonds' });
    expect(await within(card('Groei')).findByText('groei onbekend')).toBeTruthy();
    expect(screen.getByText('Sinds het begin: groei onbekend')).toBeTruthy();
    expect(screen.queryByText(/Vul bij Geschiedenis in|%/)).toBeNull();
  });

  // € 12.000 on 3 June, € 12.500 on 2 October with nothing filled in, € 12.936 on 18 November with € 400 own.
  it('says that interest is only partly known, and where to fill in the rest', async () => {
    const pot: Account = { ...SPAAR, balance: 1293600, balanceDate: '2026-11-18', estimate: null };
    const growth = {
      from: '2026-06-03',
      value: 1293600,
      own: 1290000,
      growth: 3600,
      total: 3600,
      transfers: [],
      points: [
        { date: '2026-06-03', value: 1200000, own: 1200000 },
        { date: '2026-11-18', value: 1293600, own: 1290000 },
      ],
    };
    stubApi({ accounts: [pot], balances: { 2: [point('2026-06-03', 1200000), point('2026-10-02', 1250000), point('2026-11-18', 1293600, 40000)] }, growth });
    const first = renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    const box = within(card('Rente'));
    expect(await box.findByText('sinds 3 juni 2026, boven op wat je zelf spaarde')).toBeTruthy();
    expect(box.getByText('Deels onbekend. Vul bij Geschiedenis in wat je zelf stortte.')).toBeTruthy();
    expect([...document.querySelectorAll('.rkd-stat')].map((s) => s.textContent)).toEqual(['Zelf gespaard+€ 12.900,00', 'Rente+€ 36,00deels onbekend']);
    first.unmount();

    // Who may only read gets the fact, not the way.
    stubApi({ accounts: [{ ...pot, kind: 'shared', members: GEDEELD.members, role: 'member', permission: 'read' }], growth });
    renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    expect(await within(card('Rente')).findByText('Deels onbekend.')).toBeTruthy();
  });

  it('says that a fund without its first own money may have earned something before, on the row too', async () => {
    stubApi({
      accounts: [FONDS],
      balances: { 6: [point('2026-09-02', 120000)] },
      growth: { from: '2026-09-02', value: 120000, own: 120000, totalUnknown: true, percentTenths: 0, transfers: [], points: [{ date: '2026-09-02', value: 120000, own: 120000 }, { date: '2026-11-18', value: 120000, own: 120000 }] },
    });
    renderAt('/rekeningen/6');
    await screen.findByRole('heading', { level: 1, name: 'Pensioenfonds' });
    const box = within(card('Groei'));
    // Since that day it is known: nothing. Since the beginning it is not.
    expect(await box.findByText('sinds 2 september 2026, boven op wat je zelf inlegde')).toBeTruthy();
    expect(box.getByText('Sinds het begin: groei onbekend')).toBeTruthy();
    const form = await update('Waarde bijwerken');
    expect(form.getByText('Tik op een rij met “groei onbekend” en vul in wat je zelf inlegde.')).toBeTruthy();
    expect(form.getByRole('listitem').textContent).toBe('2 sep 2026€ 1.200,00groei onbekend');
    const sheet = await tap(form, /2 sep 2026/);
    expect(sheet.getByText('Zo blijft de groei onbekend: alles telt als zelf ingelegd.')).toBeTruthy();
  });

  it('says that a balance is estimated from the transfers since', async () => {
    stubApi();
    renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    const hero = document.querySelector('.rkd-hero') as HTMLElement;
    expect(within(hero).getByText('€ 12.900,00')).toBeTruthy();
    expect(within(hero).getByText('Geschat · 2 overschrijvingen sinds 2 okt')).toBeTruthy();
  });

  it('keeps a fund by its value: its growth in euro and percent, no transactions, no Delen', async () => {
    const points = [point('2026-09-02', 100000, 80000), point('2026-10-02', 90000, 0)];
    const api = stubApi({
      accounts: [{ ...FONDS, balance: 90000 }],
      balances: { 6: points },
      growth: { from: '2026-09-02', value: 90000, own: 80000, growth: -10000, total: 10000, percentTenths: 125, points: [{ date: '2026-09-02', value: 100000, own: 80000 }, { date: '2026-11-18', value: 90000, own: 80000 }] },
    });
    renderAt('/rekeningen/6');
    await screen.findByRole('heading', { level: 1, name: 'Pensioenfonds' });
    expect(screen.getByText('Belegging · handmatig')).toBeTruthy();
    expect(screen.getByText('Telt niet mee in de planning')).toBeTruthy();
    expect(screen.getByText('Beleggingen hebben geen buffer')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Recente transacties' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Delen' })).toBeNull();
    expect(api.transactions).not.toHaveBeenCalledWith(expect.objectContaining({ account: 6 }), expect.anything());

    // A loss has a minus and a word, not a colour alone. The account began inside the year.
    const groei = within(card('Groei'));
    expect(await groei.findByText('sinds 2 september 2026 verloren, los van wat je zelf inlegde')).toBeTruthy();
    expect(groei.getAllByText('−€ 100,00')).toHaveLength(2);
    // Before that day there was nothing, so what was in on it counts too.
    expect(groei.getByText('+€ 800,00')).toBeTruthy();
    expect(groei.getByText('Sinds het begin: +€ 100,00 · + 12,5 %')).toBeTruthy();
    // "Alles" has another amount, with the gain it already had on that day, so it does not name the day.
    fireEvent.click(groei.getByRole('radio', { name: 'Alles' }));
    expect(await groei.findByText('sinds het begin verloren, los van wat je zelf inlegde')).toBeTruthy();

    const box = await update('Waarde bijwerken');
    type(box, 'Waarde', '950');
    type(box, 'Zelf ingelegd sinds 2 oktober', '100');
    expect(box.getByText('Dat geeft € 50,00 verlies.')).toBeTruthy();
    // Its first row has the field: all it cost up to and including that day.
    const sheet = await tap(box, /2 sep 2026/);
    expect(field(sheet, 'Zelf ingelegd').value).toBe('800,00');
    expect(sheet.getByText('Dat geeft € 200,00 winst.')).toBeTruthy();
  });

  it('leaves the savings account of a bank as it is', async () => {
    const api = stubApi({ accounts: [{ ...ZICHT, type: 'savings', buffer: 0, state: null }] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(card('Saldoverloop')).toBeTruthy();
    expect(card('Recente transacties')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Rente' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Saldo bijwerken' })).toBeNull();
    expect(api.growth).not.toHaveBeenCalled();
  });
});

describe('Rekening · transfers into a manual account', () => {
  const HEADING = 'Overschrijvingen naar deze rekening';
  const transfer = (id: number, bookingDate: string, amount: number) => ({ id, bookingDate, amount, from: { id: 1, name: 'Zichtrekening' }, counterparty: 'Spaarrekening' });
  const box = () => screen.findByRole('heading', { name: HEADING }).then((h) => h.closest('section') as HTMLElement);

  it('lists the recognised transfers as money coming in, in the server order', async () => {
    const api = stubApi({ transfers: [transfer(41, '2026-11-05', -20000), transfer(33, '2026-10-05', -15000)] });
    renderAt('/rekeningen/2');
    const card = await box();
    expect(await within(card).findAllByText('Van Zichtrekening')).toHaveLength(2);
    expect(within(card).getAllByText(/^\+€ /).map((e) => e.textContent)).toEqual(['+€ 200,00', '+€ 150,00']);
    expect(within(card).getAllByText(/^\d+ \p{L}+$/u).map((e) => e.textContent)).toEqual(['5 nov', '5 okt']);
    expect(api.accountTransfers).toHaveBeenCalledWith(2, expect.anything());
  });

  it('says so when none are recognised yet', async () => {
    stubApi();
    renderAt('/rekeningen/2');
    expect(await within(await box()).findByText('Nog geen overschrijvingen herkend.')).toBeTruthy();
  });

  it('shows a skeleton while the list loads', async () => {
    const api = stubApi();
    let done: () => void = () => {};
    api.accountTransfers.mockImplementationOnce(() => new Promise((r) => (done = () => r([]))));
    renderAt('/rekeningen/2');
    const card = await box();
    expect(within(card).getByRole('status', { name: 'Overschrijvingen laden' })).toBeTruthy();
    await act(async () => done());
    expect(await within(card).findByText('Nog geen overschrijvingen herkend.')).toBeTruthy();
  });

  it('shows the error of a failed load, with retry', async () => {
    const api = stubApi({ transfers: [transfer(41, '2026-11-05', -20000)] });
    api.accountTransfers.mockRejectedValueOnce(new ApiError(0, 'network', 'Saldo is niet bereikbaar.'));
    renderAt('/rekeningen/2');
    const card = await box();
    expect(await within(card).findByText('Saldo is niet bereikbaar.')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await within(card).findByText('Van Zichtrekening')).toBeTruthy();
    expect(api.accountTransfers).toHaveBeenCalledTimes(2);
  });

  it('has no card for a manual account without an IBAN', async () => {
    const api = stubApi({ accounts: [NEW_MANUAL] });
    renderAt('/rekeningen/7');
    await screen.findByText('Geen IBAN');
    expect(screen.queryByRole('heading', { name: HEADING })).toBeNull();
    expect(api.accountTransfers).not.toHaveBeenCalled();
  });

  it('has no card for a bank account', async () => {
    const api = stubApi();
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(screen.queryByRole('heading', { name: HEADING })).toBeNull();
    expect(api.accountTransfers).not.toHaveBeenCalled();
  });
});

describe('Rekening · what a removal deletes', () => {
  it('deletes only the accounts nobody else sees', () => {
    expect(removalSplit(CONNECTIONS[0], ACCOUNTS)).toEqual({ gone: [ZICHT], kept: [GEDEELD] });
  });
});

describe('Rekening · Je regels (the manager’s rules on a shared account)', () => {
  const shared = (convertibleRules: number, extra: Partial<Account> = {}): Account => ({ ...GEDEELD, convertibleRules, ...extra });
  const toast = () => document.querySelector('.toast')?.textContent;
  const BUTTON = 'Zet om naar regels van deze rekening';

  it('offers the manager to turn the rules that stopped applying into rules of the account, then the card is gone', async () => {
    const api = stubApi({ accounts: [ZICHT, SPAAR, shared(3)] });
    renderAt('/rekeningen/4');
    const box = await screen.findByRole('heading', { name: 'Je regels' }).then((h) => h.closest('section') as HTMLElement);
    expect(within(box).getByText(/3 regels van jou gelden niet op deze gedeelde rekening/)).toBeTruthy();

    // Converted: the server now says nothing is left to convert.
    api.accounts.mockImplementation(async () => [ZICHT, SPAAR, shared(0)]);
    const alertsBefore = api.alerts.mock.calls.length;
    fireEvent.click(within(box).getByRole('button', { name: BUTTON }));
    await waitFor(() => expect(toast()).toBe('3 regels omgezet'));
    expect(api.convertRules).toHaveBeenCalledTimes(1);
    expect(api.convertRules).toHaveBeenCalledWith(4);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Je regels' })).toBeNull());
    // The notice about these rules leaves the alerts with them.
    expect(api.alerts.mock.calls.length).toBeGreaterThan(alertsBefore);
  });

  it('speaks of one rule in the singular', async () => {
    const api = stubApi({ accounts: [ZICHT, shared(1)] });
    api.convertRules.mockResolvedValue({ converted: 1 });
    renderAt('/rekeningen/4');
    expect(await screen.findByText(/1 regel van jou geldt niet op deze gedeelde rekening/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: BUTTON }));
    await waitFor(() => expect(toast()).toBe('1 regel omgezet'));
  });

  it('shows the server’s message and keeps the card when converting fails', async () => {
    const api = stubApi({ accounts: [ZICHT, shared(2)] });
    api.convertRules.mockRejectedValue(new ApiError(403, 'forbidden', 'Alleen de beheerder van de rekening kan dit.'));
    renderAt('/rekeningen/4');
    fireEvent.click(await screen.findByRole('button', { name: BUTTON }));
    expect((await screen.findByRole('alert')).textContent).toBe('Alleen de beheerder van de rekening kan dit.');
    expect(screen.getByRole('heading', { name: 'Je regels' })).toBeTruthy();
    expect((screen.getByRole('button', { name: BUTTON }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('is not there when nothing needs converting, for a member, or on a personal account', async () => {
    stubApi({ accounts: [ZICHT, shared(0)] });
    const first = renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    expect(screen.queryByRole('heading', { name: 'Je regels' })).toBeNull();
    first.unmount();

    // Only the manager's rules are converted: a member never sees the card.
    const member = { ...asMember('edit'), convertibleRules: 2 };
    stubApi({ accounts: [ZICHT, member] });
    const second = renderAt('/rekeningen/4');
    await screen.findByRole('heading', { level: 1, name: 'Gedeelde rekening' });
    expect(screen.queryByRole('heading', { name: 'Je regels' })).toBeNull();
    second.unmount();

    stubApi({ accounts: [ZICHT, shared(0)] });
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(screen.queryByRole('heading', { name: 'Je regels' })).toBeNull();
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });
});

describe('Rekening · Leden (members and permissions)', () => {
  const toast = () => document.querySelector('.toast')?.textContent;
  const leden = () => screen.findByRole('heading', { name: 'Leden' }).then((h) => h.closest('section') as HTMLElement);
  const bewerkt = (box: HTMLElement, who: string) => within(within(box).getByRole('group', { name: 'Rechten van ' + who }));

  it('lists the members for the manager, who sets Lezen or Bewerken per member but not on their own row', async () => {
    stubApi({ accounts: [ZICHT, GEDEELD] });
    renderAt('/rekeningen/4');
    const box = await leden();
    expect(within(box).getByText('2 leden · jij bent beheerder')).toBeTruthy();
    const rows = within(box).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Jij')).toBeTruthy();
    expect(within(rows[0]).getByText('Beheerder')).toBeTruthy();
    expect(within(rows[0]).getByText('sinds 3 juni 2026')).toBeTruthy();
    expect(within(rows[0]).getByText('Bewerken')).toBeTruthy();
    expect(within(rows[0]).queryByRole('group')).toBeNull();
    expect(within(rows[1]).getByText('Partner')).toBeTruthy();
    expect(within(rows[1]).getByText('Lid')).toBeTruthy();
    const perm = bewerkt(box, 'Partner');
    expect(perm.getByRole('button', { name: 'Bewerken' }).getAttribute('aria-pressed')).toBe('true');
    expect(perm.getByRole('button', { name: 'Lezen' }).getAttribute('aria-pressed')).toBe('false');
    expect(within(box).getByText(/Alleen jij als beheerder past de rechten aan/)).toBeTruthy();
  });

  it('saves a change at once, says so, and keeps what the server answers; pressing the active option does nothing', async () => {
    const api = stubApi({ accounts: [ZICHT, GEDEELD] });
    renderAt('/rekeningen/4');
    const box = await leden();
    fireEvent.click(bewerkt(box, 'Partner').getByRole('button', { name: 'Bewerken' }));
    expect(api.setMemberPermission).not.toHaveBeenCalled();

    fireEvent.click(bewerkt(box, 'Partner').getByRole('button', { name: 'Lezen' }));
    await waitFor(() => expect(toast()).toBe('Partner mag nu alleen lezen'));
    expect(api.setMemberPermission).toHaveBeenCalledTimes(1);
    expect(api.setMemberPermission).toHaveBeenCalledWith(4, 2, 'read');
    expect(bewerkt(box, 'Partner').getByRole('button', { name: 'Lezen' }).getAttribute('aria-pressed')).toBe('true');
    expect(bewerkt(box, 'Partner').getByRole('button', { name: 'Bewerken' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(bewerkt(box, 'Partner').getByRole('button', { name: 'Bewerken' }));
    await waitFor(() => expect(toast()).toBe('Partner mag nu bewerken'));
    expect(api.setMemberPermission).toHaveBeenLastCalledWith(4, 2, 'edit');
  });

  it('shows the server’s message and keeps the choice when saving fails', async () => {
    const api = stubApi({ accounts: [ZICHT, GEDEELD] });
    api.setMemberPermission.mockRejectedValue(new ApiError(403, 'forbidden', 'Alleen de beheerder van de rekening kan dit.'));
    renderAt('/rekeningen/4');
    const box = await leden();
    fireEvent.click(bewerkt(box, 'Partner').getByRole('button', { name: 'Lezen' }));
    expect((await within(box).findByRole('alert')).textContent).toBe('Alleen de beheerder van de rekening kan dit.');
    expect(bewerkt(box, 'Partner').getByRole('button', { name: 'Bewerken' }).getAttribute('aria-pressed')).toBe('true');
    expect(toast()).toBeUndefined();
    // Free again for another try.
    api.setMemberPermission.mockClear();
    fireEvent.click(bewerkt(box, 'Partner').getByRole('button', { name: 'Lezen' }));
    await waitFor(() => expect(api.setMemberPermission).toHaveBeenCalledTimes(1));
  });

  it('is a plain list for a member who may edit, who also loses name, colour, buffer and balance', async () => {
    stubApi({ accounts: [ZICHT, asMember('edit')], connections: [] });
    const first = renderAt('/rekeningen/4');
    const box = await leden();
    expect(within(box).getByText('2 leden · Partner is beheerder')).toBeTruthy();
    expect(within(box).queryByRole('group')).toBeNull();
    // Nothing to change in the card but leaving.
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Rekening verlaten']);
    const rows = within(box).getAllByRole('listitem');
    expect(within(rows[0]).getByText('Partner')).toBeTruthy();
    expect(within(rows[0]).getByText('Beheerder')).toBeTruthy();
    expect(within(rows[1]).getByText('Jij')).toBeTruthy();
    expect(within(rows[1]).getByText('Lid')).toBeTruthy();
    expect(within(box).getByText(/Alleen de beheerder past de rechten aan/)).toBeTruthy();
    // Edit permission is for transactions and rules, not for the account's own settings.
    expect((screen.getByLabelText('Naam') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Minimumbuffer') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('radio', { name: 'Blauw' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Opslaan' })).toBeNull();
    expect(screen.getByText('Partner (beheerder) past naam, kleur en buffer aan.')).toBeTruthy();
    expect(screen.queryByText('Alleen lezen')).toBeNull();
    first.unmount();

    // The balance of a manual account is the manager's too.
    stubApi({ accounts: [{ ...SPAAR, role: 'member' }] });
    renderAt('/rekeningen/2');
    await screen.findByRole('heading', { level: 1, name: 'Spaarrekening' });
    expect(screen.queryByRole('heading', { name: 'Saldo bijwerken' })).toBeNull();
  });

  it('is a plain list with the lock for a member who may only read', async () => {
    stubApi({ accounts: [ZICHT, asMember('read')], connections: [] });
    renderAt('/rekeningen/4');
    const box = await leden();
    expect(within(box).queryByRole('group')).toBeNull();
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Rekening verlaten']);
    expect(within(within(box).getAllByRole('listitem')[1]).getByText('Alleen lezen')).toBeTruthy();
    expect(within(within(box).getAllByRole('listitem')[0]).getByText('Bewerken')).toBeTruthy();
    // The page says so as well: the lock chip in the header, and the note above the settings.
    expect(document.querySelector('.rkd-ro-chip')?.textContent).toBe('Alleen lezen');
    expect(screen.getByText('Partner (beheerder) gaf je leesrechten op deze rekening.')).toBeTruthy();
  });

  it('has no Leden on a personal account', async () => {
    stubApi();
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(screen.queryByRole('heading', { name: 'Leden' })).toBeNull();
  });
});

describe('Rekening · verlaten en verwijderen van een gedeelde rekening', () => {
  const toast = () => document.querySelector('.toast')?.textContent;
  const leden = () => screen.findByRole('heading', { name: 'Leden' }).then((h) => h.closest('section') as HTMLElement);
  const open = async (name: string | RegExp) => {
    fireEvent.click(within(await leden()).getByRole('button', { name }));
    return screen.findByRole('dialog');
  };
  const here = () => screen.getByTestId('location').textContent;
  // Kim joined between Bert and Partner: she is the longest-standing member after the manager.
  const KIM = { userId: 3, name: 'Kim', initial: 'K', role: 'member', permission: 'read', me: false, joinedAt: '2026-08-01' } as const;

  it('lets a member leave after saying what happens, then goes back to Rekeningen', async () => {
    const api = stubApi({ accounts: [ZICHT, asMember('edit')] });
    renderAt('/rekeningen/4');
    const box = await leden();
    // A member does not delete for everyone and has no hand-over to announce.
    expect(within(box).queryByRole('button', { name: /voor iedereen/ })).toBeNull();
    expect(within(box).queryByText(/wordt beheerder/)).toBeNull();

    const dialog = await open('Rekening verlaten');
    expect(within(dialog).getByRole('heading', { name: 'Gedeelde rekening verlaten?' })).toBeTruthy();
    expect(within(dialog).getByText('Je ziet deze rekening, haar transacties en haar geschiedenis niet meer. Partner houdt alles.')).toBeTruthy();
    expect(within(dialog).getByText(/Je bankkoppeling blijft bestaan, maar houdt deze rekening niet meer bij/)).toBeTruthy();
    expect(within(dialog).queryByText(/wordt beheerder/)).toBeNull();
    expect(api.leaveAccount).not.toHaveBeenCalled();

    const before = api.alerts.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rekening verlaten' }));
    await waitFor(() => expect(api.leaveAccount).toHaveBeenCalledWith(4));
    await waitFor(() => expect(here()).toBe('/rekeningen'));
    await waitFor(() => expect(toast()).toBe('Je hebt Gedeelde rekening verlaten'));
    // The shell reloads: the account's rows leave the badge and the alerts.
    expect(api.alerts.mock.calls.length).toBeGreaterThan(before);
  });

  it('tells the manager who takes over: the longest-standing member, not the newest', async () => {
    const api = stubApi({ accounts: [ZICHT, { ...GEDEELD, members: [...GEDEELD.members, KIM] }] });
    renderAt('/rekeningen/4');
    expect(within(await leden()).getByText('Verlaat jij de rekening, dan wordt Kim beheerder: het langst aangesloten lid.')).toBeTruthy();
    const dialog = await open('Rekening verlaten');
    expect(within(dialog).getByText('Kim wordt beheerder: het langst aangesloten lid.')).toBeTruthy();
    expect(within(dialog).getByText(/Partner en Kim houden alles/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rekening verlaten' }));
    await waitFor(() => expect(api.leaveAccount).toHaveBeenCalledWith(4));
    await waitFor(() => expect(here()).toBe('/rekeningen'));
  });

  it('shows the server refusal (the last member) and stays on the account', async () => {
    const api = stubApi({ accounts: [ZICHT, GEDEELD] });
    api.leaveAccount.mockRejectedValue(new ApiError(400, 'invalid', 'Je bent het laatste lid. Verwijder de rekening of haal je koppeling weg.'));
    renderAt('/rekeningen/4');
    const dialog = await open('Rekening verlaten');
    const go = within(dialog).getByRole('button', { name: 'Rekening verlaten' }) as HTMLButtonElement;
    fireEvent.click(go);
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Je bent het laatste lid. Verwijder de rekening of haal je koppeling weg.');
    expect(here()).toBe('/rekeningen/4');
    expect(toast()).toBeUndefined();
    expect(go.disabled).toBe(false);
  });

  it('deletes for everyone only after the exact account name is typed', async () => {
    const api = stubApi({ accounts: [ZICHT, GEDEELD] });
    renderAt('/rekeningen/4');
    const dialog = await open(/Rekening voor iedereen verwijderen/);
    expect(within(dialog).getByRole('heading', { name: 'Gedeelde rekening voor iedereen verwijderen?' })).toBeTruthy();
    expect(within(dialog).getByText(/worden gewist, ook voor Partner\. Dit kan je niet ongedaan maken\./)).toBeTruthy();
    const go = within(dialog).getByRole('button', { name: 'Verwijder voor iedereen' }) as HTMLButtonElement;
    const input = within(dialog).getByLabelText('Typ Gedeelde rekening om te bevestigen') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(go.disabled).toBe(true);

    for (const wrong of ['gedeelde rekening', 'Gedeelde', 'Gedeelde rekening 2']) {
      fireEvent.change(input, { target: { value: wrong } });
      expect(go.disabled).toBe(true);
    }
    fireEvent.click(go);
    expect(api.deleteAccount).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'Gedeelde rekening' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledWith(4, 'Gedeelde rekening'));
    await waitFor(() => expect(here()).toBe('/rekeningen'));
    await waitFor(() => expect(toast()).toBe('Gedeelde rekening is verwijderd'));
  });

  it('shows the server message when deleting for everyone is refused', async () => {
    const api = stubApi({ accounts: [ZICHT, GEDEELD] });
    api.deleteAccount.mockRejectedValue(new ApiError(400, 'invalid', 'Typ de naam van de rekening om te bevestigen.'));
    renderAt('/rekeningen/4');
    const dialog = await open(/Rekening voor iedereen verwijderen/);
    fireEvent.change(within(dialog).getByLabelText(/Typ/), { target: { value: 'Gedeelde rekening' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verwijder voor iedereen' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Typ de naam van de rekening om te bevestigen.');
    expect(here()).toBe('/rekeningen/4');
  });

  it('has neither on a personal account, and a shared manual account goes through the name check, not the plain delete', async () => {
    stubApi();
    const first = renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(screen.queryByRole('button', { name: 'Rekening verlaten' })).toBeNull();
    expect(screen.queryByRole('button', { name: /voor iedereen/ })).toBeNull();
    first.unmount();

    stubApi({ accounts: [{ ...SPAAR, kind: 'shared', members: GEDEELD.members }] });
    renderAt('/rekeningen/2');
    await leden();
    expect(screen.getByRole('button', { name: /Rekening voor iedereen verwijderen/ })).toBeTruthy();
    // The plain delete would be refused by the server for an account with more members.
    expect(screen.queryByRole('heading', { name: 'Rekening verwijderen' })).toBeNull();
  });

  it('says in the link removal that a shared account stays for the other members, and how to leave it', async () => {
    const huishouden: Account = { ...GEDEELD, id: 5, name: 'Huishouden' };
    const only = (accounts: number[]) => [{ ...CONNECTIONS[0], accounts }];
    const choice = (dialog: HTMLElement) => within(dialog).getByRole('radio', { name: /Geschiedenis verwijderen/ });

    stubApi({ accounts: [ZICHT, GEDEELD], connections: only([4]) });
    const first = renderAt('/rekeningen/4');
    fireEvent.click(await screen.findByRole('button', { name: /Koppeling verwijderen/ }));
    let dialog = await screen.findByRole('dialog');
    expect((choice(dialog) as HTMLButtonElement).disabled).toBe(true);
    expect(choice(dialog).textContent).toContain('Kan niet: Gedeelde rekening blijft bestaan voor de andere leden. Een gedeelde rekening verlaat je via "Rekening verlaten" op haar pagina.');
    expect(dialog.textContent).not.toContain('versie 0.6');
    first.unmount();

    stubApi({ accounts: [ZICHT, GEDEELD, huishouden], connections: only([4, 5]) });
    renderAt('/rekeningen/4');
    fireEvent.click(await screen.findByRole('button', { name: /Koppeling verwijderen/ }));
    dialog = await screen.findByRole('dialog');
    expect(choice(dialog).textContent).toContain('Kan niet: Gedeelde rekening en Huishouden blijven bestaan voor de andere leden.');
  });
});

describe('Rekening · Bijdragen on every shared account (0.8.1-7)', () => {
  // Flagged as shared, the partner is not on Saldo (yet): the manager is its one member (0.8-0b).
  const VAKANTIEPOT: Account = { ...GEDEELD, id: 8, name: 'Vakantiepot', members: [GEDEELD.members[0]] };
  const alone = { month: '2026-11', members: [{ userId: 1, name: 'Bert', me: true, share: null, senders: 0, received: 0, confirmed: false, required: 87200, covered: false }], mySenders: [], need: 87200 };

  it('shows the card with the own senders and the need for a shared account with one member, which has no Leden', async () => {
    const api = stubApi({ accounts: [ZICHT, VAKANTIEPOT], contributions: alone });
    const first = renderAt('/rekeningen/8');
    const box = await screen.findByRole('heading', { name: 'Bijdragen' }).then((h) => h.closest('section') as HTMLElement);
    expect(await within(box).findByRole('heading', { name: 'Mijn bijdrage' })).toBeTruthy();
    expect(api.contributions).toHaveBeenCalledWith(8, undefined, expect.anything());
    expect(within(box).getByText(/Nodig in november/).textContent).toBe('Nodig in november: € 872');
    expect(screen.queryByRole('heading', { name: 'Leden' })).toBeNull();
    first.unmount();

    // A personal account has neither.
    stubApi();
    renderAt('/rekeningen/1');
    await screen.findByRole('heading', { level: 1, name: 'Zichtrekening' });
    expect(screen.queryByRole('heading', { name: 'Bijdragen' })).toBeNull();
  });
});

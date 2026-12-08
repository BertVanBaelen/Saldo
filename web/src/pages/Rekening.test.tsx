import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ACCOUNTS, asMember, CONNECTIONS, GEDEELD, NEW_MANUAL, renderAt, SPAAR, stubApi, UNLINKED, ZICHT } from '../test/helpers';
import { ApiError } from '../lib/api';
import type { Account } from '../lib/types';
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
        { date: '2026-11-01', balance: 200000, origin: 'bank' as const },
        { date: '2026-11-04', balance: 50000, origin: 'bank' as const },
        { date: '2026-11-08', balance: 200000, origin: 'bank' as const },
        { date: '2026-11-12', balance: 10000, origin: 'bank' as const },
        { date: '2026-11-14', balance: 150000, origin: 'bank' as const },
        { date: '2026-11-16', balance: 40000, origin: 'bank' as const },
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
  it('updates the balance by hand and lists the history', async () => {
    const api = stubApi();
    renderAt('/rekeningen/2');
    const upd = (await screen.findByRole('heading', { name: 'Saldo bijwerken' })).closest('section') as HTMLElement;
    expect(within(upd).getByText('Laatst bijgewerkt op 2 oktober 2026')).toBeTruthy();
    expect(await within(upd).findByText('+€ 200,00')).toBeTruthy();

    fireEvent.click(within(upd).getByRole('button', { name: 'Opslaan' }));
    expect(within(upd).getByText('Vul het saldo in, bijvoorbeeld 12.900,00.')).toBeTruthy();
    expect(api.setBalance).not.toHaveBeenCalled();

    fireEvent.change(within(upd).getByLabelText('Saldo'), { target: { value: '12.900,00' } });
    // AsyncButton shows "Opslaan…" for the microtask after the first click: wait for the button to be back.
    fireEvent.click(await within(upd).findByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(api.setBalance).toHaveBeenCalledWith(2, 1290000, '2026-11-18'));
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
    expect(api.contributions).toHaveBeenCalledWith(8, undefined, expect.anything());
    expect(await within(box).findByRole('heading', { name: 'Mijn bijdrage' })).toBeTruthy();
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

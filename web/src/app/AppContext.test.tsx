import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import type { Alert, BankLinkResult, Me, SyncStatus, Tabs } from '../lib/types';
import { CATEGORISE_ALERT, CONNECTIONS, CONSENT_ALERT, ME, renderAt, stubApi, ZICHT } from '../test/helpers';
import { AppProvider, SYNC_MAX_MS, SYNC_POLL_MS, useApp } from './AppContext';
import { DEFAULT_TABS } from './nav';

const toast = () => document.querySelector('.toast')?.textContent;
const status = (running: boolean, connStatus: SyncStatus['connections'][number]['status'] = 'ok'): SyncStatus => ({
  running,
  startedAt: '2026-11-18T20:00:00+01:00',
  finishedAt: running ? null : '2026-11-18T20:00:05+01:00',
  connections: [{ id: 1, status: connStatus, lastSync: '2026-11-18T20:00:05+01:00', error: connStatus === 'failed' ? 'http_500' : null }],
});

describe('Sync now', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('starts the sync, polls GET /api/sync every 2 seconds, then reloads the screens and says so', async () => {
    const stub = stubApi();
    stub.syncStatus.mockResolvedValueOnce(status(true)).mockResolvedValueOnce(status(true)).mockResolvedValue(status(false));
    renderAt('/bankkoppelingen');
    fireEvent.click(await screen.findByRole('button', { name: 'Nu synchroniseren' }));
    await waitFor(() => expect(stub.syncStatus).toHaveBeenCalledTimes(1));
    expect(stub.sync).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Bezig met synchroniseren' })).toBeTruthy();
    const loads = stub.connections.mock.calls.length;

    await act(() => vi.advanceTimersByTimeAsync(2 * SYNC_POLL_MS));
    await waitFor(() => expect(toast()).toBe('Gesynchroniseerd'));
    // Two answers "running", the third "done": then it stops.
    expect(stub.syncStatus).toHaveBeenCalledTimes(3);
    // dataVersion went up: Bankkoppelingen loads its connections again, without a reload.
    await waitFor(() => expect(stub.connections.mock.calls.length).toBeGreaterThan(loads));
    expect(await screen.findByRole('button', { name: 'Nu synchroniseren' })).toBeTruthy();
  });

  it('toasts a failed sync', async () => {
    const stub = stubApi();
    stub.syncStatus.mockResolvedValue(status(false, 'failed'));
    renderAt('/bankkoppelingen');
    fireEvent.click(await screen.findByRole('button', { name: 'Nu synchroniseren' }));
    await waitFor(() => expect(toast()).toBe('Synchroniseren is mislukt · bekijk Bankkoppelingen'));
  });

  it('stops polling after a few minutes', async () => {
    const stub = stubApi();
    stub.syncStatus.mockResolvedValue(status(true));
    renderAt('/bankkoppelingen');
    fireEvent.click(await screen.findByRole('button', { name: 'Nu synchroniseren' }));
    await waitFor(() => expect(stub.syncStatus).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(SYNC_MAX_MS + SYNC_POLL_MS));
    await waitFor(() => expect(toast()).toBe('Synchroniseren duurt langer dan verwacht. De gegevens komen vanzelf binnen.'));
    const polls = stub.syncStatus.mock.calls.length;
    expect(polls).toBeLessThanOrEqual(SYNC_MAX_MS / SYNC_POLL_MS + 2);
    await act(() => vi.advanceTimersByTimeAsync(10 * SYNC_POLL_MS));
    expect(stub.syncStatus).toHaveBeenCalledTimes(polls);
  });

  it('keeps polling through a network hiccup', async () => {
    const stub = stubApi();
    stub.syncStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(status(false));
    renderAt('/bankkoppelingen');
    fireEvent.click(await screen.findByRole('button', { name: 'Nu synchroniseren' }));
    await waitFor(() => expect(stub.syncStatus).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(SYNC_POLL_MS));
    await waitFor(() => expect(toast()).toBe('Gesynchroniseerd'));
  });
});

describe('Back from the bank, the first sync', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('says it runs in the background until the poll says it is done', async () => {
    const stub = stubApi();
    stub.syncStatus.mockResolvedValueOnce(status(true)).mockResolvedValue(status(false));
    // A new account: no balance before its first sync.
    const result: BankLinkResult = {
      connection: { ...CONNECTIONS[0], status: 'stale', lastSync: null },
      accounts: [{ ...ZICHT, balance: 0, balanceDate: null, lastSync: null, syncStatus: 'stale' }],
      skipped: [],
      offers: [],
    };
    vi.spyOn(api, 'bankCallback').mockResolvedValue(result);
    renderAt('/bankkoppelingen/terug?code=c0de&state=st4te', ME);

    expect(await screen.findByText(/De eerste synchronisatie loopt op de achtergrond/)).toBeTruthy();
    expect(screen.queryByText(/saldo/)).toBeNull();
    expect(stub.sync).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(SYNC_POLL_MS));
    expect(await screen.findByText('Je transacties en je saldo zijn binnen.')).toBeTruthy();
    expect(toast()).toBe('Gesynchroniseerd');
  });
});

describe('The shell alerts follow the scope', () => {
  it('asks for the alerts with the scope, and once more after each change of scope', async () => {
    const stub = stubApi();
    renderAt('/');
    await waitFor(() => expect(stub.alerts).toHaveBeenCalledTimes(1));
    expect(stub.alerts.mock.calls[0][0]).toBe('alles');

    fireEvent.click(await screen.findByRole('button', { name: 'Gedeeld' }));
    await waitFor(() => expect(stub.alerts).toHaveBeenCalledTimes(2));
    expect(stub.alerts.mock.calls[1][0]).toBe('gedeeld');
    // The same scope again is no change: no request.
    fireEvent.click(screen.getByRole('button', { name: 'Gedeeld' }));
    fireEvent.click(screen.getByRole('button', { name: 'Persoonlijk' }));
    await waitFor(() => expect(stub.alerts).toHaveBeenCalledTimes(3));
    expect(stub.alerts.mock.calls[2][0]).toBe('persoonlijk');
  });

  it('starts with the saved scope', async () => {
    const stub = stubApi();
    renderAt('/', { ...ME, preferences: { ...ME.preferences, scope: 'gedeeld' } });
    await waitFor(() => expect(stub.alerts).toHaveBeenCalledTimes(1));
    expect(stub.alerts.mock.calls[0][0]).toBe('gedeeld');
  });

  it('ignores a slow answer for a scope the user has left', async () => {
    const stub = stubApi();
    let late!: (a: Alert[]) => void;
    stub.alerts.mockImplementationOnce(() => new Promise<Alert[]>((resolve) => (late = resolve)));
    stub.alerts.mockResolvedValue([CONSENT_ALERT]);
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Gedeeld' }));
    expect(await screen.findByText(CONSENT_ALERT.title)).toBeTruthy();
    await act(async () => late([CATEGORISE_ALERT]));
    expect(screen.queryByText(CATEGORISE_ALERT.title)).toBeNull();
    expect(screen.getByText(CONSENT_ALERT.title)).toBeTruthy();
  });
});

describe('The tab list', () => {
  const off: Tabs = { ...DEFAULT_TABS, disabled: ['planning'] };
  function Probe() {
    const { tabs, setTabs, featureOn } = useApp();
    return (
      <>
        <button type="button" onClick={() => setTabs(off)}>
          zet uit
        </button>
        <output data-testid="t">{`${tabs === null ? 'nooit gekozen' : tabs.disabled.join(',') || 'alles aan'} | planning ${featureOn('planning')} | overzicht ${featureOn('overzicht')}`}</output>
      </>
    );
  }
  const setup = (me: Me = ME) => {
    const stub = stubApi();
    render(
      <AppProvider me={me}>
        <Probe />
      </AppProvider>,
    );
    return stub;
  };
  const shown = () => screen.getByTestId('t').textContent;

  it('starts with the saved list, and with every feature on when the user never chose', () => {
    setup();
    expect(shown()).toBe('alles aan | planning true | overzicht true');
    cleanup();
    setup({ ...ME, preferences: { ...ME.preferences, tabs: null } });
    expect(shown()).toBe('nooit gekozen | planning true | overzicht true');
  });

  it('shows a new list at once and saves it once', () => {
    const stub = setup({ ...ME, preferences: { ...ME.preferences, tabs: null } });
    fireEvent.click(screen.getByRole('button', { name: 'zet uit' }));
    expect(shown()).toBe('planning | planning false | overzicht true');
    expect(stub.savePreferences).toHaveBeenCalledTimes(1);
    expect(stub.savePreferences).toHaveBeenCalledWith({ tabs: off });
  });

  it('saves quick changes one after another, in call order, so the server keeps the newest list', async () => {
    let fail: (e: Error) => void = () => undefined;
    const stub = stubApi();
    stub.savePreferences.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    let set: (t: Tabs) => void = () => undefined;
    function Grab() {
      set = useApp().setTabs;
      return null;
    }
    render(
      <AppProvider me={ME}>
        <Grab />
      </AppProvider>,
    );
    const second: Tabs = { ...DEFAULT_TABS, disabled: ['overzicht'] };
    act(() => set(off));
    act(() => set(second));
    await act(async () => undefined);
    expect(stub.savePreferences).toHaveBeenCalledTimes(1);
    expect(stub.savePreferences).toHaveBeenLastCalledWith({ tabs: off });
    fail(new Error('down'));
    await waitFor(() => expect(stub.savePreferences).toHaveBeenCalledTimes(2));
    expect(stub.savePreferences).toHaveBeenLastCalledWith({ tabs: second });
  });
});

describe('A toast waits while the pointer or the focus is on it', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  /** A screen that shows a toast with an undo, and presses the shell's hold and release by hand. */
  function Probe() {
    const { toast, toasts, holdToast, releaseToast } = useApp();
    return (
      <>
        <button type="button" onClick={() => toast('Verwijderd', { label: 'Ongedaan maken', run: () => {} })}>
          toon
        </button>
        <button type="button" onClick={() => toast('Nog een')}>
          toon nog een
        </button>
        <button type="button" onClick={holdToast}>
          houd vast
        </button>
        <button type="button" onClick={releaseToast}>
          laat los
        </button>
        <output data-testid="t">{toasts.map((t) => t.title).join(' | ')}</output>
      </>
    );
  }
  const shown = () => screen.getByTestId('t').textContent;
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const setup = () => {
    stubApi();
    render(
      <AppProvider me={ME}>
        <Probe />
      </AppProvider>,
    );
    press('toon');
  };

  it('goes after 6 seconds when nothing holds it', async () => {
    setup();
    expect(shown()).toBe('Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(5_900));
    expect(shown()).toBe('Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(shown()).toBe('');
  });

  it('stays while held, and goes on with the time that was left', async () => {
    setup();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    press('houd vast');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(shown()).toBe('Verwijderd');
    press('laat los');
    await act(() => vi.advanceTimersByTimeAsync(1_900)); // 2 s were left
    expect(shown()).toBe('Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(shown()).toBe('');
  });

  it('goes on only when the pointer and the focus have both left', async () => {
    setup();
    press('houd vast'); // the pointer
    press('houd vast'); // the focus
    press('laat los');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(shown()).toBe('Verwijderd');
    press('laat los');
    await act(() => vi.advanceTimersByTimeAsync(6_100));
    expect(shown()).toBe('');
  });

  it('keeps the whole stack, each toast with the time it had left', async () => {
    setup(); // Verwijderd: 6 s
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    press('toon nog een'); // Nog een: 2.7 s, 1 s later
    press('houd vast');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(shown()).toBe('Nog een | Verwijderd');
    press('laat los');
    await act(() => vi.advanceTimersByTimeAsync(2_600)); // Nog een had 2.7 s left, Verwijderd 5 s
    expect(shown()).toBe('Nog een | Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(shown()).toBe('Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(2_000)); // Verwijderd had 5 s: 2.8 s are gone
    expect(shown()).toBe('Verwijderd');
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(shown()).toBe('');
  });

  it('ends the hold when another toast comes, so a toast that left the screen cannot freeze the rest', async () => {
    setup();
    press('houd vast'); // the pointer is on a toast that a newer one then pushes off a phone screen: no mouseleave will come
    press('toon nog een');
    await act(() => vi.advanceTimersByTimeAsync(2_800));
    expect(shown()).toBe('Verwijderd'); // Nog een went on its own clock
    await act(() => vi.advanceTimersByTimeAsync(3_300));
    expect(shown()).toBe('');
  });

  it('is wired to the toast of the shell: the pointer on it keeps it, leaving lets it go', async () => {
    const stub = stubApi();
    stub.syncStatus.mockResolvedValue(status(false));
    renderAt('/bankkoppelingen');
    fireEvent.click(await screen.findByRole('button', { name: 'Nu synchroniseren' }));
    await waitFor(() => expect(toast()).toBe('Gesynchroniseerd'));
    const el = document.querySelector('.toast') as HTMLElement;
    fireEvent.mouseEnter(el);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(toast()).toBe('Gesynchroniseerd');
    fireEvent.mouseLeave(el);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(toast()).toBeUndefined();
  });
});

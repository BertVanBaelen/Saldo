import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, NETWORK_MESSAGE, onUnauthorized, reportBudgetsPath, reportMonthsPath, transactionsPath } from './api';

function respond(status: number, body: unknown, raw = false) {
  return vi.fn().mockResolvedValue(new Response(raw ? (body as string) : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('answers the parsed body', async () => {
    const fetch = respond(200, { status: 'ok', version: '0.2.0-dev', demo: true });
    vi.stubGlobal('fetch', fetch);
    await expect(api.health()).resolves.toEqual({ status: 'ok', version: '0.2.0-dev', demo: true });
    expect(fetch).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }));
  });

  it('throws the server’s Dutch message with status and code', async () => {
    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid_buffer', message: 'De buffer is een bedrag in hele euro.' } }));
    const e = await api.updateAccount(1, { buffer: 12345 }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(400);
    expect(e.code).toBe('invalid_buffer');
    expect(e.message).toBe('De buffer is een bedrag in hele euro.');
    expect(errorMessage(e)).toBe('De buffer is een bedrag in hele euro.');
  });

  it('passes on the message of a 429 from sync, with Retry-After', async () => {
    const body = { error: { code: 'rate_limited', message: 'Je hebt net gesynchroniseerd. Probeer het over 15 minuten opnieuw.' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '900' } })));
    await expect(api.sync()).rejects.toMatchObject({ status: 429, code: 'rate_limited', retryAfter: 900, message: 'Je hebt net gesynchroniseerd. Probeer het over 15 minuten opnieuw.' });
  });

  it('uploads a CSV as multipart: no Content-Type of its own, the mapping as a JSON field', async () => {
    const fetch = respond(200, { fileName: 'export.csv' });
    vi.stubGlobal('fetch', fetch);
    const file = new File(['a;b\n1;2\n'], 'export.csv', { type: 'text/csv' });
    const mapping = {
      date: 0, valueDate: null, amount: 1, counterparty: null, counterpartyFallback: null, counterpartyIban: null, communication: null,
      note: null, category: null, subcategory: null, account: 2, accountName: null, currency: 3,
    };
    await api.previewImport(file, { target: 4, mapping });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/imports/preview');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBeUndefined();
    const body = init.body as FormData;
    expect(body.get('file')).toBeInstanceOf(File);
    expect(body.get('accountId')).toBe('4');
    expect(JSON.parse(body.get('mapping') as string)).toEqual(mapping);

    await api.previewImport(file);
    const first = fetch.mock.calls[1][1].body as FormData;
    expect([...first.keys()]).toEqual(['file']);

    // Accounts from a column go as a map of names, the overrides as a JSON field of their own.
    await api.previewImport(file, { target: { Zicht: 4 }, mapping, settings: { delimiter: ',', decimal: '.' } });
    const third = fetch.mock.calls[2][1].body as FormData;
    expect(third.get('accountId')).toBeNull();
    expect(JSON.parse(third.get('accountMap') as string)).toEqual({ Zicht: 4 });
    expect(JSON.parse(third.get('settings') as string)).toEqual({ delimiter: ',', decimal: '.' });
  });

  it('sends no Content-Type without a body', async () => {
    const fetch = respond(202, { started: true });
    vi.stubGlobal('fetch', fetch);
    await api.sync();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/sync');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  it('falls back to a Dutch message when the body has none', async () => {
    vi.stubGlobal('fetch', respond(502, '<html>Bad gateway</html>', true));
    await expect(api.accounts()).rejects.toMatchObject({ status: 502, code: 'http_502', message: 'Er ging iets mis op de server (502). Probeer het opnieuw.' });
  });

  it('turns a network failure into an offline message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api.me()).rejects.toMatchObject({ status: 0, code: 'network', message: NETWORK_MESSAGE });
  });

  it('sends JSON bodies with the right method', async () => {
    const fetch = respond(200, { scope: 'gedeeld', theme: 'system' });
    vi.stubGlobal('fetch', fetch);
    await api.savePreferences({ scope: 'gedeeld' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/me/preferences');
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ scope: 'gedeeld' });

    const patch = respond(200, { id: 4 });
    vi.stubGlobal('fetch', patch);
    await api.updateAccount(4, { name: 'Huishouden', colour: 'teal' });
    expect(patch.mock.calls[0][0]).toBe('/api/accounts/4');
    expect(patch.mock.calls[0][1].method).toBe('PATCH');
  });

  it('sends what belongs to Saxo in the body only, and replaces typed purchases only when told to', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await api.saveSaxo('k', 's');
    await api.saxoCallback('c', 't');
    await api.saxoLogin();
    await api.saxoLogin(true);
    expect(fetch.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
      ['PUT', '/api/broker/saxo', '{"key":"k","secret":"s"}'],
      ['POST', '/api/broker/saxo/callback', '{"code":"c","state":"t"}'],
      ['POST', '/api/broker/saxo/login', undefined],
      ['POST', '/api/broker/saxo/login', '{"replaceTyped":true}'],
    ]);
  });

  it('sends what Saxo does not say with exactly the fields the server takes', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await api.lookupPosition(5);
    await api.linkPrice(5);
    await api.linkPrice(5, 'XS0000000009');
    await api.addDifference(8, { positionId: 5, quantity: -60000000, date: '2026-11-16', amount: 0 });
    await api.updateTrade(11, { costs: 295 });
    expect(fetch.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
      ['GET', '/api/prices/lookup?position=5', undefined],
      ['PUT', '/api/positions/5/price', '{}'],
      ['PUT', '/api/positions/5/price', '{"isin":"XS0000000009"}'],
      ['POST', '/api/accounts/8/trades', '{"positionId":5,"quantity":-60000000,"date":"2026-11-16","amount":0}'],
      ['PATCH', '/api/trades/11', '{"costs":295}'],
    ]);
  });

  it('reports a 401 as signed out, except the sign-in routes’ own 401 (a wrong code)', async () => {
    const signedOut = vi.fn();
    const off = onUnauthorized(signedOut);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'invalid_code', message: 'Deze code klopt niet.' } }), { status: 401 })));
    await expect(api.verify('ch', '12345678')).rejects.toMatchObject({ status: 401, code: 'invalid_code', message: 'Deze code klopt niet.' });
    expect(signedOut).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', respond(401, { error: { code: 'unauthorized', message: 'Je bent niet aangemeld.' } }));
    await expect(api.accounts()).rejects.toMatchObject({ status: 401 });
    expect(signedOut).toHaveBeenCalledTimes(1);
    off();
  });

  it('builds the transactions query and leaves out empty values', () => {
    expect(transactionsPath()).toBe('/api/transactions');
    expect(transactionsPath({ scope: 'alles', q: '  ' })).toBe('/api/transactions');
    expect(transactionsPath({ scope: 'gedeeld', q: 'colruyt', uncategorised: true, limit: 50 })).toBe('/api/transactions?scope=gedeeld&q=colruyt&uncategorised=1&limit=50');
    expect(transactionsPath({ account: 4, before: 'abc==' })).toBe('/api/transactions?account=4&before=abc%3D%3D');
    expect(transactionsPath({ from: '2026-10-01', to: '2026-10-31' })).toBe('/api/transactions?from=2026-10-01&to=2026-10-31');
    expect(transactionsPath({ category: '2' })).toBe('/api/transactions?category=2');
    expect(transactionsPath({ category: 'toShared', account: 1, from: '2026-10-01' })).toBe('/api/transactions?account=1&category=toShared&from=2026-10-01');
  });

  it('asks the report with detail only when told to, and the budgets without it', async () => {
    expect(reportMonthsPath()).toBe('/api/reports/months');
    expect(reportMonthsPath({ scope: 'alles', detail: false })).toBe('/api/reports/months');
    expect(reportMonthsPath({ detail: true })).toBe('/api/reports/months?detail=1');
    expect(reportMonthsPath({ scope: 'gedeeld', account: 4, detail: true })).toBe('/api/reports/months?scope=gedeeld&account=4&detail=1');
    const fetch = respond(200, { months: [] });
    vi.stubGlobal('fetch', fetch);
    await api.reportBudgets({ scope: 'persoonlijk', account: 1 });
    expect(fetch).toHaveBeenCalledWith('/api/reports/budgets?scope=persoonlijk&account=1', expect.objectContaining({ method: 'GET' }));
    expect(reportBudgetsPath({ scope: 'alles', average: false })).toBe('/api/reports/budgets');
    expect(reportBudgetsPath({ average: true })).toBe('/api/reports/budgets?average=1');
    expect(reportBudgetsPath({ scope: 'gedeeld', account: 4, average: true })).toBe('/api/reports/budgets?scope=gedeeld&account=4&average=1');
    await api.reportBudgets({ scope: 'persoonlijk', account: 1, average: true });
    expect(fetch).toHaveBeenCalledWith('/api/reports/budgets?scope=persoonlijk&account=1&average=1', expect.objectContaining({ method: 'GET' }));
    await api.reportBalances({ scope: 'gedeeld', from: '2026-11' });
    expect(fetch).toHaveBeenCalledWith('/api/reports/balances?scope=gedeeld&from=2026-11', expect.objectContaining({ method: 'GET' }));
  });
});

describe('categorisation calls', () => {
  const tx = {
    id: 101,
    accountId: 1,
    bookingDate: '2026-11-18',
    amount: -8642,
    counterparty: 'Colruyt Laagste Prijzen',
    communication: 'Bancontact',
    status: 'booked',
    category: { id: 2, name: 'Boodschappen', colour: 'c2' },
    categoryOrigin: 'manual',
    ruleId: null,
    note: 'verjaardagscadeau',
    splits: null,
    transfer: false,
  };
  const skipped = { manual: 2, import: 0, split: 0, rule: 1 };
  const sent = (fetch: ReturnType<typeof respond>) => {
    const [url, init] = fetch.mock.calls[0];
    return { url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body) };
  };

  it('patches the category and the note of a transaction', async () => {
    const fetch = respond(200, tx);
    vi.stubGlobal('fetch', fetch);
    await expect(api.updateTransaction(101, { categoryId: 2, note: null })).resolves.toEqual(tx);
    expect(sent(fetch)).toEqual({ url: '/api/transactions/101', method: 'PATCH', body: { categoryId: 2, note: null } });
  });

  it('puts the transfer mark of the viewer, and null clears it, each answering the transaction', async () => {
    for (const transfer of [true, false, null]) {
      const marked = { ...tx, transfer: transfer ?? false, transferKind: transfer ? 'internal' : null, transferOverride: transfer };
      const fetch = respond(200, marked);
      vi.stubGlobal('fetch', fetch);
      await expect(api.setTransfer(101, transfer)).resolves.toEqual(marked);
      expect(sent(fetch)).toEqual({ url: '/api/transactions/101/transfer', method: 'PUT', body: { transfer } });
    }
  });

  it('lists the transfers recognised into an account without a body', async () => {
    const items = [{ id: 41, bookingDate: '2026-11-05', amount: -20000, from: { id: 1, name: 'Zichtrekening' }, counterparty: 'Spaarrekening' }];
    const fetch = respond(200, items);
    vi.stubGlobal('fetch', fetch);
    await expect(api.accountTransfers(2)).resolves.toEqual(items);
    expect(sent(fetch)).toEqual({ url: '/api/accounts/2/transfers', method: 'GET', body: undefined });
  });

  it('reads the payment IBAN of an account with a plain GET and no body', async () => {
    const fetch = respond(200, { iban: 'BE68 5390 0754 7034' });
    vi.stubGlobal('fetch', fetch);
    await expect(api.paymentIban(2)).resolves.toEqual({ iban: 'BE68 5390 0754 7034' });
    expect(sent(fetch)).toEqual({ url: '/api/accounts/2/payment-iban', method: 'GET', body: undefined });
  });

  it('reads the preview of "apply to similar" without a body', async () => {
    const preview = { counterparty: 'Colruyt Laagste Prijzen', scope: 'user', count: 14, skipped };
    const fetch = respond(200, preview);
    vi.stubGlobal('fetch', fetch);
    await expect(api.similarPreview(101)).resolves.toEqual(preview);
    expect(sent(fetch)).toEqual({ url: '/api/transactions/101/similar', method: 'GET', body: undefined });
  });

  it('applies to similar with an empty JSON body', async () => {
    const result = { transaction: tx, rule: { id: 3, categoryId: 2 }, ruleCreated: true, updated: 14, skipped };
    const fetch = respond(200, result);
    vi.stubGlobal('fetch', fetch);
    await expect(api.applySimilar(101)).resolves.toEqual(result);
    expect(sent(fetch)).toEqual({ url: '/api/transactions/101/similar', method: 'POST', body: {} });
  });

  it('puts the split parts and deletes them again, each answering the transaction', async () => {
    const parts = [
      { categoryId: 3, amount: -6492 },
      { categoryId: 1, amount: -2150 },
    ];
    const split = { ...tx, category: null, categoryOrigin: null, splits: [{ category: { id: 3, name: 'Vrije tijd', colour: 'c3' }, amount: -6492 }] };
    const put = respond(200, split);
    vi.stubGlobal('fetch', put);
    await expect(api.splitTransaction(101, parts)).resolves.toEqual(split);
    expect(sent(put)).toEqual({ url: '/api/transactions/101/split', method: 'PUT', body: { parts } });

    const del = respond(200, tx);
    vi.stubGlobal('fetch', del);
    await expect(api.unsplitTransaction(101)).resolves.toEqual(tx);
    expect(sent(del)).toEqual({ url: '/api/transactions/101/split', method: 'DELETE', body: undefined });
  });

  it('reads the category tree and the rules', async () => {
    const tree = [{ id: 1, name: 'Wonen', type: 'expense', colour: 'c1', icon: '🏠', parentId: null, count: 0 }];
    const get = respond(200, tree);
    vi.stubGlobal('fetch', get);
    await expect(api.categories()).resolves.toEqual(tree);
    expect(sent(get)).toEqual({ url: '/api/categories', method: 'GET', body: undefined });

    const rules = [{ id: 3, accountId: null, priority: 0, counterparty: 'Colruyt', categoryId: 2, permission: 'edit' }];
    const list = respond(200, rules);
    vi.stubGlobal('fetch', list);
    await expect(api.rules()).resolves.toEqual(rules);
    expect(sent(list)).toEqual({ url: '/api/rules', method: 'GET', body: undefined });
    // The signal stays the first argument (the pages call api.rules(signal)); the count is opt-in (0.9.2-8).
    const ctl = new AbortController();
    await api.rules(ctl.signal);
    expect(list.mock.calls[1][0]).toBe('/api/rules');
    expect(list.mock.calls[1][1]).toMatchObject({ signal: ctl.signal });
    await api.rules(undefined, { applied: false });
    expect(list.mock.calls[2][0]).toBe('/api/rules');

    const counted = respond(200, rules.map((r) => ({ ...r, applied: 12 })));
    vi.stubGlobal('fetch', counted);
    await expect(api.rules(ctl.signal, { applied: true })).resolves.toEqual([{ ...rules[0], applied: 12 }]);
    expect(sent(counted)).toEqual({ url: '/api/rules?applied=1', method: 'GET', body: undefined });
    expect(counted.mock.calls[0][1]).toMatchObject({ signal: ctl.signal });
  });

  it('merges, archives, restores and orders categories (0.9.2-7, 0.9.2-8)', async () => {
    const target = { id: 12, name: 'Sport', type: 'expense', colour: 'c3', icon: null, parentId: 3, count: 4, saving: false, archived: false };
    const merge = respond(200, target);
    vi.stubGlobal('fetch', merge);
    await expect(api.mergeCategory(19, 12)).resolves.toEqual(target);
    expect(sent(merge)).toEqual({ url: '/api/categories/19/merge', method: 'POST', body: { into: 12 } });

    // Archive and restore are the ordinary patch; a restore under another name sends both fields.
    const patch = respond(200, { ...target, archived: true });
    vi.stubGlobal('fetch', patch);
    await expect(api.updateCategory(12, { archived: true })).resolves.toMatchObject({ archived: true });
    expect(sent(patch)).toEqual({ url: '/api/categories/12', method: 'PATCH', body: { archived: true } });
    await api.updateCategory(12, { archived: false, name: 'Sport 2' });
    expect(JSON.parse(patch.mock.calls[1][1].body)).toEqual({ archived: false, name: 'Sport 2' });

    const tree = [{ ...target, id: 3, parentId: null }, target];
    const order = respond(200, tree);
    vi.stubGlobal('fetch', order);
    await expect(api.reorderCategories({ parentId: null, type: 'expense', ids: [3, 1] })).resolves.toEqual(tree);
    expect(sent(order)).toEqual({ url: '/api/categories/order', method: 'PUT', body: { parentId: null, type: 'expense', ids: [3, 1] } });
    await api.reorderCategories({ parentId: 3, ids: [13, 12] });
    expect(JSON.parse(order.mock.calls[1][1].body)).toEqual({ parentId: 3, ids: [13, 12] });

    // A stale list is the server's Dutch 400, kept as it is.
    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'De lijst met categorieën is veranderd. Laad ze opnieuw.' } }));
    await expect(api.reorderCategories({ parentId: null, type: 'income', ids: [] })).rejects.toMatchObject({ status: 400, message: 'De lijst met categorieën is veranderd. Laad ze opnieuw.' });
  });

  const noContent = () => vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

  it('creates, patches and removes categories', async () => {
    const top = { id: 11, name: 'Huisdieren', type: 'expense', colour: 'c3', icon: null, parentId: null, count: 0 };
    const post = respond(201, top);
    vi.stubGlobal('fetch', post);
    await expect(api.createCategory({ name: 'Huisdieren', type: 'expense', colour: 'c3' })).resolves.toEqual(top);
    expect(sent(post)).toEqual({ url: '/api/categories', method: 'POST', body: { name: 'Huisdieren', type: 'expense', colour: 'c3' } });

    const patch = respond(200, top);
    vi.stubGlobal('fetch', patch);
    await api.updateCategory(11, { parentId: null, type: 'income' });
    expect(sent(patch)).toEqual({ url: '/api/categories/11', method: 'PATCH', body: { parentId: null, type: 'income' } });

    for (const moveTo of [2, 'none'] as const) {
      const del = noContent();
      vi.stubGlobal('fetch', del);
      await expect(api.deleteCategory(11, moveTo)).resolves.toBeNull();
      expect(sent(del)).toEqual({ url: '/api/categories/11?moveTo=' + moveTo, method: 'DELETE', body: undefined });
    }
  });

  it('creates, patches, previews, applies, reorders and deletes rules', async () => {
    const rule = { id: 5, accountId: null, priority: 0, counterparty: 'Colruyt', categoryId: 2, permission: 'edit' };
    const post = respond(201, rule);
    vi.stubGlobal('fetch', post);
    await expect(api.createRule({ counterparty: 'Colruyt', counterpartyExact: false, categoryId: 2 })).resolves.toEqual(rule);
    expect(sent(post)).toEqual({ url: '/api/rules', method: 'POST', body: { counterparty: 'Colruyt', counterpartyExact: false, categoryId: 2 } });

    const patch = respond(200, rule);
    vi.stubGlobal('fetch', patch);
    await api.updateRule(5, { communication: null, amountMin: 2000 });
    expect(sent(patch)).toEqual({ url: '/api/rules/5', method: 'PATCH', body: { communication: null, amountMin: 2000 } });

    const preview = { matches: 14, changes: 3, skipped };
    const pre = respond(200, preview);
    vi.stubGlobal('fetch', pre);
    await expect(api.previewRule({ counterparty: 'Colruyt', ruleId: 5 })).resolves.toEqual(preview);
    expect(sent(pre)).toEqual({ url: '/api/rules/preview', method: 'POST', body: { counterparty: 'Colruyt', ruleId: 5 } });

    const apply = respond(200, { updated: 3, skipped });
    vi.stubGlobal('fetch', apply);
    await expect(api.applyRule(5)).resolves.toEqual({ updated: 3, skipped });
    expect(sent(apply)).toEqual({ url: '/api/rules/5/apply', method: 'POST', body: undefined });

    const order = respond(200, [rule]);
    vi.stubGlobal('fetch', order);
    await expect(api.reorderRules([5, 3])).resolves.toEqual([rule]);
    expect(sent(order)).toEqual({ url: '/api/rules/order', method: 'PUT', body: { ids: [5, 3] } });

    const del = noContent();
    vi.stubGlobal('fetch', del);
    await expect(api.deleteRule(5)).resolves.toBeNull();
    expect(sent(del)).toEqual({ url: '/api/rules/5', method: 'DELETE', body: undefined });
  });

  it('reads, confirms and dismisses suggestions', async () => {
    const list = [{ counterpartyKey: 'bakkerij de graankorrel', counterparty: 'Bakkerij De Graankorrel', categoryId: 2, confidence: 92, level: 'high', seen: 11, open: 1 }];
    const get = respond(200, list);
    vi.stubGlobal('fetch', get);
    await expect(api.suggestions()).resolves.toEqual(list);
    expect(sent(get)).toEqual({ url: '/api/suggestions', method: 'GET', body: undefined });

    const answer = { updated: 1, rule: { id: 12, created: true, conflict: false } };
    const confirm = respond(200, answer);
    vi.stubGlobal('fetch', confirm);
    await expect(api.confirmSuggestion('bakkerij de graankorrel', 2)).resolves.toEqual(answer);
    // No rule unless asked (1.4.1).
    expect(sent(confirm)).toEqual({ url: '/api/suggestions/confirm', method: 'POST', body: { counterpartyKey: 'bakkerij de graankorrel', categoryId: 2, createRule: false } });

    const withRule = respond(200, answer);
    vi.stubGlobal('fetch', withRule);
    await expect(api.confirmSuggestion('bakkerij de graankorrel', 2, true)).resolves.toEqual(answer);
    expect(sent(withRule)).toEqual({ url: '/api/suggestions/confirm', method: 'POST', body: { counterpartyKey: 'bakkerij de graankorrel', categoryId: 2, createRule: true } });

    const dismiss = noContent();
    vi.stubGlobal('fetch', dismiss);
    await expect(api.dismissSuggestion('bakkerij de graankorrel', 2)).resolves.toBeNull();
    expect(sent(dismiss)).toEqual({ url: '/api/suggestions/dismiss', method: 'POST', body: { counterpartyKey: 'bakkerij de graankorrel', categoryId: 2 } });
  });

  it('reads, accepts and declines join offers, reads a notice and converts rules, each with the right path and method', async () => {
    const sent = (fetch: ReturnType<typeof respond>) => {
      const [url, init] = fetch.mock.calls[0];
      return { url, method: init.method, body: init.body };
    };
    const offers = [{ id: 12, iban: 'BE68 •••• •••• 4821', bank: 'Argenta', createdAt: '2026-11-18T20:00:00+01:00' }];
    const list = respond(200, offers);
    vi.stubGlobal('fetch', list);
    await expect(api.joinOffers()).resolves.toEqual(offers);
    expect(sent(list)).toEqual({ url: '/api/join-offers', method: 'GET', body: undefined });

    const accept = respond(200, { account: { id: 4 } });
    vi.stubGlobal('fetch', accept);
    await expect(api.acceptJoinOffer(12)).resolves.toEqual({ account: { id: 4 } });
    expect(sent(accept)).toEqual({ url: '/api/join-offers/12/accept', method: 'POST', body: undefined });

    const noContent = () => vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const decline = noContent();
    vi.stubGlobal('fetch', decline);
    await expect(api.declineJoinOffer(12)).resolves.toBeNull();
    expect(sent(decline)).toEqual({ url: '/api/join-offers/12', method: 'DELETE', body: undefined });

    const read = noContent();
    vi.stubGlobal('fetch', read);
    await expect(api.readNotice(7)).resolves.toBeNull();
    expect(sent(read)).toEqual({ url: '/api/notices/7/read', method: 'POST', body: undefined });

    const readCategory = noContent();
    vi.stubGlobal('fetch', readCategory);
    await expect(api.readCategoryNotice(7)).resolves.toBeNull();
    expect(sent(readCategory)).toEqual({ url: '/api/category-notices/7/read', method: 'POST', body: undefined });

    const convert = respond(200, { converted: 3 });
    vi.stubGlobal('fetch', convert);
    await expect(api.convertRules(4)).resolves.toEqual({ converted: 3 });
    expect(sent(convert)).toEqual({ url: '/api/accounts/4/convert-rules', method: 'POST', body: undefined });

    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'Koppel de rekening opnieuw om aan te sluiten.' } }));
    await expect(api.acceptJoinOffer(12)).rejects.toMatchObject({ status: 400, message: 'Koppel de rekening opnieuw om aan te sluiten.' });
  });

  it('sets a member’s permission with PATCH on the member, and passes on a refusal', async () => {
    const ok = respond(200, { id: 4 });
    vi.stubGlobal('fetch', ok);
    await expect(api.setMemberPermission(4, 2, 'read')).resolves.toEqual({ id: 4 });
    const [url, init] = ok.mock.calls[0];
    expect({ url, method: init.method, body: init.body }).toEqual({ url: '/api/accounts/4/members/2', method: 'PATCH', body: '{"permission":"read"}' });

    vi.stubGlobal('fetch', respond(403, { error: { code: 'forbidden', message: 'Alleen de beheerder van de rekening kan dit.' } }));
    await expect(api.setMemberPermission(4, 2, 'edit')).rejects.toMatchObject({ status: 403, message: 'Alleen de beheerder van de rekening kan dit.' });
  });

  it('leaves and deletes accounts and users with the right path, method and confirm', async () => {
    const sent = (fetch: ReturnType<typeof respond>) => {
      const [url, init] = fetch.mock.calls[0];
      return { url, method: init.method, body: init.body };
    };
    const leave = respond(200, { handedOverTo: { userId: 2, name: 'Partner' } });
    vi.stubGlobal('fetch', leave);
    await expect(api.leaveAccount(4)).resolves.toEqual({ handedOverTo: { userId: 2, name: 'Partner' } });
    expect(sent(leave)).toEqual({ url: '/api/accounts/4/leave', method: 'POST', body: undefined });

    // A single-member manual account is deleted without `confirm`; a shared one with its exact name, encoded.
    const plain = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', plain);
    await expect(api.deleteAccount(2)).resolves.toBeNull();
    expect(sent(plain)).toEqual({ url: '/api/accounts/2', method: 'DELETE', body: undefined });
    const everyone = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', everyone);
    await expect(api.deleteAccount(4, 'Gedeelde rekening & kids')).resolves.toBeNull();
    expect(sent(everyone)).toEqual({ url: '/api/accounts/4?confirm=Gedeelde%20rekening%20%26%20kids', method: 'DELETE', body: undefined });

    const preview = { deletedAccounts: 2, leftAccounts: 1, connections: 1 };
    const read = respond(200, preview);
    vi.stubGlobal('fetch', read);
    await expect(api.userRemovalPreview(2)).resolves.toEqual(preview);
    expect(sent(read)).toEqual({ url: '/api/users/2/removal-preview', method: 'GET', body: undefined });

    const gone = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', gone);
    await expect(api.deleteUser(2)).resolves.toBeNull();
    expect(sent(gone)).toEqual({ url: '/api/users/2', method: 'DELETE', body: undefined });

    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'Je kunt jezelf niet verwijderen.' } }));
    await expect(api.deleteUser(1)).rejects.toMatchObject({ status: 400, message: 'Je kunt jezelf niet verwijderen.' });
  });

  it('reads the contributions of a month, declares and removes a sender, and sets the shares', async () => {
    const sent = (fetch: ReturnType<typeof respond>) => {
      const [url, init] = fetch.mock.calls[0];
      return { url, method: init.method, body: init.body };
    };
    const answer = { month: '2026-11', members: [], mySenders: [] };
    const read = respond(200, answer);
    vi.stubGlobal('fetch', read);
    await expect(api.contributions(4)).resolves.toEqual(answer);
    expect(sent(read)).toEqual({ url: '/api/accounts/4/contributions', method: 'GET', body: undefined });
    const month = respond(200, answer);
    vi.stubGlobal('fetch', month);
    await api.contributions(4, '2026-10');
    expect(sent(month).url).toBe('/api/accounts/4/contributions?month=2026-10');

    // One of your own accounts, or an incoming row of the shared account: 201 with the masked sender.
    const own = respond(201, { id: 3, iban: 'BE68 •••• •••• 4821' });
    vi.stubGlobal('fetch', own);
    await expect(api.addContributionSender(4, { fromAccountId: 1 })).resolves.toEqual({ id: 3, iban: 'BE68 •••• •••• 4821' });
    expect(sent(own)).toEqual({ url: '/api/accounts/4/contribution-senders', method: 'POST', body: '{"fromAccountId":1}' });
    const row = respond(201, { id: 4, iban: 'BE47 •••• •••• 2210' });
    vi.stubGlobal('fetch', row);
    await api.addContributionSender(4, { transactionId: 314 });
    expect(sent(row).body).toBe('{"transactionId":314}');
    vi.stubGlobal('fetch', respond(409, { error: { code: 'conflict', message: 'Deze afzender hoort al bij Partner.' } }));
    await expect(api.addContributionSender(4, { fromAccountId: 1 })).rejects.toMatchObject({ status: 409, message: 'Deze afzender hoort al bij Partner.' });

    const gone = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', gone);
    await expect(api.removeContributionSender(4, 3)).resolves.toBeNull();
    expect(sent(gone)).toEqual({ url: '/api/accounts/4/contribution-senders/3', method: 'DELETE', body: undefined });

    const shares = respond(200, answer);
    vi.stubGlobal('fetch', shares);
    await api.setContributionShares(4, { 1: 60, 2: 40 });
    expect(sent(shares)).toEqual({ url: '/api/accounts/4/contribution-shares', method: 'PUT', body: '{"shares":{"1":60,"2":40}}' });
    const equal = respond(200, answer);
    vi.stubGlobal('fetch', equal);
    await api.setContributionShares(4, null);
    expect(sent(equal).body).toBe('{"shares":null}');
    vi.stubGlobal('fetch', respond(403, { error: { code: 'forbidden', message: 'Alleen de beheerder van de rekening kan dit.' } }));
    await expect(api.setContributionShares(4, null)).rejects.toMatchObject({ status: 403, message: 'Alleen de beheerder van de rekening kan dit.' });
  });

  it('sets shares by member id and contributor key, and adds, changes, removes and links contributors (0.8.1-7)', async () => {
    const sent = (fetch: ReturnType<typeof respond>) => {
      const [url, init] = fetch.mock.calls[0];
      return { url, method: init.method, body: init.body };
    };
    const answer = { month: '2026-11', members: [], mySenders: [], contributors: [{ id: 7, name: 'Mama', share: null, received: 0, confirmed: false }] };
    const call = async (status: number, run: () => Promise<unknown>) => {
      const f = respond(status, answer);
      vi.stubGlobal('fetch', f);
      await expect(run()).resolves.toEqual(answer);
      return sent(f);
    };

    expect(await call(200, () => api.setContributionShares(4, { 1: 40, 2: 40, c7: 20 }))).toEqual({ url: '/api/accounts/4/contribution-shares', method: 'PUT', body: '{"shares":{"1":40,"2":40,"c7":20}}' });
    // The IBAN typed, or the incoming row the server takes it from: the body carries one of them, never a share.
    expect(await call(201, () => api.addContributor(4, { name: 'Mama', iban: 'BE68 5390 0754 7034' }))).toEqual({ url: '/api/accounts/4/contributors', method: 'POST', body: '{"name":"Mama","iban":"BE68 5390 0754 7034"}' });
    expect((await call(201, () => api.addContributor(4, { name: 'Mama', transactionId: 314 }))).body).toBe('{"name":"Mama","transactionId":314}');
    expect(await call(200, () => api.updateContributor(4, 7, { name: 'Oma' }))).toEqual({ url: '/api/accounts/4/contributors/7', method: 'PATCH', body: '{"name":"Oma"}' });
    expect(await call(200, () => api.removeContributor(4, 7))).toEqual({ url: '/api/accounts/4/contributors/7', method: 'DELETE', body: undefined });
    expect(await call(200, () => api.offerContributorLink(4, 7, 2))).toEqual({ url: '/api/accounts/4/contributors/7/link', method: 'PUT', body: '{"userId":2}' });
    expect((await call(200, () => api.offerContributorLink(4, 7, null))).body).toBe('{"userId":null}');
    expect(await call(200, () => api.answerContributorLink(4, 7, true))).toEqual({ url: '/api/accounts/4/contributors/7/link-answer', method: 'POST', body: '{"yes":true}' });
    expect((await call(200, () => api.answerContributorLink(4, 7, false))).body).toBe('{"yes":false}');

    vi.stubGlobal('fetch', respond(409, { error: { code: 'conflict', message: 'Deze IBAN kan je hier niet gebruiken.' } }));
    await expect(api.addContributor(4, { name: 'Mama', iban: 'BE68 5390 0754 7034' })).rejects.toMatchObject({ status: 409, message: 'Deze IBAN kan je hier niet gebruiken.' });
  });

  it('passes on the server’s message when a call is refused', async () => {
    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'Deze transactie is gesplitst. Pas de splitsing aan of maak ze ongedaan.' } }));
    await expect(api.updateTransaction(101, { categoryId: 2 })).rejects.toMatchObject({ status: 400, message: 'Deze transactie is gesplitst. Pas de splitsing aan of maak ze ongedaan.' });

    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'Kies eerst een categorie.' } }));
    await expect(api.similarPreview(101)).rejects.toMatchObject({ status: 400, message: 'Kies eerst een categorie.' });

    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'Deze transactie heeft geen tegenpartij om op te vergelijken.' } }));
    await expect(api.applySimilar(101)).rejects.toMatchObject({ status: 400, message: 'Deze transactie heeft geen tegenpartij om op te vergelijken.' });

    vi.stubGlobal('fetch', respond(400, { error: { code: 'invalid', message: 'De delen tellen samen niet op tot het bedrag.' } }));
    await expect(api.splitTransaction(101, [])).rejects.toMatchObject({ status: 400, message: 'De delen tellen samen niet op tot het bedrag.' });

    vi.stubGlobal('fetch', respond(403, { error: { code: 'forbidden', message: 'Je mag deze rekening alleen lezen.' } }));
    await expect(api.unsplitTransaction(101)).rejects.toMatchObject({ status: 403, message: 'Je mag deze rekening alleen lezen.' });
  });
});

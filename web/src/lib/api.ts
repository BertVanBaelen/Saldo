// Typed client for the Saldo JSON API (docs/api.md). Every call answers the parsed body or throws an
// ApiError that carries the server's Dutch message, ready to show to the user.
import type {
  AIState,
  AIStatus,
  Account,
  AccountInvitation,
  AccountPatch,
  AccountTransfer,
  Alert,
  BackfillPreview,
  BackfillResult,
  BalancePoint,
  ApiErrorBody,
  BankLinkResult,
  CategoryOrder,
  CategoryPatch,
  Connection,
  ContributionSender,
  ContributionSenderBody,
  Contributions,
  ContributorBody,
  ContributorPatch,
  Device,
  EnableBanking,
  Growth,
  GrowthPeriod,
  Health,
  InvitableUser,
  Invitation,
  LeaveResult,
  LoginChallenge,
  Me,
  NewAccount,
  NewCategory,
  NotificationPatch,
  NotificationSettings,
  PaymentIban,
  PendingJoinOffer,
  Permission,
  Position,
  Positions,
  Preferences,
  PriceKey,
  PriceLookup,
  PushKey,
  PushSubscriptionBody,
  Redeem,
  RemovedLink,
  ReportBalances,
  ReportBudgets,
  ReportBudgetsQuery,
  ReportMonths,
  ReportQuery,
  Receipt,
  ReceiptQuery,
  ReceiptItem,
  ReceiptMatch,
  ReceiptView,
  Receivable,
  ReceivableInput,
  ReceivableLinkInput,
  ReceivableList,
  ReceivablePerson,
  ReceivablePersonBody,
  ReceivableQuery,
  RepaymentCandidate,
  SettlementKind,
  Rule,
  RuleApplyResult,
  RuleInput,
  RulePreview,
  SaxoLink,
  Scope,
  SimilarPreview,
  SimilarResult,
  SplitPartInput,
  Suggestion,
  SuggestionConfirmed,
  SyncStatus,
  TokenInfo,
  TradeInput,
  Transaction,
  TransactionPage,
  TransactionPatch,
  TransactionQuery,
  TreeCategory,
  User,
  UserList,
  UserRemovalPreview,
  Wealth,
} from './types';
import type { BudgetExtra, Horizon, NewBudget, NewPlanned, Planning, PlannedItem, PlannedPatch, SavedBudget } from './planning';
import type { ItemPatch, NewItem, RecurringItem, RecurringSuggestion } from './planningItems';
import { importForm, type UndoPreview, type CategoryChoice, type ImportBatch, type ImportExtras, type ImportMapping, type ImportPreview, type ImportResult, type ImportSettings, type ImportTarget } from './imports';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds from the `Retry-After` header of a 429, when given. */
  readonly retryAfter: number | undefined;

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export const NETWORK_MESSAGE = 'Saldo is niet bereikbaar. Controleer je verbinding en probeer het opnieuw.';

function fallbackMessage(status: number): string {
  if (status === 401) return 'Je bent niet aangemeld.';
  if (status === 404) return 'Niet gevonden.';
  if (status === 429) return 'Even geduld: probeer het straks opnieuw.';
  if (status >= 500) return 'Er ging iets mis op de server (' + status + '). Probeer het opnieuw.';
  return 'Er ging iets mis (' + status + '). Probeer het opnieuw.';
}

interface RequestOptions {
  body?: unknown;
  /** Multipart instead of JSON (the CSV upload): the browser sets the Content-Type with its boundary. */
  form?: FormData;
  signal?: AbortSignal;
}

let unauthorized: (() => void) | null = null;

/**
 * Called when a request answers 401 because the device is not (or no longer) signed in; the public sign-in
 * routes under /api/auth/ answer their own 401s (a wrong code) and do not call it. Returns the unsubscribe.
 */
export function onUnauthorized(fn: () => void): () => void {
  unauthorized = fn;
  return () => {
    if (unauthorized === fn) unauthorized = null;
  };
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: opts.signal,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  }

  const text = await res.text().catch(() => '');
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorized?.();
    const err = (data as ApiErrorBody | null)?.error;
    const retry = Number(res.headers.get('Retry-After'));
    throw new ApiError(res.status, err?.code || 'http_' + res.status, err?.message || fallbackMessage(res.status), retry > 0 ? retry : undefined);
  }
  if (text && data === null) throw new ApiError(res.status, 'bad_response', 'Onverwacht antwoord van de server.');
  return data as T;
}

/** Query string for GET /api/transactions; leaves out empty values. */
export function transactionsPath(q: TransactionQuery = {}): string {
  const p = new URLSearchParams();
  if (q.account !== undefined) p.set('account', String(q.account));
  if (q.scope && q.scope !== 'alles') p.set('scope', q.scope);
  if (q.q && q.q.trim()) p.set('q', q.q.trim());
  if (q.uncategorised) p.set('uncategorised', '1');
  if (q.category) p.set('category', q.category);
  if (q.from) p.set('from', q.from);
  if (q.to) p.set('to', q.to);
  if (q.before) p.set('before', q.before);
  if (q.limit !== undefined) p.set('limit', String(q.limit));
  const s = p.toString();
  return '/api/transactions' + (s ? '?' + s : '');
}

/** Query string of GET /api/reports/months and, without `detail`, of /api/reports/budgets; leaves out empty values. */
function reportQueryString(q: ReportQuery): string {
  const p = new URLSearchParams();
  if (q.scope && q.scope !== 'alles') p.set('scope', q.scope);
  if (q.account !== undefined) p.set('account', String(q.account));
  if (q.from) p.set('from', q.from);
  if (q.to) p.set('to', q.to);
  const s = p.toString();
  return s ? '?' + s : '';
}

export function reportMonthsPath(q: ReportQuery = {}): string {
  const s = reportQueryString(q);
  return '/api/reports/months' + (q.detail ? (s ? s + '&' : '?') + 'detail=1' : s);
}

/** `average` adds `average=1`: every category also carries its full-amount 6-month average (0.9.1-4). */
export function reportBudgetsPath(q: ReportBudgetsQuery = {}): string {
  const s = reportQueryString(q);
  return '/api/reports/budgets' + (q.average ? (s ? s + '&' : '?') + 'average=1' : s);
}

/** Query string for GET /api/receivables; leaves out empty values (and the default scope). */
export function receivablesPath(q: ReceivableQuery = {}): string {
  const p = new URLSearchParams();
  if (q.scope && q.scope !== 'alles') p.set('scope', q.scope);
  if (q.account !== undefined) p.set('account', String(q.account));
  if (q.state) p.set('state', q.state);
  const s = p.toString();
  return '/api/receivables' + (s ? '?' + s : '');
}

export function receiptPath(q: ReceiptQuery): string {
  const p = new URLSearchParams({ periode: q.periode, van: q.van });
  if (q.tot !== undefined) p.set('tot', q.tot);
  p.set('scope', q.scope);
  if (q.account !== undefined) p.set('account', String(q.account));
  return '/api/reports/receipt?' + p.toString();
}

const txReceipt = (id: number) => '/api/transactions/' + id + '/receipt';
/** The stored PDF of a row's till receipt (1.2): a link for a new tab, the session cookie authorises it. */
export const receiptFileUrl = (id: number) => txReceipt(id) + '/file';

export const api = {
  /** Income, expenses per category and saved per month for a selection (docs/api.md, "Reports"). */
  reportMonths: (q: ReportQuery = {}, signal?: AbortSignal) => request<ReportMonths>('GET', reportMonthsPath(q), { signal }),
  /** What each category's amount is read against, per account and month: its budget, else a 6-month average (docs/api.md, "Reports"); `detail` is not sent. */
  reportBudgets: (q: ReportBudgetsQuery = {}, signal?: AbortSignal) => request<ReportBudgets>('GET', reportBudgetsPath(q), { signal }),
  /** Each account's end-of-day balance line over the months, with its buffer; one entry per account, never a sum (docs/api.md, "Reports"); `detail` is not sent. */
  reportBalances: (q: Omit<ReportQuery, 'detail'> = {}, signal?: AbortSignal) => request<ReportBalances>('GET', '/api/reports/balances' + reportQueryString(q), { signal }),
  /** The receipt of one week, month, quarter, year or custom range (docs/api.md, "Reports"; plan 0.9-3c): `van` is any date inside the period, `tot` too for `eigen`; the scope is always sent. */
  receipt: (q: ReceiptQuery, signal?: AbortSignal) => request<Receipt>('GET', receiptPath(q), { signal }),
  /** The forecast per current account of the scope; `month` (`YYYY-MM`, default the running month) selects the month whose days come along. */
  planning: (scope: Scope, horizon: Horizon = 3, month?: string, signal?: AbortSignal) =>
    request<Planning>('GET', '/api/planning?scope=' + scope + '&horizon=' + horizon + (month ? '&month=' + encodeURIComponent(month) : ''), { signal }),
  /** Plans a one-off expense or income (`amount` signed cents) on an account the viewer may edit (docs/api.md, "Planning data (0.8-1)"). */
  createPlanned: (body: NewPlanned) => request<PlannedItem>('POST', '/api/planning/planned', { body }),
  deletePlanned: (id: number) => request<null>('DELETE', '/api/planning/planned/' + id),
  /** The planned one-off items from the first of this month on, by date (docs/api.md, "Planning data (0.8-1)"). */
  plannedItems: (scope: Scope, signal?: AbortSignal) => request<{ planned: PlannedItem[] }>('GET', '/api/planning/planned?scope=' + scope, { signal }),
  /** Any of description, amount (signed cents) and a `date` or a `month` (never both; a PATCH may switch); an unchanged date is not checked, so a passed item stays editable. */
  updatePlanned: (id: number, patch: PlannedPatch) => request<PlannedItem>('PATCH', '/api/planning/planned/' + id, { body: patch }),
  /** The recurring items of the current accounts of the scope, confirmed and ignored (docs/api.md, "Planning data (0.8-1)"). */
  planningItems: (scope: Scope, signal?: AbortSignal) => request<{ items: RecurringItem[] }>('GET', '/api/planning/items?scope=' + scope, { signal }),
  /** Confirmed (default) or, with `state: 'ignored'`, ignored; `fromSuggestion` lets the server copy the counterparty IBAN. */
  createPlanningItem: (body: NewItem) => request<RecurringItem>('POST', '/api/planning/items', { body }),
  updatePlanningItem: (id: number, patch: ItemPatch) => request<RecurringItem>('PATCH', '/api/planning/items/' + id, { body: patch }),
  /** Deleting an ignored item brings its suggestion back. */
  deletePlanningItem: (id: number) => request<null>('DELETE', '/api/planning/items/' + id),
  /** Recurring items found in the history, computed on read (docs/api.md, "Suggestions and the detection report (0.8-2)"). */
  planningSuggestions: (scope: Scope, signal?: AbortSignal) => request<{ suggestions: RecurringSuggestion[] }>('GET', '/api/planning/suggestions?scope=' + scope, { signal }),
  /** A category's budget from `fromMonth` on (`amount: null` = no budget, the forecast uses the average); answers the rows of that account and category (docs/api.md, "Planning data (0.8-1)"). */
  setBudget: (body: NewBudget) => request<{ budgets: SavedBudget[] }>('PUT', '/api/planning/budgets', { body }),
  /** Every stored budget row of the current accounts of the scope (docs/api.md, "Planning data (0.8-1)"): "Planning instellen" reads them at open for Terugzetten. */
  planningBudgets: (scope: Scope, signal?: AbortSignal) => request<{ budgets: SavedBudget[]; extras: BudgetExtra[] }>('GET', '/api/planning/budgets?scope=' + scope, { signal }),
  setBudgetExtra: (body: BudgetExtra) => request<{ extras: BudgetExtra[] }>('PUT', '/api/planning/budget-extras', { body }),
  health: (signal?: AbortSignal) => request<Health>('GET', '/api/health', { signal }),
  // Web Push of this device (docs/api.md "Push"): the server's key, this device's subscription, and the test notification.
  pushKey: (signal?: AbortSignal) => request<PushKey>('GET', '/api/push/key', { signal }),
  savePushSubscription: (subscription: PushSubscriptionBody) => request<null>('PUT', '/api/push/subscription', { body: subscription }),
  deletePushSubscription: () => request<null>('DELETE', '/api/push/subscription'),
  /** The generic test push to this device only; 409 when this device has no subscription. */
  sendTestNotification: () => request<{ sent: boolean }>('POST', '/api/notifications/test'),
  /** The viewer's notification settings with the defaults merged: channels, look-ahead, the groups and types in screen order (plan 0.9-4). */
  notifications: (signal?: AbortSignal) => request<NotificationSettings>('GET', '/api/notifications', { signal }),
  /** A partial update (only what changed); answers the settings as `notifications` does. 400 with a Dutch message for a value the server refuses. */
  saveNotifications: (patch: NotificationPatch) => request<NotificationSettings>('PUT', '/api/notifications', { body: patch }),
  me: (signal?: AbortSignal) => request<Me>('GET', '/api/me', { signal }),
  savePreferences: (prefs: Partial<Preferences>) => request<Preferences>('PUT', '/api/me/preferences', { body: prefs }),
  accounts: (signal?: AbortSignal) => request<Account[]>('GET', '/api/accounts', { signal }),
  updateAccount: (id: number, patch: AccountPatch) => request<Account>('PATCH', '/api/accounts/' + id, { body: patch }),
  createAccount: (body: NewAccount) => request<Account>('POST', '/api/accounts', { body }),
  /** Manual accounts: the balance on `date`. `ownIn`: your own money since the balance before it, `null` when unknown; not for a current account. */
  setBalance: (id: number, body: { balance: number; date: string; ownIn?: number | null }) => request<Account>('PUT', '/api/accounts/' + id + '/balance', { body }),
  balances: (id: number, signal?: AbortSignal) => request<BalancePoint[]>('GET', '/api/accounts/' + id + '/balances', { signal }),
  /** Value against own money of a savings or investment account (2.0). */
  growth: (id: number, period: GrowthPeriod, signal?: AbortSignal) => request<Growth>('GET', '/api/accounts/' + id + '/growth?period=' + period, { signal }),
  /** The same for all of them in the scope together. */
  wealth: (scope: Scope, period: GrowthPeriod, signal?: AbortSignal) => request<Wealth>('GET', '/api/wealth?scope=' + scope + '&period=' + period, { signal }),
  /** The ETFs and shares of an investment kept per piece, those sold included, and how fresh their prices are. */
  positions: (id: number, signal?: AbortSignal) => request<Positions>('GET', '/api/accounts/' + id + '/positions', { signal }),
  /** A purchase or sale; answers its position. An ISIN that is new on the account costs two calls to the price service, a `positionId` none. */
  addTrade: (id: number, body: TradeInput & ({ isin: string } | { positionId: number })) => request<Position>('POST', '/api/accounts/' + id + '/trades', { body }),
  /**
   * Settles what Saxo counts more or less: `quantity` is the difference that was shown, with its sign, `amount` what was paid or received for
   * all of them. `409 conflict` when it is another one by now; nothing is saved then.
   */
  addDifference: (id: number, body: { positionId: number; quantity: number; date: string; amount: number }) => request<Position>('POST', '/api/accounts/' + id + '/trades', { body }),
  /** A typed one always with all five fields; the ETF stays. One from Saxo only with its `costs`, a "Beginstand" or difference with its `amount`. */
  updateTrade: (id: number, body: TradeInput | { costs: number } | { amount: number }) => request<Position>('PATCH', '/api/trades/' + id, { body }),
  /** With its last purchase or sale the position goes too. */
  deleteTrade: (id: number) => request<null>('DELETE', '/api/trades/' + id),
  priceKey: (signal?: AbortSignal) => request<PriceKey>('GET', '/api/prices/key', { signal }),
  /** Tests the key with one call before it is stored; the one before it stays when it is refused. */
  savePriceKey: (key: string) => request<PriceKey>('PUT', '/api/prices/key', { body: { key } }),
  removePriceKey: () => request<null>('DELETE', '/api/prices/key'),
  /** Costs one of the 20 calls a day of a free key. */
  lookup: (isin: string) => request<PriceLookup>('GET', '/api/prices/lookup?isin=' + encodeURIComponent(isin)),
  /** The proposal for an ETF or share from Saxo: one call to the price service; `404` without one. */
  lookupPosition: (id: number) => request<PriceLookup>('GET', '/api/prices/lookup?position=' + id),
  /** The price an ETF or share from Saxo follows from now on: of this ISIN, or without one the proposal. At most two calls. */
  linkPrice: (id: number, isin?: string) => request<Position>('PUT', '/api/positions/' + id + '/price', { body: isin ? { isin } : {} }),
  saxo: (signal?: AbortSignal) => request<SaxoLink>('GET', '/api/broker/saxo', { signal }),
  /** Asks Saxo whether it knows the key before both are stored, which can take 30 seconds. A sign-in with the key before it ends. */
  saveSaxo: (key: string, secret: string) => request<SaxoLink>('PUT', '/api/broker/saxo', { body: { key, secret } }),
  /** Wipes key, secret and sign-in; the account stays. */
  removeSaxo: () => request<null>('DELETE', '/api/broker/saxo'),
  /** Saxo's sign-in page. `409 typed_trades` when typed purchases would go: only `replaceTyped`, the user's yes, lets them. */
  saxoLogin: (replaceTyped?: boolean) => request<{ url: string }>('POST', '/api/broker/saxo/login', replaceTyped ? { body: { replaceTyped } } : {}),
  /** What Saxo put in the address; works once. */
  saxoCallback: (code: string, state: string) => request<SaxoLink>('POST', '/api/broker/saxo/callback', { body: { code, state } }),
  /** Manager only. A single-member manual account needs no `confirm`; one with more members is deleted for everyone and needs its exact name. */
  deleteAccount: (id: number, confirm?: string) => request<null>('DELETE', '/api/accounts/' + id + (confirm === undefined ? '' : '?confirm=' + encodeURIComponent(confirm))),
  /** A member of a shared account leaves it (the manager hands the role over); the last member is refused. */
  leaveAccount: (id: number) => request<LeaveResult>('POST', '/api/accounts/' + id + '/leave'),
  /** Manager only, never on the manager's own row: lets a member read or edit; answers the account. */
  setMemberPermission: (accountId: number, userId: number, permission: Permission) =>
    request<Account>('PATCH', '/api/accounts/' + accountId + '/members/' + userId, { body: { permission } }),
  /** Manager only: everyone else on this Saldo, by name, as `member`, `invited` (with `invitationId`) or `free`. */
  invitable: (id: number, signal?: AbortSignal) => request<{ users: InvitableUser[] }>('GET', '/api/accounts/' + id + '/invitable', { signal }),
  /** Manager of a shared account only; 400 for yourself or a member, 409 when already invited. */
  inviteToAccount: (id: number, userId: number) => request<AccountInvitation>('POST', '/api/accounts/' + id + '/invitations', { body: { userId } }),
  /** The invitee joins at once (member with edit); answers the bare account. 404 when the invitation is gone. */
  acceptInvitation: (id: number) => request<Account>('POST', '/api/invitations/' + id + '/accept'),
  /** The invitee declines or the manager revokes. 404 when the invitation is gone. */
  declineInvitation: (id: number) => request<null>('DELETE', '/api/invitations/' + id),
  /** The manager's own rules that no longer apply to this account become rules of the account. */
  convertRules: (id: number) => request<{ converted: number }>('POST', '/api/accounts/' + id + '/convert-rules'),
  /** What each member of a shared account sent in `month` (`YYYY-MM`, default this month); `members: []` for a personal account. */
  contributions: (id: number, month?: string, signal?: AbortSignal) =>
    request<Contributions>('GET', '/api/accounts/' + id + '/contributions' + (month ? '?month=' + encodeURIComponent(month) : ''), { signal }),
  /** The viewer declares a sender as theirs; 409 when it already belongs to a member, 403 for a read-only member. */
  addContributionSender: (id: number, body: ContributionSenderBody) => request<ContributionSender>('POST', '/api/accounts/' + id + '/contribution-senders', { body }),
  /** The claimant or the manager takes a declared sender away. */
  removeContributionSender: (id: number, senderId: number) => request<null>('DELETE', '/api/accounts/' + id + '/contribution-senders/' + senderId),
  /** Manager only: percentage per key (0 to 100, `"<userId>"` for a member and `"c<id>"` for a contributor, each exactly once, sum 100), or `null` for equal. The shares set each one's part of the required contribution. */
  setContributionShares: (id: number, shares: Record<string, number> | null) => request<Contributions>('PUT', '/api/accounts/' + id + '/contribution-shares', { body: { shares } }),
  /** A member with edit adds a contributor without Saldo (name and IBAN, or name and an incoming row); answers the month's contributions. 409 when the IBAN is in use on the account. */
  addContributor: (id: number, body: ContributorBody) => request<Contributions>('POST', '/api/accounts/' + id + '/contributors', { body }),
  updateContributor: (id: number, contributorId: number, patch: ContributorPatch) => request<Contributions>('PATCH', '/api/accounts/' + id + '/contributors/' + contributorId, { body: patch }),
  /** Deletes the contributor and sets every share back to equal; answers the month's contributions. */
  removeContributor: (id: number, contributorId: number) => request<Contributions>('DELETE', '/api/accounts/' + id + '/contributors/' + contributorId),
  /** Manager only: offers to link the contributor to a member (`userId`), or withdraws the offer (`null`). */
  offerContributorLink: (id: number, contributorId: number, userId: number | null) => request<Contributions>('PUT', '/api/accounts/' + id + '/contributors/' + contributorId + '/link', { body: { userId } }),
  /** The offered member's own answer; yes makes the IBAN their sender and removes the contributor. */
  answerContributorLink: (id: number, contributorId: number, yes: boolean) => request<Contributions>('POST', '/api/accounts/' + id + '/contributors/' + contributorId + '/link-answer', { body: { yes } }),
  transactions: (q: TransactionQuery = {}, signal?: AbortSignal) => request<TransactionPage>('GET', transactionsPath(q), { signal }),
  updateTransaction: (id: number, patch: TransactionPatch) => request<Transaction>('PATCH', '/api/transactions/' + id, { body: patch }),
  /** The viewer's own mark: `true` is a transfer, `false` is none, `null` goes back to automatic. Answers the transaction. */
  setTransfer: (id: number, transfer: boolean | null) => request<Transaction>('PUT', '/api/transactions/' + id + '/transfer', { body: { transfer } }),
  /** The transfers recognised into this account (by its IBAN), newest first, at most 50. */
  accountTransfers: (id: number, signal?: AbortSignal) => request<AccountTransfer[]>('GET', '/api/accounts/' + id + '/transfers', { signal }),
  /** What "apply to similar" would do for the row's current category; writes nothing. */
  similarPreview: (id: number, signal?: AbortSignal) => request<SimilarPreview>('GET', '/api/transactions/' + id + '/similar', { signal }),
  /** Keeps the row's category, creates (or reuses) the rule for its counterparty and applies it. */
  applySimilar: (id: number) => request<SimilarResult>('POST', '/api/transactions/' + id + '/similar', { body: {} }),
  /** What AI said about this row before; asks nobody. 400 for a row it cannot be asked about, 403 for a read-only one. */
  aiState: (id: number, signal?: AbortSignal) => request<AIState>('GET', '/api/transactions/' + id + '/ai', { signal }),
  /** Asks AI about this row now (up to 45 s) and answers the new state; the suggestions change with it. */
  askAI: (id: number) => request<AIState>('POST', '/api/transactions/' + id + '/ai'),
  /** 2 to 10 parts that add up to the amount; replaces earlier parts. */
  splitTransaction: (id: number, parts: SplitPartInput[]) => request<Transaction>('PUT', '/api/transactions/' + id + '/split', { body: { parts } }),
  /** Removes the parts; the row gets its earlier category back. */
  unsplitTransaction: (id: number) => request<Transaction>('DELETE', '/api/transactions/' + id + '/split'),
  // Till receipts (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md): one PDF per booked outgoing row; anyone who sees the row reads it, editors change it.
  /** The receipt of a row, or `null` when it has none (404). */
  getReceipt: (id: number, signal?: AbortSignal) =>
    request<ReceiptView>('GET', txReceipt(id), { signal }).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }),
  /** Stores the PDF, reads its lines and prefills their categories. 400 not a PDF, too big or no text; 409 already one, or the row is not booked and outgoing; 503 busy or no PDF reader. */
  uploadReceipt: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<ReceiptView>('POST', txReceipt(id), { form });
  },
  /** Reads a PDF without storing it and lists the booked rows it could belong to (the share target and "Kassabon koppelen"). Same errors as the upload. */
  matchReceipt: (file: File, signal?: AbortSignal) => {
    const form = new FormData();
    form.append('file', file);
    return request<ReceiptMatch>('POST', '/api/receipts/match', { form, signal });
  },
  /** Asks AI about one line now (1.4.4); answers that line. */
  askReceiptItem: (id: number, itemId: number) => request<ReceiptItem>('POST', txReceipt(id) + '/items/' + itemId + '/ai'),
  /** Removes the receipt and its PDF; a split it applied stays. */
  deleteReceipt: (id: number) => request<null>('DELETE', txReceipt(id)),
  /** `null` clears the line's category. */
  setReceiptItemCategory: (id: number, itemId: number, categoryId: number | null) => request<ReceiptView>('PATCH', txReceipt(id) + '/items/' + itemId, { body: { categoryId } }),
  /** Removes a wrongly read line. */
  deleteReceiptItem: (id: number, itemId: number) => request<ReceiptView>('DELETE', txReceipt(id) + '/items/' + itemId),
  /** The category of the "rest" (what the lines do not cover); `null` clears it. */
  setReceiptRest: (id: number, categoryId: number | null) => request<ReceiptView>('PUT', txReceipt(id) + '/rest', { body: { categoryId } }),
  /** Writes the split (or the plain category) and learns the choices; the review becomes read-only. */
  applyReceipt: (id: number) => request<{ transaction: Transaction; receipt: ReceiptView }>('POST', txReceipt(id) + '/apply'),
  // Receivables (1.1, docs/api.md "Receivables (1.1)"): money advanced to others, repaid by linked incoming rows. Editors manage, members read.
  /** The receivables of the scope with the repayment proposals and totals; `state: 'open'` leaves out the ones fully settled. */
  receivables: (q: ReceivableQuery = {}, signal?: AbortSignal) => request<ReceivableList>('GET', receivablesPath(q), { signal }),
  /** The receivable of an outgoing row (the anchor); 404 when the row has none. */
  receivableOf: (transactionId: number, signal?: AbortSignal) => request<Receivable>('GET', '/api/transactions/' + transactionId + '/receivable', { signal }),
  /** Creates or replaces the receivable of an outgoing booked row on a current account; shares that hold links or a settlement stay. */
  saveReceivable: (transactionId: number, body: ReceivableInput) => request<Receivable>('PUT', '/api/transactions/' + transactionId + '/receivable', { body }),
  /** 409 while repayments are still linked. */
  removeReceivable: (transactionId: number) => request<null>('DELETE', '/api/transactions/' + transactionId + '/receivable'),
  /** Closes the share's remainder without a bank row: `paid` (cash, no expense) or `forgiven` (the payer's own expense on the anchor's date). */
  settleShare: (shareId: number, kind: SettlementKind) => request<Receivable>('PUT', '/api/receivable-shares/' + shareId + '/settlement', { body: { kind } }),
  /** Undoes "paid" or "forgiven": the remainder reopens. */
  unsettleShare: (shareId: number) => request<Receivable>('DELETE', '/api/receivable-shares/' + shareId + '/settlement'),
  /** The 30 newest incoming rows of the anchor's account that can repay this share. */
  repaymentCandidates: (shareId: number, signal?: AbortSignal) => request<{ items: RepaymentCandidate[] }>('GET', '/api/receivable-shares/' + shareId + '/candidates', { signal }),
  /** Allocates cents of one incoming row to shares ("Ja, koppelen" or a manual pick); 409 when those cents are linked already. Answers every receivable touched. */
  linkRepayment: (transactionId: number, links: ReceivableLinkInput[]) => request<{ receivables: Receivable[] }>('POST', '/api/receivable-links', { body: { transactionId, links } }),
  /** Removes one link; the pair is never proposed or linked automatically again. */
  unlinkRepayment: (linkId: number) => request<Receivable>('DELETE', '/api/receivable-links/' + linkId),
  /** "Nee" on a proposal: the pair is not proposed again. */
  rejectProposal: (transactionId: number, shareId: number) => request<null>('POST', '/api/receivable-rejections', { body: { transactionId, shareId } }),
  /** The people of one account (members read); sender IBANs come masked. */
  receivablePeople: (accountId: number, signal?: AbortSignal) => request<{ people: ReceivablePerson[] }>('GET', '/api/accounts/' + accountId + '/receivable-people', { signal }),
  /** The full IBAN of the account (editors only, 403 for a reader, 404 for an unknown account), or `null` when it has none. For the repayment message: not cached, not stored. */
  paymentIban: (accountId: number, signal?: AbortSignal) => request<PaymentIban>('GET', '/api/accounts/' + accountId + '/payment-iban', { signal }),
  addReceivablePerson: (accountId: number, body: ReceivablePersonBody) => request<ReceivablePerson>('POST', '/api/accounts/' + accountId + '/receivable-people', { body }),
  /** Only the fields sent change; `null` clears a phone or e-mail. */
  updateReceivablePerson: (accountId: number, personId: number, patch: Partial<ReceivablePersonBody>) =>
    request<ReceivablePerson>('PATCH', '/api/accounts/' + accountId + '/receivable-people/' + personId, { body: patch }),
  /** 409 while the person still has a share. */
  removeReceivablePerson: (accountId: number, personId: number) => request<null>('DELETE', '/api/accounts/' + accountId + '/receivable-people/' + personId),
  /** "Vergeten": drops a learned sending account of a person. */
  forgetReceivableSender: (accountId: number, personId: number, senderId: number) =>
    request<null>('DELETE', '/api/accounts/' + accountId + '/receivable-people/' + personId + '/senders/' + senderId),
  categories: (signal?: AbortSignal) => request<TreeCategory[]>('GET', '/api/categories', { signal }),
  createCategory: (body: NewCategory) => request<TreeCategory>('POST', '/api/categories', { body }),
  updateCategory: (id: number, patch: CategoryPatch) => request<TreeCategory>('PATCH', '/api/categories/' + id, { body: patch }),
  /** Removes it (a top with its subcategories) for everyone; its transactions go to `moveTo` (same type) or are cleared, its rules, budgets and suggestions are deleted. */
  deleteCategory: (id: number, moveTo: number | 'none') => request<null>('DELETE', '/api/categories/' + id + '?moveTo=' + moveTo),
  /** Merges it into `into` for everyone (0.9.2-7); answers the target with the viewer's own count. */
  mergeCategory: (id: number, into: number) => request<TreeCategory>('POST', '/api/categories/' + id + '/merge', { body: { into } }),
  /** Saves the order of one set of siblings, for everyone (0.9.2-8); answers the whole tree (a stale list is a 400). */
  reorderCategories: (body: CategoryOrder) => request<TreeCategory[]>('PUT', '/api/categories/order', { body }),
  /** The rules the viewer can see, in evaluation order (names the rule behind a category); `applied` adds how often each one applied (0.9.2-8). */
  rules: (signal?: AbortSignal, opts?: { applied?: boolean }) => request<Rule[]>('GET', '/api/rules' + (opts?.applied ? '?applied=1' : ''), { signal }),
  createRule: (body: RuleInput) => request<Rule>('POST', '/api/rules', { body }),
  updateRule: (id: number, patch: RuleInput) => request<Rule>('PATCH', '/api/rules/' + id, { body: patch }),
  deleteRule: (id: number) => request<null>('DELETE', '/api/rules/' + id),
  /** The live preview of a draft; `ruleId` is the rule being edited. Writes nothing. */
  previewRule: (body: RuleInput & { ruleId?: number }, signal?: AbortSignal) => request<RulePreview>('POST', '/api/rules/preview', { body, signal }),
  applyRule: (id: number) => request<RuleApplyResult>('POST', '/api/rules/' + id + '/apply'),
  /** Every rule the viewer can edit, top first; answers the full list of GET /api/rules. */
  reorderRules: (ids: number[]) => request<Rule[]>('PUT', '/api/rules/order', { body: { ids } }),
  suggestions: (signal?: AbortSignal) => request<Suggestion[]>('GET', '/api/suggestions', { signal }),
  /** Categorises the rows that wait; a rule is made only with `createRule` (1.4.1, the box "Ook een regel maken"). */
  confirmSuggestion: (counterpartyKey: string, categoryId: number, createRule = false) =>
    request<SuggestionConfirmed>('POST', '/api/suggestions/confirm', { body: { counterpartyKey, categoryId, createRule } }),
  backfillPreview: (signal?: AbortSignal) => request<BackfillPreview>('GET', '/api/suggestions/backfill', { signal }),
  applyBackfill: (items: { counterpartyKey: string; categoryId: number }[]) => request<BackfillResult>('POST', '/api/suggestions/backfill', { body: { items } }),
  dismissSuggestion: (counterpartyKey: string, categoryId: number) => request<null>('POST', '/api/suggestions/dismiss', { body: { counterpartyKey, categoryId } }),
  /** Whether the home-ai add-on is on and which provider it uses (1.4); `{ enabled: false }` also when it is down. */
  aiStatus: (signal?: AbortSignal) => request<AIStatus>('GET', '/api/ai/status', { signal }),
  /** The alerts for Start; `scope` narrows only the "te categoriseren" count (left out: every account). */
  alerts: (scope?: Scope, signal?: AbortSignal) => request<Alert[]>('GET', '/api/alerts' + (scope && scope !== 'alles' ? '?scope=' + scope : ''), { signal }),
  /** Dismisses the stored notice behind an alert (`noticeId`); it leaves the alerts. */
  readNotice: (id: number) => request<null>('POST', '/api/notices/' + id + '/read'),
  /** Dismisses a category notice (an alert of type `category`, 0.9.2-9); its ids are not those of `readNotice`. */
  readCategoryNotice: (id: number) => request<null>('POST', '/api/category-notices/' + id + '/read'),
  connections: (signal?: AbortSignal) => request<Connection[]>('GET', '/api/connections', { signal }),
  /** Removes the viewer's bank link; `delete` also deletes the accounts only it feeds and only the viewer holds. */
  removeConnection: (id: number, history: 'keep' | 'delete') => request<RemovedLink>('DELETE', '/api/connections/' + id + '?history=' + history),
  /** Starts a sync in the background; `started: false` when one is running already. Poll `syncStatus`. */
  sync: () => request<{ started: boolean; running?: boolean }>('POST', '/api/sync'),
  syncStatus: (signal?: AbortSignal) => request<SyncStatus>('GET', '/api/sync', { signal }),

  // CSV import (multipart): the preview lists the file's account names and category pairs when a mapping is sent,
  // and has counts when an account (or the map of account names) is sent with it.
  previewImport: (file: File, opts: { target?: ImportTarget; mapping?: ImportMapping; settings?: ImportSettings; categories?: CategoryChoice[]; cutoffs?: ImportExtras['cutoffs'] } = {}, signal?: AbortSignal) =>
    request<ImportPreview>('POST', '/api/imports/preview', { form: importForm(file, opts.target, opts.mapping, opts.settings, opts.categories, { cutoffs: opts.cutoffs }), signal }),
  importFile: (file: File, target: ImportTarget, mapping: ImportMapping, signal?: AbortSignal, settings?: ImportSettings, categories?: CategoryChoice[], extras?: ImportExtras) =>
    request<ImportResult>('POST', '/api/imports', { form: importForm(file, target, mapping, settings, categories, extras), signal }),
  /** Batches of the accounts the viewer holds, newest first. */
  imports: (signal?: AbortSignal) => request<ImportBatch[]>('GET', '/api/imports', { signal }),
  /** What undoing the file import of this batch removes: every batch of the run (all accounts), counted. */
  undoPreview: (id: number, signal?: AbortSignal) => request<UndoPreview>('GET', '/api/imports/' + id + '/undo-preview?run=1', { signal }),
  /** Removes the transactions of every batch of the file import this batch belongs to, in one go. */
  undoImport: (id: number) => request<{ batches: number; removed: number }>('POST', '/api/imports/' + id + '/undo?run=1'),

  // Bank link: the viewer's Enable Banking app, the consent at the bank and the way back from it.
  enableBanking: (signal?: AbortSignal) => request<EnableBanking>('GET', '/api/bank/enablebanking', { signal }),
  saveEnableBanking: (applicationId: string, privateKey: string) => request<EnableBanking>('PUT', '/api/bank/enablebanking', { body: { applicationId, privateKey } }),
  /** The bank's consent page; with `connectionId` it re-authorises that connection. */
  startLink: (connectionId?: number) => request<{ url: string }>('POST', '/api/bank/link', { body: connectionId === undefined ? {} : { connectionId } }),
  bankCallback: (code: string, state: string) => request<BankLinkResult>('POST', '/api/bank/callback', { body: { code, state } }),
  /** The viewer's pending offers to join an account that exists already. */
  joinOffers: (signal?: AbortSignal) => request<PendingJoinOffer[]>('GET', '/api/join-offers', { signal }),
  /** Joins the account of the offer (member with edit) and answers it. 404 when the offer is unknown or used. */
  acceptJoinOffer: (id: number) => request<{ account: Account }>('POST', '/api/join-offers/' + id + '/accept'),
  /** "Niet nu": the offer is gone. */
  declineJoinOffer: (id: number) => request<null>('DELETE', '/api/join-offers/' + id),

  // Sign-in (public) and the viewer's devices, profile and, for admins, the users.
  login: (email: string, password: string) => request<LoginChallenge>('POST', '/api/auth/login', { body: { email, password } }),
  verify: (challenge: string, code: string) => request<{ user: User }>('POST', '/api/auth/verify', { body: { challenge, code } }),
  logout: () => request<null>('POST', '/api/auth/logout'),
  token: (token: string, signal?: AbortSignal) => request<TokenInfo>('GET', '/api/auth/token/' + encodeURIComponent(token), { signal }),
  redeem: (body: Redeem) => request<null>('POST', '/api/auth/redeem', { body }),
  devices: (signal?: AbortSignal) => request<Device[]>('GET', '/api/devices', { signal }),
  signOutDevice: (id: number) => request<null>('DELETE', '/api/devices/' + id),
  signOutOthers: () => request<null>('POST', '/api/devices/sign-out-others'),
  updateMe: (name: string) => request<User>('PATCH', '/api/me', { body: { name } }),
  changePassword: (current: string, next: string) => request<null>('PUT', '/api/me/password', { body: { current, new: next } }),
  users: (signal?: AbortSignal) => request<UserList>('GET', '/api/users', { signal }),
  invite: (email: string, role: User['role']) => request<Invitation>('POST', '/api/users/invitations', { body: { email, role } }),
  cancelInvitation: (id: number) => request<null>('DELETE', '/api/users/invitations/' + id),
  sendPasswordReset: (userId: number) => request<null>('POST', '/api/users/' + userId + '/password-reset'),
  /** Admin only: what deleting this user removes, keeps and cuts. Writes nothing. */
  userRemovalPreview: (id: number, signal?: AbortSignal) => request<UserRemovalPreview>('GET', '/api/users/' + id + '/removal-preview', { signal }),
  /** Admin only, never yourself or the last admin. */
  deleteUser: (id: number) => request<null>('DELETE', '/api/users/' + id),
};

/** Full page loads, behind a seam so tests can watch them (jsdom cannot navigate). */
export const browser = {
  /** Load `path` afresh (after signing out nothing of the old session stays in memory), or go to the bank. */
  go: (path: string) => window.location.assign(path),
};

/** Sign this device out (`api.logout()` or deleting the current device), then open Saldo afresh at sign-in. */
export function leave(signOut: Promise<unknown>): Promise<void> {
  return signOut.then(
    () => browser.go('/'),
    (e) => {
      // Already signed out counts as done.
      if (e instanceof ApiError && e.status === 401) browser.go('/');
      else throw e;
    },
  );
}

export type Api = typeof api;

/** The user-facing message of any error. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Er ging iets mis. Probeer het opnieuw.';
}

/** No answer, or none of Saldo's own: what was asked may have been done all the same. A refusal is an answer, also that of the price service. */
export const answerLost = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.code === 'bad_response' || (e.status >= 500 && e.code !== 'unavailable');

export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

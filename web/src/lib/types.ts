// Types of the JSON API (docs/api.md). Money is always an integer number of cents.

export type Scope = 'alles' | 'persoonlijk' | 'gedeeld';
export type Theme = 'system' | 'light' | 'dark';

export interface Health {
  status: string;
  version: string;
  demo: boolean;
}

/** GET /api/push/key: the server's VAPID public key (base64url, uncompressed P-256 point) and whether Web Push can work at all. */
export interface PushKey {
  key: string;
  /** False without an https public URL: a phone cannot subscribe then. True in demo mode. */
  enabled: boolean;
}

/** What PUT /api/push/subscription takes: the endpoint and keys of `PushSubscription.toJSON()`. */
export interface PushSubscriptionBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** How many months the planning warnings look ahead. */
export type Lookahead = 1 | 3 | 6;

export interface NotificationGroup {
  id: string;
  /** Dutch, as shown over the group (the screen sets it in capitals). */
  label: string;
}

/** One notification type with the viewer's choices, defaults merged (GET /api/notifications). */
export interface NotificationType {
  key: string;
  name: string;
  subline: string;
  /** The id of its group in `NotificationSettings.groups`. */
  group: string;
  /** A colour token without `var(--`: `neg`, `warn`, `shared`, `green`. */
  dot: string;
  push: boolean;
  email: boolean;
  /** The e-mail of this type is always sent: the chip is on and cannot be turned off (a new device signed in). */
  emailLocked: boolean;
}

/** GET and PUT /api/notifications: per user, except that push is per device (lib/push.ts). `groups` and `types` come in screen order. */
export interface NotificationSettings {
  channels: { email: boolean; quietHours: boolean };
  lookahead: Lookahead;
  groups: NotificationGroup[];
  types: NotificationType[];
  /** The weekly receivables reminder moment of the viewer (1.1); absent from a server before 1.1. */
  receivableReminder?: ReceivableReminder;
}

/** What PUT /api/notifications takes: only what changed. */
export interface NotificationPatch {
  channels?: { email?: boolean; quietHours?: boolean };
  lookahead?: Lookahead;
  types?: Record<string, { push?: boolean; email?: boolean }>;
  /** Day and time are sent together; `time` must be a quarter hour (the server answers 400 otherwise). */
  receivableReminder?: ReceivableReminder;
}

export interface User {
  id: number;
  name: string;
  email: string;
  role: 'admin' | 'user';
  initial: string;
}

/** The six main tabs. Keep in step with `TabIDs` in server/internal/users/users.go. */
export type TabId = 'start' | 'transacties' | 'overzicht' | 'planning' | 'vorderingen' | 'vermogen';
/** The tabs a user can switch off. Keep in step with `FeatureIDs` in server/internal/users/users.go. */
export type FeatureId = 'overzicht' | 'planning' | 'vorderingen' | 'vermogen';
/** `order` is all six tabs; `disabled` is a subset of the features. */
export interface Tabs {
  order: TabId[];
  disabled: FeatureId[];
}

export interface Preferences {
  scope: Scope;
  theme: Theme;
  /** `null` until the user has chosen. */
  tabs: Tabs | null;
}

export interface Me {
  user: User;
  preferences: Preferences;
  /** The server's date, `YYYY-MM-DD` (in demo mode the demo date). */
  today: string;
}

export type AccountColour = 'green' | 'violet' | 'blue' | 'teal' | 'orange' | 'pink' | 'yellow' | 'gray';
export type AccountState = 'ok' | 'buffer' | 'neg';
export type Permission = 'read' | 'edit';
export type MemberRole = 'manager' | 'member';

export interface Member {
  userId: number;
  name: string;
  initial: string;
  role: MemberRole;
  permission: Permission;
  me: boolean;
  /** When the member joined the account (a date or RFC 3339 timestamp). */
  joinedAt: string;
}

/** What the last successful sync of a bank account got from the bank and kept (GET /api/accounts). */
export interface SyncReport {
  at: string;
  /** The date asked from; `null` = the longest history the bank gives. */
  from: string | null;
  fetched: number;
  added: number;
  /** Newest booking date the bank returned. */
  newest: string | null;
  /** Date of the balance stored. */
  balanceDate: string | null;
  /** Last 4 characters of the bank's id for the account. */
  idTail: string;
}

export interface Account {
  id: number;
  name: string;
  type: 'current' | 'savings' | 'investment';
  source: 'bank' | 'manual';
  kind: 'personal' | 'shared';
  /** Masked: `BE68 •••• •••• 4821`. */
  iban: string | null;
  colour: AccountColour;
  /** Cents; current accounts only (`0` for savings). */
  buffer: number;
  /** Cents; an estimate while `estimate` is set. */
  balance: number;
  balanceDate: string | null;
  /** Current accounts only, else `null`. */
  state: AccountState | null;
  bank: string | null;
  lastSync: string | null;
  /** `unlinked`: the bank link was removed with "keep history"; nothing syncs the account any more. */
  syncStatus: 'ok' | 'stale' | 'failed' | 'unlinked' | null;
  /** Why the last sync of the account failed (a code, never an error text) while `syncStatus` is `failed`, else `null`. */
  syncError?: string | null;
  /** When the bank was last asked for the account, success or not; `null` for manual accounts. */
  lastAttempt?: string | null;
  /** The last successful sync of a bank account; `null` before the first one. */
  syncReport?: SyncReport | null;
  /** The role of the viewer's own bank link on this account; `null` without a link (manual account, member without a link). */
  sourceRole?: 'primary' | 'reserve' | null;
  /** Whose link syncs the account right now; `null` for manual accounts. */
  carriedBy?: { name: string; me: boolean } | null;
  /** True while a reserve link carries the account because the primary is stopped. */
  viaReserve?: boolean;
  permission: Permission;
  role: MemberRole;
  members: Member[];
  /** The manager of an account with more than one member: how many of their own rules no longer apply to it; else 0. */
  convertibleRules: number;
  /** The open invitations of the account for its manager, oldest first; `[]` for everyone else. Always sent; optional here so older fixtures compile. */
  invitations?: AccountInvitation[];
  /** How an investment is kept, per ETF or share or by its total value; `null` for the other types (2.0). */
  tracking: 'positions' | 'total' | null;
  /** While `balance` is the amount typed on `since` plus this many recognised transfers, else `null` (2.0; savings and investments kept by hand). */
  estimate: { since: string; transfers: number } | null;
}

/** An open invitation to an account (0.8-0b), as the manager sees it. */
export interface AccountInvitation {
  id: number;
  userId: number;
  name: string;
  createdAt: string;
}

/** A person the manager can invite (GET /api/accounts/{id}/invitable): display name and initial only. */
export interface InvitableUser {
  id: number;
  name: string;
  initial: string;
  /** `member`: holds the account already; `invited`: an invitation is open (`invitationId`); `free`. */
  state: 'member' | 'invited' | 'free';
  invitationId: number | null;
}

export interface AccountPatch {
  name?: string;
  colour?: AccountColour;
  /** The manager declares the account shared (true) or switches it back (false, only while nobody else is a member or invited). */
  shared?: boolean;
  /** Cents, ≥ 0, a multiple of 100, current accounts only. */
  buffer?: number;
  /** Manual accounts only; `""` removes it. */
  iban?: string;
}

/** POST /api/accounts: a manual account. */
export interface NewAccount {
  name: string;
  type: Account['type'];
  /** An investment needs it, the other types may not have it; `positions` goes without `balance` and `ownIn`. */
  tracking?: 'positions' | 'total';
  colour?: AccountColour;
  /** Cents, current accounts only. */
  buffer?: number;
  /** Only to recognise transfers to this account. */
  iban?: string;
  /** Cents: today's balance. */
  balance?: number;
  /** Cents: what of `balance` you put in yourself; never on a current account, nor without a balance. */
  ownIn?: number;
}

/** A point of GET /api/accounts/{id}/balances. */
export interface BalancePoint {
  date: string;
  /** Cents. */
  balance: number;
  origin: 'bank' | 'manual';
  /** Cents of your own put in since the previous point; `null`: unknown, which counts as own money. */
  ownIn: number | null;
}

export type GrowthPeriod = '6m' | '1y' | 'all';

/** The recognised transfers of one day, net; positive is into the account. */
export interface DayTransfers {
  date: string;
  /** Cents. */
  amount: number;
  count: number;
}

/** Value against own money (2.0, docs/api.md "Savings and investments"); cents. `growth` is over the period, `total` since the beginning. */
interface WealthFigures {
  period: GrowthPeriod;
  /** The first day; `null` while there is nothing. */
  from: string | null;
  value: number;
  own: number;
  growth: number;
  total: number;
  /** A balance has no own money filled in, so what it earned is not in `growth`: a 0 is not known, anything else only partly. */
  unknown: boolean;
  /** The same for `total`. */
  totalUnknown: boolean;
  points: { date: string; value: number; own: number }[];
}

/** GET /api/accounts/{id}/growth. */
export interface Growth extends WealthFigures {
  /** The day the figures are of, on the server; an app left open past midnight has an older one. */
  today: string;
  /** `total` in tenths of a percent; `null` for savings. */
  percentTenths: number | null;
  /** Every recognised transfer, whatever the period. */
  transfers: DayTransfers[];
  pricesFrom: string | null;
}

/** GET /api/wealth. */
export interface Wealth extends WealthFigures {
  investments: { value: number; growth: number; total: number; unknown: boolean; totalUnknown: boolean; percentTenths: number | null };
  savings: { value: number; growth: number; total: number; unknown: boolean; totalUnknown: boolean };
  accounts: { id: number; value: number; total: number; totalUnknown: boolean; percentTenths: number | null }[];
}

/** A purchase or sale as it is typed, whole: a quantity in millionths of a piece, a price in hundredths of a cent, the costs in cents. */
export interface TradeInput {
  kind: 'buy' | 'sell';
  date: string;
  quantity: number;
  price: number;
  costs: number;
}

/** A stored purchase or sale; `amount` (cents) is without the costs. */
export interface Trade extends TradeInput {
  id: number;
  amount: number;
  /** `opening`: a "Beginstand", what was held before the first day Saxo tells about. `difference`: settled by the user. */
  origin: 'typed' | 'saxo' | 'opening' | 'difference';
}

/** One ETF or share of an account over its whole life (docs/api.md "Positions"); sold when `quantity` is 0. */
export interface Position {
  id: number;
  /** With `price` and `priceDate` `null` while no price is linked. */
  isin: string | null;
  name: string;
  exchange: string;
  /** Millionths of a piece. */
  quantity: number;
  /** Hundredths of a cent, the last known one, only to show: `value` is not always `quantity` at this price. */
  price: number | null;
  priceDate: string | null;
  /** The day of its newest closing price. */
  closeDate: string | null;
  /** Cents, as `own` and `growth`. */
  value: number;
  own: number;
  growth: number;
  percentTenths: number | null;
  priced: boolean;
  /** What Saxo counted; `null` for what was typed and after unlinking. Another number than `quantity`, which can be below 0, is a difference. */
  brokerQuantity: number | null;
  /** The first day more was sold than Saldo saw bought, else `null`: from then on its growth stands still and is not fully known. */
  oversold: string | null;
  /** Oldest first. */
  trades: Trade[];
}

/** GET /api/accounts/{id}/positions. */
export interface Positions {
  prices: { configured: boolean; outcome: PriceKey['outcome']; newest: string | null; since: string | null };
  positions: Position[];
}

/** GET /api/prices/key: the state of the viewer's own key, never the key. */
export interface PriceKey {
  configured: boolean;
  /** How the last night went, and which one; `null` before the first one with this key. */
  outcome: 'ok' | 'key' | 'limit' | 'offline' | null;
  day: string | null;
}

/** GET /api/broker/saxo: the viewer's own link with the broker Saxo, never its key, secret or session. */
export interface SaxoLink {
  /** `null` without a key, `new` before the first sign-in with it, `ended` when Saxo asks to sign in again. */
  state: 'new' | 'on' | 'ended' | null;
  /** The account its purchases land on; it stays after unlinking (`linked` in lib/accounts.ts). */
  accountId: number | null;
  sessionUntil: string | null;
  /** The last good fetch; `null` before the first. */
  lastFetch: string | null;
  fetching: boolean;
  fetchError: 'offline' | null;
  /** What Saldo left out, by name. */
  skipped: string[];
  /** `<public_url>/instellingen/saxo/terug`; `null` while no `public_url` is set. */
  redirectUrl: string | null;
}

/** GET /api/prices/lookup: what an ISIN is; `price` in hundredths of a cent. */
export interface PriceLookup {
  isin: string;
  name: string;
  exchange: string;
  price: number;
  date: string;
}

/** Answer of DELETE /api/connections/{id}: account ids. */
export interface RemovedLink {
  deleted: number[];
  kept: number[];
}

/** The palette keys of tokens.css: `c1` … `c16` are the category pastels, `soft` is the income default. */
export type PaletteColour = 'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'c6' | 'c7' | 'c8' | 'c9' | 'c10' | 'c11' | 'c12' | 'c13' | 'c14' | 'c15' | 'c16' | 'soft';

/** A category colour: a palette key or a custom `#rrggbb` (lower case, as the server returns it). */
export type CategoryColour = PaletteColour | `#${string}`;

export interface Category {
  id: number;
  name: string;
  colour: CategoryColour;
}

/** Who set the category: the user, a rule, a learned suggestion or a Bilance import. */
export type CategoryOrigin = 'manual' | 'rule' | 'suggestion' | 'import';

/** One part of a split transaction: signed cents like the transaction itself. */
export interface Split {
  category: Category;
  amount: number;
}

export interface Transaction {
  id: number;
  accountId: number;
  bookingDate: string;
  /** Cents; `< 0` is money going out. */
  amount: number;
  counterparty: string;
  communication: string;
  status: 'pending' | 'booked';
  category: Category | null;
  /** `null` when there is no category, and for a split row. */
  categoryOrigin: CategoryOrigin | null;
  /** The rule that set the category, only when the viewer can see that rule. */
  ruleId: number | null;
  /** Visible to everyone with access to the account. */
  note: string | null;
  /** The parts of a split row (then `category` is `null`), else `null`. */
  splits: Split[] | null;
  /** A transfer between the viewer's own accounts: shown in text colour, not as an expense. */
  transfer: boolean;
  /** Why it is a transfer: to savings, to the shared account, between own accounts; `null` when it is none. */
  transferKind?: TransferKind | null;
  /** The viewer's own "is / is not a transfer" mark; `null` follows the automatic detection. */
  transferOverride?: boolean | null;
  /** An incoming row of a shared account that matches a member's declared sender (phase 0.6-5); `null` when it matches none. */
  contribution?: { name: string; me: boolean; contributorId?: number } | null;
  /** Set on an outgoing row that is the anchor of a receivable (1.1): the figures of that receivable; `null` or absent otherwise. */
  receivable?: TxReceivable | null;
  /** Set on an incoming row linked as a repayment (1.1): how much of it is linked and from whom; `null` or absent otherwise. */
  repayment?: TxRepayment | null;
  /** A till receipt (a PDF, 1.2) is stored for this row. */
  hasReceipt: boolean;
}

export type TransferKind = 'saved' | 'shared' | 'internal';

/** One member in GET /api/accounts/{id}/contributions. `confirmed` is "something was received this month", not "paid their part". */
export interface ContributionMember {
  userId: number;
  name: string;
  me: boolean;
  /** The manager's fixed percentage (0 to 100); `null` while the split is equal (the default). It sets this member's part of `required`. */
  share: number | null;
  /** How many sending accounts the member declared; the IBANs of other members are never shown. */
  senders: number;
  /** Cents received this month from the member's declared senders. */
  received: number;
  confirmed: boolean;
  /** Cents (a whole number of euros) this member has to send in for the month (0.8-4); absent or `null` outside the forecast or without a balance. */
  required?: number | null;
  /** `received` reaches `required`; `null` together with `required`. */
  covered?: boolean | null;
}

/** A sending account the viewer declared as theirs, masked like every IBAN. */
export interface ContributionSender {
  id: number;
  iban: string;
}

/** A contributor without Saldo (0.8.1-7): a name, an IBAN used only to recognise the payment, and a share. Counted like a member. */
export interface Contributor {
  id: number;
  name: string;
  /** The percentage set with `PUT .../contribution-shares` (key `c<id>`); `null` while the split is equal. */
  share: number | null;
  /** The IBAN, masked (`BE68 •••• •••• 1234`); only for the member who added the contributor and for the manager, never in full. */
  iban?: string;
  /** The member the manager offered the link to; only for the manager. */
  linkUserId?: number;
  /** Cents received this month from the contributor's IBAN. */
  received: number;
  confirmed: boolean;
  /** As a member's: absent or `null` outside the forecast or without a balance. */
  required?: number | null;
  covered?: boolean | null;
}

/** The manager asks the viewer whether a contributor's IBAN (masked) is theirs. */
export interface LinkOffer {
  contributorId: number;
  name: string;
  iban: string;
}

/** POST /api/accounts/{id}/contributors: a name and the IBAN typed, or the incoming row the server takes the IBAN from (never both). */
export type ContributorBody = { name: string; iban: string } | { name: string; transactionId: number };

/** PATCH /api/accounts/{id}/contributors/{contributorId}: only what changes; a new IBAN is typed or taken from an incoming row. */
export interface ContributorPatch {
  name?: string;
  iban?: string;
  transactionId?: number;
}

/** The answer of GET /api/accounts/{id}/contributions; a personal account answers `members: []`. */
export interface Contributions {
  /** `YYYY-MM`. */
  month: string;
  members: ContributionMember[];
  mySenders: ContributionSender[];
  /** The contributors without Saldo, after the members (0.8.1-7); left out by the server when there are none, so read it as `?? []`. */
  contributors?: Contributor[];
  /** The manager's offers to link a contributor to the viewer; left out when empty, only ever the viewer's own. */
  linkOffers?: LinkOffer[];
  /** What the account needs this month in cents, rounded up to whole euros (0.8-4); absent or `null` like `required`. */
  need?: number | null;
}

/** POST /api/accounts/{id}/contribution-senders: one of the viewer's own accounts, or an incoming row of the shared account. */
export type ContributionSenderBody = { fromAccountId: number } | { transactionId: number };

/** An item of GET /api/accounts/{id}/transfers: a recognised transfer into the account (`amount` is as booked at the sender, so negative). */
export interface AccountTransfer {
  id: number;
  bookingDate: string;
  amount: number;
  from: { id: number; name: string };
  counterparty: string;
}

/** An item of GET /api/categories: the flat tree with the viewer's own transaction count. */
export interface TreeCategory {
  id: number;
  name: string;
  type: 'expense' | 'income';
  colour: CategoryColour;
  /** One emoji (docs/api.md, "Categories"); `null` shows as the default `🏷️`. */
  icon: string | null;
  parentId: number | null;
  count: number;
  /** "Telt als gespaard" (0.8-0a), the effective value: a subcategory shows its parent's. Only a top expense category stores it. */
  saving: boolean;
  /** Archived (0.9.2-6): still listed, with its flag, so names resolve; the pickers do not offer it (`groupTree` skips it). Absent until the server sends it. */
  archived?: boolean;
}

/** An item of GET /api/rules (docs/api.md, "Rules"). */
export interface Rule {
  id: number;
  /** `null`: a user rule of the viewer. */
  accountId: number | null;
  priority: number;
  counterparty: string | null;
  counterpartyExact: boolean;
  /** Masked like every IBAN. */
  counterpartyIban: string | null;
  communication: string | null;
  communicationRegex: boolean;
  /** Cents, compared with the absolute amount. */
  amountMin: number | null;
  amountMax: number | null;
  categoryId: number;
  permission: Permission;
  /** Only with `GET /api/rules?applied=1` (0.9.2-8): how many of the viewer's own transactions this rule categorised, `0` when none. */
  applied?: number;
}

/** POST /api/categories: a top category (`type`, optional `colour`) or a subcategory (`parentId` only). */
export interface NewCategory {
  name: string;
  type?: TreeCategory['type'];
  colour?: CategoryColour;
  parentId?: number;
  /** One emoji; the server answers 400 for anything else. */
  icon?: string;
  /** `true` on a top expense category only (400 on a subcategory and on an income category). */
  saving?: boolean;
}

/** PATCH /api/categories/{id}: `parentId: null` makes it a top category. */
export interface CategoryPatch {
  name?: string;
  parentId?: number | null;
  type?: TreeCategory['type'];
  colour?: CategoryColour;
  /** One emoji; `null` or `''` clears it (shows as the default `🏷️`). */
  icon?: string | null;
  /** `true` only while it is (or becomes) a top expense category; a move or a type change clears the flag by itself. */
  saving?: boolean;
  /** `true` archives, `false` restores (with `name` to restore under another name); it travels alone otherwise (0.9.2-6, `400` with any other field). */
  archived?: boolean;
}

/** PUT /api/categories/order (0.9.2-8): the live siblings of one set in the new order; `type` goes with `parentId: null` only. */
export interface CategoryOrder {
  parentId: number | null;
  type?: TreeCategory['type'];
  ids: number[];
}

/**
 * Body of POST /api/rules, PATCH /api/rules/{id} and POST /api/rules/preview. On a PATCH a field left out
 * stays and `null` clears a condition; `accountId` never changes.
 */
export interface RuleInput {
  accountId?: number | null;
  priority?: number;
  counterparty?: string | null;
  counterpartyExact?: boolean;
  counterpartyIban?: string | null;
  communication?: string | null;
  communicationRegex?: boolean;
  amountMin?: number | null;
  amountMax?: number | null;
  /** Optional in a preview only. */
  categoryId?: number | null;
}

/** POST /api/rules/preview: what a draft rule would do; writes nothing. */
export interface RulePreview {
  /** Rows that match the conditions, whatever their category. */
  matches: number;
  /** Rows whose category applying the rule would change (0 without a category). */
  changes: number;
  skipped: SkippedCounts;
}

/** POST /api/rules/{id}/apply */
export interface RuleApplyResult {
  updated: number;
  skipped: SkippedCounts;
}

export type SuggestionLevel = 'high' | 'low';

/** An item of GET /api/suggestions: the category the viewer chose most often for a counterparty. */
export interface Suggestion {
  counterpartyKey: string;
  /** The spelling of the newest open row. */
  counterparty: string;
  categoryId: number;
  /** 0–100, smoothed: the winner's rows over all rows plus 2. */
  confidence: number;
  /** `high`: offered as a rule; `low`: only for confirmation. */
  level: SuggestionLevel;
  /** The viewer's categorised rows of this counterparty. */
  seen: number;
  /** Rows of this counterparty that wait for a category. */
  open: number;
  /** home-ai (1.4): `ai` for an add-on answer; absent on older servers. */
  source?: 'frequency' | 'ai';
  /** home-ai: the sign of the rows an `ai` item categorises; absent for `frequency`. */
  direction?: 'in' | 'out';
}

/**
 * GET /api/ai/status (home-ai, 1.4): whether the add-on that suggests categories is on, and what it is. `{ enabled: false }` carries
 * no other field and also stands for an add-on that is absent, down or slow.
 */
export interface AIStatus {
  enabled: boolean;
  /** `gemini`, `openai`, `custom` or `local`; other text is shown as it is. */
  provider?: string;
  model?: string;
  /** Names and communications go to a server outside the home network. */
  leavesNetwork?: boolean;
  /** The add-on can take questions. */
  ready?: boolean;
}

/**
 * GET and POST /api/transactions/{id}/ai (1.4.3): what the add-on said about the row's counterparty and direction. `unasked`: never
 * asked (`askedAt` null). `none`: no category fits, or the one it gave is gone. `answer`: `categoryId` is what it chose, offered as
 * an AI suggestion unless Saldo has a suggestion of its own or the user decided that one before.
 */
export interface AIState {
  state: 'answer' | 'none' | 'unasked';
  askedAt: string | null;
  categoryId: number | null;
}

/** POST /api/suggestions/confirm: the rows categorised, and the rule Saldo made or found (null: nothing to report). */
export interface SuggestionConfirmed {
  updated: number;
  /** `created`: a new rule; else an equal one was reused, or (`conflict`) the viewer's rule for this counterparty has another category and stays as it is. */
  rule: { id: number; created: boolean; conflict: boolean } | null;
}

/** A group of GET /api/suggestions/backfill: what one counterparty's waiting rows would get. Examples hold date and amount only. */
export interface BackfillGroup {
  counterpartyKey: string;
  counterparty: string;
  category: { id: number; name: string; icon: string | null; colour: CategoryColour };
  level: SuggestionLevel;
  confidence: number;
  rows: number;
  examples: { date: string; amount: number }[];
}

/** GET /api/suggestions/backfill. `rows` would be categorised, `left` stay without; one apply takes at most `limit` rows and `groupLimit` groups. */
export interface BackfillPreview {
  groups: BackfillGroup[];
  rows: number;
  left: number;
  limit: number;
  groupLimit: number;
}

/** POST /api/suggestions/backfill: `stale` groups no longer matched what Saldo proposes and were skipped. */
export interface BackfillResult {
  categorised: number;
  groups: number;
  stale: number;
}

/** Rows that match a rule but stay as they are, by reason. */
export interface SkippedCounts {
  manual: number;
  import: number;
  split: number;
  /** Eligible, but a different rule outranks this one. */
  rule: number;
}

/** GET /api/transactions/{id}/similar: what "apply to similar" would do. */
export interface SimilarPreview {
  /** `""` when the row has no counterparty name: nothing to compare. */
  counterparty: string;
  /** `user`: a rule of the viewer; `account`: a rule of the account. */
  scope: 'user' | 'account';
  /** Other stored rows the rule would change. */
  count: number;
  skipped: SkippedCounts;
}

/** POST /api/transactions/{id}/similar */
export interface SimilarResult {
  transaction: Transaction;
  rule: Rule;
  ruleCreated: boolean;
  /** Other rows whose category changed. */
  updated: number;
  skipped: SkippedCounts;
}

/** A part sent to PUT /api/transactions/{id}/split: signed like the transaction. */
export interface SplitPartInput {
  categoryId: number;
  amount: number;
}

// ---------- The till receipt of a transaction (1.2, docs/superpowers/specs/2026-12-10-receipts-learned-list-design.md) ----------

/** Where a line's category came from: the learned list (exact or similar) or the viewer's own choice in this review. */
export type ReceiptSource = 'geleerd' | 'gelijkaardig' | 'zelf';

/** One line read from the PDF, with the discount printed under it. Integer cents: positive spending; a standalone return is a negative line. */
export interface ReceiptItem {
  id: number;
  position: number;
  /** As printed. */
  text: string;
  /** Identical lines merged into this one (a product scanned twice): `cents` and `discountCents` are their totals. */
  quantity: number;
  /** As printed (gross). */
  cents: number;
  /** Zero or negative: the promotion printed under the line, which follows the line's category. */
  discountCents: number;
  /** The promotion's own text ("Okay korting 4678 50%"); empty without one. */
  discountText: string;
  /** `cents + discountCents`, computed by the server: what the groups, the rest and the split count. */
  netCents: number;
  categoryId: number | null;
  /** `null` while the line has no category. */
  source: ReceiptSource | null;
  /** What AI proposed for the line (1.4.4), beside `categoryId` and never in it: it counts once the user chooses it. `null`: nothing, or the category is gone. */
  aiCategoryId: number | null;
  /** AI answered about this line, also "none". */
  aiAsked: boolean;
}

/** GET /api/transactions/{id}/receipt and every change of it. The server computes `groups`, `applyBlocked` and `canApply`; the UI holds no rules. */
export interface ReceiptView {
  transactionId: number;
  fileName: string;
  /** `applied` is read-only. */
  state: 'review' | 'applied';
  merchant: string;
  /** `YYYY-MM-DD`; `null` when the parser found none. */
  date: string | null;
  /** The total printed on the ticket; `null` when the parser found none. */
  totalCents: number | null;
  /** The booked amount, positive. */
  transactionCents: number;
  /** Dutch sentences. */
  warnings: string[];
  items: ReceiptItem[];
  /** `|transaction| - sum(lines)`: above zero it needs a category (`restCategoryId`), below zero a line is too many. */
  restCents: number;
  restCategoryId: number | null;
  /** The preview of the parts: lines plus rest, per category. */
  groups: { categoryId: number; cents: number }[];
  canEdit: boolean;
  canApply: boolean;
  /** A ready Dutch sentence, or `null`. */
  applyBlocked: string | null;
}

/** A booked outgoing row a PDF could belong to (POST /api/receipts/match). `dateFits`: booked 0 to 5 days after the ticket date. */
export interface ReceiptCandidate {
  transactionId: number;
  accountId: number;
  accountName: string;
  bookingDate: string;
  counterparty: string;
  amount: number;
  categoryId: number | null;
  dateFits: boolean;
}

/** What the server read from a PDF it did not store, and the rows it could go with (`[]` without a total). */
export interface ReceiptMatch {
  fileName: string;
  merchant: string;
  date: string | null;
  totalCents: number | null;
  candidates: ReceiptCandidate[];
}

/** PATCH /api/transactions/{id}: at least one field; `note` `null` or `""` clears it. */
export interface TransactionPatch {
  categoryId?: number;
  note?: string | null;
}

export interface TransactionPage {
  items: Transaction[];
  next: string | null;
  /** Rows that match the filters, on all pages. */
  total: number;
}

export interface TransactionQuery {
  account?: number;
  scope?: Scope;
  q?: string;
  uncategorised?: boolean;
  /** One expense row of the report (0.7-2): a top category id (`"2"`), `none`, `toShared` or `toOwn`; `saved` (0.8-0a): every row behind the Gespaard number. Needs a current account. */
  category?: string;
  /** Booking dates `YYYY-MM-DD`, inclusive. */
  from?: string;
  to?: string;
  before?: string;
  limit?: number;
}

// ---------- Reports (docs/api.md, "Reports"; plan 0.7-1) ----------

/**
 * Income, saved and expenses of one month, in cents. Expense keys: a top category id (`"1"`), `none`
 * (uncategorised), `toShared` (Naar gedeelde rekening) or `toOwn` (Naar eigen rekening); only keys that are not 0.
 * An expense key can be negative (refunds above spending); `saved` can be negative (a withdrawal).
 */
export interface ReportFlows {
  income: number;
  saved: number;
  expenses: Record<string, number>;
  /** Only with `detail: true` (0.8.1-1). */
  detail?: ReportDetail;
}

/**
 * The same amounts split by the row's own category, in cents (docs/api.md, "Reports"; entries of 0 are left out).
 * `income` and `saved` are keyed by a category id (a subcategory's, or the top's for what is booked on the top itself),
 * `income` also by `transfer` and `none`, `saved` also by `account-<id>`; `expenses` is `{top key: {own category id: amount}}`
 * for top category keys only, `expenses[k][k]` being the top's own part. Σ `income` = income, Σ `saved` = saved, Σ `expenses[k]` = expenses[k]
 * (a top that nets to 0 is not in `expenses`, though its parts can be here).
 */
export interface ReportDetail {
  income: Record<string, number>;
  saved: Record<string, number>;
  expenses: Record<string, Record<string, number>>;
}

export interface ReportMonth extends ReportFlows {
  /** `YYYY-MM`. */
  month: string;
  /** Per account of the selection, only when it holds more than one account. */
  accounts?: (ReportFlows & { id: number })[];
}

/** GET /api/reports/months. */
export interface ReportMonths {
  /** The selection: current accounts, in GET /api/accounts order. */
  accounts: number[];
  /** `YYYY-MM` of the first booked row in the selection; `null` without history. */
  firstMonth: string | null;
  /** `YYYY-MM-DD` of the first booked row; `null` without history. */
  firstDate: string | null;
  /** Every month from `from` to `to`, zeros included. */
  months: ReportMonth[];
}

export interface ReportQuery {
  scope?: Scope;
  /** One current account of the scope. */
  account?: number;
  /** `YYYY-MM`. */
  from?: string;
  to?: string;
  /** Also the amounts per category and subcategory (`detail=1`, 0.8.1-1). */
  detail?: boolean;
}

/** What a category's amount is read against (GET /api/reports/budgets, 0.8.1-2): its budget, else a full-amount 6-month average. */
export interface ReportReference {
  categoryId: number;
  /** Cents. */
  reference: number;
  source: 'budget' | 'average';
  monthExtra?: number;
  /** Only with `average=1` (0.9.1-4): the category's full-amount 6-month average in cents, 0 without history, also when `source` is `budget`. */
  average?: number;
  /** The history months capped as a spike (0.9.2-3), absent when none: in `average` with `average=1`, whatever `source` is; without it, in `reference`, and only when `source` is `average`. */
  capped?: number;
}

/** The query of GET /api/reports/budgets: the report's, and `average` to also get each category's 6-month average. */
export type ReportBudgetsQuery = Omit<ReportQuery, 'detail'> & { average?: boolean };

/** GET /api/reports/budgets: per month and account of the selection, the references of its top expense categories (`[]` before the account's history). */
export interface ReportBudgets {
  months: { month: string; accounts: { id: number; categories: ReportReference[] }[] }[];
}

/** A step point of the balance line (GET /api/reports/balances): the end-of-day balance of `date` holds until the next point. */
export interface ReportBalancePoint {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Cents. */
  balance: number;
}

/** One account of GET /api/reports/balances (0.8.1-5). */
export interface ReportBalanceAccount {
  id: number;
  /** Cents: the account's buffer today (not historised). */
  buffer: number;
  /** `YYYY-MM-DD` of the account's first booked row; `null` without one (and while `missing`). */
  firstDate: string | null;
  /** No balance snapshot: `points` is empty. */
  missing: boolean;
  /** First: the end of the day before `from` (or of the first booked day when later); then the days with booked rows, up to today or the last selected month's end. */
  points: ReportBalancePoint[];
}

/** GET /api/reports/balances: one balance line per account of the selection, in the report's account order; never a sum. */
export interface ReportBalances {
  accounts: ReportBalanceAccount[];
}

// ---------- The overview receipt (docs/api.md, "Reports"; plan 0.9-3c, server/internal/receipt/receipt.go) ----------
// Mirrors the Go model's JSON: a field with `omitempty` there is optional here (absent, never null); the others are always sent.

/** The change against the previous period: `pct` is the rounded percent (absent for `new`); `kind` is the server's reading of it. */
export interface ReceiptTrend {
  pct?: number;
  kind: 'up' | 'down' | 'flat' | 'new';
}

/** What a month's group is read against (cents): its budget, the 6-month average, or `mixed` (accounts with either). `pct` is absent for a reference of 0. */
export interface ReceiptBudget {
  amount: number;
  kind: 'budget' | 'average' | 'mixed';
  pct?: number;
}

/** One line of the receipt: a top category (its subcategories as `children`) or a pseudo row. `prev`, `trend` and `budget` come on expense groups only. */
export interface ReceiptRow {
  key: string;
  name: string;
  emoji?: string;
  amount: number;
  prev?: number;
  trend?: ReceiptTrend;
  budget?: ReceiptBudget;
  children?: ReceiptRow[];
}

/** Income or saved: a total and its rows. */
export interface ReceiptSection {
  total: number;
  prev?: number;
  trend?: ReceiptTrend;
  rows: ReceiptRow[];
}

/** The expense total and its groups, largest first. */
export interface ReceiptExpenses {
  total: number;
  prev?: number;
  trend?: ReceiptTrend;
  groups: ReceiptRow[];
}

/** The kinds of period a receipt can cover: Overzicht's Maand, Kwartaal, Jaar and Eigen (whole months), and the week. */
export type ReceiptPeriod = 'week' | 'maand' | 'kwartaal' | 'jaar' | 'eigen';

/** GET /api/reports/receipt: what went out in one week, month, quarter, year or custom range of months. Money in cents; numbers and words only, no colour and no verdict. */
export interface Receipt {
  period: ReceiptPeriod;
  /** `YYYY-MM-DD`, the Monday, the 1st of the month, the quarter or the year, and the last day (normalised for a custom range). */
  from: string;
  to: string;
  /** "Week 47 · 16–22 nov 2026", "Oktober 2026", "3e kwartaal 2026 · jul–sep", "Jaar 2026", "Mei – oktober 2026". */
  label: string;
  scope: Scope;
  account?: number;
  /** "Alle rekeningen samen · ter info". */
  scopeLabel: string;
  running: boolean;
  /** `YYYY-MM-DD` when the history starts inside this period (the first, partly covered one); `null` otherwise. */
  partialFrom: string | null;
  /** RFC 3339: when the receipt was computed. */
  stand: string;
  income: ReceiptSection;
  expenses: ReceiptExpenses;
  saved: ReceiptSection;
  /** income − expenses − saved, and the previous period's (absent without a comparison). */
  result: { total: number; prev?: number };
  /** Dutch lines: "Loopt nog, tot …", "Niet volledig: …", "Je geschiedenis begint op …". */
  notes: string[];
  /** Nothing booked in the period (also a period before the history). */
  empty: boolean;
}

export interface ReceiptQuery {
  periode: ReceiptPeriod;
  /** Any `YYYY-MM-DD` inside the period (the first month of a custom range). */
  van: string;
  /** Only for `eigen`: any date inside the last month of the range. */
  tot?: string;
  scope: Scope;
  account?: number;
}

export interface Alert {
  kind: 'neg' | 'warn' | 'ok';
  type: 'consent' | 'sync' | 'categorise' | 'planning' | 'member' | 'rules' | 'invite' | 'category';
  title: string;
  note: string;
  href: string;
  /** Only the alerts about one account (types sync, member and rules); it shows only when that account is in the scope. */
  accountId?: number;
  /** A stored notice (types member and rules): the viewer can dismiss it with `POST /api/notices/{id}/read`; for type category (0.9.2-9, a merged or deleted category) with `POST /api/category-notices/{id}/read`. */
  noticeId?: number;
  /** Type invite (0.8-0b): the invitation to accept (`POST /api/invitations/{id}/accept`) or decline (`DELETE`); there is no `accountId` before accepting. */
  invitationId?: number;
}

export interface Connection {
  id: number;
  bank: string;
  since: string | null;
  validUntil: string | null;
  daysLeft: number | null;
  lastSync: string | null;
  /** `stale`: no successful sync for 36 hours; `expired`: the consent lapsed; `pending`: linking not finished. */
  status: 'ok' | 'stale' | 'failed' | 'expired' | 'pending';
  accounts: number[];
}

/** GET /api/sync: the viewer's background sync and the state of their connections. */
export interface SyncStatus {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  connections: { id: number; status: Connection['status']; lastSync: string | null; error: string | null }[];
}

// ---------- Bank link (docs/api.md, "Bank link") ----------

/** GET /api/bank/enablebanking: never the key itself. */
export interface EnableBanking {
  configured: boolean;
  /** `null` until a key is stored. */
  applicationId: string | null;
  /** `<public_url>/bankkoppelingen/terug`; `null` while no `public_url` is set. */
  redirectUrl: string | null;
}

/** An account the bank returned that was not linked, for a reason other than a joinable IBAN (that is an offer). */
export interface SkippedAccount {
  /** Masked. */
  iban: string;
  reason: string;
}

/** An account this connection fed before that the new consent no longer lists (unticked at the bank). */
export interface MissingAccount {
  /** Masked. */
  iban: string;
  name: string;
}

/** An account that exists already at someone else: linking it offers to join it. Nothing but the masked IBAN is known before. */
export interface JoinOffer {
  id: number;
  /** Masked. */
  iban: string;
  bank: string;
}

/** GET /api/join-offers: the viewer's pending offers. */
export interface PendingJoinOffer extends JoinOffer {
  createdAt: string;
}

/** Answer of POST /api/bank/callback. */
export interface BankLinkResult {
  connection: Connection;
  accounts: Account[];
  skipped: SkippedAccount[];
  offers: JoinOffer[];
  /** Always sent; optional here so older fixtures compile. */
  missing?: MissingAccount[];
  /** Accounts the viewer joined at once because they were invited (0.8-0b); they are in `accounts` too. Always sent; optional here so older fixtures compile. */
  joined?: { id: number; name: string }[];
}

// ---------- Sign-in, devices and users (docs/api.md, "Sign-in") ----------

/** Answer of POST /api/auth/login: always 200, `email` is the typed address, masked. */
export interface LoginChallenge {
  challenge: string;
  email: string;
}

export type TokenKind = 'setup' | 'invitation' | 'password_reset';

/** A live link from GET /api/auth/token/{token}. */
export interface TokenInfo {
  kind: TokenKind;
  email: string | null;
  name: string | null;
}

export interface Redeem {
  token: string;
  password: string;
  name?: string;
  email?: string;
}

export interface Device {
  id: number;
  /** From the User-Agent, for example "Safari op iPhone". */
  name: string;
  createdAt: string;
  lastUsedAt: string;
  /** The device of this request. */
  current: boolean;
}

export interface Invitation {
  id: number;
  email: string;
  role: User['role'];
  expiresAt: string;
}

export interface UserList {
  users: User[];
  invitations: Invitation[];
}

/** Answer of POST /api/accounts/{id}/leave: who became manager when the manager left, else `null`. */
export interface LeaveResult {
  handedOverTo: { userId: number; name: string } | null;
}

/** GET /api/users/{id}/removal-preview: counts only, never names (an admin does not see another user's accounts). */
export interface UserRemovalPreview {
  /** Accounts only they hold: deleted with their history. */
  deletedAccounts: number;
  /** Shared accounts that stay for the other members. */
  leftAccounts: number;
  /** Bank links that are cut. */
  connections: number;
}

// ---- Receivables (1.1, "Vorderingen"): money advanced to other people, repaid by linked incoming rows. ----
// Shapes of docs/api.md "Receivables (1.1)"; all amounts are positive integer cents. The bank rows keep their
// own amounts: every figure here is derived by the server.

/** How the shares of a receivable were divided: equally (the server recomputes them) or by hand. */
export type ReceivableMode = 'equal' | 'custom';

/** `open` while money is outstanding; else how the share was closed: repaid by links, `paid` in cash, or `forgiven`. */
export type ShareState = 'open' | 'repaid' | 'paid' | 'forgiven';

/** What "Markeer als betaald" (`paid`) or "Kwijtschelden" (`forgiven`) does to a share's remainder. */
export type SettlementKind = 'paid' | 'forgiven';

/** Why a proposal was made, best first: the sender is learned, a combined amount, an equal amount, or a name match. */
export type ProposalEvidence = 'sender' | 'combined' | 'amount' | 'name';

export interface ReceivablePersonRef {
  id: number;
  name: string;
}

/** An incoming booked row whose cents repay a share; `auto` was linked by Saldo, `manual` by a person. */
export interface ReceivableLink {
  id: number;
  transactionId: number;
  bookingDate: string;
  counterparty: string;
  amount: number;
  source: 'auto' | 'manual';
}

/** How a share's remainder was closed without a bank row (`PUT /api/receivable-shares/{id}/settlement`). */
export interface ReceivableSettlement {
  kind: SettlementKind;
  /** The cents closed: the share's `outstanding` at that moment. */
  amount: number;
  createdAt: string;
}

/** What one person owes on one receivable: `outstanding = amount - linked - paid - forgiven`. */
export interface ReceivableShare {
  id: number;
  person: ReceivablePersonRef;
  amount: number;
  linked: number;
  paid: number;
  forgiven: number;
  outstanding: number;
  state: ShareState;
  /** Set when the remainder was closed as `paid` (cash) or `forgiven`; `null` otherwise. */
  settlement?: ReceivableSettlement | null;
  links: ReceivableLink[];
}

/**
 * One advance: the outgoing booked row (the anchor, `amount` as booked, so presumably negative like the row; helpers use its absolute value) and the shares owed on it.
 * `ownShare` is what the payer keeps and `ownExpense = ownShare + forgiven` is what counts as the payer's expense.
 */
export interface Receivable {
  id: number;
  transactionId: number;
  accountId: number;
  bookingDate: string;
  counterparty: string;
  amount: number;
  mode: ReceivableMode;
  payerIncluded: boolean;
  owed: number;
  ownShare: number;
  ownExpense: number;
  linked: number;
  paid: number;
  forgiven: number;
  outstanding: number;
  /** The viewer edits the anchor's account. Members who only read see everything without the actions. */
  canEdit: boolean;
  shares: ReceivableShare[];
}

/** One link to make: `amount` cents of the incoming row go to the share. */
export interface ReceivableLinkInput {
  shareId: number;
  amount: number;
}

/** A suggested repayment (derived on read, never stored): the incoming row, who it probably repays and what stays income (`rest`). */
export interface RepaymentProposal {
  transactionId: number;
  accountId: number;
  bookingDate: string;
  counterparty: string;
  amount: number;
  /** Cents of the incoming row that are not linked yet. */
  remaining: number;
  evidence: ProposalEvidence;
  links: { shareId: number; receivableId: number; person: ReceivablePersonRef; amount: number }[];
  rest: number;
}

/** An incoming row that can still be linked to a share (GET /api/receivable-shares/{id}/candidates). */
export interface RepaymentCandidate {
  transactionId: number;
  accountId: number;
  bookingDate: string;
  counterparty: string;
  amount: number;
  remaining: number;
}

/** Sums over the answered receivables of GET /api/receivables. */
export interface ReceivableTotals {
  outstanding: number;
  owed: number;
  linked: number;
  paid: number;
  forgiven: number;
}

/** GET /api/receivables. */
export interface ReceivableList {
  receivables: Receivable[];
  proposals: RepaymentProposal[];
  totals: ReceivableTotals;
}

/** Query of GET /api/receivables; `state` is `open` (only receivables with money outstanding) or `all`. */
export interface ReceivableQuery {
  scope?: Scope;
  account?: number;
  state?: 'open' | 'all';
}

/** A learned sending account of a person, masked (`BE•• •••• •••• 1234`): the full IBAN is never returned. */
export interface ReceivableSender {
  id: number;
  iban: string;
}

/** A person who owes money, per account (no global address book); phone and e-mail are optional. `shares` counts their shares. */
export interface ReceivablePerson {
  id: number;
  /** The account the person belongs to (people are per account). */
  accountId?: number;
  name: string;
  phone: string | null;
  email: string | null;
  shares: number;
  senders: ReceivableSender[];
}

/**
 * The account number an account's repayments should go to (GET /api/accounts/{id}/payment-iban, editors only): the full IBAN as the server
 * formats it (groups of four), or `null` when the account has none. Read for the repayment message only: never cached or stored here.
 */
export interface PaymentIban {
  iban: string | null;
}

/** Body of POST (and, partial with `null` to clear, PATCH) of a person. */
export interface ReceivablePersonBody {
  name: string;
  phone?: string | null;
  email?: string | null;
}

/** One share to save: the person's id and cents. */
export interface ReceivableShareInput {
  personId: number;
  amount: number;
}

/** Body of PUT /api/transactions/{id}/receivable. Shares are in list order; for `equal` the server refuses a division that differs from `equalShares`. */
export interface ReceivableInput {
  mode: ReceivableMode;
  payerIncluded: boolean;
  shares: ReceivableShareInput[];
}

/** `Transaction.receivable`, on the anchor row. */
export interface TxReceivable {
  owed: number;
  ownExpense: number;
  outstanding: number;
}

/** `Transaction.repayment`, on a linked incoming row. */
export interface TxRepayment {
  linked: number;
  /** First names or names of the people repaid, never IBANs. */
  people: string[];
}

/** When the weekly receivables reminder comes: ISO weekday 1 (maandag) to 7 (zondag) and a quarter-hour `HH:MM`. */
export interface ReceivableReminder {
  day: number;
  time: string;
}

export interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

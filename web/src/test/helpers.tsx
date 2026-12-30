// Test fixtures from the demo story (analysis 12) and helpers to render the app with a stubbed API.
import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { AppRoutes, Root } from '../App';
import { AppProvider } from '../app/AppContext';
import { DEFAULT_TABS } from '../app/nav';
import { api } from '../lib/api';
import type { ImportBatch, ImportCounts, ImportPreview, ImportResult, RowError } from '../lib/imports';
import type { Planning, PlannedItem } from '../lib/planning';
import type { RecurringItem, RecurringSuggestion } from '../lib/planningItems';
import type {
  AIState,
  AIStatus,
  Account,
  AccountTransfer,
  Alert,
  BalancePoint,
  Connection,
  Contributions,
  Device,
  EnableBanking,
  Growth,
  GrowthPeriod,
  InvitableUser,
  JoinOffer,
  Me,
  PendingJoinOffer,
  Permission,
  Position,
  Positions,
  PriceKey,
  PriceLookup,
  ReceiptItem,
  ReceiptView,
  Receivable,
  ReceivableList,
  ReceivableQuery,
  RepaymentProposal,
  ReportBalances,
  ReportBudgets,
  ReportMonths,
  ReportQuery,
  Rule,
  RulePreview,
  SaxoLink,
  Scope,
  SimilarPreview,
  SimilarResult,
  Suggestion,
  Transaction,
  TransactionPage,
  TransactionQuery,
  TreeCategory,
  UserList,
  UserRemovalPreview,
  Wealth,
} from '../lib/types';

export const ME: Me = {
  user: { id: 1, name: 'Bert', email: 'bert@jouw-domein.be', role: 'admin', initial: 'B' },
  preferences: { scope: 'alles', theme: 'system', tabs: DEFAULT_TABS },
  today: '2026-11-18',
};

const base: Omit<Account, 'id' | 'name' | 'type' | 'iban' | 'colour' | 'buffer' | 'balance' | 'state'> = {
  source: 'bank',
  kind: 'personal',
  balanceDate: '2026-11-18',
  bank: 'Argenta',
  lastSync: '2026-11-18T04:02:00+01:00',
  syncStatus: 'ok',
  permission: 'edit',
  role: 'manager',
  members: [],
  convertibleRules: 0,
  sourceRole: 'primary',
  carriedBy: { name: 'Bert', me: true },
  viaReserve: false,
  tracking: null,
  estimate: null,
};

export const ZICHT: Account = { ...base, id: 1, name: 'Zichtrekening', type: 'current', iban: 'BE68 •••• •••• 4821', colour: 'green', buffer: 90000, balance: 196882, state: 'ok' };
/** Typed € 12.500,00 on 2 October, with two transfers of € 200,00 recognised since. */
export const SPAAR: Account = {
  ...base,
  id: 2,
  name: 'Spaarrekening',
  type: 'savings',
  source: 'manual',
  iban: 'BE41 •••• •••• 1196',
  colour: 'orange',
  buffer: 0,
  balance: 1290000,
  balanceDate: '2026-10-02',
  estimate: { since: '2026-10-02', transfers: 2 },
  state: null,
  bank: null,
  lastSync: null,
  syncStatus: null,
  sourceRole: null,
  carriedBy: null,
};
export const GEDEELD: Account = {
  ...base,
  id: 4,
  name: 'Gedeelde rekening',
  type: 'current',
  kind: 'shared',
  iban: 'BE12 •••• •••• 7730',
  colour: 'violet',
  buffer: 60000,
  balance: 94608,
  state: 'ok',
  members: [
    { userId: 1, name: 'Bert', initial: 'B', role: 'manager', permission: 'edit', me: true, joinedAt: '2026-06-03T20:14:00+02:00' },
    { userId: 2, name: 'Partner', initial: 'P', role: 'member', permission: 'edit', me: false, joinedAt: '2026-11-18T08:30:00+01:00' },
  ],
};
export const ACCOUNTS = [ZICHT, SPAAR, GEDEELD];
/** The shared account as a plain member sees it: Partner is the manager, the viewer (Bert) holds it with `permission`. */
export const asMember = (permission: Permission): Account => ({
  ...GEDEELD,
  role: 'member',
  permission,
  sourceRole: null,
  carriedBy: { name: 'Partner', me: false },
  members: [
    { userId: 2, name: 'Partner', initial: 'P', role: 'manager', permission: 'edit', me: false, joinedAt: '2026-06-03T20:14:00+02:00' },
    { userId: 1, name: 'Bert', initial: 'B', role: 'member', permission, me: true, joinedAt: '2026-11-18T08:30:00+01:00' },
  ],
});

const tx = (id: number, bookingDate: string, accountId: number, amount: number, counterparty: string, extra: Partial<Transaction> = {}): Transaction => ({
  id,
  accountId,
  bookingDate,
  amount,
  counterparty,
  communication: 'Bancontact',
  status: 'booked',
  category: null,
  categoryOrigin: null,
  ruleId: null,
  note: null,
  splits: null,
  transfer: false,
  transferKind: null,
  transferOverride: null,
  hasReceipt: false,
  ...extra,
});

export const TRANSACTIONS: Transaction[] = [
  tx(116, '2026-11-18', 1, -2499, 'Bol.com', { status: 'pending', communication: 'Bestelling 4471-2210' }),
  tx(115, '2026-11-18', 4, -8642, 'Colruyt Laagste Prijzen', { category: { id: 2, name: 'Boodschappen', colour: 'c2' }, categoryOrigin: 'rule', ruleId: 3 }),
  tx(114, '2026-11-17', 1, -6210, 'TotalEnergies', { category: { id: 4, name: 'Vervoer', colour: 'c4' }, categoryOrigin: 'manual' }),
  tx(112, '2026-11-17', 1, -840, 'Bakkerij De Graankorrel'),
  tx(111, '2026-11-16', 1, -20000, 'Naar spaarrekening', { transfer: true, transferKind: 'saved', category: { id: 9, name: 'Gespaard', colour: 'soft' }, categoryOrigin: 'manual' }),
  tx(110, '2026-11-16', 1, 1850, 'CM Ziekenfonds', { category: { id: 8, name: 'Terugbetaling', colour: 'soft' }, categoryOrigin: 'manual' }),
];

// Invented category tree (GET /api/categories): server order, subcategories after their top.
const cat = (id: number, name: string, colour: TreeCategory['colour'], parentId: number | null = null, type: TreeCategory['type'] = 'expense', icon: string | null = null): TreeCategory => ({
  id,
  name,
  type,
  colour,
  icon,
  parentId,
  count: 0,
  saving: false,
});
export const CATEGORIES: TreeCategory[] = [
  cat(1, 'Wonen', 'c1', null, 'expense', '🏠'),
  cat(10, 'Energie', 'c1', 1, 'expense', '⚡'),
  cat(2, 'Boodschappen', 'c2'),
  cat(3, 'Vrije tijd', 'c3'),
  cat(4, 'Vervoer', 'c4'),
  cat(5, 'Abonnementen', 'c5'),
  cat(6, 'Overig', 'c6'),
  cat(7, 'Loon', 'soft', null, 'income'),
  cat(8, 'Terugbetaling', 'soft', null, 'income'),
  cat(9, 'Gespaard', 'soft', null, 'income'),
];
/** The review of an invented till receipt on the `Bakkerij De Graankorrel` row (112, € 10,00): two lines known, a line with a discount, a return, and € 3,47 of rest. */
export const RECEIPT_VIEW: ReceiptView = {
  transactionId: 112,
  fileName: 'appel.pdf',
  state: 'review',
  merchant: 'Winkel De Appel',
  date: '2026-11-17',
  totalCents: 653,
  transactionCents: 1000,
  warnings: ['De bedragen van de regels tellen niet op tot het totaal.'],
  items: [
    { id: 1, position: 1, text: 'MELK HALFVOL 1L', quantity: 1, cents: 129, discountCents: 0, discountText: '', netCents: 129, categoryId: 2, source: 'geleerd', aiCategoryId: null, aiAsked: false },
    { id: 2, position: 2, text: 'BRUIN BROOD 800G', quantity: 1, cents: 289, discountCents: 0, discountText: '', netCents: 289, categoryId: 2, source: 'gelijkaardig', aiCategoryId: null, aiAsked: false },
    { id: 3, position: 3, text: 'BACON 125G', quantity: 1, cents: 570, discountCents: -285, discountText: 'Appel korting 4678 50%', netCents: 285, categoryId: null, source: null, aiCategoryId: null, aiAsked: false },
    { id: 4, position: 4, text: 'LEEGGOED RETOUR', quantity: 1, cents: -50, discountCents: 0, discountText: '', netCents: -50, categoryId: null, source: null, aiCategoryId: null, aiAsked: false },
  ],
  restCents: 347,
  restCategoryId: null,
  groups: [{ categoryId: 2, cents: 418 }],
  canEdit: true,
  canApply: false,
  applyBlocked: 'Kies nog een categorie voor 2 regels.',
};
export const RULES: Rule[] = [
  {
    id: 3,
    accountId: 4,
    priority: 0,
    counterparty: 'Colruyt',
    counterpartyExact: false,
    counterpartyIban: null,
    communication: null,
    communicationRegex: false,
    amountMin: null,
    amountMax: null,
    categoryId: 2,
    permission: 'edit',
  },
];
const NO_SKIPS = { manual: 0, import: 0, split: 0, rule: 0 };

export const CONSENT_ALERT: Alert = { kind: 'warn', type: 'consent', title: 'Toestemming verloopt over 12 dagen', note: 'Argenta · opnieuw autoriseren', href: '/bankkoppelingen' };
export const CATEGORISE_ALERT: Alert = { kind: 'ok', type: 'categorise', title: '2 transacties te categoriseren', note: '', href: '/transacties?filter=niet-gecategoriseerd' };

/** Linking an IBAN that exists at someone else (here: the shared account of Partner) offers to join it. */
export const OFFER: JoinOffer = { id: 12, iban: 'BE12 •••• •••• 7730', bank: 'Argenta' };
/** What Bert sees of the notice when Partner joins: dismissable through its `noticeId`. */
export const MEMBER_ALERT: Alert = {
  kind: 'ok',
  type: 'member',
  title: 'Partner sluit aan bij Gedeelde rekening',
  note: 'Partner kan de rekening nu zien en bewerken.',
  href: '/rekeningen/4',
  accountId: 4,
  noticeId: 7,
};
export const RULES_ALERT: Alert = {
  kind: 'warn',
  type: 'rules',
  title: 'Je regels voor Gedeelde rekening gelden niet meer',
  note: 'Zet ze om naar regels van de rekening.',
  href: '/rekeningen/4',
  accountId: 4,
  noticeId: 8,
};
/** 0.9.2-9: Partner merged a category; its noticeId is a category notice's and equals MEMBER_ALERT's on purpose (other table). */
export const CATEGORY_ALERT: Alert = {
  kind: 'ok',
  type: 'category',
  title: 'Partner heeft Poes samengevoegd met Huisdieren',
  note: 'Wat bij Poes stond, staat nu bij Huisdieren',
  href: '/categorieen',
  noticeId: 7,
};

/** 0.8-0b: what Bert (manager) sees of the people he can invite to his account, and what the invitee (Partner) gets as alert and account. */
export const INVITABLE: InvitableUser[] = [
  { id: 3, name: 'Derde', initial: 'D', state: 'free', invitationId: null },
  { id: 2, name: 'Partner', initial: 'P', state: 'invited', invitationId: 7 },
  { id: 5, name: 'Sam', initial: 'S', state: 'member', invitationId: null },
];
export const INVITE_ALERT: Alert = {
  kind: 'ok',
  type: 'invite',
  title: 'Bert nodigt je uit voor Vakantiepot',
  note: 'Voeg de rekening toe om ze samen te volgen',
  href: '/rekeningen?uitnodiging=7',
  invitationId: 7,
};

/** GET /api/accounts/4/contributions in November: both members have a sender and both amounts came in. Bert declared one sender. */
export const CONTRIBUTIONS: Contributions = {
  month: '2026-11',
  members: [
    { userId: 1, name: 'Bert', me: true, share: null, senders: 1, received: 45000, confirmed: true },
    { userId: 2, name: 'Partner', me: false, share: null, senders: 1, received: 45000, confirmed: true },
  ],
  mySenders: [{ id: 3, iban: 'BE68 •••• •••• 4821' }],
};

export const CONNECTIONS: Connection[] = [
  { id: 1, bank: 'Argenta', since: '2026-06-03', validUntil: '2026-11-30', daysLeft: 12, lastSync: '2026-11-18T04:02:00+01:00', status: 'ok', accounts: [1, 4] },
];

// Real shapes of what the server sends before anything is known (docs/api.md): nulls, not values.
/** Credentials stored, consent not given: no dates, no accounts. */
export const PENDING: Connection = { id: 3, bank: 'Argenta', since: null, validUntil: null, daysLeft: null, lastSync: null, status: 'pending', accounts: [] };
/** A manual account without a balance yet. */
export const NEW_MANUAL: Account = { ...SPAAR, id: 7, name: 'Vakantiepot', iban: null, balance: 0, balanceDate: null, estimate: null };
/** An investment kept by its total value: € 1.200,00 typed on 2 October. */
export const FONDS: Account = { ...SPAAR, id: 6, name: 'Pensioenfonds', type: 'investment', tracking: 'total', colour: 'blue', iban: null, balance: 120000, estimate: null };
/** An investment kept per ETF or share, with 12,5 pieces of one ETF and one that was sold; all invented. */
export const ETFS: Account = { ...FONDS, id: 8, name: 'Effectenrekening', tracking: 'positions', balance: 148000, balanceDate: '2026-11-17' };
const holding = { exchange: 'Euronext Amsterdam', price: 1184000, priceDate: '2026-11-17', closeDate: '2026-11-17', priced: true, brokerQuantity: null, oversold: null };
export const POSITION: Position = {
  ...holding,
  id: 1,
  isin: 'XS0000000009',
  name: 'Fonds Wereld',
  quantity: 12500000,
  value: 148000,
  own: 125295,
  growth: 22705,
  percentTenths: 181,
  trades: [{ id: 11, kind: 'buy', date: '2026-02-02', quantity: 12500000, price: 1000000, amount: 125000, costs: 295, origin: 'typed' }],
};
export const SOLD: Position = {
  ...holding,
  id: 2,
  isin: 'XS0000000017',
  name: 'Fonds Verkocht',
  quantity: 0,
  value: 0,
  own: -2000,
  growth: 2000,
  percentTenths: 200,
  trades: [
    { id: 12, kind: 'buy', date: '2026-03-02', quantity: 1000000, price: 1000000, amount: 10000, costs: 0, origin: 'typed' },
    { id: 13, kind: 'sell', date: '2026-06-02', quantity: 1000000, price: 1200000, amount: 12000, costs: 0, origin: 'typed' },
  ],
};
/** GET /api/accounts/8/positions: both of them, with a key and last night's prices. */
export const HOLDINGS: Positions = { prices: { configured: true, outcome: 'ok', newest: '2026-11-17', since: '2025-11-17' }, positions: [POSITION, SOLD] };
/** GET /api/prices/lookup. */
export const LOOKUP: PriceLookup = { isin: 'IE00B4L5Y983', name: 'iShares Core MSCI World', exchange: 'Euronext Amsterdam', price: 1184000, date: '2026-11-17' };
/** GET /api/prices/key without a key, and with one whose last night went well. */
export const NO_PRICE_KEY: PriceKey = { configured: false, outcome: null, day: null };
export const PRICE_KEY: PriceKey = { configured: true, outcome: 'ok', day: '2026-12-24' };
/** GET /api/broker/saxo without a link, and with one that is signed in and feeds `ETFS`. */
export const NO_SAXO: SaxoLink = {
  state: null,
  accountId: null,
  sessionUntil: null,
  lastFetch: null,
  fetching: false,
  fetchError: null,
  skipped: [],
  redirectUrl: 'https://saldo.example.com/instellingen/saxo/terug',
};
export const SAXO: SaxoLink = { ...NO_SAXO, state: 'on', accountId: ETFS.id, sessionUntil: '2026-11-18T21:00:00+01:00', lastFetch: '2026-11-18T04:05:00+01:00' };
/** A bank account whose link was removed with "keep history". */
export const UNLINKED: Account = { ...ZICHT, syncStatus: 'unlinked', lastSync: null, balanceDate: '2026-11-17', sourceRole: null, carriedBy: null };

export const BALANCES: Record<number, BalancePoint[]> = {
  1: [
    { date: '2026-11-16', balance: 210000, origin: 'bank', ownIn: null },
    { date: '2026-11-17', balance: 85000, origin: 'bank', ownIn: null },
    { date: '2026-11-18', balance: 196882, origin: 'bank', ownIn: null },
  ],
  2: [
    { date: '2026-09-02', balance: 1230000, origin: 'manual', ownIn: null },
    { date: '2026-10-02', balance: 1250000, origin: 'manual', ownIn: null },
  ],
};

/** GET /api/accounts/2/growth: both balances were typed before 2.0, so all of it is own money. */
export const GROWTH: Growth = {
  period: '1y',
  from: '2026-09-02',
  value: 1290000,
  own: 1290000,
  growth: 0,
  total: 0,
  unknown: true,
  totalUnknown: true,
  today: '2026-11-18',
  points: [
    { date: '2026-09-02', value: 1230000, own: 1230000 },
    { date: '2026-10-07', value: 1270000, own: 1270000 },
    { date: '2026-11-18', value: 1290000, own: 1290000 },
  ],
  percentTenths: null,
  transfers: [
    { date: '2026-10-05', amount: 20000, count: 1 },
    { date: '2026-11-05', amount: 20000, count: 1 },
  ],
  pricesFrom: null,
};
/** The same for an account without a balance. */
export const NO_GROWTH: Growth = { ...GROWTH, from: null, value: 0, own: 0, unknown: false, totalUnknown: false, points: [], transfers: [] };
/** GET /api/wealth without a savings or investment account in the scope. */
export const NO_WEALTH: Wealth = {
  period: '1y',
  from: null,
  value: 0,
  own: 0,
  growth: 0,
  total: 0,
  unknown: false,
  totalUnknown: false,
  points: [],
  investments: { value: 0, growth: 0, total: 0, unknown: false, totalUnknown: false, percentTenths: null },
  savings: { value: 0, growth: 0, total: 0, unknown: false, totalUnknown: false },
  accounts: [],
};

/**
 * GET /api/reports/balances (0.8.1-5) for Eigen oktober – november 2026, today 18 Nov: the Zichtrekening (buffer € 900) and the Gedeelde rekening (buffer € 600).
 * The November points are the plan's goldens (Zichtrekening −€ 431,45 on 1 Nov, last value € 1.968,82; Gedeelde rekening last value € 946,08, held through today);
 * the October ones are invented (end of October € 1.023,55, the Zichtrekening € 640 low on 8 Oct, four days under the buffer).
 */
export const BALANCE_LINES: ReportBalances = {
  accounts: [
    {
      id: 1,
      buffer: 90000,
      firstDate: '2025-11-03',
      missing: false,
      points: [
        { date: '2026-09-30', balance: 215000 },
        { date: '2026-10-02', balance: 187000 },
        { date: '2026-10-08', balance: 64000 },
        { date: '2026-10-12', balance: 240000 },
        { date: '2026-10-28', balance: 102355 },
        { date: '2026-11-01', balance: -43145 },
        { date: '2026-11-02', balance: 241855 },
        { date: '2026-11-08', balance: 236615 },
        { date: '2026-11-12', balance: 235216 },
        { date: '2026-11-16', balance: 205131 },
        { date: '2026-11-17', balance: 196882 },
      ],
    },
    {
      id: 4,
      buffer: 60000,
      firstDate: '2026-06-03',
      missing: false,
      points: [
        { date: '2026-09-30', balance: 80000 },
        { date: '2026-10-15', balance: 52927 },
        { date: '2026-11-01', balance: 142927 },
        { date: '2026-11-03', balance: 128427 },
        { date: '2026-11-15', balance: 94608 },
      ],
    },
  ],
};

// Invented devices and users (Instellingen → Toestellen and Gebruikers).
export const DEVICES: Device[] = [
  { id: 3, name: 'Safari op iPhone', createdAt: '2026-06-03T20:14:00+02:00', lastUsedAt: '2026-11-18T08:12:00+01:00', current: true },
  { id: 5, name: 'Firefox op Ubuntu', createdAt: '2026-10-12T19:02:00+02:00', lastUsedAt: '2026-11-16T21:40:00+01:00', current: false },
  { id: 6, name: 'Chrome op Windows', createdAt: '2026-11-01T09:30:00+01:00', lastUsedAt: '2026-11-17T07:41:00+01:00', current: false },
];

/** What deleting Partner does, as counts: her own account goes, the shared one stays, her one bank link is cut. */
export const REMOVAL: UserRemovalPreview = { deletedAccounts: 1, leftAccounts: 1, connections: 1 };

export const USERS: UserList = {
  users: [ME.user, { id: 2, name: 'Partner', email: 'partner@example.com', role: 'user', initial: 'P' }],
  invitations: [{ id: 7, email: 'sam@example.com', role: 'user', expiresAt: '2026-11-25T20:14:00+01:00' }],
};

// Invented Enable Banking app (Instellingen → Enable Banking, Bankkoppelingen).
export const EB_ON: EnableBanking = {
  configured: true,
  applicationId: '3f9c2a1e-8b4d-4c6a-9e21-5d7b0a4f1c88',
  redirectUrl: 'https://saldo.jouw-domein.be/bankkoppelingen/terug',
};
export const EB_OFF: EnableBanking = { configured: false, applicationId: null, redirectUrl: 'https://saldo.jouw-domein.be/bankkoppelingen/terug' };

// Invented CSV export (Importeren): the Argenta header layout (11 columns), made-up rows and batches.
export const IMPORT_PREVIEW: ImportPreview = {
  fileName: 'export-zicht.csv',
  delimiter: ';',
  headers: ['Rekening', 'Boekdatum', 'Valutadatum', 'Referentie', 'Beschrijving', 'Bedrag', 'Munt', 'Verrichtingsdatum', 'Rekening tegenpartij', 'Naam tegenpartij', 'Mededeling'],
  encoding: 'utf-8',
  mapping: {
    account: 0, date: 1, valueDate: 2, amount: 5, currency: 6, counterpartyIban: 8, counterparty: 9, communication: 10,
    note: null, category: null, subcategory: null, accountName: null, counterpartyFallback: null,
  },
  preset: 'argenta',
  totalRows: 31,
  sample: [
    ['BE68 5390 0754 7034', '02/11/2026', '02/11/2026', 'REF-0001', 'Betaling met bankkaart', '-8,40', 'EUR', '01/11/2026', 'BE71 0961 2345 6769', 'Bakkerij De Graankorrel', 'Bancontact'],
    ['BE68 5390 0754 7034', '01/11/2026', '01/11/2026', 'REF-0002', 'Overschrijving', '2.784,50', 'EUR', '01/11/2026', 'BE62 5100 0754 7061', 'Atelier Noord bv', 'Loon oktober'],
    ['BE68 5390 0754 7034', '31/10/2026', '31/10/2026', 'REF-0003', 'Betaling met bankkaart', '-64,12', 'EUR', '30/10/2026', '', 'Colruyt Laagste Prijzen', ''],
  ],
  accounts: [],
  categories: [],
  counts: null,
  errors: [],
};
export const IMPORT_COUNTS: ImportCounts = { rows: 31, new: 29, present: 1, invalid: 1, overlap: 0 };
export const IMPORT_ERRORS: RowError[] = [{ line: 7, message: 'Het bedrag is niet leesbaar.' }];
export const BATCHES: ImportBatch[] = [
  { id: 3, source: 'argenta', fileName: 'argenta-zicht-oktober.csv', accountId: 1, createdAt: '2026-11-12T20:30:00+01:00', imported: 42, present: 0, invalid: 0, undoneAt: null },
  { id: 2, source: 'csv', fileName: 'spaarrekening-2025.csv', accountId: 2, createdAt: '2025-12-30T19:02:00+01:00', imported: 12, present: 0, invalid: 1, undoneAt: null },
];
export const importResult = (fileName: string, accountId: number): ImportResult => ({
  batches: [{ id: 12, source: 'argenta', fileName, accountId, createdAt: '2026-11-18T20:00:00+01:00', imported: 29, present: 1, invalid: 1, undoneAt: null }],
  errors: IMPORT_ERRORS,
});

/** An invented advance of `-(Σ owes)` cents where each person owes the cents given (their open share, nothing repaid yet); a person keeps one id over several advances. */
export const receivable = (id: number, owes: [name: string, cents: number][]): Receivable => {
  const total = owes.reduce((n, [, c]) => n + c, 0);
  return {
    id,
    transactionId: 100 + id,
    accountId: 1,
    bookingDate: '2026-11-10',
    counterparty: 'Restaurant De Gans',
    amount: -total,
    mode: 'equal',
    payerIncluded: false,
    owed: total,
    ownShare: 0,
    ownExpense: 0,
    linked: 0,
    paid: 0,
    forgiven: 0,
    outstanding: total,
    canEdit: true,
    shares: owes.map(([name, cents], i) => ({
      id: id * 10 + i,
      person: { id: [...name].reduce((n, ch) => n + ch.charCodeAt(0), 0), name },
      amount: cents,
      linked: 0,
      paid: 0,
      forgiven: 0,
      outstanding: cents,
      state: 'open' as const,
      settlement: null,
      links: [],
    })),
  };
};
/** An invented repayment proposal of € 10,00 for Anna's share. */
export const repaymentProposal = (transactionId: number): RepaymentProposal => ({
  transactionId,
  accountId: 1,
  bookingDate: '2026-11-20',
  counterparty: 'Anna Peeters',
  amount: 1000,
  remaining: 1000,
  evidence: 'sender',
  links: [{ shareId: 11, receivableId: 7, person: { id: 1, name: 'Anna' }, amount: 1000 }],
  rest: 0,
});
/** GET /api/receivables as the server answers it: the totals are the sums of the receivables given. */
export const receivableList = (receivables: Receivable[], proposals: RepaymentProposal[] = []): ReceivableList => {
  const outstanding = receivables.reduce((n, r) => n + r.outstanding, 0);
  return { receivables, proposals, totals: { owed: outstanding, linked: 0, paid: 0, forgiven: 0, outstanding } };
};

interface Stub {
  accounts?: Account[];
  /** A list, or a page per query (`total` defaults to the page's rows). */
  transactions?: Transaction[] | ((q: TransactionQuery) => Omit<TransactionPage, 'total'> & { total?: number });
  /** A list, or one per scope of GET /api/alerts?scope=. */
  alerts?: Alert[] | ((scope: Scope) => Alert[]);
  connections?: Connection[];
  balances?: Record<number, BalancePoint[]>;
  /** GET /api/accounts/{id}/growth, over what `GROWTH` (account 2) or `NO_GROWTH` (any other) says. */
  growth?: Partial<Growth>;
  /** GET /api/wealth, per scope and period; default nothing saved or invested. */
  wealth?: (scope: Scope, period: GrowthPeriod) => Wealth;
  devices?: Device[];
  enableBanking?: EnableBanking;
  /** GET /api/accounts/{id}/positions, over what `HOLDINGS` says. */
  holdings?: Partial<Positions>;
  /** GET /api/prices/key; default none stored. */
  priceKey?: PriceKey;
  /** GET /api/broker/saxo; default no link. */
  saxo?: SaxoLink;
  /** GET /api/users/{id}/removal-preview; default `REMOVAL`. */
  removal?: UserRemovalPreview;
  /** GET /api/join-offers; default none. */
  joinOffers?: PendingJoinOffer[];
  /** GET /api/accounts/{id}/invitable; default `INVITABLE`. */
  invitable?: InvitableUser[];
  imports?: ImportBatch[];
  categories?: TreeCategory[];
  /** GET /api/transactions/{id}/similar; default 14 others, nothing skipped. */
  similar?: Partial<SimilarPreview>;
  /** POST /api/transactions/{id}/similar; default a new rule, 14 others updated. */
  applied?: Partial<Omit<SimilarResult, 'transaction' | 'rule'>>;
  rules?: Rule[];
  /** GET /api/rules?applied=1 (0.9.2-8): the `applied` count per rule id; default 0. */
  ruleCounts?: Record<number, number>;
  suggestions?: Suggestion[];
  /** GET /api/ai/status (home-ai, 1.4); default off, so Meer shows no line. */
  aiStatus?: AIStatus;
  /** GET /api/transactions/{id}/ai (1.4.3); default never asked. */
  aiState?: AIState;
  /** POST /api/transactions/{id}/ai; default "no suggestion", now. */
  askAI?: (id: number) => Promise<AIState>;
  /** POST /api/transactions/{id}/receipt/items/{itemId}/ai; default "no suggestion" for a line of `RECEIPT_VIEW`. */
  askReceiptItem?: (id: number, itemId: number) => Promise<ReceiptItem>;
  /** POST /api/rules/preview; default 14 matches, 3 changes. */
  preview?: Partial<RulePreview>;
  /** GET /api/accounts/{id}/transfers; default none. */
  transfers?: AccountTransfer[];
  /** GET /api/accounts/{id}/contributions; default a personal answer (`members: []`), so nothing shows. */
  contributions?: Contributions | ((id: number) => Contributions);
  /** GET /api/reports/months (0.7-3); default no history. */
  reports?: ReportMonths | ((q: ReportQuery) => ReportMonths);
  /** GET /api/reports/budgets (0.8.1-2); default no references, so the rows show their amounts against "geen budget". */
  budgets?: ReportBudgets | ((q: Omit<ReportQuery, 'detail'>) => ReportBudgets);
  /** GET /api/reports/balances (0.8.1-5), the lines of Overzicht's Saldo card; default no accounts, so the card is left out (`BALANCE_LINES` is the demo). */
  balanceLines?: ReportBalances | ((q: Omit<ReportQuery, 'detail'>) => ReportBalances);
  /** GET /api/planning (0.8-4); default an empty answer, so no forecast shows. */
  planning?: Planning | ((scope: Scope, horizon: number, month?: string) => Planning);
  /** GET /api/receivables (1.3-5, the Start widget); default nothing outstanding and no proposal, so no card shows. */
  receivables?: ReceivableList | ((q: ReceivableQuery) => ReceivableList);
  /** GET /api/planning/planned, /items and /suggestions (0.8-7); default none. */
  planned?: PlannedItem[];
  items?: RecurringItem[];
  planningSuggestions?: RecurringSuggestion[];
}

/** A planned item's day fields as the server answers them: a day (`date`, its `month`) or a month alone (`date: null`, `wholeMonth`). */
const plannedPlace = (date?: string, month?: string) => (date ? { date, month: date.slice(0, 7), wholeMonth: false } : { date: null, month: month ?? '', wholeMonth: true });

/** Stubs every API call; the spies are restored after each test (restoreMocks). */
export function stubApi(s: Stub = {}) {
  const list = s.transactions ?? TRANSACTIONS;
  // The server's shape: `total` counts every matching row, `limit` cuts the page.
  const page = (q: TransactionQuery): TransactionPage => {
    if (typeof list === 'function') {
      const p = list(q);
      return { ...p, total: p.total ?? p.items.length };
    }
    const items = list.filter(
      (t) =>
        (!q.uncategorised || (!t.category && !t.transfer)) &&
        (!q.account || t.accountId === q.account) &&
        (!q.from || t.bookingDate >= q.from) &&
        (!q.to || t.bookingDate <= q.to),
    );
    return { items: items.slice(0, q.limit ?? 50), next: null, total: items.length };
  };
  // Mutations answer like the server: from the fixture row, with the change applied.
  const rowOf = (id: number) => structuredClone((Array.isArray(list) ? list : TRANSACTIONS).find((t) => t.id === id)!);
  const categoryOf = (id: number) => {
    const c = (s.categories ?? CATEGORIES).find((x) => x.id === id)!;
    return { id: c.id, name: c.name, colour: c.colour };
  };
  let saxo = s.saxo ?? NO_SAXO;
  return {
    reportMonths: vi.spyOn(api, 'reportMonths').mockImplementation(async (q = {}) => {
      const r = s.reports ?? { accounts: [], firstMonth: null, firstDate: null, months: [] };
      return structuredClone(typeof r === 'function' ? r(q) : r);
    }),
    reportBudgets: vi.spyOn(api, 'reportBudgets').mockImplementation(async (q = {}) => {
      const b = s.budgets ?? { months: [] };
      return structuredClone(typeof b === 'function' ? b(q) : b);
    }),
    reportBalances: vi.spyOn(api, 'reportBalances').mockImplementation(async (q = {}) => {
      const b = s.balanceLines ?? { accounts: [] };
      return structuredClone(typeof b === 'function' ? b(q) : b);
    }),
    planning: vi.spyOn(api, 'planning').mockImplementation(async (scope, horizon = 3, month) => {
      const p = s.planning ?? { today: ME.today, accounts: [], missing: [] };
      return structuredClone(typeof p === 'function' ? p(scope, horizon, month) : p);
    }),
    receivables: vi.spyOn(api, 'receivables').mockImplementation(async (q = {}) => {
      const r = s.receivables ?? receivableList([]);
      return structuredClone(typeof r === 'function' ? r(q) : r);
    }),
    // Planning a one-off item (0.8-5): answers the stored item; removing answers nothing.
    createPlanned: vi.spyOn(api, 'createPlanned').mockImplementation(async (b) => ({ id: 9, accountId: b.accountId, amount: b.amount, description: b.description, ...plannedPlace(b.date, b.month) })),
    deletePlanned: vi.spyOn(api, 'deletePlanned').mockResolvedValue(null),
    // Terugkerend and Eenmalig (0.8-7): the lists answer from the stub (default none); a write answers the item with the change applied.
    plannedItems: vi.spyOn(api, 'plannedItems').mockImplementation(async () => ({ planned: structuredClone(s.planned ?? []) })),
    updatePlanned: vi.spyOn(api, 'updatePlanned').mockImplementation(async (id, { date, month, ...rest }) => ({ ...(s.planned ?? []).find((p) => p.id === id)!, ...rest, ...(date || month ? plannedPlace(date, month) : {}) })),
    planningItems: vi.spyOn(api, 'planningItems').mockImplementation(async () => ({ items: structuredClone(s.items ?? []) })),
    createPlanningItem: vi.spyOn(api, 'createPlanningItem').mockImplementation(async (b) => ({ id: 20, counterparty: '', amountRule: 'fixed', month: null, endDate: null, state: 'confirmed', ...b })),
    updatePlanningItem: vi.spyOn(api, 'updatePlanningItem').mockImplementation(async (id, patch) => ({ ...(s.items ?? []).find((i) => i.id === id)!, ...patch })),
    deletePlanningItem: vi.spyOn(api, 'deletePlanningItem').mockResolvedValue(null),
    planningSuggestions: vi.spyOn(api, 'planningSuggestions').mockImplementation(async () => ({ suggestions: structuredClone(s.planningSuggestions ?? []) })),
    categories: vi.spyOn(api, 'categories').mockImplementation(async () => structuredClone(s.categories ?? CATEGORIES)),
    rules: vi.spyOn(api, 'rules').mockImplementation(async (_signal, opts) =>
      structuredClone(s.rules ?? RULES).map((r) => (opts?.applied ? { ...r, applied: s.ruleCounts?.[r.id] ?? 0 } : r)),
    ),
    updateTransaction: vi.spyOn(api, 'updateTransaction').mockImplementation(async (id, patch) => {
      const t = rowOf(id);
      if (patch.categoryId !== undefined) Object.assign(t, { category: categoryOf(patch.categoryId), categoryOrigin: 'manual', ruleId: null });
      if (patch.note !== undefined) t.note = (patch.note ?? '').replace(/\s+/g, ' ').trim() || null;
      return t;
    }),
    // The mark answers like the server: `true`/`false` set the override and the flag, `null` gives the fixture row's automatic state back.
    setTransfer: vi.spyOn(api, 'setTransfer').mockImplementation(async (id, transfer) => {
      const t = rowOf(id);
      if (transfer === null) return { ...t, transferOverride: null };
      return { ...t, transfer, transferKind: transfer ? (t.transferKind ?? 'internal') : null, transferOverride: transfer };
    }),
    contributions: vi.spyOn(api, 'contributions').mockImplementation(async (id) => {
      const c = s.contributions ?? { month: '2026-11', members: [], mySenders: [] };
      return structuredClone(typeof c === 'function' ? c(id) : c);
    }),
    // Declaring and removing a sender, and the shares: answer like the server (the sender, nothing, the contributions with the shares applied).
    addContributionSender: vi.spyOn(api, 'addContributionSender').mockResolvedValue({ id: 9, iban: 'BE41 •••• •••• 1196' }),
    removeContributionSender: vi.spyOn(api, 'removeContributionSender').mockResolvedValue(null),
    setContributionShares: vi.spyOn(api, 'setContributionShares').mockImplementation(async (id, shares) => {
      const c = structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS));
      const contributors = c.contributors?.map((x) => ({ ...x, share: shares ? (shares['c' + x.id] ?? 0) : null }));
      return { ...c, members: c.members.map((m) => ({ ...m, share: shares ? (shares[m.userId] ?? 0) : null })), ...(contributors ? { contributors } : {}) };
    }),
    // Contributors without Saldo (0.8.1-7): every write answers the contributions as the fixture has them; a test sets its own answer with mockResolvedValue.
    addContributor: vi.spyOn(api, 'addContributor').mockImplementation(async (id) => structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS))),
    updateContributor: vi.spyOn(api, 'updateContributor').mockImplementation(async (id) => structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS))),
    removeContributor: vi.spyOn(api, 'removeContributor').mockImplementation(async (id) => structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS))),
    offerContributorLink: vi.spyOn(api, 'offerContributorLink').mockImplementation(async (id) => structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS))),
    answerContributorLink: vi.spyOn(api, 'answerContributorLink').mockImplementation(async (id) => structuredClone(typeof s.contributions === 'function' ? s.contributions(id) : (s.contributions ?? CONTRIBUTIONS))),
    accountTransfers: vi.spyOn(api, 'accountTransfers').mockImplementation(async () => structuredClone(s.transfers ?? [])),
    similarPreview: vi.spyOn(api, 'similarPreview').mockImplementation(async (id) => ({
      counterparty: rowOf(id).counterparty,
      scope: 'user',
      count: 14,
      skipped: NO_SKIPS,
      ...s.similar,
    })),
    applySimilar: vi.spyOn(api, 'applySimilar').mockImplementation(async (id) => {
      const t = rowOf(id);
      return {
        transaction: { ...t, categoryOrigin: 'manual', ruleId: null },
        rule: { ...RULES[0], id: 12, accountId: null, counterparty: t.counterparty, categoryId: t.category!.id },
        ruleCreated: true,
        updated: 14,
        skipped: NO_SKIPS,
        ...s.applied,
      };
    }),
    splitTransaction: vi.spyOn(api, 'splitTransaction').mockImplementation(async (id, parts) => ({
      ...rowOf(id),
      category: null,
      categoryOrigin: null,
      ruleId: null,
      splits: parts.map((p) => ({ category: categoryOf(p.categoryId), amount: p.amount })),
    })),
    unsplitTransaction: vi.spyOn(api, 'unsplitTransaction').mockImplementation(async (id) => ({ ...rowOf(id), splits: null })),
    accounts: vi.spyOn(api, 'accounts').mockImplementation(async () => structuredClone(s.accounts ?? ACCOUNTS)),
    transactions: vi.spyOn(api, 'transactions').mockImplementation(async (q = {}) => page(q)),
    alerts: vi.spyOn(api, 'alerts').mockImplementation(async (scope = 'alles') => {
      const a = s.alerts ?? [CONSENT_ALERT, CATEGORISE_ALERT];
      return typeof a === 'function' ? a(scope) : a;
    }),
    connections: vi.spyOn(api, 'connections').mockResolvedValue(s.connections ?? CONNECTIONS),
    savePreferences: vi.spyOn(api, 'savePreferences').mockImplementation(async (p) => ({ ...ME.preferences, ...p })),
    sync: vi.spyOn(api, 'sync').mockResolvedValue({ started: true }),
    // As in demo mode: the sync is done before the first poll.
    syncStatus: vi.spyOn(api, 'syncStatus').mockImplementation(async () => ({
      running: false,
      startedAt: '2026-11-18T20:00:00+01:00',
      finishedAt: '2026-11-18T20:00:01+01:00',
      connections: (s.connections ?? CONNECTIONS).map((c) => ({ id: c.id, status: c.status, lastSync: c.lastSync, error: null })),
    })),
    // `shared` is no field of the account: `kind` follows it, and a flagged account lists its manager as its one member (0.8-0b).
    updateAccount: vi.spyOn(api, 'updateAccount').mockImplementation(async (id, { shared, ...patch }) => {
      const a = { ...(s.accounts ?? ACCOUNTS).find((x) => x.id === id)!, ...patch };
      return shared === undefined ? a : { ...a, kind: shared ? 'shared' : 'personal', members: shared ? [GEDEELD.members[0]] : [] };
    }),
    devices: vi.spyOn(api, 'devices').mockImplementation(async () => structuredClone(s.devices ?? DEVICES)),
    users: vi.spyOn(api, 'users').mockImplementation(async () => structuredClone(USERS)),
    enableBanking: vi.spyOn(api, 'enableBanking').mockImplementation(async () => structuredClone(s.enableBanking ?? EB_ON)),
    priceKey: vi.spyOn(api, 'priceKey').mockImplementation(async () => structuredClone(s.priceKey ?? NO_PRICE_KEY)),
    savePriceKey: vi.spyOn(api, 'savePriceKey').mockResolvedValue({ ...PRICE_KEY, outcome: null, day: null }),
    removePriceKey: vi.spyOn(api, 'removePriceKey').mockResolvedValue(null),
    // The link with Saxo (2.0) follows what is done with it, as on the server; a sign-in starts a fetch.
    saxo: vi.spyOn(api, 'saxo').mockImplementation(async () => structuredClone(saxo)),
    saveSaxo: vi.spyOn(api, 'saveSaxo').mockImplementation(async () => structuredClone((saxo = { ...saxo, state: 'new', sessionUntil: null, fetchError: null }))),
    removeSaxo: vi.spyOn(api, 'removeSaxo').mockImplementation(async () => {
      saxo = { ...saxo, state: null, sessionUntil: null, fetchError: null };
      return null;
    }),
    saxoLogin: vi.spyOn(api, 'saxoLogin').mockResolvedValue({ url: 'https://saxo.example.com/aanmelden' }),
    saxoCallback: vi.spyOn(api, 'saxoCallback').mockImplementation(async () => structuredClone((saxo = { ...saxo, state: 'on', fetching: true }))),
    lookup: vi.spyOn(api, 'lookup').mockImplementation(async (isin) => ({ ...LOOKUP, isin })),
    lookupPosition: vi.spyOn(api, 'lookupPosition').mockImplementation(async () => structuredClone(LOOKUP)),
    linkPrice: vi.spyOn(api, 'linkPrice').mockImplementation(async () => structuredClone(POSITION)),
    addDifference: vi.spyOn(api, 'addDifference').mockImplementation(async () => structuredClone(POSITION)),
    addTrade: vi.spyOn(api, 'addTrade').mockImplementation(async () => structuredClone(POSITION)),
    updateTrade: vi.spyOn(api, 'updateTrade').mockImplementation(async () => structuredClone(POSITION)),
    deleteTrade: vi.spyOn(api, 'deleteTrade').mockResolvedValue(null),
    positions: vi.spyOn(api, 'positions').mockImplementation(async () => structuredClone({ ...HOLDINGS, ...s.holdings })),
    balances: vi.spyOn(api, 'balances').mockImplementation(async (id) => structuredClone((s.balances ?? BALANCES)[id] ?? [])),
    growth: vi.spyOn(api, 'growth').mockImplementation(async (id, period) => structuredClone({ ...(id === SPAAR.id ? GROWTH : NO_GROWTH), ...s.growth, period })),
    wealth: vi.spyOn(api, 'wealth').mockImplementation(async (scope, period) => structuredClone(s.wealth?.(scope, period) ?? { ...NO_WEALTH, period })),
    createAccount: vi.spyOn(api, 'createAccount').mockImplementation(async (b) => ({
      ...NEW_MANUAL,
      id: 9,
      name: b.name,
      type: b.type,
      colour: b.colour ?? 'green',
      buffer: b.buffer ?? 0,
      balance: b.balance ?? 0,
      balanceDate: b.balance === undefined ? null : ME.today,
      state: b.type === 'current' ? 'ok' : null,
      tracking: b.tracking ?? null,
    })),
    setBalance: vi.spyOn(api, 'setBalance').mockImplementation(async (id, { balance, date }) => ({ ...(s.accounts ?? ACCOUNTS).find((a) => a.id === id)!, balance, balanceDate: date, estimate: null })),
    deleteAccount: vi.spyOn(api, 'deleteAccount').mockResolvedValue(null),
    // Joining (0.6-1a): accepting answers the shared account, like the server.
    joinOffers: vi.spyOn(api, 'joinOffers').mockImplementation(async () => structuredClone(s.joinOffers ?? [])),
    acceptJoinOffer: vi.spyOn(api, 'acceptJoinOffer').mockImplementation(async () => ({ account: structuredClone(GEDEELD) })),
    declineJoinOffer: vi.spyOn(api, 'declineJoinOffer').mockResolvedValue(null),
    // Invitations (0.8-0b): the picker's list, the invitation made, and accepting answers the bare account like the server.
    invitable: vi.spyOn(api, 'invitable').mockImplementation(async () => ({ users: structuredClone(s.invitable ?? INVITABLE) })),
    inviteToAccount: vi.spyOn(api, 'inviteToAccount').mockImplementation(async (_id, userId) => ({
      id: 8,
      userId,
      name: (s.invitable ?? INVITABLE).find((u) => u.id === userId)?.name ?? 'Partner',
      createdAt: '2026-11-18T20:00:00+01:00',
    })),
    acceptInvitation: vi.spyOn(api, 'acceptInvitation').mockImplementation(async () => ({ ...asMember('edit'), id: 8, name: 'Vakantiepot' })),
    declineInvitation: vi.spyOn(api, 'declineInvitation').mockResolvedValue(null),
    readNotice: vi.spyOn(api, 'readNotice').mockResolvedValue(null),
    readCategoryNotice: vi.spyOn(api, 'readCategoryNotice').mockResolvedValue(null),
    convertRules: vi.spyOn(api, 'convertRules').mockResolvedValue({ converted: 3 }),
    // Members and permissions (0.6-1b): answers the account with that member's permission changed.
    setMemberPermission: vi.spyOn(api, 'setMemberPermission').mockImplementation(async (id, userId, permission) => {
      const a = structuredClone((s.accounts ?? ACCOUNTS).find((x) => x.id === id)!);
      return { ...a, members: a.members.map((m) => (m.userId === userId ? { ...m, permission } : m)) };
    }),
    // Lifecycle (0.6-1c): leaving hands nothing over by default; deleting a user answers its removal preview first.
    leaveAccount: vi.spyOn(api, 'leaveAccount').mockResolvedValue({ handedOverTo: null }),
    userRemovalPreview: vi.spyOn(api, 'userRemovalPreview').mockImplementation(async () => structuredClone(s.removal ?? REMOVAL)),
    deleteUser: vi.spyOn(api, 'deleteUser').mockResolvedValue(null),
    imports: vi.spyOn(api, 'imports').mockImplementation(async () => structuredClone(s.imports ?? BATCHES)),
    // Counts only when both the account and the mapping are sent, as the server does.
    previewImport: vi.spyOn(api, 'previewImport').mockImplementation(async (file, o = {}) => ({
      ...structuredClone(IMPORT_PREVIEW),
      fileName: file.name,
      ...(o.target !== undefined && o.mapping ? { mapping: o.mapping, counts: IMPORT_COUNTS, errors: IMPORT_ERRORS } : {}),
    })),
    importFile: vi.spyOn(api, 'importFile').mockImplementation(async (file, target) => importResult(file.name, typeof target === 'number' ? target : Object.values(target)[0])),
    undoPreview: vi.spyOn(api, 'undoPreview').mockResolvedValue({ batches: 1, rows: 42, changed: 3, categorised: 30 }),
    undoImport: vi.spyOn(api, 'undoImport').mockResolvedValue({ batches: 1, removed: 42 }),
    removeConnection: vi.spyOn(api, 'removeConnection').mockImplementation(async (_id, history) => (history === 'delete' ? { deleted: [1], kept: [4] } : { deleted: [], kept: [1, 4] })),
    // Categorieën en regels (0.4-4): answers like the server, from the stub's lists.
    suggestions: vi.spyOn(api, 'suggestions').mockImplementation(async () => structuredClone(s.suggestions ?? [])),
    // A rule only when asked for (1.4.1), as the server does.
    confirmSuggestion: vi.spyOn(api, 'confirmSuggestion').mockImplementation(async (key, _categoryId, createRule = false) => ({
      updated: (s.suggestions ?? []).find((x) => x.counterpartyKey === key)?.open ?? 0,
      rule: createRule ? { id: 12, created: true, conflict: false } : null,
    })),
    dismissSuggestion: vi.spyOn(api, 'dismissSuggestion').mockResolvedValue(null),
    aiStatus: vi.spyOn(api, 'aiStatus').mockImplementation(async () => structuredClone(s.aiStatus ?? { enabled: false })),
    aiState: vi.spyOn(api, 'aiState').mockImplementation(async () => structuredClone(s.aiState ?? { state: 'unasked', askedAt: null, categoryId: null })),
    askAI: vi.spyOn(api, 'askAI').mockImplementation(s.askAI ?? (async () => ({ state: 'none', askedAt: new Date().toISOString(), categoryId: null }))),
    askReceiptItem: vi.spyOn(api, 'askReceiptItem').mockImplementation(s.askReceiptItem ?? (async (_id, itemId) => ({ ...(RECEIPT_VIEW.items.find((i) => i.id === itemId) as ReceiptItem), aiAsked: true }))),
    backfillPreview: vi.spyOn(api, 'backfillPreview').mockResolvedValue({ groups: [], rows: 0, left: 0, limit: 2000, groupLimit: 200 }),
    applyBackfill: vi.spyOn(api, 'applyBackfill').mockResolvedValue({ categorised: 0, groups: 0, stale: 0 }),
    createCategory: vi.spyOn(api, 'createCategory').mockImplementation(async (b) => {
      const parent = b.parentId === undefined ? undefined : (s.categories ?? CATEGORIES).find((c) => c.id === b.parentId);
      return { id: 40, name: b.name, type: parent?.type ?? b.type ?? 'expense', colour: parent?.colour ?? b.colour ?? (b.type === 'income' ? 'soft' : 'c6'), icon: b.icon ?? null, parentId: b.parentId ?? null, count: 0, saving: parent ? parent.saving : (b.saving ?? false) };
    }),
    updateCategory: vi.spyOn(api, 'updateCategory').mockImplementation(async (id, patch) => ({ ...(s.categories ?? CATEGORIES).find((c) => c.id === id)!, ...patch }) as TreeCategory),
    deleteCategory: vi.spyOn(api, 'deleteCategory').mockResolvedValue(null),
    mergeCategory: vi.spyOn(api, 'mergeCategory').mockImplementation(async (_id, into) => structuredClone((s.categories ?? CATEGORIES).find((c) => c.id === into)!)),
    // The tree with the set's live siblings in the order sent, in their places; the others stay put (the server puts archived ones last).
    reorderCategories: vi.spyOn(api, 'reorderCategories').mockImplementation(async ({ parentId, ids }) => {
      const list = structuredClone(s.categories ?? CATEGORIES);
      const inPlace = (all: TreeCategory[]) => {
        const queue = ids.map((id) => all.find((c) => c.id === id)!);
        return all.map((c) => (ids.includes(c.id) ? queue.shift()! : c));
      };
      const tops = list.filter((c) => c.parentId === null);
      return (parentId === null ? inPlace(tops) : tops).flatMap((t) => {
        const subs = list.filter((c) => c.parentId === t.id);
        return [t, ...(t.id === parentId ? inPlace(subs) : subs)];
      });
    }),
    createRule: vi.spyOn(api, 'createRule').mockImplementation(async (b) => ({ ...RULES[0], ...b, id: 30, priority: 0, categoryId: b.categoryId!, accountId: b.accountId ?? null, permission: 'edit' }) as Rule),
    updateRule: vi.spyOn(api, 'updateRule').mockImplementation(async (id, b) => ({ ...(s.rules ?? RULES).find((r) => r.id === id)!, ...b }) as Rule),
    deleteRule: vi.spyOn(api, 'deleteRule').mockResolvedValue(null),
    previewRule: vi.spyOn(api, 'previewRule').mockImplementation(async () => ({ matches: 14, changes: 3, skipped: NO_SKIPS, ...s.preview })),
    applyRule: vi.spyOn(api, 'applyRule').mockResolvedValue({ updated: 3, skipped: NO_SKIPS }),
    // The editable rules in the order sent, in the places of the editable rules; read-only ones stay put.
    reorderRules: vi.spyOn(api, 'reorderRules').mockImplementation(async (ids) => {
      const list = structuredClone(s.rules ?? RULES);
      const queue = ids.map((id) => list.find((r) => r.id === id)!);
      return list.map((r) => (r.permission === 'edit' ? queue.shift()! : r));
    }),
  };
}

function Where() {
  const l = useLocation();
  return <output data-testid="location">{l.pathname + l.search}</output>;
}

/** The whole app with its public pages and the sign-in gate (GET /api/me), at `path`. */
export function renderRoot(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Root />
      <Where />
    </MemoryRouter>,
  );
}

/** The signed-in app at `path`; `strict` renders in React's StrictMode (effects run twice, as in development). */
export function renderAt(path: string, me: Me = ME, strict = false) {
  return render(
    <AppProvider me={me}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
        <Where />
      </MemoryRouter>
    </AppProvider>,
    { reactStrictMode: strict },
  );
}

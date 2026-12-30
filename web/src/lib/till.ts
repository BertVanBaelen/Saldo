// Small rules of the till receipt screens (1.2): does a receipt fit the transaction, and which lines are still to do.
// Not lib/receipt.ts: that is the overview receipt (Overzicht, "bon"). The server side of this one is the Go package `till`.
import type { ReceiptItem, ReceiptView, TreeCategory } from './types';

/** A card payment books the day of the ticket or a few days later (a weekend, a holiday). The server uses the same window for `dateFits`
 *  (ledger/receipts.go), so the list of candidates and this check agree. */
export const DATE_LAG_DAYS = 5;

const day = (d: string) => Math.round(Date.parse(d + 'T00:00:00Z') / 86400000);

/** What differs between a stored receipt and the transaction it hangs on: `true` = it does not fit. A value the PDF did not give is no difference. */
export function receiptFit(view: Pick<ReceiptView, 'totalCents' | 'transactionCents' | 'date'>, bookingDate: string): { amount: boolean; date: boolean } {
  const lag = view.date ? day(bookingDate) - day(view.date) : 0;
  return {
    amount: view.totalCents !== null && view.totalCents !== view.transactionCents,
    date: view.date !== null && (lag < 0 || lag > DATE_LAG_DAYS),
  };
}

/** The lines the user still has to look at: without a category, or with a suggestion ("gelijkaardig") to confirm. A learned line ("geleerd") is done. */
export const isOpen = (i: ReceiptItem) => i.categoryId === null || i.source === 'gelijkaardig';

/** A line "Vraag AI voor …" would ask about: nothing known, and AI was not asked yet. */
export const needsAI = (i: ReceiptItem) => i.categoryId === null && !i.aiAsked;

/** A line with the small AI button: AI found nothing, or the suggestion on it is not AI's. */
export const canAskAgain = (i: ReceiptItem) => isOpen(i) && i.aiCategoryId === null && (i.aiAsked || i.source === 'gelijkaardig');

const setAI = (i: ReceiptItem, from: ReceiptItem): ReceiptItem => ({ ...i, aiCategoryId: from.aiCategoryId, aiAsked: from.aiAsked });

/** The view with AI's answer on its line. Only the AI fields: the user may have picked a category while AI thought. */
export const withAnswer = (view: ReceiptView, item: ReceiptItem): ReceiptView => ({ ...view, items: view.items.map((i) => (i.id === item.id ? setAI(i, item) : i)) });

/** `next`, a view the server made before an answer that `prev` already shows: that answer stays. */
export const keepAI = (next: ReceiptView, prev: ReceiptView): ReceiptView => ({
  ...next,
  items: next.items.map((i) => {
    const was = prev.items.find((p) => p.id === i.id);
    return was?.aiAsked && !i.aiAsked ? setAI(i, was) : i;
  }),
});

/** A line the user has settled in this review. */
export const isSettled = (i: ReceiptItem) => i.categoryId !== null && i.source === 'zelf';

/** The top-level category of a category (itself when it is one); `null` for none or an id the tree does not know. */
export function rootOf(id: number | null | undefined, byId: ReadonlyMap<number, TreeCategory>): number | null {
  let c = id === null || id === undefined ? undefined : byId.get(id);
  while (c?.parentId != null) c = byId.get(c.parentId);
  return c?.id ?? null;
}

/** The top-level category most lines already have (the first on a tie); `null` when none has one. */
export function commonRoot(items: Pick<ReceiptItem, 'categoryId'>[], byId: ReadonlyMap<number, TreeCategory>): number | null {
  const n = new Map<number, number>();
  for (const i of items) {
    const r = rootOf(i.categoryId, byId);
    if (r !== null) n.set(r, (n.get(r) ?? 0) + 1);
  }
  return [...n].reduce<[number, number] | null>((best, e) => (!best || e[1] > best[1] ? e : best), null)?.[0] ?? null;
}

import { describe, expect, it } from 'vitest';
import { commonRoot, isOpen, receiptFit, rootOf } from './till';
import type { ReceiptItem, TreeCategory } from './types';

const view = (over: { totalCents?: number | null; date?: string | null } = {}) => ({ totalCents: 1364, transactionCents: 1364, date: '2026-11-05', ...over });

describe('receiptFit', () => {
  it('fits when the amount is equal and the booking is 0 to 5 days after the ticket', () => {
    for (const booked of ['2026-11-05', '2026-11-06', '2026-11-10']) expect(receiptFit(view(), booked)).toEqual({ amount: false, date: false });
  });
  it('flags a booking before the ticket or more than 5 days after it', () => {
    expect(receiptFit(view(), '2026-11-04').date).toBe(true);
    expect(receiptFit(view(), '2026-11-11').date).toBe(true);
  });
  it('flags a different amount, to the cent', () => {
    expect(receiptFit(view({ totalCents: 1365 }), '2026-11-05').amount).toBe(true);
  });
  it('is no difference when the PDF gave no date or total', () => {
    expect(receiptFit(view({ totalCents: null, date: null }), '2026-12-31')).toEqual({ amount: false, date: false });
  });
});

describe('lines and categories', () => {
  const item = (over: Partial<ReceiptItem>): ReceiptItem => ({ id: 1, position: 1, text: 'x', quantity: 1, cents: 100, discountCents: 0, discountText: '', netCents: 100, categoryId: null, source: null, ...over });
  it('a line is open without a category or with a suggestion, not when learned or chosen', () => {
    expect(isOpen(item({}))).toBe(true);
    expect(isOpen(item({ categoryId: 2, source: 'gelijkaardig' }))).toBe(true);
    expect(isOpen(item({ categoryId: 2, source: 'geleerd' }))).toBe(false);
    expect(isOpen(item({ categoryId: 2, source: 'zelf' }))).toBe(false);
  });
  it('finds the top-level category', () => {
    const cat = (id: number, parentId: number | null) => ({ id, parentId }) as TreeCategory;
    const byId = new Map([cat(1, null), cat(2, 1)].map((c) => [c.id, c]));
    expect(rootOf(2, byId)).toBe(1);
    expect(rootOf(1, byId)).toBe(1);
    expect(rootOf(null, byId)).toBeNull();
    expect(rootOf(9, byId)).toBeNull();
  });
  it('picks the top-level category most lines have', () => {
    const cat = (id: number, parentId: number | null) => ({ id, parentId }) as TreeCategory;
    const byId = new Map([cat(1, null), cat(2, 1), cat(3, null), cat(4, 3)].map((c) => [c.id, c]));
    expect(commonRoot([{ categoryId: 4 }, { categoryId: 2 }, { categoryId: 1 }, { categoryId: null }], byId)).toBe(1);
    expect(commonRoot([{ categoryId: null }], byId)).toBeNull();
  });
});

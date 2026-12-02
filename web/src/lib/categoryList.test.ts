import { describe, expect, it } from 'vitest';
import { archivedRows, listRows, orderBody, ruleCounts, siblings } from './categoryList';
import type { Rule, TreeCategory } from './types';

const cat = (id: number, name: string, parentId: number | null = null, over: Partial<TreeCategory> = {}): TreeCategory => ({
  id,
  name,
  type: 'expense',
  colour: 'c1',
  icon: null,
  parentId,
  count: 0,
  saving: false,
  ...over,
});

// Server order: a top, its subcategories, the next top; the income tops last.
const TREE: TreeCategory[] = [
  cat(1, 'Wonen', null, { count: 5 }),
  cat(11, 'Huur', 1, { count: 3 }),
  cat(10, 'Energie', 1, { count: 12 }),
  cat(2, 'Boodschappen', null, { count: 41 }),
  cat(3, 'Vrije tijd'),
  cat(7, 'Loon', null, { type: 'income', count: 2 }),
];
const none = new Set<number>();

describe('listRows', () => {
  it('lists the tops of one type, collapsed, with their live subcategories counted into the top', () => {
    const rows = listRows(TREE, 'expense', '', none);
    expect(rows.map((r) => [r.c.id, r.sub, r.k, r.n, r.open])).toEqual([
      [1, false, 2, 20, false],
      [2, false, 0, 41, false],
      [3, false, 0, 0, false],
    ]);
    expect(listRows(TREE, 'income', '', none).map((r) => r.c.name)).toEqual(['Loon']);
  });

  it('shows the subcategories of an expanded top, with their own count', () => {
    const rows = listRows(TREE, 'expense', '', new Set([1]));
    expect(rows.map((r) => [r.c.id, r.sub, r.n, r.open])).toEqual([
      [1, false, 20, true],
      [11, true, 3, false],
      [10, true, 12, false],
      [2, false, 41, false],
      [3, false, 0, false],
    ]);
  });

  it('leaves archived categories out, and counts only live subcategories into a top', () => {
    const tree = TREE.map((c) => (c.id === 10 ? { ...c, archived: true } : c.id === 3 ? { ...c, archived: true } : c));
    const rows = listRows(tree, 'expense', '', new Set([1]));
    expect(rows.map((r) => r.c.id)).toEqual([1, 11, 2]);
    expect(rows[0]).toMatchObject({ k: 1, n: 8 });
    // An archived top takes its subcategories along.
    expect(listRows(TREE.map((c) => (c.id === 1 ? { ...c, archived: true } : c)), 'expense', '', new Set([1])).map((r) => r.c.id)).toEqual([2, 3]);
  });

  it('searches case- and diacritics-insensitively; a top that matches only through a subcategory opens to it', () => {
    expect(listRows(TREE, 'expense', 'ÉNERGIE', none).map((r) => [r.c.id, r.sub, r.open])).toEqual([
      [1, false, true],
      [10, true, false],
    ]);
    // A top that matches itself stays closed until opened, then shows all its subcategories.
    expect(listRows(TREE, 'expense', 'won', none).map((r) => [r.c.id, r.open])).toEqual([[1, false]]);
    expect(listRows(TREE, 'expense', 'won', new Set([1])).map((r) => r.c.id)).toEqual([1, 11, 10]);
    expect(listRows(TREE, 'expense', 'bestaatniet', none)).toEqual([]);
    expect(listRows(TREE, 'income', 'energie', none)).toEqual([]);
  });
});

describe('archivedRows', () => {
  const tree = TREE.map((c) => (c.id === 1 || c.id === 10 || c.id === 3 ? { ...c, archived: true } : c));

  it('lists every archived category in tree order, a top with the count of its subcategories', () => {
    const rows = archivedRows(tree);
    expect(rows.map((r) => [r.c.id, r.top?.id ?? null, r.n, r.blocked])).toEqual([
      [1, null, 20, false],
      [10, 1, 12, true],
      [3, null, 0, false],
    ]);
  });

  it('does not block a subcategory archived on its own', () => {
    const rows = archivedRows(TREE.map((c) => (c.id === 10 ? { ...c, archived: true } : c)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ top: { id: 1 }, blocked: false });
  });
});

describe('siblings and orderBody', () => {
  it('moves a top within its type, with the whole live set', () => {
    expect(orderBody(TREE, TREE[3], -1)).toEqual({ parentId: null, type: 'expense', ids: [2, 1, 3] });
    expect(orderBody(TREE, TREE[0], 1)).toEqual({ parentId: null, type: 'expense', ids: [2, 1, 3] });
    expect(orderBody(TREE, TREE[0], -1)).toBeNull();
    expect(orderBody(TREE, TREE[4], 1)).toBeNull();
    expect(orderBody(TREE, TREE[5], -1)).toBeNull();
  });

  it('moves a subcategory within its top, without a type', () => {
    expect(orderBody(TREE, TREE[2], -1)).toEqual({ parentId: 1, ids: [10, 11] });
    expect(orderBody(TREE, TREE[1], 1)).toEqual({ parentId: 1, ids: [10, 11] });
    expect(orderBody(TREE, TREE[1], -1)).toBeNull();
  });

  it('leaves archived siblings out of the set', () => {
    const tree = TREE.map((c) => (c.id === 11 ? { ...c, archived: true } : c));
    expect(siblings(tree, TREE[2]).map((c) => c.id)).toEqual([10]);
    expect(orderBody(tree, TREE[2], -1)).toBeNull();
  });
});

describe('ruleCounts', () => {
  it('counts the rules per category', () => {
    const r = (id: number, categoryId: number) => ({ id, categoryId }) as Rule;
    const counts = ruleCounts([r(1, 10), r(2, 10), r(3, 2)]);
    expect(counts.get(10)).toBe(2);
    expect(counts.get(2)).toBe(1);
    expect(counts.get(99)).toBeUndefined();
  });
});

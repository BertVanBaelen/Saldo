// Pure helpers of the Categorieën list (0.9.2-10a): the rows of one type with search and expansion, the archived rows, the sibling
// sets of the order call and the rule counts. The tree is the flat GET /api/categories (archived categories included).
import { fold } from './categories';
import type { CategoryOrder, Rule, TreeCategory } from './types';

export interface ListRow {
  c: TreeCategory;
  sub: boolean;
  /** Live subcategories of a top. */
  k: number;
  /** The viewer's transactions: a top counts its live subcategories too. */
  n: number;
  /** A top whose subcategories show. */
  open: boolean;
}

const live = (tree: TreeCategory[]) => tree.filter((c) => !c.archived);
const total = (list: TreeCategory[]) => list.reduce((s, x) => s + x.count, 0);

/**
 * The rows of one type, tops with their subcategories when open. A search keeps the tops whose own name or whose
 * subcategories match: a top that matches only through a subcategory opens to the matching ones.
 */
export function listRows(tree: TreeCategory[], type: TreeCategory['type'], query: string, exp: ReadonlySet<number>): ListRow[] {
  const q = fold(query);
  const hit = (c: TreeCategory) => fold(c.name).includes(q);
  const rows: ListRow[] = [];
  for (const top of live(tree).filter((c) => c.parentId === null && c.type === type)) {
    const subs = live(tree).filter((c) => c.parentId === top.id);
    const subHits = subs.filter(hit);
    const topHit = hit(top);
    if (!topHit && !subHits.length) continue;
    const open = exp.has(top.id) || (!topHit && subHits.length > 0);
    rows.push({ c: top, sub: false, k: subs.length, n: top.count + total(subs), open });
    if (open) for (const c of topHit ? subs : subHits) rows.push({ c, sub: true, k: 0, n: c.count, open: false });
  }
  return rows;
}

export interface ArchivedRow {
  c: TreeCategory;
  /** The top of an archived subcategory. */
  top?: TreeCategory;
  n: number;
  /** A subcategory whose top is archived too: the top has to come back first (the server's refusal, said before the tap). */
  blocked: boolean;
}

/** Every archived category in tree order. */
export function archivedRows(tree: TreeCategory[]): ArchivedRow[] {
  const byId = new Map(tree.map((c) => [c.id, c]));
  return tree
    .filter((c) => c.archived)
    .map((c) => {
      const top = c.parentId === null ? undefined : byId.get(c.parentId);
      return { c, top, n: top ? c.count : c.count + total(tree.filter((x) => x.parentId === c.id)), blocked: !!top?.archived };
    });
}

/** The live categories that share `c`'s place, in order: the tops of its type, or the subcategories of its top. */
export const siblings = (tree: TreeCategory[], c: TreeCategory) => live(tree).filter((x) => x.parentId === c.parentId && (c.parentId !== null || x.type === c.type));

/** The body of PUT /api/categories/order that moves `c` one place up (-1) or down (1); `null` at the end of its set. */
export function orderBody(tree: TreeCategory[], c: TreeCategory, dir: -1 | 1): CategoryOrder | null {
  const set = siblings(tree, c);
  const i = set.findIndex((x) => x.id === c.id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= set.length) return null;
  const ids = set.map((x) => x.id);
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return c.parentId === null ? { parentId: null, type: c.type, ids } : { parentId: c.parentId, ids };
}

/** How many of the viewer's (visible) rules point at each category. */
export function ruleCounts(rules: Rule[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rules) out.set(r.categoryId, (out.get(r.categoryId) ?? 0) + 1);
  return out;
}

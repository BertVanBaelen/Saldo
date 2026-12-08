// The categories this person picked last, per device (phase 0.9.2-5a): ids only, newest first, at most 4, in `localStorage`
// under the user's id. Nothing leaves the device and a deleted category simply never shows (the panel drops ids that are
// not in the tree). Storage can be unavailable, full or blocked (private mode): then the list lives in memory for the
// session and nothing throws.
import { useCallback, useState } from 'react';
import { useApp } from '../app/AppContext';

const MAX = 4;
const key = (userId: number) => 'saldo.recentCategories.' + userId;
const memory = new Map<number, number[]>();

/** The recent category ids of this user, newest first; `[]` when there are none or the storage cannot be read. */
export function readRecents(userId: number): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key(userId)) ?? '[]');
    if (Array.isArray(v)) return [...new Set(v.filter((x): x is number => Number.isInteger(x)))].slice(0, MAX);
  } catch {
    /* blocked or not JSON */
  }
  return memory.get(userId) ?? [];
}

/** Moves `id` to the front of the user's recents (no duplicate, at most 4) and returns the new list. */
export function rememberCategory(userId: number, id: number): number[] {
  const next = [id, ...readRecents(userId).filter((x) => x !== id)].slice(0, MAX);
  memory.set(userId, next);
  try {
    localStorage.setItem(key(userId), JSON.stringify(next));
  } catch {
    /* blocked or full: the list stays in memory */
  }
  return next;
}

/** The viewer's recents as they were when this component mounted, and `remember(id)` for a pick. */
export function useRecentCategories(): { recents: number[]; remember: (id: number) => void } {
  const userId = useApp().me.user.id;
  const [recents, setRecents] = useState(() => readRecents(userId));
  const remember = useCallback((id: number) => setRecents(rememberCategory(userId, id)), [userId]);
  return { recents, remember };
}

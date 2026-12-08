import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecents, rememberCategory, useRecentCategories } from './recentCategories';

// The hook reads the viewer from the app; the plain functions take the user id, and the in-memory fallback is per user id, so each test uses its own.
vi.mock('../app/AppContext', () => ({ useApp: () => ({ me: { user: { id: 7 } } }) }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('recent categories', () => {
  it('is empty at first, then newest first', () => {
    expect(readRecents(11)).toEqual([]);
    expect(rememberCategory(11, 3)).toEqual([3]);
    expect(rememberCategory(11, 5)).toEqual([5, 3]);
    expect(readRecents(11)).toEqual([5, 3]);
  });

  it('moves a repeat to the front without a duplicate', () => {
    rememberCategory(12, 1);
    rememberCategory(12, 2);
    rememberCategory(12, 3);
    expect(rememberCategory(12, 1)).toEqual([1, 3, 2]);
    expect(readRecents(12)).toEqual([1, 3, 2]);
  });

  it('keeps four: the fifth pick pushes out the oldest', () => {
    for (const id of [1, 2, 3, 4, 5]) rememberCategory(13, id);
    expect(readRecents(13)).toEqual([5, 4, 3, 2]);
  });

  it('keeps ids only, under a key per user', () => {
    rememberCategory(14, 8);
    rememberCategory(15, 9);
    expect(localStorage.getItem('saldo.recentCategories.14')).toBe('[8]');
    expect(localStorage.getItem('saldo.recentCategories.15')).toBe('[9]');
    expect(readRecents(14)).toEqual([8]);
    expect(readRecents(15)).toEqual([9]);
  });

  it('reads invalid JSON as empty and drops what is not a whole number or repeats', () => {
    localStorage.setItem('saldo.recentCategories.16', '{oops');
    expect(readRecents(16)).toEqual([]);
    localStorage.setItem('saldo.recentCategories.16', '{"a":1}');
    expect(readRecents(16)).toEqual([]);
    localStorage.setItem('saldo.recentCategories.16', '[3,"x",null,4.5,3,5,6,7,8]');
    expect(readRecents(16)).toEqual([3, 5, 6, 7]);
  });

  it('works without storage: nothing throws and the list lasts in memory for the session', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readRecents(17)).toEqual([]);
    expect(() => rememberCategory(17, 4)).not.toThrow();
    expect(rememberCategory(17, 6)).toEqual([6, 4]);
    expect(readRecents(17)).toEqual([6, 4]);
  });

  it('the hook starts from the stored list and remembers a pick for the viewer', () => {
    rememberCategory(7, 2);
    const { result } = renderHook(() => useRecentCategories());
    expect(result.current.recents).toEqual([2]);
    act(() => result.current.remember(9));
    expect(result.current.recents).toEqual([9, 2]);
    expect(localStorage.getItem('saldo.recentCategories.7')).toBe('[9,2]');
  });
});

import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { clearAsyncCache, useAsync } from './useAsync';

describe('useAsync cache', () => {
  it('starts from the answer of the same key, never of another key, and forgets everything on clear', async () => {
    const first = renderHook(() => useAsync(() => Promise.resolve('alles-1'), [], 'start:alles'));
    await waitFor(() => expect(first.result.current.data).toBe('alles-1'));
    first.unmount();

    // Same key: the old answer at once, then the new one.
    const again = renderHook(() => useAsync(() => new Promise<string>(() => undefined), [], 'start:alles'));
    expect(again.result.current.data).toBe('alles-1');
    // Another scope: nothing cached for it.
    expect(renderHook(() => useAsync(() => new Promise<string>(() => undefined), [], 'start:gedeeld')).result.current.data).toBeUndefined();

    clearAsyncCache();
    expect(renderHook(() => useAsync(() => new Promise<string>(() => undefined), [], 'start:alles')).result.current.data).toBeUndefined();
  });
});

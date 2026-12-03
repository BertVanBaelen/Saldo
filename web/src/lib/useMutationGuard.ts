import { useCallback, useRef, useState } from 'react';

/**
 * One request at a time, also for a double press in the same tick: `run(fn)` while one runs returns undefined without
 * calling `fn`. Returns `fn`'s result, clears in `finally` and never swallows an error; the caller shows success and errors.
 */
export function useMutationGuard(): [busy: boolean, run: <T>(fn: () => Promise<T>) => Promise<T | undefined>] {
  const ref = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (ref.current) return undefined;
    ref.current = true;
    setBusy(true);
    try {
      return await fn();
    } finally {
      ref.current = false;
      setBusy(false);
    }
  }, []);
  return [busy, run];
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage, isAbort } from './api';

export interface AsyncState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  /** Load again; keeps the current data on screen while it runs. */
  reload: () => void;
  /** Replace the data locally (after a save). */
  setData: (d: T) => void;
}

// The last answer per cache key, so a tab page shows its figures at once when it opens again. A key that depends on the
// scope carries it (`start:spend:${scope}`); AppProvider clears the map when the viewer changes or signs out.
const cache = new Map<string, unknown>();

export function clearAsyncCache(): void {
  cache.clear();
}

/**
 * Runs `load` on mount and whenever `deps` change. Aborts the previous request, keeps the last data while
 * reloading, and turns errors into the server's Dutch message. With a `cacheKey` it starts from that key's last
 * answer (stale while it revalidates) and stores each new one.
 */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[], cacheKey?: string): AsyncState<T> {
  const [data, setDataState] = useState<T | undefined>(() => (cacheKey === undefined ? undefined : (cache.get(cacheKey) as T | undefined)));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;

  const setData = useCallback((d: T) => {
    if (keyRef.current !== undefined) cache.set(keyRef.current, d);
    setDataState(d);
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    // The key of this request, not of a later render: an answer is stored under the scope it was asked for.
    const key = cacheKey;
    loadRef.current(ctl.signal).then(
      (d) => {
        if (ctl.signal.aborted) return;
        if (key !== undefined) cache.set(key, d);
        setDataState(d);
        setLoading(false);
      },
      (e) => {
        if (ctl.signal.aborted || isAbort(e)) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, cacheKey, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

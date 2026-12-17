import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** Debounce event refreshes while visible. Retain one stale flag while hidden. */
export function useVisibleRefetch(refetch: () => unknown, delayMs: number) {
  const latestRefetch = useRef(refetch);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stale = useRef(false);

  // Layout, not passive: an event that fires after commit and before paint
  // must read the callback of that commit, as useLatestRef documents.
  useLayoutEffect(() => { latestRefetch.current = refetch; }, [refetch]);

  const run = useCallback(() => {
    timer.current = undefined;
    if (document.visibilityState !== 'visible') {
      stale.current = true;
      return;
    }
    stale.current = false;
    void latestRefetch.current();
  }, []);

  // An override lets a caller answer at once (0) or at its own pace while one
  // pending refresh covers the burst.
  const schedule = useCallback((delayOverride = delayMs) => {
    if (document.visibilityState !== 'visible') {
      stale.current = true;
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(run, delayOverride);
  }, [delayMs, run]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible' || !stale.current) return;
      clearTimeout(timer.current);
      run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      stale.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [run]);

  return schedule;
}

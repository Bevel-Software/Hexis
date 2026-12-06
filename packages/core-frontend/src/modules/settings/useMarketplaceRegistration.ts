import { useCallback, useEffect, useState } from 'react';
import { fetchMarketplaceRegistration } from './services/github-facade.api';

/** What a page knows about whether this deployment is registered with Claude. */
export interface MarketplaceRegistration {
  /** The last answer; `null` until the first one is in. */
  registered: boolean | null;
  /** Why the last ask failed, until the next one answers. The last answer stays. */
  error: string | null;
  /** Ask again (after a failure). */
  retry: () => void;
}

/**
 * "Is this deployment registered with Claude?", for the one page that shows
 * people the Cowork and claude.ai route (External agent access), read once
 * where that page needs it and handed down to whatever shows the answer.
 *
 * Asked each time `enabled` turns true (the page asks when the row that
 * offers the route is opened, never for everyone who merely opens the page),
 * and again on `retry`. Asking on open rather than once answers with what is
 * true when someone looks: an admin may have registered the deployment in
 * another tab since. The last answer stays while the next one is on its way;
 * an answer that arrives after the row closed, or after a newer ask started,
 * is dropped.
 */
export function useMarketplaceRegistration(enabled: boolean): MarketplaceRegistration {
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetchMarketplaceRegistration().then(
      (answer) => {
        if (!live) return;
        setError(null);
        setRegistered(answer);
      },
      (err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, ask]);

  const retry = useCallback(() => {
    setError(null);
    setAsk((n) => n + 1);
  }, []);

  return { registered, error, retry };
}

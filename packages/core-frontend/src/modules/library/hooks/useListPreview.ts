import { useState } from 'react';
import { useLocation } from 'react-router-dom';

const PREVIEW_LIMIT = 5;

/**
 * The collapsed preview of a long Library list: the first `PREVIEW_LIMIT`
 * entries, with a disclosure to show the rest. The choice lives with the
 * location, not in localStorage: every view starts collapsed, so a list
 * never opens pre-truncated behind the reader's back.
 */
export function useListPreview(enabled: boolean, count: number) {
  const { key } = useLocation();
  const [view, setView] = useState({ key, expanded: false });
  if (view.key !== key) setView({ key, expanded: false });

  if (!enabled || count <= PREVIEW_LIMIT) return undefined;

  return { limit: PREVIEW_LIMIT, expanded: view.expanded, toggle: () => setView({ key, expanded: !view.expanded }) };
}

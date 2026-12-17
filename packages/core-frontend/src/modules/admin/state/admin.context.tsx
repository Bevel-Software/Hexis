import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '../../auth';
import { fetchAdminAccess } from '../services/admin.api';
import { useAppRegistry } from '../../../core/registry';
import { useEventBusSubscription } from '../../version-control';

// Exported because it is already the return type of `useAdmin()`, so it was
// public in everything but name — and a consumer providing this context (a
// test, or a host app supplying its own admin state) has to be able to say so.
export interface AdminContextValue {
  isAdmin: boolean;
  /**
   * True until the signed-in person's admin verdict has settled.
   *
   * Optional so host applications and older test harnesses that provide this
   * public context directly remain source-compatible. The built-in provider
   * always supplies it.
   */
  isAdminLoading?: boolean;
  /** Number of feedback rows submitted after `lastSeen` (or total if null). */
  unreadCount: number;
  /** ISO timestamp; null means the admin has never opened the inbox. */
  lastSeen: string | null;
  /** Marks "now" as the new lastSeen, clears the badge, persists to storage. */
  markSeen(): void;
  /** Force a fresh count fetch — used after opening the inbox. */
  refresh(): void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

// Per-admin so two accounts on the same machine don't share a baseline. The
// email is stable for the lifetime of an account.
function lastSeenKey(email: string): string {
  return `bevel.adminFeedback.lastSeen.${email.toLowerCase()}`;
}

// 30s while the tab is visible. Hidden tabs skip the interval entirely so we
// don't burn battery / API quota for a backgrounded inbox.
const POLL_INTERVAL_MS = 30_000;

export function AdminProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const email = user?.email ?? null;
  // Undefined on a core deployment, which is what keeps the badge — and its
  // poll — from existing at all.
  const countUnread = useAppRegistry().adminUnreadCount;

  const [isAdmin, setIsAdmin] = useState(false);
  const [isAdminLoading, setIsAdminLoading] = useState(true);
  const [lastSeen, setLastSeen] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  // Latest lastSeen for the poller without re-creating the interval on every
  // markSeen. Mirrors the pattern used in FeedbackDialog for submitting state.
  const lastSeenRef = useRef<string | null>(null);
  useEffect(() => {
    lastSeenRef.current = lastSeen;
  }, [lastSeen]);

  // Resolve admin status + restore lastSeen whenever the signed-in email
  // changes. Reset everything up front so a previous (possibly admin) user's
  // state never lingers while the access check is in flight, and so a fetch
  // failure falls back to "no admin" rather than stale access.
  useEffect(() => {
    setIsAdmin(false);
    setIsAdminLoading(Boolean(email));
    setLastSeen(null);
    setUnreadCount(0);
    if (!email) return;
    let cancelled = false;
    fetchAdminAccess()
      .then((res) => {
        if (cancelled) return;
        setIsAdmin(res.isAdmin);
        if (res.isAdmin) {
          setLastSeen(localStorage.getItem(lastSeenKey(email)));
        }
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdmin(false);
        setLastSeen(null);
        setUnreadCount(0);
      })
      .finally(() => {
        if (!cancelled) setIsAdminLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [email]);

  // A role or a group changed: this person may have become an admin, or
  // stopped being one. Asked again without the reset above, so nothing on
  // screen blinks, and a failed ask keeps the last answer.
  const emailRef = useRef(email);
  useEffect(() => {
    emailRef.current = email;
  }, [email]);
  const onRolesGroupsChanged = useCallback(() => {
    const askedFor = emailRef.current;
    if (!askedFor) return;
    fetchAdminAccess()
      .then((res) => {
        if (emailRef.current !== askedFor) return;
        setIsAdmin(res.isAdmin);
        if (res.isAdmin) setLastSeen(localStorage.getItem(lastSeenKey(askedFor)));
      })
      .catch(() => undefined);
  }, []);
  useEventBusSubscription('roles-groups-changed', onRolesGroupsChanged);

  const refresh = useCallback(() => {
    if (!isAdmin || !countUnread) return;
    countUnread(lastSeenRef.current).then(setUnreadCount).catch(() => {
      // Swallow — a transient failure shouldn't blank the badge. Next poll
      // will resync.
    });
  }, [isAdmin, countUnread]);

  // Poll while admin + tab is visible. Re-run on visibility change so a tab
  // returning to the foreground gets a fresh count immediately instead of
  // waiting up to 30s.
  useEffect(() => {
    // Nothing to count on a core deployment — see `adminUnreadCount`. Bailing
    // here is what stops the thirty-second 404.
    if (!isAdmin || !countUnread) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    function start() {
      refresh();
      timer = setInterval(refresh, POLL_INTERVAL_MS);
    }
    function stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }
    function onVisibility() {
      if (document.visibilityState === 'visible') start();
      else stop();
    }

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isAdmin, refresh]);

  const markSeen = useCallback(() => {
    if (!email) return;
    const now = new Date().toISOString();
    localStorage.setItem(lastSeenKey(email), now);
    setLastSeen(now);
    setUnreadCount(0);
  }, [email]);

  const value = useMemo<AdminContextValue>(
    () => ({
      isAdmin,
      isAdminLoading,
      unreadCount,
      lastSeen,
      markSeen,
      refresh,
    }),
    [isAdmin, isAdminLoading, unreadCount, lastSeen, markSeen, refresh],
  );

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error('useAdmin must be used within AdminProvider');
  return ctx;
}

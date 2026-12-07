import { useCallback, useEffect, useRef, useState } from 'react';
import type { PullRequestSummary } from '@bevel-software/platform-shared';
import { useEventBus } from '../../version-control';
import { fetchPrDetail, approvePrFile, mergePullRequest } from '../../pr';
import { friendlyGitError, friendlyGitMessage } from '../../git';

/**
 * Safety net for the async apply: if neither a `change-request-merged` nor a
 * `change-request-merge-failed` event lands in this window (a dropped SSE
 * connection, a backend restart mid-merge), stop the spinner and say so rather
 * than spin forever. Same budget the change-request viewer's apply button uses.
 */
const APPLY_RESULT_TIMEOUT_MS = 180_000;

/** Polling backstop cadence for a lost outcome event. Same source as above. */
const APPLY_POLL_INTERVAL_MS = 4_000;

export type ApplyPhase = 'idle' | 'approving' | 'applying';

/** Why an apply did not land. `conflicts` is git's answer, not a guess. */
export interface ApplyRefusal {
  reason: string;
  conflicts: boolean;
  /**
   * When it failed (ISO): the server's instant for a refusal the server
   * reported — the same one it persists — else this tab's clock.
   */
  at?: string;
}

/**
 * The refusal line a change box shows for `cr`. This tab's own attempt speaks
 * first, and a conflict there says nothing here because the box's blocked state
 * already does — unless the request carries a LATER refusal, from somebody
 * else's attempt since. Otherwise the refusal PERSISTED on the request, which
 * is how the author and every other viewer learn that somebody's apply failed.
 * That one never withdraws the button: the author may already have fixed the
 * cause, and only a new attempt can say so.
 */
export function refusalLine(
  cr: PullRequestSummary,
  refusals: ReadonlyMap<number, ApplyRefusal>,
): string | null {
  const own = refusals.get(cr.number);
  const persisted = cr.lastApplyFailure ?? null;
  if (own && !isLater(persisted?.at, own.at)) return own.conflicts ? null : own.reason;
  // The server stored this one as the gate said it; the reader gets it in the
  // same words the dialog's banner uses.
  return persisted?.reason ? friendlyGitMessage(persisted.reason) : null;
}

/** True when `a` is a strictly later instant than `b`; unknown is never later. */
function isLater(a: string | undefined, b: string | undefined): boolean {
  if (!a) return false;
  if (!b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}

export interface ApplyChangeRequest {
  /** The change request an apply is currently running for, if any. */
  activeCr: number | null;
  phase: ApplyPhase;
  /** Refusals by change-request number, from the attempt that produced them. */
  refusals: Map<number, ApplyRefusal>;
  /**
   * What this tab's last `apply(cr, path)` found for `path` when it stopped
   * short of applying: how many other files the gate still waited on. `null`
   * for every other file, and for a request this tab has not stopped on. It
   * records that press and is never a verdict: the server may have moved
   * since, so a box shows it as a note and keeps its button, and the next
   * press reads the server again.
   */
  waitingOn(crNumber: number, path: string): number | null;
  /**
   * Without `path`: approve every file the gate binds that this viewer may
   * approve, then apply. That is the dialog's Apply, offered only when the
   * viewer's authority covers the whole request. With `path`: approve THAT
   * file only, and apply only when the gate then waits on no other file. A
   * box under one file never consents to files it does not show.
   */
  apply(cr: PullRequestSummary, path?: string): void;
}

/**
 * Approving a change request, end to end and honestly reported.
 *
 * TWO things this exists to get right, both of which the Library got wrong by
 * calling `mergePullRequest` and awaiting it:
 *
 * 1. **Approving is not merging.** The merge gate requires a recorded per-file
 *    approval from an eligible approver for every file that has owners,
 *    whatever its type — which is precisely the case the skill page is built for, since a
 *    SKILL.md inside a plugin folder inherits that folder's `access.md`. Going
 *    straight to merge is refused with "Waiting on approval for …". So the
 *    owner's click records approvals FIRST, then merges. Which approvals
 *    depends on the mode of `apply`. Without a file (the dialog's Apply): every
 *    file the gate binds. Files the caller is not eligible for are skipped
 *    rather than treated as failures: the gate is the authority on whether what
 *    remains is enough, and it reports what is still outstanding by name. With
 *    a file (the box under that file): that file only. A refusal of it is
 *    reported instead of skipped, and no merge starts while the gate still
 *    waits on another file.
 *
 * 2. **The merge is asynchronous.** `POST …/merge` acks 202 and runs the merge
 *    in the background, because gate re-validation plus `gh pr merge` can
 *    outlive the gateway's idle timeout. Every conflict, gate block and git
 *    error therefore arrives over the event bus as
 *    `change-request-merge-failed` — NEVER as a rejection of the call. Awaiting
 *    the POST tells you the server agreed to try, and a success message printed
 *    there is a claim nothing has verified. This waits for the outcome, with a
 *    state poll and a timeout behind the event in case the stream drops.
 */
export function useApplyChangeRequest(opts: {
  onApplied(): void;
  /**
   * Which change request was refused, and why. The number is passed because a
   * caller showing several boxes has to attribute the refusal to one of them,
   * and reading it back out of `refusals` in an effect costs a commit — during
   * which a conflicted change request still offers the button that just failed.
   */
  onFailed?(number: number, refusal: ApplyRefusal): void;
}): ApplyChangeRequest {
  const { onApplied, onFailed } = opts;
  const bus = useEventBus();
  const [activeCr, setActiveCr] = useState<number | null>(null);
  const [phase, setPhase] = useState<ApplyPhase>('idle');
  const [refusals, setRefusals] = useState<Map<number, ApplyRefusal>>(new Map());
  const [awaiting, setAwaiting] = useState<Map<number, { path: string; others: number }>>(new Map());

  /**
   * The in-flight change-request number, as a ref as well as state. Merging is
   * irreversible, so re-entry has to be refused in the same tick — `phase`
   * alone leaves a one-render window where a double-click issues two merges.
   * It is also what the bus handlers read: they must ignore events for change
   * requests this hook did not start (another tab, another user).
   */
  const runningRef = useRef<number | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /**
   * Latest callbacks, so the bus subscription never has to re-register.
   * Assigned in an effect rather than during render: a render React discards
   * (StrictMode, a suspended sibling) must not leave a ref pointing at
   * callbacks from a commit that never happened.
   */
  const onAppliedRef = useRef(onApplied);
  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onAppliedRef.current = onApplied;
    onFailedRef.current = onFailed;
  });

  const stop = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    if (pollRef.current) clearInterval(pollRef.current);
    timeoutRef.current = null;
    pollRef.current = null;
    runningRef.current = null;
    setActiveCr(null);
    setPhase('idle');
  }, []);

  const fail = useCallback(
    (number: number, refusal: ApplyRefusal) => {
      stop();
      const at = refusal.at ?? new Date().toISOString();
      setRefusals((m) => new Map(m).set(number, { ...refusal, at }));
      onFailedRef.current?.(number, refusal);
    },
    [stop],
  );

  const succeed = useCallback(() => {
    stop();
    onAppliedRef.current();
  }, [stop]);

  useEffect(() => {
    if (!bus) return;
    const offMerged = bus.subscribe('change-request-merged', (e) => {
      if (runningRef.current !== e.number) return;
      succeed();
    });
    const offFailed = bus.subscribe('change-request-merge-failed', (e) => {
      if (runningRef.current !== e.number) return;
      fail(e.number, {
        reason: e.reason ? friendlyGitMessage(e.reason) : "Couldn't apply this change.",
        conflicts: e.conflicts === true,
        at: e.at,
      });
    });
    return () => {
      offMerged();
      offFailed();
    };
  }, [bus, succeed, fail]);

  // Timers are cleared on unmount only — not on every re-subscribe above, which
  // would disarm the safety net of an apply that is still running.
  useEffect(
    () => () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (pollRef.current) clearInterval(pollRef.current);
    },
    [],
  );

  const apply = useCallback(
    (cr: PullRequestSummary, path?: string) => {
      if (runningRef.current !== null) return;
      runningRef.current = cr.number;
      setActiveCr(cr.number);
      setPhase('approving');
      setRefusals((m) => without(m, cr.number));
      setAwaiting((m) => without(m, cr.number));

      void (async () => {
        try {
          // Fresh, because approvals pin to the current head: approving against
          // a cached head would record consent to a revision nobody read.
          const detail = await fetchPrDetail(cr.number, { fresh: true });
          if (runningRef.current !== cr.number) return;

          let approvals = detail.approvals;
          if (path !== undefined) {
            // The one file on screen, approved only when the gate binds it, as
            // in the loop below. A refusal here is about the file the person
            // asked to approve, so it reaches them instead of being skipped.
            const own = approvals.find((a) => a.path === path);
            if (own?.inMergeGate && !own.isApproved) {
              approvals = await approvePrFile(cr.number, path);
              if (runningRef.current !== cr.number) return;
            }
            const pending = approvals.filter((a) => a.inMergeGate && !a.isApproved).length;
            if (pending > 0) {
              stop();
              setAwaiting((m) => new Map(m).set(cr.number, { path, others: pending }));
              return;
            }
          } else {
            for (const a of approvals) {
              if (a.isApproved) continue;
              // The server's verdict on whether the gate binds the file at all —
              // a file it ignores gets no recorded approval.
              if (!a.inMergeGate) continue;
              // A refusal here is "not your file", which is normal on a change
              // request spanning several owners — let the gate below decide
              // whether what did get approved is enough.
              await approvePrFile(cr.number, a.path).catch(() => undefined);
              if (runningRef.current !== cr.number) return;
            }
          }

          setPhase('applying');
          // 202 ack only — the outcome arrives on the bus subscription above.
          await mergePullRequest(cr.number);
          // The outcome can beat this ack home (SSE is a separate connection);
          // only arm the safety net if this attempt is still the running one,
          // so a timer cannot fire into a later attempt.
          if (runningRef.current !== cr.number) return;
          timeoutRef.current = setTimeout(() => {
            if (runningRef.current !== cr.number) return;
            fail(cr.number, {
              reason: 'Applying is taking longer than expected. Reload to check whether it landed.',
              conflicts: false,
            });
          }, APPLY_RESULT_TIMEOUT_MS);
          // Backstop for a lost event. `merged` is the ONLY state that means
          // the apply landed — `closed` means somebody declined or withdrew it
          // while this was running, and treating "left `open`" as success
          // reported a declined change as applied.
          pollRef.current = setInterval(() => {
            if (runningRef.current !== cr.number) return;
            void fetchPrDetail(cr.number, { fresh: true })
              .then((latest) => {
                if (runningRef.current !== cr.number) return;
                if (latest.state === 'merged') succeed();
                else if (latest.state !== 'open') {
                  fail(cr.number, {
                    reason: 'This change request was closed before it could be applied.',
                    conflicts: false,
                  });
                }
              })
              .catch(() => undefined);
          }, APPLY_POLL_INTERVAL_MS);
        } catch (err) {
          // The POST itself failed (auth, network, a hard gate block returned
          // synchronously) — no background job started, so report it now
          // instead of waiting for an event that will never come.
          if (runningRef.current !== cr.number) return;
          fail(cr.number, {
            reason: err instanceof Error ? friendlyGitError(err) : "Couldn't apply this change.",
            conflicts: false,
          });
        }
      })();
    },
    [fail, succeed, stop],
  );

  const waitingOn = useCallback(
    (crNumber: number, path: string) => {
      const w = awaiting.get(crNumber);
      return w && w.path === path ? w.others : null;
    },
    [awaiting],
  );

  return { activeCr, phase, refusals, waitingOn, apply };
}

/** `m` without `key`; the same map when it had none, so nothing re-renders. */
function without<V>(m: Map<number, V>, key: number): Map<number, V> {
  if (!m.has(key)) return m;
  const next = new Map(m);
  next.delete(key);
  return next;
}

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import type { ISystemNoticeSink } from '../pending-commits.worker.js';
import {
  N_RECOVERY,
  N_TRANSIENT,
  PendingCommitsWorker,
  type RecoveryAgentRunner,
  type VersionControlCommitDriver,
  type WorkspaceProvider,
} from '../pending-commits.worker.js';
import type {
  PendingCommit,
  PendingCommitsService,
} from '../pending-commits.service.js';
import { assertInsideRepo } from '../../kb-fs/index.js';
import { PushAccessRefusedError } from '../../access-model/index.js';
import { PushNeedsAgentResolutionError } from '../../../shared/domain-errors.js';

/**
 * Unit tests for the queue-draining worker. The service + version-control layers
 * have their own tests; here we focus on the *decision tree* the worker
 * applies per claimed row:
 *
 *   - Success → markSucceeded, nothing else.
 *   - Failure because the path is outside the repository → needs_attention +
 *     feedback notice at once, whatever the budgets say.
 *   - Failure inside transient budget → markTransientFailure, no recovery agent.
 *   - Failure outside transient budget but inside recovery budget → spawn agent.
 *   - Failure outside recovery budget → mark needs_attention + send feedback notice.
 *
 * Each test runs one pass of the real loop through `start()` and `stop()`:
 * the injected `sleep` is where a pass ends, so no timer is faked and
 * nothing private is set.
 */

const RECOVERY_BOT = { id: 'recovery-bot-id', email: 'recovery-bot@bevel.local', name: 'Recovery Bot' };

function makeRow(overrides: Partial<PendingCommit> = {}): PendingCommit {
  return {
    id: overrides.id ?? 'row-1',
    workspaceId: overrides.workspaceId ?? 'ws-1',
    branch: overrides.branch ?? 'feat/x',
    path: overrides.path ?? 'Foo.md',
    authorEmail: overrides.authorEmail ?? 'alice@example.com',
    authorName: overrides.authorName ?? 'Alice',
    madeByEmail: overrides.madeByEmail ?? null,
    madeByName: overrides.madeByName ?? null,
    queuedAt: overrides.queuedAt ?? new Date('2026-01-01T00:00:00Z'),
    status: overrides.status ?? 'running',
    attempts: overrides.attempts ?? 0,
    recoveryAgentRuns: overrides.recoveryAgentRuns ?? 0,
    lastAttemptedAt: overrides.lastAttemptedAt ?? null,
    lastError: overrides.lastError ?? null,
  };
}

function makeService(): PendingCommitsService {
  return {
    enqueue: vi.fn().mockResolvedValue(undefined),
    claimNext: vi.fn().mockResolvedValue(null),
    hasReadyRow: vi.fn().mockResolvedValue(false),
    markSucceeded: vi.fn().mockResolvedValue(undefined),
    markTransientFailure: vi.fn().mockResolvedValue(undefined),
    markRecoveryStarted: vi.fn().mockResolvedValue(undefined),
    markNeedsAttention: vi.fn().mockResolvedValue(undefined),
    listNeedsAttention: vi.fn().mockResolvedValue([]),
    countPending: vi.fn().mockResolvedValue(0),
    startupReconcile: vi.fn().mockResolvedValue(undefined),
  } as unknown as PendingCommitsService;
}

function makeWorkspaces(): WorkspaceProvider {
  return {
    knownWorkspaces: () => [{ id: 'ws-1', branch: 'feat/x' }],
  };
}

/** The error `commitFile` throws for a path beside the clone, as the real producer builds it. */
function captureRefusal(wsPath: string): unknown {
  try {
    assertInsideRepo(wsPath, 'knowledge-base');
  } catch (err) {
    return err;
  }
  throw new Error(`expected assertInsideRepo to refuse "${wsPath}"`);
}

function makeFeedback(): ISystemNoticeSink {
  return { send: vi.fn().mockResolvedValue(undefined) } as unknown as ISystemNoticeSink;
}

describe('PendingCommitsWorker, one drain pass', () => {
  let service: PendingCommitsService;
  let versionControl: VersionControlCommitDriver & {
    runPendingCommit: ReturnType<typeof vi.fn>;
  };
  let recoveryAgent: RecoveryAgentRunner & { run: ReturnType<typeof vi.fn> };
  let feedback: ISystemNoticeSink & { send: ReturnType<typeof vi.fn> };
  let worker: PendingCommitsWorker;

  beforeEach(() => {
    service = makeService();
    versionControl = { runPendingCommit: vi.fn() } as never;
    recoveryAgent = { run: vi.fn() } as never;
    feedback = makeFeedback() as never;
    worker = new PendingCommitsWorker({
      service,
      versionControl,
      recoveryAgent,
      feedback,
      workspaces: makeWorkspaces(),
      recoveryBot: RECOVERY_BOT,
      now: () => new Date('2026-01-01T00:01:00Z'),
      // The loop sleeps between passes: reaching the sleep is the signal
      // that a whole pass has ended. It never wakes by itself; `stop()`
      // ends it.
      sleep: () => {
        passEnded?.();
        return new Promise<void>(() => {});
      },
    });
  });

  let passEnded: (() => void) | null = null;

  /**
   * One drain pass, through the worker's own `start()` and `stop()`: the
   * loop drains once, reaches its sleep, and is stopped there.
   */
  async function drainPass(): Promise<void> {
    const ended = new Promise<void>((resolve) => {
      passEnded = resolve;
    });
    worker.start();
    await ended;
    await worker.stop();
    passEnded = null;
  }

  it('happy path: claims row, runs commit, marks succeeded — no other branches taken', async () => {
    const row = makeRow();
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockResolvedValueOnce(undefined);

    await drainPass();

    expect(service.claimNext).toHaveBeenCalledWith('ws-1', expect.any(Date));
    expect(versionControl.runPendingCommit).toHaveBeenCalledWith(
      'ws-1',
      'feat/x',
      'Foo.md',
      expect.objectContaining<Partial<AuthUser>>({ email: 'alice@example.com', name: 'Alice' }),
      // Last (only) row of the burst, so the advisory validator runs.
      { skipValidation: false },
    );
    expect(service.markSucceeded).toHaveBeenCalledWith('row-1');
    expect(service.markTransientFailure).not.toHaveBeenCalled();
    expect(service.markRecoveryStarted).not.toHaveBeenCalled();
    expect(service.markNeedsAttention).not.toHaveBeenCalled();
    expect(recoveryAgent.run).not.toHaveBeenCalled();
    expect(feedback.send).not.toHaveBeenCalled();
  });

  /**
   * The author's synthetic id reaches log lines (`user=<id>` when a push or
   * its recovery fails), and log lines carry no email addresses: the id is
   * opaque, and the same person gets the same one however their address was
   * typed.
   */
  it("the commit author's id carries no address, and is the same for one person", async () => {
    const seen: string[] = [];
    versionControl.runPendingCommit.mockImplementation(async (_ws: string, _b: string, _p: string, user: AuthUser) => {
      seen.push(user.id);
    });
    for (const authorEmail of ['alice@example.com', 'Alice@Example.com ', 'bob@example.com']) {
      (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeRow({ authorEmail }));
      await drainPass();
    }
    expect(seen).toHaveLength(3);
    for (const id of seen) {
      expect(id).not.toContain('@');
      expect(id).not.toMatch(/alice|bob|example/i);
    }
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).not.toBe(seen[2]);
  });

  it('skips work entirely when claimNext returns null (idle queue)', async () => {
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

    await drainPass();

    expect(versionControl.runPendingCommit).not.toHaveBeenCalled();
    expect(service.markSucceeded).not.toHaveBeenCalled();
  });

  it('transient failure (within budget) records the error and does NOT spawn recovery', async () => {
    // attempts=0 → next attempt would be 1, which is < N_TRANSIENT (3).
    const row = makeRow({ attempts: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('transient git error'));

    await drainPass();

    expect(service.markTransientFailure).toHaveBeenCalledWith('row-1', 'transient git error');
    expect(service.markRecoveryStarted).not.toHaveBeenCalled();
    expect(recoveryAgent.run).not.toHaveBeenCalled();
    expect(service.markNeedsAttention).not.toHaveBeenCalled();
    expect(feedback.send).not.toHaveBeenCalled();
  });

  /** The gate's refusal as `runPendingCommit` throws it: a long path, twelve roles, six named writers. */
  function accessRefusal(path: string): PushNeedsAgentResolutionError {
    const gate = new PushAccessRefusedError('main', {
      path: `Kunden/${'Übertragung '.repeat(12)}per SFTP.docx`,
      eligibleRoles: Array.from({ length: 12 }, (_, i) => `Team ${i}`),
      eligibleUsers: Array.from({ length: 6 }, (_, i) => ({ name: `Writer ${i}`, email: `writer${i}@example.com` })),
    }, true);
    return new PushNeedsAgentResolutionError('main', path, gate.recordMessage, '(cooperative path not attempted)', 'access', {
      told: gate.reason,
      recorded: gate.recordReason,
      shared: gate.sharedReason,
    });
  }

  it("keeps a refusal by the platform's access check on the row without the file or its writers: the row's error is shown to whoever next merges the branch", async () => {
    const row = makeRow({ attempts: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    const refusal = accessRefusal(row.path);
    versionControl.runPendingCommit.mockRejectedValueOnce(refusal);

    await drainPass();

    const kept = (service.markTransientFailure as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
    expect(kept).toBe(
      `Saved locally on "main" but couldn't share with the team automatically — the platform's access check refused the push: ` +
        'an unshared commit on it changes a file that neither its author nor the person sharing may write there; ' +
        'someone who may write that file can share the branch.',
    );
    // Whole, past the default cap of 200.
    expect(kept.length).toBeGreaterThan(200);
    // The person who saved is told the file and who; the row keeps neither.
    expect(refusal.message).toContain('per SFTP.docx" may be written by Team 0, ');
    expect(refusal.message).toContain('Writer 5 <writer5@example.com>');
    expect(kept).not.toMatch(/SFTP|Kunden|Team \d|Writer|@example\.com|repository host/i);
  });

  it('an access refusal past the transient budget is escalated at once: no recovery agent, the row keeps no file, and the operator notice names the file and its roles but no person', async () => {
    const row = makeRow({ attempts: N_TRANSIENT - 1, recoveryAgentRuns: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    const refusal = accessRefusal(row.path);
    versionControl.runPendingCommit.mockRejectedValueOnce(refusal);

    await drainPass();

    expect(recoveryAgent.run).not.toHaveBeenCalled();
    expect(service.markRecoveryStarted).not.toHaveBeenCalled();
    expect(service.markNeedsAttention).toHaveBeenCalledWith('row-1', refusal.sharedMessage);
    expect(refusal.sharedMessage).not.toMatch(/SFTP|Team \d/);
    expect(feedback.send).toHaveBeenCalledTimes(1);
    const notice = (feedback.send as ReturnType<typeof vi.fn>).mock.calls[0][0].message as string;
    expect(notice).toContain("Push refused by the platform's access check");
    // Whole, past the default cap: the file and every role.
    expect(notice).toContain(refusal.recordMessage);
    expect(notice).toContain('per SFTP.docx" may be written by Team 0, ');
    expect(notice).toContain('Team 11 and 6 named people.');
    expect(notice).toMatch(/No recovery agent was run for\s+this refusal/);
    expect(notice).not.toMatch(/Terminal commit failure|Writer|@example\.com/);
  });

  it('a file or branch name with a line break stays on its own line of a notice', async () => {
    const row = makeRow({
      attempts: N_TRANSIENT - 1,
      recoveryAgentRuns: N_RECOVERY,
      path: 'Docs/a.md\nQueue row: forged',
      // U+2028: a line separator a check for "\n" does not catch.
      branch: `main${String.fromCharCode(0x2028)}Error: forged`,
    });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('unrecoverable'));

    await drainPass();

    const lines = ((feedback.send as ReturnType<typeof vi.fn>).mock.calls[0][0].message as string).split(new RegExp(`[\\n\\r${String.fromCharCode(0x2028, 0x2029)}]`));
    expect(lines).toContain('Path:      Docs/a.md\\nQueue row: forged');
    expect(lines).toContain('Branch:    main\\u2028Error: forged');
    expect(lines.filter((l) => l.startsWith('Queue row:'))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith('Error:'))).toHaveLength(0);
  });

  it('a push the host refused is recorded in the host wording and still goes to the recovery agent', async () => {
    const row = makeRow({ attempts: N_TRANSIENT - 1, recoveryAgentRuns: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(
      new PushNeedsAgentResolutionError('main', row.path, 'remote: Internal Server Error', '', 'refused'),
    );
    recoveryAgent.run.mockResolvedValueOnce(undefined);

    await drainPass();

    expect(recoveryAgent.run).toHaveBeenCalledTimes(1);
    expect(recoveryAgent.run.mock.calls[0][0].lastError).toContain('the repository host refused the push');
    expect(service.markNeedsAttention).not.toHaveBeenCalled();
  });

  it('exhausting transient budget spawns the recovery agent (within recovery budget)', async () => {
    // attempts = N_TRANSIENT - 1 → next attempt would equal N_TRANSIENT,
    // crossing the budget. recoveryAgentRuns=0 → still within recovery budget.
    const row = makeRow({ attempts: N_TRANSIENT - 1, recoveryAgentRuns: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('cannot push: needs human'));
    recoveryAgent.run.mockResolvedValueOnce(undefined);

    await drainPass();

    expect(service.markTransientFailure).not.toHaveBeenCalled();
    expect(service.markRecoveryStarted).toHaveBeenCalledWith('row-1');
    expect(recoveryAgent.run).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      branch: 'feat/x',
      path: 'Foo.md',
      lastError: 'cannot push: needs human',
      originalAuthorEmail: 'alice@example.com',
    });
    expect(service.markNeedsAttention).not.toHaveBeenCalled();
    expect(feedback.send).not.toHaveBeenCalled();
  });

  it('a recovery-agent crash does not abort the worker — the row stays pending for the next pass', async () => {
    const row = makeRow({ attempts: N_TRANSIENT - 1, recoveryAgentRuns: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('cannot push'));
    recoveryAgent.run.mockRejectedValueOnce(new Error('codemode wiring broken'));

    // No throw — the worker swallows the agent crash and moves on.
    await expect(drainPass()).resolves.toBeUndefined();
    // markRecoveryStarted still fired (we incremented the agent counter
    // for this attempt), so the row will hit needs_attention naturally
    // after N_RECOVERY tries.
    expect(service.markRecoveryStarted).toHaveBeenCalled();
    expect(service.markNeedsAttention).not.toHaveBeenCalled();
  });

  it('exhausting both budgets marks needs_attention and emits a system feedback notice', async () => {
    // attempts at the transient ceiling AND recovery already ran N_RECOVERY
    // times: nothing left to try. Escalate.
    const row = makeRow({
      attempts: N_TRANSIENT - 1,
      recoveryAgentRuns: N_RECOVERY,
    });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('unrecoverable'));

    await drainPass();

    expect(service.markNeedsAttention).toHaveBeenCalledWith('row-1', 'unrecoverable');
    expect(recoveryAgent.run).not.toHaveBeenCalled();
    expect(feedback.send).toHaveBeenCalledTimes(1);
    const call = (feedback.send as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.source).toBe('system');
    expect(call.user).toEqual(RECOVERY_BOT);
    // Body should carry enough context for an admin to investigate without
    // needing to consult the DB.
    expect(call.message).toContain('Terminal commit failure');
    expect(call.message).toContain('ws-1');
    expect(call.message).toContain('Foo.md');
    expect(call.message).toContain('unrecoverable');
    // The author is on the queue row the notice names — never in the body,
    // which a core-only deployment writes to its log.
    expect(call.message).toContain('Queue row: row-1');
    expect(call.message).not.toContain('@');
    expect(call.message).not.toContain('Alice');
  });

  it('a path-outside-repo refusal escalates at once: no retry, no recovery agent, the notice names the corrected path', async () => {
    // A fresh row with both budgets untouched: any other failure would be
    // retried. This one cannot change on retry (the bytes are beside the
    // clone, where git never looks) and gives a recovery agent nothing to
    // repair, so the ladder is skipped and the row is flagged immediately.
    const row = makeRow({ path: 'KnowledgeBase/Reviews/PR-12.html', attempts: 0, recoveryAgentRuns: 0 });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    // The commit layer's own refusal, built by its producer so the shape the
    // worker switches on cannot drift from what is actually thrown.
    versionControl.runPendingCommit.mockRejectedValueOnce(captureRefusal('KnowledgeBase/Reviews/PR-12.html'));

    await drainPass();

    expect(service.markTransientFailure).not.toHaveBeenCalled();
    expect(service.markRecoveryStarted).not.toHaveBeenCalled();
    expect(recoveryAgent.run).not.toHaveBeenCalled();
    // `last_error` gets the sanitized message (truncated to fit the column).
    expect(service.markNeedsAttention).toHaveBeenCalledWith(
      'row-1',
      expect.stringContaining('"KnowledgeBase/Reviews/PR-12.html" is outside the knowledge base repository'),
    );
    expect(feedback.send).toHaveBeenCalledTimes(1);
    const call = (feedback.send as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.source).toBe('system');
    expect(call.user).toEqual(RECOVERY_BOT);
    expect(call.message).toContain('outside the repository');
    expect(call.message).toContain('Path:      KnowledgeBase/Reviews/PR-12.html');
    // The correction survives the truncation: it rides on the error payload,
    // not on the message.
    expect(call.message).toContain('Use instead: knowledge-base/KnowledgeBase/Reviews/PR-12.html');
    expect(call.message).toContain('Queue row: row-1');
    expect(call.message).not.toContain('@');
  });

  it('a feedback-sink failure does not throw — the row stays needs_attention regardless', async () => {
    const row = makeRow({ attempts: N_TRANSIENT - 1, recoveryAgentRuns: N_RECOVERY });
    (service.claimNext as ReturnType<typeof vi.fn>).mockResolvedValueOnce(row);
    versionControl.runPendingCommit.mockRejectedValueOnce(new Error('unrecoverable'));
    (feedback.send as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('feedback DB down'));

    await expect(drainPass()).resolves.toBeUndefined();
    expect(service.markNeedsAttention).toHaveBeenCalled();
  });

  /**
   * A sweep used to take exactly ONE row per workspace and then sleep
   * `POLL_INTERVAL_MS`, capping a workspace at ~2 commits/second however fast
   * git was. A bulk change — a migration, an agent run — paid a minute of
   * pure polling latency, and anything waiting for the queue to settle (a
   * change request being applied) waited with it.
   */
  describe('draining a burst', () => {
    /** Queue `count` rows, then nothing — the shape a bulk change leaves. */
    function queue(count: number) {
      const claim = service.claimNext as ReturnType<typeof vi.fn>;
      const ready = service.hasReadyRow as ReturnType<typeof vi.fn>;
      for (let i = 0; i < count; i += 1) {
        claim.mockResolvedValueOnce(makeRow({ id: `row-${i}`, path: `File${i}.md` }));
        // True until the last row is the one in hand.
        ready.mockResolvedValueOnce(i < count - 1);
      }
      claim.mockResolvedValue(null);
      ready.mockResolvedValue(false);
    }

    it('commits every queued row in ONE pass', async () => {
      queue(12);
      await drainPass();
      expect(versionControl.runPendingCommit).toHaveBeenCalledTimes(12);
      expect(service.markSucceeded).toHaveBeenCalledTimes(12);
    });

    it('validates once — on the last commit, whose tree is the end state', async () => {
      // The validator parses the whole KB for a report that is only logged,
      // so per-file runs cost a full parse each and all say the same thing.
      queue(5);
      await drainPass();
      const skipped = versionControl.runPendingCommit.mock.calls.map((c) => c[4]?.skipValidation);
      expect(skipped).toEqual([true, true, true, true, false]);
    });

    it('stops at the burst ceiling so one workspace cannot starve the rest', async () => {
      // The loop holds the single in-flight commit slot; an unbounded drain
      // would park every other user's save behind a huge migration.
      queue(200);
      await drainPass();
      expect(versionControl.runPendingCommit).toHaveBeenCalledTimes(50);
    });

    it('gives up the pass the moment stop() lands mid-burst', async () => {
      queue(12);
      // Stopped from inside the first commit: `stop()` waits for the pass in
      // flight, so it is awaited after the loop has been let go, not here.
      let stopped: Promise<void> | undefined;
      versionControl.runPendingCommit.mockImplementation(async () => {
        stopped ??= worker.stop();
      });
      worker.start();
      await vi.waitFor(() => expect(stopped).toBeDefined());
      await stopped;
      // No further row is claimed. The one that committed had left its push
      // to a later row; none came, so it is run once more to push.
      expect(service.claimNext).toHaveBeenCalledTimes(1);
      expect(versionControl.runPendingCommit.mock.calls.map((c) => [c[2], c[4]?.push])).toEqual([
        ['File0.md', false],
        ['File0.md', undefined],
      ]);
      expect(service.markSucceeded).toHaveBeenCalledWith('row-0');
    });

    it('pushes ONCE for the burst: every row but the last commits only', async () => {
      queue(5);
      await drainPass();
      const pushes = versionControl.runPendingCommit.mock.calls.map((c) => c[4]?.push);
      expect(pushes).toEqual([false, false, false, false, undefined]);
    });

    it('clears a row that committed without pushing only once the push was tried', async () => {
      queue(3);
      const cleared: string[] = [];
      (service.markSucceeded as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => void cleared.push(id));
      versionControl.runPendingCommit.mockImplementation(async (_ws: string, _b: string, _p: string, _u: unknown, opts?: { push?: boolean }) => {
        // While the pushing row runs, no earlier row has been cleared: a
        // process that stopped here would find them again at the next start.
        if (opts?.push !== false) expect(cleared).toEqual([]);
      });
      await drainPass();
      // The pushing row first (its own success), then the rows it carried.
      expect(cleared).toEqual(['row-2', 'row-0', 'row-1']);
    });

    it('a push that fails keeps the last row in the retry ladder and clears the rows it carried', async () => {
      queue(3);
      versionControl.runPendingCommit.mockImplementation(async (_ws: string, _b: string, _p: string, _u: unknown, opts?: { push?: boolean }) => {
        if (opts?.push !== false) throw new Error('remote unreachable');
      });
      await drainPass();
      expect(service.markTransientFailure).toHaveBeenCalledTimes(1);
      expect(service.markTransientFailure).toHaveBeenCalledWith('row-2', expect.stringContaining('remote unreachable'));
      // Their commits are made; the last row's next attempt pushes them.
      expect((service.markSucceeded as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(['row-0', 'row-1']);
    });

    it('a row whose commit fails is not carried, and the burst goes on', async () => {
      queue(3);
      versionControl.runPendingCommit.mockImplementation(async (_ws: string, _b: string, p: string) => {
        if (p === 'File0.md') throw new Error('index is locked');
      });
      await drainPass();
      expect(service.markTransientFailure).toHaveBeenCalledWith('row-0', expect.stringContaining('index is locked'));
      expect((service.markSucceeded as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(['row-2', 'row-1']);
    });

    it('pushes for the rows it committed when the row meant to push never comes', async () => {
      // The peek said another row was ready; by the claim it was gone.
      const claim = service.claimNext as ReturnType<typeof vi.fn>;
      const ready = service.hasReadyRow as ReturnType<typeof vi.fn>;
      claim.mockResolvedValueOnce(makeRow({ id: 'row-0', path: 'File0.md' })).mockResolvedValue(null);
      ready.mockResolvedValueOnce(true).mockResolvedValue(false);
      await drainPass();
      expect(versionControl.runPendingCommit.mock.calls.map((c) => c[4]?.push)).toEqual([false, undefined]);
      expect(service.markSucceeded).toHaveBeenCalledWith('row-0');
    });

    it('carries on after a transient failure and ends the pass when nothing is ready', async () => {
      // What keeps the drain loop from SPINNING on a failing row is the SQL
      // backoff gate: `markTransientFailure` leaves `lastAttemptedAt` set, so
      // `claimNext` refuses that row until its backoff elapses. That gate is
      // not exercised here — `claimNext` is a stub, so this would pass with
      // the gate removed. It lives in `readyPredicate`, shared by `claimNext`
      // and `hasReadyRow` precisely so the two cannot drift; there is no
      // database-backed test for it in this package.
      //
      // What this DOES pin is the loop's own half of the contract: a failure
      // is recorded and the pass keeps going rather than aborting the sweep,
      // and the row is attempted once.
      (service.claimNext as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(makeRow({ id: 'bad' }))
        .mockResolvedValueOnce(makeRow({ id: 'good' }))
        .mockResolvedValue(null);
      versionControl.runPendingCommit
        .mockRejectedValueOnce(new Error('push rejected'))
        .mockResolvedValueOnce(undefined);

      await drainPass();

      expect(service.markTransientFailure).toHaveBeenCalledTimes(1);
      expect(service.markSucceeded).toHaveBeenCalledTimes(1);
      expect(versionControl.runPendingCommit).toHaveBeenCalledTimes(2);
    });

    it('validates the final slot when the burst hits its ceiling', async () => {
      // Rows remain queued, so the peek says "more" — but this is the last
      // commit of the PASS, and skipping it would end every sweep of a big
      // backlog on an unvalidated commit.
      queue(200);
      await drainPass();
      const calls = versionControl.runPendingCommit.mock.calls;
      expect(calls).toHaveLength(50);
      expect(calls[49]?.[4]?.skipValidation).toBe(false);
      expect(calls[48]?.[4]?.skipValidation).toBe(true);
      // …and does not ASK on that slot: the ceiling already answers it, so
      // peeking would be a wasted round-trip on every sweep of a backlog.
      expect(service.hasReadyRow).toHaveBeenCalledTimes(49);
    });

    it('commits the claimed row even if the peek throws', async () => {
      // The row is already claimed and `running`; nothing resets that, so
      // throwing out of the peek would strand it and the workspace would stop
      // draining until the process restarted. A failed peek assumes "last",
      // which costs one extra validation and nothing else.
      (service.claimNext as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(makeRow({ id: 'claimed' }))
        .mockResolvedValue(null);
      (service.hasReadyRow as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('connection reset'),
      );

      await expect(drainPass()).resolves.toBeUndefined();

      expect(service.markSucceeded).toHaveBeenCalledTimes(1);
      expect(versionControl.runPendingCommit.mock.calls[0]?.[4]?.skipValidation).toBe(false);
    });
  });
});

describe('PendingCommitsWorker lifecycle', () => {
  it('start() is idempotent; stop() awaits the in-flight pass without throwing', async () => {
    const worker = new PendingCommitsWorker({
      service: makeService(),
      versionControl: { runPendingCommit: vi.fn() },
      recoveryAgent: { run: vi.fn() },
      feedback: makeFeedback(),
      workspaces: makeWorkspaces(),
      recoveryBot: RECOVERY_BOT,
      // Skip the real sleep so stop() returns immediately.
      sleep: () => Promise.resolve(),
    });
    worker.start();
    worker.start(); // second start is a no-op
    await expect(worker.stop()).resolves.toBeUndefined();
    await expect(worker.stop()).resolves.toBeUndefined(); // idempotent
  });
});

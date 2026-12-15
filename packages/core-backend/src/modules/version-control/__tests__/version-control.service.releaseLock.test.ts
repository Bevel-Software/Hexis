import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, vi, beforeEach, type Mock, type MockInstance } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import type { AuthUser, Change } from '@bevel-software/platform-shared';
import type { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { FileLockService } from '../file-lock.service.js';
import { VersionControlEventBus } from '../event-bus.js';
import { VersionControlService, syncConflictMessage } from '../version-control.service.js';
import { openChangeGate } from '../../../__tests__/open-change-gate.js';
import type { Database } from '../../database/index.js';
import {
  PullRebaseConflictError,
  PushNeedsAgentResolutionError,
  VersionControlValidationError,
} from '../../../shared/domain-errors.js';

/**
 * Two surfaces under test:
 *
 *   1. `VersionControlService.releaseLock` — drops the lock and asks for no
 *      commit: the write under it is already an entry of the change queue
 *      (a draft's save its bundle commits, a default branch's entry its
 *      runner commits). The old commit queue is gone.
 *   2. `VersionControlService.commitChanges` — a batch committed and pushed
 *      before it answers, through the cooperative push recovery
 *      (non-fast-forward, auth failure, a retry that fails again) and the
 *      sync banner it raises.
 */

const USER: AuthUser = {
  id: 'user-1',
  email: 'alice@example.com',
  name: 'Alice',
};

/** A bot acting through a connection Dana made. */
const BOT_USER: AuthUser = {
  id: USER.id,
  email: 'coder@agent.hexis',
  name: 'Coder',
  madeBy: { name: 'Dana', email: 'dana@example.com' },
};

const CHANGE: Change = {
  sha: 'abc1234',
  authorName: 'Alice',
  authorEmail: 'alice@example.com',
  subject: 'edit foo.md',
  committedAt: '2026-04-20T00:00:00.000Z',
};

function makeFileLocks(holderUserId: string): FileLockService {
  return {
    acquire: vi.fn(),
    heartbeat: vi.fn(),
    release: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockResolvedValue({
      branch: 'feat/x',
      path: 'foo.md',
      holderUserId,
      holderName: 'Alice',
      acquiredAt: '',
      lastHeartbeatAt: '',
      expiresAt: '',
    }),
  } as unknown as FileLockService;
}

interface GitBehavior {
  commitFile: Change | null;
  commitChanges: Change | null;
  pushBehavior: 'ok' | 'nff' | 'auth-fail';
  pullBehavior: 'ok' | 'fail' | 'conflict';
  pushAfterPullBehavior: 'ok' | 'fail';
  hasUnpushedCommits: boolean;
}

/** The git stub, whose behaviour a test changes in place (`behave`) — the service keeps the one instance it was given. */
type GitStub = GitService & { behave(next: Partial<GitBehavior>): void };

function makeGit(overrides: Partial<GitBehavior> = {}): GitStub {
  const b: GitBehavior = {
    commitFile: CHANGE,
    commitChanges: CHANGE,
    pushBehavior: 'ok',
    pullBehavior: 'ok',
    pushAfterPullBehavior: 'ok',
    hasUnpushedCommits: false,
    ...overrides,
  };
  let pushCalls = 0;
  const behave = (next: Partial<GitBehavior>): void => {
    Object.assign(b, next);
    pushCalls = 0;
  };
  return {
    behave,
    commitFile: vi.fn().mockImplementation(async () => b.commitFile),
    commitChanges: vi.fn().mockImplementation(async () => b.commitChanges),
    discardPath: vi.fn().mockResolvedValue(undefined),
    hasUnpushedCommits: vi.fn().mockImplementation(async () => b.hasUnpushedCommits),
    push: vi.fn().mockImplementation(async () => {
      pushCalls++;
      const { pushBehavior, pushAfterPullBehavior } = b;
      const phase = pushCalls === 1 ? pushBehavior : pushAfterPullBehavior;
      if (phase === 'nff') {
        throw new Error(
          'git push failed: Command failed: git push -u origin feat/x\n' +
            ' ! [rejected]        feat/x -> feat/x (non-fast-forward)\n' +
            'error: failed to push some refs to https://example.com/repo.git\n' +
            'hint: Updates were rejected because the tip of your current branch is behind\n',
        );
      }
      if (phase === 'auth-fail') {
        throw new Error('git push failed: Command failed: ... fatal: Authentication failed');
      }
      if (phase === 'fail') {
        throw new Error('git push failed (post-pull retry)');
      }
    }),
    pull: vi.fn().mockImplementation(async () => {
      if (b.pullBehavior === 'fail') throw new Error('git pull failed: merge conflict');
      if (b.pullBehavior === 'conflict') throw new PullRebaseConflictError('feat/x', ['foo.md'], 'CONFLICT (content)');
      return { treeChanged: true };
    }),
  } as unknown as GitStub;
}

function makeFacade(
  git: GitService,
  locks: FileLockService,
  events: VersionControlEventBus,
  accessControl: IAccessControl = {} as IAccessControl,
): VersionControlService {
  return new VersionControlService(
    {} as unknown as Database,
    git,
    {} as PullRequestService,
    {} as IChangeRequestReviewService,
    {} as WorkspaceService,
    accessControl,
    locks,
    testKbContext(),
    openChangeGate(),
    events,
  );
}

describe('VersionControlService.releaseLock — asks for no commit: the write is already on the change queue', () => {
  let events: VersionControlEventBus;
  let emitSpy: MockInstance;

  beforeEach(() => {
    events = new VersionControlEventBus();
    emitSpy = vi.spyOn(events, 'emit');
  });

  const kindsOf = () => emitSpy.mock.calls.map((c) => (c[0] as { kind: string }).kind);

  it('drops the lock and emits lock-released, and asks git for nothing (no commit, no push)', async () => {
    const git = makeGit();
    const locks = makeFileLocks(USER.id);
    const svc = makeFacade(git, locks, events);

    await expect(svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER)).resolves.toBeUndefined();

    expect(locks.release).toHaveBeenCalledTimes(1);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    expect(git.discardPath).not.toHaveBeenCalled();
    // Nothing of the file is on the change queue here: no file changed.
    expect(kindsOf()).toEqual(['lock-released']);
  });

  it("on a space's default branch tells of the file whose write follows the change queue, still with no commit", async () => {
    const git = makeGit();
    const svc = makeFacade(git, makeFileLocks(USER.id), events);
    const asked: [string, string][] = [];
    svc.changesFollowTheQueue((ws, path) => {
      asked.push([ws, path]);
      return true;
    });

    await svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER);

    expect(asked).toEqual([['ws-1', 'foo.md']]);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    expect(kindsOf()).toEqual(['lock-released', 'file-changed']);
    expect(emitSpy.mock.calls[1]![0]).toMatchObject({ kind: 'file-changed', path: 'foo.md', newSha: null, byUserId: USER.id });
  });

  it('on a draft with no checkout queues no commit, and tells of the file only when the release left a save of it', async () => {
    const git = makeGit();
    const svc = makeFacade(git, makeFileLocks(USER.id), events);
    let saved = ['foo.md'];
    svc.bundleDraftsWith({ bundle: async () => {}, pending: async () => saved.length > 0, writesToStore: async () => true, savedPaths: async () => saved });

    await svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(kindsOf()).toEqual(['lock-released', 'file-changed']);
    expect(emitSpy.mock.calls[1]![0]).toMatchObject({ kind: 'file-changed', path: 'foo.md', newSha: null, byUserId: USER.id });

    // An editor opened and closed with nothing written (a lock of its own, taken afresh): the lock goes, and no file changed.
    saved = [];
    emitSpy.mockClear();
    const again = makeFacade(makeGit(), makeFileLocks(USER.id), events);
    again.bundleDraftsWith({ bundle: async () => {}, pending: async () => false, writesToStore: async () => true, savedPaths: async () => saved });
    await again.releaseLock('ws-1', 'feat/x', 'foo.md', USER);
    expect(kindsOf()).toEqual(['lock-released']);
  });

  it('throws lock-not-held when the caller does not hold the lock', async () => {
    const git = makeGit();
    const locks = makeFileLocks('someone-else');
    const svc = makeFacade(git, locks, events);

    await expect(svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER)).rejects.toBeInstanceOf(
      VersionControlValidationError,
    );
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(locks.release).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('throws lock-not-held when the lock row is missing entirely (TTL expired + GC)', async () => {
    const git = makeGit();
    const locks = {
      ...makeFileLocks(USER.id),
      get: vi.fn().mockResolvedValue(null),
    } as unknown as FileLockService;
    const svc = makeFacade(git, locks, events);

    await expect(svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER)).rejects.toBeInstanceOf(
      VersionControlValidationError,
    );
    expect(git.commitFile).not.toHaveBeenCalled();
  });

  it('surfaces a lock-release failure, and announces nothing', async () => {
    const git = makeGit();
    const locks = {
      ...makeFileLocks(USER.id),
      release: vi.fn().mockRejectedValue(new Error('db connection lost')),
    } as unknown as FileLockService;
    const svc = makeFacade(git, locks, events);
    svc.changesFollowTheQueue(() => true);

    await expect(svc.releaseLock('ws-1', 'feat/x', 'foo.md', USER)).rejects.toThrow(/db connection lost/);

    expect(locks.release).toHaveBeenCalledTimes(1);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    // The lock is still held: a `lock-released` would lie to every session.
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("a bot's release is anyone's: no commit, nothing discarded, the lock dropped", async () => {
    const git = makeGit();
    const locks = makeFileLocks(USER.id);
    const svc = makeFacade(git, locks, events);

    await svc.releaseLock('ws-1', 'feat/x', 'foo.md', BOT_USER);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.discardPath).not.toHaveBeenCalled();
    expect(locks.release).toHaveBeenCalledTimes(1);
  });
});

describe('VersionControlService.releaseLockUntouched — drop the row, leave the disk alone', () => {
  let events: VersionControlEventBus;
  let emitSpy: MockInstance;

  beforeEach(() => {
    events = new VersionControlEventBus();
    emitSpy = vi.spyOn(events, 'emit');
  });

  it('releases the lock without committing or discarding, emits lock-released only', async () => {
    const git = makeGit();
    const locks = makeFileLocks(USER.id);
    const svc = makeFacade(git, locks, events);

    await svc.releaseLockUntouched('ws-1', 'feat/x', 'foo.md', USER);

    expect(locks.release).toHaveBeenCalledTimes(1);
    // The whole point: a prior save's dirty bytes on this path must survive
    // (no discard) without being committed as this caller's (no commit).
    expect(git.discardPath).not.toHaveBeenCalled();
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    expect(emitSpy.mock.calls.map((c) => (c[0] as { kind: string }).kind)).toEqual(['lock-released']);
  });

  it('no-ops (idempotent) when the caller does not hold the lock', async () => {
    const git = makeGit();
    const locks = makeFileLocks('someone-else');
    const svc = makeFacade(git, locks, events);

    await expect(
      svc.releaseLockUntouched('ws-1', 'feat/x', 'foo.md', USER),
    ).resolves.toBeUndefined();
    expect(locks.release).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
  });
});

describe('VersionControlService.releaseLockNoCommit', () => {
  let events: VersionControlEventBus;

  beforeEach(() => {
    events = new VersionControlEventBus();
  });

  it('discards the path and releases the lock', async () => {
    const git = makeGit();
    const emitSpy = vi.spyOn(events, 'emit');
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await svc.releaseLockNoCommit('ws-1', 'feat/x', 'foo.md', USER);

    expect(git.discardPath).toHaveBeenCalledWith('ws-1', 'foo.md');
    expect(emitSpy.mock.calls.map((c) => (c[0] as { kind: string }).kind)[0]).toBe('lock-released');
  });
});

describe('VersionControlService.commitChanges — a batch is committed and pushed before it answers', () => {
  let events: VersionControlEventBus;
  let emitSpy: MockInstance;

  beforeEach(() => {
    events = new VersionControlEventBus();
    emitSpy = vi.spyOn(events, 'emit');
  });

  const kindsOf = () => emitSpy.mock.calls.map((c) => (c[0] as { kind: string }).kind);

  it('commits the paths and pushes once, with no pull', async () => {
    const git = makeGit();
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    const change = await svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/b.md', 'kb/a.md']);

    expect(change).toBe(CHANGE);
    expect(git.commitChanges).toHaveBeenCalledWith('feat%2Fx', USER, 'batch', ['kb/b.md', 'kb/a.md']);
    expect(git.push).toHaveBeenCalledTimes(1);
    expect(git.pull).not.toHaveBeenCalled();
    expect(kindsOf()).toEqual([]);
  });

  it('pushes nothing when the batch changed nothing', async () => {
    const git = makeGit({ commitChanges: null });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    expect(await svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).toBeNull();
    expect(git.push).not.toHaveBeenCalled();
  });

  it('on a draft with no checkout bundles the saves instead, and commits nothing itself', async () => {
    const git = makeGit();
    const svc = makeFacade(git, makeFileLocks(USER.id), events);
    const bundle = vi.fn(async () => {});
    svc.bundleDraftsWith({ bundle, pending: async () => true, writesToStore: async () => true });

    expect(await svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).toBeNull();
    expect(bundle).toHaveBeenCalledWith('feat%2Fx', 'feat/x');
    expect(git.commitChanges).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
  });

  it('recovers from a non-fast-forward push via pull --rebase and one retry', async () => {
    const git = makeGit({ pushBehavior: 'nff' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await expect(svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).resolves.toBe(CHANGE);

    expect(git.pull).toHaveBeenCalledTimes(1);
    expect(git.push).toHaveBeenCalledTimes(2);
    expect(kindsOf()).not.toContain('git-sync-failed');
  });

  it('throws PushNeedsAgentResolutionError on an auth failure, without a pull, and raises the banner', async () => {
    const git = makeGit({ pushBehavior: 'auth-fail' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await expect(svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).rejects.toBeInstanceOf(
      PushNeedsAgentResolutionError,
    );
    expect(git.pull).not.toHaveBeenCalled();
    expect(git.push).toHaveBeenCalledTimes(1);
    expect(kindsOf()).toEqual(['git-sync-failed']);
  });

  it('throws PushNeedsAgentResolutionError when the pull --rebase itself fails', async () => {
    const git = makeGit({ pushBehavior: 'nff', pullBehavior: 'fail' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    const err = await svc
      .commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])
      .then(() => null)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
    expect((err as PushNeedsAgentResolutionError).branch).toBe('feat/x');
    expect(git.pull).toHaveBeenCalledTimes(1);
    expect(git.push).toHaveBeenCalledTimes(1);
    expect(kindsOf()).toEqual(['git-sync-failed']);
  });

  it('throws PushNeedsAgentResolutionError when the retry after the pull also fails (origin moved twice)', async () => {
    const git = makeGit({ pushBehavior: 'nff', pushAfterPullBehavior: 'fail' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await expect(svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).rejects.toBeInstanceOf(
      PushNeedsAgentResolutionError,
    );
    expect(git.pull).toHaveBeenCalledTimes(1);
    expect(git.push).toHaveBeenCalledTimes(2);
    expect(kindsOf()).toEqual(['git-sync-failed']);
  });

  it('a rebase CONFLICT on the recovery path raises the banner WITH its files, like the remote sync does', async () => {
    const git = makeGit({ pushBehavior: 'nff', pullBehavior: 'conflict' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await expect(svc.commitChanges('feat%2Fx', USER, 'batch', ['kb/a.md'])).rejects.toBeInstanceOf(
      PushNeedsAgentResolutionError,
    );
    const failed = emitSpy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
    expect(failed).toMatchObject({
      branch: 'feat/x',
      conflictedPaths: ['foo.md'],
      reason: syncConflictMessage('feat/x', ['foo.md']),
    });
  });
});

describe('VersionControlService — git-sync visibility events', () => {
  let events: VersionControlEventBus;
  let emitSpy: MockInstance;

  beforeEach(() => {
    events = new VersionControlEventBus();
    emitSpy = vi.spyOn(events, 'emit');
  });

  function kinds(): string[] {
    return emitSpy.mock.calls.map((c) => (c[0] as { kind: string }).kind);
  }

  it('stays silent while pushes succeed — the healthy path must not broadcast', async () => {
    // A push runs on every save. If the healthy case announced itself, every
    // keystroke-driven autosave would fan an event out to every session on
    // the branch to say that nothing happened.
    const svc = makeFacade(makeGit(), makeFileLocks(USER.id), events);

    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']);
    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']);

    expect(kinds()).toEqual([]);
  });

  it('carries the branch and a reason in words — never the git output — for the banner', async () => {
    const svc = makeFacade(
      makeGit({ pushBehavior: 'auth-fail' }),
      makeFileLocks(USER.id),
            events,
    );

    await expect(svc.commitChanges('feat%2Fx', USER, 'batch', ['foo.md'])).rejects.toBeInstanceOf(
      PushNeedsAgentResolutionError,
    );
    expect(emitSpy.mock.calls[0][0]).toMatchObject({
      kind: 'git-sync-failed',
      workspaceId: 'feat/x',
      branch: 'feat/x',
    });
    // The kind of failure survives; git's own text stays in the server log.
    const { reason } = emitSpy.mock.calls[0][0] as { reason: string };
    expect(reason).toBe("The repository host did not accept this server's credentials.");
    expect(reason).not.toContain('Authentication failed');
  });

  it('re-announces on every failure, so a session joining mid-outage still learns of it', async () => {
    // The banner has no other way in: a client that connects after the first
    // failure missed the only event that would have told it.
    // `pushAfterPullBehavior` is what the shared mock serves from the second
    // push onward, so failing it too is how one broken remote is simulated
    // across repeated saves rather than just the first.
    const svc = makeFacade(
      makeGit({ pushBehavior: 'auth-fail', pushAfterPullBehavior: 'fail' }),
      makeFileLocks(USER.id),
            events,
    );

    for (let i = 0; i < 2; i += 1) {
      await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']).catch(() => undefined);
    }

    expect(kinds()).toEqual(['git-sync-failed', 'git-sync-failed']);
  });

  it('emits git-sync-recovered once when a push finally lands, then goes quiet again', async () => {
    const git = makeGit({ pushBehavior: 'auth-fail' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);
    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']).catch(() => undefined);
    expect(kinds()).toEqual(['git-sync-failed']);

    // Same service instance — the failing/healthy state is per-workspace and
    // lives on it, so recovery has to be observed through the same object;
    // the remote comes back by the stub's behaviour changing.
    git.behave({ pushBehavior: 'ok' });

    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']);
    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']);

    // Recovery announced exactly once; the second healthy push says nothing.
    expect(kinds()).toEqual([
      'git-sync-failed',
      'git-sync-recovered',
    ]);
  });

  it('clears a failure recorded under the encoded id when the decoded id recovers', async () => {
    // HTTP routes hand the service Express-decoded ids (user/feat); internal
    // callers hand the encoded form (user%2Ffeat). The tracker must treat
    // them as one workspace, or a failure recorded by one caller can never
    // be cleared by the other's success and the banner sticks forever.
    const git = makeGit({ pushBehavior: 'auth-fail', pushAfterPullBehavior: 'fail' });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);
    await svc.commitChanges('user%2Ffeat', USER, 'batch', ['foo.md']).catch(() => undefined);

    git.behave({ pushBehavior: 'ok', pushAfterPullBehavior: 'ok' });
    await svc.commitChanges('user/feat', USER, 'batch', ['foo.md']);

    const sync = emitSpy.mock.calls
      .map((c) => c[0] as { kind: string; workspaceId: string })
      .filter((e) => e.kind.startsWith('git-sync'));
    // Both events carry the canonical (decoded) id, and the recovery fired.
    expect(sync).toEqual([
      expect.objectContaining({ kind: 'git-sync-failed', workspaceId: 'user/feat' }),
      expect.objectContaining({ kind: 'git-sync-recovered', workspaceId: 'user/feat' }),
    ]);
  });

  it('tracks workspaces independently — one recovering neither clears nor suppresses another', async () => {
    const failing = { pushBehavior: 'auth-fail', pushAfterPullBehavior: 'fail' } as const;
    const git = makeGit(failing);
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    // Both workspaces broken.
    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']).catch(() => undefined);
    git.behave(failing);
    await svc.commitChanges('ws-2', USER, 'batch', ['bar.md']).catch(() => undefined);

    // ws-1 recovers; ws-2 is still broken and must (a) not be cleared by
    // ws-1's recovery and (b) still announce its own next failure.
    git.behave({ pushBehavior: 'ok', pushAfterPullBehavior: 'ok' });
    await svc.commitChanges('ws-1', USER, 'batch', ['foo.md']);
    git.behave(failing);
    await svc.commitChanges('ws-2', USER, 'batch', ['bar.md']).catch(() => undefined);

    expect(
      emitSpy.mock.calls.map((c) => [
        (c[0] as { kind: string }).kind,
        (c[0] as { workspaceId: string }).workspaceId,
      ]),
    ).toEqual([
      ['git-sync-failed', 'ws-1'],
      ['git-sync-failed', 'ws-2'],
      ['git-sync-recovered', 'ws-1'],
      ['git-sync-failed', 'ws-2'],
    ]);
  });
});

describe('VersionControlService.updateFromRemote — a pull conflict is thrown, and nothing is queued for it', () => {
  const CONFLICT = new PullRebaseConflictError(
    primaryBranch('main'),
    ['PR-Overviews/PR-7.html', 'other.md'],
    'git rebase failed: could not apply 0d7b463',
  );

  function makeConflictingGit(err: unknown): GitService {
    return {
      pull: vi.fn().mockRejectedValue(err),
      push: vi.fn(),
      commitFile: vi.fn(),
    } as unknown as GitService;
  }

  it('rethrows the conflict as it came, and commits or pushes nothing', async () => {
    const git = makeConflictingGit(CONFLICT);
    const svc = makeFacade(git, makeFileLocks(USER.id), new VersionControlEventBus());

    await expect(svc.updateFromRemote(primaryBranch('main'))).rejects.toBe(CONFLICT);
    expect(git.push).not.toHaveBeenCalled();
    // What the caller is answered (a 409) promises no recovery: nothing is queued for it.
    expect(CONFLICT.status).toBe(409);
    expect(CONFLICT.message).not.toMatch(/recovery|queued/i);
    expect(CONFLICT.message).toContain('PR-Overviews/PR-7.html, other.md');
    expect(git.commitFile).not.toHaveBeenCalled();
  });

  it('rethrows a pull failure that is not a conflict (a transient fetch error) as it came', async () => {
    const transient = new Error('git fetch failed: could not resolve host');
    const svc = makeFacade(makeConflictingGit(transient), makeFileLocks(USER.id), new VersionControlEventBus());

    await expect(svc.updateFromRemote(primaryBranch('main'))).rejects.toBe(transient);
  });
});

describe('VersionControlService.updateFromRemote — the tree-change announcement', () => {
  /**
   * The announcement under test is what keeps the DEFAULT branch's catalog
   * caches (skills, tool manuals, plugin index) honest: a pull is the one way
   * a tree changes without passing the write routes, so `pullWorkspace` owes
   * the process an `fs-tree-changed` — and owes it ONLY when the pull moved
   * HEAD, on the default branch, after the pull resolved. Asserted through
   * `updateFromRemote`, the public verb that wraps `pullWorkspace`.
   */
  const DEFAULT_WS = primaryBranch('target-company-state'); // == the test env's DEFAULT_BRANCH

  function makePullingGit(result: { treeChanged: boolean } | Error): {
    git: GitService;
    pullSettled: () => boolean;
  } {
    let settled = false;
    const git = {
      pull: vi.fn().mockImplementation(async () => {
        // A microtask gap, so an emit issued before the await would be
        // observably premature rather than coincidentally ordered.
        await Promise.resolve();
        settled = true;
        if (result instanceof Error) throw result;
        return result;
      }),
    } as unknown as GitService;
    return { git, pullSettled: () => settled };
  }

  function treeChangedEvents(emitSpy: MockInstance): unknown[] {
    return emitSpy.mock.calls
      .map((c) => c[0] as { kind: string })
      .filter((e) => e.kind === 'fs-tree-changed');
  }

  it('emits fs-tree-changed for the default workspace once the pull has changed the tree', async () => {
    const events = new VersionControlEventBus();
    const emitSpy = vi.spyOn(events, 'emit');
    const { git, pullSettled } = makePullingGit({ treeChanged: true });
    let settledAtEmit: boolean | undefined;
    emitSpy.mockImplementation((payload) => {
      settledAtEmit = pullSettled();
      return { ...payload, id: 1, at: new Date().toISOString() } as ReturnType<VersionControlEventBus['emit']>;
    });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await svc.updateFromRemote(DEFAULT_WS);

    expect(treeChangedEvents(emitSpy)).toEqual([
      { kind: 'fs-tree-changed', workspaceId: DEFAULT_WS, branch: DEFAULT_WS },
    ]);
    // After the pull RESOLVED — an emit for a pull that later failed would
    // make other clients refetch a tree that never changed.
    expect(settledAtEmit).toBe(true);
  });

  it('stays silent when the pull found nothing new (treeChanged: false)', async () => {
    const events = new VersionControlEventBus();
    const emitSpy = vi.spyOn(events, 'emit');
    const { git } = makePullingGit({ treeChanged: false });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await svc.updateFromRemote(DEFAULT_WS);

    // An "already up to date" sync must not drop the catalogs or make every
    // attached browser refetch its file tree.
    expect(treeChangedEvents(emitSpy)).toEqual([]);
  });

  it('stays silent for a non-default workspace even when the tree changed', async () => {
    const events = new VersionControlEventBus();
    const emitSpy = vi.spyOn(events, 'emit');
    const { git } = makePullingGit({ treeChanged: true });
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await svc.updateFromRemote(encodeURIComponent('alice/draft'));

    expect(treeChangedEvents(emitSpy)).toEqual([]);
  });

  it('stays silent when the pull throws', async () => {
    const events = new VersionControlEventBus();
    const emitSpy = vi.spyOn(events, 'emit');
    const { git } = makePullingGit(new Error('git fetch failed: could not resolve host'));
    const svc = makeFacade(git, makeFileLocks(USER.id), events);

    await expect(svc.updateFromRemote(DEFAULT_WS)).rejects.toThrow();

    expect(treeChangedEvents(emitSpy)).toEqual([]);
  });
});

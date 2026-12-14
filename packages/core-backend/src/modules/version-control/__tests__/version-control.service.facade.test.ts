import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testKbContext } from '../../../__tests__/kb-context.js';
import type {
  AuthUser,
  ChangeInput,
} from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import type { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { FileLockService } from '../file-lock.service.js';
import { PendingCommitsService, type PendingCommit } from '../pending-commits.service.js';
import { PendingCommitsWorker } from '../pending-commits.worker.js';
import { HttpCommunicationProtocol } from '@utcp/http';
import { VersionControlService } from '../version-control.service.js';
import type { ChangeRequestOpenedEvent, IChangeRequestHooks } from '../change-request-hooks.js';
import {
  ChangeRequestConflictsError,
  OpenChangeRequestBlocksMergeError,
  PullRebaseConflictError,
  PushNeedsAgentResolutionError,
  VersionControlDomainError,
  VersionControlValidationError,
} from '../../../shared/domain-errors.js';
import type { VersionControlEventBus } from '../event-bus.js';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
import type { Database } from '../../database/index.js';
import { openChangeGate } from '../../../__tests__/open-change-gate.js';
import { ReadOnBranchDeniedError } from '../read-on-branch.js';
import { PushAccessRefusedError } from '../../access-model/index.js';
import { hashEmail } from '../../../shared/email-identity.js';

// `deleteBranch`'s open-request guard is the only DB touch these tests
// exercise. The stub ANSWERS FROM THE WHERE-CLAUSE rather than returning the
// rows unfiltered — a guard that dropped the `state = 'open'` filter or asked
// about only one branch end used to pass these tests anyway, because any row
// came back regardless of the predicate.
//
// The evaluator walks the drizzle condition tree (duck-typing the
// SQL/Column/Param/StringChunk shapes) and evaluates it against the row:
// an `eq(column, value)` leaf compares the row's field, and a node combines
// its children with whichever connector its literal chunks carry (`and` /
// `or` — drizzle nests them, so one node never mixes both).
function rowMatches(cond: unknown, row: Record<string, unknown>): boolean {
  // snake_case column → camelCase row field (the stubs carry row objects in
  // the service's own field names).
  const field = (col: string) => col.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
  const evalNode = (node: unknown): boolean => {
    const chunks = (node as { queryChunks?: unknown[] }).queryChunks;
    if (!Array.isArray(chunks)) return true;
    const results: boolean[] = [];
    let anyOr = false;
    let pendingColumn: string | null = null;
    for (const c of chunks) {
      if (!c || typeof c !== 'object') continue;
      if ('queryChunks' in c) {
        results.push(evalNode(c));
      } else if ('name' in c && 'keyAsName' in c) {
        pendingColumn = String((c as { name: unknown }).name);
      } else if ('encoder' in c && 'value' in c) {
        if (pendingColumn !== null) {
          results.push(row[field(pendingColumn)] === (c as { value: unknown }).value);
          pendingColumn = null;
        }
      } else if ('value' in c) {
        if (String((c as { value: unknown }).value).includes(' or ')) anyOr = true;
      }
    }
    // A node this walker cannot decompose (`inArray`, `isNull`, a future
    // rewrite of the query) must NOT read as a match — `true` here would be
    // the permissive direction, returning rows the real query excludes and
    // masking exactly the guard regressions these tests exist to catch.
    if (results.length === 0) return false;
    return anyOr ? results.some(Boolean) : results.every(Boolean);
  };
  return evalNode(cond);
}

function makeDb(rows: Record<string, unknown>[] = []): Database {
  let lastWhere: unknown;
  const chain = {
    select: vi.fn(() => chain),
    from: vi.fn(() => chain),
    where: vi.fn((cond: unknown) => {
      lastWhere = cond;
      return chain;
    }),
    limit: vi.fn(async () => rows.filter((r) => rowMatches(lastWhere, r))),
  };
  return chain as unknown as Database;
}

function makeWorkspaceService(): WorkspaceService {
  // Bare stub. `sweepOrphanedWorkspaces` is exercised as a fire-and-forget
  // side effect of `listBranches` — stub it so the delegation tests aren't
  // surprised by a missing method on the mock.
  return {
    getWorkspacePath: vi.fn().mockResolvedValue('/tmp/ws'),
    sweepOrphanedWorkspaces: vi.fn().mockResolvedValue({ removed: [] }),
    getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch) })),
    // Opened to be read: the same workspace, with no checkout asked for.
    openForReading: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch) })),
    ensureRemotesFetched: vi.fn().mockResolvedValue(undefined),
    hasBootstrappedWorkspace: vi.fn().mockResolvedValue(false),
    deleteWorkspace: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorkspaceService;
}

function makeFileLockService(): FileLockService {
  // Stub returns "lock not held" defaults. Lock tests run against the real
  // service with a stubbed DB; the facade-level tests verify delegation only.
  return {
    acquire: vi.fn().mockResolvedValue({
      acquired: true,
      lock: { branch: 'b', path: 'p', holderUserId: 'u', holderName: 'U', acquiredAt: '', lastHeartbeatAt: '', expiresAt: '' },
    }),
    heartbeat: vi.fn(),
    release: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    hasAnyActive: vi.fn().mockResolvedValue(false),
  } as unknown as FileLockService;
}

function makePendingCommits(): PendingCommitsService {
  // Stub — the facade-level tests verify delegation only; queue-side
  // behavior is covered by `pending-commits.service.test.ts`.
  return {
    enqueue: vi.fn().mockResolvedValue(undefined),
    enqueueIfAbsent: vi.fn().mockResolvedValue(true),
    claimNext: vi.fn().mockResolvedValue(null),
    markSucceeded: vi.fn().mockResolvedValue(undefined),
    markTransientFailure: vi.fn().mockResolvedValue(undefined),
    markRecoveryStarted: vi.fn().mockResolvedValue(undefined),
    markNeedsAttention: vi.fn().mockResolvedValue(undefined),
    listNeedsAttention: vi.fn().mockResolvedValue([]),
    countPending: vi.fn().mockResolvedValue(0),
    queuedOnBranch: vi.fn().mockResolvedValue({ queued: 0, stuck: [], needsAttention: null }),
    hasAnyForWorkspace: vi.fn().mockResolvedValue(false),
    startupReconcile: vi.fn().mockResolvedValue(undefined),
  } as unknown as PendingCommitsService;
}

function makeAccessControl(): IAccessControl {
  // Stub returns an all-allow map for the rejection broaden path; the
  // delegation-style tests don't exercise that branch.
  return {
    isAdmin: vi.fn().mockResolvedValue(false),
    canWrite: vi.fn().mockResolvedValue(false),
    canWriteBatch: vi.fn().mockResolvedValue(new Map()),
    canRead: vi.fn().mockResolvedValue(true),
    canReadBatch: vi.fn().mockResolvedValue(new Map()),
    eligibleReaders: vi.fn().mockResolvedValue({ restricted: false, roles: [], users: [] }),
    canDownload: vi.fn().mockResolvedValue(false),
    canOwner: vi.fn().mockResolvedValue(false),
    eligibleOwners: vi.fn().mockResolvedValue({ roles: [], users: [] }),
    eligibleDownloaders: vi.fn().mockResolvedValue({ roles: [], users: [] }),
    eligibleWriters: vi.fn().mockResolvedValue({ roles: [], users: [] }),
    eligibleWriterEmails: vi.fn().mockResolvedValue(new Map()),
    eligibleOwnerEmails: vi.fn().mockResolvedValue(new Map()),
    grantSources: vi.fn().mockResolvedValue({}),
    findEmailByHash: vi.fn().mockResolvedValue(null),
    kbPrincipals: vi.fn().mockResolvedValue({ roles: [], groups: [], plugins: [], people: [] }),
    eligibleWritersForPaths: vi.fn().mockResolvedValue(new Map()),
    eligibleOwnersForPaths: vi.fn().mockResolvedValue(new Map()),
  } as unknown as IAccessControl;
}

/**
 * The facade exists only to delegate — these tests pin down that contract.
 * For each backed method we verify (a) the right underlying call is made
 * with the right arguments, (b) the underlying return propagates back.
 *
 * Cache invalidation (`PullRequestService.invalidateDetailCache`) is part
 * of the facade contract for mutating change-request methods — without it
 * the legacy 30s detail cache would mask just-applied changes. Each mutating
 * test re-asserts the invalidation fires exactly once for the right PR.
 */
function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: overrides.id ?? 'u1',
    email: overrides.email ?? 'alice@example.com',
    name: overrides.name ?? 'Alice',
    avatarUrl: overrides.avatarUrl,
  };
}

function makeGit(): GitService {
  return {
    status: vi.fn(),
    listBranches: vi.fn(),
    createBranch: vi.fn(),
    switchBranch: vi.fn(),
    deleteBranch: vi.fn(async () => ({ lastCommit: null })),
    forkCurrentToDraft: vi.fn(),
    discardChanges: vi.fn(),
    commit: vi.fn(),
    push: vi.fn(),
    fetch: vi.fn(),
    pull: vi.fn().mockResolvedValue({ treeChanged: true }),
    diffStat: vi.fn(),
    pendingChanges: vi.fn(),
    resolveForkBase: vi.fn(),
    logForFile: vi.fn(),
    diffFileAtCommit: vi.fn(),
    diffFileBetweenBranches: vi.fn(),
    workingStatus: vi.fn(),
    diffFileWorking: vi.fn(),
    mergeFromOrigin: vi.fn(),
    commitFile: vi.fn(),
    commitChanges: vi.fn().mockResolvedValue(null),
    readFileAtRef: vi.fn().mockResolvedValue(null),
    // The base branch of a request names a commit, unless a case says it does not.
    commitAtRef: vi.fn().mockResolvedValue('base-sha'),
  } as unknown as GitService;
}

function makePrs(): PullRequestService {
  return {
    listOpenPrs: vi.fn(),
    listPrsAuthoredBy: vi.fn(),
    listPrsForOwnerEmail: vi.fn(),
    getPr: vi.fn(),
    getPrDetail: vi.fn(),
    invalidateDetailCache: vi.fn(),
    setDetailEnricher: vi.fn(),
    // No public address configured: the in-app path, with its note.
    linkFor: vi.fn((number: number) => ({ url: `/change-requests/${number}`, urlNote: 'Set PUBLIC_FRONTEND_URL to get absolute links.' })),
  } as unknown as PullRequestService;
}

function makeChangeRequestReview(): IChangeRequestReviewService {
  return {
    getApprovalStates: vi.fn(),
    approveFile: vi.fn(),
    unapproveFile: vi.fn(),
    evaluateMergeGate: vi.fn(),
    mergePr: vi.fn(),
    cancelPr: vi.fn(),
  } as unknown as IChangeRequestReviewService;
}

describe('VersionControlService — branch delegation', () => {
  it('listBranches delegates to git.listBranches', async () => {
    const git = makeGit();
    const branches = [{ name: primaryBranch('main'), isCurrent: true, isProtected: true, hasRemote: true }];
    (git.listBranches as ReturnType<typeof vi.fn>).mockResolvedValue(branches);

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.listBranches(primaryWorkspaceId('w1'))).resolves.toBe(branches);
    // listBranches(workspaceId, opts?) forwards opts — undefined when omitted.
    expect(git.listBranches).toHaveBeenCalledWith(primaryWorkspaceId('w1'), undefined);
  });

  it('createBranch forwards fromBase when provided', async () => {
    const git = makeGit();
    (git.createBranch as ReturnType<typeof vi.fn>).mockResolvedValue({ name: primaryBranch('feat') });

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await svc.createBranch(primaryWorkspaceId('w1'), 'feat', primaryBranch('current-company-state'));
    expect(git.createBranch).toHaveBeenCalledWith(primaryWorkspaceId('w1'), primaryBranch('feat'), primaryBranch('current-company-state'));
  });

  it('branchStatus delegates to git.status (rename only — same payload)', async () => {
    const git = makeGit();
    const status = { branch: primaryBranch('main'), isDirty: false, hasUpstream: true, unpushedCommits: 0, conflicted: [], unmergedFromUpstream: false };
    (git.status as ReturnType<typeof vi.fn>).mockResolvedValue(status);

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.branchStatus(primaryWorkspaceId('w1'))).resolves.toBe(status);
    expect(git.status).toHaveBeenCalledWith(primaryWorkspaceId('w1'));
  });
});

describe('VersionControlService.updateBranch', () => {
  const user = { id: 'u1', email: 'ada@x.io', name: 'Ada' };
  /** A git double whose merge answers `outcome`, with the source on the remote. */
  const gitThatMerges = (outcome: unknown) => {
    const git = makeGit();
    (git as unknown as { remoteBranchExists: unknown }).remoteBranchExists = vi.fn().mockResolvedValue(true);
    (git as unknown as { mergeIntoBranch: unknown }).mergeIntoBranch = vi.fn().mockResolvedValue(outcome);
    return git;
  };
  const build = (git: GitService, pending = makePendingCommits()) =>
    new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), pending, testKbContext(), openChangeGate());

  it('refuses a protected branch before asking git anything', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] });
    const err = await build(git).updateBranch(primaryBranch('target-company-state'), user).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VersionControlDomainError);
    expect((err as VersionControlDomainError).status).toBe(403);
    expect((err as VersionControlDomainError).payload).toMatchObject({ kind: 'protected-update-target' });
    expect((git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
  });

  it('refuses an update that would land an open change request from `from` into the draft, as the merge tool refuses it', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: primaryBranch('target-company-state'), resolvedPaths: [] });
    const open = [{ number: 5, sourceBranch: primaryBranch('target-company-state'), targetBranch: primaryBranch('ada/draft'), state: 'open' }];
    const svc = new VersionControlService(makeDb(open), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    const err = await svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, payload: { kind: 'open-change-request-blocks-merge', number: 5 } });
    expect((git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch).not.toHaveBeenCalled();

    // The other direction — the draft's own request, open INTO `from` — is
    // how a draft under review stays current: never blocked.
    const reverse = [{ number: 6, sourceBranch: primaryBranch('ada/draft'), targetBranch: primaryBranch('target-company-state'), state: 'open' }];
    const syncing = new VersionControlService(makeDb(reverse), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    expect(await syncing.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') })).toMatchObject({ kind: 'merged' });
  });

  /**
   * A merge that signals when the git layer is entered and finishes only when
   * released: what the lock tests hold the workspace with. No timing — the
   * test waits for the signal, never for a clock.
   */
  const heldMerge = (sha: string) => {
    let enter: () => void = () => {};
    let release: () => void = () => {};
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const merge = () =>
      new Promise((resolve) => {
        release = () => resolve({ kind: 'merged', sha, from: primaryBranch('target-company-state'), resolvedPaths: [] });
        enter();
      });
    return { merge, entered, release: () => release() };
  };
  /** Every settled promise has run its continuations: a macrotask boundary, not a guess at a duration. */
  const settled = () => new Promise<void>((r) => setImmediate(r));

  it("holds the draft's lifecycle key around the merge, as the merge tool does, so nothing opens a request or recreates the branch mid-merge", async () => {
    const git = gitThatMerges(null);
    const held = heldMerge('m');
    (git as unknown as { mergeIntoBranch: unknown }).mergeIntoBranch = vi.fn(held.merge);
    (git.createBranch as ReturnType<typeof vi.fn>).mockResolvedValue({ name: primaryBranch('ada/draft') });
    const svc = build(git);
    const order: string[] = [];
    const updating = svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') }).then((o) => { order.push('merged'); return o; });
    await held.entered;
    const creating = svc.createBranch(primaryWorkspaceId('ada/draft'), primaryBranch('ada/draft')).then(() => { order.push('created'); });
    // Without the key, the create (a resolved double) would be done by now.
    await settled();
    expect(order).toEqual([]);
    held.release();
    expect(await updating).toMatchObject({ kind: 'merged' });
    await creating;
    expect(order).toEqual(['merged', 'created']);
  });

  it("takes no key on a protected `from`: two drafts refreshing from the default branch do not wait on each other", async () => {
    const git = gitThatMerges(null);
    const held = heldMerge('m');
    const merges: string[] = [];
    (git as unknown as { mergeIntoBranch: unknown }).mergeIntoBranch = vi.fn((workspaceId: string) => {
      merges.push(workspaceId);
      return workspaceId === primaryWorkspaceId('ada/draft')
        ? held.merge()
        : Promise.resolve({ kind: 'merged', sha: 'n', from: primaryBranch('target-company-state'), resolvedPaths: [] });
    });
    const svc = build(git);
    const first = svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') });
    await held.entered;
    // The second draft's refresh from the same protected branch completes
    // while the first still holds its merge (a key on `from` would hang it).
    expect(await svc.updateBranch(primaryWorkspaceId('bob/draft'), user, { from: primaryBranch('target-company-state') })).toMatchObject({ kind: 'merged', sha: 'n' });
    expect(merges).toEqual([primaryWorkspaceId('ada/draft'), primaryWorkspaceId('bob/draft')]);
    held.release();
    expect(await first).toMatchObject({ kind: 'merged', sha: 'm' });
  });

  it('merges the named branch into the draft as the user, published inside the merge\'s own reservation', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'merge-1', from: primaryBranch('target-company-state'), resolvedPaths: ['A.md'] });
    const svc = build(git);
    const resolutions = [{ path: 'A.md', content: 'resolved\n' }];
    const outcome = await svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state'), resolutions });
    expect(outcome).toEqual({ kind: 'merged', sha: 'merge-1', from: primaryBranch('target-company-state'), resolvedPaths: ['A.md'] });
    const merge = (git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch;
    expect(merge).toHaveBeenCalledWith(
      primaryWorkspaceId('ada/draft'),
      primaryBranch('ada/draft'),
      primaryBranch('target-company-state'),
      user,
      expect.objectContaining({ subject: 'Merge target-company-state into ada/draft', resolutions, publish: expect.any(Function) }),
    );
    expect((merge.mock.calls[0] as unknown[])[4]).toMatchObject({ body: expect.stringContaining('A.md') });
    // The git layer publishes while it still holds the workspace; no second push from here.
    expect(git.push).not.toHaveBeenCalled();
  });

  it("publishes through the one push policy every version-control push takes, over the merge's own moves", async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: primaryBranch('target-company-state'), resolvedPaths: [] });
    await build(git).updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') });
    const merge = (git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch;
    type Ops = { push: () => Promise<void>; pullRebase: () => Promise<{ treeChanged: boolean }> };
    const { publish } = (merge.mock.calls[0] as unknown[])[4] as { publish: (ops: Ops) => Promise<void> };

    // A rejection: replayed onto the moved branch (the merge kept) and pushed again.
    const push = vi.fn().mockRejectedValueOnce(new Error('! [rejected] non-fast-forward')).mockResolvedValue(undefined);
    const pullRebase = vi.fn().mockResolvedValue({ treeChanged: true });
    await publish({ push, pullRebase });
    expect(push).toHaveBeenCalledTimes(2);
    expect(pullRebase).toHaveBeenCalledTimes(1);
    // The workspace's own reserved moves are never taken from here: the merge holds the workspace.
    expect(git.push).not.toHaveBeenCalled();
    expect(git.pull).not.toHaveBeenCalled();

    // A replay that conflicts: the hand-off every refused share answers with,
    // naming the branch — no single file is at issue — and never a conflicted
    // path, which the caller may not be allowed to see.
    const conflict = new PullRebaseConflictError(primaryBranch('ada/draft'), ['Secret/Plan.md'], 'replay conflicted');
    const diverged = await publish({
      push: vi.fn().mockRejectedValue(new Error('! [rejected] non-fast-forward')),
      pullRebase: vi.fn().mockRejectedValue(conflict),
    }).catch((e: unknown) => e);
    expect(diverged).toBeInstanceOf(PushNeedsAgentResolutionError);
    expect(diverged as PushNeedsAgentResolutionError).toMatchObject({ branch: primaryBranch('ada/draft'), path: primaryBranch('ada/draft'), cause: 'diverged' });
    expect((diverged as Error).message).not.toContain('Secret/Plan.md');
    expect(JSON.stringify((diverged as VersionControlDomainError).payload)).not.toContain('Secret/Plan.md');

    // A host that refuses: the same hand-off, `refused`, no replay attempted.
    const untouched = vi.fn();
    const refused = await publish({ push: vi.fn().mockRejectedValue(new Error('remote: permission denied')), pullRebase: untouched }).catch(
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(PushNeedsAgentResolutionError);
    expect(refused as PushNeedsAgentResolutionError).toMatchObject({ branch: primaryBranch('ada/draft'), path: primaryBranch('ada/draft'), cause: 'refused' });
    expect(untouched).not.toHaveBeenCalled();
  });

  it('authorizes each resolution inside the merge: readable on both branches as fetched, and the draft write rule every save takes', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: primaryBranch('target-company-state'), resolvedPaths: ['A.md'] });
    const access = makeAccessControl();
    const gate = openChangeGate();
    const asked: unknown[][] = [];
    gate.assertMayChange = async (...args: unknown[]) => {
      asked.push(args);
    };
    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), access, makeFileLockService(), makePendingCommits(), testKbContext(), gate);
    await svc.updateBranch(primaryWorkspaceId('ada/draft'), user, {
      from: primaryBranch('target-company-state'),
      resolutions: [{ path: 'knowledge-base/A.md', content: 'x' }, { path: 'B.md', choose: 'theirs' }],
    });
    const merge = (git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch;
    const opts = (merge.mock.calls[0] as unknown[])[4] as { authorizeResolutions: (m: unknown) => Promise<void> };
    await opts.authorizeResolutions({ ours: 'o', theirs: 't' });
    // Read by the live rules, which are the same on both branches, then the change gate.
    expect(access.canRead).toHaveBeenCalledWith(primaryWorkspaceId('ada/draft'), 'ada@x.io', 'A.md');
    // The gate takes the workspace path, as every save hands it one — a
    // repository-relative path would read as outside the knowledge base.
    expect(asked).toEqual([[primaryWorkspaceId('ada/draft'), 'ada@x.io', 'knowledge-base/A.md', 'file'], [primaryWorkspaceId('ada/draft'), 'ada@x.io', 'knowledge-base/B.md', 'file']]);

    // Not readable: refused before the change gate is asked.
    (access.canRead as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    asked.length = 0;
    await expect(opts.authorizeResolutions({ ours: 'o', theirs: 't' })).rejects.toBeInstanceOf(ReadOnBranchDeniedError);
    expect(asked).toEqual([]);
  });

  it('takes the draft\'s own shared state when no source is named, and publishes nothing on conflicts', async () => {
    const conflicts = { kind: 'conflicts', from: primaryBranch('ada/draft'), mergeBase: 'b', ours: 'o', theirs: 't', files: [], unresolved: ['A.md'] };
    const git = gitThatMerges(conflicts);
    const outcome = await build(git).updateBranch(primaryWorkspaceId('ada/draft'), user);
    expect(outcome).toBe(conflicts);
    const merge = (git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch;
    expect(merge).toHaveBeenCalledWith(primaryWorkspaceId('ada/draft'), primaryBranch('ada/draft'), primaryBranch('ada/draft'), user, expect.objectContaining({ resolutions: [] }));
    expect(git.push).not.toHaveBeenCalled();
  });

  it('answers pending-commits, merging nothing, while writes on the source are still being committed', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] });
    const pending = makePendingCommits();
    (pending.queuedOnBranch as ReturnType<typeof vi.fn>).mockImplementation(async (branch: string) =>
      branch === primaryBranch('target-company-state') ? { queued: 2, stuck: [], needsAttention: null } : { queued: 0, stuck: [], needsAttention: null },
    );
    const svc = build(git, pending);
    svc.mergeWaitForPendingCommits = { timeoutMs: 30, pollMs: 5 };
    const outcome = await svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') });
    expect(outcome).toMatchObject({ kind: 'pending-commits', branch: primaryBranch('target-company-state'), pending: 2 });
    expect((git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch).not.toHaveBeenCalled();
  });

  it("makes the draft's saves held in the database its commits before merging, and never bundles the protected source", async () => {
    const order: string[] = [];
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] });
    const merge = (git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch;
    merge.mockImplementation(async () => {
      order.push('merge');
      return { kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] };
    });
    const svc = build(git);
    svc.bundleDraftsWith({
      bundle: async (workspaceId, branch) => void order.push(`bundle ${branch} in ${workspaceId}`),
      pending: async () => false,
    });
    await svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') });
    expect(order).toEqual([`bundle ${primaryBranch('ada/draft')} in ${primaryWorkspaceId('ada/draft')}`, 'merge']);
  });

  it('merges nothing when the draft\'s saves held in the database cannot be made commits', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] });
    const svc = build(git);
    svc.bundleDraftsWith({
      bundle: async () => {
        throw new Error('the shared repository refused the push');
      },
      pending: async () => true,
    });
    await expect(svc.updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('target-company-state') })).rejects.toThrow('refused the push');
    expect((git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch).not.toHaveBeenCalled();
  });

  // Production fault: the refusal shows branch references instead of git names.
  it.fails('refuses a source the shared repository does not have', async () => {
    const git = gitThatMerges({ kind: 'merged', sha: 'm', from: 'x', resolvedPaths: [] });
    (git as unknown as { remoteBranchExists: unknown }).remoteBranchExists = vi.fn().mockResolvedValue(false);
    await expect(build(git).updateBranch(primaryWorkspaceId('ada/draft'), user, { from: primaryBranch('nobody/such') })).rejects.toThrow(/No branch named "nobody\/such"/);
    expect((git as unknown as { mergeIntoBranch: ReturnType<typeof vi.fn> }).mergeIntoBranch).not.toHaveBeenCalled();
  });
});

describe('VersionControlService — change delegation', () => {
  it('commitChange delegates to git.commit', async () => {
    const git = makeGit();
    const user = makeUser();
    const input: ChangeInput = { summary: 'tweak owner' };
    const commit = { sha: 'abc', authorName: 'Alice',   authorEmail: 'alice@example.com', subject: 'tweak owner', committedAt: '2026-01-01T00:00:00Z' };
    (git.commit as ReturnType<typeof vi.fn>).mockResolvedValue(commit);

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.commitChange(primaryWorkspaceId('w1'), user, input)).resolves.toBe(commit);
    expect(git.commit).toHaveBeenCalledWith(primaryWorkspaceId('w1'), user, input);
  });

  it('listChangesForFile clamps via the underlying git.logForFile', async () => {
    const git = makeGit();
    (git.logForFile as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await svc.listChangesForFile(primaryWorkspaceId('w1'), 'Knowledge/Foo.md', 5);
    expect(git.logForFile).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'Knowledge/Foo.md', 5);
  });

  it('compareFile delegates to git.diffFileBetweenBranches', async () => {
    const git = makeGit();
    (git.diffFileBetweenBranches as ReturnType<typeof vi.fn>).mockResolvedValue({ diff: '@@ diff', from: 'a1', to: 'b1' });

    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    // The caller's verdict travels down to the git layer, which asks it at
    // the pinned commits; those commits travel back with the diff.
    const authorize = vi.fn(async () => {});
    const compared = await svc.compareFile(primaryWorkspaceId('w1'), 'Foo.md', 'a', 'b', authorize);
    expect(compared).toEqual({ diff: '@@ diff', from: 'a1', to: 'b1' });
    expect(git.diffFileBetweenBranches).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'Foo.md', 'a', 'b', authorize);
  });
});

describe('VersionControlService — change request delegation + cache invalidation', () => {
  it('listChangeRequests forwards opts to prs.listOpenPrs', async () => {
    const prs = makePrs();
    (prs.listOpenPrs as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const svc = new VersionControlService(makeDb(), makeGit(), prs, makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await svc.listChangeRequests({ fresh: true });
    expect(prs.listOpenPrs).toHaveBeenCalledWith({ fresh: true });
  });

  it('approveFile invalidates the PR detail cache exactly once', async () => {
    const prs = makePrs();
    const changeRequestReview = makeChangeRequestReview();
    (changeRequestReview.approveFile as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const svc = new VersionControlService(makeDb(), makeGit(), prs, changeRequestReview, makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await svc.approveFile(7, 'Foo.md', makeUser(), [], 'sha', primaryBranch('main'), null, primaryWorkspaceId('w1'));
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(7);
    expect(prs.invalidateDetailCache).toHaveBeenCalledTimes(1);
  });

  it('rejectChangeRequest delegates to changeRequestReview.cancelPr', async () => {
    const prs = makePrs();
    const changeRequestReview = makeChangeRequestReview();
    (changeRequestReview.cancelPr as ReturnType<typeof vi.fn>).mockResolvedValue({ prNumber: 9, cancelledAt: 't' });
    // A caller holding no grant: not the author, not an admin, no files to own.
    const access = makeAccessControl();
    (access.canWrite as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    const svc = new VersionControlService(makeDb(), makeGit(), prs, changeRequestReview, makeWorkspaceService(), access, makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    const user = makeUser();
    await svc.rejectChangeRequest(9, user, 'open', null, primaryBranch('main'), primaryWorkspaceId('w1'));
    // Passed through unchanged: `cancelPr` is the one that refuses it.
    expect(changeRequestReview.cancelPr).toHaveBeenCalledWith(9, user, 'open', null, primaryBranch('main'), primaryWorkspaceId('w1'));
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(9);
  });

  // Reject and the title/description edit share ONE rule for who may decide a
  // request (`changeRequestDecisionGrant`); these pin reject's side of it.
  it('rejectChangeRequest lets the holder of write on every changed file close it as the author would', async () => {
    const prs = makePrs();
    (prs.getPrDetail as ReturnType<typeof vi.fn>).mockResolvedValue({ files: [{ path: 'a.md' }, { path: 'b.md' }] });
    const changeRequestReview = makeChangeRequestReview();
    (changeRequestReview.cancelPr as ReturnType<typeof vi.fn>).mockResolvedValue({ prNumber: 9, cancelledAt: 't' });
    const access = makeAccessControl();
    (access.canWrite as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    (access.canWriteBatch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([['a.md', true], ['b.md', true]]),
    );
    const workspaceService = makeWorkspaceService();

    const svc = new VersionControlService(makeDb(), makeGit(), prs, changeRequestReview, workspaceService, access, makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    const user = makeUser();
    await svc.rejectChangeRequest(9, user, 'open', 'someone-else', primaryBranch('main'), primaryWorkspaceId('w1'));
    expect(workspaceService.ensureRemotesFetched).toHaveBeenCalledWith(primaryWorkspaceId('w1'), { strict: true, force: true });
    expect(access.canWriteBatch).toHaveBeenCalledWith(primaryWorkspaceId('w1'), user.email, ['a.md', 'b.md']);
    expect(changeRequestReview.cancelPr).toHaveBeenCalledWith(9, user, 'open', hashEmail(user.email), primaryBranch('main'), primaryWorkspaceId('w1'));
  });

  it('rejectChangeRequest refuses with a worded 409 when origin cannot be fetched, never against a stale tree', async () => {
    const changeRequestReview = makeChangeRequestReview();
    const workspaceService = makeWorkspaceService();
    (workspaceService.ensureRemotesFetched as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
    const access = makeAccessControl();

    const svc = new VersionControlService(makeDb(), makeGit(), makePrs(), changeRequestReview, workspaceService, access, makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.rejectChangeRequest(9, makeUser(), 'open', 'someone-else', primaryBranch('main'), primaryWorkspaceId('w1'))).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('origin was unreachable'),
    });
    expect(access.isAdmin).not.toHaveBeenCalled();
    expect(changeRequestReview.cancelPr).not.toHaveBeenCalled();
  });

  it("rejectChangeRequest reads no grant for a request that is no longer open — cancelPr answers it", async () => {
    const changeRequestReview = makeChangeRequestReview();
    (changeRequestReview.cancelPr as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('already-applied'));
    const workspaceService = makeWorkspaceService();

    const svc = new VersionControlService(makeDb(), makeGit(), makePrs(), changeRequestReview, workspaceService, makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.rejectChangeRequest(9, makeUser(), 'merged', null, primaryBranch('main'), primaryWorkspaceId('w1'))).rejects.toThrow('already-applied');
    expect(workspaceService.ensureRemotesFetched).not.toHaveBeenCalled();
  });

  it('mergeChangeRequest wraps the underlying merge result in a "merged" outcome', async () => {
    const prs = makePrs();
    const changeRequestReview = makeChangeRequestReview();
    const mergeResult = { prNumber: 4, sha: 'abc', mergedAt: 't' };
    (changeRequestReview.mergePr as ReturnType<typeof vi.fn>).mockResolvedValue(mergeResult);
    (prs.getPr as ReturnType<typeof vi.fn>).mockResolvedValue({ branch: primaryBranch('alice/feat'), base: primaryBranch('main') });

    const git = makeGit();
    const workspaceService = makeWorkspaceService();
    const svc = new VersionControlService(makeDb(), git, prs, changeRequestReview, workspaceService, makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    // Conflicts are surfaced by the local merge inside `changeRequestReview.mergePr`
    // (mocked here), so there's no provider "mergeable" pre-check to stub.
    const outcome = await svc.mergeChangeRequest(
      4,
      makeUser(),
      'sha',
      [],
      'open',
      'PR title',
      primaryBranch('main'),
      primaryWorkspaceId('w1'),
      { bypass: true },
    );
    expect(outcome).toEqual({ kind: 'merged', result: mergeResult });
    // The target branch's workspace is pulled so it doesn't fall behind origin.
    expect(workspaceService.getOrCreateForBranch).toHaveBeenCalledWith(primaryBranch('main'));
    expect(git.pull).toHaveBeenCalledWith(primaryBranch('main'), {});
    expect(changeRequestReview.mergePr).toHaveBeenCalledWith(
      4,
      expect.objectContaining({ email: 'alice@example.com' }),
      'sha',
      [],
      'open',
      'PR title',
      primaryBranch('main'),
      primaryWorkspaceId('w1'),
      { bypass: true },
    );
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(4);
  });

  it('mergeChangeRequest still merges when the post-merge pull conflicts, and queues recovery on the TARGET workspace', async () => {
    const prs = makePrs();
    const changeRequestReview = makeChangeRequestReview();
    const mergeResult = { prNumber: 4, sha: 'abc', mergedAt: 't' };
    (changeRequestReview.mergePr as ReturnType<typeof vi.fn>).mockResolvedValue(mergeResult);
    (prs.getPr as ReturnType<typeof vi.fn>).mockResolvedValue({ branch: primaryBranch('alice/feat'), base: primaryBranch('main') });

    const git = makeGit();
    const conflict = new PullRebaseConflictError(
      primaryBranch('main'),
      // Deliberately unsorted — the representative row must be the smallest.
      ['b-second.md', 'a-first.md'],
      'git rebase failed: could not apply deadbee',
    );
    (git.pull as ReturnType<typeof vi.fn>).mockRejectedValue(conflict);
    const workspaceService = makeWorkspaceService();
    // Return an id that ISN'T derivable from the branch name, pinning that
    // the dispatch uses the id `getOrCreateForBranch` returned rather than
    // re-deriving it.
    (workspaceService.getOrCreateForBranch as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'resolved-target-ws',
    });
    const pending = makePendingCommits();
    const svc = new VersionControlService(makeDb(), git, prs, changeRequestReview, workspaceService, makeAccessControl(), makeFileLockService(), pending, testKbContext(), openChangeGate());

    const outcome = await svc.mergeChangeRequest(
      4, makeUser(), 'sha', [], 'open', 'PR title', primaryBranch('main'), primaryWorkspaceId('w1'), { bypass: true },
    );

    // The merge already landed on origin — a stuck target workspace must not
    // fail the response.
    expect(outcome).toEqual({ kind: 'merged', result: mergeResult });
    expect(pending.enqueueIfAbsent).toHaveBeenCalledTimes(1);
    expect(pending.enqueueIfAbsent).toHaveBeenCalledWith({
      workspaceId: 'resolved-target-ws',
      branch: primaryBranch('main'),
      path: 'a-first.md',
      authorEmail: 'alice@example.com',
      authorName: 'Alice',
    });
  });
});

describe('VersionControlService — file lock delegation', () => {
  it('acquireLock delegates to FileLockService.acquire', async () => {
    const fileLocks = makeFileLockService();
    const svc = new VersionControlService(makeDb(), makeGit(), makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), fileLocks, makePendingCommits(), testKbContext(), openChangeGate());
    await svc.acquireLock(primaryWorkspaceId('w1'), 'b', 'p', makeUser());
    expect(fileLocks.acquire).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'b', 'p', expect.objectContaining({ email: 'alice@example.com' }));
  });

  it('getLock delegates to FileLockService.get', async () => {
    const fileLocks = makeFileLockService();
    const svc = new VersionControlService(makeDb(), makeGit(), makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), fileLocks, makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.getLock(primaryWorkspaceId('w1'), 'b', 'p')).resolves.toBeNull();
    expect(fileLocks.get).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'b', 'p');
  });

  it('releaseLock enqueues a pending commit then drops the lock (no synchronous commit)', async () => {
    const git = makeGit();
    const fileLocks = makeFileLockService();
    // releaseLock guards on ownership via fileLocks.get — stub it to
    // return the caller's lock so the guard passes.
    (fileLocks.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      branch: 'feat', path: 'Foo.md', holderUserId: 'u1', holderName: 'Alice',
      acquiredAt: '', lastHeartbeatAt: '', expiresAt: '',
    });
    const pending = makePendingCommits();
    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), fileLocks, pending, testKbContext(), openChangeGate());
    await expect(svc.releaseLock(primaryWorkspaceId('w1'), 'feat', 'Foo.md', makeUser())).resolves.toBeUndefined();
    // No inline git work — the worker handles that out of band.
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(pending.enqueue).toHaveBeenCalledWith({
      workspaceId: primaryWorkspaceId('w1'),
      branch: 'feat',
      path: 'Foo.md',
      authorEmail: 'alice@example.com',
      authorName: 'Alice',
    });
    expect(fileLocks.release).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'feat', 'Foo.md', expect.any(Object));
  });

  it('deleteBranch refuses while the branch carries an open change request', async () => {
    const git = makeGit();
    // One open request rides the branch — deleting it would strand the request.
    // `sourceBranch` matters to the guard now: it decides whether the refusal
    // says "withdraw yours" (source) or names the other request's actors (target).
    const svc = new VersionControlService(makeDb([{ number: 7, sourceBranch: 'feat/x', targetBranch: 'dev', state: 'open' }]), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser())).rejects.toThrow(/open change request \(#7\)/);
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('deleteBranch refuses when an open request proposes INTO the branch (target end)', async () => {
    const git = makeGit();
    const svc = new VersionControlService(makeDb([{ number: 9, sourceBranch: 'other/y', targetBranch: 'feat/x', state: 'open' }]), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser())).rejects.toThrow(/proposes changes into/);
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('deleteBranch proceeds past a CLOSED request — the guard filters on state, not mere mention', async () => {
    const git = makeGit();
    const svc = new VersionControlService(makeDb([{ number: 7, sourceBranch: 'feat/x', targetBranch: 'dev', state: 'closed' }]), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser())).resolves.toBeUndefined();
    expect(git.deleteBranch).toHaveBeenCalled();
  });

  it('deleteBranch deletes when the branch has no open change request', async () => {
    const git = makeGit();
    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser())).resolves.toBeUndefined();
    expect(git.deleteBranch).toHaveBeenCalledWith(primaryWorkspaceId('w1'), 'feat/x', expect.objectContaining({ email: 'alice@example.com' }), undefined);
  });

  /**
   * The lifecycle lock is what keeps merge-time retirement from deleting a
   * branch mid-`openChangeRequest`. The full interleaving needs a real git
   * repo + DB; what IS unit-testable is the lock's contract — two operations
   * keyed on the same branch never overlap, the second fully waiting out the
   * first.
   */
  it('serialises same-branch lifecycle operations', async () => {
    const order: string[] = [];
    const git = makeGit();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    vi.mocked(git.deleteBranch)
      .mockImplementationOnce(async () => { order.push('first:start'); await gate; order.push('first:end'); return { lastCommit: null }; })
      .mockImplementationOnce(async () => { order.push('second'); return { lastCommit: null }; });
    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    const first = svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser());
    const second = svc.deleteBranch(primaryWorkspaceId('w1'), 'feat/x', makeUser());
    // Only release the gate once the first operation is provably inside its
    // critical section — otherwise a non-serialised second could sneak
    // through before 'first:start' and the assertion would not distinguish.
    await vi.waitFor(() => { expect(order).toContain('first:start'); });
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second']);
  });

  it('releaseLock refuses when the caller does not hold the lock', async () => {
    const git = makeGit();
    const fileLocks = makeFileLockService(); // default: get → null
    const svc = new VersionControlService(makeDb(), git, makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(), fileLocks, makePendingCommits(), testKbContext(), openChangeGate());
    await expect(svc.releaseLock(primaryWorkspaceId('w1'), 'feat', 'Foo.md', makeUser())).rejects.toThrow(/not held by you/);
    // The commit must NOT run when the caller doesn't hold the lock —
    // otherwise a non-holder could trigger a commit attributed as them.
    expect(git.commitFile).not.toHaveBeenCalled();
  });
});

/**
 * The reviewer's per-file scalpel, and the empty-close it can trigger. All
 * collaborators stubbed — what's under test is the orchestration: the auth
 * predicate, the restore→commit→push order, the lock discipline, and the
 * authoritative emptiness re-check before anything closes.
 */
describe('VersionControlService — revertChangeRequestFile / closeEmptyChangeRequest', () => {
  const SUMMARY = { number: 7, base: primaryBranch('main'), branch: primaryBranch('ali/x'), state: 'open' };

  function makeRevertGit(overrides: Record<string, unknown> = {}): GitService {
    return Object.assign(makeGit(), {
      pull: vi.fn().mockResolvedValue({ treeChanged: true }),
      changedPathsForPr: vi.fn().mockResolvedValue(['Docs/a.md', 'Docs/b.md']),
      mergeBaseForPr: vi.fn().mockResolvedValue('mb-sha'),
      restorePathFromRef: vi.fn().mockResolvedValue(undefined),
      pathExistsAtRef: vi.fn().mockResolvedValue(true),
      commitFile: vi.fn().mockResolvedValue({}),
      push: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    }) as unknown as GitService;
  }

  function makeHarness(opts: {
    git?: GitService;
    canWrite?: boolean | null;
    prState?: string;
    updateRows?: unknown[];
    events?: VersionControlEventBus;
  } = {}) {
    const git = opts.git ?? makeRevertGit();
    const prs = makePrs();
    (prs.getPr as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...SUMMARY,
      state: opts.prState ?? 'open',
    });
    const access = makeAccessControl();
    (access.canWrite as ReturnType<typeof vi.fn>).mockResolvedValue(
      opts.canWrite ?? true,
    );
    const fileLocks = makeFileLockService();
    // The chainable stub answers SELECTs with [] (no open request rows) and
    // UPDATE...returning with `updateRows` (default: one row = the close won).
    const updateRows = opts.updateRows ?? [{ id: 1 }];
    const chain: Record<string, unknown> = {};
    Object.assign(chain, {
      select: vi.fn(() => chain),
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      limit: vi.fn(async () => []),
      update: vi.fn(() => chain),
      set: vi.fn(() => chain),
      returning: vi.fn(async () => updateRows),
    });
    const db = chain as unknown as Database;
    const svc = new VersionControlService(db, git, prs, makeChangeRequestReview(), makeWorkspaceService(), access, fileLocks, makePendingCommits(), testKbContext(), openChangeGate(), opts.events);
    return { svc, git, prs, access, fileLocks, db: chain };
  }

  it('restores the merge-base copy on the source branch: restore, commit (validator skipped), push — under the file lock', async () => {
    const { svc, git, prs, fileLocks } = makeHarness();
    const result = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md');

    expect(git.restorePathFromRef).toHaveBeenCalledWith(primaryWorkspaceId('ali/x'), 'mb-sha', 'Docs/a.md');
    expect(git.commitFile).toHaveBeenCalledWith(
      primaryWorkspaceId('ali/x'),
      expect.objectContaining({ email: 'alice@example.com' }),
      'Docs/a.md',
      expect.stringContaining('change request #7'),
      true,
    );
    expect(git.push).toHaveBeenCalled();
    expect(fileLocks.acquire).toHaveBeenCalledWith(
      primaryWorkspaceId('ali/x'),
      primaryBranch('ali/x'),
      'knowledge-base/Docs/a.md',
      expect.anything(),
    );
    expect(fileLocks.release).toHaveBeenCalled();
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(7);
    // Both diffs answered two paths → one revert leaves one.
    expect(result).toEqual({ closed: false, remainingPaths: ['Docs/a.md', 'Docs/b.md'] });
  });

  it('refuses a caller who could not approve the file — same permission, both verbs', async () => {
    const { svc, git } = makeHarness({ canWrite: false });
    await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toMatchObject({
      status: 403,
    });
    expect(git.restorePathFromRef).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
  });

  it('refuses a path the request does not touch', async () => {
    const { svc, git } = makeHarness();
    await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/elsewhere.md')).rejects.toMatchObject({
      status: 422,
    });
    expect(git.restorePathFromRef).not.toHaveBeenCalled();
  });

  it('refuses a request that is no longer open', async () => {
    const { svc } = makeHarness({ prState: 'closed' });
    await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toMatchObject({
      status: 422,
    });
  });

  it('closes the request when the LAST file is reverted', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi
        .fn()
        // in order: the pre-revert list, the post-revert remainder, and the
        // close path's own authoritative re-check.
        .mockResolvedValueOnce(['Docs/a.md'])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    });
    const { svc, db } = makeHarness({ git });
    const result = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md');
    expect(result).toEqual({ closed: true, remainingPaths: [] });
    expect(db.update).toHaveBeenCalled();
  });

  it('never names a folder placeholder among the remaining files', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi
        .fn()
        .mockResolvedValueOnce(['Docs/a.md', 'Docs/b.md', 'Docs/.gitkeep'])
        .mockResolvedValueOnce(['Docs/b.md', 'Docs/.gitkeep']),
    });
    const { svc } = makeHarness({ git });
    const result = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md');
    expect(result).toEqual({ closed: false, remainingPaths: ['Docs/b.md'] });
  });

  it('reverting a file the request removed also reverts the placeholder that kept its folder', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi
        .fn()
        .mockResolvedValueOnce(['Docs/a.md', 'Docs/.gitkeep', 'Other/b.md'])
        .mockResolvedValueOnce(['Other/b.md']),
      // `Docs/a.md` is at the base; the placeholder is not.
      pathExistsAtRef: vi.fn(async (_ws: string, _ref: string, p: string) => p === 'Docs/a.md'),
    });
    const { svc, fileLocks } = makeHarness({ git });
    const result = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md');

    expect((git.restorePathFromRef as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual([
      'Docs/a.md',
      'Docs/.gitkeep',
    ]);
    expect((git.commitFile as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual([
      'Docs/a.md',
      'Docs/.gitkeep',
    ]);
    expect((fileLocks.acquire as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual([
      'knowledge-base/Docs/a.md',
      'knowledge-base/Docs/.gitkeep',
    ]);
    expect(fileLocks.release).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ closed: false, remainingPaths: ['Other/b.md'] });
  });

  it('releases every lock it took even when one release fails, and still reports the failure', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi.fn().mockResolvedValue(['Docs/a.md', 'Docs/.gitkeep']),
      pathExistsAtRef: vi.fn(async (_ws: string, _ref: string, p: string) => p === 'Docs/a.md'),
    });
    const { svc, fileLocks } = makeHarness({ git });
    (fileLocks.release as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('lock store down'));

    await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toThrow('lock store down');
    expect((fileLocks.release as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual([
      'knowledge-base/Docs/a.md',
      'knowledge-base/Docs/.gitkeep',
    ]);
  });

  it('releases every lock it took when the revert itself fails, and reports that failure', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi.fn().mockResolvedValue(['Docs/a.md', 'Docs/.gitkeep']),
      pathExistsAtRef: vi.fn(async (_ws: string, _ref: string, p: string) => p === 'Docs/a.md'),
      commitFile: vi.fn().mockRejectedValue(new Error('commit failed')),
    });
    const { svc, fileLocks } = makeHarness({ git });
    (fileLocks.release as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('lock store down'));

    await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toThrow('commit failed');
    expect(fileLocks.release).toHaveBeenCalledTimes(2);
  });

  describe('when the repository host refuses the push', () => {
    // What GitHub answered during its 2026-10-07 incident, credential and all.
    const REFUSED = new Error(
      "git push failed: remote: Internal Server Error\nTo https://x-access-token:ghp_abc123@github.com/acme/kb.git\n ! [remote rejected] ali/x -> ali/x (Internal Server Error)",
    );
    const kindsOf = (emit: ReturnType<typeof vi.fn>) =>
      emit.mock.calls
        .map((c) => (c[0] as { kind: string }).kind)
        .filter((k) => k.startsWith('git-sync-'));

    // Production fault: the refusal shows branch references instead of git names.
  it.fails('keeps the revert committed locally, answers 409 with the saved-locally sentence, and raises the banner', async () => {
      const emit = vi.fn();
      const git = makeRevertGit({
        push: vi.fn().mockRejectedValue(REFUSED),
        // A refused push is not a divergence — but "rejected" reads like one,
        // so the cooperative pull runs first; it changes nothing here.
        pull: vi.fn().mockResolvedValue({ treeChanged: false }),
      });
      const { svc, fileLocks, prs, db } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
      const refusal = err as PushNeedsAgentResolutionError;
      expect(refusal.status).toBe(409);
      expect(refusal.message).toContain('Saved locally on "ali/x"');
      expect(refusal.message).toContain('the repository host refused the push');
      // The browser receives message + payload: neither carries git output.
      const body = JSON.stringify({ ...refusal.payload, error: refusal.message });
      expect(body).not.toMatch(/Internal Server Error|remote rejected|ghp_|github\.com/);

      // The local result stays: restored, committed, locks dropped, caches fresh.
      expect(git.restorePathFromRef).toHaveBeenCalledWith(primaryWorkspaceId('ali/x'), 'mb-sha', 'Docs/a.md');
      expect(git.commitFile).toHaveBeenCalled();
      expect(fileLocks.release).toHaveBeenCalled();
      expect(prs.invalidateDetailCache).toHaveBeenCalledWith(7);
      // Nothing is closed on the strength of a branch the host never received:
      // the remaining files (read from the published refs) are not even asked.
      expect(git.changedPathsForPr).toHaveBeenCalledTimes(1);
      // Nor is a recorded apply failure erased: the published head it
      // describes did not move.
      expect(db.update).not.toHaveBeenCalled();

      // The banner, on the request's source branch, in words — not git's.
      const failed = emit.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
      expect(failed).toMatchObject({ workspaceId: primaryBranch('ali/x'), branch: primaryBranch('ali/x') });
      expect(String(failed?.reason)).not.toMatch(/Internal Server Error|remote|ghp_/);
    });

    it('clears the banner on the next push of that branch that lands', async () => {
      const emit = vi.fn();
      const push = vi.fn().mockRejectedValueOnce(REFUSED).mockRejectedValueOnce(REFUSED).mockResolvedValue(undefined);
      const git = makeRevertGit({ push, pull: vi.fn().mockResolvedValue({ treeChanged: false }) });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toBeInstanceOf(
        PushNeedsAgentResolutionError,
      );
      // The host is back; the next push of the branch carries the revert.
      await svc.shareCurrentBranch(primaryWorkspaceId('ali/x'), makeUser());
      expect(kindsOf(emit)).toEqual(['git-sync-failed', 'git-sync-recovered']);
      expect(emit).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'git-sync-recovered', workspaceId: primaryBranch('ali/x') }),
      );
    });

    it('a divergence whose retry push the host then refuses is answered as a refusal, not a divergence', async () => {
      const push = vi
        .fn()
        .mockRejectedValueOnce(new Error('! [rejected] ali/x -> ali/x (non-fast-forward)'))
        .mockRejectedValueOnce(REFUSED);
      const git = makeRevertGit({ push, pull: vi.fn().mockResolvedValue({ treeChanged: true }) });
      const { svc } = makeHarness({ git });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
      expect((err as PushNeedsAgentResolutionError).message).toContain('the repository host refused the push');
      expect(push).toHaveBeenCalledTimes(2);
    });

    it('a recovery whose PULL the host refuses says the credentials cannot reach the repository, not "push"', async () => {
      const emit = vi.fn();
      const push = vi.fn().mockRejectedValue(new Error('! [rejected] ali/x -> ali/x (non-fast-forward)'));
      const pull = vi
        .fn()
        // The freshen pull is best-effort; the recovery pull is the one that counts.
        .mockResolvedValueOnce({ treeChanged: false })
        .mockRejectedValue(
          new Error("fatal: unable to access 'https://github.com/acme/kb.git/': The requested URL returned error: 403"),
        );
      const git = makeRevertGit({ push, pull });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).rejects.toBeInstanceOf(
        PushNeedsAgentResolutionError,
      );
      const failed = emit.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
      expect(failed?.reason).toBe(
        "The repository host did not give this server's credentials access to this repository.",
      );
      expect(push).toHaveBeenCalledTimes(1);
    });

    it('a non-fast-forward still takes the cooperative pull-rebase, then lands', async () => {
      const emit = vi.fn();
      const push = vi
        .fn()
        .mockRejectedValueOnce(new Error('! [rejected] ali/x -> ali/x (non-fast-forward)'))
        .mockResolvedValue(undefined);
      const pull = vi.fn().mockResolvedValue({ treeChanged: true });
      const git = makeRevertGit({ push, pull });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      await expect(svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md')).resolves.toMatchObject({ closed: false });
      expect(push).toHaveBeenCalledTimes(2);
      // Once to freshen the checkout, once as the cooperative recovery —
      // both replay merges as merges, so a merge a refused open or update
      // stranded on the branch is not flattened before this push publishes it.
      expect(pull).toHaveBeenCalledTimes(2);
      expect(pull).toHaveBeenNthCalledWith(1, primaryWorkspaceId('ali/x'), { preserveMerges: true });
      expect(pull).toHaveBeenNthCalledWith(2, primaryWorkspaceId('ali/x'), { preserveMerges: true });
      expect(kindsOf(emit)).not.toContain('git-sync-failed');
    });
  });

  describe("when the platform's access check refuses the push", () => {
    // The file's name spells "rejected", which the host-divergence test reads
    // as a non-fast-forward: the gate's refusal must not be taken for one.
    const gateRefusal = () =>
      new PushAccessRefusedError(primaryBranch('ali/x'), {
        path: 'Docs/rejected ü.md',
        eligibleRoles: ['Editors'],
        eligibleUsers: [{ name: 'Bea', email: 'bea@example.com' }],
      }, true);

    // Production fault: the refusal shows branch references instead of git names.
  it.fails('answers that the platform refused, names the file and its writers, and never says the host refused', async () => {
      const emit = vi.fn();
      const pull = vi.fn().mockResolvedValue({ treeChanged: false });
      const git = makeRevertGit({ push: vi.fn().mockRejectedValue(gateRefusal()), pull });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
      const refusal = err as PushNeedsAgentResolutionError;
      expect(refusal.cause).toBe('access');
      expect(refusal.status).toBe(409);
      expect(refusal.message).toContain('Saved locally on "ali/x"');
      expect(refusal.message).toContain("the platform's access check refused the push");
      expect(refusal.message).toContain('"Docs/rejected ü.md" may be written by Editors; Bea <bea@example.com>');
      expect(refusal.message).not.toMatch(/repository host/i);
      // What a record keeps (the log, the queue, a prompt): the same
      // sentence with the people counted, never named, and the same on the
      // detail fields the server log prints.
      expect(refusal.recordMessage).toBe(
        `Saved locally on "ali/x" but couldn't share with the team automatically — the platform's access check refused the push: "Docs/rejected ü.md" may be written by Editors and 1 named person.`,
      );
      expect(refusal.originalDetail).toBe(gateRefusal().recordMessage);
      expect(`${refusal.recordMessage} ${refusal.originalDetail} ${refusal.recoveryDetail}`).not.toMatch(/Bea|bea@/);

      // The banner says the same, in the gate's own words.
      const failed = emit.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
      expect(failed?.reason).toBe(gateRefusal().message);
      expect(String(failed?.reason)).toContain("The platform's access check refused the push");
      expect(String(failed?.reason)).not.toMatch(/repository host/i);
      // Marked as the platform's refusal, with the file the delivery rule
      // names only to a viewer who may read it.
      expect(failed?.accessRefusal).toEqual({ path: 'Docs/rejected ü.md' });
      // No cooperative pull: a refusal of who may write is no divergence.
      // (Once to freshen the checkout before the revert, never as a recovery.)
      expect(pull).toHaveBeenCalledTimes(1);
    });

    it('a divergence whose retry the gate refuses is answered as the gate refusal', async () => {
      const push = vi
        .fn()
        .mockRejectedValueOnce(new Error('! [rejected] ali/x -> ali/x (non-fast-forward)'))
        .mockRejectedValueOnce(gateRefusal());
      const git = makeRevertGit({ push, pull: vi.fn().mockResolvedValue({ treeChanged: true }) });
      const { svc } = makeHarness({ git });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
      expect((err as PushNeedsAgentResolutionError).cause).toBe('access');
      expect((err as PushNeedsAgentResolutionError).message).toContain('"Docs/rejected ü.md" may be written by');
      expect(push).toHaveBeenCalledTimes(2);
    });

    // Production fault: the refusal shows branch references instead of git names.
  it.fails('a refusal on a file the pusher may not read names neither the file nor its writers to the pusher', async () => {
      const emit = vi.fn();
      const blocked = { path: 'Secret/plan.md', eligibleRoles: ['Admin'], eligibleUsers: [{ name: 'Bea', email: 'bea@example.com' }] };
      const git = makeRevertGit({
        push: vi.fn().mockRejectedValue(new PushAccessRefusedError(primaryBranch('ali/x'), blocked, false)),
        pull: vi.fn().mockResolvedValue({ treeChanged: false }),
      });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      const refusal = err as PushNeedsAgentResolutionError;
      expect(refusal.cause).toBe('access');
      expect(refusal.message).toContain("the platform's access check refused the push");
      expect(refusal.message).toContain('a file you may not read');
      expect(refusal.message).not.toMatch(/repository host|may be written by|Secret\/plan|bea@/i);
      // The banner event reaches every session on the branch, so it carries
      // the whole refusal, marked; the events route's delivery rule decides
      // per viewer what of it they see (events-delivery.test.ts).
      const failed = emit.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
      expect(failed?.reason).toBe(
        `The platform's access check refused the push of "ali/x": "Secret/plan.md" may be written by Admin; Bea <bea@example.com>.`,
      );
      expect(failed?.accessRefusal).toEqual({ path: 'Secret/plan.md' });
      expect(String(failed?.reason)).not.toMatch(/repository host/i);
    });

    it('a host rejection keeps the repository-host wording and carries no access-refusal marker', async () => {
      const emit = vi.fn();
      const git = makeRevertGit({
        push: vi.fn().mockRejectedValue(new Error('remote: Internal Server Error')),
        pull: vi.fn().mockResolvedValue({ treeChanged: false }),
      });
      const { svc } = makeHarness({ git, events: { emit } as unknown as VersionControlEventBus });

      const err = await svc.revertChangeRequestFile(7, makeUser(), 'Docs/a.md').catch((e: unknown) => e);
      expect((err as PushNeedsAgentResolutionError).cause).toBe('refused');
      expect((err as PushNeedsAgentResolutionError).message).toContain('the repository host refused the push');
      const failed = emit.mock.calls.map((c) => c[0] as Record<string, unknown>).find((e) => e.kind === 'git-sync-failed');
      expect(failed).toBeDefined();
      expect(failed).not.toHaveProperty('accessRefusal');
      expect(String(failed?.reason)).not.toMatch(/platform's access check/i);
    });
  });

  it('never reverts a placeholder when that would leave the folder with nothing', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi
        .fn()
        .mockResolvedValueOnce(['Docs/new.md', 'Docs/.gitkeep'])
        .mockResolvedValueOnce(['Docs/.gitkeep']),
      // An added file, and a placeholder the request added too.
      pathExistsAtRef: vi.fn(async () => false),
    });
    const { svc } = makeHarness({ git });
    await svc.revertChangeRequestFile(7, makeUser(), 'Docs/new.md');

    expect((git.restorePathFromRef as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual(['Docs/new.md']);
  });

  it('closeEmptyChangeRequest never closes on a FAILED diff', async () => {
    const git = makeRevertGit({
      changedPathsForPr: vi.fn().mockRejectedValue(new Error('git down')),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc, db } = makeHarness({ git });
    await expect(svc.closeEmptyChangeRequest(7, makeUser())).resolves.toBe(false);
    expect(db.update).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('closeEmptyChangeRequest leaves a request with real changes alone', async () => {
    const { svc, db } = makeHarness();
    await expect(svc.closeEmptyChangeRequest(7, makeUser())).resolves.toBe(false);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('closeEmptyChangeRequest closes an emptied request', async () => {
    const git = makeRevertGit({ changedPathsForPr: vi.fn().mockResolvedValue([]) });
    const { svc, db, prs } = makeHarness({ git });
    await expect(svc.closeEmptyChangeRequest(7, makeUser())).resolves.toBe(true);
    expect(db.update).toHaveBeenCalled();
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(7);
  });
});

describe('VersionControlService — deleteChangeRequest (the author’s and the admin’s verb)', () => {
  const AUTHOR_EMAIL = 'alice@example.com'; // makeUser()'s default caller
  const STRANGER_AUTHOR = 'mallory@example.com';

  function makeDeleteHarness(
    opts: { isAdmin?: boolean; prState?: string; authorEmail?: string | null } = {},
  ) {
    const git = Object.assign(makeGit(), {
      changedPathsForPr: vi.fn().mockResolvedValue(['Docs/a.md']),
    }) as unknown as GitService;
    const prs = makePrs();
    (prs.getPr as ReturnType<typeof vi.fn>).mockResolvedValue({
      number: 9,
      base: primaryBranch('main'),
      branch: 'mallory/spam',
      state: opts.prState ?? 'open',
      // Authorship as the server reads it: the stored hash, never the caller's
      // claim. Defaults to someone OTHER than makeUser(), so a test that says
      // nothing about authorship is testing the admin grant alone.
      // `null` means a request with no stored author (opened outside this
      // backend); undefined means "someone, just not the caller".
      authorId:
        opts.authorEmail === null ? undefined : hashEmail(opts.authorEmail ?? STRANGER_AUTHOR),
    });
    const access = makeAccessControl();
    (access.isAdmin as ReturnType<typeof vi.fn>).mockResolvedValue(opts.isAdmin ?? false);
    const chain: Record<string, unknown> = {};
    // Two different selects run under one chain mock: the branch-retirement
    // lookup asks for `{ sourceBranch }`, and `openChangeRequestOn` asks for
    // `{ number, sourceBranch }`. Answer by projection rather than call order,
    // so the retirement path is exercised (a branch to retire, and no other
    // open request holding it) without the test depending on call sequence.
    let projection: Record<string, unknown> = {};
    Object.assign(chain, {
      select: vi.fn((proj?: Record<string, unknown>) => {
        projection = proj ?? {};
        return chain;
      }),
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      limit: vi.fn(async () =>
        'number' in projection ? [] : [{ sourceBranch: 'mallory/spam' }],
      ),
      update: vi.fn(() => chain),
      set: vi.fn(() => chain),
      returning: vi.fn(async () => [{ id: 1 }]),
    });
    const workspaces = makeWorkspaceService();
    const svc = new VersionControlService(chain as unknown as Database, git, prs, makeChangeRequestReview(), workspaces, access, makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate());
    return { svc, prs, db: chain, access, workspaces, git };
  }

  it('refuses a non-admin who is not the author, with 403 and the author-or-admin message', async () => {
    const { svc, db, git } = makeDeleteHarness({ isAdmin: false });
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({
      status: 403,
      message: "Only the request's author or an admin can delete it.",
    });
    // "Changes nothing" is the whole promise of the refusal: no row flipped,
    // no branch removed.
    expect(db.update).not.toHaveBeenCalled();
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('lets the AUTHOR delete their own request without admin rights: closes it and retires the branch', async () => {
    const { svc, prs, db, git } = makeDeleteHarness({
      isAdmin: false,
      authorEmail: AUTHOR_EMAIL,
    });
    await svc.deleteChangeRequest(9, makeUser());
    expect(db.update).toHaveBeenCalled();
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(9);
    expect(git.deleteBranch).toHaveBeenCalledWith(
      expect.any(String),
      'mallory/spam',
      expect.objectContaining({ email: AUTHOR_EMAIL }),
      expect.objectContaining({ systemCleanup: true }),
    );
  });

  it('matches the author case-insensitively, as hashEmail does', async () => {
    // The stored hash is of the normalized address; a caller signed in as
    // `Alice@Example.com` is the same person and must not be refused.
    const { svc, db } = makeDeleteHarness({ isAdmin: false, authorEmail: AUTHOR_EMAIL });
    await svc.deleteChangeRequest(9, makeUser({ email: '  Alice@Example.com  ' }));
    expect(db.update).toHaveBeenCalled();
  });

  it('refuses a request with no stored author to a non-admin', async () => {
    // Opened outside this backend: nobody can claim authorship of it, so the
    // admin grant is the only one left. An absent hash must never read as a
    // match.
    const { svc, db } = makeDeleteHarness({ isAdmin: false, authorEmail: null });
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({ status: 403 });
    expect(db.update).not.toHaveBeenCalled();
  });

  it('an admin closes the request (row flipped, cache dropped)', async () => {
    const { svc, prs, db } = makeDeleteHarness({ isAdmin: true });
    await svc.deleteChangeRequest(9, makeUser());
    expect(db.update).toHaveBeenCalled();
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(9);
  });

  it('refuses a merged request — applied history is not deletable', async () => {
    const { svc, db } = makeDeleteHarness({ isAdmin: true, prState: 'merged' });
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({ status: 422 });
    expect(db.update).not.toHaveBeenCalled();
  });

  it('refuses the AUTHOR on an applied request with 422 and the applied message', async () => {
    // Applied between opening the dialog and confirming. The author's new
    // grant does not reach applied history either.
    const { svc, db, git } = makeDeleteHarness({
      isAdmin: false,
      prState: 'merged',
      authorEmail: AUTHOR_EMAIL,
    });
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({
      status: 422,
      message: 'This change request has already been applied.',
    });
    expect(db.update).not.toHaveBeenCalled();
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('refuses the AUTHOR with 409 when the base cannot be verified, and changes nothing', async () => {
    // The strict base fetch is NOT skipped for an author, even though their
    // grant needs no roles.yaml read: an unreachable origin means the branch
    // removal would fail silently, and the delete must refuse whole rather
    // than close the request and leave the branch.
    const { svc, db, git, workspaces } = makeDeleteHarness({
      isAdmin: false,
      authorEmail: AUTHOR_EMAIL,
    });
    (workspaces.ensureRemotesFetched as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('origin unreachable'),
    );
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Retry in a moment.'),
    });
    expect(db.update).not.toHaveBeenCalled();
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('refuses the AUTHOR with 409 when the base ref does not resolve', async () => {
    const { svc, db, git } = makeDeleteHarness({
      isAdmin: false,
      authorEmail: AUTHOR_EMAIL,
    });
    (git.commitAtRef as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({ status: 409 });
    expect(db.update).not.toHaveBeenCalled();
  });

  it('a request already closed elsewhere still has its branch retired', async () => {
    // Withdrawn in another tab: the guarded update flips no row, the request
    // is not merged, so the delete finishes the job the withdraw left undone.
    const { svc, db, git } = makeDeleteHarness({
      isAdmin: false,
      prState: 'closed',
      authorEmail: AUTHOR_EMAIL,
    });
    // The update is guarded on `state = 'open'`, so it flips nothing here.
    (db.returning as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await expect(svc.deleteChangeRequest(9, makeUser())).resolves.toBeUndefined();
    expect(git.deleteBranch).toHaveBeenCalledWith(
      expect.any(String),
      'mallory/spam',
      expect.anything(),
      expect.objectContaining({ systemCleanup: true }),
    );
  });

  it('keeps a branch another open request still uses, and closes the request silently', async () => {
    const { svc, db, git } = makeDeleteHarness({
      isAdmin: false,
      authorEmail: AUTHOR_EMAIL,
    });
    // `openChangeRequestOn` finds a live request on the branch (the
    // `{ number, sourceBranch }` projection), so retirement backs off.
    let projection: Record<string, unknown> = {};
    (db.select as ReturnType<typeof vi.fn>).mockImplementation((proj?: Record<string, unknown>) => {
      projection = proj ?? {};
      return db;
    });
    (db.limit as ReturnType<typeof vi.fn>).mockImplementation(async () =>
      'number' in projection
        ? [{ number: 11, sourceBranch: 'mallory/spam' }]
        : [{ sourceBranch: 'mallory/spam' }],
    );
    // No throw, no message: the request closes and the branch survives.
    await expect(svc.deleteChangeRequest(9, makeUser())).resolves.toBeUndefined();
    expect(db.update).toHaveBeenCalled();
    expect(git.deleteBranch).not.toHaveBeenCalled();
  });

  it('kicks the deleted-branch sweep when the base workspace cannot be resolved', async () => {
    const { svc, db, workspaces } = makeDeleteHarness({ isAdmin: true });
    (workspaces.getOrCreateForBranch as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Remote branch main not found in upstream origin'),
    );
    const sweep = vi.spyOn(svc, 'closeChangeRequestsWithDeletedBranches').mockResolvedValue(0);

    // The failure still surfaces (it is not proven absence, so the verb must
    // not pretend to succeed), but the sweep is kicked so a genuinely
    // stranded request is closed without waiting for a restart.
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toThrow(/not found/);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('does not kick the sweep on a plain authorization refusal', async () => {
    const { svc, db } = makeDeleteHarness({ isAdmin: false });
    const sweep = vi.spyOn(svc, 'closeChangeRequestsWithDeletedBranches').mockResolvedValue(0);
    await expect(svc.deleteChangeRequest(9, makeUser())).rejects.toMatchObject({ status: 403 });
    expect(sweep).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('VersionControlService.mergeBranch — an agent merges branches, never an open change request', () => {
  // One open request, `alice/feat` → the protected default branch;
  // `alice/other` is an unprotected draft with no request.
  const PROTECTED = DEFAULT_BRANCH;
  const OPEN_REQUEST = { number: 12, sourceBranch: primaryBranch('alice/feat'), targetBranch: PROTECTED, state: 'open' };

  // The tip `mergeChangeRequest` reports it built the merge on. Authorizing
  // against THIS rather than the workspace `HEAD` is the point: the clone can
  // be behind origin, and the roles that matter are the ones at the commit
  // being published.
  const TARGET_TIP = 'target-tip-sha';

  function harness(opts: { canWrite?: Map<string, boolean> | null; pending?: PendingCommitsService } = {}) {
    const git = makeGit();
    (git as unknown as Record<string, unknown>).remoteBranchExists = vi.fn().mockResolvedValue(true);
    (git as unknown as Record<string, unknown>).hasUnpushedCommits = vi.fn().mockResolvedValue(false);
    (git.pendingChanges as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (git as unknown as Record<string, unknown>).changedPathsForPr = vi.fn().mockResolvedValue(['Team/Process.md']);
    // Stands in for the REAL `mergeChangeRequest` contract, not just its
    // return value: the unshared-edits refusal and the authorization both
    // live inside its workspace reservation now — that is what closes the
    // window between asking and resetting the target's clone — so a fake that
    // ignored them would let this suite pass with the window wide open.
    (git as unknown as Record<string, unknown>).mergeChangeRequest = vi.fn(
      async (
        workspaceId: string,
        source: string,
        target: string,
        _commit: unknown,
        _user: unknown,
        mergeOpts: {
          requireCleanTarget?: boolean;
          authorize?: (t: { sha: string; changedPaths: string[] }) => Promise<void>;
        } = {},
      ) => {
        if (mergeOpts.requireCleanTarget) {
          const dirty = (await git.pendingChanges(workspaceId)) as string[];
          const unpushed = await (git as unknown as { hasUnpushedCommits: (id: string) => Promise<boolean> })
            .hasUnpushedCommits(workspaceId);
          if (dirty.length > 0 || unpushed) {
            throw new VersionControlDomainError(
              `"${target}" has edits that are not shared yet.`,
              409,
              { kind: 'merge-target-busy', targetBranch: target },
            );
          }
        }
        if (mergeOpts.authorize) {
          const changedPaths = await (
            git as unknown as {
              changedPathsForPr: (id: string, base: string, head: string, o: unknown) => Promise<string[]>;
            }
          ).changedPathsForPr(workspaceId, target, source, { forAccessCheck: true });
          await mergeOpts.authorize({ sha: TARGET_TIP, changedPaths });
        }
        // The real contract: `mergeCommit` is the commit this merge made, null when it made none.
        return { kind: 'merged', sha: 'merge-sha', mergeCommit: 'merge-sha' };
      },
    );
    const access = makeAccessControl();
    (access.canWriteBatch as ReturnType<typeof vi.fn>).mockResolvedValue(opts.canWrite ?? new Map());
    const workspaceService = makeWorkspaceService();
    const pending = opts.pending ?? makePendingCommits();
    const svc = new VersionControlService(makeDb([OPEN_REQUEST]), git, makePrs(), makeChangeRequestReview(), workspaceService, access, makeFileLockService(), pending, testKbContext(), openChangeGate());
    const merge = (git as unknown as { mergeChangeRequest: ReturnType<typeof vi.fn> }).mergeChangeRequest;
    return { svc, git, access, merge, pending };
  }

  it('refuses to merge a source into the target of its open change request, naming the request', async () => {
    const { svc, merge } = harness();
    const err = await svc.mergeBranch(makeUser(), primaryBranch('alice/feat'), PROTECTED).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, payload: { kind: 'open-change-request-blocks-merge', number: 12 } });
    expect((err as Error).message).toContain('#12');
    expect((err as Error).message).toMatch(/Apply #12 with `merge_change_request`, or ask the user to apply it in the app/);
    expect(merge).not.toHaveBeenCalled();
  });

  it('allows the sync merge — the target into the draft — while that request is open', async () => {
    const { svc, merge } = harness();
    const outcome = await svc.mergeBranch(makeUser(), PROTECTED, primaryBranch('alice/feat'));
    expect(outcome).toEqual({ kind: 'merged', sha: 'merge-sha' });
    // Runs in the TARGET's workspace, authored as the caller.
    expect(merge).toHaveBeenCalledWith(
      primaryWorkspaceId('alice/feat'),
      PROTECTED,
      primaryBranch('alice/feat'),
      expect.objectContaining({ subject: `Merge ${PROTECTED.replace(/^~primary~/, '')} into alice/feat` }),
      expect.objectContaining({ email: 'alice@example.com' }),
      // The unshared-edits refusal is the merge's own, inside its reservation.
      expect.objectContaining({ requireCleanTarget: true }),
    );
  });

  it('allows an unrelated merge between drafts with no request', async () => {
    const { svc, merge, access } = harness();
    expect(await svc.mergeBranch(makeUser(), primaryBranch('alice/other'), primaryBranch('alice/feat'))).toEqual({ kind: 'merged', sha: 'merge-sha' });
    expect(merge).toHaveBeenCalledTimes(1);
    // An unprotected target needs no direct-write check — so no hook at all.
    expect(merge.mock.calls[0][5]).toMatchObject({ authorize: undefined });
    expect(access.canWriteBatch).not.toHaveBeenCalled();
  });

  it('refuses a protected target when the caller could not commit the changed files directly', async () => {
    expect(testKbContext().isProtectedBranch(PROTECTED)).toBe(true);
    const { svc, git, access, merge } = harness({ canWrite: new Map([['Team/Process.md', false]]) });
    const err = await svc.mergeBranch(makeUser(), primaryBranch('alice/other'), PROTECTED).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, payload: { kind: 'protected-merge-target', deniedPaths: ['Team/Process.md'] } });
    // A rename's old path is a file the merge deletes, so it is in the check.
    expect(git.changedPathsForPr).toHaveBeenCalledWith(PROTECTED, PROTECTED, primaryBranch('alice/other'), { forAccessCheck: true });
    // Decided by the live rules, for the caller.
    expect(access.canWriteBatch).toHaveBeenCalledWith(PROTECTED, 'alice@example.com', ['Team/Process.md']);
    // The refusal is the HOOK's, raised inside the merge — not a caller-side
    // pre-check that ran before it. That is what this level can see: the merge
    // was entered, and it was handed an `authorize` to refuse with.
    expect(merge).toHaveBeenCalledTimes(1);
    expect(typeof merge.mock.calls[0][5].authorize).toBe('function');
    // That refusing hook commits and pushes nothing is a git-level guarantee,
    // pinned on a real repository by
    // `git.service.mergeChangeRequest.test.ts` > authorize > "refuses before
    // anything is committed or pushed when the hook throws". A `git.pull`
    // assertion here could not see it: `mergeBranch` only reaches a pull
    // through `pullMergeTarget`, which no refusal path gets to anyway.
  });

  it('judges a file of the old roles name like any other file of the merge: the write check decides', async () => {
    const { svc, git, access, merge } = harness({
      canWrite: new Map([['Team/Process.md', true], ['roles.yaml', true]]),
    });
    (git.changedPathsForPr as ReturnType<typeof vi.fn>).mockResolvedValue(['Team/Process.md', 'roles.yaml']);
    expect(await svc.mergeBranch(makeUser(), primaryBranch('alice/other'), PROTECTED)).toEqual({ kind: 'merged', sha: 'merge-sha' });
    expect(merge).toHaveBeenCalledTimes(1);
    expect(access.canWriteBatch).toHaveBeenCalledWith(PROTECTED, 'alice@example.com', ['Team/Process.md', 'roles.yaml']);
  });

  it('merges into a protected target when the caller could commit every changed file directly', async () => {
    const { svc, merge } = harness({ canWrite: new Map([['Team/Process.md', true]]) });
    expect(await svc.mergeBranch(makeUser(), primaryBranch('alice/other'), PROTECTED)).toEqual({ kind: 'merged', sha: 'merge-sha' });
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it('returns conflicts-need-resolution with the conflicting paths', async () => {
    const { svc, merge, git } = harness();
    merge.mockResolvedValue({ kind: 'conflicts', paths: ['A.md', 'B.md'] });
    expect(await svc.mergeBranch(makeUser(), primaryBranch('alice/other'), primaryBranch('alice/feat'))).toEqual({
      kind: 'conflicts-need-resolution',
      conflictedPaths: ['A.md', 'B.md'],
    });
    // A conflict returns before `pullMergeTarget`, so the post-merge pull is
    // skipped: nothing landed on origin for this workspace to catch up to.
    expect(git.pull).not.toHaveBeenCalled();
  });

  it('refuses while the target has edits not yet shared, asked inside the merge', async () => {
    const { svc, git, merge } = harness();
    (git.pendingChanges as ReturnType<typeof vi.fn>).mockResolvedValue(['knowledge-base/X.md']);
    await expect(svc.mergeBranch(makeUser(), primaryBranch('alice/other'), primaryBranch('alice/feat'))).rejects.toMatchObject({
      status: 409,
      payload: { kind: 'merge-target-busy' },
    });
    // The guard lives INSIDE the merge now, so the merge is entered and
    // refuses from there — a caller-side pre-check would show up here as
    // `merge` never being called, which is the regression this pins. The
    // question and the `reset --hard` it guards then share one workspace
    // reservation; that a save landing in between survives is pinned on a
    // real repository by `git.service.mergeChangeRequest.test.ts` >
    // requireCleanTarget.
    expect(merge).toHaveBeenCalledTimes(1);
    expect(merge.mock.calls[0][5]).toMatchObject({ requireCleanTarget: true });
  });
});

/**
 * Opening a request pushes its source after the auto-merge. A push the host
 * refuses must not undo the open: the merge is committed locally, the request
 * is a DB row, and the next push of the branch carries the commits.
 */
describe('VersionControlService.openChangeRequest — when the repository host refuses the push', () => {
  const INPUT = { sourceBranch: primaryBranch('ali/x'), targetBranch: primaryBranch('main'), title: 'Tidy the glossary' };

  function makeOpenHarness(push: ReturnType<typeof vi.fn>) {
    const emit = vi.fn();
    const git = Object.assign(makeGit(), {
      mergeFromOrigin: vi.fn().mockResolvedValue({ kind: 'clean', alreadyUpToDate: false }),
      push,
      pull: vi.fn().mockResolvedValue({ treeChanged: false }),
    }) as unknown as GitService;
    const prs = makePrs();
    (prs.listOpenPrs as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prs.getPrDetail as ReturnType<typeof vi.fn>).mockResolvedValue({ number: 12, branch: primaryBranch('ali/x'), base: primaryBranch('main') });
    const values = vi.fn(() => ({ returning: vi.fn(async () => [{ number: 12 }]) }));
    const db = { insert: vi.fn(() => ({ values })) } as unknown as Database;
    const svc = new VersionControlService(
      db, git, prs, makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(),
      makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate(),
      { emit } as unknown as VersionControlEventBus,
    );
    return { svc, git, prs, values, emit };
  }

  it("makes the source draft's saves held in the database its commits before anything is pushed or stored", async () => {
    const order: string[] = [];
    const push = vi.fn(async () => void order.push('push'));
    const h = makeOpenHarness(push);
    h.values.mockImplementation(() => {
      order.push('insert');
      return { returning: vi.fn(async () => [{ number: 12 }]) };
    });
    h.svc.bundleDraftsWith({
      bundle: async (workspaceId, branch) => void order.push(`bundle ${branch} in ${workspaceId}`),
      pending: async () => false,
    });
    await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT);
    expect(order[0]).toBe(`bundle ${primaryBranch('ali/x')} in ${primaryWorkspaceId('ali/x')}`);
    expect(order).toContain('insert');
  });

  it('opens nothing when the source draft\'s saves held in the database cannot be made commits', async () => {
    const push = vi.fn().mockResolvedValue(undefined);
    const h = makeOpenHarness(push);
    h.svc.bundleDraftsWith({
      bundle: async () => {
        throw new Error('the shared repository refused the push');
      },
      pending: async () => true,
    });
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).rejects.toThrow('refused the push');
    expect(push).not.toHaveBeenCalled();
    expect(h.values).not.toHaveBeenCalled();
  });

  it("bundleChangeRequestSource bundles the request's source draft; an unknown number bundles nothing", async () => {
    const svc = new VersionControlService(
      makeDb([{ number: 7, sourceBranch: primaryBranch('ali/x') }]), makeGit(), makePrs(), makeChangeRequestReview(), makeWorkspaceService(),
      makeAccessControl(), makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate(),
    );
    const bundle = vi.fn(async () => {});
    svc.bundleDraftsWith({ bundle, pending: async () => false });
    await svc.bundleChangeRequestSource(7);
    expect(bundle).toHaveBeenCalledWith(primaryWorkspaceId('ali/x'), primaryBranch('ali/x'));
    await svc.bundleChangeRequestSource(8);
    expect(bundle).toHaveBeenCalledTimes(1);
  });

  it('stores the description as the whole body, and no access request', async () => {
    const h = makeOpenHarness(vi.fn().mockResolvedValue(undefined));
    await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), { ...INPUT, description: '  Why this.  ' });
    expect(h.values).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: 'Why this.' }),
    );
    // Nothing of Hexis's own is appended: the stored body is exactly the description.
    const stored = (h.values.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(stored.body).not.toContain('Affected owners');
    // A change request carries no access request: access is asked for and answered as rows.
    expect(stored).not.toHaveProperty('accessRequestLevel');
    expect(stored).not.toHaveProperty('accessRequestNote');
  });

  // Production fault: the refusal shows branch references instead of git names.
  it.fails('creates the request, then answers 409 with the saved-locally sentence and raises the banner', async () => {
    const refused = new Error(
      'git push failed: remote: Internal Server Error\n ! [remote rejected] ali/x -> ali/x (Internal Server Error)',
    );
    const h = makeOpenHarness(vi.fn().mockRejectedValue(refused));

    const err = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
    const refusal = err as PushNeedsAgentResolutionError;
    expect(refusal.status).toBe(409);
    expect(refusal.message).toContain('Saved locally on "ali/x"');
    expect(JSON.stringify({ ...refusal.payload, error: refusal.message })).not.toMatch(/Internal Server Error|remote rejected/);

    // The request exists — the row was inserted and announced.
    expect(h.values).toHaveBeenCalledWith(expect.objectContaining({ sourceBranch: primaryBranch('ali/x'), targetBranch: primaryBranch('main') }));
    expect(h.prs.invalidateDetailCache).toHaveBeenCalledWith(12);
    const kinds = h.emit.mock.calls.map((c) => (c[0] as { kind: string }).kind);
    expect(kinds).toContain('change-request-opened');
    expect(h.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'git-sync-failed', workspaceId: primaryBranch('ali/x'), branch: primaryBranch('ali/x') }),
    );
  });

  it('a push that lands answers the detail as before, with no banner', async () => {
    const h = makeOpenHarness(vi.fn().mockResolvedValue(undefined));
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).resolves.toMatchObject({ number: 12 });
    expect(h.git.push).toHaveBeenCalledWith(primaryWorkspaceId('ali/x'), expect.objectContaining({ email: 'alice@example.com' }));
    const kinds = h.emit.mock.calls.map((c) => (c[0] as { kind: string }).kind);
    expect(kinds).not.toContain('git-sync-failed');
  });

  it('a non-fast-forward recovers with a merge-preserving pull, and the request opens', async () => {
    const push = vi
      .fn()
      .mockRejectedValueOnce(new Error('! [rejected] ali/x -> ali/x (fetch first)'))
      .mockResolvedValue(undefined);
    const h = makeOpenHarness(push);
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).resolves.toMatchObject({ number: 12 });
    expect(h.git.pull).toHaveBeenCalledWith(primaryWorkspaceId('ali/x'), { preserveMerges: true });
    expect(push).toHaveBeenCalledTimes(2);
  });
});

/**
 * Two branches have one open request between them, in one direction. While
 * x → y is open, opening y → x is refused and names it: on a checkout the
 * open would merge x's unreviewed changes into y, and on a draft with no
 * checkout the new request's Update would. That is the merge `mergeBranch`
 * refuses while x → y is open, and the answer is the same one.
 */
describe('VersionControlService.openChangeRequest — refused while the reverse request is open', () => {
  const INPUT = { sourceBranch: primaryBranch('ali/y'), targetBranch: primaryBranch('bob/x'), title: 'Bring y into x' };
  type OpenRow = { number: number; branch: string; base: string };
  const MODES = [
    { mode: 'a draft with a checkout', inStore: false },
    { mode: 'a draft with no checkout', inStore: true },
  ];

  function makeReverseHarness(open: OpenRow[], inStore: boolean) {
    const mergeFromOrigin = vi.fn().mockResolvedValue({ kind: 'clean', alreadyUpToDate: false });
    const conflictsOfMergeInStore = vi.fn().mockResolvedValue([]);
    const push = vi.fn().mockResolvedValue(undefined);
    const git = Object.assign(makeGit(), {
      mergeFromOrigin,
      conflictsOfMergeInStore,
      changedPathsForPr: vi.fn().mockResolvedValue([]),
      push,
    }) as unknown as GitService;
    const prs = makePrs();
    (prs.listOpenPrs as ReturnType<typeof vi.fn>).mockImplementation(async () => [...open]);
    (prs.getPrDetail as ReturnType<typeof vi.fn>).mockImplementation(async (number: number) => ({ number }));
    // The row lands in the open list, as it does in the table the list reads.
    const values = vi.fn((row: { sourceBranch: string; targetBranch: string }) => ({
      returning: vi.fn(async () => {
        const number = 12 + open.length;
        open.push({ number, branch: row.sourceBranch, base: row.targetBranch });
        return [{ number }];
      }),
    }));
    const db = { insert: vi.fn(() => ({ values })) } as unknown as Database;
    const svc = new VersionControlService(
      db, git, prs, makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(),
      makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate(),
    );
    const bundle = vi.fn(async () => {});
    svc.bundleDraftsWith({ bundle, pending: async () => false, writesToStore: async () => inStore });
    return { svc, mergeFromOrigin, conflictsOfMergeInStore, push, values, bundle };
  }

  // Production fault: the refusal shows branch references instead of git names.
  it.fails.each(MODES)('$mode: y → x is refused while x → y is open, naming it; nothing is merged into y and no request is stored', async ({ inStore }) => {
    const h = makeReverseHarness([{ number: 5, branch: primaryBranch('bob/x'), base: primaryBranch('ali/y') }], inStore);
    const err = await h.svc.openChangeRequest(primaryWorkspaceId('ali/y'), makeUser(), INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpenChangeRequestBlocksMergeError);
    expect(err).toMatchObject({
      status: 409,
      payload: { kind: 'open-change-request-blocks-merge', sourceBranch: primaryBranch('bob/x'), targetBranch: primaryBranch('ali/y'), number: 5 },
    });
    expect((err as Error).message).toContain('Change request #5 proposes merging "bob/x" into "ali/y" and is still open.');
    expect(h.mergeFromOrigin).not.toHaveBeenCalled();
    expect(h.conflictsOfMergeInStore).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.values).not.toHaveBeenCalled();
    // What a refused open does do, as every refused open does: y's own saves
    // held in the database were made y's commits before the refusal.
    expect(h.bundle).toHaveBeenCalledTimes(1);
    expect(h.bundle).toHaveBeenCalledWith(primaryWorkspaceId('ali/y'), primaryBranch('ali/y'));
  });

  it.each(MODES)('$mode: open requests that share only one of the two branches do not refuse it', async ({ inStore }) => {
    const h = makeReverseHarness(
      [
        { number: 5, branch: primaryBranch('bob/x'), base: primaryBranch('main') },
        { number: 6, branch: 'cy/z', base: primaryBranch('ali/y') },
      ],
      inStore,
    );
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/y'), makeUser(), INPUT)).resolves.toMatchObject({ number: 14 });
    expect(inStore ? h.conflictsOfMergeInStore : h.mergeFromOrigin).toHaveBeenCalledTimes(1);
    expect(h.values).toHaveBeenCalledTimes(1);
  });

  it('two opposite opens at the same moment: the second waits for the first and is refused', async () => {
    const h = makeReverseHarness([], false);
    let letFirstMerge!: () => void;
    const firstMergeHeld = new Promise<void>((resolve) => {
      letFirstMerge = resolve;
    });
    h.mergeFromOrigin.mockImplementationOnce(async () => {
      await firstMergeHeld;
      return { kind: 'clean', alreadyUpToDate: false };
    });
    const first = h.svc.openChangeRequest(primaryWorkspaceId('bob/x'), makeUser(), {
      sourceBranch: primaryBranch('bob/x'),
      targetBranch: primaryBranch('ali/y'),
      title: 'Bring x into y',
    });
    const second = h.svc.openChangeRequest(primaryWorkspaceId('ali/y'), makeUser(), INPUT).catch((e: unknown) => e);
    letFirstMerge();
    await expect(first).resolves.toMatchObject({ number: 12 });
    expect(await second).toMatchObject({ payload: { kind: 'open-change-request-blocks-merge', number: 12 } });
    expect(h.mergeFromOrigin).toHaveBeenCalledTimes(1);
    expect(h.values).toHaveBeenCalledTimes(1);
  });
});

/**
 * Opening a request tells the deployment's change-request listeners — once,
 * here, whether a person or an agent opened it — and answers `notified`: the
 * channels the listeners said reached the approvers. The approvers are the
 * people the `## Affected owners` block lists, resolved to accounts and
 * handed over once each; who could not be is counted.
 */
describe('VersionControlService.openChangeRequest — tells the change-request listeners', () => {
  const INPUT = { sourceBranch: primaryBranch('ali/x'), targetBranch: primaryBranch('main'), title: '  Tidy the glossary  ' };
  const PATHS = ['KnowledgeBase/Sales/Deal.md', 'KnowledgeBase/Legal/Terms.md'];
  const ACCOUNTS: Record<string, { id: string; email: string; name: string }> = {
    'dana@acme.test': { id: 'u-dana', email: 'dana@acme.test', name: 'Dana' },
    'lena@acme.test': { id: 'u-lena', email: 'Lena@acme.test', name: 'Lena' },
  };

  function eligibility(
    perPath: Record<string, { roles?: string[]; emails: string[] }>,
  ): Map<string, { roles: string[]; users: { name: string; email: string }[]; emails: Set<string> }> {
    const out = new Map<string, { roles: string[]; users: { name: string; email: string }[]; emails: Set<string> }>();
    for (const [p, { roles = [], emails }] of Object.entries(perPath)) {
      out.set(p, { roles, users: emails.map((email) => ({ name: '', email })), emails: new Set(emails) });
    }
    return out;
  }

  // A real repository, so the changed paths come from the `git diff` the
  // service runs in production and not from a replaced helper: `main` is the
  // base and the ref `origin/main` the diff is taken against; `ali/x` adds
  // PATHS. The checkout sits under the knowledge-base folder name the test
  // context gives, where the service looks for it.
  // A second repository whose change touches 65 files in one folder, for the
  // cut of the unowned paths the answer names.
  const MANY = Array.from({ length: 65 }, (_, i) => `KnowledgeBase/Pilot/Page-${String(i).padStart(2, '0')}.md`);
  // A third whose one file has a non-ASCII, spaced name, which a plain
  // `git diff --name-only` quotes.
  const ODD = 'KnowledgeBase/Notas/Reunión de equipo.md';
  let workspace: string;
  let manyWorkspace: string;
  let oddWorkspace: string;
  function makeRepo(paths: readonly string[]): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexis-open-tells-'));
    const repo = path.join(dir, testKbContext().kbDirName);
    fs.mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', gitArgsWithBranchNames('primary', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args]), { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', primaryBranch('main'));
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', '-b', primaryBranch('ali/x'));
    for (const p of paths) {
      fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
      fs.writeFileSync(path.join(repo, p), `# ${p}\n`);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'the change');
    return dir;
  }
  beforeAll(() => {
    workspace = makeRepo(PATHS);
    manyWorkspace = makeRepo(MANY);
    oddWorkspace = makeRepo([ODD]);
  });
  afterAll(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(manyWorkspace, { recursive: true, force: true });
    fs.rmSync(oddWorkspace, { recursive: true, force: true });
  });

  function makeNotifyHarness(opts: {
    eligible?: ReturnType<typeof eligibility> | null;
    owners?: ReturnType<typeof eligibility> | null;
    push?: ReturnType<typeof vi.fn>;
    merge?: ReturnType<typeof vi.fn>;
    detail?: ReturnType<typeof vi.fn>;
    accounts?: { findActiveAccountsByEmail: ReturnType<typeof vi.fn> } | undefined;
    link?: { url: string; urlNote?: string };
    workspace?: string;
  } = {}) {
    const git = Object.assign(makeGit(), {
      mergeFromOrigin: opts.merge ?? vi.fn().mockResolvedValue({ kind: 'clean', alreadyUpToDate: false }),
      push: opts.push ?? vi.fn().mockResolvedValue(undefined),
      pull: vi.fn().mockResolvedValue({ treeChanged: false }),
    }) as unknown as GitService;
    const prs = makePrs();
    (prs.listOpenPrs as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    if (opts.detail) prs.getPrDetail = opts.detail as unknown as PullRequestService['getPrDetail'];
    else (prs.getPrDetail as ReturnType<typeof vi.fn>).mockResolvedValue({ number: 12, branch: primaryBranch('ali/x'), base: primaryBranch('main') });
    if (opts.link) (prs.linkFor as ReturnType<typeof vi.fn>).mockReturnValue(opts.link);
    const workspaces = makeWorkspaceService();
    (workspaces.getWorkspacePath as ReturnType<typeof vi.fn>).mockResolvedValue(opts.workspace ?? workspace);
    const access = makeAccessControl();
    (access.eligibleWritersForPaths as ReturnType<typeof vi.fn>).mockResolvedValue(opts.eligible ?? new Map());
    (access.eligibleOwnersForPaths as ReturnType<typeof vi.fn>).mockResolvedValue(opts.owners ?? new Map());
    const values = vi.fn(() => ({ returning: vi.fn(async () => [{ number: 12 }]) }));
    const db = { insert: vi.fn(() => ({ values })) } as unknown as Database;
    const run = vi.fn<(event: ChangeRequestOpenedEvent) => Promise<string[]>>(async () => ['email']);
    const hooks: IChangeRequestHooks = { onChangeRequestOpened: vi.fn(), runChangeRequestOpened: run };
    const accounts =
      'accounts' in opts
        ? opts.accounts
        : {
            findActiveAccountsByEmail: vi.fn(async (emails: readonly string[]) => {
              const found = new Map<string, { id: string; email: string; name: string }>();
              for (const email of emails) {
                const account = ACCOUNTS[email];
                if (account) found.set(email, account);
              }
              return found;
            }),
          };
    const svc = new VersionControlService(
      db, git, prs, makeChangeRequestReview(), workspaces, access,
      makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate(),
      { emit: vi.fn() } as unknown as VersionControlEventBus, undefined, hooks, accounts,
    );
    return { svc, run, prs, access, accounts, values };
  }

  // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('fires once, after the row exists, with the request, who opened it and the approvers as accounts — once each', async () => {
    const h = makeNotifyHarness({
      eligible: eligibility({
        [PATHS[0]]: { roles: ['Sales'], emails: ['dana@acme.test', 'lena@acme.test'] },
        // Lena again, by another spelling: one person.
        [PATHS[1]]: { roles: ['Legal'], emails: ['LENA@acme.test'] },
      }),
    });
    const user = makeUser({ id: 'u-ali', email: 'ali@acme.test', name: 'Ali' });
    const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);

    expect(h.run).toHaveBeenCalledTimes(1);
    const [event] = h.run.mock.calls[0]!;
    expect(event).toEqual({
      number: 12,
      title: 'Tidy the glossary',
      sourceBranch: primaryBranch('ali/x'),
      targetBranch: primaryBranch('main'),
      openedBy: { id: 'u-ali', email: 'ali@acme.test', name: 'Ali' },
      approvers: [
        { id: 'u-dana', email: 'dana@acme.test', name: 'Dana' },
        { id: 'u-lena', email: 'Lena@acme.test', name: 'Lena' },
      ],
      unresolvedApprovers: 0,
      owners: [],
      unresolvedOwners: 0,
      pushPending: false,
    });
    // No public address: no `url` at all, not a relative one.
    expect(event).not.toHaveProperty('url');
    // The accounts were read once, for the distinct canonical addresses.
    expect(h.accounts!.findActiveAccountsByEmail).toHaveBeenCalledTimes(1);
    expect(h.accounts!.findActiveAccountsByEmail.mock.calls[0]![0]).toEqual(['dana@acme.test', 'lena@acme.test']);
    // The eligibility was asked for the paths the request changes — the
    // `git diff` against the target's published ref, as in production.
    const eligibleFor = h.access.eligibleWritersForPaths as ReturnType<typeof vi.fn>;
    expect(eligibleFor).toHaveBeenCalledTimes(1);
    expect(eligibleFor.mock.calls[0]!.slice(-1)[0]).toEqual([...PATHS].sort()); // as `git diff --name-only` orders them
    // The row landed before anyone was told, and the answer says who was.
    expect(h.values).toHaveBeenCalledTimes(1);
    expect(h.values.mock.invocationCallOrder[0]).toBeLessThan(h.run.mock.invocationCallOrder[0]!);
    // The approvers the listeners hear of are never written into the request:
    // with no description, the stored body is empty.
    expect((h.values.mock.calls[0] as unknown as [Record<string, unknown>])[0].body).toBe('');
    expect(answer).toMatchObject({ number: 12, notified: ['email'] });
  });

  // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('counts a person without an account and the built-in `everyone` as unresolved, and hands neither over', async () => {
    const h = makeNotifyHarness({
      eligible: eligibility({
        [PATHS[0]]: { roles: ['everyone'], emails: ['dana@acme.test', 'nobody@acme.test'] },
        [PATHS[1]]: { roles: ['everyone', 'Legal'], emails: ['dana@acme.test'] },
      }),
    });
    await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT);
    const [event] = h.run.mock.calls[0]!;
    expect(event.approvers).toEqual([{ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' }]);
    // `nobody@` once, `everyone` once however many paths grant it.
    expect(event.unresolvedApprovers).toBe(2);
  });

  it('hands over the public address when one is configured', async () => {
    const h = makeNotifyHarness({ link: { url: 'https://kb.acme.test/change-requests/12' } });
    await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT);
    expect(h.run.mock.calls[0]![0]).toMatchObject({ url: 'https://kb.acme.test/change-requests/12', approvers: [], unresolvedApprovers: 0 });
  });

  // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('with no accounts to ask, or a read of them that fails, every approver is unresolved and the open goes on', async () => {
    const eligible = eligibility({ [PATHS[0]]: { emails: ['dana@acme.test', 'lena@acme.test'] } });
    const without = makeNotifyHarness({ eligible, accounts: undefined });
    await without.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT);
    expect(without.run.mock.calls[0]![0]).toMatchObject({ approvers: [], unresolvedApprovers: 2 });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const failing = makeNotifyHarness({
        eligible,
        accounts: { findActiveAccountsByEmail: vi.fn().mockRejectedValue(new Error('db down')) },
      });
      await expect(failing.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).resolves.toMatchObject({ notified: ['email'] });
      expect(failing.run.mock.calls[0]![0]).toMatchObject({ approvers: [], unresolvedApprovers: 2 });
    } finally {
      warn.mockRestore();
    }
  });

  it('answers `notified: []` truthfully when the listeners reached nobody', async () => {
    const h = makeNotifyHarness();
    h.run.mockResolvedValue([]);
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).resolves.toMatchObject({ number: 12, notified: [] });
  });

  it('tells the listeners even when the host refused the push, and says so: the request exists, its commits are still to land', async () => {
    const h = makeNotifyHarness({
      push: vi.fn().mockRejectedValue(new Error('git push failed: remote: Internal Server Error\n ! [remote rejected] ali/x -> ali/x (Internal Server Error)')),
    });
    const err = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.run.mock.calls[0]![0]).toMatchObject({ number: 12, sourceBranch: primaryBranch('ali/x'), targetBranch: primaryBranch('main'), pushPending: true });
  });

  it('tells the listeners once the branches\' lifecycle locks are released: a slow mailer holds up the answer, not a delete or a merge', async () => {
    const h = makeNotifyHarness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.run.mockImplementation(async () => { await gate; return ['email']; });
    const opening = h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT);
    await vi.waitFor(() => { expect(h.run).toHaveBeenCalledTimes(1); });
    // `createBranch` takes the branch's lifecycle lock — the one `deleteBranch`
    // and `mergeBranch` take too — so it completing while the listener still
    // waits shows the lock was released before the listeners were told.
    const free = await Promise.race([
      h.svc.createBranch(primaryWorkspaceId('ali/x'), primaryBranch('ali/x')).then(() => 'free'),
      new Promise<string>((resolve) => setTimeout(() => resolve('held'), 300)),
    ]);
    expect(free).toBe('free');
    release();
    await expect(opening).resolves.toMatchObject({ number: 12, notified: ['email'] });
  });

  it('tells the listeners when the detail cannot be read back: the request exists, a retry would be a duplicate', async () => {
    const failing = makeNotifyHarness({ detail: vi.fn().mockRejectedValue(new Error('detail store down')) });
    await expect(failing.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).rejects.toThrow('detail store down');
    expect(failing.run).toHaveBeenCalledTimes(1);
    expect(failing.run.mock.calls[0]![0]).toMatchObject({ number: 12, pushPending: false });

    const missing = makeNotifyHarness({ detail: vi.fn().mockResolvedValue(null) });
    await expect(missing.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).rejects.toBeInstanceOf(VersionControlValidationError);
    expect(missing.run).toHaveBeenCalledTimes(1);
  });

  it('a refused open tells nobody: a validation failure, a conflicting auto-merge', async () => {
    const invalid = makeNotifyHarness();
    await expect(invalid.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), { ...INPUT, title: '   ' })).rejects.toBeInstanceOf(VersionControlValidationError);
    expect(invalid.run).not.toHaveBeenCalled();
    expect(invalid.values).not.toHaveBeenCalled();

    const conflicting = makeNotifyHarness({
      merge: vi.fn().mockResolvedValue({ kind: 'conflicts', paths: ['KnowledgeBase/Sales/Deal.md'] }),
    });
    await expect(conflicting.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).rejects.toBeInstanceOf(ChangeRequestConflictsError);
    expect(conflicting.run).not.toHaveBeenCalled();
    expect(conflicting.values).not.toHaveBeenCalled();
  });

  describe('the owners of the changed files', () => {
    // `git diff --name-only` orders the request's paths: Legal before Sales.
    const [LEGAL, SALES] = [...PATHS].sort();
    const user = makeUser({ id: 'u-ali', email: 'ali@acme.test', name: 'Ali' });
    const writers = eligibility({ [LEGAL]: { roles: ['Admin'], emails: ['lena@acme.test'] }, [SALES]: { roles: ['Admin'], emails: ['lena@acme.test'] } });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('an owned folder: its owner is on the event, and the answer names no unowned path', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({ [LEGAL]: { emails: ['dana@acme.test'] }, [SALES]: { emails: ['DANA@acme.test'] } }),
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners).toEqual([{ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' }]);
      expect(event.unresolvedOwners).toBe(0);
      // Who may approve is untouched by who owns.
      expect(event.approvers).toEqual([{ id: 'u-lena', email: 'Lena@acme.test', name: 'Lena' }]);
      expect(answer).not.toHaveProperty('unownedPaths');
      expect(answer).not.toHaveProperty('unownedPathsTotal');
      expect(answer).not.toHaveProperty('ownersNote');
      // The owners were resolved by the live rules, for the changed paths.
      const ownersFor = h.access.eligibleOwnersForPaths as ReturnType<typeof vi.fn>;
      expect(ownersFor.mock.calls[0]!.slice(1)).toEqual([[LEGAL, SALES]]);
      // Approvers and owners are read as accounts in one read.
      expect(h.accounts!.findActiveAccountsByEmail).toHaveBeenCalledTimes(1);
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('a folder with no owner: nobody on the event, and the answer lists its files with the sentence', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({ [LEGAL]: { emails: [] }, [SALES]: { roles: ['Empty Group'], emails: [] } }),
      });
      h.run.mockResolvedValue([]);
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners).toEqual([]);
      expect(event.unresolvedOwners).toBe(0);
      expect(answer).toMatchObject({ notified: [], unownedPaths: [LEGAL, SALES], unownedPathsTotal: 2 });
      expect(answer.ownersNote).toContain('No owner was notified about 2 changed files because they have no owner');
      expect(answer.ownersNote).toContain("Name an owner in their folder's access.md, or share the request's link with a reviewer.");
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('a mixed request: the owned folder\'s owner is told, and only the unowned folder\'s files are listed', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({ [LEGAL]: { emails: [] }, [SALES]: { roles: ['Sales Leads'], emails: ['dana@acme.test', 'lena@acme.test'] } }),
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners.map((o) => o.email)).toEqual(['dana@acme.test', 'Lena@acme.test']);
      expect(answer).toMatchObject({ unownedPaths: [LEGAL], unownedPathsTotal: 1 });
      expect(answer.ownersNote).toContain('No owner was notified about 1 changed file because it has no owner');
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('the author as the only owner: on the event (the listener leaves them out), and the file counts as owned', async () => {
      const dana = makeUser({ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' });
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({ [LEGAL]: { emails: ['dana@acme.test'] }, [SALES]: { emails: ['dana@acme.test'] } }),
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), dana, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.openedBy.email).toBe('dana@acme.test');
      expect(event.owners).toEqual([{ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' }]);
      expect(answer).not.toHaveProperty('unownedPaths');
      expect(answer).not.toHaveProperty('ownersNote');
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('`owner: everyone` lists nobody for its path and is counted once; the file counts as owned', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({
          // The access model expands `everyone` to every person it names, so
          // a person named beside it cannot be told apart: the path lists
          // nobody, them included.
          [LEGAL]: { roles: ['everyone'], emails: ['dana@acme.test', 'lena@acme.test'] },
          [SALES]: { roles: ['everyone'], emails: ['dana@acme.test'] },
        }),
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners).toEqual([]);
      expect(event.unresolvedOwners).toBe(1);
      expect(answer).not.toHaveProperty('unownedPaths');
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('`owner: everyone` on one path leaves the owners named on another', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({
          [LEGAL]: { roles: ['everyone'], emails: ['dana@acme.test', 'lena@acme.test'] },
          [SALES]: { emails: ['lena@acme.test'] },
        }),
      });
      await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners).toEqual([{ id: 'u-lena', email: 'Lena@acme.test', name: 'Lena' }]);
      expect(event.unresolvedOwners).toBe(1);
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('an owner without an account is counted, not handed over, and their file still has an owner', async () => {
      const h = makeNotifyHarness({
        eligible: writers,
        owners: eligibility({ [LEGAL]: { emails: ['nobody@acme.test'] }, [SALES]: { emails: ['dana@acme.test'] } }),
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const [event] = h.run.mock.calls[0]!;
      expect(event.owners).toEqual([{ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' }]);
      expect(event.unresolvedOwners).toBe(1);
      expect(answer).not.toHaveProperty('unownedPaths');
    });

    it('a resolution that throws is answered as unresolved, never as unowned, and the open goes on', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = makeNotifyHarness({ eligible: writers });
        (h.access.eligibleOwnersForPaths as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('cat-file died'));
        const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
        expect(h.run.mock.calls[0]![0].owners).toEqual([]);
        expect(answer).not.toHaveProperty('unownedPaths');
        expect(answer.ownersNote).toContain('could not be resolved');
      } finally {
        warn.mockRestore();
      }
    });

    it('changed paths git cannot list are answered as unresolved owners, never as a request that changes nothing', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = makeNotifyHarness({
          eligible: writers,
          owners: eligibility({ [LEGAL]: { emails: [] } }),
          workspace: path.join(os.tmpdir(), `hexis-no-checkout-${process.pid}-${Date.now()}`),
        });
        const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
        const [event] = h.run.mock.calls[0]!;
        expect(event.owners).toEqual([]);
        expect(event.unresolvedOwners).toBe(0);
        expect(h.access.eligibleOwnersForPaths).not.toHaveBeenCalled();
        expect(answer).not.toHaveProperty('unownedPaths');
        expect(answer.ownersNote).toContain('could not be resolved');
      } finally {
        warn.mockRestore();
      }
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('a non-ASCII, spaced file name reaches the owners verbatim, not quoted by git', async () => {
      const h = makeNotifyHarness({
        eligible: null,
        owners: eligibility({ [ODD]: { emails: ['dana@acme.test'] } }),
        workspace: oddWorkspace,
      });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      const ownersFor = h.access.eligibleOwnersForPaths as ReturnType<typeof vi.fn>;
      expect(ownersFor.mock.calls[0]![1]).toEqual([ODD]);
      expect(h.run.mock.calls[0]![0].owners).toEqual([{ id: 'u-dana', email: 'dana@acme.test', name: 'Dana' }]);
      expect(answer).not.toHaveProperty('unownedPaths');
    });

    // Production fault: the changed-path read passes qualified references directly to git.
  it.fails('names the first 25 unowned paths in diff order, with the total', async () => {
      const owners = eligibility(Object.fromEntries(MANY.map((p) => [p, { emails: [] as string[] }])));
      const h = makeNotifyHarness({ eligible: null, owners, workspace: manyWorkspace });
      const answer = await h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), user, INPUT);
      expect(answer.unownedPaths).toEqual(MANY.slice(0, 25));
      expect(answer.unownedPathsTotal).toBe(65);
      expect(answer.ownersNote).toContain('No owner was notified about 65 changed files because they have no owner');
    });
  });

  it('a refused open (a duplicate, say) tells nobody', async () => {
    const h = makeNotifyHarness();
    (h.prs.listOpenPrs as ReturnType<typeof vi.fn>).mockResolvedValue([{ number: 3, branch: primaryBranch('ali/x'), base: primaryBranch('main') }]);
    await expect(h.svc.openChangeRequest(primaryWorkspaceId('ali/x'), makeUser(), INPUT)).rejects.toThrow();
    expect(h.run).not.toHaveBeenCalled();
  });
});

/**
 * Writes are committed asynchronously: a write tool answers once the bytes are
 * on disk, and the pending-commits worker commits and pushes them seconds
 * later. `mergeBranch` merges what the REMOTE holds of the source, so it waits
 * for the source's queue first — bounded, outside the lifecycle locks — and
 * says plainly when there was nothing to merge.
 */
describe('VersionControlService.mergeBranch — waits for the source branch\'s pending commits', () => {
  const SOURCE = primaryBranch('alice/other');
  const TARGET = primaryBranch('alice/feat');

  function row(over: Partial<PendingCommit> = {}): PendingCommit {
    return {
      id: `row-${Math.random()}`,
      workspaceId: encodeURIComponent(SOURCE),
      branch: SOURCE,
      path: 'knowledge-base/Notes/New.md',
      authorEmail: 'alice@example.com',
      authorName: 'Alice', madeByEmail: null, madeByName: null,
      queuedAt: new Date(),
      status: 'pending',
      attempts: 0,
      recoveryAgentRuns: 0,
      lastAttemptedAt: null,
      lastError: null,
      ...over,
    };
  }

  /**
   * An in-memory `pending_commits` table with the methods the worker and
   * `mergeBranch` use — the same rules as the SQL: `markSucceeded` deletes the
   * row, `queuedOnBranch` counts `pending` + `running` and reports the first
   * `needs_attention` row's message.
   */
  function memoryQueue(rows: PendingCommit[] = []) {
    const table = [...rows];
    const service = {
      enqueue: vi.fn(async (input: { workspaceId: string; branch: string; path: string; authorEmail: string; authorName: string }) => {
        table.push(row({ ...input }));
      }),
      claimNext: vi.fn(async (workspaceId: string) => {
        const next = table.find((r) => r.workspaceId === workspaceId && r.status === 'pending');
        if (next) next.status = 'running';
        return next ?? null;
      }),
      hasReadyRow: vi.fn(async (workspaceId: string) => table.some((r) => r.workspaceId === workspaceId && r.status === 'pending')),
      markSucceeded: vi.fn(async (id: string) => {
        table.splice(table.findIndex((r) => r.id === id), 1);
      }),
      markTransientFailure: vi.fn(async () => undefined),
      markRecoveryStarted: vi.fn(async () => undefined),
      markNeedsAttention: vi.fn(async () => undefined),
      queuedOnBranch: vi.fn(async (branch: string) => {
        const mine = table.filter((r) => r.branch === branch);
        const stuck = mine.filter((r) => r.status === 'needs_attention');
        return {
          queued: mine.filter((r) => r.status === 'pending' || r.status === 'running').length,
          stuck: stuck.map((r) => ({ workspaceId: r.workspaceId, path: r.path })),
          needsAttention: stuck[0] ? stuck[0].lastError : null,
        };
      }),
      listNeedsAttention: vi.fn(async (branch?: string) =>
        table.filter((r) => r.status === 'needs_attention' && (branch === undefined || r.branch === branch)),
      ),
      removeEscalated: vi.fn(async (ids: readonly string[]) => {
        const gone = table.filter((r) => r.status === 'needs_attention' && ids.includes(r.id));
        for (const r of gone) table.splice(table.indexOf(r), 1);
        return gone;
      }),
    };
    return { service: service as unknown as PendingCommitsService & typeof service, table };
  }

  function harness(pending: PendingCommitsService, wait = { timeoutMs: 20_000, pollMs: 20 }, access = makeAccessControl()) {
    const git = makeGit();
    (git as unknown as Record<string, unknown>).remoteBranchExists = vi.fn().mockResolvedValue(true);
    const merge = vi.fn(async (): Promise<unknown> => ({ kind: 'merged', sha: 'merge-sha', mergeCommit: 'merge-sha' }));
    (git as unknown as Record<string, unknown>).mergeChangeRequest = merge;
    // Every working copy exists, and every path asked about is still missing from the repository:
    // a row that needs attention stays, as these tests are about the wait, not the clearing.
    (git as unknown as Record<string, unknown>).unpublishedPaths = vi.fn(async (_ws: string, _b: string, paths: string[]) => new Set(paths));
    const workspaces = makeWorkspaceService();
    (workspaces.hasBootstrappedWorkspace as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    const svc = new VersionControlService(
      makeDb([{ number: 12, sourceBranch: primaryBranch('alice/feat'), targetBranch: DEFAULT_BRANCH, state: 'open' }]),
      git, makePrs(), makeChangeRequestReview(), workspaces, access, makeFileLockService(),
      pending, testKbContext(), openChangeGate(),
    );
    svc.mergeWaitForPendingCommits = wait;
    return { svc, git, merge };
  }

  it('lands a write still queued on the source: the worker commits it while the merge waits, no retry', async () => {
    // The shared remote, as `mergeChangeRequest` sees it: what each branch has
    // been PUSHED with. The write below is on disk, not here yet.
    const remote = new Map<string, Set<string>>([[SOURCE, new Set()], [TARGET, new Set()]]);
    const { service } = memoryQueue();
    const { svc, merge } = harness(service);
    merge.mockImplementation(async () => {
      const missing = [...remote.get(SOURCE)!].filter((p) => !remote.get(TARGET)!.has(p));
      if (missing.length === 0) return { kind: 'merged', sha: 'target-tip', mergeCommit: null };
      missing.forEach((p) => remote.get(TARGET)!.add(p));
      return { kind: 'merged', sha: 'merge-commit', mergeCommit: 'merge-commit' };
    });

    // The REAL worker drains the queue; its commit driver pushes to the remote
    // after a moment, the way a commit + push takes a few seconds.
    const worker = new PendingCommitsWorker({
      service,
      versionControl: {
        runPendingCommit: async (_ws: string, branch: string, path: string) => {
          await new Promise((r) => setTimeout(r, 150));
          remote.get(branch)!.add(path);
        },
      },
      recoveryAgent: { run: vi.fn() } as never,
      feedback: { notify: vi.fn() } as never,
      workspaces: { knownWorkspaces: () => [{ id: encodeURIComponent(SOURCE), branch: SOURCE }] },
      recoveryBot: { id: 'bot', email: 'bot@example.com', name: 'Bot' },
    });

    // The write tool answered: the bytes are on disk and a row is queued.
    await service.enqueue({
      workspaceId: encodeURIComponent(SOURCE),
      branch: SOURCE,
      path: 'knowledge-base/Notes/New.md',
      authorEmail: 'alice@example.com',
      authorName: 'Alice',
    });
    worker.start();
    try {
      // …and the agent merges in the same breath.
      const outcome = await svc.mergeBranch(makeUser(), SOURCE, TARGET);
      expect(outcome).toEqual({ kind: 'merged', sha: 'merge-commit' });
      expect(remote.get(TARGET)!.has('knowledge-base/Notes/New.md')).toBe(true);
      // One merge, after the commit landed — not an empty one first.
      expect(merge).toHaveBeenCalledTimes(1);
      expect(service.queuedOnBranch.mock.calls.length).toBeGreaterThan(1);
    } finally {
      await worker.stop();
    }
  });

  it('answers pending-commits after the bound when the source\'s commit cannot land, and merges nothing', async () => {
    // The worker is stopped: the row stays queued.
    const { service } = memoryQueue([row()]);
    const { svc, merge, git } = harness(service, { timeoutMs: 200, pollMs: 20 });
    const started = Date.now();
    const outcome = await svc.mergeBranch(makeUser(), SOURCE, TARGET);
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    expect(outcome).toEqual({
      kind: 'pending-commits',
      branch: SOURCE,
      pending: 1,
      message: expect.stringMatching(/still being committed.*Nothing was merged.*Retry the merge shortly/),
    });
    expect(merge).not.toHaveBeenCalled();
    expect(git.pull).not.toHaveBeenCalled();
  });

  it('bounds the wait well inside the timeout an agent\'s call is forwarded under', () => {
    const svc = new VersionControlService(
      makeDb(), makeGit(), makePrs(), makeChangeRequestReview(), makeWorkspaceService(), makeAccessControl(),
      makeFileLockService(), makePendingCommits(), testKbContext(), openChangeGate(),
    );
    // Over `/api/mcp` the call reaches the tool through `@utcp/http`, whose
    // request timeout cannot be set per template. A wait that ran to that
    // ceiling answered "timeout of 30000ms exceeded" instead of
    // `pending-commits` (Local Testing, attempt 1). The wait and the merge after
    // it must both fit, so the bound leaves ten seconds for the merge.
    const forwarding = (new HttpCommunicationProtocol() as unknown as { _axiosInstance: { defaults: { timeout: number } } })
      ._axiosInstance.defaults.timeout;
    expect(forwarding).toBe(30_000);
    expect(svc.mergeWaitForPendingCommits.timeoutMs).toBe(20_000);
    expect(forwarding - svc.mergeWaitForPendingCommits.timeoutMs).toBeGreaterThanOrEqual(10_000);
  });

  it('answers pending-commits at once, with the worker\'s message, when a queued commit needs attention', async () => {
    const { service } = memoryQueue([
      row({ status: 'needs_attention', lastError: 'push rejected: protected ref' }),
      row(),
    ]);
    // The default 20-second bound: an answer well inside it shows no wait.
    const { svc, merge } = harness(service, { timeoutMs: 20_000, pollMs: 20 });
    const started = Date.now();
    const outcome = await svc.mergeBranch(makeUser(), SOURCE, TARGET);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(outcome).toEqual({
      kind: 'pending-commits',
      branch: SOURCE,
      pending: 2,
      needsAttention: 'push rejected: protected ref',
      // The access stub reads nothing as readable: the file is counted, never named.
      stuck: { files: [], more: 1 },
      message: expect.stringContaining('push rejected: protected ref'),
    });
    // Asked once, then once more after the rows with nothing left to push were cleared.
    expect(service.queuedOnBranch).toHaveBeenCalledTimes(2);
    expect(merge).not.toHaveBeenCalled();
  });

  /** An access stub that reads exactly these repository paths. */
  const reading = (...repoPaths: string[]) => {
    const access = makeAccessControl();
    (access.canReadBatch as ReturnType<typeof vi.fn>).mockImplementation(async (_ws: string, _email: string, asked: string[]) =>
      new Map(asked.map((p) => [p, repoPaths.includes(p)])),
    );
    return access;
  };

  // A pull conflict's row carries the path as git names it, from the
  // repository's root. It is a file of the repository like any other stuck
  // save, under the same read rules, not a path outside it that has none.
  it('asks the read rules of a stuck file spelled from the repository\'s root, as of one spelled from the workspace', async () => {
    const rows = () => [
      row({ status: 'needs_attention', lastError: 'push rejected', path: 'Plugins/x/SKILL.md' }),
      row({ status: 'needs_attention', lastError: 'push rejected', path: 'knowledge-base/Secret.md' }),
    ];
    // Nothing readable: both are counted, neither is named.
    const closed = makeAccessControl();
    const refused = await harness(memoryQueue(rows()).service, undefined, closed).svc.mergeBranch(makeUser(), SOURCE, TARGET);
    expect(refused).toMatchObject({ kind: 'pending-commits', stuck: { files: [], more: 2 } });
    expect((closed.canReadBatch as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[2])).toEqual([
      ['Plugins/x/SKILL.md', 'Secret.md'],
    ]);
    // Each one readable is named as its row spells it.
    const named = await harness(memoryQueue(rows()).service, undefined, reading('Plugins/x/SKILL.md')).svc.mergeBranch(makeUser(), SOURCE, TARGET);
    expect(named).toMatchObject({ kind: 'pending-commits', stuck: { files: ['Plugins/x/SKILL.md'], more: 1 } });
    const other = await harness(memoryQueue(rows()).service, undefined, reading('Secret.md')).svc.mergeBranch(makeUser(), SOURCE, TARGET);
    expect(other).toMatchObject({ kind: 'pending-commits', stuck: { files: ['knowledge-base/Secret.md'], more: 1 } });
  });

  it('names the stuck files from the read that refused, so a failing second read cannot turn the refusal into an error', async () => {
    const { service } = memoryQueue([row({ status: 'needs_attention', lastError: 'push rejected', path: 'Plugins/x/SKILL.md' })]);
    service.listNeedsAttention.mockRejectedValue(new Error('connection reset'));
    const { svc } = harness(service, undefined, reading('Plugins/x/SKILL.md'));
    await expect(svc.mergeBranch(makeUser(), SOURCE, TARGET)).resolves.toMatchObject({
      kind: 'pending-commits',
      needsAttention: 'push rejected',
      stuck: { files: ['Plugins/x/SKILL.md'], more: 0 },
    });
  });

  it('answers nothing-to-merge with the target\'s tip when the source has nothing the target lacks', async () => {
    const { svc, merge } = harness(memoryQueue().service);
    merge.mockResolvedValue({ kind: 'merged', sha: 'target-tip', mergeCommit: null });
    expect(await svc.mergeBranch(makeUser(), SOURCE, TARGET)).toEqual({ kind: 'nothing-to-merge', sha: 'target-tip' });
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it('answers merged with the merge commit when the source has commits the target lacks and nothing is pending', async () => {
    const { svc } = harness(memoryQueue().service);
    expect(await svc.mergeBranch(makeUser(), SOURCE, TARGET)).toEqual({ kind: 'merged', sha: 'merge-sha' });
  });

  it('answers conflicts-need-resolution with the paths, as before', async () => {
    const { svc, merge } = harness(memoryQueue().service);
    merge.mockResolvedValue({ kind: 'conflicts', paths: ['A.md'] });
    expect(await svc.mergeBranch(makeUser(), SOURCE, TARGET)).toEqual({
      kind: 'conflicts-need-resolution',
      conflictedPaths: ['A.md'],
    });
  });

  it('refuses a merge an open change request proposes before any waiting', async () => {
    // A queued commit that would hold the merge for the full bound.
    const { service } = memoryQueue([row({ branch: primaryBranch('alice/feat') })]);
    const { svc, merge } = harness(service, { timeoutMs: 20_000, pollMs: 20 });
    const started = Date.now();
    const err = await svc.mergeBranch(makeUser(), primaryBranch('alice/feat'), DEFAULT_BRANCH).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(err).toMatchObject({ status: 409, payload: { kind: 'open-change-request-blocks-merge', number: 12 } });
    expect(service.queuedOnBranch).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
  });

  it('holds neither branch\'s lifecycle lock while it waits', async () => {
    const { service, table } = memoryQueue([row()]);
    const { svc, git } = harness(service, { timeoutMs: 5_000, pollMs: 20 });
    (git.createBranch as ReturnType<typeof vi.fn>).mockResolvedValue({ name: 'x' });
    const merging = svc.mergeBranch(makeUser(), SOURCE, TARGET);
    let mergeDone = false;
    void merging.then(() => (mergeDone = true));
    await new Promise((r) => setTimeout(r, 50));
    // Both keys `runOnBranchPair` takes: work under either completes while
    // the merge is still waiting on the source's queue.
    await svc.createBranch(encodeURIComponent(TARGET), TARGET);
    await svc.createBranch(encodeURIComponent(SOURCE), SOURCE);
    expect(git.createBranch).toHaveBeenCalledTimes(2);
    expect(mergeDone).toBe(false);
    // The commit lands; the merge goes on.
    table.splice(0, table.length);
    expect(await merging).toEqual({ kind: 'merged', sha: 'merge-sha' });
  });

  it('leaves the app\'s change-request apply as it was: no wait, same outcome', async () => {
    const { service } = memoryQueue([row({ branch: primaryBranch('alice/feat') })]);
    const prs = makePrs();
    const changeRequestReview = makeChangeRequestReview();
    const mergeResult = { prNumber: 4, sha: 'abc', mergedAt: 't' };
    (changeRequestReview.mergePr as ReturnType<typeof vi.fn>).mockResolvedValue(mergeResult);
    (prs.getPr as ReturnType<typeof vi.fn>).mockResolvedValue({ branch: primaryBranch('alice/feat'), base: primaryBranch('main') });
    const svc = new VersionControlService(makeDb(), makeGit(), prs, changeRequestReview, makeWorkspaceService(), makeAccessControl(), makeFileLockService(), service, testKbContext(), openChangeGate());
    const outcome = await svc.mergeChangeRequest(4, makeUser(), 'sha', [], 'open', 'PR title', primaryBranch('main'), primaryWorkspaceId('w1'), { bypass: true });
    expect(outcome).toEqual({ kind: 'merged', result: mergeResult });
    expect(service.queuedOnBranch).not.toHaveBeenCalled();
  });
});

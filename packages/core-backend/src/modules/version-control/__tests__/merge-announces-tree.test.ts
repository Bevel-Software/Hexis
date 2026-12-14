import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import type { VersionControlEvent } from '@bevel-software/platform-shared';

import type { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { FileLockService } from '../file-lock.service.js';
import type { PendingCommitsService } from '../pending-commits.service.js';
import type { VersionControlEventBus } from '../event-bus.js';
import type { Database } from '../../database/index.js';
import { VersionControlService } from '../version-control.service.js';
import { openChangeGate } from '../../../__tests__/open-change-gate.js';

/**
 * APPLYING A CHANGE REQUEST ANNOUNCES THE TREE IT REWROTE.
 *
 * The bug, found on staging: an approved `.tool` merged into the default
 * branch stayed invisible — to every open MCP connection and every browser —
 * for tens of seconds, once for 42.
 *
 * Why it was invisible is the whole point of this file. `mergePr` runs
 * `git merge --no-ff` in the TARGET branch's own workspace and pushes the
 * result, so the working tree already holds the merged files. The pull that
 * follows is then a no-op: the clone is at origin, `treeChanged` is false, and
 * `pullWorkspace` announces nothing — it announces a pull that moved the tree,
 * and this one did not move it, the merge did.
 *
 * Nothing else covered the gap. `change-request-merged` carries no branch and
 * no workspace, so `catalog-cache-invalidation.ts` cannot act on it; a later
 * `POST /api/sync/<branch>` answers "up-to-date" without pulling for the same
 * reason. The catalogs were left holding a scan of a tree that no longer
 * existed until an unrelated default-branch write dropped them, or their TTL
 * ran out — which is exactly why an unrelated write made the staleness vanish.
 */

const KB_DIR = 'knowledge-base';
const HEAD = primaryBranch('someone/add-a-tool');
const USER = { id: 'u1', email: 'someone@x.com', name: 'Someone' };

/**
 * A default branch this deployment chose, pinned for the whole file.
 *
 * The environment's pair (which `test-setup.ts` mirrors onto the shared
 * bindings) is what most fixtures run under, so a service that read THAT
 * would make these assertions agree with whatever it happens to say — and a
 * regression that hardcoded a branch name would still pass wherever the two
 * coincided. Deliberately NOT `main`, so `main` written into the emit would
 * fail here rather than slip through. The service is handed this model by
 * constructor, so nothing process-wide changes for the files after this one.
 */
const TRUNK = primaryBranch('trunk');
const kb = testKbContext({ kbDirName: KB_DIR, branchModel: { defaultBranch: 'trunk', protectedBranches: ['trunk'] } });

function noopAccessControl(): IAccessControl {
  return { invalidate: vi.fn() } as unknown as IAccessControl;
}

function makeSvc(
  opts: {
    base?: string;
    pullTreeChanged?: boolean;
    mergeThrows?: Error;
    pullThrows?: Error;
    /** The merge commit the apply made; absent, as an older answer carried none. */
    mergeCommit?: string | null;
    /** What `pathsChangedByCommit` answers for it, or the error it throws. */
    merged?: string[] | Error;
  } = {},
) {
  const base = opts.base ?? TRUNK;
  const events: VersionControlEvent[] = [];
  const bus = {
    emit: vi.fn((payload: VersionControlEvent) => {
      events.push(payload);
      return payload;
    }),
  } as unknown as VersionControlEventBus;

  const changeRequestReview = {
    mergePr: opts.mergeThrows
      ? vi.fn().mockRejectedValue(opts.mergeThrows)
      : vi.fn().mockResolvedValue({
          prNumber: 1,
          sha: 'merged-sha',
          mergedAt: 't',
          ...(opts.mergeCommit === undefined ? {} : { mergeCommit: opts.mergeCommit }),
        }),
  } as unknown as IChangeRequestReviewService;

  const git = {
    fetch: vi.fn().mockResolvedValue(undefined),
    // The real shape after a local merge + push: the clone is already at
    // origin, so the pull moves nothing.
    pull: opts.pullThrows
      ? vi.fn().mockRejectedValue(opts.pullThrows)
      : vi.fn().mockResolvedValue({ treeChanged: opts.pullTreeChanged ?? false }),
    readFileAtRef: vi.fn().mockResolvedValue(null), // no roles.yaml either side
    commitFile: vi.fn(),
    push: vi.fn(),
    pathsChangedByCommit:
      opts.merged instanceof Error
        ? vi.fn().mockRejectedValue(opts.merged)
        : vi.fn().mockResolvedValue(opts.merged ?? []),
    remoteBranchExists: vi.fn().mockResolvedValue(true),
    mergeIntoBranch: vi.fn(),
  } as unknown as GitService;

  const prs = {
    getPr: vi.fn().mockResolvedValue({ branch: HEAD, base }),
    getPrDetail: vi.fn().mockResolvedValue({ headSha: 'sha', approvals: [], state: 'open', title: 'T', base }),
    invalidateDetailCache: vi.fn(),
  } as unknown as PullRequestService;

  const workspaceService = {
    getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch) })),
    openForReading: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch) })),
    getWorkspacePath: vi.fn(async (id: string) => `/tmp/${id}`),
  } as unknown as WorkspaceService;

  // The one read the merge makes of the database afterwards: which branch
  // the request came from, to retire it. No row: nothing to retire, which is
  // git IO past the announcement and irrelevant here.
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  } as unknown as Database;

  const svc = new VersionControlService(
    db,
    git,
    prs,
    changeRequestReview,
    workspaceService,
    noopAccessControl(),
    { acquire: vi.fn(), release: vi.fn() } as unknown as FileLockService,
    { queuedOnBranch: vi.fn().mockResolvedValue({ queued: 0, stuck: [], needsAttention: null }) } as unknown as PendingCommitsService,
    kb,
    openChangeGate(),
    bus,
  );

  const merge = () => svc.mergeChangeRequest(1, USER, 'sha', [], 'open', 'T', base, primaryWorkspaceId('w1'), { bypass: false });
  const treeEvents = () => events.filter((e) => e.kind === 'fs-tree-changed');
  const fileEvents = () => events.filter((e) => e.kind === 'file-changed');
  return { svc, merge, events, treeEvents, fileEvents, git, bus, prs };
}

describe('applying a change request announces the tree it rewrote', () => {
  it('announces the default branch even though the post-merge pull moved nothing', async () => {
    const { merge, treeEvents } = makeSvc();

    await merge();

    // Exactly the signal `catalog-cache-invalidation.ts` subscribes to, naming
    // the workspace the merge rewrote — so the tool and skill catalogs are
    // dropped before the next `list_tools` reads them.
    expect(treeEvents()).toEqual([
      { kind: 'fs-tree-changed', workspaceId: encodeURIComponent(TRUNK), branch: TRUNK },
    ]);
    // The deployment's own default branch, read from the context the service
    // was handed rather than written into the emit: these two are the same
    // thing, and a hardcoded branch name would make them differ.
    expect(kb.defaultBranch).toBe(TRUNK);
  });

  /**
   * The pull FAILING does not make the announcement a lie. `mergePr` runs
   * `git merge --no-ff` in the target branch's OWN workspace and pushes from
   * there, so the merged bytes are on that disk before the pull is attempted —
   * a pull that then fails leaves the tree holding the merge, which is
   * precisely what the catalogs have to re-scan. (The pull is there for the
   * rarer case of someone else's commits, and its failure is already
   * best-effort: the merge has landed on origin either way.)
   */
  it('announces even when the post-merge pull fails', async () => {
    const { merge, treeEvents } = makeSvc({ pullThrows: new Error('origin unreachable') });

    await merge();

    expect(treeEvents()).toEqual([
      { kind: 'fs-tree-changed', workspaceId: encodeURIComponent(TRUNK), branch: TRUNK },
    ]);
  });

  /**
   * The request's row says `merged` as soon as `mergePr` answers, and the pull
   * that follows is git IO that can take seconds. A server-worker holding a
   * cached list of open requests kept serving this one as open for that long,
   * while a worker without a cached list already read it as merged: two
   * answers to one question, seen with eight workers. So the cached lists are
   * dropped (here and, through the drop's announcement, on every worker)
   * before the pull starts, not only after it.
   */
  it('drops the cached change-request lists before the post-merge pull, not only after it', async () => {
    const { merge, git, prs } = makeSvc();
    let droppedWhenThePullStarted = -1;
    vi.mocked(git.pull).mockImplementation(async () => {
      droppedWhenThePullStarted = vi.mocked(prs.invalidateDetailCache).mock.calls.length;
      return { treeChanged: false } as Awaited<ReturnType<GitService['pull']>>;
    });

    await merge();

    expect(droppedWhenThePullStarted).toBe(1);
    // And once more when the pull is over: a list read in between resolved its
    // touched paths against the tree as it was before the merge reached it.
    expect(prs.invalidateDetailCache).toHaveBeenCalledTimes(2);
    expect(prs.invalidateDetailCache).toHaveBeenCalledWith(1);
  });

  /**
   * The rare path where the clone WAS behind — someone else pushed between the
   * merge and the pull. The pull then announces the same tree, and a second
   * event buys a duplicate catalog re-scan and a duplicate browser refetch for
   * a change already reported.
   */
  it('does not announce twice when the pull already did', async () => {
    const { merge, treeEvents } = makeSvc({ pullTreeChanged: true });

    await merge();

    expect(treeEvents()).toHaveLength(1);
  });

  /** The announcement comes BEFORE the merge is reported, so a session that reacts to
   * `change-request-merged` by refetching cannot read a catalog that is still stale. */
  it('announces before it says the request was applied', async () => {
    const { merge, events } = makeSvc();

    await merge();

    const tree = events.findIndex((e) => e.kind === 'fs-tree-changed');
    const merged = events.findIndex((e) => e.kind === 'change-request-merged');
    expect(tree).toBeGreaterThanOrEqual(0);
    expect(merged).toBeGreaterThan(tree);
  });

  /**
   * The catalogs read the default branch and nothing else, and a merge into
   * some other base rewrote a tree they never scanned.
   */
  it('says nothing about a merge into another base that made no merge commit', async () => {
    const { merge, treeEvents } = makeSvc({ base: 'team/staging' });

    await merge();

    expect(treeEvents()).toEqual([]);
  });

  /** A merge that did not happen rewrote nothing. */
  it('says nothing when the merge failed', async () => {
    const { merge, treeEvents } = makeSvc({ mergeThrows: new Error('merge exploded') });

    await expect(merge()).rejects.toThrow('merge exploded');

    expect(treeEvents()).toEqual([]);
  });
});

/**
 * A MERGE THAT DELETES THE FILE ON SCREEN SAYS SO.
 *
 * Found on staging: a skill, a tool or a Knowledge file deleted on a branch
 * and merged into the one being viewed (an applied change request, an agent's
 * `merge_branch`) kept its old content on screen with no notice. The pages
 * learn of someone else's change from a `file-changed` for their path, and a
 * merge sent none: only the default branch's tree event, and nothing at all
 * for a merge into a draft with no checkout. A merge now announces its tree
 * and every path it changed, named after the person who merged, on any branch.
 */
describe('a merge announces every path it changed', () => {
  const MERGE = 'a'.repeat(40);
  const fileChanged = (branch: string, path: string) => ({
    kind: 'file-changed',
    workspaceId: encodeURIComponent(branch),
    branch,
    path: `${KB_DIR}/${path}`,
    newSha: MERGE,
    byUserId: USER.id,
    byUserName: USER.name,
  });

  it('applying a request into the default branch names each path it changed, after the person who applied it (a deleted path among them is tested at `pathsChangedByCommit`)', async () => {
    const { merge, git, treeEvents, fileEvents, events } = makeSvc({
      mergeCommit: MERGE,
      merged: ['Plugins/p/skills/s/SKILL.md', 'Plugins/p/x.tool'],
    });

    await merge();

    expect(git.pathsChangedByCommit).toHaveBeenCalledWith(encodeURIComponent(TRUNK), MERGE);
    expect(treeEvents()).toEqual([{ kind: 'fs-tree-changed', workspaceId: encodeURIComponent(TRUNK), branch: TRUNK }]);
    expect(fileEvents()).toEqual([
      fileChanged(TRUNK, 'Plugins/p/skills/s/SKILL.md'),
      fileChanged(TRUNK, 'Plugins/p/x.tool'),
    ]);
    // Still before the request is reported applied.
    expect(events.findIndex((e) => e.kind === 'change-request-merged')).toBeGreaterThan(
      events.findIndex((e) => e.kind === 'file-changed'),
    );
  });

  it('announces a merge into another base too: a page is open there as well', async () => {
    const { merge, treeEvents, fileEvents } = makeSvc({ base: 'team/staging', mergeCommit: MERGE, merged: ['Gone.md'] });

    await merge();

    expect(treeEvents()).toEqual([
      { kind: 'fs-tree-changed', workspaceId: encodeURIComponent('team/staging'), branch: 'team/staging' },
    ]);
    expect(fileEvents()).toEqual([fileChanged('team/staging', 'Gone.md')]);
  });

  it('sends the tree once when the pull already announced it, and the paths still', async () => {
    const { merge, treeEvents, fileEvents } = makeSvc({ pullTreeChanged: true, mergeCommit: MERGE, merged: ['Gone.md'] });

    await merge();

    expect(treeEvents()).toHaveLength(1);
    expect(fileEvents()).toEqual([fileChanged(TRUNK, 'Gone.md')]);
  });

  it('announces the tree alone when the paths cannot be listed, and the apply still succeeds', async () => {
    const { merge, treeEvents, fileEvents, events } = makeSvc({ mergeCommit: MERGE, merged: new Error('git diff failed') });

    await expect(merge()).resolves.toMatchObject({ kind: 'merged' });

    expect(treeEvents()).toHaveLength(1);
    expect(fileEvents()).toEqual([]);
    expect(events.some((e) => e.kind === 'change-request-merged')).toBe(true);
  });

  it('past the cap the tree event alone carries the news, as a sync does', async () => {
    const many = Array.from({ length: 201 }, (_, i) => `Bulk/${i}.md`);
    const { merge, treeEvents, fileEvents } = makeSvc({ mergeCommit: MERGE, merged: many });

    await merge();

    expect(treeEvents()).toHaveLength(1);
    expect(fileEvents()).toEqual([]);
  });

  describe('merge_branch into a draft with no checkout', () => {
    const DRAFT = primaryBranch('qa/scratch');
    function draftHarness(outcome: unknown) {
      const h = makeSvc({ merged: ['MergeGone.md'] });
      h.svc.bundleDraftsWith({ bundle: vi.fn(), pending: async () => false, writesToStore: async () => true });
      vi.mocked(h.git.mergeIntoBranch).mockResolvedValue(outcome as Awaited<ReturnType<GitService['mergeIntoBranch']>>);
      return h;
    }

    it('names the paths the merge brought, on the draft', async () => {
      const { svc, git, treeEvents, fileEvents } = draftHarness({ kind: 'merged', sha: MERGE, from: primaryBranch('qa/child'), resolvedPaths: [] });

      expect(await svc.mergeBranch(USER, primaryBranch('qa/child'), DRAFT)).toEqual({ kind: 'merged', sha: MERGE });

      expect(git.pathsChangedByCommit).toHaveBeenCalledWith(encodeURIComponent(DRAFT), MERGE);
      expect(treeEvents()).toEqual([{ kind: 'fs-tree-changed', workspaceId: encodeURIComponent(DRAFT), branch: DRAFT }]);
      expect(fileEvents()).toEqual([fileChanged(DRAFT, 'MergeGone.md')]);
    });

    it('says nothing when there was nothing to merge', async () => {
      const { svc, git, events } = draftHarness({ kind: 'nothing-to-merge', sha: MERGE, from: primaryBranch('qa/child') });

      expect(await svc.mergeBranch(USER, primaryBranch('qa/child'), DRAFT)).toEqual({ kind: 'nothing-to-merge', sha: MERGE });

      expect(git.pathsChangedByCommit).not.toHaveBeenCalled();
      expect(events).toEqual([]);
    });
  });

  /**
   * The other road through `mergeBranch`: the merge made in the target's own
   * checkout (a protected branch, or a draft whose saves are not held in the
   * database), announced through `pullMergeTarget` with the merge commit.
   */
  describe('merge_branch into a checkout', () => {
    function checkoutHarness(mergeCommit: string | null) {
      const h = makeSvc({ merged: ['MergeGone.md'] });
      (h.git as unknown as { mergeChangeRequest: unknown }).mergeChangeRequest = vi
        .fn()
        .mockResolvedValue({ kind: 'merged', sha: mergeCommit ?? 'tip', mergeCommit });
      return h;
    }

    it.each([TRUNK, primaryBranch('qa/checked-out')])('names the paths the merge brought into %s, after the person who merged', async (target) => {
      const { svc, git, treeEvents, fileEvents } = checkoutHarness(MERGE);

      expect(await svc.mergeBranch(USER, primaryBranch('qa/child'), target)).toEqual({ kind: 'merged', sha: MERGE });

      expect(git.pathsChangedByCommit).toHaveBeenCalledWith(encodeURIComponent(target), MERGE);
      expect(treeEvents()).toEqual([{ kind: 'fs-tree-changed', workspaceId: encodeURIComponent(target), branch: target }]);
      expect(fileEvents()).toEqual([fileChanged(target, 'MergeGone.md')]);
    });

    it('announces no path when there was nothing to merge', async () => {
      const { svc, git, fileEvents, treeEvents } = checkoutHarness(null);

      expect(await svc.mergeBranch(USER, primaryBranch('qa/child'), primaryBranch('qa/checked-out'))).toEqual({ kind: 'nothing-to-merge', sha: 'tip' });

      expect(git.pathsChangedByCommit).not.toHaveBeenCalled();
      expect(fileEvents()).toEqual([]);
      expect(treeEvents()).toEqual([]);
    });
  });
});

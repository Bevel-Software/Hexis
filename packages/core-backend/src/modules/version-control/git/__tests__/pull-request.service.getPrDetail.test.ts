import { describe, it, expect, vi } from 'vitest';

import { PullRequestService } from '../pull-request.service.js';
import type { Database } from '../../../database/index.js';
import type { WorkspaceService } from '../../../workspace/index.js';
import type { GitService } from '../git.service.js';
import type { IAccessControl } from '../../../access/index.js';

const ROW = {
  id: 'cr-7',
  number: 7,
  sourceBranch: 'alice/feature',
  targetBranch: 'current-company-state',
  title: 'Feature',
  body: '',
  authorEmail: 'alice@bevel.software',
  authorName: 'Alice',
  state: 'open',
  mergedSha: null,
  createdAt: new Date('2026-08-01T00:00:00Z'),
  updatedAt: null,
  closedAt: null,
};

function makeDb(row: Record<string, unknown> = ROW): Database {
  return {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [row] }),
      }),
    }),
  } as unknown as Database;
}

const BASE = 'b'.repeat(40);
const HEAD = 'a'.repeat(40);
const FORK = 'c'.repeat(40);

/**
 * A detail read is the hot path behind every change-request poll, every
 * approval click, and every merge. It resolves the SHAs first (that fetches
 * both refs), so the file list must be pinned to those same commits rather
 * than fetch and resolve again. The SHAs are read on every call (a new head
 * must show); while they stay the same, a recent detail is answered again
 * without reading the files or the approvals.
 */
describe('PullRequestService.getPrDetail — git work per read', () => {
  function harness(row: Record<string, unknown> = ROW) {
    const resolvePrShas = vi.fn(async () => ({ baseSha: BASE, headSha: HEAD }));
    const changedFilesForPr = vi.fn(async () => []);
    const forkPointForPr = vi.fn(async () => ({ mergeBaseSha: FORK, behind: true }));
    const pathsChangedBetween = vi.fn(async () => []);
    const git = {
      resolvePrShas,
      changedFilesForPr,
      forkPointForPr,
      pathsChangedBetween,
    } as unknown as GitService;
    const ensureRemotesFetched = vi.fn(async () => undefined);
    const workspace = {
      findAnyWorkspaceId: async () => 'ws-main',
      ensureRemotesFetched,
    } as unknown as WorkspaceService;
    const access = { canWriteAtRef: async () => false } as unknown as IAccessControl;
    const svc = new PullRequestService(makeDb(row), workspace, access, git);
    const getApprovalStates = vi.fn(async () => []);
    svc.setDetailEnricher({
      getApprovalStates,
      evaluateMergeGate: () => ({ mergeable: false, reasons: [], warnings: [] }),
    });
    return {
      svc,
      resolvePrShas,
      changedFilesForPr,
      forkPointForPr,
      pathsChangedBetween,
      getApprovalStates,
      ensureRemotesFetched,
    };
  }

  it('carries the body as stored, and no access request', async () => {
    const plain = await harness().svc.getPrDetail(7, { fresh: true });
    expect(plain?.body).toBe('');
    expect(plain).not.toHaveProperty('accessRequest');

    // A request an older release opened for access: its body is served as prose.
    const asked = await harness({ ...ROW, body: 'Rita asked for **Owner** on Research.' }).svc.getPrDetail(7, { fresh: true });
    expect(asked?.body).toBe('Rita asked for **Owner** on Research.');
    expect(asked).not.toHaveProperty('accessRequest');
  });

  it('pins the file list to the SHAs it just resolved, and keeps patches for a client read', async () => {
    const { svc, resolvePrShas, changedFilesForPr } = harness();
    const detail = await svc.getPrDetail(7, { fresh: true });

    expect(detail?.headSha).toBe(HEAD);
    expect(detail?.baseSha).toBe(BASE);
    expect(resolvePrShas).toHaveBeenCalledTimes(1);
    expect(changedFilesForPr).toHaveBeenCalledTimes(1);
    expect(changedFilesForPr).toHaveBeenCalledWith(
      'ws-main',
      'current-company-state',
      'alice/feature',
      { at: { baseSha: BASE, headSha: HEAD } },
    );
    // The SHAs (and their fetch) come first; the file list rides on it.
    expect(resolvePrShas.mock.invocationCallOrder[0]).toBeLessThan(
      changedFilesForPr.mock.invocationCallOrder[0]!,
    );
  });

  it('a client read is cached: the next plain read skips the diffs and the enrichment', async () => {
    const { svc, getApprovalStates, changedFilesForPr, forkPointForPr } = harness();
    const first = await svc.getPrDetail(7, { fresh: true });
    expect(await svc.getPrDetail(7)).toBe(first);
    expect(getApprovalStates).toHaveBeenCalledTimes(1);
    expect(changedFilesForPr).toHaveBeenCalledTimes(1);
    expect(forkPointForPr).toHaveBeenCalledTimes(1);
    // A fresh read (an approval, a merge) is never answered from it.
    await svc.getPrDetail(7, { fresh: true });
    expect(changedFilesForPr).toHaveBeenCalledTimes(2);
  });

  it('looking at a request shares the recent fetch of the clone; a fresh read fetches its branches', async () => {
    const { svc, resolvePrShas, ensureRemotesFetched } = harness();
    await svc.getPrDetail(7);
    expect(ensureRemotesFetched).toHaveBeenCalledTimes(1);
    expect(ensureRemotesFetched).toHaveBeenCalledWith('ws-main');
    expect(resolvePrShas).toHaveBeenLastCalledWith('ws-main', 'current-company-state', 'alice/feature', { fetch: false });
    await svc.getPrDetail(7, { fresh: true });
    expect(ensureRemotesFetched).toHaveBeenCalledTimes(1);
    expect(resolvePrShas).toHaveBeenLastCalledWith('ws-main', 'current-company-state', 'alice/feature', { fetch: true });
  });

  it('an internal read (patches: false) skips patches and is not cached', async () => {
    const { svc, changedFilesForPr, getApprovalStates } = harness();
    await svc.getPrDetail(7, { fresh: true, patches: false });
    expect(changedFilesForPr).toHaveBeenLastCalledWith(
      'ws-main',
      'current-company-state',
      'alice/feature',
      { at: { baseSha: BASE, headSha: HEAD }, patchCap: 0 },
    );
    // Not cached: the next plain read enriches again and asks for its own
    // (full) file list.
    await svc.getPrDetail(7);
    expect(getApprovalStates).toHaveBeenCalledTimes(2);
    expect(changedFilesForPr).toHaveBeenLastCalledWith(
      'ws-main',
      'current-company-state',
      'alice/feature',
      { at: { baseSha: BASE, headSha: HEAD } },
    );
  });

  it('carries the fork point and "needs updating", pinned to the same SHAs as the file list', async () => {
    const { svc, forkPointForPr } = harness();
    const detail = await svc.getPrDetail(7, { fresh: true });
    expect(forkPointForPr).toHaveBeenCalledWith('ws-main', { baseSha: BASE, headSha: HEAD });
    expect(detail?.mergeBaseSha).toBe(FORK);
    expect(detail?.behind).toBe(true);
    // Anonymous read: no viewer, no Update.
    expect(detail?.viewerCanUpdate).toBe(false);
  });

  it('the target moving on invalidates a cached detail, even with the head unchanged', async () => {
    const { svc, resolvePrShas, getApprovalStates } = harness();
    await svc.getPrDetail(7, { fresh: true });
    resolvePrShas.mockResolvedValueOnce({ baseSha: 'd'.repeat(40), headSha: HEAD });
    await svc.getPrDetail(7);
    expect(getApprovalStates).toHaveBeenCalledTimes(2);
  });
});

/**
 * The link on a change request is what an agent hands a person, so it is built
 * from the configured public frontend address — never from the source branch.
 */
describe('PullRequestService — change request link', () => {
  function detailWith(publicFrontendUrl?: string | null) {
    const git = {
      resolvePrShas: async () => ({ baseSha: BASE, headSha: HEAD }),
      changedFilesForPr: async () => [],
      forkPointForPr: async () => ({ mergeBaseSha: FORK, behind: false }),
    } as unknown as GitService;
    const workspace = {
      findAnyWorkspaceId: async () => 'ws-main',
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    const access = { canWriteAtRef: async () => false } as unknown as IAccessControl;
    const svc = new PullRequestService(makeDb(), workspace, access, git, publicFrontendUrl);
    svc.setDetailEnricher({
      getApprovalStates: async () => [],
      evaluateMergeGate: () => ({ mergeable: false, reasons: [], warnings: [] }),
    });
    return svc.getPrDetail(7, { fresh: true });
  }

  it('is absolute under a configured address, with no note', async () => {
    const detail = await detailWith('https://bevel.example.com');
    expect(detail?.number).toBe(7);
    expect(detail?.url).toBe('https://bevel.example.com/change-requests/7');
    expect(detail).not.toHaveProperty('urlNote');
    expect(detail?.url).not.toContain('alice');
    expect(detail?.url).not.toContain('feature');
  });

  it('includes a proxied deployment\'s path prefix', async () => {
    const detail = await detailWith('https://example.com/hexis/');
    expect(detail?.url).toBe('https://example.com/hexis/change-requests/7');
  });

  it('stays relative with a note when no address is configured', async () => {
    const detail = await detailWith(null);
    expect(detail?.number).toBe(7);
    expect(detail?.url).toBe('/change-requests/7');
    expect(detail?.urlNote).toBe('Set PUBLIC_FRONTEND_URL to get absolute links.');
  });
});

/**
 * `needsUpdate` — the answer the dialog acts on, as distinct from `behind`.
 *
 * `behind` is the honest git fact that the two branches have diverged. On a
 * knowledge base where every shared save commits to the default branch it is
 * true again minutes after every update, and acting on it made opening a
 * request pay for a merge on almost every open — for changes to files the
 * request does not contain. `needsUpdate` adds the half that matters: the
 * target changed a file THIS request also changes.
 */
describe('PullRequestService.getPrDetail — needsUpdate', () => {
  const FILE = 'Sales/Deal.md';
  const OTHER = 'Ops/Runbook.md';

  function harness(opts: {
    behind?: boolean;
    mergeBaseSha?: string | null;
    files?: { path: string; previousPath?: string }[];
    changedOnTarget?: string[];
    changedOnTargetError?: Error;
    state?: string;
  } = {}) {
    const resolvePrShas = vi.fn(async () => ({ baseSha: BASE, headSha: HEAD }));
    const changedFilesForPr = vi.fn(async () => (opts.files ?? [{ path: FILE }]) as never);
    const forkPointForPr = vi.fn(async () => ({
      mergeBaseSha: opts.mergeBaseSha === undefined ? FORK : opts.mergeBaseSha,
      behind: opts.behind ?? true,
    }));
    const pathsChangedBetween = opts.changedOnTargetError
      ? vi.fn().mockRejectedValue(opts.changedOnTargetError)
      : vi.fn(async () => opts.changedOnTarget ?? []);
    const git = {
      resolvePrShas,
      changedFilesForPr,
      forkPointForPr,
      pathsChangedBetween,
    } as unknown as GitService;
    const workspace = {
      findAnyWorkspaceId: async () => 'ws-main',
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    const access = { canWriteAtRef: async () => false } as unknown as IAccessControl;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ ...ROW, state: opts.state ?? 'open' }] }),
        }),
      }),
    } as unknown as Database;
    const svc = new PullRequestService(db, workspace, access, git);
    svc.setDetailEnricher({
      getApprovalStates: async () => [],
      evaluateMergeGate: () => ({ mergeable: false, reasons: [], warnings: [] }),
    });
    return { svc, pathsChangedBetween };
  }

  it('is false when the target moved in files this request does not change', async () => {
    // The case that made the message appear on essentially every open: a
    // shared save somewhere else in the knowledge base.
    const h = harness({ files: [{ path: FILE }], changedOnTarget: [OTHER] });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.behind).toBe(true);
    expect(detail?.needsUpdate).toBe(false);
  });

  it('is true when the target changed a file this request also changes', async () => {
    const h = harness({ files: [{ path: FILE }], changedOnTarget: [OTHER, FILE] });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.needsUpdate).toBe(true);
    // Intersected over the fork point → the target's tip: the same two
    // commits the rest of the detail is pinned to.
    expect(h.pathsChangedBetween).toHaveBeenCalledWith('ws-main', FORK, BASE);
  });

  it('asks git nothing at all when the request is not behind', async () => {
    // The common case, and the one that has to stay free.
    const h = harness({ behind: false });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.needsUpdate).toBe(false);
    expect(h.pathsChangedBetween).not.toHaveBeenCalled();
  });

  it('asks git nothing when the request changes no files', async () => {
    const h = harness({ files: [], changedOnTarget: [FILE] });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.needsUpdate).toBe(false);
    expect(h.pathsChangedBetween).not.toHaveBeenCalled();
  });

  it('counts a file the target RENAMED, under either of its names', async () => {
    // `pathsChangedBetween` runs without rename detection, so the target's
    // rename reports the path it left as well as the one it arrived at — and
    // a request still editing the old name is affected.
    const h = harness({
      files: [{ path: FILE }],
      changedOnTarget: [FILE, 'Sales/Deal-2026.md'],
    });
    expect((await h.svc.getPrDetail(7, { fresh: true }))?.needsUpdate).toBe(true);
  });

  it('counts a file THIS request renamed, under the name it came from', async () => {
    const h = harness({
      files: [{ path: 'Sales/Deal-final.md', previousPath: FILE }],
      changedOnTarget: [FILE],
    });
    expect((await h.svc.getPrDetail(7, { fresh: true }))?.needsUpdate).toBe(true);
  });

  it('is true when the branches share no history — there is nothing to intersect', async () => {
    const h = harness({ mergeBaseSha: null });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.needsUpdate).toBe(true);
    expect(h.pathsChangedBetween).not.toHaveBeenCalled();
  });

  it('is true when the comparison itself fails — an infra error is not "this is fine"', async () => {
    const h = harness({ changedOnTargetError: new Error('git exploded') });
    expect((await h.svc.getPrDetail(7, { fresh: true }))?.needsUpdate).toBe(true);
  });

  it('is false for a request that is not open, whatever git says', async () => {
    const h = harness({ state: 'merged', changedOnTarget: [FILE] });
    const detail = await h.svc.getPrDetail(7, { fresh: true });
    expect(detail?.needsUpdate).toBe(false);
    expect(detail?.behind).toBe(false);
  });
});

/**
 * Who may close or edit a request without being its author or an admin: the
 * holder of write on every path it changes, a moved file's previous path
 * included. The hints come from the same function the routes call
 * (`writesEveryChangedPath`), not from `viewerCanApprove`, which for a moved
 * file can be true on write at one end alone.
 */
describe('PullRequestService.getPrDetail — close and edit hints on a move', () => {
  const MOVE = {
    path: 'Shared/plan.md',
    previousPath: 'Finance/plan.md',
    status: 'renamed',
    additions: 0,
    deletions: 0,
    isBinary: false,
    sha: 'd'.repeat(40),
    rawUrl: '',
  };

  function harness(writable: (path: string) => boolean) {
    const git = {
      resolvePrShas: async () => ({ baseSha: BASE, headSha: HEAD }),
      changedFilesForPr: async () => [MOVE],
      forkPointForPr: async () => ({ mergeBaseSha: FORK, behind: false }),
      pathsChangedBetween: async () => [],
    } as unknown as GitService;
    const workspace = {
      findAnyWorkspaceId: async () => 'ws-main',
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    const canWriteBatch = vi.fn(async (_ws: string, _email: string, asked: string[]) =>
      new Map(asked.map((p) => [p, writable(p)])),
    );
    // Not an admin.
    const access = { canWrite: async () => false, isAdmin: async () => false, canWriteBatch } as unknown as IAccessControl;
    const svc = new PullRequestService(makeDb(), workspace, access, git);
    svc.setDetailEnricher({
      // The enricher is stubbed: the approval state is fixed, not computed,
      // and this suite tests only the close and edit hints. It is fixed at
      // `viewerCanApprove: true` so the hints are seen not to follow it.
      getApprovalStates: async () => [
        {
          path: MOVE.path,
          eligibleApprovers: { roles: ['finance'], users: [] },
          approvedBy: [],
          eligibilityResolved: true,
          isApproved: false,
          inMergeGate: true,
          viewerCanApprove: true,
        },
      ],
      evaluateMergeGate: () => ({ mergeable: false, reasons: [], warnings: [] }),
    });
    return { svc, canWriteBatch };
  }

  it('a person who writes only the destination is offered neither Close nor Edit', async () => {
    const { svc, canWriteBatch } = harness((p) => p.startsWith('Shared/'));
    const detail = await svc.getPrDetail(7, { fresh: true, viewerEmail: 'bob@bevel.software' });
    expect(detail?.approvals[0]?.viewerCanApprove).toBe(true);
    expect(detail?.viewerCanCancel).toBe(false);
    expect(detail?.viewerCanEdit).toBe(false);
    // Asked about both ends of the move.
    expect(canWriteBatch.mock.calls.at(-1)?.[2]).toEqual(['Shared/plan.md', 'Finance/plan.md']);
  });

  it('a person who writes only the source is offered neither Close nor Edit', async () => {
    const { svc } = harness((p) => p.startsWith('Finance/'));
    const detail = await svc.getPrDetail(7, { fresh: true, viewerEmail: 'bob@bevel.software' });
    expect(detail?.viewerCanCancel).toBe(false);
    expect(detail?.viewerCanEdit).toBe(false);
  });

  it('a person who writes both ends is offered Close and Edit', async () => {
    const { svc } = harness(() => true);
    const detail = await svc.getPrDetail(7, { fresh: true, viewerEmail: 'bob@bevel.software' });
    expect(detail?.viewerCanCancel).toBe(true);
    expect(detail?.viewerCanEdit).toBe(true);
  });
});

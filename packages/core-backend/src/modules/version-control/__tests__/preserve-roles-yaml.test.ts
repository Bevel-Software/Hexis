import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import type { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { FileLockService } from '../file-lock.service.js';
import { PendingCommitsService } from '../pending-commits.service.js';
import { VersionControlService } from '../version-control.service.js';
import type { Database } from '../../database/index.js';
import {
  PushNeedsAgentResolutionError,
  RolesYamlPreservationError,
  VersionControlDomainError,
} from '../../../shared/domain-errors.js';
import type { VersionControlEventBus } from '../event-bus.js';
import { openChangeGate } from '../../../__tests__/open-change-gate.js';
import { ApprovalCarryPendingError } from '../approval-carry-pending-error.js';

/**
 * Focused tests for the roles.yaml-preservation guard inside
 * `mergeChangeRequest`. The security property: a change request can NEVER carry
 * a roles.yaml change across its merge — if the CR's roles.yaml differs from the
 * base branch's, the base version is restored on the SOURCE branch (commit +
 * push) before the merge fires, so the merged diff has no roles.yaml change.
 * roles.yaml is mutable only via the admin Roles & Members surface.
 */

const KB_DIR = 'knowledge-base';
const BASE = 'current-company-state';
const HEAD = 'mallory/escalate';
const USER = { id: 'u-mallory', email: 'mallory@x.com', name: 'Mallory' };
const BASE_ROLES = 'roles:\n  Admin:\n    - admin@x.com\n';
const ATTACKER_ROLES = 'roles:\n  Admin:\n    - admin@x.com\n    - mallory@x.com\n';
/** The draft's head on origin when the guard runs. Not the `'sha'` the caller hands Apply. */
const PUBLISHED = 'published-sha';

function noopAccessControl(): IAccessControl {
  return {
    canWrite: vi.fn(), canWriteBatch: vi.fn(), canRead: vi.fn(), canReadBatch: vi.fn(),
    eligibleReaders: vi.fn(), canReadAtRef: vi.fn(),
    canDownload: vi.fn(), canOwner: vi.fn(), eligibleOwners: vi.fn(), eligibleDownloaders: vi.fn(),
    eligibleWriters: vi.fn(), eligibleWriterEmails: vi.fn(), eligibleOwnerEmails: vi.fn(),
    grantSources: vi.fn(), invalidate: vi.fn(), filesChanged: vi.fn(), headMoved: vi.fn(), findEmailByHash: vi.fn(), kbPrincipals: vi.fn(),
    validateRolesYaml: vi.fn(), canWriteAtRef: vi.fn(),
    canWriteBatchAtRef: vi.fn(), eligibleWritersAtRef: vi.fn(), eligibleWritersForPathsAtRef: vi.fn(),
  } as unknown as IAccessControl;
}

describe('mergeChangeRequest — roles.yaml preservation guard', () => {
  let root: string;
  let headRepoDir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'preserve-roles-'));
    // The source branch's per-branch workspace, laid out like the real one:
    // <root>/<encoded-branch>/<kbDir>/roles.yaml
    headRepoDir = path.join(root, encodeURIComponent(HEAD), KB_DIR);
    await fs.mkdir(headRepoDir, { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  function makeSvc(opts: {
    headRoles: string | null;
    baseRoles: string | null;
    commitFileResult?: unknown;
    /**
     * What the clone answers when asked whether its HEAD already holds all of
     * origin/<head>; an Error makes the probe throw instead.
     */
    headContainsOrigin?: boolean | Error;
    pushImpl?: () => Promise<void>;
    getPrResult?: { branch: string; base: string } | null;
    getPrDetailResult?: unknown;
    /** What git says differs between the head before the restore and the head after it. */
    changedPaths?: string[];
    /** How many approval rows the carry across the restore commit writes. */
    carried?: number;
    /** The draft's published head as the guard resolves it before restoring; an Error makes that fail. */
    publishedHead?: string | Error;
    // Simulate a concurrent editor already holding the roles.yaml lock. When set,
    // acquire returns { acquired: false } and the restore must fail-closed.
    lockHeldBy?: string;
    events?: VersionControlEventBus;
  }) {
    const ac = noopAccessControl();
    const changeRequestReview = {
      mergePr: vi.fn().mockResolvedValue({ prNumber: 1, sha: 'merged', mergedAt: 't' }),
      carryApprovalsForward: vi.fn().mockResolvedValue(opts.carried ?? 0),
    } as unknown as IChangeRequestReviewService;

    const workspaceService = {
      // The guard opens the request's head to be read: a checkout of it asked for fails the merge.
      getOrCreateForBranch: vi.fn(async (branch: string) => {
        if (branch === HEAD) throw new Error(`a checkout of "${branch}" was asked for`);
        return { id: encodeURIComponent(branch) };
      }),
      openForReading: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch) })),
      getWorkspacePath: vi.fn(async (id: string) => path.join(root, id)),
    } as unknown as WorkspaceService;

    const git = {
      fetch: vi.fn().mockResolvedValue(undefined),
      pull: vi.fn().mockResolvedValue({ treeChanged: true }),
      // Resolve roles.yaml at origin/<ref> from the per-test content.
      readFileAtRef: vi.fn(async (_ws: string, ref: string) =>
        ref === `origin/${BASE}` ? opts.baseRoles : ref === `origin/${HEAD}` ? opts.headRoles : null,
      ),
      commitFile: vi.fn().mockResolvedValue(
        'commitFileResult' in opts ? opts.commitFileResult : { sha: 'preserve-sha' },
      ),
      push: vi.fn(opts.pushImpl ?? (async () => undefined)),
      pathsChangedBetween: vi.fn().mockResolvedValue(opts.changedPaths ?? ['roles.yaml']),
      resolvePrShas: vi.fn(async () => {
        const head = opts.publishedHead ?? PUBLISHED;
        if (head instanceof Error) throw head;
        return { baseSha: 'base-sha', headSha: head };
      }),
      headContainsOrigin: vi.fn(async () => {
        const answer = opts.headContainsOrigin ?? false;
        if (answer instanceof Error) throw answer;
        return answer;
      }),
    } as unknown as GitService;

    const prs = {
      getPr: vi.fn().mockResolvedValue(
        opts.getPrResult === undefined ? { branch: HEAD, base: BASE } : opts.getPrResult,
      ),
      // After a preservation commit, mergeChangeRequest refreshes the CR detail
      // (fresh headSha + approvals) before merging. Deterministic stub.
      getPrDetail: vi.fn().mockResolvedValue(
        'getPrDetailResult' in opts
          ? opts.getPrDetailResult
          : { headSha: 'sha-after-preserve', approvals: [], state: 'open', title: 'Title', base: BASE },
      ),
      invalidateDetailCache: vi.fn(),
    } as unknown as PullRequestService;

    // The restore holds the SAME per-file lock a concurrent editor would (keyed
    // on `<kbDir>/roles.yaml`), so a live edit can't race the neutralisation.
    const acquire = vi.fn(async () =>
      opts.lockHeldBy
        ? { acquired: false as const, lock: { holderName: opts.lockHeldBy } }
        : { acquired: true as const, lock: { holderName: USER.name } },
    );
    const release = vi.fn(async () => undefined);
    const fileLocks = { acquire, release } as unknown as FileLockService;

    const svc = new VersionControlService(
      {} as unknown as Database,
      git, prs, changeRequestReview, workspaceService, ac,
      fileLocks, {} as unknown as PendingCommitsService,
      testKbContext({ kbDirName: KB_DIR }),
      openChangeGate(),
      opts.events,
    );
    // Conflicts are now surfaced by the local merge inside `changeRequestReview.mergePr`
    // (mocked to resolve here), so there's no provider "mergeable" pre-check to stub.
    return { svc, git, prs, changeRequestReview, fileLocks };
  }

  async function merge(svc: VersionControlService) {
    return svc.mergeChangeRequest(1, USER, 'sha', [], 'open', 'Title', BASE, 'w1', { bypass: false });
  }

  it('no-ops when the CR does not change roles.yaml (identical content)', async () => {
    const { svc, git, changeRequestReview } = makeSvc({ headRoles: BASE_ROLES, baseRoles: BASE_ROLES });
    await merge(svc);
    // No restore write/commit/push, but the merge still proceeds.
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).toHaveBeenCalledTimes(1);
  });

  it('no-ops when neither base nor head has a roles.yaml (both absent)', async () => {
    const { svc, git, changeRequestReview } = makeSvc({ headRoles: null, baseRoles: null });
    await merge(svc);
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).toHaveBeenCalledTimes(1);
  });

  it('restores base roles.yaml on the source branch when the CR changed it (escalation guard)', async () => {
    // Seed the source workspace with the ATTACKER version, as it would be after
    // reset-to-origin of the CR head.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const { svc, git, changeRequestReview, fileLocks } = makeSvc({ headRoles: ATTACKER_ROLES, baseRoles: BASE_ROLES });

    await merge(svc);

    // The restore ran under the SAME per-file lock a human/agent editor uses,
    // keyed on the workspace-relative `<kbDir>/roles.yaml` path on the SOURCE
    // branch — so a concurrent edit can't slip past the neutralisation.
    expect(fileLocks.acquire).toHaveBeenCalledWith(
      encodeURIComponent(HEAD),
      HEAD,
      `${KB_DIR}/roles.yaml`,
      USER,
    );
    // The working-tree roles.yaml was rewritten back to the BASE version...
    const onDisk = await fs.readFile(path.join(headRepoDir, 'roles.yaml'), 'utf-8');
    expect(onDisk).toBe(BASE_ROLES);
    // ...committed (single-path, not `add -A`) + pushed on the SOURCE branch...
    expect(git.commitFile).toHaveBeenCalledWith(
      encodeURIComponent(HEAD),
      USER,
      'roles.yaml',
      expect.stringMatching(/preserve official roles\.yaml/i),
      true,
    );
    expect(git.push).toHaveBeenCalledWith(encodeURIComponent(HEAD), USER);
    // ...the lock was released after the inline commit...
    expect(fileLocks.release).toHaveBeenCalledWith(
      encodeURIComponent(HEAD),
      HEAD,
      `${KB_DIR}/roles.yaml`,
      USER,
    );
    // ...and only THEN does the merge proceed.
    expect(changeRequestReview.mergePr).toHaveBeenCalledTimes(1);
  });

  it('ABORTS the merge when roles.yaml is locked by a concurrent editor (fail-closed)', async () => {
    // A same-branch editor holds the roles.yaml lock. The restore must NOT race
    // it — acquire returns { acquired: false }, so the merge aborts rather than
    // writing over (or being overwritten by) the live edit.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      lockHeldBy: 'Someone Else',
    });

    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    // Nothing was written/committed/pushed, and the merge never ran.
    expect(git.commitFile).not.toHaveBeenCalled();
    expect(git.push).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
    // The on-disk attacker version is untouched — the lock holder's edit stands.
    const onDisk = await fs.readFile(path.join(headRepoDir, 'roles.yaml'), 'utf-8');
    expect(onDisk).toBe(ATTACKER_ROLES);
  });

  it('restores by deleting roles.yaml when the base branch has none', async () => {
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const { svc, git } = makeSvc({ headRoles: ATTACKER_ROLES, baseRoles: null });

    await merge(svc);

    await expect(fs.access(path.join(headRepoDir, 'roles.yaml'))).rejects.toThrow();
    expect(git.commitFile).toHaveBeenCalled();
    expect(git.push).toHaveBeenCalled();
  });

  it('ABORTS the merge when the host refuses the restore push, keeping the restore locally (409, saved-locally, banner)', async () => {
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const emit = vi.fn();
    const { svc, git, changeRequestReview, fileLocks } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      pushImpl: async () => {
        throw new Error('git push failed: remote: Internal Server Error');
      },
      events: { emit } as unknown as VersionControlEventBus,
    });

    const err = await merge(svc).catch((e: unknown) => e);
    // Answered like every refused push — not the 502 preservation error, and
    // never a raw 500.
    expect(err).toBeInstanceOf(PushNeedsAgentResolutionError);
    expect((err as PushNeedsAgentResolutionError).status).toBe(409);
    expect((err as Error).message).toContain(`Saved locally on "${HEAD}"`);
    expect(JSON.stringify((err as PushNeedsAgentResolutionError).payload)).not.toContain('Internal Server Error');
    // Fail-closed: the merge must NOT have run — origin still carries the
    // divergent roles.yaml.
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
    // The local result stays: base version on disk, committed, lock dropped.
    expect(await fs.readFile(path.join(headRepoDir, 'roles.yaml'), 'utf-8')).toBe(BASE_ROLES);
    expect(git.commitFile).toHaveBeenCalled();
    expect(fileLocks.release).toHaveBeenCalled();
    // A refusal is not a divergence: no cooperative pull-rebase, no retry.
    expect(git.push).toHaveBeenCalledTimes(1);
    expect(git.pull).not.toHaveBeenCalledWith(expect.anything(), { preserveMerges: true });
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'git-sync-failed', workspaceId: HEAD, branch: HEAD }),
    );
  });

  it('a non-fast-forward restore push takes the cooperative pull-rebase, then the merge proceeds', async () => {
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    let pushes = 0;
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      pushImpl: async () => {
        if (pushes++ === 0) throw new Error('push rejected: non-fast-forward');
      },
    });

    await merge(svc);
    expect(git.pull).toHaveBeenCalled();
    expect(git.push).toHaveBeenCalledTimes(2);
    expect(changeRequestReview.mergePr).toHaveBeenCalledTimes(1);
  });

  it('ABORTS the merge if the CR (PR) cannot be resolved', async () => {
    const { svc, changeRequestReview } = makeSvc({ headRoles: BASE_ROLES, baseRoles: BASE_ROLES, getPrResult: null });
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });

  it('refreshes the merge inputs from the updated PR head after a preservation commit', async () => {
    // The restore commit advances the source head, so the caller's headSha/approvals
    // (resolved pre-preservation) go stale. mergeChangeRequest must re-resolve them
    // from the live PR before merging, not forward the originals.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const { svc, prs, changeRequestReview } = makeSvc({ headRoles: ATTACKER_ROLES, baseRoles: BASE_ROLES });

    await merge(svc);

    expect(prs.getPrDetail).toHaveBeenCalledWith(1, expect.objectContaining({ fresh: true }));
    // mergePr is called with the REFRESHED head sha, not the original 'sha'.
    expect(changeRequestReview.mergePr).toHaveBeenCalledWith(
      1, USER, 'sha-after-preserve', [], 'open', 'Title', BASE, 'w1', { bypass: false },
    );
  });

  it('does NOT refresh (keeps the caller inputs) when the CR does not touch roles.yaml', async () => {
    // No preservation commit → no head advance → nothing to refresh; the original
    // headSha/approvals flow straight through.
    const { svc, prs, changeRequestReview } = makeSvc({ headRoles: BASE_ROLES, baseRoles: BASE_ROLES });
    await merge(svc);
    expect(prs.getPrDetail).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).toHaveBeenCalledWith(
      1, USER, 'sha', [], 'open', 'Title', BASE, 'w1', { bypass: false },
    );
  });

  it('ABORTS the merge when the restore produces no commit while origin still diverges (fail-closed)', async () => {
    // origin/base vs origin/head differ (restore required), but commitFile is a
    // no-op — e.g. the local checkout is out of sync and already matched base.
    // origin/head would still carry the divergent roles.yaml, so this must fail
    // closed rather than return "nothing to do".
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), BASE_ROLES);
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      commitFileResult: null,
    });
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(git.push).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });

  it('a merge retried after a refused restore push pushes the restore that is already committed, then merges', async () => {
    // The earlier attempt restored and committed roles.yaml on the source,
    // and the host refused the push (the 409 above). origin/head therefore
    // still diverges, the working tree already matches base, and commitFile
    // has nothing new — but the clone's HEAD holds the restore commit on top
    // of everything origin has. The retry must push it and merge, not refuse
    // "out of sync" forever.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), BASE_ROLES);
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      commitFileResult: null,
      headContainsOrigin: true,
    });
    await expect(merge(svc)).resolves.toMatchObject({ kind: 'merged' });
    expect(git.push).toHaveBeenCalledTimes(1);
    expect(changeRequestReview.mergePr).toHaveBeenCalled();
  });

  it('still ABORTS when the base version is on disk but the clone is BEHIND origin/head (fail-closed)', async () => {
    // The unsafe shape: HEAD never saw origin's divergent roles.yaml commit,
    // the working tree matches base, and the clone carries some unpushed
    // save. Pushing would rebase origin's divergent copy INTO HEAD first and
    // the merge would land it — so holding unpushed work is not the question,
    // holding all of origin is.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), BASE_ROLES);
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      commitFileResult: null,
      headContainsOrigin: false,
    });
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(git.push).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });

  it('ABORTS when the probe for "does HEAD hold origin/head" itself fails (fail-closed, not open)', async () => {
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), BASE_ROLES);
    const { svc, git, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      commitFileResult: null,
      headContainsOrigin: new Error("fatal: Not a valid object name refs/remotes/origin/mallory/escalate"),
    });
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(git.push).not.toHaveBeenCalled();
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });

  it('ABORTS the merge when the post-preservation CR detail cannot be reloaded (fail-closed)', async () => {
    // After a preservation commit advances the head, the gate inputs must be
    // re-resolved. If the fresh detail is unavailable, abort — never fall back to
    // the stale headSha/approvals.
    await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
    const { svc, changeRequestReview } = makeSvc({
      headRoles: ATTACKER_ROLES,
      baseRoles: BASE_ROLES,
      getPrDetailResult: null,
    });
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });

  /**
   * The restore commit is the server's own and moves the draft's head, which
   * is what an approval is pinned to. A draft cut before the target's
   * roles.yaml last changed gets one on every first Apply, so without a carry
   * every such request was refused with "need to re-approve" seconds after it
   * was approved (hx-approval-survives-the-update-apply-makes).
   */
  describe('approvals across the restore commit', () => {
    const APPROVED = [{ path: 'Sales/Deal.md', isApproved: true }];
    const STALE = [{ path: 'Sales/Deal.md', isApproved: false }];
    const after = (approvals: unknown) => ({
      headSha: 'sha-after-preserve', approvals, state: 'open', title: 'Title', base: BASE,
    });
    /** The gate's refusal while it waits on approvals, as `mergePr` throws it. */
    const gateRefusal = () =>
      new VersionControlDomainError('Merge gate rejected: Admin need to re-approve Sales/Deal.md after the latest push.', 422, {
        mergeBlockedReasons: ['Admin need to re-approve Sales/Deal.md after the latest push.'],
        awaitingApprovals: true,
        waitingPaths: ['Sales/Deal.md'],
      });
    const mocked = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

    async function restoring(opts: { changedPaths?: string[]; carried?: number; publishedHead?: string | Error } = {}) {
      await fs.writeFile(path.join(headRepoDir, 'roles.yaml'), ATTACKER_ROLES);
      const h = makeSvc({ headRoles: ATTACKER_ROLES, baseRoles: BASE_ROLES, ...opts });
      return {
        ...h,
        carry: mocked(h.changeRequestReview.carryApprovalsForward),
        mergePr: mocked(h.changeRequestReview.mergePr),
        getPrDetail: mocked(h.prs.getPrDetail),
        pathsChangedBetween: mocked(h.git.pathsChangedBetween),
      };
    }

    it('carries them from the head the restore replaced onto the head it left, by what git says changed', async () => {
      const h = await restoring({ carried: 1 });
      // The detail read before the rows exist, then the one read after them.
      h.getPrDetail.mockResolvedValueOnce(after(STALE)).mockResolvedValue(after(APPROVED));

      await expect(merge(h.svc)).resolves.toMatchObject({ kind: 'merged' });

      expect(h.pathsChangedBetween).toHaveBeenCalledWith('w1', PUBLISHED, 'sha-after-preserve');
      expect(h.carry).toHaveBeenCalledWith(1, PUBLISHED, 'sha-after-preserve', ['roles.yaml']);
      // The gate judges the approvals as they are AFTER the carry.
      expect(h.mergePr).toHaveBeenCalledWith(
        1, USER, 'sha-after-preserve', APPROVED, 'open', 'Title', BASE, 'w1', { bypass: false },
      );
      expect(h.carry.mock.invocationCallOrder[0]).toBeLessThan(h.mergePr.mock.invocationCallOrder[0]!);
    });

    it('hands the carry every path the head move changed, so an approval on one of them is not kept', async () => {
      // Which approvals survive is the carry's decision, made on this list:
      // it must be git's whole answer, not just roles.yaml.
      const h = await restoring({ changedPaths: ['roles.yaml', 'Sales/Deal.md'] });
      await merge(h.svc);
      expect(h.carry).toHaveBeenCalledWith(1, PUBLISHED, 'sha-after-preserve', ['roles.yaml', 'Sales/Deal.md']);
    });

    it('never carries from the head the caller read: approvals an author push made out of date stay so', async () => {
      // The author pushed between the read Apply started from ('sha') and the
      // restore. The approvals on 'sha' are out of date by the author's own
      // commit; the carry starts at the pushed head, where they are not.
      const h = await restoring({ publishedHead: 'pushed-by-author', carried: 0 });
      await merge(h.svc);
      expect(h.git.resolvePrShas).toHaveBeenCalledWith(encodeURIComponent(HEAD), BASE, HEAD);
      expect(h.carry).toHaveBeenCalledTimes(1);
      expect(h.carry).toHaveBeenCalledWith(1, 'pushed-by-author', 'sha-after-preserve', ['roles.yaml']);
      expect(h.pathsChangedBetween).not.toHaveBeenCalledWith('w1', 'sha', expect.anything());
    });

    it('restores and merges without a carry when the replaced head cannot be resolved', async () => {
      const h = await restoring({ publishedHead: new Error('no such ref') });
      await expect(merge(h.svc)).resolves.toMatchObject({ kind: 'merged' });
      expect(h.git.commitFile).toHaveBeenCalled();
      expect(h.carry).not.toHaveBeenCalled();
    });

    it('reads the detail once more only when rows were written', async () => {
      const none = await restoring({ carried: 0 });
      await merge(none.svc);
      expect(none.getPrDetail).toHaveBeenCalledTimes(1);

      const some = await restoring({ carried: 2 });
      await merge(some.svc);
      expect(some.getPrDetail).toHaveBeenCalledTimes(2);
    });

    it('carries nothing when the restore did not run', async () => {
      const h = makeSvc({ headRoles: BASE_ROLES, baseRoles: BASE_ROLES });
      await merge(h.svc);
      expect(h.git.pathsChangedBetween).not.toHaveBeenCalled();
      expect(h.changeRequestReview.carryApprovalsForward).not.toHaveBeenCalled();
    });

    it('a carry that fails says so and names the files the gate waits on, never that no file needs approving', async () => {
      const h = await restoring();
      h.carry.mockRejectedValueOnce(new Error('approval lock timed out'));
      h.mergePr.mockRejectedValue(gateRefusal());

      const err = await merge(h.svc).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApprovalCarryPendingError);
      expect((err as ApprovalCarryPendingError).status).toBe(503);
      expect((err as Error).message).toMatch(/could not yet carry the approvals/);
      expect((err as Error).message).toMatch(/so nothing was applied/);
      expect((err as Error).message).not.toMatch(/no file needs approving/i);
      expect((err as Error).message).toMatch(/Approval is still awaited on Sales\/Deal\.md;/);
      // By path alone: the gate's reasons name the approvers, and this text is kept as the last refusal.
      expect((err as Error).message).not.toMatch(/Admin|re-approve/);
      expect((err as ApprovalCarryPendingError).payload).toMatchObject({ waitingPaths: ['Sales/Deal.md'] });
      expect((err as ApprovalCarryPendingError).payload).not.toHaveProperty('mergeBlockedReasons');
    });

    // The carry still owed may be an earlier update's from the target, not this Apply's restore.
    it('names both ways the server updates a draft, since either may be the carry still owed', () => {
      const message = new ApprovalCarryPendingError(['Sales/Deal.md']).message;
      expect(message).toMatch(/^The server updated this draft \(an update from its target, or while applying it\)/);
    });

    it('a long list of waiting files is cut with a count, so the whole refusal fits the stored one', () => {
      const paths = Array.from({ length: 40 }, (_, i) => `Sales/Deals/${'very-long-folder-name-'.repeat(3)}${i}.md`);
      const message = new ApprovalCarryPendingError(paths).message;
      expect(message.length).toBeLessThanOrEqual(1000);
      expect(message).toMatch(/and \d+ more; any of those the update changed needs approving again\.$/);
      expect(message).toContain(paths[0]);
      // A single path longer than the room left is counted, not cut.
      expect(new ApprovalCarryPendingError(['x'.repeat(2000)]).message).toMatch(/awaited on 1 file;/);
    });

    it('a waiting file whose name carries a line break is named escaped, so it cannot forge a line', () => {
      const err = new ApprovalCarryPendingError(['Sales/a\nNothing to approve.md']);
      expect(err.message).toContain('Sales/a\\nNothing to approve.md');
      expect(err.message).not.toContain('\n');
      // The payload is data, not display: it keeps the path as it is.
      expect(err.payload).toMatchObject({ waitingPaths: ['Sales/a\nNothing to approve.md'] });
    });

    it('a carry that fails keeps every file the gate waits on, the one the update changed with the one it left alone', async () => {
      // Mixed: `Sales/Deal.md` waits only on the copy that failed; `Sales/Terms.md`
      // was changed by the head move, so its approval is out of date for real.
      const h = await restoring({ changedPaths: ['roles.yaml', 'Sales/Terms.md'] });
      h.carry.mockRejectedValueOnce(new Error('approval lock timed out'));
      const reasons = [
        'Admin need to re-approve Sales/Deal.md after the latest push.',
        'Admin need to re-approve Sales/Terms.md after the latest push.',
      ];
      h.mergePr.mockRejectedValue(
        new VersionControlDomainError(`Merge gate rejected: ${reasons.join('; ')}`, 422, {
          mergeBlockedReasons: reasons,
          awaitingApprovals: true,
          waitingPaths: ['Sales/Deal.md', 'Sales/Terms.md'],
        }),
      );

      const err = await merge(h.svc).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApprovalCarryPendingError);
      expect((err as Error).message).toMatch(/Approval is still awaited on Sales\/Deal\.md, Sales\/Terms\.md;/);
      expect((err as Error).message).toMatch(/any of those the update changed needs approving again/);
      expect((err as ApprovalCarryPendingError).payload).toMatchObject({ waitingPaths: ['Sales/Deal.md', 'Sales/Terms.md'] });
    });

    it('the next read tries the failed carry again, and the Apply after it goes through', async () => {
      const h = await restoring({ carried: 1 });
      // The gate and the detail behave as the real ones do: approved only
      // once the rows have been carried.
      let rowsCarried = false;
      h.carry.mockRejectedValueOnce(new Error('approval lock timed out')).mockImplementation(async () => {
        rowsCarried = true;
        return 1;
      });
      h.getPrDetail.mockImplementation(async () => after(rowsCarried ? APPROVED : STALE));
      h.mergePr.mockImplementation(async (...args: unknown[]) => {
        const approvals = args[3] as Array<{ isApproved?: boolean }>;
        if (!approvals.some((approval) => approval.isApproved)) throw gateRefusal();
        return { prNumber: 1, sha: 'merged', mergedAt: 't' };
      });
      await expect(merge(h.svc)).rejects.toBeInstanceOf(ApprovalCarryPendingError);
      expect(rowsCarried).toBe(false);

      // The read the Apply route makes before it merges.
      const read = await h.svc.getChangeRequestDetail(1, { fresh: true, workspaceId: 'w1' });
      expect(h.carry).toHaveBeenLastCalledWith(1, PUBLISHED, 'sha-after-preserve', ['roles.yaml']);
      expect(read?.approvals).toEqual(APPROVED);

      // Apply again, with what that read answered, as the route does.
      await expect(
        h.svc.mergeChangeRequest(1, USER, 'sha-after-preserve', read!.approvals, 'open', 'Title', BASE, 'w1', { bypass: false }),
      ).resolves.toMatchObject({ kind: 'merged' });
    });

    it('a gate refusal with no carry owed is passed on as the gate worded it', async () => {
      const h = await restoring({ carried: 1 });
      const refusal = gateRefusal();
      h.mergePr.mockRejectedValue(refusal);
      await expect(merge(h.svc)).rejects.toBe(refusal);
    });

    it('a refusal no approval answers keeps its own words while a carry is owed', async () => {
      // Somebody else applied the request while this Apply ran. The refusal
      // carries `mergeBlockedReasons` too, and it is true as worded.
      const h = await restoring();
      h.carry.mockRejectedValueOnce(new Error('approval lock timed out'));
      const alreadyMerged = new VersionControlDomainError('Merge gate rejected: This change request has already been merged.', 422, {
        mergeBlockedReasons: ['This change request has already been merged.'],
      });
      h.mergePr.mockRejectedValue(alreadyMerged);
      await expect(merge(h.svc)).rejects.toBe(alreadyMerged);
    });

    it('a failed carry does not stop a merge the gate lets through', async () => {
      const h = await restoring();
      h.pathsChangedBetween.mockRejectedValue(new Error('git exploded'));
      await expect(merge(h.svc)).resolves.toMatchObject({ kind: 'merged' });
      expect(h.carry).not.toHaveBeenCalled();
    });

    it('an error that is not the gate keeps its own words while a carry is owed', async () => {
      const h = await restoring();
      h.carry.mockRejectedValueOnce(new Error('approval lock timed out'));
      const other = new VersionControlDomainError('Merge failed: remote hung up', 502);
      h.mergePr.mockRejectedValue(other);
      await expect(merge(h.svc)).rejects.toBe(other);
    });
  });

  it('ABORTS the merge when reading roles.yaml fails for a non-absence reason (fail-closed)', async () => {
    // readFileAtRef now rethrows real git errors (only true absence maps to null),
    // so a fatal read must surface as RolesYamlPreservationError — never be mistaken
    // for "roles.yaml absent" and waved through.
    const { svc, git, changeRequestReview } = makeSvc({ headRoles: ATTACKER_ROLES, baseRoles: BASE_ROLES });
    (git.readFileAtRef as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('git show failed: fatal: unable to read tree object'),
    );
    await expect(merge(svc)).rejects.toBeInstanceOf(RolesYamlPreservationError);
    expect(changeRequestReview.mergePr).not.toHaveBeenCalled();
  });
});

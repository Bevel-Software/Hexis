import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/pg-proxy';
import type { AuthUser, DeleteBranchPreview, DeleteBranchResult } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { openChangeGate } from '../../../__tests__/open-change-gate.js';
import { GitService } from '../git/git.service.js';
import type { PullRequestService } from '../git/pull-request.service.js';
import type { IChangeRequestReviewService } from '../change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../../workspace/workspace.service.js';
import type { IAccessControl } from '../../access/access-control.interface.js';
import { FileLockService } from '../file-lock.service.js';
import type { PendingCommitsService } from '../pending-commits.service.js';
import type { Database } from '../../database/connection.js';
import { VersionControlHooks } from '../version-control-hooks.js';
import { VersionControlService } from '../version-control.service.js';
import type { VersionControlEventBus } from '../event-bus.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { makeFakeLockDb } from './fake-file-lock-db.js';
import {
  BranchAuthorshipError,
  BranchDeleteBlockedError,
  BranchNotFoundError,
  ProtectedBranchError,
} from '../../../shared/domain-errors.js';

/**
 * An agent's `delete_branch` (`deleteBranchChecked`) and the server's cleanup
 * of branches merged change requests left behind
 * (`retireLeftoverMergedBranches`).
 *
 * The change-request rows are answered by the REAL drizzle query, read back off
 * the SQL the pg-proxy driver hands over (the harness of
 * `version-control.service.branch-in-use.test.ts`): a stub answering by call order
 * would pass just as happily against a guard that asked about the wrong end of
 * a request, or the wrong state.
 */

interface CrRow {
  number: number;
  source_branch: string;
  target_branch: string;
  state: string;
  merged_sha: string | null;
}

/** The guarded closes the fake table applied, as `{ number, params }`. */
const closes: { number: number; params: unknown[] }[] = [];
/** The requests a failed deletion reopened. */
const reopens: number[] = [];

function fakeDb(rows: CrRow[]): Database {
  return drizzle(async (sql: string, params: unknown[]) => {
    if (/^\s*update/i.test(sql) && /"number"\s+in\s*\(/i.test(sql)) {
      // The reopen: `update … set state = 'open', closed_at = null … where number in (…) and state = 'closed'`.
      const hit = rows.filter((r) => r.state === 'closed' && params.includes(r.number) && params.includes('closed'));
      for (const row of hit) {
        row.state = 'open';
        reopens.push(row.number);
      }
      return { rows: hit.map((r) => [r.number]) };
    }
    if (/^\s*update/i.test(sql)) {
      // The guarded close: `update … set state, closed_at … where number = $n and state = 'open'`.
      const at = /"number"\s*=\s*\$(\d+)/.exec(sql);
      const number = at ? params[Number(at[1]) - 1] : undefined;
      const row = rows.find((r) => r.number === number && r.state === 'open');
      if (!row || !/"closed_at"/.test(sql)) return { rows: [] };
      row.state = 'closed';
      closes.push({ number: row.number, params });
      return { rows: [['row-id']] };
    }
    if (!/^\s*select/i.test(sql)) return { rows: [['row-id']] };
    const projection = (/^\s*select\s+(.+?)\s+from\s/is.exec(sql)?.[1] ?? '')
      .split(',')
      .map((item) => item.trim().replace(/.*"(\w+)"$/, '$1'));
    const byValue = new Map<unknown, string[]>();
    for (const m of sql.matchAll(/"(\w+)"\s*=\s*\$(\d+)/g)) {
      const value = params[Number(m[2]) - 1];
      byValue.set(value, [...(byValue.get(value) ?? []), m[1]!]);
    }
    if (!projection.length || projection.some((c) => !/^\w+$/.test(c))) {
      throw new Error(`fakeDb could not read the projection of: ${sql}`);
    }
    if (/\bwhere\b/i.test(sql) && byValue.size === 0) {
      throw new Error(`fakeDb could not read the predicate of: ${sql}`);
    }
    const matched = rows.filter((row) =>
      [...byValue].every(([value, columns]) => columns.some((c) => row[c as keyof CrRow] === value)),
    );
    return { rows: matched.map((row) => projection.map((c) => row[c as keyof CrRow])) };
  }) as unknown as Database;
}

const ADMIN: AuthUser = { id: 'u-ana', email: 'ana@example.com', name: 'Ana' };
const BOB: AuthUser = { id: 'u-bob', email: 'bob@example.com', name: 'Bob' };
const DEFAULT = primaryBranch('target-company-state');

type State = { exists: boolean; lastCommit: string | null; unmergedCommits: number };

interface Harness {
  svc: VersionControlService;
  git: {
    branchState: ReturnType<typeof vi.fn>;
    mayDeleteBranch: ReturnType<typeof vi.fn>;
    isAncestor: ReturnType<typeof vi.fn>;
    changedPathsForPr: ReturnType<typeof vi.fn>;
    deleteBranch: ReturnType<typeof vi.fn>;
  };
  fetch: ReturnType<typeof vi.fn>;
  deleted: string[];
  /** What the service announced to connected tabs. */
  emitted: { kind: string; number?: number }[];
  changeRequestHooks: { onChangeRequestOpened: ReturnType<typeof vi.fn>; runChangeRequestOpened: ReturnType<typeof vi.fn> };
  hasAnyActive: MockInstance<FileLockService['hasAnyActive']>;
}

/**
 * A service over a mocked git layer. `branches` is the shared repository as
 * the fetch left it; `ancestry` lists the `[tip, mergeCommit]` pairs that are
 * contained; `admins` may delete anything; `savesLanding` names the branches
 * whose checkout still has a save or a lock.
 */
function harness(opts: {
  rows?: CrRow[];
  branches?: Record<string, State>;
  ancestry?: [string, string][];
  admins?: string[];
  savesLanding?: string[];
  /** Branches whose checkout has a commit queued (no lock held). */
  commitsQueued?: string[];
  fetchFails?: boolean;
  /** The changes each open request proposes, by its source branch; absent, one file. `error`: undeterminable. */
  changes?: Record<string, string[] | 'error'>;
  /** Branches whose deletion fails at the host (the leased push is refused). */
  deleteFails?: string[];
  /** Change requests that cannot be read just now. */
  unreadable?: number[];
  /** Hold locks in a real (in-memory) lock store instead of answering from `savesLanding`. */
  realLocks?: boolean;
}): Harness {
  const deleted: string[] = [];
  const emitted: { kind: string; number?: number }[] = [];
  const changeRequestHooks = { onChangeRequestOpened: vi.fn(), runChangeRequestOpened: vi.fn(async () => []) };
  const rows = opts.rows ?? [];
  const branches = { ...(opts.branches ?? {}) };
  const git = {
    branchState: vi.fn(async (_ws: string, name: string): Promise<State> =>
      branches[name] ?? { exists: false, lastCommit: null, unmergedCommits: 0 },
    ),
    mayDeleteBranch: vi.fn(async (_ws: string, name: string, user: AuthUser) =>
      (opts.admins ?? [ADMIN.email]).includes(user.email) || name.replace(/^~primary~/, '').startsWith(`${user.email.split('@')[0]}/`),
    ),
    isAncestor: vi.fn(async (_ws: string, a: string, d: string) =>
      (opts.ancestry ?? []).some(([x, y]) => x === a && y === d),
    ),
    changedPathsForPr: vi.fn(async (_ws: string, _base: string, head: string) => {
      const c = opts.changes?.[head] ?? ['KnowledgeBase/f.md'];
      if (c === 'error') throw new Error('unknown branch');
      return c;
    }),
    deleteBranch: vi.fn(async (_ws: string, name: string) => {
      if (opts.deleteFails?.includes(name)) throw new Error(`stale info: "${name}" moved since it was checked`);
      deleted.push(name);
      const tip = branches[name]?.lastCommit ?? null;
      delete branches[name];
      return { lastCommit: tip };
    }),
    // What a merge touches besides the branch: the roles.yaml check and the target's pull.
    fetch: vi.fn(async () => {}),
    readFileAtRef: vi.fn(async () => 'roles: {}'),
    pull: vi.fn(async () => ({ treeChanged: false })),
  };
  const fetch = vi.fn(async () => {
    if (opts.fetchFails) throw new Error('git fetch origin failed — remote refs could not be refreshed');
  });
  const landing = new Set((opts.savesLanding ?? []).map(workspaceIdForBranch));
  const queued = new Set((opts.commitsQueued ?? []).map(workspaceIdForBranch));
  // The real service, for its gate on acquiring; what is held is mocked.
  const fileLocks = new FileLockService(opts.realLocks ? makeFakeLockDb().db : ({} as Database));
  const hasAnyActive = opts.realLocks
    ? vi.spyOn(fileLocks, 'hasAnyActive')
    : vi.spyOn(fileLocks, 'hasAnyActive').mockImplementation(async (ws: string) => landing.has(ws));
  const svc = new VersionControlService(
    fakeDb(rows),
    git as unknown as GitService,
    {
      invalidateDetailCache: vi.fn(),
      getPr: vi.fn(async (n: number) => {
        if (opts.unreadable?.includes(n)) throw new Error(`change request #${n} could not be read`);
        const row = rows.find((r) => r.number === n);
        return row
          ? { number: n, branch: row.source_branch, base: row.target_branch, state: row.state, url: `https://hexis.test/change-requests/${n}` }
          : null;
      }),
    } as unknown as PullRequestService,
    {
      // The merge itself: the request's row is marked merged, as the change-request review records it.
      mergePr: vi.fn(async (n: number) => {
        const row = rows.find((r) => r.number === n)!;
        row.state = 'merged';
        return { sha: `m${n}` };
      }),
    } as unknown as IChangeRequestReviewService,
    {
      getOrCreateForBranch: vi.fn(async (b: string) => ({ id: workspaceIdForBranch(b) })),
      // Opened to be read: the same workspace, with no checkout asked for.
      openForReading: vi.fn(async (b: string) => ({ id: workspaceIdForBranch(b) })),
      ensureRemotesFetched: fetch,
      hasBootstrappedWorkspace: vi.fn(async () => false),
    } as unknown as WorkspaceService,
    {} as IAccessControl,
    fileLocks,
    { hasAnyForWorkspace: vi.fn(async (ws: string) => queued.has(ws)) } as unknown as PendingCommitsService,
    testKbContext(),
    openChangeGate(),
    { emit: (e: { kind: string; number?: number }) => void emitted.push(e) } as unknown as VersionControlEventBus,
    undefined,
    changeRequestHooks,
  );
  return { svc, git, fetch, deleted, emitted, hasAnyActive, changeRequestHooks };
}

const merged = (number: number, source: string, sha: string | null): CrRow => ({
  number,
  source_branch: source,
  target_branch: DEFAULT,
  state: 'merged',
  merged_sha: sha,
});
const open = (number: number, source: string, target: string): CrRow => ({
  number,
  source_branch: source,
  target_branch: target,
  state: 'open',
  merged_sha: null,
});
const clean = (sha: string): State => ({ exists: true, lastCommit: sha, unmergedCommits: 0 });

async function refusal(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof Error)) throw new Error('expected a refusal, got a success');
  return err;
}

describe('deleteBranchChecked — an agent deletes a branch', () => {
  it("deletes a colleague's merged draft for an Admin, from the default branch's workspace, and answers its last commit", async () => {
    const h = harness({ branches: { [primaryBranch('ali/old-draft')]: clean('a1') } });
    const result = (await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/old-draft'))) as DeleteBranchResult;
    expect(result).toEqual({ kind: 'deleted', branch: primaryBranch('ali/old-draft'), lastCommit: 'a1', discardedCommits: 0, closedChangeRequests: [] });
    // Fetched strictly and freshly first, and acted from the default branch's
    // workspace — never the caller's, never the branch's own.
    expect(h.fetch).toHaveBeenCalledWith(workspaceIdForBranch(DEFAULT), { strict: true, force: true });
    expect(h.git.deleteBranch).toHaveBeenCalledWith(workspaceIdForBranch(DEFAULT), primaryBranch('ali/old-draft'), ADMIN, {
      expectTip: 'a1',
    });
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('refuses anyone who is neither the author nor an Admin, with the existing message, and deletes nothing', async () => {
    const h = harness({ branches: { [primaryBranch('ali/old-draft')]: clean('a1') } });
    const err = await refusal(h.svc.deleteBranchChecked(BOB, primaryBranch('ali/old-draft')));
    expect(err).toBeInstanceOf(BranchAuthorshipError);
    expect(err.message).toBe('Only the author of "ali/old-draft" can delete it.');
    expect(h.deleted).toEqual([]);
  });

  it("lets the author delete their own draft", async () => {
    const h = harness({ branches: { [primaryBranch('bob/draft')]: clean('b1') } });
    await expect(h.svc.deleteBranchChecked(BOB, primaryBranch('bob/draft'))).resolves.toMatchObject({ kind: 'deleted' });
    expect(h.deleted).toEqual([primaryBranch('bob/draft')]);
  });

  it('refuses a protected branch', async () => {
    const h = harness({ branches: { [DEFAULT]: clean('m1'), [primaryBranch('current-company-state')]: clean('c1') } });
    await expect(h.svc.deleteBranchChecked(ADMIN, DEFAULT)).rejects.toBeInstanceOf(ProtectedBranchError);
    await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('current-company-state'))).rejects.toBeInstanceOf(
      ProtectedBranchError,
    );
    expect(h.deleted).toEqual([]);
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('withdraws a change request open FROM the branch, though it still proposes something, and says which it closed', async () => {
    const rows = [open(12, primaryBranch('ali/draft'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'))).resolves.toMatchObject({
        kind: 'deleted',
        closedChangeRequests: [12],
      });
    } finally {
      spy.mockRestore();
    }
    expect(rows[0]!.state).toBe('closed');
    expect(h.deleted).toEqual([primaryBranch('ali/draft')]);
    // Logged as a withdrawal, not as an empty request.
    expect(lines.filter((l) => l.includes('closed change request #'))).toEqual([
      '[cr] closed change request #12 ("ali/draft" into "target-company-state") by u-ana: withdrawn when "ali/draft" was deleted',
    ]);
  });

  it('a request FROM the branch that cannot be read is not promised a withdrawal: the preview and the delete both refuse on it', async () => {
    const rows = [open(12, primaryBranch('ali/draft'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/draft')]: clean('a1') }, unreadable: [12] });
    const preview = (await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { dryRun: true })) as DeleteBranchPreview;
    expect(preview.canDelete).toBe(false);
    expect(preview.openChangeRequests).toMatchObject([{ number: 12, end: 'source', proposesNothing: false, withdrawn: false }]);
    expect(preview.refusals.join(' ')).toContain('#12');
    expect(preview.refusals.join(' ')).toContain('It could not be withdrawn just now');
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'open-change-request', number: 12 });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('refuses while a change request is open INTO the branch, naming it and saying who can act on it', async () => {
    const h = harness({ rows: [open(13, primaryBranch('ali/other'), primaryBranch('ali/draft'))], branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect(err).toBeInstanceOf(BranchDeleteBlockedError);
    expect((err as BranchDeleteBlockedError).status).toBe(409);
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({
      reason: 'open-change-request',
      number: 13,
      url: 'https://hexis.test/change-requests/13',
    });
    expect(err.message).toContain('#13');
    expect(err.message).toContain('https://hexis.test/change-requests/13');
    expect(err.message).toContain('open into "ali/draft"');
    // Someone else's proposal: its own author takes it back, the same way.
    expect(err.message).toContain('Its author withdraws it by deleting its own source branch, or an Admin can decline it in the app');
    expect(h.deleted).toEqual([]);
  });

  it('refuses a branch holding commits not on the default branch, saying how many', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a3', unmergedCommits: 3 } } });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect(err).toBeInstanceOf(BranchDeleteBlockedError);
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'unmerged-commits', unmergedCommits: 3 });
    expect(err.message).toContain('3 commits');
    expect(err.message).toContain('discardUnmerged');
    expect(h.deleted).toEqual([]);
  });

  it('with discardUnmerged, deletes it anyway and reports the discarded commits', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a3', unmergedCommits: 3 } } });
    await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged: true })).resolves.toEqual({
      kind: 'deleted',
      branch: primaryBranch('ali/draft'),
      lastCommit: 'a3',
      discardedCommits: 3,
      closedChangeRequests: [],
    });
  });

  it('refuses a branch with saves still landing, with or without discardUnmerged', async () => {
    const h = harness({
      branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a3', unmergedCommits: 3 } },
      savesLanding: [primaryBranch('ali/draft')],
    });
    for (const discardUnmerged of [false, true]) {
      const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged }));
      expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'saves-landing' });
      expect(err.message).toContain('Try again once they have landed');
    }
    expect(h.deleted).toEqual([]);
  });

  it("makes a draft's saves held in the database its commits before reading it: the commit they make counts as unmerged", async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    const bundled: string[] = [];
    let held = true;
    h.svc.bundleDraftsWith({
      bundle: async (workspaceId, branch) => {
        expect(workspaceId).toBe(workspaceIdForBranch(branch));
        bundled.push(branch);
        held = false;
        // The bundle commits the saves: the branch moves on by one commit of its own.
        await h.git.branchState.mockImplementation(async (_ws: string, name: string) =>
          name === primaryBranch('ali/draft') ? { exists: true, lastCommit: 'a2', unmergedCommits: 1 } : { exists: false, lastCommit: null, unmergedCommits: 0 },
        );
      },
      pending: async () => held,
    });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect(bundled).toEqual([primaryBranch('ali/draft')]);
    expect(err.message).toContain('1');
    expect(h.deleted).toEqual([]);
    // With discardUnmerged, the deletion goes ahead and reports the saves' commit as discarded.
    const result = (await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged: true })) as DeleteBranchResult;
    expect(result).toMatchObject({ kind: 'deleted', discardedCommits: 1 });
    // The deletion is guarded on the tip the saves' commit made.
    expect(h.git.deleteBranch).toHaveBeenCalledWith(workspaceIdForBranch(DEFAULT), primaryBranch('ali/draft'), ADMIN, { expectTip: 'a2' });
  });

  it('refuses, and deletes nothing, when the saves held in the database cannot be made commits', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    h.svc.bundleDraftsWith({
      bundle: async () => {
        throw new Error('the shared repository refused the push');
      },
      pending: async () => true,
    });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged: true }));
    expect(err.message).toContain('refused the push');
    expect(h.deleted).toEqual([]);
    expect(h.git.deleteBranch).not.toHaveBeenCalled();
  });

  it('commits nothing for a preview: the saves stay saves, and the draft is judged as its commits stand', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    const bundle = vi.fn(async () => {});
    h.svc.bundleDraftsWith({ bundle, pending: async () => true });
    await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { dryRun: true });
    expect(bundle).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  it('never bundles a protected branch', async () => {
    const h = harness({});
    const bundle = vi.fn(async () => {});
    h.svc.bundleDraftsWith({ bundle, pending: async () => false });
    await refusal(h.svc.deleteBranchChecked(ADMIN, DEFAULT));
    expect(bundle).not.toHaveBeenCalled();
  });

  it('refuses a branch with a commit still queued and no file held, with or without discardUnmerged', async () => {
    const h = harness({
      branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a3', unmergedCommits: 3 } },
      commitsQueued: [primaryBranch('ali/draft')],
    });
    for (const discardUnmerged of [false, true]) {
      const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged }));
      expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'saves-landing' });
    }
    expect(h.deleted).toEqual([]);
  });

  it('refuses a save whose lock was taken after the first check, and grants no lock while it deletes', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    // Nothing held at the first check; a save takes its lock before the delete.
    h.hasAnyActive.mockResolvedValueOnce(false).mockResolvedValue(true);
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'saves-landing' });
    expect(h.deleted).toEqual([]);

    // Once the checks pass, no save can start until the branch is gone.
    h.hasAnyActive.mockResolvedValue(false);
    let during: unknown = null;
    h.git.deleteBranch.mockImplementationOnce(async () => {
      during = await h.svc.acquireLock(workspaceIdForBranch(primaryBranch('ali/draft')), primaryBranch('ali/draft'), 'KnowledgeBase/f.md', BOB).catch((e: unknown) => e);
      return { lastCommit: 'a1' };
    });
    await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'));
    expect(during).toBeInstanceOf(Error);
    expect((during as { payload?: unknown }).payload).toMatchObject({ kind: 'branch-being-deleted' });
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('answers "no branch named …" for a name that is not a branch, never a success', async () => {
    const h = harness({});
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/no-such-branch')));
    expect(err).toBeInstanceOf(BranchNotFoundError);
    expect((err as BranchNotFoundError).status).toBe(404);
    expect(err.message).toContain('no branch named ali/no-such-branch');
    expect(h.git.deleteBranch).not.toHaveBeenCalled();
  });

  it('refuses, and deletes nothing, when the shared repository cannot be reached', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') }, fetchFails: true });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect(err).toBeInstanceOf(BranchDeleteBlockedError);
    expect((err as BranchDeleteBlockedError).status).toBe(503);
    expect(err.message).toContain('nothing was deleted');
    expect(h.git.branchState).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('dryRun changes nothing and reports existence, permission and why not, unmerged commits, open requests and the last commit', async () => {
    const h = harness({
      rows: [open(12, primaryBranch('ali/draft'), DEFAULT), open(14, primaryBranch('ali/other'), primaryBranch('ali/draft'))],
      branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a2', unmergedCommits: 2 } },
    });
    const preview = (await h.svc.deleteBranchChecked(BOB, primaryBranch('ali/draft'), { dryRun: true })) as DeleteBranchPreview;
    expect(preview).toMatchObject({
      kind: 'preview',
      branch: primaryBranch('ali/draft'),
      exists: true,
      canDelete: false,
      unmergedCommits: 2,
      openChangeRequests: [
        // The one from the branch would be withdrawn; only the one into it blocks.
        { number: 12, end: 'source', url: 'https://hexis.test/change-requests/12', proposesNothing: false, withdrawn: true },
        { number: 14, end: 'target', url: 'https://hexis.test/change-requests/14', proposesNothing: false, withdrawn: false },
      ],
      lastCommit: 'a2',
    });
    expect(preview.refusals).toHaveLength(3);
    expect(preview.refusals[0]).toBe('Only the author of "ali/draft" can delete it.');
    expect(preview.refusals.join(' ')).toContain('#14');
    expect(preview.refusals.join(' ')).not.toContain('#12');
    expect(preview.refusals.join(' ')).toContain('2 commits');
    expect(h.git.deleteBranch).not.toHaveBeenCalled();
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('dryRun of a deletable branch says it can be deleted; of a missing one, that it does not exist', async () => {
    const h = harness({ branches: { [primaryBranch('ali/draft')]: clean('a1') } });
    await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { dryRun: true })).resolves.toEqual({
      kind: 'preview',
      branch: primaryBranch('ali/draft'),
      exists: true,
      canDelete: true,
      refusals: [],
      unmergedCommits: 0,
      openChangeRequests: [],
      lastCommit: 'a1',
    });
    const missing = (await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/gone'), { dryRun: true })) as DeleteBranchPreview;
    expect(missing).toMatchObject({ exists: false, canDelete: false, lastCommit: null });
    expect(missing.refusals[0]).toContain('no branch named ali/gone');
    expect(h.deleted).toEqual([]);
  });

  it('a preview grants nothing: a commit pushed after it is refused at deletion', async () => {
    const branches: Record<string, State> = { [primaryBranch('ali/draft')]: clean('a1') };
    const h = harness({ branches });
    const preview = (await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { dryRun: true })) as DeleteBranchPreview;
    expect(preview.canDelete).toBe(true);
    // A colleague pushes before the delete.
    branches[primaryBranch('ali/draft')] = { exists: true, lastCommit: 'a2', unmergedCommits: 1 };
    h.git.branchState.mockImplementation(async (_ws: string, name: string) => branches[name]);
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'unmerged-commits', unmergedCommits: 1 });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.deleted).toEqual([]);
  });
});

describe('a change request that proposes nothing never blocks a deletion', () => {
  beforeEach(() => {
    closes.length = 0;
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('closes an empty request FROM the branch and one INTO it, then deletes — without waiting on its own lock', async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT), open(22, primaryBranch('ali/feature'), primaryBranch('ali/sync'))];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/sync')]: [], [primaryBranch('ali/feature')]: [] } });
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      // The request's source IS the branch being deleted: a self-wait would hang here.
      await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync'))).resolves.toMatchObject({ kind: 'deleted', lastCommit: 's1' });
    } finally {
      spy.mockRestore();
    }
    expect(rows.map((r) => r.state)).toEqual(['closed', 'closed']);
    expect(h.deleted).toEqual([primaryBranch('ali/sync')]);
    // Recorded as today's empty-close: closed, with a closing time.
    expect(closes.map((c) => c.number)).toEqual([21, 22]);
    const isTime = (v: unknown) => v instanceof Date || (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v));
    for (const c of closes) expect(c.params.some(isTime), String(c.params)).toBe(true);
    // One log line per close, naming the request, its branches and why.
    const closeLines = lines.filter((l) => l.includes('closed change request #'));
    expect(closeLines).toEqual([
      '[cr] closed change request #21 ("ali/sync" into "target-company-state") by u-ana: it proposes nothing (empty when "ali/sync" was deleted)',
      '[cr] closed change request #22 ("ali/feature" into "ali/sync") by u-ana: it proposes nothing (empty when "ali/sync" was deleted)',
    ]);
  });

  it('a request that still proposes something refuses, with the link, and closes nothing — not even the empty one beside it', async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT), open(23, primaryBranch('ali/other'), primaryBranch('ali/sync'))];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/sync')]: [] } });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'open-change-request', number: 23 });
    expect(err.message).toContain('https://hexis.test/change-requests/23');
    expect(err.message).toContain('Its author withdraws it by deleting its own source branch, or an Admin can decline it');
    expect(rows.map((r) => r.state)).toEqual(['open', 'open']);
    expect(h.deleted).toEqual([]);
  });

  it('a request INTO the branch whose changes cannot be determined counts as proposing something', async () => {
    const rows = [open(21, primaryBranch('ali/other'), primaryBranch('ali/sync'))];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/other')]: 'error' } });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'open-change-request', number: 21 });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('a request with a save still landing on its branch counts as proposing something', async () => {
    // The request comes INTO the branch being deleted; the save lands on its source.
    const rows = [open(22, primaryBranch('ali/feature'), primaryBranch('ali/sync'))];
    const h = harness({
      rows,
      branches: { [primaryBranch('ali/sync')]: clean('s1') },
      changes: { [primaryBranch('ali/feature')]: [] },
      savesLanding: [primaryBranch('ali/feature')],
    });
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'open-change-request', number: 22 });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('a deletion refused for another reason closes nothing', async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/sync')]: [] } });
    await expect(h.svc.deleteBranchChecked(BOB, primaryBranch('ali/sync'))).rejects.toBeInstanceOf(BranchAuthorshipError);
    expect(rows[0]!.state).toBe('open');
  });

  it('the preview reports an empty request as one the delete would close, and closes nothing', async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/sync')]: [] } });
    await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync'), { dryRun: true })).resolves.toMatchObject({
      canDelete: true,
      refusals: [],
      openChangeRequests: [{ number: 21, end: 'source', url: 'https://hexis.test/change-requests/21', proposesNothing: true }],
    });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('closes empty requests only after the last saves check: a save landing by then closes nothing', async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/sync')]: [] } });
    // Clear at the first check; landing by the one made inside the lock gate.
    h.hasAnyActive.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'saves-landing' });
    expect(rows[0]!.state).toBe('open');
    expect(closes).toEqual([]);
    expect(h.deleted).toEqual([]);
  });

  it('reopens the empty requests it closed when the deletion itself then fails', async () => {
    reopens.length = 0;
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT), open(22, primaryBranch('ali/feature'), primaryBranch('ali/sync'))];
    const h = harness({
      rows,
      branches: { [primaryBranch('ali/sync')]: clean('s1') },
      changes: { [primaryBranch('ali/sync')]: [], [primaryBranch('ali/feature')]: [] },
      deleteFails: [primaryBranch('ali/sync')],
    });
    await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync'))).rejects.toThrow(/stale info/);
    expect(closes.map((c) => c.number)).toEqual([21, 22]);
    expect(reopens.sort()).toEqual([21, 22]);
    expect(rows.map((r) => r.state)).toEqual(['open', 'open']);
    // Every tab was told each request went, and is told it is back.
    const told = (kind: string) => h.emitted.filter((e) => e.kind === kind).map((e) => e.number).sort();
    expect(told('change-request-rejected')).toEqual([21, 22]);
    expect(h.emitted.filter((e) => e.kind === 'change-request-opened')).toEqual([
      expect.objectContaining({ number: 21, source: primaryBranch('ali/sync'), target: DEFAULT }),
      expect.objectContaining({ number: 22, source: primaryBranch('ali/feature'), target: primaryBranch('ali/sync') }),
    ]);
    // A reopened request was opened once already: the deployment's
    // change-request-opened listeners are not told again.
    expect(h.changeRequestHooks.runChangeRequestOpened).not.toHaveBeenCalled();
    // The app's path, the same.
    reopens.length = 0;
    await expect(h.svc.deleteBranch(workspaceIdForBranch(DEFAULT), primaryBranch('ali/sync'), ADMIN)).rejects.toThrow(/stale info/);
    expect(reopens.sort()).toEqual([21, 22]);
    expect(rows.map((r) => r.state)).toEqual(['open', 'open']);
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('names the person by id, never by email address, on the close, reopen and deletion lines', async () => {
    // Log lines carry no email addresses: who acted is the user's id.
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT)];
    const h = harness({
      rows,
      branches: { [primaryBranch('ali/sync')]: clean('s1'), [primaryBranch('ali/old-draft')]: clean('a1') },
      changes: { [primaryBranch('ali/sync')]: [] },
      deleteFails: [primaryBranch('ali/sync')],
    });
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await expect(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync'))).rejects.toThrow(/stale info/);
      await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/old-draft'));
    } finally {
      spy.mockRestore();
    }
    const pick = (needle: string) => lines.filter((l) => l.includes(needle));
    expect(pick('closed change request #21')).toEqual([expect.stringContaining(' by u-ana: ')]);
    expect(pick('reopened change request #21')).toEqual([expect.stringContaining(' for u-ana: ')]);
    expect(pick('branch deleted by')).toEqual(['[workflow] branch deleted by u-ana: "ali/old-draft" at a1']);
    for (const line of lines) expect(line).not.toContain('@');
  });

  it("names the person by id on the close made when a request's page is opened", async () => {
    const rows = [open(23, primaryBranch('ali/page'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/page')]: clean('p1') }, changes: { [primaryBranch('ali/page')]: [] } });
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await expect(h.svc.closeEmptyChangeRequest(23, BOB)).resolves.toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(lines.filter((l) => l.includes('closed change request #23'))).toEqual([
      expect.stringContaining(' by u-bob: '),
    ]);
    for (const line of lines) expect(line).not.toContain('@');
  });

  it('a request the caller may not see is not in the preview at all, and is refused on without its number or link', async () => {
    // #21 is empty and #25 live; the caller can see neither.
    const rows = [open(21, primaryBranch('bob/sync'), DEFAULT), open(25, primaryBranch('ali/secret'), primaryBranch('bob/sync'))];
    const h = harness({ rows, branches: { [primaryBranch('bob/sync')]: clean('s1') }, changes: { [primaryBranch('bob/sync')]: [] } });
    const maySee = vi.fn(async (_number: number) => false);
    const preview = (await h.svc.deleteBranchChecked(BOB, primaryBranch('bob/sync'), { dryRun: true, maySee })) as DeleteBranchPreview;
    // The same answer as for a branch with no request on it, live or empty:
    // the preview tells nothing about a request the caller cannot see.
    const none = harness({ branches: { [primaryBranch('bob/sync')]: clean('s1') } });
    const onlyEmpty = harness({ rows: [open(21, primaryBranch('bob/sync'), DEFAULT)], branches: { [primaryBranch('bob/sync')]: clean('s1') }, changes: { [primaryBranch('bob/sync')]: [] } });
    for (const other of [none, onlyEmpty]) {
      await expect(other.svc.deleteBranchChecked(BOB, primaryBranch('bob/sync'), { dryRun: true, maySee })).resolves.toEqual(preview);
    }
    expect(preview).toMatchObject({ canDelete: true, refusals: [], openChangeRequests: [] });
    // Never judged, either.
    expect(h.git.changedPathsForPr).not.toHaveBeenCalled();
    const err = await refusal(h.svc.deleteBranchChecked(BOB, primaryBranch('bob/sync'), { maySee }));
    const payload = (err as BranchDeleteBlockedError).payload as Record<string, unknown>;
    expect(payload).toMatchObject({ reason: 'open-change-request' });
    expect(payload.number).toBeUndefined();
    expect(payload.url).toBeUndefined();
    expect(err.message).not.toMatch(/#25|change-requests\//);
    expect(rows.map((r) => r.state)).toEqual(['open', 'open']);
    // One the caller may see is still listed and named.
    maySee.mockImplementation(async (n: number) => n === 25);
    const seen = (await h.svc.deleteBranchChecked(BOB, primaryBranch('bob/sync'), { dryRun: true, maySee })) as DeleteBranchPreview;
    expect(seen.openChangeRequests.map((cr) => cr.number)).toEqual([25]);
    expect(seen.refusals.join(' ')).toContain('https://hexis.test/change-requests/25');
  });

  it("the app's delete closes an empty request too, and goes ahead", async () => {
    const rows = [open(21, primaryBranch('ana/sync'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ana/sync')]: clean('s1') }, changes: { [primaryBranch('ana/sync')]: [] } });
    await h.svc.deleteBranch(workspaceIdForBranch(DEFAULT), primaryBranch('ana/sync'), ADMIN);
    expect(rows[0]!.state).toBe('closed');
    expect(h.deleted).toEqual([primaryBranch('ana/sync')]);
    // No fetch-first in the app's path.
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("the app's delete still refuses on a request that proposes something, and closes nothing for a non-author", async () => {
    const rows = [open(21, primaryBranch('ali/sync'), DEFAULT), open(24, primaryBranch('ana/live'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/sync')]: clean('s1'), [primaryBranch('ana/live')]: clean('l1') }, changes: { [primaryBranch('ali/sync')]: [] } });
    await expect(h.svc.deleteBranch(workspaceIdForBranch(DEFAULT), primaryBranch('ana/live'), ADMIN)).rejects.toThrow(/open change request \(#24\)/);
    await expect(h.svc.deleteBranch(workspaceIdForBranch(DEFAULT), primaryBranch('ali/sync'), BOB)).rejects.toThrow(/open change request \(#21\)/);
    expect(rows.map((r) => r.state)).toEqual(['open', 'open']);
    expect(h.deleted).toEqual([]);
  });
});

describe('closeEmptyOpenChangeRequests — the background close', () => {
  it('closes the open requests that propose nothing and removes their source branch; leaves the rest open', async () => {
    const rows = [
      open(31, primaryBranch('ali/empty'), DEFAULT),
      open(32, primaryBranch('ali/live'), DEFAULT),
      open(33, primaryBranch('ali/unknown'), DEFAULT),
      open(34, primaryBranch('ali/saving'), DEFAULT),
    ];
    const h = harness({
      rows,
      admins: [],
      branches: { [primaryBranch('ali/empty')]: clean('e1'), [primaryBranch('ali/live')]: clean('l1') },
      changes: { [primaryBranch('ali/empty')]: [], [primaryBranch('ali/unknown')]: 'error', [primaryBranch('ali/saving')]: [] },
      savesLanding: [primaryBranch('ali/saving')],
    });
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(1);
    expect(rows.map((r) => r.state)).toEqual(['closed', 'open', 'open', 'open']);
    // Judged from the default branch's workspace after one fetch, not by cloning each request's branch.
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.git.changedPathsForPr).toHaveBeenCalledWith(workspaceIdForBranch(DEFAULT), DEFAULT, primaryBranch('ali/empty'), { fetch: false });
    // The source branch is removed as opening the page would, by `system`,
    // leased on the tip the request was judged empty at.
    expect(h.deleted).toEqual([primaryBranch('ali/empty')]);
    expect(h.git.deleteBranch).toHaveBeenCalledWith(
      workspaceIdForBranch(DEFAULT),
      primaryBranch('ali/empty'),
      expect.objectContaining({ email: 'system' }),
      { systemCleanup: true, expectTip: 'e1' },
    );
  });

  it('keeps the source branch when a save starts landing on it after the request was judged empty', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/empty')]: clean('e1') }, changes: { [primaryBranch('ali/empty')]: [] } });
    // Clear when the request is judged; a lock is held by the removal's check.
    h.hasAnyActive.mockResolvedValueOnce(false).mockResolvedValue(true);
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(1);
    expect(rows[0]!.state).toBe('closed');
    expect(h.deleted).toEqual([]);
  });

  it('grants no lock on the source branch while removing it', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/empty')]: clean('e1') }, changes: { [primaryBranch('ali/empty')]: [] } });
    let during: unknown = null;
    h.git.deleteBranch.mockImplementationOnce(async () => {
      during = await h.svc.acquireLock(workspaceIdForBranch(primaryBranch('ali/empty')), primaryBranch('ali/empty'), 'KnowledgeBase/f.md', BOB).catch((e: unknown) => e);
      return { lastCommit: 'e1' };
    });
    await h.svc.closeEmptyOpenChangeRequests();
    expect((during as { payload?: unknown }).payload).toMatchObject({ kind: 'branch-being-deleted' });
  });

  it('keeps the source branch, and still counts the close, when a commit pushed since is refused by the lease', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/empty')]: clean('e1') }, changes: { [primaryBranch('ali/empty')]: [] }, deleteFails: [primaryBranch('ali/empty')] });
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(1);
    expect(h.git.deleteBranch).toHaveBeenCalledWith(
      workspaceIdForBranch(DEFAULT),
      primaryBranch('ali/empty'),
      expect.objectContaining({ email: 'system' }),
      { systemCleanup: true, expectTip: 'e1' },
    );
    expect(h.deleted).toEqual([]);
  });

  it('keeps the source branch while another request is still open from or into it', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT), open(35, primaryBranch('ali/next'), primaryBranch('ali/empty'))];
    const h = harness({ rows, branches: { [primaryBranch('ali/empty')]: clean('e1'), [primaryBranch('ali/next')]: clean('n1') }, changes: { [primaryBranch('ali/empty')]: [] } });
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(1);
    expect(rows.map((r) => r.state)).toEqual(['closed', 'open']);
    expect(h.deleted).toEqual([]);
  });

  it('closes nothing in a round whose fetch fails', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT)];
    const h = harness({ rows, branches: { [primaryBranch('ali/empty')]: clean('e1') }, changes: { [primaryBranch('ali/empty')]: [] }, fetchFails: true });
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(0);
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('starts no round once the graph has stopped it', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT), merged(32, primaryBranch('ali/done'), 'm1')];
    const h = harness({
      rows,
      branches: { [primaryBranch('ali/empty')]: clean('e1'), [primaryBranch('ali/done')]: clean('d1') },
      ancestry: [['d1', 'm1']],
      changes: { [primaryBranch('ali/empty')]: [] },
    });
    h.svc.stopTidying();
    await expect(h.svc.tidyAfterSweep()).resolves.toEqual({ closedEmpty: 0, removedLeftovers: 0 });
    await h.svc.drainTidy();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('drains the round under way: waits for it to settle, and it stops at its next request or branch', async () => {
    const rows = [open(31, primaryBranch('ali/empty'), DEFAULT), merged(32, primaryBranch('ali/done'), 'm1')];
    const h = harness({
      rows,
      branches: { [primaryBranch('ali/empty')]: clean('e1'), [primaryBranch('ali/done')]: clean('d1') },
      ancestry: [['d1', 'm1']],
      changes: { [primaryBranch('ali/empty')]: [] },
    });
    // The round is held at its fetch until released.
    let release = (): void => undefined;
    h.fetch.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const round = h.svc.tidyAfterSweep();
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));

    h.svc.stopTidying();
    let drained = false;
    const drain = h.svc.drainTidy().then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drained).toBe(false);

    release();
    await drain;
    await expect(round).resolves.toEqual({ closedEmpty: 0, removedLeftovers: 0 });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('runs before the leftover cleanup, and even with that cleanup switched off', async () => {
    const h = harness({});
    const order: string[] = [];
    vi.spyOn(h.svc, 'closeEmptyOpenChangeRequests').mockImplementation(async () => (order.push('empty'), 2));
    h.svc.leftoverCleanupEnabled = () => false;
    const leftover = vi.spyOn(h.svc, 'retireLeftoverMergedBranches');
    leftover.mockImplementation(async () => (order.push('leftover'), 0));
    await expect(h.svc.tidyAfterSweep()).resolves.toEqual({ closedEmpty: 2, removedLeftovers: 0 });
    expect(order).toEqual(['empty', 'leftover']);
  });
});

describe('retireLeftoverMergedBranches — the server removes what merged change requests left behind', () => {
  it('removes only the qualifying branches, as `system`', async () => {
    const h = harness({
      rows: [
        merged(3, primaryBranch('ali/sync-0709'), 'm3'), // qualifies
        merged(4, primaryBranch('ali/sync-0901'), 'm4'), // new commits since the merge
        merged(5, primaryBranch('ali/recreated'), 'm5'), // recreated after the merge: tip not in m5
        merged(6, primaryBranch('ali/no-merge-sha'), null), // no recorded merge commit
        merged(7, primaryBranch('ali/target-of-open'), 'm7'), // an open request goes into it
        open(8, primaryBranch('ali/feeds'), primaryBranch('ali/target-of-open')),
        merged(9, primaryBranch('ali/saving'), 'm9'), // a save is still landing
        merged(10, primaryBranch('current-company-state'), 'm10'), // protected
        merged(11, primaryBranch('ali/already-gone'), 'm11'), // not there any more
      ],
      branches: {
        [primaryBranch('ali/sync-0709')]: clean('t3'),
        [primaryBranch('ali/sync-0901')]: { exists: true, lastCommit: 't4b', unmergedCommits: 2 },
        [primaryBranch('ali/recreated')]: clean('fresh'),
        [primaryBranch('ali/no-merge-sha')]: clean('t6'),
        [primaryBranch('ali/target-of-open')]: clean('t7'),
        [primaryBranch('ali/saving')]: clean('t9'),
        [primaryBranch('current-company-state')]: clean('t10'),
        [primaryBranch('ali/sync-0806')]: { exists: true, lastCommit: 'x', unmergedCommits: 4 }, // never had a request
        [primaryBranch('ali/brand-new')]: clean('base'), // a minute old, no request
      },
      ancestry: [
        ['t3', 'm3'],
        ['t4', 'm4'],
        ['t6', 'm6'],
        ['t7', 'm7'],
        ['t9', 'm9'],
        ['t10', 'm10'],
      ],
      savesLanding: [primaryBranch('ali/saving')],
    });
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(1);
    expect(h.deleted).toEqual([primaryBranch('ali/sync-0709')]);
    expect(h.git.deleteBranch).toHaveBeenCalledWith(
      workspaceIdForBranch(DEFAULT),
      primaryBranch('ali/sync-0709'),
      expect.objectContaining({ email: 'system' }),
      { systemCleanup: true, expectTip: 't3' },
    );
  });

  // Production fault: the refusal or operator record shows references instead of git names.
  it.fails('writes one log line per deletion, naming who did it (or system), the branch and its last commit', async () => {
    const h = harness({
      rows: [merged(3, primaryBranch('ali/sync-0709'), 'm3')],
      branches: { [primaryBranch('ali/sync-0709')]: clean('t3'), [primaryBranch('ali/old-draft')]: clean('a1'), [primaryBranch('ana/mine')]: clean('n1') },
      ancestry: [['t3', 'm3']],
    });
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await h.svc.retireLeftoverMergedBranches();
      await h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/old-draft'));
      // The app's branch switcher: today's path, gaining only the line.
      await h.svc.deleteBranch(workspaceIdForBranch(DEFAULT), primaryBranch('ana/mine'), ADMIN);
    } finally {
      spy.mockRestore();
    }
    const deletions = lines.filter((l) => l.includes('branch deleted by'));
    expect(deletions).toEqual([
      '[workflow] branch deleted by system: "ali/sync-0709" at t3',
      '[workflow] branch deleted by u-ana: "ali/old-draft" at a1',
      '[workflow] branch deleted by u-ana: "ana/mine" at n1',
    ]);
  });

  it('takes any of several merged requests from the same branch name', async () => {
    const h = harness({
      rows: [merged(3, primaryBranch('ali/twice'), 'm3'), merged(20, primaryBranch('ali/twice'), 'm20')],
      branches: { [primaryBranch('ali/twice')]: clean('t20') },
      ancestry: [['t20', 'm20']],
    });
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(1);
    expect(h.deleted).toEqual([primaryBranch('ali/twice')]);
  });

  it('removes nothing in a round whose fetch fails', async () => {
    const h = harness({
      rows: [merged(3, primaryBranch('ali/sync-0709'), 'm3')],
      branches: { [primaryBranch('ali/sync-0709')]: clean('t3') },
      ancestry: [['t3', 'm3']],
      fetchFails: true,
    });
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(0);
    expect(h.git.branchState).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  it('removes nothing when switched off, without even fetching', async () => {
    const h = harness({
      rows: [merged(3, primaryBranch('ali/sync-0709'), 'm3')],
      branches: { [primaryBranch('ali/sync-0709')]: clean('t3') },
      ancestry: [['t3', 'm3']],
    });
    h.svc.leftoverCleanupEnabled = () => false;
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(0);
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  it('switching it off leaves the removal of a branch when its change request is merged alone', async () => {
    const h = harness({ rows: [open(3, primaryBranch('ali/just-merged'), DEFAULT)], branches: { [primaryBranch('ali/just-merged')]: clean('t3') } });
    h.svc.leftoverCleanupEnabled = () => false;
    await expect(
      h.svc.mergeChangeRequest(3, ADMIN, 't3', [], {} as never, 'Just merged', DEFAULT, workspaceIdForBranch(DEFAULT)),
    ).resolves.toMatchObject({ kind: 'merged' });
    await h.svc.drainTidy();
    expect(h.deleted).toEqual([primaryBranch('ali/just-merged')]);
  });

  it('a branch it cannot read is left, and the round goes on', async () => {
    const h = harness({
      rows: [merged(3, primaryBranch('ali/broken'), 'm3'), merged(4, primaryBranch('ali/fine'), 'm4')],
      branches: { [primaryBranch('ali/fine')]: clean('t4') },
      ancestry: [['t4', 'm4']],
    });
    const real = h.git.branchState.getMockImplementation()!;
    h.git.branchState.mockImplementation(async (ws: string, name: string, d: string) => {
      if (name === primaryBranch('ali/broken')) throw new Error('bad object');
      return real(ws, name, d);
    });
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(1);
    expect(h.deleted).toEqual([primaryBranch('ali/fine')]);
  });

  it('runs after the sweep for deleted branches that every merge starts', async () => {
    const h = harness({ rows: [open(3, primaryBranch('ali/just-merged'), DEFAULT)], branches: { [primaryBranch('ali/just-merged')]: clean('t3') } });
    const cleanup = vi.spyOn(h.svc, 'tidyAfterSweep').mockResolvedValue({ closedEmpty: 0, removedLeftovers: 0 });
    const sweep = vi.spyOn(h.svc, 'closeChangeRequestsWithDeletedBranches').mockResolvedValue(0);
    await h.svc.mergeChangeRequest(3, ADMIN, 't3', [], {} as never, 'Just merged', DEFAULT, workspaceIdForBranch(DEFAULT));
    await h.svc.drainTidy();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.invocationCallOrder[0]).toBeGreaterThan(sweep.mock.invocationCallOrder[0]!);
  });
});

// ── End to end, over real git ────────────────────────────────────────────────

const execFileAsync = promisify(execFile);
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 't@x.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 't@x.com',
};
const git = async (cwd: string, args: string[]) =>
  (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env: GIT_ENV })).stdout.trim();

/**
 * A file held through the app: the lock route hands the service the `:id`
 * Express decoded, so a slashed branch's workspace arrives as `ali/draft`,
 * not the `ali%2Fdraft` the deletion paths ask with. Over a real lock store,
 * every deletion path has to see that hold.
 */
describe('a file held through the app on a slashed branch', () => {
  const holdAsTheRouteDoes = (h: Harness, branch: string) =>
    h.svc.acquireLock(branch, branch, 'KnowledgeBase/f.md', BOB);

  it('refuses the agent delete, with or without discardUnmerged', async () => {
    const h = harness({ realLocks: true, branches: { [primaryBranch('ali/draft')]: { exists: true, lastCommit: 'a3', unmergedCommits: 1 } } });
    await expect(holdAsTheRouteDoes(h, primaryBranch('ali/draft'))).resolves.toMatchObject({ acquired: true });
    for (const discardUnmerged of [false, true]) {
      const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/draft'), { discardUnmerged }));
      expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'saves-landing' });
    }
    expect(h.deleted).toEqual([]);
  });

  it('keeps an empty request into the branch being deleted open, and refuses on it', async () => {
    const rows = [open(22, primaryBranch('ali/feature'), primaryBranch('ali/sync'))];
    const h = harness({ realLocks: true, rows, branches: { [primaryBranch('ali/sync')]: clean('s1') }, changes: { [primaryBranch('ali/feature')]: [] } });
    await holdAsTheRouteDoes(h, primaryBranch('ali/feature'));
    const err = await refusal(h.svc.deleteBranchChecked(ADMIN, primaryBranch('ali/sync')));
    expect((err as BranchDeleteBlockedError).payload).toMatchObject({ reason: 'open-change-request', number: 22 });
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('the background close leaves the request open and its source branch in place', async () => {
    const rows = [open(31, primaryBranch('ali/saving'), DEFAULT)];
    const h = harness({ realLocks: true, rows, admins: [], branches: { [primaryBranch('ali/saving')]: clean('e1') }, changes: { [primaryBranch('ali/saving')]: [] } });
    await holdAsTheRouteDoes(h, primaryBranch('ali/saving'));
    await expect(h.svc.closeEmptyOpenChangeRequests()).resolves.toBe(0);
    expect(rows[0]!.state).toBe('open');
    expect(h.deleted).toEqual([]);
  });

  it('the leftover cleanup leaves the branch in place', async () => {
    const h = harness({
      realLocks: true,
      rows: [merged(9, primaryBranch('ali/saving'), 'm9')],
      branches: { [primaryBranch('ali/saving')]: clean('t9') },
      ancestry: [['t9', 'm9']],
    });
    await holdAsTheRouteDoes(h, primaryBranch('ali/saving'));
    await expect(h.svc.retireLeftoverMergedBranches()).resolves.toBe(0);
    expect(h.deleted).toEqual([]);
  });
});

describe('deleteBranchChecked over real git — a delete made from another workspace', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-delete-branch-checked-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("removes the branch from the shared repository and the server, though the call came from the branch's own workspace", async () => {
    const upstream = path.join(root, 'upstream.git');
    await git(root, ['init', '--bare', '-b', DEFAULT, upstream]);
    const seed = path.join(root, '.seed');
    await git(root, ['clone', upstream, seed]);
    await git(seed, ['checkout', '-b', DEFAULT]);
    await git(seed, ['commit', '--allow-empty', '-m', 'init']);
    await git(seed, ['push', 'origin', DEFAULT]);
    await git(seed, ['checkout', '-b', primaryBranch('bob/draft')]);
    await git(seed, ['push', 'origin', primaryBranch('bob/draft')]);

    // Two clones on the server: the default branch's, and the draft's own,
    // which has the draft checked out (git refuses to delete from there).
    const wsDir = (id: string) => path.join(root, 'workspaces', id);
    const defaultId = workspaceIdForBranch(DEFAULT);
    const draftId = workspaceIdForBranch(primaryBranch('bob/draft'));
    await git(root, ['clone', '-b', DEFAULT, upstream, path.join(wsDir(defaultId), 'knowledge-base')]);
    await git(root, ['clone', '-b', primaryBranch('bob/draft'), upstream, path.join(wsDir(draftId), 'knowledge-base')]);
    const tip = await git(seed, ['rev-parse', 'HEAD']);

    const workspaces = {
      getWorkspacePath: async (id: string) => wsDir(id),
      getOrCreateForBranch: async (b: string) => ({ id: workspaceIdForBranch(b) }),
      // Opened to be read: the same workspace, with no checkout asked for.
      openForReading: async (b: string) => ({ id: workspaceIdForBranch(b) }),
      ensureRemotesFetched: async (id: string) => {
        await git(path.join(wsDir(id), 'knowledge-base'), ['fetch', '--prune', 'origin']);
      },
      hasBootstrappedWorkspace: async (id: string) =>
        fs.stat(path.join(wsDir(id), 'knowledge-base', '.git')).then(
          () => true,
          () => false,
        ),
      deleteWorkspace: async (id: string) => fs.rm(wsDir(id), { recursive: true, force: true }),
    } as unknown as WorkspaceService;
    const gitService = new GitService(workspaces, new VersionControlHooks(), testKbContext());
    const svc = new VersionControlService(
      fakeDb([]),
      gitService,
      { invalidateDetailCache: vi.fn() } as unknown as PullRequestService,
      {} as IChangeRequestReviewService,
      workspaces,
      {} as IAccessControl,
      { hasAnyActive: async () => false, whileNoneAcquired: (_b: string, fn: () => Promise<unknown>) => fn() } as unknown as FileLockService,
      { hasAnyForWorkspace: async () => false } as unknown as PendingCommitsService,
      testKbContext(),
      openChangeGate(),
    );

    await expect(svc.deleteBranchChecked(BOB, primaryBranch('bob/draft'))).resolves.toEqual({
      kind: 'deleted',
      branch: primaryBranch('bob/draft'),
      lastCommit: tip,
      discardedCommits: 0,
      closedChangeRequests: [],
    });
    expect(await git(upstream, ['for-each-ref', 'refs/heads/bob/draft'])).toBe('');
    // The draft's own clone on the server went with it.
    await expect(fs.stat(wsDir(draftId))).rejects.toThrow();
    // Asked again, it is not a branch.
    await expect(svc.deleteBranchChecked(BOB, primaryBranch('bob/draft'))).rejects.toBeInstanceOf(BranchNotFoundError);
  });
});

describe('emptiness over real git — judged from the default workspace as from the branch’s own', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-empty-request-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('answers the same changed paths from either clone, before and after the change lands on the default branch', async () => {
    const upstream = path.join(root, 'upstream.git');
    await git(root, ['init', '--bare', '-b', DEFAULT, upstream]);
    const seed = path.join(root, '.seed');
    await git(root, ['clone', upstream, seed]);
    await git(seed, ['checkout', '-b', DEFAULT]);
    await fs.mkdir(path.join(seed, 'KnowledgeBase'));
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'f.md'), 'one\n');
    await git(seed, ['add', '.']);
    await git(seed, ['commit', '-m', 'init']);
    await git(seed, ['push', 'origin', DEFAULT]);
    await git(seed, ['checkout', '-b', primaryBranch('ali/sync')]);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'f.md'), 'two\n');
    await git(seed, ['commit', '-am', 'change']);
    await git(seed, ['push', 'origin', primaryBranch('ali/sync')]);

    const wsDir = (id: string) => path.join(root, 'workspaces', id);
    const defaultId = workspaceIdForBranch(DEFAULT);
    const ownId = workspaceIdForBranch(primaryBranch('ali/sync'));
    await git(root, ['clone', '-b', DEFAULT, upstream, path.join(wsDir(defaultId), 'knowledge-base')]);
    await git(root, ['clone', '-b', primaryBranch('ali/sync'), upstream, path.join(wsDir(ownId), 'knowledge-base')]);
    const gitService = new GitService(
      { getWorkspacePath: async (id: string) => wsDir(id) } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext(),
    );
    const fetchDefault = () => git(path.join(wsDir(defaultId), 'knowledge-base'), ['fetch', '--prune', 'origin']);
    const fromDefault = () => gitService.changedPathsForPr(defaultId, DEFAULT, primaryBranch('ali/sync'), { fetch: false });
    const fromOwn = () => gitService.changedPathsForPr(ownId, DEFAULT, primaryBranch('ali/sync'));

    await fetchDefault();
    expect(await fromDefault()).toEqual(await fromOwn());
    expect(await fromDefault()).not.toEqual([]);

    // The change lands on the default branch another way: the request now proposes nothing.
    await git(seed, ['checkout', DEFAULT]);
    await git(seed, ['merge', '--no-ff', '-m', 'landed elsewhere', primaryBranch('ali/sync')]);
    await git(seed, ['push', 'origin', DEFAULT]);
    await fetchDefault();
    expect(await fromDefault()).toEqual([]);
    expect(await fromOwn()).toEqual([]);
  });
});

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { createToolHandlerFactory, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import type { IAccessControl } from '../../access/index.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { LockingFilesystem } from '../../kb-fs/index.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import type { ToolAuth } from '../../tool-auth/index.js';

/**
 * `delete_file` with `paths`: several files away in ONE commit, over a REAL
 * repository and the real lock-aware filesystem.
 *
 * The tool judges every path before any goes, with the same gates the single-path
 * delete applies, and then lands the whole set through the filesystem's
 * `writeFiles` batch, as `delete_folder` lands a folder: one lock cycle, one
 * commit, and the commit's subject says what the change did
 * (`Delete <n> files in <folder>`).
 *
 * The batch's all-or-none behaviour under lock contention is the filesystem's
 * own property, asserted where it lives, in `locking-filesystem.test.ts`
 * ("a DELETE batch whose later lock is contended deletes nothing"). What these
 * tests prove is the tool's side: which paths it hands over, what it refuses
 * before anything goes, and the commit that lands when it runs.
 */

const execFileAsync = promisify(execFile);
const KB = 'knowledge-base';
const BRANCH = 'main';
const ANA: AuthUser = { id: 'u-ana', email: 'ana@x.io', name: 'Ana' };

const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (
    await execFileAsync('git', ['-C', cwd, '-c', 'user.email=t@x.io', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args])
  ).stdout;

/** Allow-all access control: no test here is about access rules. */
const allowAll = {
  canRead: async () => true,
  canReadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canWrite: async () => true,
  canWriteBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canDownload: async () => true,
  canOwner: async () => true,
  canWriteBatchAtRef: async (_w: string, _r: string, _u: string, paths: string[]) =>
    new Map(paths.map((p) => [p, true])),
  eligibleWritersAtRef: async () => ({ roles: ['Admin'], users: [] }),
  previewAccessAfterRelocation: async () => ({ read: true, write: true, download: true, owner: true }),
  prospectiveHolderChanges: async () => ({ lose: [], gain: [] }),
} as unknown as IAccessControl;

/** The version-control service's lock and commit rules, over the repository at `repoDir`. */
function versionControlOver(repoDir: string) {
  /** Live locks: path → holder's name. */
  const held = new Map<string, string>();
  /** Paths whose commit a release queued and no worker has run yet. */
  const queued: string[] = [];
  /** The filesystem speaks workspace paths (`knowledge-base/…`); git speaks repository paths. */
  const repoPath = (wsPath: string) => wsPath.slice(KB.length + 1);
  const vcs = {
    acquireLock: async (_ws: string, _onBranch: string, p: string, user: AuthUser) => {
      const holder = held.get(p);
      if (holder !== undefined) return { acquired: false, lock: { holderName: holder } };
      held.set(p, user.name);
      return { acquired: true, lock: { holderName: user.name } };
    },
    heartbeatLock: async (_w: string, _b: string, p: string, user: AuthUser) => {
      if (held.get(p) !== user.name) throw new Error(`not held: ${p}`);
      return { holderName: user.name };
    },
    releaseLock: async (_ws: string, _branch: string, p: string) => {
      held.delete(p);
      queued.push(p);
    },
    releaseLockUntouched: async (_ws: string, _branch: string, p: string) => {
      held.delete(p);
    },
    releaseLockNoCommit: async (_ws: string, _branch: string, p: string) => {
      held.delete(p);
    },
    commitChanges: async (_ws: string, _user: AuthUser, summary: string, paths: string[]) => {
      await git(repoDir, 'add', '-A', '--', ...paths.map(repoPath));
      await git(repoDir, 'commit', '-q', '-m', summary, '--', ...paths.map(repoPath));
      return null;
    },
  };
  return { held, queued, vcs: vcs as unknown as IVersionControlService };
}

let root = '';
let workspaceId = '';
let workspaceDir = '';
let repoDir = '';
let workspaceService: import('../workspace.service.js').WorkspaceService;
let lockTable: ReturnType<typeof versionControlOver>;
let servers: Server[] = [];
let extractor: WorkerDocumentExtractor | undefined;
const kb = testKbContext({ kbDirName: KB });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'delete-batch-'));
  workspaceId = encodeURIComponent(BRANCH);
  workspaceDir = path.join(root, workspaceId);
  repoDir = path.join(workspaceDir, KB);
  await fs.mkdir(repoDir, { recursive: true });
  await git(repoDir, 'init', '-q', '-b', BRANCH);
  await git(repoDir, 'commit', '-q', '-m', 'seed', '--allow-empty');
  workspaceService = newWorkspaceService(root, 'https://example.invalid/kb.git', kb, realDisk());
  await workspaceService.getWorkspacePath(workspaceId);
  lockTable = versionControlOver(repoDir);
});

afterEach(async () => {
  for (const s of servers) {
    s.closeIdleConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  servers = [];
  await extractor?.close();
  extractor = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

async function listen(app: express.Express): Promise<string> {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The workspace file tools, mounted as the platform mounts them, over the real filesystem. */
async function startTools(): Promise<(tool: string, body: Record<string, unknown>) => Promise<Response>> {
  const lockingFs = new LockingFilesystem(
    { basePath: workspaceDir, contained: true },
    { versionControl: lockTable.vcs, workspaceId, branch: BRANCH, user: ANA, kbDirName: KB },
  );
  const resolve = async (auth: ToolAuth, signal: AbortSignal, sessionId?: string): Promise<ToolContext> => ({
    user: ANA,
    scope: auth.scope,
    source: auth.source,
    sessionId,
    abortSignal: signal,
    workspaceService,
    versionControlService: lockTable.vcs,
    events: {} as never,
    getFilesystem: async () => lockingFs,
    getWriteValidator: async () => async () => undefined,
  });
  const router = express.Router();
  extractor = new WorkerDocumentExtractor();
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    (req, _res, next) => {
      req.toolAuth = { source: 'internal', userId: ANA.id, scope: 'write' };
      next();
    },
    createToolHandlerFactory(resolve),
    new DocExtractService(path.join(root, 'doc-cache'), extractor),
    allowAll,
    kb,
    { recoveryBotEmail: 'recovery-bot@bevel.local', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
  );
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const base = await listen(app);
  return (tool, body) =>
    fetch(`${base}/api/agent/tools/${tool}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ branch: BRANCH, ...body }),
    });
}

const commitCount = async (): Promise<number> => Number((await git(repoDir, 'rev-list', '--count', 'HEAD')).trim());
const exists = (rel: string) => fs.stat(path.join(repoDir, rel)).then(() => true, () => false);
const headSubject = async (): Promise<string> => (await git(repoDir, 'log', '-1', '--format=%s')).trim();

/** Two text files under one folder, written and committed by `write_files`. */
async function writeTwoFiles(call: (tool: string, body: Record<string, unknown>) => Promise<Response>): Promise<string[]> {
  const res = await call('write_files', {
    files: [
      { path: `${KB}/skills/demo/assets/a.md`, content: '# A\n' },
      { path: `${KB}/skills/demo/assets/b.md`, content: '# B\n' },
    ],
  });
  expect(res.status).toBe(200);
  return [`${KB}/skills/demo/assets/a.md`, `${KB}/skills/demo/assets/b.md`];
}

describe('delete_file with `paths`', () => {
  it('takes the files away in ONE commit, and the commit says what it did', async () => {
    const call = await startTools();
    const [a, b] = await writeTwoFiles(call);
    const before = await commitCount();

    const res = await call('delete_file', { paths: [a, b] });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paths: [a, b], deleted: true });
    expect(await commitCount()).toBe(before + 1);
    expect(await headSubject()).toBe('Delete 2 files in skills/demo/assets');
    expect(await exists('skills/demo/assets/a.md')).toBe(false);
    expect(await exists('skills/demo/assets/b.md')).toBe(false);
    // Every lock the batch took went back.
    expect(lockTable.held.size).toBe(0);
  });

  it('refuses a batch naming a missing path, and deletes nothing', async () => {
    const call = await startTools();
    const [a] = await writeTwoFiles(call);
    const before = await commitCount();

    const res = await call('delete_file', { paths: [a, `${KB}/skills/demo/assets/gone.md`] });

    expect(res.status).toBe(404);
    expect(await commitCount()).toBe(before);
    expect(await exists('skills/demo/assets/a.md')).toBe(true);
    expect(await exists('skills/demo/assets/b.md')).toBe(true);
  });

  it('refuses a batch naming a folder, with the single-delete refusal, and deletes nothing', async () => {
    const call = await startTools();
    const [a] = await writeTwoFiles(call);

    const res = await call('delete_file', { paths: [a, `${KB}/skills/demo`] });

    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('is a folder, not a file');
    expect(await exists('skills/demo/assets/a.md')).toBe(true);
  });

  it('refuses a call that gives `path` and `paths`, and one that gives neither', async () => {
    const call = await startTools();

    const both = await call('delete_file', {
      path: `${KB}/skills/demo/assets/a.md`,
      paths: [`${KB}/skills/demo/assets/a.md`],
    });
    expect(both.status).toBe(400);
    expect(JSON.stringify(await both.json())).toContain('Give `path` or `paths`');

    const neither = await call('delete_file', {});
    expect(neither.status).toBe(400);
    expect(JSON.stringify(await neither.json())).toContain('Give `path` or `paths`');
  });

  it('still deletes one file by `path`', async () => {
    const call = await startTools();
    await writeTwoFiles(call);

    const res = await call('delete_file', { path: `${KB}/skills/demo/assets/a.md` });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: `${KB}/skills/demo/assets/a.md`, deleted: true });
    expect(await exists('skills/demo/assets/a.md')).toBe(false);
    expect(await exists('skills/demo/assets/b.md')).toBe(true);
  });
});

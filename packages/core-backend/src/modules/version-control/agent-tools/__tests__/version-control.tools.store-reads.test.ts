import { primaryBranch } from '../../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../../shared/git-branch-args.js';
import type { Server as HttpServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../../__tests__/workspace-service.js';
import { realGitService, realVersionControlHooks } from '../../../../__tests__/real-version-control.js';
import { AccessControlService, createToolContextResolver, createToolHandlerFactory } from '../../../../__tests__/tool-wiring.js';
import { ToolRegistry, createManualRoutes } from '../../../tool-registry/index.js';
import { GitStoreObjects, ToolDescriptionNotes, type WorkspaceService } from '../../../workspace/index.js';
import { NodeGitRunner } from '../../index.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import type { GitService } from '../../git/git.service.js';
import { registerVersionControlTools } from '../version-control.tools.js';

/**
 * The agent's history tools (list_file_changes, read_file_at, compare_file,
 * branch_status) on a draft with no checkout: every answer is the one they
 * give the same every time, and none makes a checkout (a draft has none). Real git,
 * the real tools over HTTP, the real access check. The shared repository
 * points its `HEAD` at `main` and still holds an OLD local head of the draft
 * (as an earlier checkout leaves one), so an answer read from either is caught.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ME = { id: 'u1', email: 'mem@x.io', name: 'Mem', role: 'member' };
const BRANCH_MODEL = { defaultBranch: 'main', protectedBranches: ['main'] };

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

let root: string;
let upstream: string;
let httpServer: HttpServer | undefined;
const savedEnv: Record<string, string | undefined> = {};
/** The draft's first commit: where the stale local head is planted. */
let firstDraftCommit: string;

beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function commit(seed: string, files: Record<string, string>, message: string): Promise<string> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), text);
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', message]);
  return (await git(seed, ['rev-parse', 'HEAD'])).trim();
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'vc-tools-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await commit(seed, {
    'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n  Member:\n    - mem@x.io\n',
    'access.md': '---\nread:\n  - everyone\nwrite:\n  - Member\n---\n',
    'Page.md': '# v1\n',
    'Other.md': '# other\n',
  }, primaryBranch('main'));
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  // Notes.md is closed to everyone at the draft's first commit and open at
  // its tip: a read verdict taken at the old commit refuses it.
  firstDraftCommit = await commit(seed, { 'Page.md': '# v2\n', 'Notes.md': '---\nread:\n  - deny everyone\n---\n# notes v2\n' }, 'draft v2');
  await commit(seed, { 'Page.md': '# v3\n', 'New.md': '# new\n', 'Notes.md': '---\nread:\n  - everyone\n---\n# notes v3\n' }, 'draft v3');
  // main moves on too, with a change the draft does not have.
  await git(seed, ['checkout', '-q', primaryBranch('main')]);
  await commit(seed, { 'Other.md': '# other, later\n' }, 'main later');
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT]);
});

afterEach(async () => {
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

const repositoryDir = () => path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git');
const checkoutDir = () => path.join(root, 'workspaces', WS, KB_DIR);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

function services(): { ws: WorkspaceService; gitService: GitService } {
  const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), repositoryDir()));
  const gitService = realGitService(ws, realVersionControlHooks(), testKbContext({ kbDirName: KB_DIR, branchModel: BRANCH_MODEL }));
  gitService.readCheckoutlessFromStore();
  return { ws, gitService };
}

/**
 * The history tools as the composition root mounts them. The version-control
 * service's methods these tools call each hand straight to the git service
 * (`VersionControlService`); they are passed through here exactly so.
 */
async function start(ws: WorkspaceService, gitService: GitService): Promise<string> {
  const accessControl = new AccessControlService(ws, KB_DIR, realDisk(), [], new NodeGitRunner());
  const versionControlService = {
    listChangesForFile: (id: string, p: string, limit?: number) => gitService.logForFile(id, p, limit),
    fileAtChange: (id: string, p: string, sha: string) => gitService.fileContentsAtCommit(id, p, sha),
    fileAtBranch: (id: string, p: string, b: string, authorize: (c: string[]) => Promise<void>) => gitService.readFileAtBranch(id, p, b, authorize),
    showFileAtChange: (id: string, p: string, sha: string) => gitService.diffFileAtCommit(id, p, sha),
    compareFile: (id: string, p: string, from: string, to: string, authorize: (s: { from: string[]; to: string[] }) => Promise<void>) =>
      gitService.diffFileBetweenBranches(id, p, from, to, authorize),
    branchStatus: (id: string) => gitService.status(id),
    listBranches: (id: string) => gitService.listBranches(id),
    branchCounts: (id: string) => gitService.branchCounts(id),
    listPendingChangePaths: (id: string) => gitService.pendingChanges(id),
    resolveForkBase: (id: string, b: string) => gitService.resolveForkBase(id, b),
    changedPathsBetweenBranches: (id: string, base: string, b: string) => gitService.changedPathsForPr(id, base, b),
  };
  const resolve = createToolContextResolver({
    authService: { getUserById: async () => ME } as never,
    workspaceService: ws,
    versionControlService: versionControlService as never,
    events: {} as never,
    kbDirName: KB_DIR,
    creatorAccess: {} as never,
  });
  const registry = new ToolRegistry();
  const router = express.Router();
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId: ME.id, scope: 'read' };
    next();
  };
  registerVersionControlTools(
    registry,
    router,
    auth,
    createToolHandlerFactory(resolve),
    testKbContext({ kbDirName: KB_DIR, branchModel: BRANCH_MODEL }),
    async () => true,
    accessControl,
    { recoveryBotEmail: 'bot@x', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
  );
  router.use(createManualRoutes(registry, auth));
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
}

async function call(base: string, tool: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify({ branch: DRAFT, ...body }),
  });
  return { status: res.status, body: await res.json() };
}

async function everyRead(base: string, draftShas: string[]): Promise<Record<string, { status: number; body: unknown }>> {
  return {
    changes: await call(base, 'list_file_changes', { path: 'Page.md' }),
    atChange: await call(base, 'read_file_at', { path: 'Page.md', at: draftShas[1] }),
    atOwnBranch: await call(base, 'read_file_at', { path: 'Page.md', at: DRAFT }),
    atMain: await call(base, 'read_file_at', { path: 'Other.md', at: primaryBranch('main') }),
    oneChange: await call(base, 'compare_file', { path: 'Page.md', at: draftShas[0] }),
    mainToDraft: await call(base, 'compare_file', { path: 'Page.md', from: primaryBranch('main'), to: DRAFT }),
    draftToMain: await call(base, 'compare_file', { path: 'Other.md', from: DRAFT, to: primaryBranch('main') }),
    notesAtOwnBranch: await call(base, 'read_file_at', { path: 'Notes.md', at: DRAFT }),
    notesMainToDraft: await call(base, 'compare_file', { path: 'Notes.md', from: primaryBranch('main'), to: DRAFT }),
    notesDraftToMain: await call(base, 'compare_file', { path: 'Notes.md', from: DRAFT, to: primaryBranch('main') }),
    status: await call(base, 'branch_status', {}),
    statusAgainstMain: await call(base, 'branch_status', { base: primaryBranch('main') }),
  };
}

describe('the history tools on a draft with no checkout', () => {
  it('answer as they answer on its checkout, from its published tip, and make no checkout', async () => {
    const { ws, gitService } = services();
    const base = await start(ws, gitService);
    // As on a deployment: the default branch has its checkout. The shared
    // repository's HEAD names main, and it still holds an old local head of
    // the draft, from before its checkout was removed.
    await ws.getOrCreateForBranch(primaryBranch('main'));
    await git(root, ['-C', repositoryDir(), 'symbolic-ref', 'HEAD', 'refs/heads/main']);
    await git(root, ['-C', repositoryDir(), 'update-ref', `refs/heads/${DRAFT}`, firstDraftCommit]);
    const draftShas = (await git(path.join(root, 'seed'), ['log', '--format=%H', DRAFT, '--', 'Page.md'])).trim().split('\n');

    const fromStore = await everyRead(base, draftShas);
    expect(await exists(checkoutDir())).toBe(false);

    // Real answers, from the draft's published tip.
    for (const [name, answer] of Object.entries(fromStore)) expect(answer.status, `${name}: ${JSON.stringify(answer.body)}`).toBe(200);
    expect(JSON.stringify(fromStore.changes.body)).toContain(draftShas[0]);
    expect(fromStore.atOwnBranch.body).toMatchObject({ content: '# v3\n' });
    expect(fromStore.atMain.body).toMatchObject({ content: '# other, later\n' });
    // Read at the draft's tip, where Notes.md is open, never at the old local head, where it is closed.
    expect(JSON.stringify(fromStore.notesAtOwnBranch.body)).toContain('# notes v3');
    expect(JSON.stringify(fromStore.notesMainToDraft.body)).toContain('+# notes v3');
    expect(JSON.stringify(fromStore.mainToDraft.body)).toContain('+# v3');
    expect(fromStore.status.body).toMatchObject({ branch: DRAFT.replace(/^~primary~/, ''), uncommittedPaths: [], forkBase: 'main' });
    expect(fromStore.statusAgainstMain.body).toMatchObject({ base: 'main' });
    expect((fromStore.statusAgainstMain.body as { changedPaths: string[] }).changedPaths.sort()).toEqual(['New.md', 'Notes.md', 'Page.md']);

    // A draft has no working copy: opening its workspace makes none, and
    // every answer stays the one read from the published tip.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await everyRead(base, draftShas));
  }, 180_000);
});

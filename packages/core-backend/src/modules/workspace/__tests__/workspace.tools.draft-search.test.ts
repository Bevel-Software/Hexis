import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import type { Server as HttpServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { AccessControlService, createToolContextResolver, createToolHandlerFactory, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { DraftSearchFolders, FloatingReads, GitDraftStore, GitStoreObjects, RipgrepPatternMatcher, type DraftSaveRecord } from '../index.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * grep on a draft with no checkout that is read over the default branch as
 * it stands now: it finds what a read of the draft reads (the default
 * branch's files of today, the draft's own changes, its saves), nothing the
 * draft does not hold, nothing the caller may not read, and makes no
 * checkout. Real git, real ripgrep, the real access check.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ME = { id: 'u1', email: 'mem@x.io', name: 'Mem' };
const ANN = { email: 'ann@x.io', name: 'Ann' };

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

let root: string;
let upstream: string;
let seed: string;
let httpServer: HttpServer | undefined;
let extractor: WorkerDocumentExtractor | undefined;
let matcher: RipgrepPatternMatcher | undefined;
const savedEnv: Record<string, string | undefined> = {};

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

/** Write `files` in the seed clone (null removes one), commit them on `branch` and push it. */
async function commit(branch: string, files: Record<string, string | Buffer | null>): Promise<void> {
  await git(seed, ['checkout', '-q', branch]);
  for (const [rel, content] of Object.entries(files)) {
    const at = path.join(seed, rel);
    if (content === null) await fs.rm(at);
    else {
      await fs.mkdir(path.dirname(at), { recursive: true });
      await fs.writeFile(at, content);
    }
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', `on ${branch}`]);
  await git(seed, ['push', '-q', 'origin', branch]);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tools-draft-search-'));
  upstream = path.join(root, 'upstream.git');
  seed = path.join(root, 'seed');
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@x.io\n  Member:\n    - mem@x.io\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'roles']);
  await commit(primaryBranch('main'), {
    'access.md': '---\nread:\n  - everyone\nwrite:\n  - everyone\n---\n',
    'KnowledgeBase/Guide.md': '# Guide\nan old line\n',
    'KnowledgeBase/Both.md': 'both, the original needle\n',
    'KnowledgeBase/Dropped.md': 'needle in a file the draft removes\n',
    'KnowledgeBase/Gone.md': 'needle in a file main removes\n',
    // The rules are those of the main branch: a draft has none of its own.
    'KnowledgeBase/Closed/access.md': '---\nread:\n  - deny everyone\n  - Admin\n---\n',
  });
  await git(seed, ['branch', DRAFT]);
  await commit(DRAFT, {
    'KnowledgeBase/Both.md': 'both, by the draft: needle-d\n',
    'KnowledgeBase/Team/Notes.md': '# Notes\n\nthe needle of the notes\n',
    'KnowledgeBase/Team/blob.bin': Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]),
    'KnowledgeBase/Closed/Secret.md': 'a needle nobody but an admin reads\n',
    'KnowledgeBase/Dropped.md': null,
  });
  // The default branch moves on after the draft left it.
  await commit(primaryBranch('main'), {
    'KnowledgeBase/Guide.md': '# Guide\nthe needle main added today\n',
    'KnowledgeBase/Both.md': 'both, by main: needle-m\n',
    'KnowledgeBase/Dropped.md': 'needle in a file the draft removed, edited on main\n',
    'KnowledgeBase/Gone.md': null,
    'KnowledgeBase/News.md': 'needle in the news\n',
  });
});

afterEach(async () => {
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  await extractor?.close();
  extractor = undefined;
  await matcher?.close();
  matcher = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

const repositoryDir = () => path.join(root, 'workspaces.repository', 'knowledge-base.git');
const workspaceDir = () => path.join(root, 'workspaces', WS);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

function savesTable() {
  type Row = DraftSaveRecord & { workspaceId: string; branch: string; saveId: string };
  const rows = new Map<string, Row>();
  let n = 0;
  return {
    recordMany: async (inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>) => {
      for (const r of inputs) rows.set(`${r.workspaceId} ${r.path}`, { ...r, saveId: `s${++n}` });
    },
    saveAt: async (ws: string, p: string) => rows.get(`${ws} ${p}`) ?? null,
    forget: async (ws: string, p: string) => void rows.delete(`${ws} ${p}`),
    savesOf: async (ws: string) => [...rows.values()].filter((r) => r.workspaceId === ws).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

/** A workspace service as a deployment wires it; `floating` false leaves drafts read at their own commit, as before. */
function workspaces(floating = true): WorkspaceService {
  const runner = new NodeGitRunner();
  const saves = savesTable();
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, defaultBranch: primaryBranch('main') }, realDisk(), runner);
  svc.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(runner, repositoryDir()), saves);
  svc.writeDraftsToStoreWith({ store: new GitDraftStore(runner, repositoryDir()), saves, });
  if (floating) {
    svc.readDraftsOverDefaultBranch(new FloatingReads(runner, repositoryDir()));
    svc.searchDraftsIn(new DraftSearchFolders(path.join(root, 'draft-search')));
  }
  return svc;
}

async function start(service: WorkspaceService): Promise<string> {
  const accessControl = new AccessControlService(service, KB_DIR, realDisk(), [], new NodeGitRunner());
  extractor = new WorkerDocumentExtractor();
  matcher = new RipgrepPatternMatcher();
  const resolve = createToolContextResolver({
    authService: { getUserById: async () => ME } as never,
    workspaceService: service,
    versionControlService: {} as never,
    events: {} as never,
    kbDirName: KB_DIR,
    creatorAccess: {} as never,
  });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId: ME.id, scope: 'read' };
    next();
  };
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    auth,
    createToolHandlerFactory(resolve),
    new DocExtractService(path.join(root, 'doc-cache'), extractor),
    accessControl,
    testKbContext({ kbDirName: KB_DIR }),
    { recoveryBotEmail: 'bot@x', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    matcher,
  );
  app.use('/api', router);
  httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
}

type Grep = { status: number; body: { matches?: Array<{ path: string; line: number; text: string }>; truncated?: boolean; note?: string; error?: string } };

async function call(base: string, tool: string, body: Record<string, unknown>): Promise<Grep> {
  const res = await fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify({ branch: DRAFT, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Grep['body'] };
}

const found = (g: Grep) => (g.body.matches ?? []).map((m) => `${m.path}:${m.line}: ${m.text}`);
const K = `${KB_DIR}/KnowledgeBase`;

describe('grep on a draft with no checkout, read over the default branch as it stands now', () => {
  it("finds the default branch's files of today and the draft's own, as a read of the draft reads them, and makes no checkout", async () => {
    const service = workspaces();
    const base = await start(service);
    // A file in the default branch's folder that is in no commit is no file of the draft.
    const mainDir = path.join(await service.getWorkspacePath(primaryBranch('main')), KB_DIR);
    await fs.writeFile(path.join(mainDir, 'KnowledgeBase', 'Untracked.md'), 'needle in a file nobody committed\n');

    const all = await call(base, 'grep', { pattern: 'needle' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(found(all)).toEqual([
      // Changed by both: the draft's own.
      `${K}/Both.md:1: both, by the draft: needle-d`,
      // Not changed by the draft: the default branch's of today.
      `${K}/Guide.md:2: the needle main added today`,
      `${K}/News.md:1: needle in the news`,
      // The draft's own.
      `${K}/Team/Notes.md:3: the needle of the notes`,
    ]);
    expect(all.body.truncated).toBe(false);

    // What grep answers is what read_file reads, line for line.
    for (const m of all.body.matches!) {
      const read = (await call(base, 'read_file', { path: m.path })) as unknown as { body: { content: string } };
      expect(read.body.content.split('\n')[m.line - 1]).toBe(m.text);
    }

    // A folder, a file of the default branch's, a file of the draft's, and a file the draft does not hold.
    expect(found(await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Team' }))).toEqual([`${K}/Team/Notes.md:3: the needle of the notes`]);
    expect(found(await call(base, 'grep', { pattern: 'NEEDLE', ignore_case: true, path: 'KnowledgeBase/Guide.md' }))).toEqual([`${K}/Guide.md:2: the needle main added today`]);
    expect(found(await call(base, 'grep', { pattern: 'needle', path: `${K}/Both.md` }))).toEqual([`${K}/Both.md:1: both, by the draft: needle-d`]);
    expect((await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Dropped.md' })).status).toBe(404);
    expect((await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Gone.md' })).status).toBe(404);
    // A file the caller may not read is not searched, in a folder or by name.
    expect((await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Closed/Secret.md' })).status).toBe(403);
    expect(found(await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Closed' }))).toEqual([]);
    // A binary file has no text, and says so.
    const binary = await call(base, 'grep', { pattern: 'needle', path: 'KnowledgeBase/Team/blob.bin' });
    expect(binary.body.matches).toEqual([]);
    expect(binary.body.note).toMatch(/no searchable text/);

    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);

  it("finds the draft's saves at once: a file saved, a file edited away from the match, a file removed", async () => {
    const service = workspaces();
    const base = await start(service);
    expect(found(await call(base, 'grep', { pattern: 'needle' }))).toHaveLength(4);

    await service.writeFile(WS, 'KnowledgeBase/Saved.md', 'a needle saved a moment ago\n', { author: ANN });
    await service.writeFile(WS, 'KnowledgeBase/News.md', 'the news, with the word gone\n', { author: ANN });
    await service.deleteFile(WS, 'KnowledgeBase/Guide.md', ANN);
    expect(found(await call(base, 'grep', { pattern: 'needle' }))).toEqual([
      `${K}/Both.md:1: both, by the draft: needle-d`,
      `${K}/Saved.md:1: a needle saved a moment ago`,
      `${K}/Team/Notes.md:3: the needle of the notes`,
    ]);
    // A save put back: the file is searched where it now is again.
    await service.writeFile(WS, 'KnowledgeBase/News.md', 'needle in the news\n', { author: ANN });
    expect(found(await call(base, 'grep', { pattern: 'in the news' }))).toEqual([`${K}/News.md:1: needle in the news`]);
    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);

  it('makes the checkout to search it, as before, when drafts are not read over the default branch', async () => {
    const base = await start(workspaces(false));
    const all = await call(base, 'grep', { pattern: 'needle' });
    // The draft at its own commit: the default branch's news is not in it.
    expect(found(all)).toEqual([
      `${K}/Both.md:1: both, by the draft: needle-d`,
      `${K}/Gone.md:1: needle in a file main removes`,
      `${K}/Team/Notes.md:3: the needle of the notes`,
    ]);
    expect(await exists(workspaceDir())).toBe(true);
  }, 120_000);
});

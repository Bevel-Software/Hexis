import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server as HttpServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { AccessControlService, createToolContextResolver, createToolHandlerFactory, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { GitStoreObjects } from '../startup/store-tree.js';
import { GitDraftStore, StoreLockingFilesystem, type DraftSaveRecord, type DraftSaveRows, type DraftSaveSink } from '../index.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import type { WorkspaceService } from '../workspace.service.js';

/** The rules of one person's private folder, as the fixture's files state them. */
const personalRules = (creator: { name: string; email: string }): string => {
  const who = `${creator.name} <${creator.email}>`;
  return `---\nread:\n  - deny everyone\n  - ${who}\n---\nread:\n  - deny everyone\n  - ${who}\nwrite:\n  - ${who}\nowner:\n  - ${who}\n`;
};

/**
 * The agent tools that only read (read_file, list_files, file_stat), on a
 * draft with no checkout: through the real context resolver, the real
 * workspace service on real git and the real access check, every answer is
 * the one the same tool gives once the draft is checked out, but the dates a
 * stat reports (the commit's, where a checkout's are the disk's) and a folder's
 * size (the disk's own, on a checkout), and no
 * answer makes the checkout.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ME = { id: 'u1', email: 'mem@x.io', name: 'Mem' };
/** Who the tools are called as: `ME` unless a test says otherwise. */
let caller = ME;

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

const MAIN: Record<string, string> = {
  'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n  Member:\n    - mem@x.io\n',
  'access.md': '---\nread:\n  - everyone\nwrite:\n  - Admin\n---\n',
  'KnowledgeBase/Guide.md': '# Guide\n',
  // The rules are those of the main branch: a draft has none of its own.
  'KnowledgeBase/Closed/access.md': '---\nread:\n  - deny everyone\n  - Admin\n---\n',
  'KnowledgeBase/Closed/Secret.md': '# secret\n',
  'KnowledgeBase/Own.md': '---\nread:\n  - deny everyone\n---\n# own\n',
};
const DRAFT_FILES: Record<string, string> = {
  'KnowledgeBase/Team/Notes.md': '---\ntitle: Notes\n---\n# Notes\n\nsome words\n',
  'KnowledgeBase/Team/data.csv': 'a,b\n1,2\n',
  'KnowledgeBase/Team/.gitkeep': '',
};
const BINARY = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]);

let root: string;
let upstream: string;
let httpServer: HttpServer | undefined;
let extractor: WorkerDocumentExtractor | undefined;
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

async function writeAll(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tools-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await writeAll(seed, MAIN);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', primaryBranch('main')]);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  await writeAll(seed, DRAFT_FILES);
  await fs.writeFile(path.join(seed, 'KnowledgeBase/Team/blob.bin'), BINARY);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT]);
});

afterEach(async () => {
  caller = ME;
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  await extractor?.close();
  extractor = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

/** The read tools over a real workspace service, through the composition root's own context resolver. */
async function start(
  service: WorkspaceService,
  /** A write-scoped agent whose writes to a draft with no checkout are saves held in `saves`. */
  write?: { saves: DraftSaveSink & DraftSaveRows; versionControl: unknown },
): Promise<string> {
  const accessControl = new AccessControlService(service, KB_DIR, realDisk(), [], new NodeGitRunner());
  extractor = new WorkerDocumentExtractor();
  const resolve = createToolContextResolver({
    authService: { getUserById: async () => caller } as never,
    workspaceService: service,
    versionControlService: (write?.versionControl ?? {}) as never,
    events: {} as never,
    kbDirName: KB_DIR,
    creatorAccess: { grantForCreate: async () => {} },
    ...(write && {
      draftWrites: {
        writerFor: async (workspaceId: string, lock: never) => {
          const place = await service.storeWritePlaceOf(workspaceId);
          return place
            ? new StoreLockingFilesystem(place.workspaceDir, lock, {
                repoDir: place.repoDir,
                store: new GitDraftStore(new NodeGitRunner(), path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git')),
                saves: write.saves,
                read: place.read,
                
              })
            : null;
        },
      },
    }),
  });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId: ME.id, scope: write ? 'write' : 'read' };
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
  );
  app.use('/api', router);
  httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
}

function workspaces(saves?: DraftSaveRows): WorkspaceService {
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), new NodeGitRunner());
  svc.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git')), saves);
  return svc;
}

const workspaceDir = () => path.join(root, 'workspaces', WS);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

async function call(base: string, tool: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify({ branch: DRAFT, ...body }),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

/** The dates aside, which are the disk's in a checkout, and a failed answer's own id: what every read tool answers about the draft. */
function withoutDates(v: unknown): unknown {
  // A listing's order is the filesystem's own on a checkout (alphabetical on
  // Windows, hash order on Linux), never a promise, so entries compare as a set.
  return JSON.parse(
    JSON.stringify(v, (k, x) => {
      if (k === 'createdAt' || k === 'modifiedAt' || k === 'requestId') return undefined;
      // A folder's size is the disk's (4096 on Linux, 0 on Windows), never the folder's content.
      if (x && typeof x === 'object' && (x as { type?: unknown }).type === 'directory' && 'size' in x) {
        return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([key]) => key !== 'size'));
      }
      if (k === 'entries' && Array.isArray(x)) return [...x].sort((a, b) => String(a.name).localeCompare(String(b.name)));
      return x;
    }),
  );
}

const READS: Array<[string, Record<string, unknown>]> = [
  ['list_files', {}],
  ['list_files', { path: KB_DIR }],
  ['list_files', { path: 'KnowledgeBase' }],
  ['list_files', { path: 'KnowledgeBase/Team' }],
  ['list_files', { path: 'KnowledgeBase/Closed' }],
  ['list_files', { path: 'KnowledgeBase/Nope' }],
  ['list_files', { path: 'KnowledgeBase/Guide.md' }],
  ['list_files', { path: '.git' }],
  ['list_files', { path: '../..' }],
  ['read_file', { path: 'KnowledgeBase/Guide.md' }],
  ['read_file', { path: `${KB_DIR}/KnowledgeBase/Team/Notes.md` }],
  ['read_file', { path: 'KnowledgeBase/Team/data.csv' }],
  ['read_file', { path: 'KnowledgeBase/Team/blob.bin' }],
  ['read_file', { path: 'KnowledgeBase/Closed/Secret.md' }],
  ['read_file', { path: 'KnowledgeBase/Own.md' }],
  ['read_file', { path: 'KnowledgeBase/Nope.md' }],
  ['read_file', { path: 'KnowledgeBase/Team' }],
  ['read_file', { path: '.git/config' }],
  ['read_file', { path: '../../etc/passwd' }],
  ['read_file', { path: '/etc/passwd' }],
  ['read_file', { path: 'AGENTS.md' }],
  ['file_stat', { path: 'KnowledgeBase/Team/Notes.md' }],
  ['file_stat', { path: 'KnowledgeBase/Team/blob.bin', explainAccess: true }],
  ['file_stat', { path: 'KnowledgeBase/Team' }],
  ['file_stat', { path: 'KnowledgeBase' }],
  ['file_stat', { path: 'KnowledgeBase/Closed/Secret.md' }],
  ['file_stat', { path: 'KnowledgeBase/Nope.md' }],
  ['file_stat', { path: 'AGENTS.md' }],
  ['file_stat', { path: '.git' }],
];

async function everyRead(base: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const [tool, args] of READS) out.push([tool, args, await call(base, tool, args)]);
  return out;
}

describe('the read tools on a draft with no checkout', () => {
  it('answer from the repository, and make no checkout, even once the draft is opened', async () => {
    const service = workspaces();
    const base = await start(service);
    const fromStore = await everyRead(base);
    expect(await exists(workspaceDir())).toBe(false);

    // Real answers, not two equally wrong ones.
    const answer = (i: number) => (fromStore[i] as [string, unknown, { status: number; body: Record<string, unknown> }])[2];
    expect(answer(3).status).toBe(200);
    expect(JSON.stringify(answer(3).body)).toContain('Notes.md');
    expect(JSON.stringify(answer(3).body)).toContain('{"name":"data.csv","type":"file","size":8'); // a,b 1,2
    // Closed/ is the admins': listing it answers read_file's denial, naming nothing in it.
    expect(answer(4).status).toBe(403);
    expect(JSON.stringify(answer(4).body)).not.toContain('Secret.md');
    expect(answer(10).body).toMatchObject({ content: DRAFT_FILES['KnowledgeBase/Team/Notes.md'] });
    expect(answer(13).status).toBe(403); // Closed/ is the admins'

    // A draft never has a working copy now: opening it makes none, and the answers stay the same.
    await service.getOrCreateForBranch(DRAFT);
    expect(await exists(workspaceDir())).toBe(false);
    const again = await everyRead(base);
    expect(withoutDates(again)).toEqual(withoutDates(fromStore));
  }, 180_000);

  it('reports the commit date for a file of the repository', async () => {
    const service = workspaces();
    const base = await start(service);
    const stat = (await call(base, 'file_stat', { path: 'KnowledgeBase/Guide.md' })) as unknown as { body: { modifiedAt: string } };
    const committed = (await git(path.join(root, 'seed'), ['show', '-s', '--format=%cI', DRAFT])).trim();
    expect(new Date(stat.body.modifiedAt).getTime()).toBe(new Date(committed).getTime());
    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);

  it('leaves a link into the git folder out of a listing, as on a checkout, and lists an ordinary link', async () => {
    // Links committed with plumbing, so the test needs no filesystem that holds one.
    const seed = path.join(root, 'seed');
    const link = async (at: string, target: string) => {
      const held = path.join(root, 'link-target');
      await fs.writeFile(held, target);
      const id = (await git(seed, ['hash-object', '-w', held])).trim();
      await git(seed, ['update-index', '--add', '--cacheinfo', `120000,${id},${at}`]);
    };
    await link('KnowledgeBase/Team/to-git', '../../.git');
    await link('KnowledgeBase/Team/hooks', '../../.git/hooks');
    await link('KnowledgeBase/Team/to-guide', '../Guide.md');
    // Out of the repository folder and back into its git folder, and out to another checkout's.
    await link('KnowledgeBase/Team/round-trip', `../../../${KB_DIR}/.git`);
    await link('KnowledgeBase/Team/next-door', `../../../../other/${KB_DIR}/.git`);
    await git(seed, ['commit', '-qm', 'links']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const service = workspaces();
    const base = await start(service);
    const listed = (await call(base, 'list_files', { path: 'KnowledgeBase/Team' })) as { status: number; body: unknown };
    expect(listed.status).toBe(200);
    const text = JSON.stringify(listed.body);
    expect(text).toContain('to-guide');
    expect(text).toContain('Notes.md');
    expect(text).not.toContain('to-git');
    expect(text).not.toContain('hooks');
    expect(text).not.toContain('round-trip');
    expect(text).not.toContain('next-door');
    // And a read through the link is refused as the git folder.
    expect(((await call(base, 'read_file', { path: 'KnowledgeBase/Team/to-git/config' })) as { status: number }).status).toBe(403);
    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);

  it('save the write_file of an agent as its save, read it back with read_file, and make no checkout', async () => {
    const rows = new Map<string, DraftSaveRecord & { saveId: string }>();
    let n = 0;
    const saves = {
      recordMany: async (inputs: ReadonlyArray<DraftSaveRecord>) => {
        for (const r of inputs) rows.set(r.path, { ...r, saveId: `s${++n}` });
      },
      saveAt: async (_ws: string, p: string) => rows.get(p) ?? null,
      forget: async (_ws: string, p: string) => void rows.delete(p),
      savesOf: async (ws: string) => (ws === WS ? [...rows.values()] : []),
    };
    const released: string[] = [];
    const versionControl = {
      acquireLock: async (_w: string, b: string, p: string) => ({ acquired: true, lock: { branch: b, path: p, holderUserId: ME.id, holderName: 'Me', acquiredAt: 'a', lastHeartbeatAt: 'a', expiresAt: 'b' } }),
      heartbeatLock: async () => ({ acquiredAt: 'a' }),
      // A change that stands is let go as a person's save to the draft is: the service queues no commit for
      // a draft with no checkout, and tells every open page of the file.
      releaseLock: async (_w: string, _b: string, p: string) => void released.push(p),
      releaseLockNoCommit: async () => undefined,
      releaseLockUntouched: async () => undefined,
    };
    const base = await start(workspaces(saves), { saves, versionControl });
    const wrote = await call(base, 'write_file', { path: 'KnowledgeBase/Team/Written.md', content: '# Written by the agent\n' });
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    expect([...rows.keys()]).toEqual(['KnowledgeBase/Team/Written.md']);
    const read = (await call(base, 'read_file', { path: 'KnowledgeBase/Team/Written.md' })) as { status: number; body: { content?: string } };
    expect(read.body.content).toBe('# Written by the agent\n');
    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);

  it("keeps the folder an agent's delete emptied, by its placeholder saved with it, and makes no checkout", async () => {
    const rows = new Map<string, DraftSaveRecord & { saveId: string }>();
    let n = 0;
    const saves = {
      recordMany: async (inputs: ReadonlyArray<DraftSaveRecord>) => {
        for (const r of inputs) rows.set(r.path, { ...r, saveId: `s${++n}` });
      },
      saveAt: async (_ws: string, p: string) => rows.get(p) ?? null,
      forget: async (_ws: string, p: string) => void rows.delete(p),
      savesOf: async (ws: string) => (ws === WS ? [...rows.values()] : []),
    };
    const released: string[] = [];
    const versionControl = {
      acquireLock: async (_w: string, b: string, p: string) => ({ acquired: true, lock: { branch: b, path: p, holderUserId: ME.id, holderName: 'Me', acquiredAt: 'a', lastHeartbeatAt: 'a', expiresAt: 'b' } }),
      heartbeatLock: async () => ({ acquiredAt: 'a' }),
      // A change that stands is let go as a person's save to the draft is: the service queues no commit for
      // a draft with no checkout, and tells every open page of the file.
      releaseLock: async (_w: string, _b: string, p: string) => void released.push(p),
      releaseLockNoCommit: async () => undefined,
      releaseLockUntouched: async () => undefined,
    };
    const base = await start(workspaces(saves), { saves, versionControl });
    const wrote = await call(base, 'write_file', { path: 'KnowledgeBase/Fresh/only.md', content: '# Only\n' });
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    // Only what the delete releases counts: the write above released the same path already.
    const releasedBefore = released.length;
    const deleted = await call(base, 'delete_file', { path: 'KnowledgeBase/Fresh/only.md' });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    // The file is gone; its folder stays, held by its placeholder.
    expect(rows.get('KnowledgeBase/Fresh/only.md')?.blobId).toBeNull();
    expect(rows.get('KnowledgeBase/Fresh/.gitkeep')?.blobId).toEqual(expect.any(String));
    // The delete is let go as a save, so a page showing the file hears of it.
    expect(released.slice(releasedBefore)).toContainEqual(expect.stringMatching(/(^|\/)KnowledgeBase\/Fresh\/only\.md$/));
    const listed = (await call(base, 'list_files', { path: 'KnowledgeBase' })) as { body: unknown };
    expect(JSON.stringify(listed.body)).toContain('Fresh');
    expect(await exists(workspaceDir())).toBe(false);
  }, 120_000);
});

describe('list_files in a folder closed to the caller', () => {
  // Board/ is the admins'; Board/Projects/Shared/ is opened to the members.
  // personal/ali-u1/ is Ali's personal folder, closed to everyone else.
  const PERSONAL = 'KnowledgeBase/personal/ali-u1';
  const CLOSED: Record<string, string> = {
    'KnowledgeBase/Board/access.md': '---\nread:\n  - deny everyone\n  - Admin\n---\n',
    'KnowledgeBase/Board/minutes.md': 'closed\n',
    'KnowledgeBase/Board/Closed/Deeper/plan.md': 'closed\n',
    'KnowledgeBase/Board/Projects/Other/x.md': 'closed\n',
    'KnowledgeBase/Board/Projects/Shared/access.md': '---\nread:\n  - Member\n---\n',
    'KnowledgeBase/Board/Projects/Shared/agenda.md': 'shared\n',
    [`${PERSONAL}/access.md`]: personalRules({ name: 'Ali Vega', email: 'ali@x.io' }),
    [`${PERSONAL}/diary.md`]: 'private\n',
    [`${PERSONAL}/Project Notes/Deep/plan.md`]: 'a private plan\n',
    [`${PERSONAL}/Empty/.gitkeep`]: '',
  };

  async function seeded(): Promise<string> {
    const seed = path.join(root, 'seed');
    await writeAll(seed, CLOSED);
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'closed folders']);
    // On the main branch too: the rules are the main branch's, on every branch.
    await git(seed, ['push', '-q', 'origin', DRAFT, `${DRAFT}:main`]);
    return start(workspaces());
  }
  const list = async (base: string, at: string) => {
    const { status, body } = (await call(base, 'list_files', { path: at })) as { status: number; body: { entries?: { name: string }[] } };
    return { status, names: body.entries?.map((e) => e.name).sort() ?? null };
  };
  /** The answer, with the path it names taken out, so two paths' answers compare. */
  const listing = async (base: string, at: string) => {
    const { status, body } = (await call(base, 'list_files', { path: at })) as { status: number; body: unknown };
    return { status, body: JSON.stringify(body).split(at).join('<path>') };
  };

  it('answers read_file\'s refusal for a closed folder at any depth, and lists a folder opened to the caller inside it', async () => {
    const base = await seeded();
    for (const at of ['KnowledgeBase/Board', 'KnowledgeBase/Board/Projects', 'KnowledgeBase/Board/Closed', 'KnowledgeBase/Board/Closed/Deeper', 'KnowledgeBase/Board/Projects/Other']) {
      expect(await list(base, at), at).toEqual({ status: 403, names: null });
    }
    expect(await list(base, 'KnowledgeBase/Board/Projects/Shared')).toEqual({ status: 200, names: ['access.md', 'agenda.md'] });
    // A folder the caller may read is listed as before, closed subfolders included.
    expect((await list(base, 'KnowledgeBase')).names).toEqual(expect.arrayContaining(['Board']));
  }, 120_000);

  for (const who of [
    { id: 'u2', email: 'admin@x.io', name: 'Admin' },
    { id: 'u1', email: 'mem@x.io', name: 'Mem' },
  ]) {
    it(`names nothing inside another person's personal folder to ${who.email}, at any depth`, async () => {
      caller = who;
      const base = await seeded();
      // The folder is not named by the listing of the one that holds everybody's.
      expect(await list(base, 'KnowledgeBase/personal')).toEqual({ status: 200, names: [] });
      // Inside it, one refusal at every depth, the same for a folder there and one that is not.
      const refused = await listing(base, `${PERSONAL}/Not There`);
      expect(refused.status).toBe(403);
      for (const at of [PERSONAL, `${PERSONAL}/`, `${PERSONAL}/Project Notes`, `${PERSONAL}/Project Notes/Deep`, `${PERSONAL}/Empty`]) {
        const answer = await listing(base, at);
        expect(answer, at).toEqual(refused);
        for (const name of ['Project Notes', 'diary', 'Deep', 'Empty', 'access.md']) expect(answer.body, at).not.toContain(name);
      }
    }, 120_000);
  }
});

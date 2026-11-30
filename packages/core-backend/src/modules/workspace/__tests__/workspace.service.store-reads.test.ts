import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { realDisk } from '../../../__tests__/real-disk.js';
import express from 'express';
import { createGitInternalsRouteGuard } from '../git-internals.middleware.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { GitStoreObjects } from '../index.js';
import { GitRunError } from '../../../shared/git.contract.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * A draft with no checkout, read through the workspace service: every read
 * answers exactly what the same read answers once the draft's checkout is
 * there, and no read makes the checkout. A write still does. Real git.
 */

const execFileAsync = promisify(execFile);
const KB = { kbDirName: 'knowledge-base', defaultBranch: 'main' };
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const p = execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' },
  });
  if (input !== undefined) p.child.stdin!.end(input);
  return (await p).stdout.toString();
}

const FILES: Record<string, string> = {
  'roles.yaml': 'roles: {}\n',
  'KnowledgeBase/Guide.md': '# Guide\n',
  'KnowledgeBase/Team/Alpha.md': '# Alpha\n',
  'KnowledgeBase/Team/beta.md': '# beta\n',
  'KnowledgeBase/Team/.gitkeep': '',
  'KnowledgeBase/.bevelignore': 'drafts/\n',
  'KnowledgeBase/drafts/hidden.md': 'hidden by the ignore file',
  'Plugins/GTM/plugin.json': '{"name":"gtm"}',
  'Plugins/GTM/skills/one/SKILL.md': '---\nname: one\n---\n',
};
const BINARY = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]);

let root: string;
let upstream: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  // A deployment's checkout converts no line endings; this machine's git might.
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

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  for (const [rel, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), content);
  }
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'blob.bin'), BINARY);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** The repository the service makes beside the workspaces root, and the objects store reads take from it. */
const repositoryDir = () => path.join(root, 'workspaces.repository', 'knowledge-base.git');
const storeObjects = (runner = new NodeGitRunner()) => new GitStoreObjects(runner, repositoryDir());

function service(storeReads = true): WorkspaceService {
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
  if (storeReads) svc.readCheckoutlessFromStore(realDisk(), storeObjects());
  return svc;
}

const checkoutDir = () => path.join(root, 'workspaces', WS, 'knowledge-base');
const exists = (p: string) => fs.access(p).then(() => true, () => false);
/** Hides every path under `KnowledgeBase/Team/beta.md` from the caller: a read filter, as the routes pass one. */
const denyBeta = async (rels: string[]) => new Map(rels.map((r) => [r, !r.endsWith('beta.md')]));

/** Every read the service answers for a draft, in one record, so two ways of reading compare whole. */
async function everyRead(svc: WorkspaceService) {
  // What a caller acts on: the error's type, and its code when the filesystem gave one. Callers never read
  // the wording, which is the disk's own for a checkout (with the absolute path in it) and plainer for the repository.
  const settle = async <T>(p: Promise<T>) =>
    p.then((v) => ({ ok: v }), (e: Error & { code?: string }) => ({ err: e.code ? `${e.name}: ${e.code}` : `${e.name}: ${e.message}` }));
  return {
    tree: await svc.listFiles(WS),
    filtered: await svc.listFiles(WS, denyBeta),
    under: await svc.listFilesUnder(WS, 'knowledge-base/KnowledgeBase'),
    underFiltered: await svc.listFilesUnder(WS, 'KnowledgeBase/Team', { readFilter: denyBeta }),
    underFile: await svc.listFilesUnder(WS, 'KnowledgeBase/Guide.md'),
    underIgnored: await svc.listFilesUnder(WS, 'KnowledgeBase/drafts'),
    underNothing: await svc.listFilesUnder(WS, 'KnowledgeBase/Nope'),
    guide: await svc.readFile(WS, 'KnowledgeBase/Guide.md'),
    prefixed: await svc.readFile(WS, 'knowledge-base/Plugins/GTM/plugin.json'),
    binary: (await svc.readFileBinary(WS, 'KnowledgeBase/blob.bin')).toString('hex'),
    isFile: [await svc.isFile(WS, 'KnowledgeBase/Guide.md'), await svc.isFile(WS, 'KnowledgeBase/Team'), await svc.isFile(WS, 'KnowledgeBase/Nope.md')],
    all: await svc.readAllKbFiles(WS),
    missing: await settle(svc.readFile(WS, 'KnowledgeBase/Nope.md')),
    folder: await settle(svc.readFile(WS, 'KnowledgeBase/Team')),
    gitPath: await settle(svc.readFile(WS, '.git/config')),
    escape: await settle(svc.readFile(WS, '../../etc/passwd')),
  };
}

describe('the workspace service reads a draft with no checkout from the repository', () => {
  it('answers every read exactly as the checkout answers it, and makes no checkout', async () => {
    const svc = service();
    // A file staged beside the checkout, in the workspace's tmp/, as the chat stages one.
    await fs.mkdir(path.join(root, 'workspaces', WS, 'tmp', 'owner-1'), { recursive: true });
    await fs.writeFile(path.join(root, 'workspaces', WS, 'tmp', 'owner-1', 'staged.txt'), 'staged');

    const fromStore = await everyRead(svc);
    expect(await exists(checkoutDir())).toBe(false);

    // The same draft, checked out as a write would check it out: every read the same.
    await svc.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(true);
    const fromCheckout = await everyRead(svc);
    expect(fromStore).toEqual(fromCheckout);

    // And what the record holds is what a reader expects, not two equally wrong answers.
    expect(fromStore.guide).toBe('# Guide\n');
    expect(fromStore.binary).toBe(BINARY.toString('hex'));
    expect(fromStore.isFile).toEqual([true, false, false]);
    expect(Object.keys(fromStore.all).sort()).toEqual(['KnowledgeBase/Guide.md', 'KnowledgeBase/Team/Alpha.md', 'KnowledgeBase/Team/beta.md', 'Plugins/GTM/skills/one/SKILL.md']);
    expect(fromStore.underIgnored).toBeNull();
    expect(fromStore.underNothing).toBeNull();
    expect(JSON.stringify(fromStore.filtered)).not.toContain('beta.md');
    expect(JSON.stringify(fromStore.tree)).toContain('staged.txt');
    expect(fromStore.missing).toEqual({ err: 'Error: ENOENT' });
    expect(fromStore.folder).toEqual({ err: 'Error: EISDIR' });
  }, 120_000);

  it('answers the same with nothing of the workspace on disk at all, as after the clean-up', async () => {
    const svc = service();
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
    const fromStore = await everyRead(svc);
    expect(await exists(checkoutDir())).toBe(false);
    expect(JSON.stringify(fromStore.tree)).toContain('Guide.md');
    await svc.getOrCreateForBranch(DRAFT);
    expect(fromStore).toEqual(await everyRead(svc));
  }, 120_000);

  it('gives the git-folder guard no folder to follow for a draft with no checkout, and the checkout once there is one', async () => {
    const svc = service();
    expect(await svc.checkoutDirToGuard(WS)).toBeNull();
    expect(await exists(checkoutDir())).toBe(false);
    await svc.getOrCreateForBranch(DRAFT);
    expect(await svc.checkoutDirToGuard(WS)).toBe(await svc.getWorkspacePath(WS));
    // Off: the guard's folder is the checkout, made as before.
    await fs.rm(path.join(root, 'workspaces'), { recursive: true, force: true });
    expect(await service(false).checkoutDirToGuard(WS)).toBe(path.join(root, 'workspaces', WS));
    expect(await exists(checkoutDir())).toBe(true);
  }, 120_000);

  it('reads the same draft under either spelling of its id, as a route decodes it and as a tool sends it', async () => {
    const svc = service();
    const encoded = await svc.readFile(WS, 'KnowledgeBase/Guide.md');
    const decoded = await svc.readFile(DRAFT, 'KnowledgeBase/Guide.md');
    expect(decoded).toBe(encoded);
    expect(await svc.listFilesUnder(DRAFT, 'KnowledgeBase/Team')).toEqual(await svc.listFilesUnder(WS, 'KnowledgeBase/Team'));
    expect(JSON.stringify((await svc.listFiles(DRAFT)).children)).toBe(JSON.stringify((await svc.listFiles(WS)).children));
    expect(await svc.checkoutDirToGuard(DRAFT)).toBeNull();
    expect(await exists(checkoutDir())).toBe(false);
    expect(await exists(path.join(root, 'workspaces', 'ann'))).toBe(false);
  }, 120_000);

  it('zips a folder and lists what a download would take as the checkout does, and makes no checkout', async () => {
    const svc = service();
    const everything = async (paths: string[]) => new Set(paths);
    const notBeta = async (paths: string[]) => new Set(paths.filter((p) => !p.endsWith('beta.md')));
    const unzip = (buf: Buffer) =>
      new AdmZip(buf).getEntries().map((e) => [e.entryName, e.getData().toString('hex')]).sort();
    const settle = <T>(p: Promise<T>) => p.then((v) => ({ ok: v }), (e: Error & { code?: string }) => ({ err: e.code ?? e.name }));
    const downloads = async () => ({
      zipAll: unzip(await svc.createFolderZip(WS, 'KnowledgeBase', everything)),
      zipSome: unzip(await svc.createFolderZip(WS, 'KnowledgeBase/Team', notBeta)),
      zipFile: await settle(svc.createFolderZip(WS, 'KnowledgeBase/Guide.md', everything)),
      zipNothing: await settle(svc.createFolderZip(WS, 'KnowledgeBase/Nope', everything)),
      zipGit: await settle(svc.createFolderZip(WS, '.git', everything)),
      folder: await svc.downloadCandidatesAt(WS, 'KnowledgeBase'),
      file: await svc.downloadCandidatesAt(WS, 'KnowledgeBase/blob.bin'),
      ignored: await svc.downloadCandidatesAt(WS, 'KnowledgeBase/drafts'),
      missing: await svc.downloadCandidatesAt(WS, 'KnowledgeBase/Nope.md'),
    });
    const fromStore = await downloads();
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.zipAll.map(([n]) => n)).toContain('KnowledgeBase/Team/Alpha.md');
    expect(fromStore.zipSome.map(([n]) => n)).toEqual(['Team/Alpha.md']);
    expect(fromStore.file).toEqual({ kind: 'file', files: [{ path: 'KnowledgeBase/blob.bin', bytes: BINARY.length }] });
    expect(fromStore.missing).toEqual({ kind: 'missing' });

    await svc.getOrCreateForBranch(DRAFT);
    expect(fromStore).toEqual(await downloads());
  }, 120_000);

  it('stages a file beside the draft under either spelling of its id, where its reads look', async () => {
    const svc = service();
    // A route stages under the id as Express decodes it.
    await svc.stageTmpFile(DRAFT, 'owner-1', 'note.txt', Buffer.from('staged'));
    expect(await exists(path.join(root, 'workspaces', WS, 'tmp', 'owner-1', 'note.txt'))).toBe(true);
    expect(await exists(path.join(root, 'workspaces', 'ann'))).toBe(false);
    expect(JSON.stringify(await svc.listFiles(WS))).toContain('note.txt');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('says a git failure, rather than making a checkout, when the remote branch cannot be read', async () => {
    const real = new NodeGitRunner();
    const failing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        // The one thing git is asked about the draft's tip: the tree of its commit.
        if (args[0] === 'rev-parse' && String(args[1]).endsWith('^{tree}')) {
          throw new GitRunError('git rev-parse failed: the repository is locked', { exitCode: 128, stderr: 'fatal: locked' });
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), failing);
    svc.readCheckoutlessFromStore(realDisk(), storeObjects(failing));
    await expect(svc.readFile(WS, 'KnowledgeBase/Guide.md')).rejects.toThrow(/locked/);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  /**
   * When the ref files cannot say where the draft's tip is (here: a marker of
   * a ref format the reader does not know), git is asked, as before the files
   * were read at all: the read works, and a failure of git's is still said.
   */
  it('asks git for the tip when the ref files cannot say, and says its failure', async () => {
    // Make the repository, then leave the marker that makes the ref reader step aside.
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    await fs.mkdir(path.join(repositoryDir(), 'reftable'));
    const real = new NodeGitRunner();
    const asked: string[] = [];
    let locked = false;
    const watching = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'show-ref') {
          asked.push('show-ref');
          if (locked) throw new GitRunError('git show-ref failed: the repository is locked', { exitCode: 128, stderr: 'fatal: locked' });
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), watching);
    svc.readCheckoutlessFromStore(realDisk(), storeObjects());
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(asked).toContain('show-ref');
    locked = true;
    await expect(svc.readFile(WS, 'KnowledgeBase/Guide.md')).rejects.toThrow(/locked/);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  /**
   * Where a draft is read from is asked several times by every read of it
   * (the read, the git-folder guard, the access check, the tool's filesystem).
   * Asked of git each time, 750 readers of one draft kept the server starting
   * processes and it answered in seconds (the rig, 2026-11-30). The tip is
   * read from the ref files, and git is asked once for the tree of a commit.
   */
  it('finds the draft\'s tip without starting git: many reads ask git for the tip once', async () => {
    const real = new NodeGitRunner();
    const asked: string[] = [];
    const counting = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'show-ref' || args[0] === 'rev-parse') asked.push(args.join(' '));
        // The question a tool call asks before it runs: does the branch exist on the remote?
        if (args.includes('ls-remote')) asked.push('ls-remote');
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), counting);
    svc.readCheckoutlessFromStore(realDisk(), storeObjects());
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    const afterFirst = asked.length;
    expect(asked.filter((a) => a.startsWith('show-ref'))).toEqual([]);
    expect(asked.filter((a) => a.endsWith('^{tree}'))).toHaveLength(1);
    for (let i = 0; i < 10; i++) {
      // A tool call, as the handler makes it: is the branch there at all, then the read.
      expect(await svc.isBranchMissing(DRAFT)).toBe(false);
      await svc.readFile(WS, 'KnowledgeBase/Guide.md');
      await svc.isFile(WS, 'KnowledgeBase/Team');
      await svc.readPlaceOf(WS);
      await svc.checkoutDirToGuard(WS);
    }
    // Neither the tip nor the branch's existence was asked of git or of the remote again.
    expect(asked.slice(afterFirst)).toEqual([]);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('has the git-folder guard follow the links the repository holds, for a draft with no checkout', async () => {
    // Links committed to the draft, made with plumbing so the test needs no filesystem that holds one.
    const seed = path.join(root, 'seed');
    const link = async (at: string, target: string) => {
      const id = (await git(seed, ['hash-object', '-w', '--stdin'], target)).trim();
      await git(seed, ['update-index', '--add', '--cacheinfo', `120000,${id},${at}`]);
    };
    await link('to-git', '.git');
    await link('KnowledgeBase/up', '../.git/config');
    await link('docs', 'KnowledgeBase');
    // A link to a link to the git folder, and one whose target climbs through another link.
    await link('hop', 'to-git');
    await link('deep', 'hop');
    await link('KnowledgeBase/via', '../hop/hooks');
    // Links that lead out of the repository or round in a loop: no path into the git folder.
    await link('loop-a', 'loop-b');
    await link('loop-b', 'loop-a');
    await link('out', '../../elsewhere/.gitkeep');
    // A link that climbs out of the repository folder and back into its git folder, and one into another git folder outside it.
    await link('alias', '../knowledge-base/.git');
    await link('KnowledgeBase/deep-alias', '../../knowledge-base/.git/config');
    await link('next-door', '../../other/knowledge-base/.git');
    await git(seed, ['commit', '-qm', 'links']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const svc = service();
    const verdict = (inputs: string[]) =>
      svc.assertStoreInputsNotGitInternals(WS, inputs).then(() => 'allowed', (e: Error) => e.name);
    expect(await verdict(['knowledge-base/to-git/config'])).toBe('GitInternalsError');
    expect(await verdict(['to-git/config'])).toBe('GitInternalsError');
    expect(await verdict(['KnowledgeBase/up'])).toBe('GitInternalsError');
    expect(await verdict(['docs/Guide.md', 'KnowledgeBase/Guide.md', 'KnowledgeBase/Nope.md'])).toBe('allowed');
    expect(await verdict(['deep/config'])).toBe('GitInternalsError');
    expect(await verdict(['KnowledgeBase/via'])).toBe('GitInternalsError');
    expect(await verdict(['docs/via/pre-commit'])).toBe('GitInternalsError');
    // A `..` in the path is read lexically, before any link, as the disk check reads it.
    expect(await verdict(['docs/../to-git/config'])).toBe('GitInternalsError');
    expect(await verdict(['to-git/../KnowledgeBase/Guide.md'])).toBe('allowed');
    expect(await verdict(['loop-a', 'loop-b/x', 'out'])).toBe('allowed');
    expect(await verdict(['alias/config'])).toBe('GitInternalsError');
    expect(await verdict(['knowledge-base/alias/config'])).toBe('GitInternalsError');
    expect(await verdict(['KnowledgeBase/deep-alias'])).toBe('GitInternalsError');
    expect(await verdict(['next-door/config'])).toBe('GitInternalsError');

    // Through the guard, as every `/workspace/:id` route sits behind it.
    const app = express();
    app.use((req, _res, next) => {
      (req as express.Request & { userId?: string }).userId = 'u1';
      next();
    });
    app.use('/api/workspace/:id', createGitInternalsRouteGuard(svc));
    app.get('/api/workspace/:id/file', (_req, res) => void res.json({ reached: true }));
    const server = await new Promise<import('node:http').Server>((r) => {
      const s = app.listen(0, () => r(s));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/workspace/${encodeURIComponent(WS)}/file`;
      expect((await fetch(`${base}?path=to-git/config`)).status).toBe(403);
      expect((await fetch(`${base}?path=KnowledgeBase/up`)).status).toBe(403);
      expect((await fetch(`${base}?path=docs/Guide.md`)).status).toBe(200);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('lets whatever is at the path of the checkout decide: a full clone of an earlier release is read, not the repository', async () => {
    // A clone where the draft's checkout goes, with a change it has not committed.
    await fs.mkdir(path.dirname(checkoutDir()), { recursive: true });
    await git(root, ['clone', '-q', '-b', DRAFT, upstream, checkoutDir()]);
    await fs.writeFile(path.join(checkoutDir(), 'KnowledgeBase/Guide.md'), '# Guide, only in the clone\n');
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, only in the clone\n');
  }, 120_000);

  it('lets a broken checkout decide too: it is made again, never read past', async () => {
    // A worktree whose link to the repository leads nowhere.
    await fs.mkdir(checkoutDir(), { recursive: true });
    await fs.writeFile(path.join(checkoutDir(), '.git'), 'gitdir: /nowhere/at/all\n');
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    // Made again as a working copy of the repository.
    expect((await git(checkoutDir(), ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe(DRAFT);
  }, 120_000);

  it('takes a checkout that a write made while the refs were being read', async () => {
    const real = new NodeGitRunner();
    // The service the racing write goes through, made once the runner exists.
    const at: { svc?: WorkspaceService } = {};
    let made = false;
    const racing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        const out = await (real.run as (...a: unknown[]) => Promise<unknown>)(cwd, args, opts);
        // While the tip's tree is being asked for, a write makes the checkout and saves into it.
        if (args[0] === 'rev-parse' && String(args[1]).endsWith('^{tree}') && !made) {
          made = true;
          await at.svc!.getOrCreateForBranch(DRAFT);
          await fs.writeFile(path.join(checkoutDir(), 'KnowledgeBase/Guide.md'), '# Guide, just written\n');
        }
        return out;
      }) as NodeGitRunner['run'],
    });
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), racing);
    at.svc = svc;
    svc.readCheckoutlessFromStore(realDisk(), storeObjects());
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, just written\n');
    expect(made).toBe(true);
  }, 120_000);

  it('says a failed fetch, as making the checkout would, rather than reading refs from before it', async () => {
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    // The remote goes away; a later service (a fresh fetch window) cannot fetch.
    await fs.rename(upstream, `${upstream}.gone`);
    await expect(service().readFile(WS, 'KnowledgeBase/Guide.md')).rejects.toThrow(/fetch/);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('makes the checkout for a write, and reads from it from then on', async () => {
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(await exists(checkoutDir())).toBe(false);
    await svc.writeFile(WS, 'KnowledgeBase/Guide.md', '# Guide, edited\n');
    expect(await exists(checkoutDir())).toBe(true);
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, edited\n');
  }, 120_000);

  it('reads what the remote holds now: a later service, after a push, reads the new commit', async () => {
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    const seed = path.join(root, 'seed');
    await fs.writeFile(path.join(seed, 'KnowledgeBase/Guide.md'), '# Guide, pushed\n');
    await git(seed, ['commit', '-qam', 'pushed']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, pushed\n');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('refuses a read through a link the repository holds, as a checkout refuses one', async () => {
    // A link committed to the draft, made with plumbing so the test needs no filesystem that holds one.
    const seed = path.join(root, 'seed');
    const target = (await git(seed, ['hash-object', '-w', '--stdin'], 'KnowledgeBase')).trim();
    await git(seed, ['update-index', '--add', '--cacheinfo', `120000,${target},kb-link`]);
    await git(seed, ['commit', '-qm', 'a link']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const svc = service();
    await expect(svc.readFile(WS, 'kb-link/Guide.md')).rejects.toMatchObject({ name: 'PathTraversalError' });
    await expect(svc.readFile(WS, 'kb-link')).rejects.toMatchObject({ name: 'PathTraversalError' });
    await expect(svc.listFilesUnder(WS, 'kb-link')).rejects.toMatchObject({ name: 'PathTraversalError' });
    // The agent tools' listing names the link and its target, as a listing on disk does.
    const agentFs = await svc.readOnlyFilesystemFromStore(WS);
    const listed = await agentFs!.readdir('knowledge-base');
    expect(listed.find((e) => e.name === 'kb-link')).toMatchObject({ isSymlink: true, symlinkTarget: 'KnowledgeBase' });
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('opens a draft to read it with no checkout made, and answers everything else as getOrCreateForBranch does', async () => {
    const svc = service();
    const opened = await svc.openForReading(DRAFT);
    expect(opened).toMatchObject({ id: WS, name: DRAFT, kbDirName: 'knowledge-base' });
    expect(await exists(checkoutDir())).toBe(false);
    // The same record a checkout's opening gives.
    const checkedOut = await service().getOrCreateForBranch(DRAFT);
    expect(opened).toEqual(checkedOut);
    // A branch the remote does not have: the same refusal.
    const why = (p: Promise<unknown>) => p.then(() => 'opened', (e: Error) => `${e.name}: ${e.message}`);
    expect(await why(service().openForReading('nobody/missing'))).toBe(await why(service().getOrCreateForBranch('nobody/missing')));
    // Off: opening checks the draft out, as before.
    await fs.rm(path.join(root, 'workspaces'), { recursive: true, force: true });
    expect(await exists(checkoutDir())).toBe(false);
    expect(await service(false).openForReading(DRAFT)).toEqual(checkedOut);
    expect(await exists(checkoutDir())).toBe(true);
  }, 120_000);

  it('answers a branch the remote does not have as it always has, and reads nothing from the repository when it is off', async () => {
    const withStore = await service().readFile(encodeURIComponent('nobody/missing'), 'roles.yaml').then(() => 'read', (e: Error) => e.message);
    const without = await service(false).readFile(encodeURIComponent('nobody/missing'), 'roles.yaml').then(() => 'read', (e: Error) => e.message);
    expect(withStore).toBe(without);
    // Off: the read checks the draft out, as before.
    expect(await service(false).readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(await exists(checkoutDir())).toBe(true);
  }, 120_000);
});

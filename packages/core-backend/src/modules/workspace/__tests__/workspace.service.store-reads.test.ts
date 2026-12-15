import { gitBranchOf } from '../../../shared/workspace-id.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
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
import { GitDraftStore, GitStoreObjects, type DraftSaveRecord } from '../index.js';
import { GitRunError } from '../../../shared/git.contract.js';
import { gitBlobSha } from '../../../shared/git-blob-sha.js';
import { newWorkspaceService, testStagedFilesRoot } from '../../../__tests__/workspace-service.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * A draft with no checkout, read through the workspace service: every read
 * answers exactly what the same read answers once the draft's checkout is
 * there, and no read makes the checkout. A write still does. Real git.
 */

const execFileAsync = promisify(execFile);
const KB = { kbDirName: 'knowledge-base', defaultBranch: primaryBranch('main') };
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const p = execFileAsync('git', gitArgsWithBranchNames('primary', args), {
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
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', primaryBranch('main')]);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  for (const [rel, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), content);
  }
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'blob.bin'), BINARY);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** The repository the service makes beside the workspaces root, and the objects store reads take from it. */
const repositoryDir = () => path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git');
const storeObjects = (runner = new NodeGitRunner()) => new GitStoreObjects(runner, repositoryDir());

function service(storeReads = true): WorkspaceService {
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
  if (storeReads) svc.readCheckoutlessFromStore(realDisk(), storeObjects());
  return svc;
}

const checkoutDir = () => path.join(root, 'workspaces', WS, 'knowledge-base');
const exists = (p: string) => fs.access(p).then(() => true, () => false);

/**
 * The same tree read from a working copy, to compare with: a service whose
 * DEFAULT branch the draft's branch is (only a default branch has a working
 * copy), under a root of its own, with what is staged beside the draft copied
 * beside it, and `edit` made in its working copy.
 */
async function workingCopyOfTheSameTree(edit?: (dir: string) => Promise<void>): Promise<WorkspaceService> {
  const wsRoot = path.join(root, 'working-copy');
  const svc = newWorkspaceService(wsRoot, upstream, { kbDirName: 'knowledge-base', defaultBranch: DRAFT }, realDisk(), new NodeGitRunner());
  const staged = path.join(root, 'workspaces', WS, 'tmp');
  if (await exists(staged)) await fs.cp(staged, path.join(wsRoot, WS, 'tmp'), { recursive: true });
  await svc.getOrCreateForBranch(DRAFT);
  expect(await exists(path.join(wsRoot, WS, 'knowledge-base', '.git'))).toBe(true);
  await edit?.(path.join(wsRoot, WS, 'knowledge-base'));
  return svc;
}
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
  it('answers every read exactly as a working copy of the same tree answers it, and makes no checkout', async () => {
    const svc = service();
    // A file staged beside the checkout, in the workspace's tmp/, as the chat stages one.
    await fs.mkdir(path.join(root, 'workspaces', WS, 'tmp', 'owner-1'), { recursive: true });
    await fs.writeFile(path.join(root, 'workspaces', WS, 'tmp', 'owner-1', 'staged.txt'), 'staged');

    const fromStore = await everyRead(svc);
    expect(await exists(checkoutDir())).toBe(false);

    // Opened as a write opens it: still no checkout, every read the same.
    await svc.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(await everyRead(svc)).toEqual(fromStore);
    // The same tree in a working copy: every read the same.
    const fromCheckout = await everyRead(await workingCopyOfTheSameTree());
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

  it('reads its saves not in a commit yet over its commit, as its checkout reads the same edits on disk, and makes no checkout', async () => {
    const rows: Array<{ path: string; blobId: string | null; mode: string | null; saveId: string }> = [];
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
    svc.readCheckoutlessFromStore(realDisk(), storeObjects(), { savesOf: async (id) => (id === WS ? rows : []) });
    const before = await everyRead(svc);
    const store = new GitDraftStore(new NodeGitRunner(), repositoryDir());
    const put = (text: string) => store.putContent(Buffer.from(text));
    rows.push(
      { path: 'KnowledgeBase/Guide.md', blobId: await put('# Guide, saved\n'), mode: '100644', saveId: 's1' },
      { path: 'KnowledgeBase/Team/New.md', blobId: await put('# New\n'), mode: '100644', saveId: 's2' },
      { path: 'KnowledgeBase/Team/beta.md', blobId: null, mode: null, saveId: 's3' },
    );
    const fromStore = await everyRead(svc);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.guide).toBe('# Guide, saved\n');
    expect(Object.keys(fromStore.all).sort()).toEqual(['KnowledgeBase/Guide.md', 'KnowledgeBase/Team/Alpha.md', 'KnowledgeBase/Team/New.md', 'Plugins/GTM/skills/one/SKILL.md']);
    expect(fromStore).not.toEqual(before);

    // A later save is read at once: the file's row is a new save.
    rows[0] = { ...rows[0]!, blobId: await put('# Guide, saved again\n'), saveId: 's4' };
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, saved again\n');
    rows[0] = { ...rows[0]!, blobId: await put('# Guide, saved\n'), saveId: 's5' };

    // Opened as a write opens it: the saves still read, no checkout made.
    await svc.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(await everyRead(svc)).toEqual(fromStore);
    // The same edits in a working copy of the same tree: every read the same.
    const edited = await workingCopyOfTheSameTree(async (dir) => {
      await fs.writeFile(path.join(dir, 'KnowledgeBase/Guide.md'), '# Guide, saved\n');
      await fs.writeFile(path.join(dir, 'KnowledgeBase/Team/New.md'), '# New\n');
      await fs.rm(path.join(dir, 'KnowledgeBase/Team/beta.md'));
    });
    expect(fromStore).toEqual(await everyRead(edited));
  }, 120_000);

  it('opens a draft with saves as it is: nothing bundled, nothing made on disk, the saves still read', async () => {
    const rows: Array<{ path: string; blobId: string | null; mode: string | null; saveId: string }> = [];
    const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
    svc.readCheckoutlessFromStore(realDisk(), storeObjects(), { savesOf: async (id) => (id === WS ? rows : []) });
    await svc.listFiles(WS);
    rows.push({ path: 'KnowledgeBase/Guide.md', blobId: await new GitDraftStore(new NodeGitRunner(), repositoryDir()).putContent(Buffer.from('# saved\n')), mode: '100644', saveId: 's1' });
    const asked: string[] = [];
    svc.bundleSavesBeforeCheckoutWith(async (id) => void asked.push(id));
    const opened = await svc.getOrCreateForBranch(DRAFT);
    expect(opened).toMatchObject({ id: WS, name: DRAFT });
    expect(asked).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# saved\n');
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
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

  it('gives the git-folder guard no folder to follow for a draft, opened or not, and refuses to name one', async () => {
    const svc = service();
    expect(await svc.checkoutDirToGuard(WS)).toBeNull();
    expect(await exists(checkoutDir())).toBe(false);
    await svc.getOrCreateForBranch(DRAFT);
    expect(await svc.checkoutDirToGuard(WS)).toBeNull();
    // A caller asking for a draft's folder is at fault: it is said, and nothing is made.
    await expect(svc.getWorkspacePath(WS)).rejects.toThrow('"ann/draft" is a draft: it has no working copy on disk');
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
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

  it('stages a file for its owner outside every workspace directory, and makes no checkout to do it', async () => {
    const svc = service();
    const ref = await svc.stageTmpFile('owner-1', 'note.txt', Buffer.from('staged'));
    expect(ref).toBe('__tmp__/note.txt');
    expect(await exists(path.join(testStagedFilesRoot(path.join(root, 'workspaces')), 'tmp', 'owner-1', 'note.txt'))).toBe(true);
    expect(await exists(path.join(root, 'workspaces', WS, 'tmp'))).toBe(false);
    expect(await exists(path.join(root, 'workspaces', 'ann'))).toBe(false);
    expect(JSON.stringify(await svc.listFiles(WS))).not.toContain('note.txt');
    expect((await svc.readTmpFile('owner-1', ref)).toString()).toBe('staged');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('says it holds a branch that has a checkout or is read from the repository, and no other, and makes nothing to say so', async () => {
    const svc = service();
    // The draft has no checkout: it is held all the same, under either spelling of its id.
    expect(await svc.hasBootstrappedWorkspace(WS)).toBe(false);
    expect(await svc.holdsBranch(WS)).toBe(true);
    expect(await svc.holdsBranch(DRAFT)).toBe(true);
    // A name the remote has no branch of, and no name at all.
    expect(await svc.holdsBranch(encodeURIComponent(primaryBranch('ann/never-pushed')))).toBe(false);
    expect(await svc.holdsBranch('')).toBe(false);
    expect(await exists(checkoutDir())).toBe(false);
    expect(await exists(path.join(root, 'workspaces', encodeURIComponent(primaryBranch('ann/never-pushed'))))).toBe(false);
    // A service that reads no branch from the repository holds only what has a checkout: never a draft.
    const diskOnly = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
    expect(await diskOnly.holdsBranch(WS)).toBe(false);
    // Opened, a draft is still held from the repository, and still has no checkout.
    await svc.getOrCreateForBranch(DRAFT);
    expect(await svc.hasBootstrappedWorkspace(WS)).toBe(false);
    expect(await svc.holdsBranch(WS)).toBe(true);
    expect(await svc.holdsBranch(DRAFT)).toBe(true);
    expect(await diskOnly.holdsBranch(WS)).toBe(false);
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
  }, 120_000);

  it('does not hold a draft when the repository cannot say, and makes no checkout to find out', async () => {
    expect(await service().holdsBranch(WS)).toBe(true);
    // The remote goes away; a later service (a fresh fetch window) cannot fetch.
    await fs.rename(upstream, `${upstream}.gone`);
    expect(await service().holdsBranch(WS)).toBe(false);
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

  it('reads a draft from the repository whatever an earlier release left at its path: a full clone with a change of its own is not read', async () => {
    // A clone where the draft's checkout went, with a change it has not committed.
    await fs.mkdir(path.dirname(checkoutDir()), { recursive: true });
    await git(root, ['clone', '-q', '-b', DRAFT, upstream, checkoutDir()]);
    await fs.writeFile(path.join(checkoutDir(), 'KnowledgeBase/Guide.md'), '# Guide, only in the clone\n');
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(JSON.stringify(await svc.listFiles(WS))).toContain('Alpha.md');
    await svc.getOrCreateForBranch(DRAFT);
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    // The clone is left as it was.
    expect(await fs.readFile(path.join(checkoutDir(), 'KnowledgeBase/Guide.md'), 'utf8')).toBe('# Guide, only in the clone\n');
  }, 120_000);

  it('reads a draft from the repository past a worktree left at its path, and past a broken one, and makes nothing again', async () => {
    // A worktree of the repository an earlier release made, with a change in it the fold-in could not push.
    const svc = service();
    await svc.listFiles(WS);
    await fs.mkdir(path.dirname(checkoutDir()), { recursive: true });
    await git(repositoryDir(), ['worktree', 'add', '-q', '-B', DRAFT, checkoutDir(), `refs/remotes/origin/${DRAFT}`]);
    await fs.writeFile(path.join(checkoutDir(), 'KnowledgeBase/Guide.md'), '# Guide, only in the folder\n');
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    // A worktree whose link to the repository leads nowhere: read past, never made again.
    await fs.rm(checkoutDir(), { recursive: true, force: true });
    await fs.mkdir(checkoutDir(), { recursive: true });
    await fs.writeFile(path.join(checkoutDir(), '.git'), 'gitdir: /nowhere/at/all\n');
    expect(await service().readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    expect(await fs.readFile(path.join(checkoutDir(), '.git'), 'utf8')).toBe('gitdir: /nowhere/at/all\n');
  }, 120_000);

  it('says a failed fetch, as making the checkout would, rather than reading refs from before it', async () => {
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    // The remote goes away; a later service (a fresh fetch window) cannot fetch.
    await fs.rename(upstream, `${upstream}.gone`);
    await expect(service().readFile(WS, 'KnowledgeBase/Guide.md')).rejects.toThrow(/fetch/);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('makes no checkout for a write: a write that is no save (no author, no saves table) is refused, and nothing lands on disk', async () => {
    const svc = service();
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
    await expect(svc.writeFile(WS, 'KnowledgeBase/Guide.md', '# Guide, edited\n')).rejects.toThrow('is a draft: it has no working copy on disk');
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide\n');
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
    // The same record getOrCreateForBranch gives, which makes nothing either.
    const opening = await service().getOrCreateForBranch(DRAFT);
    expect(opened).toEqual(opening);
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
    // A draft the remote does not have: the same refusal, BranchNotFoundError.
    const why = (p: Promise<unknown>) => p.then(() => 'opened', (e: Error) => `${e.name}: ${e.message}`);
    const missing = primaryBranch('nobody/missing');
    expect(await why(service().getOrCreateForBranch(missing))).toBe('BranchNotFoundError: There is no branch named nobody/missing.');
    expect(await why(service().openForReading(missing))).toBe(await why(service().getOrCreateForBranch(missing)));
    expect(await exists(path.join(root, 'workspaces', encodeURIComponent(missing)))).toBe(false);
  }, 120_000);

  it('answers a draft the remote does not have with no branch, and never with a folder of its own', async () => {
    const missing = encodeURIComponent(primaryBranch('nobody/missing'));
    const read = await service().readFile(missing, 'roles.yaml').then(() => 'read', (e: Error) => `${e.name}: ${e.message}`);
    expect(read).not.toBe('read');
    expect(await exists(path.join(root, 'workspaces', missing))).toBe(false);
  }, 120_000);
});

/** The saves table as a person's writes and the reads share it: one row per file, a new id per save. */
function savesTable() {
  type Row = DraftSaveRecord & { workspaceId: string; branch: string; saveId: string };
  const rows = new Map<string, Row>();
  let n = 0;
  return {
    rows,
    recordMany: async (inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>) => {
      for (const r of inputs) rows.set(`${r.workspaceId} ${r.path}`, { ...r, saveId: `s${++n}` });
    },
    saveAt: async (ws: string, p: string) => rows.get(`${ws} ${p}`) ?? null,
    forget: async (ws: string, p: string) => void rows.delete(`${ws} ${p}`),
    savesOf: async (ws: string) => [...rows.values()].filter((r) => r.workspaceId === ws).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

const ANN = { email: 'ann@example.com', name: 'Ann' };

/** A service whose reads of a draft with no checkout come from the repository with its saves, and whose writes by a person are saves. */
function writingService() {
  const table = savesTable();
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
  svc.readCheckoutlessFromStore(realDisk(), storeObjects(), table);
  svc.writeDraftsToStoreWith({ store: new GitDraftStore(new NodeGitRunner(), repositoryDir()), saves: table, });
  const saved = async () =>
    (await table.savesOf(WS)).map((r) => ({ path: r.path, removed: r.blobId === null, by: r.authorEmail })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return { svc, table, saved };
}

describe("a person's writes to a draft with no checkout", () => {
  it('are saves of that person, read at once, and make no checkout', async () => {
    const { svc, table } = writingService();
    expect(await svc.writesToStore(WS)).toBe(true);
    await svc.writeFile(WS, 'KnowledgeBase/Guide.md', '# Guide, edited\n', { author: ANN, expectedContent: '# Guide\n' });
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Guide, edited\n');
    expect(await table.savesOf(WS)).toEqual([
      expect.objectContaining({ path: 'KnowledgeBase/Guide.md', authorEmail: ANN.email, authorName: ANN.name, mode: '100644' }),
    ]);
    // Each save says what it was made over: the file as the draft read it then, or nothing for a new file.
    expect((await table.saveAt(WS, 'KnowledgeBase/Guide.md'))!.baseBlobId).toBe(gitBlobSha(Buffer.from('# Guide\n')));
    await svc.writeFileBinary(WS, 'KnowledgeBase/new.bin', BINARY, ANN);
    expect(await svc.readFileBinary(WS, 'KnowledgeBase/new.bin')).toEqual(BINARY);
    await svc.writeFile(WS, 'KnowledgeBase/Fresh.md', '# Fresh\n', { author: ANN, failIfExists: true });
    expect((await table.saveAt(WS, 'KnowledgeBase/Fresh.md'))!.baseBlobId).toBeNull();
    // A removal says it too.
    await svc.deleteFile(WS, 'KnowledgeBase/Team/Alpha.md', ANN);
    expect((await table.saveAt(WS, 'KnowledgeBase/Team/Alpha.md'))!.baseBlobId).toBe(gitBlobSha(Buffer.from('# Alpha\n')));
    expect(await svc.kindAt(WS, 'KnowledgeBase/Fresh.md')).toBe('file');
    expect(await svc.kindAt(WS, 'KnowledgeBase/Team')).toBe('dir');
    expect(await svc.kindAt(WS, 'KnowledgeBase/Nothing.md')).toBeNull();
    await svc.assertContentMatches(WS, 'KnowledgeBase/Fresh.md', '# Fresh\n');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('refuses a stale conditional write, an exclusive create over a file and a write onto a folder, and saves nothing', async () => {
    const { svc, saved } = writingService();
    await expect(svc.writeFile(WS, 'KnowledgeBase/Guide.md', 'lost', { author: ANN, expectedContent: 'not what is there' })).rejects.toMatchObject({ status: 409 });
    await expect(svc.assertContentMatches(WS, 'KnowledgeBase/Guide.md', 'not what is there')).rejects.toMatchObject({ status: 409 });
    await expect(svc.writeFile(WS, 'KnowledgeBase/Guide.md', 'lost', { author: ANN, failIfExists: true })).rejects.toMatchObject({ status: 409 });
    await expect(svc.writeFile(WS, 'KnowledgeBase/Team', 'lost', { author: ANN })).rejects.toMatchObject({ status: 400 });
    await expect(svc.writeFile(WS, 'KnowledgeBase/Guide.md/below', 'lost', { author: ANN })).rejects.toThrow();
    expect(await saved()).toEqual([]);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('deletes a file, every file of a folder, and a link itself, and refuses a path through a link', async () => {
    const seed = path.join(root, 'seed');
    const target = (await git(seed, ['hash-object', '-w', '--stdin'], 'KnowledgeBase')).trim();
    await git(seed, ['update-index', '--add', '--cacheinfo', `120000,${target},kb-link`]);
    await git(seed, ['commit', '-qm', 'a link']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const { svc, saved } = writingService();
    await svc.deleteFile(WS, 'KnowledgeBase/Guide.md', ANN);
    expect(await svc.kindAt(WS, 'KnowledgeBase/Guide.md')).toBeNull();
    await svc.deleteFile(WS, 'KnowledgeBase/Team', ANN);
    expect(await svc.kindAt(WS, 'KnowledgeBase/Team')).toBeNull();
    // Nothing there: nothing saved, nothing refused, as the disk's forced removal.
    await svc.deleteFile(WS, 'KnowledgeBase/Nothing.md', ANN);
    await expect(svc.deleteFile(WS, 'kb-link/Guide.md', ANN)).rejects.toMatchObject({ name: 'PathTraversalError' });
    await svc.deleteFile(WS, 'kb-link', ANN);
    expect(await saved()).toEqual([
      { path: 'KnowledgeBase/Guide.md', removed: true, by: ANN.email },
      { path: 'KnowledgeBase/Team/.gitkeep', removed: true, by: ANN.email },
      { path: 'KnowledgeBase/Team/Alpha.md', removed: true, by: ANN.email },
      { path: 'KnowledgeBase/Team/beta.md', removed: true, by: ANN.email },
      { path: 'kb-link', removed: true, by: ANN.email },
    ]);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('moves a file and a folder in one save each, never onto what is there, never into itself', async () => {
    const { svc, saved } = writingService();
    await svc.moveEntry(WS, 'KnowledgeBase/Guide.md', 'KnowledgeBase/Moved.md', ANN);
    expect(await svc.readFile(WS, 'KnowledgeBase/Moved.md')).toBe('# Guide\n');
    expect(await svc.kindAt(WS, 'KnowledgeBase/Guide.md')).toBeNull();
    await svc.moveEntry(WS, 'KnowledgeBase/Team', 'KnowledgeBase/Squad', ANN);
    expect(await svc.readFile(WS, 'KnowledgeBase/Squad/Alpha.md')).toBe('# Alpha\n');
    expect(await svc.kindAt(WS, 'KnowledgeBase/Team')).toBeNull();
    const before = await saved();
    await expect(svc.moveEntry(WS, 'KnowledgeBase/Moved.md', 'KnowledgeBase/Squad/beta.md', ANN)).rejects.toMatchObject({ name: 'EntryExistsError' });
    await expect(svc.moveEntry(WS, 'KnowledgeBase/Squad', 'KnowledgeBase/Squad/Inner', ANN)).rejects.toThrow(/into itself/);
    await expect(svc.moveEntry(WS, 'KnowledgeBase/Gone.md', 'KnowledgeBase/There.md', ANN)).rejects.toMatchObject({ status: 404 });
    expect(await saved()).toEqual(before);
    expect(before).toContainEqual({ path: 'KnowledgeBase/Team/Alpha.md', removed: true, by: ANN.email });
    expect(before).toContainEqual({ path: 'KnowledgeBase/Squad/Alpha.md', removed: false, by: ANN.email });
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('makes a folder by its placeholder, and keeps a folder a removal emptied', async () => {
    const { svc, saved } = writingService();
    await svc.createDirectory(WS, 'KnowledgeBase/NewFolder', ANN);
    expect(await svc.kindAt(WS, 'KnowledgeBase/NewFolder')).toBe('dir');
    // A folder that holds files needs nothing.
    await svc.createDirectory(WS, 'KnowledgeBase/Team', ANN);
    expect(await svc.writeFolderPlaceholder(WS, 'KnowledgeBase/Team', ANN)).toBe(false);
    expect(await saved()).toEqual([{ path: 'KnowledgeBase/NewFolder/.gitkeep', removed: false, by: ANN.email }]);
    // A file where the folder would be is refused.
    await expect(svc.createDirectory(WS, 'KnowledgeBase/Guide.md', ANN)).rejects.toMatchObject({ status: 409 });
    // The removal empties the folder, and so takes it away; the placeholder brings it back.
    for (const f of ['Alpha.md', 'beta.md', '.gitkeep']) await svc.deleteFile(WS, `KnowledgeBase/Team/${f}`, ANN);
    expect(await svc.kindAt(WS, 'KnowledgeBase/Team')).toBeNull();
    expect(await svc.writeFolderPlaceholder(WS, 'KnowledgeBase/Team', ANN)).toBe(true);
    expect(await svc.kindAt(WS, 'KnowledgeBase/Team')).toBe('dir');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('takes the turns of one file, of several together, and of a folder with no checkout made', async () => {
    const { svc, saved } = writingService();
    await svc.withPathTurn(WS, 'KnowledgeBase/One.md', () => svc.writeFile(WS, 'KnowledgeBase/One.md', 'one\n', { author: ANN }));
    // A save that starts a folder writes its rules file and the file as one decision.
    await svc.withPathTurns(WS, ['KnowledgeBase/Fresh/access.md', 'KnowledgeBase/Fresh/Page.md'], async () => {
      await svc.writeFile(WS, 'KnowledgeBase/Fresh/access.md', '---\nread:\n  - everyone\n---\n', { author: ANN });
      await svc.writeFile(WS, 'KnowledgeBase/Fresh/Page.md', '# Page\n', { author: ANN });
    });
    await svc.withFolderTurn(WS, 'KnowledgeBase/Team', () => svc.deleteFile(WS, 'KnowledgeBase/Team/beta.md', ANN));
    expect((await saved()).map((s) => s.path)).toEqual([
      'KnowledgeBase/Fresh/Page.md',
      'KnowledgeBase/Fresh/access.md',
      'KnowledgeBase/One.md',
      'KnowledgeBase/Team/beta.md',
    ]);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('refuses a write with no author, makes no checkout for it, and the next write by a person is a save', async () => {
    const { svc, saved } = writingService();
    await expect(svc.writeFile(WS, 'KnowledgeBase/Guide.md', '# On disk\n')).rejects.toThrow('is a draft: it has no working copy on disk');
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
    expect(await saved()).toEqual([]);
    expect(await svc.writesToStore(WS)).toBe(true);
    await svc.writeFile(WS, 'KnowledgeBase/Guide.md', '# Saved\n', { author: ANN });
    expect(await saved()).toEqual([{ path: 'KnowledgeBase/Guide.md', removed: false, by: ANN.email }]);
    expect(await svc.readFile(WS, 'KnowledgeBase/Guide.md')).toBe('# Saved\n');
    expect(await exists(path.join(root, 'workspaces', WS))).toBe(false);
  }, 120_000);
});

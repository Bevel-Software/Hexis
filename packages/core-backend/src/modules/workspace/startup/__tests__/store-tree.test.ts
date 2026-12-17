import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../../version-control/index.js';
import { gitCredentials } from '../../../../shared/git.contract.js';
import type { WalkedEntry } from '../../../../shared/fs.contract.js';
import { GitStoreObjects, StoreTree } from '../store-tree.js';
import { StartupFs } from '../startup-fs.js';
import { GitDraftStore } from '../../draft-store.js';
import { StoreWorkspaceView } from '../../store-workspace-view.js';

/**
 * A branch read from the repository answers as the disk answers for a
 * checkout of the same commit: the same folders in the same order, the same
 * files and bytes, the same walks, the same failures. And the ops a step
 * declares behave on it as they do on a checkout. Real git; the checkout to
 * compare with is a plain clone of the same commit.
 */

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const child = execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com' },
  });
  if (input !== undefined) {
    child.child.stdin!.end(input);
  }
  return (await child).stdout.toString();
}

let root: string;
let repo: string;
let checkout: string;
let commit: string;
let rootTree: string;
const runner = new NodeGitRunner(undefined, gitCredentials('x-access-token', () => null));

/** The files of the commit both sides read. Names chosen so their order is not plain code-point order. */
const FILES: Record<string, string> = {
  'README.md': '# Readme\n',
  'Plugins/alpha/plugin.json': '{"name":"alpha","displayName":"Alpha"}',
  'Plugins/alpha/skills/one/SKILL.md': '---\nname: one\n---\n',
  'Plugins/alpha/notes.md': 'notes',
  'Plugins/Beta/plugin.json': '[1, 2]',
  'Plugins/beta-two/access.md': 'read:\n  - everyone\n',
  'Plugins/beta-two/broken.json': '{not json',
  'Plugins/node_modules/dep/index.js': 'module.exports = 1;',
  'Plugins/.hidden/x.md': 'hidden',
  'Knowledge/a b/c.md': 'spaces',
  'Knowledge/a-b/d.md': 'dash',
  'Knowledge/a.b/e.md': 'dot',
  'Knowledge/.bevelignore': 'drafts/\n*.tmp\n',
  'Knowledge/drafts/x.md': 'ignored',
  'Knowledge/keep.tmp': 'ignored too',
  'Knowledge/kept.md': 'kept',
  'tools/run.sh': '#!/bin/sh\necho hi\n',
};

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'store-tree-'));
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  for (const [rel, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), content);
  }
  await git(seed, ['add', '-A']);
  // Executable, whatever the platform's filesystem can say about it.
  await git(seed, ['update-index', '--chmod=+x', 'tools/run.sh']);
  await git(seed, ['commit', '-qm', 'files']);
  repo = path.join(root, 'repo.git');
  await git(root, ['clone', '-q', '--bare', seed, repo]);
  commit = (await git(repo, ['rev-parse', 'main^{commit}'])).trim();
  rootTree = (await git(repo, ['rev-parse', 'main^{tree}'])).trim();
  checkout = path.join(root, 'checkout');
  // As a deployment's checkout is: no line-ending conversion (the host's `core.autocrlf` is not the repository's).
  await git(root, ['clone', '-q', '-c', 'core.autocrlf=false', repo, checkout]);
  await fs.rm(path.join(checkout, '.git'), { recursive: true, force: true });
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const storeRoot = () => path.join(root, '.kb-startup-store', 'main', 'kb');
const newTree = () => new StoreTree(storeRoot(), commit, rootTree, new GitStoreObjects(runner, repo));
const disk = realDisk();
type Disk = ReturnType<typeof realDisk>;
const shape = (entries: WalkedEntry[] | null) => entries?.map((e) => `${e.name}:${e.isDirectory() ? 'd' : e.isFile() ? 'f' : 'l'}`) ?? null;

/** Every folder of a walk, with what it listed and what it visits: the whole of what a step sees. */
async function walkOf(tree: { walkKb: Disk['walkKb']; walk: Disk['walk'] }, at: string, ignore: boolean): Promise<string[]> {
  const seen: string[] = [];
  const listener = {
    onDir: (rel: string, entries: readonly WalkedEntry[]) => void seen.push(`${rel}/ ${shape([...entries])!.join(',')}`),
    onFile: (dir: string, name: string) => void seen.push(`${dir}/${name}`),
  };
  if (ignore) await tree.walk(at, { ignore: true }, [listener]);
  else await tree.walkKb(at, [listener]);
  return seen;
}

describe('StoreTree reads as the disk reads a checkout of the same commit', () => {
  it('lists every folder in the same order, with the same kinds', async () => {
    const tree = newTree();
    for (const rel of ['', 'Plugins', 'Plugins/alpha', 'Plugins/alpha/skills/one', 'Knowledge', 'tools']) {
      expect(shape(await tree.listDir(path.join(storeRoot(), rel))), rel).toEqual(shape(await disk.listDir(path.join(checkout, rel))));
    }
    // A file is no folder, and nothing is nothing: both null, as the disk says.
    expect(await tree.listDir(path.join(storeRoot(), 'README.md'))).toBeNull();
    expect(await tree.listDir(path.join(storeRoot(), 'Nope'))).toBeNull();
  });

  it('answers the probes the same', async () => {
    const tree = newTree();
    for (const rel of ['README.md', 'Plugins', 'Plugins/alpha/plugin.json', 'Nope', 'README.md/below', 'Knowledge/a b/c.md']) {
      const store = path.join(storeRoot(), rel);
      const real = path.join(checkout, rel);
      expect(await tree.exists(store), rel).toBe(await disk.exists(real));
      expect(await tree.isDirectory(store), rel).toBe(await disk.isDirectory(real));
      const [s, d] = [await tree.lstatOrNull(store), await disk.lstatOrNull(real)];
      expect(s === null ? null : [s.isFile(), s.isDirectory(), s.isSymbolicLink()], rel).toEqual(d === null ? null : [d.isFile(), d.isDirectory(), d.isSymbolicLink()]);
    }
    expect(await tree.freeBytes()).toBeNull();
  });

  it('reads the same bytes, the same JSON, and fails the same way', async () => {
    const tree = newTree();
    for (const rel of Object.keys(FILES)) {
      expect(await tree.readTextFile(path.join(storeRoot(), rel)), rel).toBe(await disk.readTextFile(path.join(checkout, rel)));
    }
    for (const rel of ['Plugins/alpha/plugin.json', 'Plugins/Beta/plugin.json', 'Plugins/beta-two/broken.json', 'Plugins/none.json']) {
      expect(await tree.readJsonObject(path.join(storeRoot(), rel)), rel).toEqual(await disk.readJsonObject(path.join(checkout, rel)));
    }
    await expect(tree.readTextFile(path.join(storeRoot(), 'Nope.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(tree.readTextFile(path.join(storeRoot(), 'Plugins'))).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('walks the same, with and without the ignore files, and finds the same files', async () => {
    const tree = newTree();
    expect(await walkOf(tree, storeRoot(), false)).toEqual(await walkOf(disk, checkout, false));
    // `.bevelignore` is read from the tree: the same folders and files are hidden.
    expect(await walkOf(tree, storeRoot(), true)).toEqual(await walkOf(disk, checkout, true));
    expect(await walkOf(tree, path.join(storeRoot(), 'Plugins'), false)).toEqual(await walkOf(disk, path.join(checkout, 'Plugins'), false));
    expect(await tree.walkFiles(storeRoot(), (n) => n.endsWith('.json'))).toEqual(await disk.walkFiles(checkout, (n) => n.endsWith('.json')));
    // A root that is not there is an empty walk, as on disk.
    expect(await walkOf(tree, path.join(storeRoot(), 'Nope'), false)).toEqual([]);
  });

  it('reads the folders of a walk level by level, not one git process for each', async () => {
    let processes = 0;
    const counting = new Proxy(runner, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          processes++;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    // 60 folders, each with one below it and a name git does not print as it is: three levels under the root.
    const wide = path.join(root, 'wide');
    await fs.mkdir(wide);
    await git(wide, ['init', '-q', '-b', 'main']);
    for (let i = 0; i < 60; i++) {
      await fs.mkdir(path.join(wide, 'Spaces', `café ${i}`, 'below'), { recursive: true });
      await fs.writeFile(path.join(wide, 'Spaces', `café ${i}`, 'below', 'page.md'), `page ${i}`);
    }
    await git(wide, ['add', '-A']);
    await git(wide, ['commit', '-qm', 'wide']);
    const at = (rev: string) => git(wide, ['rev-parse', rev]).then((out) => out.trim());
    const store = () => new GitStoreObjects(counting, path.join(wide, '.git'));
    const openFrom = async (objects: GitStoreObjects) => new StoreTree(storeRoot(), await at('main^{commit}'), await at('main^{tree}'), objects);
    const objects = store();
    const open = () => openFrom(objects);

    const walked = await walkOf(await open(), storeRoot(), false);
    expect(walked).toEqual(await walkOf(disk, wide, false));
    expect(walked).toHaveLength(1 + 1 + 60 * 3);
    // The root, `Spaces`, its folders, and theirs.
    expect(processes).toBe(4);

    // As the app opens a draft: through the workspace's view of it, from the repository or the workspace folder.
    for (const from of [storeRoot(), path.dirname(storeRoot())]) {
      const view = new StoreWorkspaceView(await openFrom(store()), disk);
      processes = 0;
      expect((await walkOf(view, from, false)).filter((line) => line.endsWith('/page.md'))).toHaveLength(60);
      expect(processes, from).toBe(4);
    }

    // A walk that stops early reads only what it came to.
    const stopping = await openFrom(store());
    processes = 0;
    let listed = 0;
    await stopping.walk(storeRoot(), { until: () => listed >= 2 }, [{ onDir: () => void listed++ }]);
    expect(processes).toBe(2);

    // A later commit: only the folders it changed, one for each level.
    await fs.writeFile(path.join(wide, 'Spaces', 'café 7', 'below', 'page.md'), 'changed');
    await fs.writeFile(path.join(wide, 'Spaces', 'café 7', 'below', 'new.md'), 'new');
    await git(wide, ['add', '-A']);
    await git(wide, ['commit', '-qm', 'later']);
    processes = 0;
    expect(await walkOf(await open(), storeRoot(), false)).toEqual(await walkOf(disk, wide, false));
    expect(processes).toBe(4);
    processes = 0;
    await walkOf(await open(), storeRoot(), false);
    expect(processes).toBe(0);
  });

  it('walks folder by folder when the folders cannot be read together', async () => {
    const objects = new GitStoreObjects(runner, repo);
    let asked = 0;
    objects.readTreesBelow = () => {
      asked++;
      return Promise.reject(new Error('git gave up'));
    };
    const tree = new StoreTree(storeRoot(), commit, rootTree, objects);
    expect(await walkOf(tree, storeRoot(), false)).toEqual(await walkOf(disk, checkout, false));
    expect(asked).toBe(1);
  });

  it('answers nothing outside its root, and a branch with no commit is an empty folder', async () => {
    const tree = newTree();
    expect(tree.holds(storeRoot())).toBe(true);
    expect(tree.holds(path.join(storeRoot(), 'README.md'))).toBe(true);
    expect(tree.holds(path.join(storeRoot(), '..', 'other', 'README.md'))).toBe(false);
    expect(tree.holds(`${storeRoot()}-sibling`)).toBe(false);
    const empty = new StoreTree(storeRoot(), null, null, new GitStoreObjects(runner, repo));
    expect(await empty.listDir(storeRoot())).toEqual([]);
    expect(await empty.exists(path.join(storeRoot(), 'README.md'))).toBe(false);
    expect(await empty.changes()).toEqual([]);
  });
});

describe('StoreTree applies a step\'s ops as a checkout takes them', () => {
  it('writes, moves files and folders, and removes; the next read sees the change; the changes are what moved', async () => {
    const tree = newTree();
    const at = (rel: string) => path.join(storeRoot(), rel);
    await tree.write('Plugins/alpha/new.md', 'new');
    await tree.write('Plugins/alpha/notes.md', 'rewritten');
    await tree.write('tools/run.sh', '#!/bin/sh\necho bye\n');
    await tree.move('Plugins/beta-two', 'Plugins/gamma');
    await tree.move('README.md', 'Docs/README.md');
    await tree.remove('Knowledge/kept.md');
    // Removing what is not there is nothing, as `rm --force` on disk.
    await tree.remove('Knowledge/never.md');
    expect(await tree.readTextFile(at('Plugins/alpha/new.md'))).toBe('new');
    expect(await tree.readTextFile(at('Plugins/alpha/notes.md'))).toBe('rewritten');
    expect(await tree.listDir(at('Plugins/beta-two'))).toBeNull();
    expect(shape(await tree.listDir(at('Plugins/gamma')))).toEqual(['access.md:f', 'broken.json:f']);
    expect(await tree.exists(at('README.md'))).toBe(false);
    expect(await tree.readTextFile(at('Docs/README.md'))).toBe('# Readme\n');
    expect(await tree.exists(at('Knowledge/kept.md'))).toBe(false);
    expect(shape(await tree.listDir(storeRoot()))).toEqual(['Docs:d', 'Knowledge:d', 'Plugins:d', 'tools:d']);

    const byPath = new Map((await tree.changes()).map((c) => [c.path, c]));
    expect([...byPath.keys()].sort()).toEqual(
      ['Docs/README.md', 'Knowledge/kept.md', 'Plugins/alpha/new.md', 'Plugins/alpha/notes.md', 'Plugins/beta-two/access.md', 'Plugins/beta-two/broken.json', 'Plugins/gamma/access.md', 'Plugins/gamma/broken.json', 'README.md', 'tools/run.sh'].sort(),
    );
    expect(byPath.get('Knowledge/kept.md')).toMatchObject({ deleted: true });
    expect(byPath.get('README.md')).toMatchObject({ deleted: true });
    // A moved file is the same object at its new path; a written one carries its bytes.
    expect(byPath.get('Docs/README.md')).toMatchObject({ mode: '100644', content: null, before: null });
    expect((byPath.get('Docs/README.md') as { id: string }).id).toMatch(/^[0-9a-f]{40,64}$/);
    expect(byPath.get('Plugins/alpha/new.md')).toMatchObject({ mode: '100644', id: null, before: null });
    // A file that was executable stays so when it is written over.
    expect(byPath.get('tools/run.sh')).toMatchObject({ mode: '100755' });
  });

  it('keeps a folder an op emptied, as the disk keeps it, until the commit (which holds no empty folder)', async () => {
    const tree = newTree();
    const at = (rel: string) => path.join(storeRoot(), rel);
    // Every file of Plugins/beta-two removed, the one file of `Knowledge/a b` moved out.
    await tree.remove('Plugins/beta-two/access.md');
    await tree.remove('Plugins/beta-two/broken.json');
    await tree.move('Knowledge/a b/c.md', 'Moved.md');
    expect(await tree.listDir(at('Plugins/beta-two'))).toEqual([]);
    expect(shape(await tree.listDir(at('Plugins')))).toContain('beta-two:d');
    expect((await tree.lstatOrNull(at('Knowledge/a b')))?.isDirectory()).toBe(true);
    // A folder lands on an empty one, as `rename` lands it, and takes its place.
    await tree.move('Knowledge/a-b', 'Plugins/beta-two');
    expect(shape(await tree.listDir(at('Plugins/beta-two')))).toEqual(['d.md:f']);
    // What reaches the commit is files only.
    expect((await tree.changes()).every((c) => !c.path.endsWith('/'))).toBe(true);
    expect((await tree.changes()).map((c) => c.path)).not.toContain('Knowledge/a b');
  });

  it('counts a file moved away and back, or a removal of nothing, as no change', async () => {
    const tree = newTree();
    await tree.move('README.md', 'Elsewhere.md');
    await tree.move('Elsewhere.md', 'README.md');
    await tree.remove('Nothing/here.md');
    expect(await tree.changes()).toEqual([]);
  });

  it('refuses what the disk refuses, and what the write layer refuses', async () => {
    const tree = newTree();
    await expect(tree.write('README.md/below.md', 'x')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(tree.write('Plugins', 'x')).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(tree.move('Nope.md', 'Other.md')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(tree.move('Plugins/alpha', 'Plugins/Beta')).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await expect(tree.move('Plugins/alpha', 'README.md')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(tree.move('Plugins', 'Plugins/inner')).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(tree.move('README.md', 'Plugins')).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(tree.remove('Plugins')).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(tree.write('../outside.md', 'x')).rejects.toThrow('escapes the repository');
    await expect(tree.write('.git/config', 'x')).rejects.toThrow('targets .git');
    await expect(tree.write('', 'x')).rejects.toThrow('non-empty repo-relative path');
    await expect(tree.write(path.resolve(root, 'abs.md'), 'x')).rejects.toThrow('non-empty repo-relative path');
    // None of the refusals changed anything.
    expect(await tree.changes()).toEqual([]);
  });
});

describe('StoreTree and links', () => {
  let linked: StoreTree;
  let fresh: () => StoreTree;
  beforeAll(async () => {
    // A commit with links in it, made with plumbing so it needs no filesystem that can hold one.
    const index = path.join(root, 'link-index');
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
    const run = (args: string[], input?: string) => {
      const p = execFileAsync('git', args, { cwd: repo, env });
      if (input !== undefined) p.child.stdin!.end(input);
      return p.then((r) => r.stdout.toString().trim());
    };
    await run(['read-tree', commit]);
    const toReadme = await run(['hash-object', '-w', '--stdin'], 'README.md');
    const toPlugins = await run(['hash-object', '-w', '--stdin'], 'Plugins');
    const outside = await run(['hash-object', '-w', '--stdin'], '../../outside');
    await run(['update-index', '--add', '--cacheinfo', `120000,${toReadme},readme-link`]);
    await run(['update-index', '--add', '--cacheinfo', `120000,${toPlugins},plugins-link`]);
    await run(['update-index', '--add', '--cacheinfo', `120000,${outside},Knowledge/out-link`]);
    // Two links that lead to each other: a loop.
    const toLoopB = await run(['hash-object', '-w', '--stdin'], 'loop-b');
    const toLoopA = await run(['hash-object', '-w', '--stdin'], 'loop-a');
    await run(['update-index', '--add', '--cacheinfo', `120000,${toLoopB},loop-a`]);
    await run(['update-index', '--add', '--cacheinfo', `120000,${toLoopA},loop-b`]);
    // Chains with no loop: 30 links, 40 (the most Linux follows) and 41 (one past its limit).
    for (const [name, length] of [['short', 30], ['most', 40], ['long', 41]] as const) {
      for (let i = 1; i <= length; i++) {
        const target = i === length ? 'README.md' : `${name}-${i + 1}`;
        const id = await run(['hash-object', '-w', '--stdin'], target);
        await run(['update-index', '--add', '--cacheinfo', `120000,${id},${name}-${i}`]);
      }
    }
    // A submodule: a gitlink to a commit the repository need not hold.
    await run(['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},Plugins/sub`]);
    const tree = await run(['write-tree']);
    const linkCommit = await run(['commit-tree', tree, '-p', commit, '-m', 'links']);
    fresh = () => new StoreTree(storeRoot(), linkCommit, tree, new GitStoreObjects(runner, repo));
    linked = fresh();
  });

  it('is a link to lstat, its target to stat and to a read; a link leading out of the tree leads nowhere', async () => {
    const at = (rel: string) => path.join(storeRoot(), rel);
    expect((await linked.lstatOrNull(at('readme-link')))?.isSymbolicLink()).toBe(true);
    expect((await linked.statOrNull(at('readme-link')))?.isFile()).toBe(true);
    expect((await linked.statOrNull(at('plugins-link')))?.isDirectory()).toBe(true);
    expect(await linked.readTextFile(at('readme-link'))).toBe('# Readme\n');
    expect(await linked.statOrNull(at('Knowledge/out-link'))).toBeNull();
    await expect(linked.readTextFile(at('Knowledge/out-link'))).rejects.toMatchObject({ code: 'ENOENT' });
    // A loop is a broken tree, as the disk says (ELOOP), never an absent file.
    await expect(linked.readTextFile(at('loop-a'))).rejects.toMatchObject({ code: 'ELOOP' });
    await expect(linked.statOrNull(at('loop-a'))).rejects.toMatchObject({ code: 'ELOOP' });
    await expect(linked.readJsonObject(at('loop-a'))).rejects.toMatchObject({ code: 'ELOOP' });
    // A long chain with no loop reads as the disk reads it; one past the disk's limit is ELOOP there too.
    expect(await linked.readTextFile(at('short-1'))).toBe('# Readme\n');
    // Exactly at the limit: 40 links are followed, and the file they lead to is read.
    expect(await linked.readTextFile(at('most-1'))).toBe('# Readme\n');
    await expect(linked.readTextFile(at('long-1'))).rejects.toMatchObject({ code: 'ELOOP' });
    // The head of a file is read through a link as the file is; a folder has none.
    expect((await linked.readHead(at('readme-link'), 3)).toString()).toBe('# R');
    expect((await linked.readHead(at('README.md'), 100)).toString()).toBe('# Readme\n');
    await expect(linked.readHead(at('Plugins'), 3)).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(linked.readHead(at('Nope.md'), 3)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(linked.readHead(at('loop-a'), 3)).rejects.toMatchObject({ code: 'ELOOP' });
    // A walk lists a link as neither file nor folder, as the disk does.
    expect(shape(await linked.listDir(storeRoot()))).toContain('readme-link:l');
  });

  it('lands a folder on a submodule as on disk: the files take its place, and the gitlink goes', async () => {
    const tree = fresh();
    const at = (rel: string) => path.join(storeRoot(), rel);
    // A submodule is an empty folder, so a folder lands on it.
    expect(await tree.listDir(at('Plugins/sub'))).toEqual([]);
    await tree.move('Knowledge/a-b', 'Plugins/sub');
    expect(shape(await tree.listDir(at('Plugins/sub')))).toEqual(['d.md:f']);
    const byPath = new Map((await tree.changes()).map((c) => [c.path, c]));
    expect(byPath.get('Plugins/sub')).toMatchObject({ deleted: true, before: { mode: '160000' } });
    expect(byPath.get('Plugins/sub/d.md')).toMatchObject({ mode: '100644' });
  });

  it('refuses an op through a link, as the write layer does on disk', async () => {
    await expect(linked.write('plugins-link/x.md', 'x')).rejects.toThrow('traverses a symlink at "plugins-link"');
    await expect(linked.write('readme-link', 'x')).rejects.toThrow('traverses a symlink at "readme-link"');
    expect(await linked.changes()).toEqual([]);
  });
});

describe('StartupFs', () => {
  it('answers a served root from its tree and every other path from the disk, until the tree is released', async () => {
    const fsys = new StartupFs(disk);
    const tree = newTree();
    const inTree = path.join(storeRoot(), 'README.md');
    expect(await fsys.exists(inTree)).toBe(false);
    fsys.serve(tree);
    expect(await fsys.readTextFile(inTree)).toBe('# Readme\n');
    expect(shape(await fsys.listDir(path.join(storeRoot(), 'tools')))).toEqual(['run.sh:f']);
    expect(await fsys.walkFiles(storeRoot(), (n) => n === 'SKILL.md')).toEqual(['Plugins/alpha/skills/one/SKILL.md']);
    // The checkout is the disk's, served or not.
    expect(await fsys.readTextFile(path.join(checkout, 'README.md'))).toBe('# Readme\n');
    fsys.release(tree);
    expect(await fsys.exists(inTree)).toBe(false);
  });
});

describe('what the repository tree refuses', () => {
  it('refuses an op path with a backslash rather than reading it as a separator', async () => {
    const tree = newTree();
    await expect(tree.write('Plugins\\alpha\\new.md', 'x')).rejects.toThrow(/backslash/);
    await expect(tree.remove('Plugins\\alpha')).rejects.toThrow(/backslash/);
    expect(await tree.changes()).toEqual([]);
  });

  it('refuses a folder listing that ends without its last NUL: a cut-short listing is never the whole folder', async () => {
    const cut = {
      ...runner,
      run: (async () => ({ stdout: '100644 blob 0123456789abcdef0123456789abcdef01234567\tname.md', stderr: '' })) as unknown as typeof runner.run,
    };
    await expect(new GitStoreObjects(cut, repo).tree('0123456789abcdef0123456789abcdef01234567')).rejects.toThrow(/incomplete/);
    // The size listing the same: cut short, or a record with no size, is refused.
    await expect(new GitStoreObjects(cut, repo).sizes('0123456789abcdef0123456789abcdef01234567')).rejects.toThrow(/incomplete/);
    const noSize = {
      ...runner,
      run: (async () => ({ stdout: '100644 blob 0123456789abcdef0123456789abcdef01234567\tname.md\0', stderr: '' })) as unknown as typeof runner.run,
    };
    await expect(new GitStoreObjects(noSize, repo).sizes('0123456789abcdef0123456789abcdef01234567')).rejects.toThrow(/unexpected/);
  });
});

describe('a tree of the commit with the saves of a draft on it', () => {
  it('reads each save over the commit, leaves the tree of the commit as it was, and has no folder the saves emptied', async () => {
    const store = new GitDraftStore(runner, repo);
    const changed = await store.putContent(Buffer.from('# Readme, saved\n'));
    const added = await store.putContent(Buffer.from('new page'));
    const script = await store.putContent(Buffer.from('#!/bin/sh\necho saved\n'));
    const base = newTree();
    const at = (rel: string) => path.join(storeRoot(), rel);
    const saved = await base.withSaves([
      { path: 'README.md', blobId: changed, mode: '100644' },
      { path: 'Knowledge/New/page.md', blobId: added, mode: '100644' },
      { path: 'tools/run.sh', blobId: script, mode: '100755' },
      { path: 'Plugins/alpha/notes.md', blobId: null, mode: null },
      { path: 'Knowledge/a-b/d.md', blobId: null, mode: null },
    ]);
    expect(await saved.readTextFile(at('README.md'))).toBe('# Readme, saved\n');
    expect(await saved.readTextFile(at('Knowledge/New/page.md'))).toBe('new page');
    expect(await saved.exists(at('Plugins/alpha/notes.md'))).toBe(false);
    expect(shape(await saved.listDir(at('Knowledge')))).toContain('New:d');
    // A folder the saves emptied is gone, as it is from the commit they make.
    expect(await saved.exists(at('Knowledge/a-b'))).toBe(false);
    expect(shape(await saved.listDir(at('Knowledge')))).not.toContain('a-b:d');
    expect((await saved.readHeads([at('README.md'), at('tools/run.sh'), at('Knowledge/kept.md')], 6)).map((b) => b.toString())).toEqual(['# Read', '#!/bin', 'kept']);
    // The commit's own tree is untouched: other readers of the commit see the commit.
    expect(await base.readTextFile(at('README.md'))).toBe('# Readme\n');
    expect(await base.exists(at('Plugins/alpha/notes.md'))).toBe(true);
    // No saves: the commit as it is.
    expect(await (await base.withSaves([])).readTextFile(at('README.md'))).toBe('# Readme\n');
  });

  it('answers the sizes of the files a save did not touch from the listings of the commit, reading no file', async () => {
    const asked: string[] = [];
    const counting = Object.assign(Object.create(Object.getPrototypeOf(runner)) as typeof runner, runner, {
      run: ((cwd: string, args: string[], opts?: unknown) => {
        asked.push(args.slice(0, 2).join(' '));
        return (runner.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as typeof runner.run,
    });
    const blob = await new GitDraftStore(runner, repo).putContent(Buffer.from('twelve bytes'));
    const saved = await new StoreTree(storeRoot(), commit, rootTree, new GitStoreObjects(counting, repo)).withSaves([
      { path: 'README.md', blobId: blob, mode: '100644' },
    ]);
    asked.length = 0;
    expect(await saved.sizeOf(path.join(storeRoot(), 'Knowledge/kept.md'))).toBe(4);
    expect(asked.some((a) => a.startsWith('cat-file'))).toBe(false);
    // The saved file's own size is its content's.
    expect(await saved.sizeOf(path.join(storeRoot(), 'README.md'))).toBe(12);
  });

  it('refuses saves no tree can hold: a file where a folder of files is', async () => {
    const blob = await new GitDraftStore(runner, repo).putContent(Buffer.from('x'));
    await expect(newTree().withSaves([{ path: 'Plugins/alpha', blobId: blob, mode: '100644' }])).rejects.toThrow(/conflicts/);
  });

  it('leaves such a save out for a reader that asks to be told of it, and lays every other save', async () => {
    const store = new GitDraftStore(runner, repo);
    const blob = await store.putContent(Buffer.from('x'));
    const changed = await store.putContent(Buffer.from('# Readme, saved\n'));
    const told: string[] = [];
    const saved = await newTree().withSaves(
      [
        { path: 'Plugins/alpha', blobId: blob, mode: '100644' },
        { path: 'README.md', blobId: changed, mode: '100644' },
      ],
      (savePath) => told.push(savePath),
    );
    expect(told).toEqual(['Plugins/alpha']);
    // The folder is still the commit's folder, and the save that fits is read.
    expect((await saved.lstatOrNull(path.join(storeRoot(), 'Plugins', 'alpha')))?.isDirectory()).toBe(true);
    expect(await saved.readTextFile(path.join(storeRoot(), 'README.md'))).toBe('# Readme, saved\n');
  });

  it('lays a file saved where a folder was once the same saves removed the folder\'s files, in whatever order they come', async () => {
    const blob = await new GitDraftStore(runner, repo).putContent(Buffer.from('a file now'));
    const folder = path.join(storeRoot(), 'Plugins', 'alpha');
    const below = (await newTree().walkFiles(folder, () => true)).map((found) =>
      path.relative(storeRoot(), path.isAbsolute(found) ? found : path.join(folder, found)).split(path.sep).join('/'),
    );
    expect(below.length).toBeGreaterThan(0);
    const removed = below.map((p) => ({ path: p, blobId: null, mode: null }));
    const file = { path: 'Plugins/alpha', blobId: blob, mode: '100644' };
    // The saves come sorted by path from the table, which puts the file before the removals below it.
    for (const saves of [[file, ...removed], [...removed, file]]) {
      const saved = await newTree().withSaves(saves);
      expect(await saved.readTextFile(path.join(storeRoot(), 'Plugins', 'alpha'))).toBe('a file now');
      expect((await saved.lstatOrNull(path.join(storeRoot(), below[0]!)))).toBeNull();
    }
  });
});

describe('what the repository objects remember, and for how long', () => {
  /**
   * A git that answers each 'cat-file --batch' and 'ls-tree' only when the test
   * says so, and counts what it was asked: what the objects still remember is
   * what they read without asking again.
   */
  function fakeGit() {
    const asked: string[] = [];
    const waiting: Array<{ id: string; answer: (bytes: Buffer) => void }> = [];
    const git = {
      ...runner,
      run: ((_cwd: string, args: string[], opts?: { input?: string }) => {
        if (args.includes('ls-tree')) {
          const id = args[args.length - 1]!;
          asked.push('tree ' + id);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        const id = String(opts?.input ?? '').trim();
        asked.push('blob ' + id);
        return new Promise((resolve) => {
          waiting.push({ id, answer: (bytes) => resolve({ stdout: Buffer.concat([Buffer.from(id + ' blob ' + bytes.length + '\n'), bytes, Buffer.from('\n')]), stderr: '' }) });
        });
      }) as unknown as typeof runner.run,
    };
    const answer = (id: string, bytes: Buffer, nth = 0) => waiting.filter((w) => w.id === id)[nth]!.answer(bytes);
    return { git, asked, answer };
  }
  const settle = () => new Promise((r) => setImmediate(r));
  const ids = { A: 'a'.repeat(40), B: 'b'.repeat(40), C: 'c'.repeat(40) };

  it('keeps folders up to its bound, the least recently read going first', async () => {
    const { git, asked } = fakeGit();
    const objects = new GitStoreObjects(git, repo, { trees: 2, blobBytes: 100 });
    await objects.tree(ids.A);
    await objects.tree(ids.B);
    await objects.tree(ids.A); // A read again: B is now the least recently read
    await objects.tree(ids.C); // over the bound: B goes
    asked.length = 0;
    await objects.tree(ids.A);
    await objects.tree(ids.C);
    expect(asked).toEqual([]);
    await objects.tree(ids.B);
    expect(asked).toEqual(['tree ' + ids.B]);
  });

  it('keeps file bytes up to its bound, the least recently read going first', async () => {
    const { git, asked, answer } = fakeGit();
    const objects = new GitStoreObjects(git, repo, { trees: 10, blobBytes: 10 });
    const a = objects.blob(ids.A);
    answer(ids.A, Buffer.alloc(4));
    await a;
    const b = objects.blob(ids.B);
    answer(ids.B, Buffer.alloc(4));
    await b;
    await objects.blob(ids.A); // A read again: B is now the least recently read
    const c = objects.blob(ids.C);
    answer(ids.C, Buffer.alloc(4)); // 12 bytes, over the bound: B goes
    await c;
    await settle();
    asked.length = 0;
    await objects.blob(ids.A);
    await objects.blob(ids.C);
    expect(asked).toEqual([]);
    void objects.blob(ids.B);
    expect(asked).toEqual(['blob ' + ids.B]);
  });

  it('reads the head of a blob without remembering it, and from the remembered bytes when it has them', async () => {
    const asked: string[] = [];
    const counting = Object.assign(Object.create(Object.getPrototypeOf(runner)) as typeof runner, runner, {
      run: ((cwd: string, args: string[], opts?: unknown) => {
        asked.push(args.join(' '));
        return (runner.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as typeof runner.run,
    });
    const objects = new GitStoreObjects(counting, repo);
    const id = (await new GitStoreObjects(runner, repo).files(commit)).get('README.md')!.id;
    expect((await objects.head(id, 3)).toString()).toBe('# R');
    expect(asked).toEqual([`cat-file blob ${id}`]);
    // Not remembered: the whole blob is read for itself.
    asked.length = 0;
    expect((await objects.blob(id)).toString()).toBe('# Readme\n');
    expect(asked).toEqual(['cat-file --batch']);
    // Remembered now: a head is cut from it, with no git.
    asked.length = 0;
    expect((await objects.head(id, 4)).toString()).toBe('# Re');
    expect(asked).toEqual([]);
  });

  it('reads many blobs in one process, in order, and remembers them; reads the heads of many files the same way', async () => {
    const asked: string[] = [];
    const counting = Object.assign(Object.create(Object.getPrototypeOf(runner)) as typeof runner, runner, {
      run: ((cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'cat-file') asked.push(args.join(' '));
        return (runner.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as typeof runner.run,
    });
    const objects = new GitStoreObjects(counting, repo);
    const files = await new GitStoreObjects(runner, repo).files(commit);
    const readme = files.get('README.md')!.id;
    const notes = files.get('Plugins/alpha/notes.md')!.id;
    const many = await objects.blobsMany([notes, readme, notes]);
    expect(many.map((b) => b.toString())).toEqual([...(await Promise.all([notes, readme, notes].map((id) => new GitStoreObjects(runner, repo).blob(id))))].map((b) => b.toString()));
    expect(asked).toEqual(['cat-file --batch']);
    // Remembered: asked again, no git.
    asked.length = 0;
    await objects.blobsMany([readme, notes]);
    await objects.blob(readme);
    expect(asked).toEqual([]);

    // A tree's heads, through links, with one process for the small files.
    const tree = new StoreTree(storeRoot(), commit, (await git(repo, ['rev-parse', `${commit}^{tree}`])).trim(), new GitStoreObjects(counting, repo));
    asked.length = 0;
    const at = (rel: string) => path.join(storeRoot(), rel);
    const heads = await tree.readHeads([at('README.md'), at('Plugins/alpha/notes.md'), at('tools/run.sh')], 4);
    expect(heads.map((b) => b.toString())).toEqual(
      await Promise.all(['README.md', 'Plugins/alpha/notes.md', 'tools/run.sh'].map(async (rel) => (await tree.readHead(at(rel), 4)).toString())),
    );
    expect(asked.filter((a) => a === 'cat-file --batch')).toHaveLength(1);
    await expect(tree.readHeads([at('README.md'), at('Plugins')], 4)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('counts a blob once when one evicted in flight is read again, so it evicts no more than its bound asks', async () => {
    const { git, asked, answer } = fakeGit();
    const objects = new GitStoreObjects(git, repo, { trees: 10, blobBytes: 10 });
    const first = objects.blob(ids.A);
    const big = objects.blob(ids.B);
    answer(ids.B, Buffer.alloc(12)); // over the bound alone: evicts A, still in flight
    await big;
    const again = objects.blob(ids.A); // A asked for again: a second read
    answer(ids.A, Buffer.alloc(4), 0);
    await first;
    answer(ids.A, Buffer.alloc(4), 1);
    await again;
    await settle();
    // 4 bytes held. A third blob of 4 fits beside A: A stays. Counted twice, A would have gone.
    const c = objects.blob(ids.C);
    answer(ids.C, Buffer.alloc(4));
    await c;
    await settle();
    asked.length = 0;
    await objects.blob(ids.A);
    expect(asked).toEqual([]);
  });
});

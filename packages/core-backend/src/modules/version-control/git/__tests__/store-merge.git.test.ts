import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../node-git-runner.js';
import { GitRunError } from '../../../../shared/git.contract.js';
import { StoreMergeUnsupportedError, commitInStore, entryInTree, mergeInStore, settleInTree } from '../store-merge.js';

/**
 * A merge made in a bare repository, with no checkout: it settles what
 * `git merge` settles in a checkout, names what it could not, and commits
 * nothing until asked. Real git.
 */

const execFileAsync = promisify(execFile);
// The environment is read at each call: `beforeAll` sets git's line-ending override after this module is loaded.
const git = async (cwd: string, args: string[]) =>
  (await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } })).stdout.toString();

let root: string;
let seed: string;
let repo: string;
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

/** Write `files` (null removes one) on `branch` in the seed clone and commit them; answers the commit. */
async function commit(branch: string, files: Record<string, string | Buffer | null>): Promise<string> {
  await git(seed, ['checkout', '-q', branch]);
  for (const [rel, content] of Object.entries(files)) {
    const at = path.join(seed, rel);
    if (content === null) await fs.rm(at, { recursive: true });
    else {
      await fs.mkdir(path.dirname(at), { recursive: true });
      await fs.writeFile(at, content);
    }
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', `on ${branch}`]);
  return (await git(seed, ['rev-parse', 'HEAD'])).trim();
}

/** The seed's commits, brought into the bare repository the merges run in. */
const publish = () => git(seed, ['push', '-q', '--force', repo, 'main', 'draft']);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'store-merge-test-'));
  seed = path.join(root, 'seed');
  repo = path.join(root, 'repo.git');
  await git(root, ['init', '-q', '--bare', repo]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await fs.writeFile(path.join(seed, 'base.md'), 'one\ntwo\nthree\n');
  await fs.writeFile(path.join(seed, 'kept.md'), 'kept\n');
  await fs.writeFile(path.join(seed, 'gone.md'), 'here at first\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'base']);
  await git(seed, ['branch', 'draft']);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const runner = () => new NodeGitRunner();
const show = (spec: string) => git(repo, ['show', spec]);
const filesOf = async (tree: string) => (await git(repo, ['ls-tree', '-r', '--name-only', tree])).trim().split('\n').sort();
const WHO = { author: { name: 'Ann', email: 'ann@x.io' }, committer: { name: 'Bot', email: 'bot@x.io' } };

describe('a merge in the repository, with no checkout', () => {
  it('merges two sides that do not meet, as a checkout does, and commits nothing', async () => {
    const ours = await commit('draft', { 'base.md': 'one, by the draft\ntwo\nthree\n', 'draft.md': 'new on the draft\n' });
    const theirs = await commit('main', { 'base.md': 'one\ntwo\nthree, by main\n', 'main.md': 'new on main\n', 'gone.md': null });
    await publish();
    const refs = await git(repo, ['for-each-ref']);

    const merged = await mergeInStore(runner(), repo, ours, theirs);
    expect(merged.conflicts).toEqual([]);
    // Both sides' changes to one file, each side's new file, and main's removal.
    expect(await show(`${merged.tree}:base.md`)).toBe('one, by the draft\ntwo\nthree, by main\n');
    expect(await filesOf(merged.tree)).toEqual(['base.md', 'draft.md', 'kept.md', 'main.md']);
    // The same tree a merge in a checkout makes.
    await git(seed, ['checkout', '-q', 'draft']);
    await git(seed, ['merge', '-q', '--no-ff', '-m', 'in a checkout', 'main']);
    expect((await git(seed, ['rev-parse', 'HEAD^{tree}'])).trim()).toBe(merged.tree);
    // Nothing moved in the repository.
    expect(await git(repo, ['for-each-ref'])).toBe(refs);
  });

  it('names each path it could not settle with the file on each side, and leaves git\'s own answer for it in the tree', async () => {
    const ours = await commit('draft', {
      'base.md': 'one\nTWO, by the draft\nthree\n',
      'gone.md': null,
      'both.bin': Buffer.from([0, 1, 2, 111]),
      'fresh.md': 'added by the draft\n',
    });
    const theirs = await commit('main', {
      'base.md': 'one\nTWO, by main\nthree\n',
      'gone.md': 'changed on main\n',
      'both.bin': Buffer.from([0, 1, 2, 222]),
      'fresh.md': 'added by main\n',
      'main.md': 'new on main\n',
    });
    await publish();

    const merged = await mergeInStore(runner(), repo, ours, theirs);
    const by = new Map(merged.conflicts.map((c) => [c.path, c]));
    expect([...by.keys()].sort()).toEqual(['base.md', 'both.bin', 'fresh.md', 'gone.md']);
    // Changed on both sides: all three.
    const base = by.get('base.md')!;
    expect(await show(base.base!.id)).toBe('one\ntwo\nthree\n');
    expect(await show(base.ours!.id)).toBe('one\nTWO, by the draft\nthree\n');
    expect(await show(base.theirs!.id)).toBe('one\nTWO, by main\nthree\n');
    expect(base.ours!.mode).toBe('100644');
    // Removed on one side, changed on the other: no file on the side that removed it.
    expect(by.get('gone.md')).toMatchObject({ ours: null });
    expect(await show(by.get('gone.md')!.theirs!.id)).toBe('changed on main\n');
    // Added on both sides: no file at the commit they share.
    expect(by.get('fresh.md')).toMatchObject({ base: null });
    expect(by.get('both.bin')).toMatchObject({ base: null });

    // The tree holds the file with markers where the sides could be laid side by side.
    expect(await show(`${merged.tree}:base.md`)).toMatch(/^one\n<<<<<<< [^\n]*\nTWO, by the draft\n=======\nTWO, by main\n>>>>>>> [^\n]*\nthree\n$/);
    // What did not conflict is merged all the same.
    expect(await show(`${merged.tree}:main.md`)).toBe('new on main\n');
  });

  it('settles conflicted paths into the tree, and makes a commit of both sides that no ref names', async () => {
    const ours = await commit('draft', { 'base.md': 'one\nTWO, by the draft\nthree\n', 'gone.md': null });
    const theirs = await commit('main', { 'base.md': 'one\nTWO, by main\nthree\n', 'gone.md': 'changed on main\n', 'Folder/in.md': 'in a folder\n' });
    await publish();
    const merged = await mergeInStore(runner(), repo, ours, theirs);
    const base = merged.conflicts.find((c) => c.path === 'base.md')!;
    expect(await entryInTree(runner(), repo, merged.tree, 'gone.md')).not.toBeNull();
    expect(await entryInTree(runner(), repo, merged.tree, 'never.md')).toBeNull();
    expect(await entryInTree(runner(), repo, merged.tree, 'Folder')).toBeNull();

    // Theirs for one, a removal for the other, and a file where a folder stood.
    const settled = await settleInTree(runner(), repo, merged.tree, [
      { path: 'base.md', mode: base.theirs!.mode, id: base.theirs!.id },
      { path: 'gone.md', remove: true },
      { path: 'Folder', mode: '100644', id: base.ours!.id },
    ]);
    expect(await show(`${settled}:base.md`)).toBe('one\nTWO, by main\nthree\n');
    expect(await filesOf(settled)).toEqual(['Folder', 'base.md', 'kept.md']);
    expect(await settleInTree(runner(), repo, merged.tree, [])).toBe(merged.tree);

    const refs = await git(repo, ['for-each-ref']);
    const sha = await commitInStore(runner(), repo, settled, [ours, theirs], WHO, 'Merge main into draft\n\nBody.\n');
    expect((await git(repo, ['show', '-s', '--format=%P|%an <%ae>|%cn <%ce>|%s|%b', sha])).trim()).toBe(
      `${ours} ${theirs}|Ann <ann@x.io>|Bot <bot@x.io>|Merge main into draft|Body.`,
    );
    expect((await git(repo, ['rev-parse', `${sha}^{tree}`])).trim()).toBe(settled);
    expect(await git(repo, ['for-each-ref'])).toBe(refs);
  });

  it('says a failure of git as a failure, never as a merge with no conflicts', async () => {
    const ours = await commit('draft', { 'base.md': 'x\n' });
    await publish();
    await expect(mergeInStore(runner(), repo, ours, 'f'.repeat(40))).rejects.toBeInstanceOf(GitRunError);
    // A git from before merges without a checkout says so by its exit, and is named.
    const old = { run: async () => { throw new GitRunError('git merge-tree failed', { exitCode: 129, stderr: "error: unknown option `write-tree'\nusage: git merge-tree" }); } };
    await expect(mergeInStore(old as never, repo, ours, ours)).rejects.toBeInstanceOf(StoreMergeUnsupportedError);
    // An exit of 1 with nothing written is no answer.
    const silent = { run: async () => { throw new GitRunError('git merge-tree failed', { exitCode: 1 }); } };
    await expect(mergeInStore(silent as never, repo, ours, ours)).rejects.toBeInstanceOf(GitRunError);
  });
});

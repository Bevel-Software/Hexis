import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../../../version-control/index.js';
import { newKbStartupRunner, testKbRepository } from '../../../../__tests__/workspace-service.js';
import { primaryBranch, primaryWorkspaceId } from '../../../../__tests__/branch-refs.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim();
let root: string;
let workspacesRoot: string;
let upstream: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qualified-checkouts-'));
  workspacesRoot = path.join(root, 'workspaces');
  upstream = path.join(root, 'upstream');
  await fs.mkdir(upstream);
  await git(upstream, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(upstream, 'page.md'), 'Kept');
  await git(upstream, 'add', '.');
  await git(upstream, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Seed');
  await git(upstream, 'branch', 'alice/a');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const gitRunner = new NodeGitRunner();
  const repository = testKbRepository(workspacesRoot, 'knowledge-base', upstream, gitRunner);
  await repository.ensure();
  const old = (name: string) => path.join(workspacesRoot, encodeURIComponent(name), 'knowledge-base');
  const qualified = (name: string) => path.join(workspacesRoot, primaryWorkspaceId(name), 'knowledge-base');
  for (const name of ['main', 'alice/a']) await repository.addWorktree(primaryBranch(name), old(name));
  const run = () => newKbStartupRunner({
    gitRunner, repository, kbRepoUrl: () => upstream, workspacesRoot,
    kbDirName: 'knowledge-base',
    defaultBranch: () => primaryBranch('main'), protectedBranches: () => [primaryBranch('main')],
    steps: [],
  }).runAll();
  return { repository, old, qualified, run };
}

describe('old checkout folder names at startup', () => {
  it('renames and repairs real worktrees, folds the draft\'s into the repository, and is safe to run again', async () => {
    const f = await fixture();
    const tip = await git(f.old('alice/a'), 'rev-parse', 'HEAD');
    await fs.writeFile(path.join(f.old('alice/a'), 'unsaved.md'), 'Not lost');
    await fs.writeFile(path.join(f.old('main'), 'unsaved.md'), 'Not lost on main');
    await f.run();
    // The draft's working copy, renamed and repaired, was folded in: its change is on the host, and it went.
    for (const at of [f.old('alice/a'), f.qualified('alice/a')]) await expect(fs.stat(at)).rejects.toThrow();
    expect(await git(upstream, 'show', 'alice/a:unsaved.md')).toBe('Not lost');
    expect(await git(upstream, 'rev-parse', 'alice/a^')).toBe(tip);
    for (const name of ['main']) {
      await expect(fs.stat(f.old(name))).rejects.toThrow();
      // What an earlier release saved into it and never committed is committed at the start (fab5d0547).
      // Its push is refused here (this fixture's upstream has `main` checked out) and tried again at the next start.
      expect(await git(f.qualified(name), 'rev-parse', 'HEAD^')).toBe(tip);
      expect(await git(f.qualified(name), 'show', 'HEAD:unsaved.md')).toBe('Not lost on main');
      expect(await git(f.qualified(name), 'branch', '--show-current')).toBe(name);
      const gitdir = await git(f.qualified(name), 'rev-parse', '--absolute-git-dir');
      expect((await fs.readFile(path.join(gitdir, 'gitdir'), 'utf8')).trim()).toBe(path.join(f.qualified(name), '.git'));
    }
    expect(await f.repository.listWorktrees()).toEqual(expect.arrayContaining([f.qualified('main')]));
    const entries = (await fs.readdir(workspacesRoot)).sort();
    await f.run();
    expect((await fs.readdir(workspacesRoot)).sort()).toEqual(entries);
    expect(await fs.readFile(path.join(f.qualified('main'), 'unsaved.md'), 'utf8')).toBe('Not lost on main');
    await fs.writeFile(path.join(f.qualified('main'), 'later.md'), 'Written after the start');
    await git(f.qualified('main'), 'add', 'later.md');
    await git(f.qualified('main'), '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Still works');
    expect(await git(f.qualified('main'), 'show', 'HEAD:unsaved.md')).toBe('Not lost on main');
  });

  it('leaves both folders when the qualified name is already taken', async () => {
    const f = await fixture();
    await fs.mkdir(path.dirname(f.qualified('alice/a')), { recursive: true });
    const marker = path.join(path.dirname(f.qualified('alice/a')), 'marker');
    await fs.writeFile(marker, 'Already here');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await f.run();
    expect(await git(f.old('alice/a'), 'branch', '--show-current')).toBe('alice/a');
    expect(await fs.readFile(marker, 'utf8')).toBe('Already here');
    expect(warn.mock.calls.flat().join('\n')).toContain('already there');
    await f.run();
    expect(await git(f.old('alice/a'), 'status', '--porcelain')).toBe('');
    expect(await fs.readFile(marker, 'utf8')).toBe('Already here');
  });
});

// Production fault: a qualified workspace id contains ~, which is not legal in a git ref.
describe('local refs kept during a clone conversion', () => {
  it('keeps the stash under a valid ref for a qualified workspace id', async () => {
    const f = await fixture();
    const clone = path.join(root, 'legacy-clone');
    await git(root, 'clone', '-q', upstream, clone);
    await fs.writeFile(path.join(clone, 'page.md'), 'Stashed');
    await git(clone, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'stash', 'push', '-qm', 'Keep me');
    const refs = await f.repository.importLocalRefs(clone, primaryBranch('main'), primaryWorkspaceId('main'));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) await git(f.repository.dir, 'check-ref-format', ref);
    expect(await Promise.all(refs.map((ref) => git(f.repository.dir, 'show', `${ref}:page.md`)))).toContain('Stashed');
  });
});

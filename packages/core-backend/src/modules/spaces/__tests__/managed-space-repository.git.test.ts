import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeGitRunner } from '../../version-control/index.js';
import { ensureManagedSpaceRepository } from '../managed-space-repository.js';

const AUTHOR = { name: 'Hexis', email: 'hexis@example.com' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();

describe('the repository Hexis keeps for a space', () => {
  let root: string;
  let dir: string;
  const runner = new NodeGitRunner();

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-managed-space-'));
    dir = path.join(root, 'managed-repositories', 'handbook', 'knowledge-base.git');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('starts with one empty commit on its default branch: who owns the space is a rule, not a file', async () => {
    await ensureManagedSpaceRepository(runner, dir, 'main', AUTHOR);
    expect(git(dir, 'rev-parse', '--is-bare-repository')).toBe('true');
    expect(git(dir, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(git(dir, 'rev-list', '--count', 'main')).toBe('1');
    expect(git(dir, 'ls-tree', '--name-only', 'main')).toBe('');
    expect(git(dir, 'log', '-1', '--format=%an <%ae>', 'main')).toBe('Hexis <hexis@example.com>');
  });

  it('leaves a repository that is there exactly as it is', async () => {
    await ensureManagedSpaceRepository(runner, dir, 'main', AUTHOR);
    const first = git(dir, 'rev-parse', 'main');
    await ensureManagedSpaceRepository(runner, dir, 'main', { name: 'Someone else', email: 'else@example.com' });
    expect(git(dir, 'rev-parse', 'main')).toBe(first);
  });

  it('gives a repository left without its branch the first commit', async () => {
    await fs.mkdir(path.dirname(dir), { recursive: true });
    git(root, 'init', '-q', '--bare', '--initial-branch=main', dir);
    await ensureManagedSpaceRepository(runner, dir, 'main', AUTHOR);
    expect(git(dir, 'rev-list', '--count', 'main')).toBe('1');
  });
});

import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAccessFile } from '../../access-model/index.js';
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

  it('starts with one commit on its default branch, whose access.md makes the creator the owner', async () => {
    await ensureManagedSpaceRepository(runner, dir, 'main', 'Ali@Bevel.Software', AUTHOR);
    expect(git(dir, 'rev-parse', '--is-bare-repository')).toBe('true');
    expect(git(dir, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(git(dir, 'rev-list', '--count', 'main')).toBe('1');
    expect(git(dir, 'ls-tree', '--name-only', 'main')).toBe('access.md');
    expect(git(dir, 'log', '-1', '--format=%an <%ae>', 'main')).toBe('Hexis <hexis@example.com>');
    const parsed = parseAccessFile(git(dir, 'show', 'main:access.md'), 'access.md');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.entries.owner).toMatchObject([{ kind: 'user', email: 'ali@bevel.software' }]);
    expect(parsed.file.entries.read).toEqual([]);
  });

  it('leaves a repository that is there exactly as it is', async () => {
    await ensureManagedSpaceRepository(runner, dir, 'main', 'ali@bevel.software', AUTHOR);
    const first = git(dir, 'rev-parse', 'main');
    await ensureManagedSpaceRepository(runner, dir, 'main', 'someone-else@bevel.software', AUTHOR);
    expect(git(dir, 'rev-parse', 'main')).toBe(first);
  });

  it('starts empty when there is no creator to name, or one that cannot be written safely', async () => {
    await ensureManagedSpaceRepository(runner, dir, 'main', null, AUTHOR);
    expect(git(dir, 'ls-tree', '--name-only', 'main')).toBe('');
    const other = path.join(root, 'managed-repositories', 'other', 'knowledge-base.git');
    await ensureManagedSpaceRepository(runner, other, 'main', 'a@b.c>\n  - everyone', AUTHOR);
    expect(git(other, 'ls-tree', '--name-only', 'main')).toBe('');
  });

  it('gives a repository left without its branch the first commit', async () => {
    await fs.mkdir(path.dirname(dir), { recursive: true });
    git(root, 'init', '-q', '--bare', '--initial-branch=main', dir);
    await ensureManagedSpaceRepository(runner, dir, 'main', 'ali@bevel.software', AUTHOR);
    expect(git(dir, 'rev-list', '--count', 'main')).toBe('1');
  });
});

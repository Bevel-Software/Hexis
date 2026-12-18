import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { EveryRepositoryBranchSync, StoreBranchSync } from '../store-branch-sync.js';

/**
 * A sync over several repositories: each branch is synced where its
 * reference says, `'all'` reaches every repository, and one repository that
 * cannot be read answers for its own branches only.
 */
describe('EveryRepositoryBranchSync', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'every-repository-sync-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** A repository whose one branch `main` moves at each fetch; `broken`: git cannot read it. */
  function repository(repositoryKey: string, broken = false) {
    let commit = 0;
    const fetch = vi.fn(async () => {
      commit += 1;
      return true;
    });
    const runner = {
      run: async () => {
        if (broken) throw new Error('not a git repository');
        return { stdout: `c${commit} refs/remotes/origin/main\n`, stderr: '' };
      },
    } as unknown as IGitRunner;
    return { repositoryKey, fetch, sync: new StoreBranchSync({ runner, repoDir: dir, repositoryKey, fetch, mirror: null }) };
  }

  it('syncs a named branch in its own repository, and asks no other', async () => {
    const [docs, ops] = [repository('docs'), repository('ops')];
    const sync = new EveryRepositoryBranchSync(() => [docs, ops]);
    expect(await sync.sync(['~ops~main'])).toEqual([{ branch: '~ops~main', outcome: 'updated', from: 'c0', to: 'c1' }]);
    expect(docs.fetch).not.toHaveBeenCalled();
  });

  it('syncs every repository for "all"', async () => {
    const [docs, ops] = [repository('docs'), repository('ops')];
    await new EveryRepositoryBranchSync(() => [docs, ops]).sync('all');
    expect(docs.fetch).toHaveBeenCalledTimes(1);
    expect(ops.fetch).toHaveBeenCalledTimes(1);
  });

  it('a repository that cannot be read answers for its own branch and stops no other', async () => {
    const [docs, ops] = [repository('docs', true), repository('ops')];
    const outcomes = await new EveryRepositoryBranchSync(() => [docs, ops]).sync(['~docs~main', '~ops~main']);
    expect(outcomes).toEqual([
      { branch: '~docs~main', outcome: 'error', error: expect.any(String) as string },
      { branch: '~ops~main', outcome: 'updated', from: 'c0', to: 'c1' },
    ]);
  });
});

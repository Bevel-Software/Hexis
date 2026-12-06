import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { WorkspaceIdMutex, checkoutUnderRoot, leftoverIndexLockRemover } from '../../../kb-fs/index.js';
import { GitService } from '../git.service.js';
import { NodeGitRunner } from '../node-git-runner.js';
import { gitOut, runGit, stubVersionControlHooks, stubWorkspaceService } from './git-test-helpers.js';

/**
 * A git index lock left by a dead process no longer blocks writes to a branch.
 *
 * The checkout's lock is granted, its holder removes the `index.lock` a dead
 * git left in that checkout's git directory, and the write goes on. Driven
 * through the service's public writes, with the lock and the remover wired
 * as the composition root wires them, against real git.
 */

const KB = 'knowledge-base';
const USER = { id: 'u-alice', name: 'Alice', email: 'alice@bevel.software' };

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-leftover-index-lock-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A full clone at `<root>/<id>/knowledge-base`, one commit in. */
async function cloneCheckout(id: string): Promise<{ workspaceDir: string; repo: string }> {
  const workspaceDir = path.join(root, id);
  const repo = path.join(workspaceDir, KB);
  await fs.mkdir(repo, { recursive: true });
  await runGit(repo, ['init', '-q', '-b', 'main']);
  await runGit(repo, ['config', 'user.email', 'test@bevel.local']);
  await runGit(repo, ['config', 'user.name', 'Test Runner']);
  await fs.writeFile(path.join(repo, 'Seed.md'), 'seed\n');
  await runGit(repo, ['add', 'Seed.md']);
  await runGit(repo, ['commit', '-q', '-m', 'seed']);
  return { workspaceDir, repo };
}

/** Where git itself says this checkout's index lock is: resolved by git, not by the code under test. */
async function indexLockOf(checkout: string): Promise<string> {
  return path.resolve(checkout, await gitOut(checkout, ['rev-parse', '--git-path', 'index.lock']));
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}

function wired(
  dirs: Record<string, string>,
  whileNoOtherProcess?: (remove: () => Promise<void>) => Promise<boolean>,
) {
  const log = { info: vi.fn(), warn: vi.fn() };
  const mutex = new WorkspaceIdMutex(
    undefined,
    leftoverIndexLockRemover({ checkoutOf: checkoutUnderRoot(root, KB), log, ...(whileNoOtherProcess ? { whileNoOtherProcess } : {}) }),
  );
  const svc = new GitService(stubWorkspaceService(dirs), stubVersionControlHooks(), testKbContext({ kbDirName: KB }), mutex);
  return { svc, mutex, log };
}

describe('a leftover index.lock', () => {
  it('a batch write succeeds, the lock file is gone, and one line names the checkout', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(lock, '');
    const { svc, log } = wired({ main: workspaceDir });

    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    await fs.writeFile(path.join(repo, 'B.md'), 'b\n');
    const change = await svc.commitChanges('main', USER, 'Two files', [`${KB}/A.md`, `${KB}/B.md`]);

    expect(change?.sha).toBeTruthy();
    expect(await gitOut(repo, ['show', '--name-only', '--pretty=format:', 'HEAD'])).toBe('A.md\nB.md');
    expect(await exists(lock)).toBe(false);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[0]![1]).toEqual({ checkout: 'main' });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("a queued single-file write to a draft's worktree is committed (the lock under the repository's worktrees/<name>)", async () => {
    const { repo: mainRepo } = await cloneCheckout('main');
    const id = 'alice%2Fdraft';
    const workspaceDir = path.join(root, id);
    const checkout = path.join(workspaceDir, KB);
    await fs.mkdir(workspaceDir, { recursive: true });
    await runGit(mainRepo, ['worktree', 'add', '-q', '-b', 'alice/draft', checkout]);
    const lock = await indexLockOf(checkout);
    expect(lock.startsWith(path.join(mainRepo, '.git', 'worktrees') + path.sep)).toBe(true);
    await fs.writeFile(lock, '');
    const { svc, log } = wired({ [id]: workspaceDir, 'alice/draft': workspaceDir });

    await fs.writeFile(path.join(checkout, 'Page.md'), 'page\n');
    // What the commit worker calls for a queued save; the route's decoded spelling names the same checkout.
    const change = await svc.commitFile('alice/draft', USER, `${KB}/Page.md`);

    expect(change?.sha).toBeTruthy();
    expect(await gitOut(checkout, ['log', '-1', '--name-only', '--pretty=format:'])).toBe('Page.md');
    expect(await exists(lock)).toBe(false);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[0]![1]).toEqual({ checkout: id });
  });

  it('the first write after a git killed while its commit editor holds the index lock succeeds', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(path.join(repo, 'Seed.md'), 'seed, edited\n');
    // `git commit -a` holds the index lock while its editor runs: kill it there, as a stopped container would.
    // (The `#` makes the editor ignore the file name git appends to it.)
    const killed = spawn('git', ['commit', '-a'], {
      cwd: repo,
      env: { ...process.env, GIT_EDITOR: 'sleep 30 #', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.com' },
      detached: true,
      stdio: 'ignore',
    });
    const exited = new Promise((resolve) => killed.on('exit', resolve));
    try {
      for (let i = 0; i < 200 && !(await exists(lock)); i++) await new Promise((r) => setTimeout(r, 25));
      expect(await exists(lock)).toBe(true);
    } finally {
      // Also when the wait above fails: never leave git and its editor running past the test.
      process.kill(-killed.pid!, 'SIGKILL');
      await exited;
    }
    expect(await exists(lock)).toBe(true);

    const { svc } = wired({ main: workspaceDir });
    await fs.writeFile(path.join(repo, 'After.md'), 'after\n');
    const change = await svc.commitChanges('main', USER, 'After the restart', [`${KB}/After.md`]);

    expect(change?.sha).toBeTruthy();
    expect(await exists(lock)).toBe(false);
  });

  it('is never removed while the git command holding it runs: the second write waits, and the first completes', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    const { svc, mutex, log } = wired({ main: workspaceDir });

    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // A git command of the platform's, under the checkout's lock, holding the index lock.
    const first = mutex.run('main', async () => {
      await fs.writeFile(lock, '');
      held();
      await released;
      expect(await exists(lock)).toBe(true);
      await fs.unlink(lock); // what git does when it finishes
      return 'first done';
    });
    await holding;

    await fs.writeFile(path.join(repo, 'Second.md'), 'second\n');
    let secondDone = false;
    const second = svc.commitChanges('main', USER, 'Second', [`${KB}/Second.md`]).then((c) => {
      secondDone = true;
      return c;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(secondDone).toBe(false);
    expect(await exists(lock)).toBe(true);

    release();
    expect(await first).toBe('first done');
    expect((await second)?.sha).toBeTruthy();
    // The lock was its holder's, so nothing was removed and nothing said so.
    expect(log.info).not.toHaveBeenCalled();
  });

  it('with no lock file, nothing is removed or logged and the write is as before', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const { svc, log } = wired({ main: workspaceDir });
    await fs.writeFile(path.join(repo, 'Plain.md'), 'plain\n');

    const change = await svc.commitChanges('main', USER, 'Plain', [`${KB}/Plain.md`]);

    expect(change?.sha).toBeTruthy();
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('is left alone in a worktree git is still making (marked `locked`), and the write fails as before, retryable', async () => {
    const { repo: mainRepo } = await cloneCheckout('main');
    const id = 'making';
    const workspaceDir = path.join(root, id);
    const checkout = path.join(workspaceDir, KB);
    await fs.mkdir(workspaceDir, { recursive: true });
    await runGit(mainRepo, ['worktree', 'add', '-q', '-b', 'making', checkout]);
    const lock = await indexLockOf(checkout);
    // What `git worktree add` holds while it writes the new checkout.
    await fs.writeFile(path.join(path.dirname(lock), 'locked'), 'initializing');
    await fs.writeFile(lock, '');
    const { svc, log } = wired({ [id]: workspaceDir });

    await fs.writeFile(path.join(checkout, 'Page.md'), 'page\n');
    const err = await svc.commitFile(id, USER, `${KB}/Page.md`).then(() => null, (e: unknown) => e as Error);

    expect(await exists(lock)).toBe(true);
    expect(log.info).not.toHaveBeenCalled();
    expect(err?.message).toMatch(/may be tried again/);
    expect(err?.message).not.toContain(root);
  });

  it('is removed in a finished worktree someone locked with `git worktree lock`: that marker says nothing about the index', async () => {
    const { repo: mainRepo } = await cloneCheckout('main');
    const id = 'kept';
    const workspaceDir = path.join(root, id);
    const checkout = path.join(workspaceDir, KB);
    await fs.mkdir(workspaceDir, { recursive: true });
    await runGit(mainRepo, ['worktree', 'add', '-q', '-b', 'kept', checkout]);
    await runGit(mainRepo, ['worktree', 'lock', checkout]);
    const lock = await indexLockOf(checkout);
    await fs.writeFile(lock, '');
    const { svc, log } = wired({ [id]: workspaceDir });

    await fs.writeFile(path.join(checkout, 'Page.md'), 'page\n');
    const change = await svc.commitFile(id, USER, `${KB}/Page.md`);

    expect(change?.sha).toBeTruthy();
    expect(await exists(lock)).toBe(false);
    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it('one that cannot be removed is reported in the log and left for git, whose refusal reaches the caller cleaned', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.mkdir(lock); // unlink refuses a folder
    const { svc, log } = wired({ main: workspaceDir });

    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    const err = await svc.commitChanges('main', USER, 'A', [`${KB}/A.md`]).then(() => null, (e: unknown) => e as Error);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![1]).toMatchObject({ checkout: 'main' });
    expect(log.info).not.toHaveBeenCalled();
    expect(err?.message).toMatch(/may be tried again/);
    expect(err?.message).not.toContain(root);
    expect(err?.message).not.toMatch(/remove the file/i);
  });

  // A lock kept inside one process says nothing about the outgoing process of a redeploy, whose git may be
  // writing that index now: the deployment then removes the file only while it is the one process running.
  it('is left in place while another server process may be running, and git\'s refusal reaches the caller cleaned', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(lock, 'the other process is writing this');
    const asked = vi.fn<(remove: () => Promise<void>) => Promise<boolean>>(async () => false);
    const { svc, log } = wired({ main: workspaceDir }, asked);

    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    const err = await svc.commitChanges('main', USER, 'A', [`${KB}/A.md`]).then(() => null, (e: unknown) => e as Error);

    expect(asked).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(lock, 'utf8')).toBe('the other process is writing this');
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![1]).toEqual({ checkout: 'main' });
    expect(err?.message).toMatch(/may be tried again/);
    expect(err?.message).not.toContain(root);
  });

  it('is removed inside the proof that this is the only server process, and nowhere else', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(lock, '');
    const seen: boolean[] = [];
    const alone = async (remove: () => Promise<void>): Promise<boolean> => {
      seen.push(await exists(lock));
      await remove();
      seen.push(await exists(lock));
      return true;
    };
    const { svc, log } = wired({ main: workspaceDir }, alone);

    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    const change = await svc.commitChanges('main', USER, 'A', [`${KB}/A.md`]);

    expect(change?.sha).toBeTruthy();
    // There when the proof was given, gone when it ended: the removal is the work done under it.
    expect(seen).toEqual([true, false]);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('nobody is asked who else is running when there is no index.lock: the usual write costs nothing more', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const asked = vi.fn<(remove: () => Promise<void>) => Promise<boolean>>(async () => false);
    const { svc, log } = wired({ main: workspaceDir }, asked);

    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    const change = await svc.commitChanges('main', USER, 'A', [`${KB}/A.md`]);

    expect(change?.sha).toBeTruthy();
    expect(asked).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a lock key that names no folder directly under the workspaces root touches nothing', async () => {
    const outside = path.join(root, KB);
    await fs.mkdir(outside, { recursive: true });
    await runGit(outside, ['init', '-q']);
    const lock = await indexLockOf(outside);
    await fs.writeFile(lock, '');
    const log = { info: vi.fn(), warn: vi.fn() };
    const remove = leftoverIndexLockRemover({ checkoutOf: checkoutUnderRoot(path.join(root, 'workspaces'), KB), log });

    for (const key of ['..', '.', '', 'a/..', '../x']) await remove(key);

    expect(await exists(lock)).toBe(true);
    expect(log.info).not.toHaveBeenCalled();
  });
});

describe('when git still finds a lock file', () => {
  it("the caller's error names no server path and gives no advice to remove a file; it says to try again", async () => {
    const { repo } = await cloneCheckout('main');
    await fs.writeFile(await indexLockOf(repo), '');
    await fs.writeFile(path.join(repo, 'X.md'), 'x\n');

    const err = await new NodeGitRunner().run(repo, ['add', '--', 'X.md']).then(
      () => null,
      (e: unknown) => e as Error & { stderr?: string },
    );

    expect(err).not.toBeNull();
    for (const text of [err!.message, err!.stderr ?? '']) {
      expect(text).not.toContain(root);
      expect(text).not.toContain('index.lock');
      expect(text).not.toMatch(/remove the file/i);
      expect(text).toMatch(/may be tried again/);
    }
  });

  it('a lock file other than the index lock is not called retryable: nobody removes it, so git says what it is', async () => {
    const { repo } = await cloneCheckout('main');
    await fs.writeFile(path.resolve(repo, await gitOut(repo, ['rev-parse', '--git-path', 'refs/heads/main.lock'])), '');

    const err = await new NodeGitRunner().run(repo, ['commit', '-q', '--allow-empty', '-m', 'x']).then(
      () => null,
      (e: unknown) => e as Error,
    );

    expect(err?.message).toMatch(/main\.lock': File exists/);
    expect(err?.message).not.toMatch(/may be tried again/);
  });

  it("a read takes no index lock of its own (GIT_OPTIONAL_LOCKS=0 on every command)", async () => {
    const { repo } = await cloneCheckout('main');
    const { stdout } = await new NodeGitRunner().run(repo, ['-c', 'alias.optional-locks=!printenv GIT_OPTIONAL_LOCKS', 'optional-locks']);
    expect(stdout.trim()).toBe('0');
  });
});

describe('one place clears it', () => {
  it('the remover is wired only into the checkout lock, in the composition root', async () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const callers: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') await walk(p);
        } else if (entry.name.endsWith('.ts')) {
          // A call, not the definition.
          const text = (await fs.readFile(p, 'utf8')).replace(/function leftoverIndexLockRemover\(/g, '');
          if (/leftoverIndexLockRemover\(/.test(text)) callers.push(path.relative(src, p).split(path.sep).join('/'));
        }
      }
    };
    await walk(src);
    expect(callers).toEqual(['core/create-core-services.ts']);
    // And there it is the checkout lock's hook, the one place every checkout's holder passes.
    const composition = await fs.readFile(path.join(src, 'core/create-core-services.ts'), 'utf8');
    expect(composition.match(/leftoverIndexLockRemover\(/g)).toHaveLength(1);
    expect(composition).toMatch(/const clearLeftoverIndexLock = leftoverIndexLockRemover\(/);
    expect(composition).toMatch(/: clearLeftoverIndexLock,\s*\);/);
    // Where the lock is one process's own, the removal is tied to the proof that no other process runs,
    // every holder is shown present first, and the presence outlasts the last holder.
    expect(composition).toMatch(/state\.backend === 'memory' \? new ProcessPresence\(/);
    expect(composition).toMatch(/whileNoOtherProcess: \(remove\) => serverPresence\.whileAlone\(remove,/);
    expect(composition).toMatch(/await serverPresence\.ensure\(\);\s*await clearLeftoverIndexLock\(key\);/);
    expect(composition).toMatch(/await workspaceMutex\.idle\(\);\s*await serverPresence\.stop\(\);/);
  });
});

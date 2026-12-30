import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { toolHandlerFactory } from '../../../../__tests__/tool-handler.js';
import { WorkspaceIdMutex, checkoutUnderRoot, leftoverIndexLockRemover } from '../../../kb-fs/index.js';
import { hasHttpStatus, type ToolContext } from '../../../tool-helpers/index.js';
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
 *
 * "Another process" below is a git command started by a runner under a lock
 * this suite's lock does not see: a second server process with its own
 * in-memory lock, or one whose database session (and with it a shared lock)
 * is gone. Nothing but the checkout's flock is shared between them, which is
 * the worst case the removal must be safe in.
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

function wired(dirs: Record<string, string>) {
  const log = { info: vi.fn(), warn: vi.fn() };
  const mutex = new WorkspaceIdMutex(undefined, leftoverIndexLockRemover({ checkoutOf: checkoutUnderRoot(root, KB), log }));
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

  it("is never removed while another process's git command holds it: the second write waits for it, and both land", async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(path.join(repo, 'Seed.md'), 'seed, edited\n');
    // The other process's write: `commit -a` holds the index lock while its editor runs.
    const other = new NodeGitRunner().run(repo, ['commit', '-a', '-q', '-e', '-m', 'Other process'], { env: { GIT_EDITOR: 'sleep 2 #' } });
    await until(() => exists(lock));
    const { svc, log } = wired({ main: workspaceDir });

    await fs.writeFile(path.join(repo, 'Second.md'), 'second\n');
    const second = await svc.commitChanges('main', USER, 'Second', [`${KB}/Second.md`]);

    await other;
    expect(second?.sha).toBeTruthy();
    expect(await gitOut(repo, ['log', '-2', '--format=%s'])).toBe('Second\nOther process');
    // The lock was a running command's, so nothing was removed and nothing said so.
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  // The server process that started the git command is gone (killed, or its bounded shutdown ended and the
  // container moved on), and its git is not: the lock lasts as long as the git command, not as its starter.
  it('is never removed while a git command outlives the process that started it, however long it runs', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(path.join(repo, 'Seed.md'), 'seed, edited\n');
    const marker = `outlives-${path.basename(root)}`;
    const script = path.join(root, 'other-process.mjs');
    await fs.writeFile(
      script,
      `const { NodeGitRunner } = await import(${JSON.stringify(pathToFileURL(RUNNER_SOURCE).href)});\n` +
        `await new NodeGitRunner().run(process.argv[2], ['commit', '-a', '-q', '-e', '-m', 'Other process'], ` +
        `{ env: { GIT_EDITOR: ${JSON.stringify(`sleep 8 # ${marker}`)} } });\n`,
    );
    const starter = spawn(process.execPath, ['--import', 'tsx', script, repo], { cwd: PACKAGE_DIR, stdio: 'ignore' });
    const starterGone = new Promise((resolve) => starter.on('exit', resolve));
    try {
      await until(() => exists(lock), 15_000);
      starter.kill('SIGKILL');
      await starterGone;
      const { svc, log } = wired({ main: workspaceDir });

      await fs.writeFile(path.join(repo, 'Second.md'), 'second\n');
      const err = await svc.commitChanges('main', USER, 'Second', [`${KB}/Second.md`]).then(() => null, (e: unknown) => e as Error);

      // Past the removal's wait: the file stays, and git's refusal reaches the caller cleaned.
      expect(await exists(lock)).toBe(true);
      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn.mock.calls[0]![1]).toEqual({ checkout: 'main' });
      expect(err?.message).toMatch(/may be tried again/);
      expect(err?.message).not.toContain(root);
      // And the other process's commit, never disturbed, lands when its editor is done.
      await until(async () => !(await exists(lock)), 15_000);
      expect(await gitOut(repo, ['log', '-1', '--format=%s'])).toBe('Other process');
    } finally {
      starter.kill('SIGKILL');
      spawnSync('pkill', ['-KILL', '-f', marker]);
    }
  }, 30_000);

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

  it('on a host without flock: git runs as before, and a leftover is left for git to report', async () => {
    const { repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(lock, '');
    // A PATH with git on it and nothing else, read by fresh copies of the modules.
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    await fs.symlink(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
    vi.stubEnv('PATH', bin);
    vi.resetModules();
    try {
      const kbFs = await import('../../../kb-fs/index.js');
      const { NodeGitRunner: FreshRunner } = await import('../node-git-runner.js');
      const log = { info: vi.fn(), warn: vi.fn() };

      await kbFs.leftoverIndexLockRemover({ checkoutOf: kbFs.checkoutUnderRoot(root, KB), log })('main');
      expect(await exists(lock)).toBe(true);
      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(await kbFs.sharedCheckoutFlock(repo)).toBeNull();

      await fs.unlink(lock);
      expect((await new FreshRunner().run(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()).toBe('main');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('a removal that outlives its deadline is ended whole: nothing it started keeps the checkout locked', async () => {
    const { repo } = await cloneCheckout('main');
    const lock = await indexLockOf(repo);
    await fs.writeFile(lock, '');
    // An `rm` that never ends, and starts a child of its own: the removal holds the checkout's flock
    // exclusively while it runs, and so would anything it leaves behind.
    const bin = path.join(root, 'bin');
    const started = path.join(root, 'rm-started');
    const which = (cmd: string) => execFileSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).trim();
    const flock = which('flock');
    const sleepFor = '61.7071';
    const hostPath = process.env.PATH;
    await fs.mkdir(bin);
    await fs.symlink(flock, path.join(bin, 'flock'));
    await fs.writeFile(path.join(bin, 'rm'), `#!${which('sh')}\n: > '${started}'\n${which('sleep')} ${sleepFor}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', bin);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const log = { info: vi.fn(), warn: vi.fn() };
      const removal = leftoverIndexLockRemover({ checkoutOf: checkoutUnderRoot(root, KB), log })('main');
      const since = Date.now();
      while (!(await exists(started))) {
        if (Date.now() - since > 10_000) throw new Error('the removal never ran rm');
        await new Promise((resolve) => setImmediate(resolve));
      }

      vi.advanceTimersByTime(60_000);
      await removal;

      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(await exists(lock)).toBe(true);
      // Free at once: a git command started now would not wait.
      const probe = spawnSync(flock, ['-x', '-n', `${path.dirname(lock)}${path.sep}.`, 'true'], {
        env: { ...process.env, PATH: hostPath },
      });
      expect(probe.status).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      spawnSync('pkill', ['-KILL', '-f', path.join(bin, 'rm')]);
      spawnSync('pkill', ['-KILL', '-f', `sleep ${sleepFor}`]);
    }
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
    expect(hasHttpStatus(err)).toBe(false);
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

  // It is a failure of ours with words of its own, not a refusal: it carries no status, so whoever catches it on
  // the way does not read one, and it is a 500 with the cleaned words in place of the surface's fixed sentence.
  it('an agent whose write meets it is answered 500 with the cleaned words', async () => {
    const { workspaceDir, repo } = await cloneCheckout('main');
    await fs.mkdir(await indexLockOf(repo)); // a file that stays: unlink refuses a folder
    const { svc } = wired({ main: workspaceDir });
    await fs.writeFile(path.join(repo, 'A.md'), 'a\n');
    const resolve = async (_auth: unknown, signal: AbortSignal): Promise<ToolContext> =>
      ({ user: { id: USER.id, email: USER.email, name: USER.name }, scope: 'write', source: 'external', abortSignal: signal }) as unknown as ToolContext;
    const app = express();
    app.use(express.json());
    app.post(
      '/api/agent/tools/save_two_files',
      (req, _res, next) => {
        req.toolAuth = { source: 'external', userId: USER.id, scope: 'write' };
        next();
      },
      toolHandlerFactory(resolve)(async () => svc.commitChanges('main', USER, 'A', [`${KB}/A.md`])),
    );
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/agent/tools/save_two_files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const body = (await res.json()) as { error: string };

      expect(res.status).toBe(500);
      expect(body.error).toMatch(/may be tried again/);
      expect(body.error).not.toContain(root);
      expect(body.error).not.toMatch(/index\.lock|remove the file/i);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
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
    expect(composition).toMatch(/new WorkspaceIdMutex\(\s*state\.locks,\s*leftoverIndexLockRemover\(/);
  });
});

describe('the checkout flock', () => {
  // The removal is safe only if every git command that can be writing a checkout's index holds its flock: so
  // git is started in one place, the runner, which takes it. The others named here run nowhere near a
  // checkout's index.
  it('git is spawned only by the runner, apart from commands that write no checkout index', async () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const spawners: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') await walk(p);
        } else if (entry.name.endsWith('.ts')) {
          // The code, not what its comments say about other code.
          const text = (await fs.readFile(p, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
          if (/\b(?:spawn|spawnSync|execFile|execFileSync|execFileAsync|exec|execSync)\(\s*['"`]git['"`]/.test(text)) {
            spawners.push(path.relative(src, p).split(path.sep).join('/'));
          }
        }
      }
    };
    await walk(src);
    expect(spawners.sort()).toEqual([
      'modules/marketplace/git-http.routes.ts', // `git http-backend`, serving the marketplace repository
      'modules/marketplace/marketplace-repo.service.ts', // `git archive` of the marketplace repository
      'modules/version-control/git/git-version.ts', // `git --version`
      'modules/version-control/version-control.service.ts', // `git diff` of two commits: reads no index
    ]);
    // And the runner starts every command through the checkout's flock where there is one.
    const runner = await fs.readFile(path.join(src, 'modules/version-control/git/node-git-runner.ts'), 'utf8');
    expect(runner).toMatch(/const under = await sharedCheckoutFlock\(cwd\);/);
    expect(runner).toMatch(/\[\.\.\.under, 'git', \.\.\.args\]/);
  });

  it('a git command the runner starts in a checkout holds its flock: no exclusive hold is granted until it ends', async () => {
    const { repo } = await cloneCheckout('main');
    const gitDir = path.resolve(repo, await gitOut(repo, ['rev-parse', '--git-dir']));
    const running = new NodeGitRunner().run(repo, ['-c', 'alias.hold=!sleep 1', 'hold']);
    await new Promise((r) => setTimeout(r, 300));
    const busy = spawnSync('flock', ['-x', '-n', `${gitDir}${path.sep}.`, 'true']);
    await running;
    const free = spawnSync('flock', ['-x', '-n', `${gitDir}${path.sep}.`, 'true']);

    expect(busy.status).toBe(1);
    expect(free.status).toBe(0);
  });
});

const RUNNER_SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node-git-runner.ts');
const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

/** Wait until `check` answers true, failing after `ms`. */
async function until(check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 25));
  }
}

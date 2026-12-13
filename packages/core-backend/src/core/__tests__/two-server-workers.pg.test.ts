import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createCoreServices,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  stopCore,
  type CoreServices,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl } from '../../__tests__/pg-scratch.js';
import { eq } from 'drizzle-orm';
import { changeRequests } from '../../modules/database/index.js';
import { LOCKS } from '../../contracts/locks.js';

/**
 * TWO SERVER-WORKERS, AS TWO WHOLE GRAPHS ON ONE REAL POSTGRES.
 *
 * Every other suite hands a service its state by hand. This one builds the
 * graph the way a server-worker does, twice, on one database and one
 * workspaces folder, and asks whether the two AGREE: the wiring is what is
 * under test. A service that was handed nothing (and so kept its locks or its
 * records to itself) passes its own suite and fails here.
 *
 * The real processes, the supervisor and the HTTP surface are the other
 * suite's: `apps/server/src/__tests__/server-workers.pg.test.ts`.
 */

const waitFor = async (what: () => boolean, ms: number, why: string): Promise<void> => {
  const startedAt = Date.now();
  while (!what()) {
    if (Date.now() - startedAt > ms) throw new Error(`${why} (waited ${ms}ms)`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

describe.skipIf(!PG_ADMIN_URL)('two server-workers, as two whole graphs on one real Postgres', () => {
  let root = '';
  let a: CoreServices;
  let b: CoreServices;
  /** Graphs a test stopped itself: stopping one twice would end its pool twice. */
  const stopped = new Set<CoreServices>();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hexis-two-workers-'));
    const repository = join(root, 'remote');
    await mkdir(join(repository, 'KnowledgeBase'), { recursive: true });
    await writeFile(join(repository, 'KnowledgeBase', 'Note.md'), '# Note\n');
    const git = (args: string[]) => promisify(execFile)('git', args, { cwd: repository });
    await git(['init', '-q', '-b', 'main']);
    await git(['add', '.']);
    await git(['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Seed']);

    const databaseUrl = await scratchDatabaseUrl('hexis_two_workers');
    // The same database under a second spelling of its address: one more
    // parameter, added as a parameter, whatever the address already carries
    // (a server that wants TLS has some).
    const second = new URL(databaseUrl);
    second.searchParams.set('client_encoding', 'UTF8');
    const secondAddress = second.toString();
    const secretsEncKey = randomBytes(32).toString('base64');
    const config = (slot: string): TenantConfig => ({
      // A pool of its own for each, as two processes have. A pool is kept per
      // address, so the second worker's differs in a parameter that changes
      // nothing (the encoding it would have anyway), and stopping one worker
      // does not end the other's connections. Not the application name: each
      // kind of connection names itself, and a test below finds the state
      // connections by theirs.
      port: 0, databaseUrl: slot === '1' ? databaseUrl : secondAddress, dbSchema: 'public', nodeEnv: 'test',
      tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
      uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
      workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
      agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
      jwtSecret: 'two-workers-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
      oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
      kbRepoUrl: repository, kbDirName: 'knowledge-base', gitUsername: '', gitToken: '',
      kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
      updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
      secretsEncKey, internalTokenSecret: 'two-workers-internal-secret',
      embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
      publicBackendUrl: 'http://127.0.0.1:1', publicFrontendUrl: 'http://127.0.0.1:1', configuredPublicFrontendUrl: 'http://127.0.0.1:1',
      settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' },
      // What makes these two workers of one deployment and not two deployments.
      stateBackend: 'postgres',
      workerSlot: slot,
      bootId: 'one-start',
    });

    a = await createCoreServices(config('1'), { mirrorSharedBindings: false });
    b = await createCoreServices(config('2'), { mirrorSharedBindings: false });
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await Promise.allSettled([a, b].filter((core) => core && !stopped.has(core)).map((core) => stopCore(core)));
    await dropScratchDatabases();
    if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }, PG_TEST_TIMEOUT);

  it('both share their state through Postgres', () => {
    expect([a.state.backend, b.state.backend]).toEqual(['postgres', 'postgres']);
  });

  it('exactly one of them drains the commit queue', async () => {
    await waitFor(() => a.commitWorker.held || b.commitWorker.held, 15_000, 'nobody took the commit-worker lease');
    expect([a.commitWorker.held, b.commitWorker.held].filter(Boolean)).toHaveLength(1);
    // And the jobs declared `once` follow the same lease.
    expect([a.state.lease.held, b.state.lease.held].filter(Boolean)).toHaveLength(1);
  });

  it('a lock held through one is waited for by the other', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = a.state.locks.run(LOCKS.checkout, ['some-checkout'], async () => {
      order.push('a holds');
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push('a done');
    });
    await waitFor(() => order.includes('a holds'), 5000, 'the first holder never ran');
    const second = b.state.locks.run(LOCKS.checkout, ['some-checkout'], async () => {
      order.push('b holds');
    });
    // Another key is not held up meanwhile.
    await b.state.locks.run(LOCKS.checkout, ['another-checkout'], async () => {
      order.push('b holds another');
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(order).toEqual(['a holds', 'b holds another']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['a holds', 'b holds another', 'a done', 'b holds']);
  });

  it('a change announced through one is heard by the other, by the listeners that are for every worker', async () => {
    const heard: string[] = [];
    const offEvery = b.fileChangeNotifier.onFilesChanged((change) => void heard.push(`every:${change.paths[0]}`), 'every-worker');
    const offOrigin = b.fileChangeNotifier.onFilesChanged((change) => void heard.push(`origin:${change.paths[0]}`), 'origin-worker');
    try {
      a.fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: 'feature/x',
        paths: ['knowledge-base/KnowledgeBase/Note.md'],
        byUser: { id: 'u1', email: 'admin@example.com', name: 'Admin' } as never,
      });
      await waitFor(() => heard.length > 0, 5000, 'the other worker never heard the change');
      await new Promise((resolve) => setTimeout(resolve, 150));
      // The work that must happen once per change happened where it was made.
      expect(heard).toEqual(['every:knowledge-base/KnowledgeBase/Note.md']);
    } finally {
      offEvery();
      offOrigin();
    }
  });

  /**
   * Each of these keeps a copy for speed, and each was handed the signal by
   * the wiring. One left without it would keep serving its copy on the other
   * worker until the copy's lifetime ran out, and pass every suite of its own.
   */
  const copies: Array<[string, (core: CoreServices) => { invalidateLocal: unknown }, (core: CoreServices) => void]> = [
    ['the skill catalog', (core) => core.skillService, (core) => core.skillService.invalidate()],
    ['the tool manuals', (core) => core.toolManualService, (core) => core.toolManualService.invalidate()],
    ['the plugin index', (core) => core.pluginIndexService, (core) => core.pluginIndexService.invalidate()],
    ['the plugin links', (core) => core.pluginLinkIndex, (core) => core.pluginLinkIndex.invalidate()],
  ];
  it.each(copies)('dropping %s through one drops the copy the other holds', async (_what, pick, drop) => {
    const there = pick(b) as unknown as { invalidateLocal: (...args: unknown[]) => void };
    const dropped = vi.spyOn(there, 'invalidateLocal');
    try {
      drop(a);
      await waitFor(() => dropped.mock.calls.length > 0, 5000, 'the other worker kept its copy');
    } finally {
      dropped.mockRestore();
    }
  });

  /**
   * Each worker keeps its own reading of the access rules. A rule changed
   * through one worker is said to the others, which read the rules again:
   * the other worker's verdict is the verdict of the rules as they are now.
   */
  it('an access rule changed through one changes the verdict the other gives', async () => {
    const reader = 'kind-reader@example.com';
    const mayRead = (core: CoreServices): Promise<boolean> => core.accessControl.canOnKind(reader, 'role', 'read');
    const grantRead = (): Promise<{ nodeIds: string[] }> =>
      a.accessRules.write({ userId: null }, (writer) =>
        writer.edit({
          target: { kind: 'role' },
          principal: { kind: 'person', email: reader },
          next: () => [{ verb: 'read', deny: false }],
          action: 'grant',
          verb: 'read',
        }),
      );

    // b answers, and keeps the rules it read.
    expect(await mayRead(b)).toBe(false);
    const { nodeIds } = await grantRead();
    expect(nodeIds).toHaveLength(1);
    // Nothing has told it: b still answers from what it kept.
    expect(await mayRead(b)).toBe(false);

    // What every writer of rules does once its rows are saved.
    a.accessControl.rulesChanged(nodeIds);
    expect(await mayRead(a)).toBe(true);
    const startedAt = Date.now();
    while (!(await mayRead(b))) {
      if (Date.now() - startedAt > 5000) throw new Error('the other worker kept the verdict of the old rules');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  });

  /**
   * Which way the deployment has its repository (kept by itself, a GitHub
   * App, an address and a token) is put in effect by the save that chooses
   * it, on the worker that served that save. A worker left on the way it
   * started with answers that setup is unfinished and, holding the commit
   * queue, pushes to the wrong address or to none.
   */
  it('the way of having the repository put in effect through one is in effect on the other', async () => {
    const inEffect = a.repositorySource.mode();
    expect(inEffect).not.toBeNull();
    // As a worker that started before the deployment was set up holds it.
    b.repositorySource.putInEffect(null);
    expect(b.repositorySource.mode()).toBeNull();
    await a.repositorySource.takeEffect();
    await waitFor(() => b.repositorySource.mode() === inEffect, 5000, 'the other worker kept the way it started with');
  });

  /**
   * The list of open change requests is kept for half a minute by the worker
   * that read it. What changes it on one worker (a request opened, one
   * closed) is said to the others, which read it again: asked of the other
   * worker, the list is the list as it is now, not as it was when that
   * worker last happened to read it.
   */
  it('the open change requests one worker lists follow what was changed through the other', async () => {
    const titles = async (core: CoreServices): Promise<string[]> =>
      (await core.pullRequestService.listOpenPrs()).map((request) => request.title);
    const until = async (want: string[], why: string): Promise<void> => {
      const startedAt = Date.now();
      for (;;) {
        const now = await titles(b);
        if (JSON.stringify(now) === JSON.stringify(want)) return;
        if (Date.now() - startedAt > 5000) throw new Error(`${why}: lists ${JSON.stringify(now)}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };

    // b reads the list, and keeps what it read.
    expect(await titles(b)).toEqual([]);
    const [row] = await a.db
      .insert(changeRequests)
      .values({
        sourceBranch: 'alice/draft',
        targetBranch: 'main',
        title: 'Opened through the other worker',
        authorEmail: 'alice@example.com',
        authorEmailBidx: 'alice@example.com',
        authorName: 'Alice',
      })
      .returning({ id: changeRequests.id, number: changeRequests.number });
    // Nothing has told it: b still answers from what it kept.
    expect(await titles(b)).toEqual([]);

    a.pullRequestService.invalidateListCache();
    await until(['Opened through the other worker'], 'the other worker kept the list it had');

    // And one request changing: closed, and said by its number.
    await a.db.update(changeRequests).set({ state: 'closed' }).where(eq(changeRequests.id, row!.id));
    expect(await titles(b)).toEqual(['Opened through the other worker']);
    a.pullRequestService.invalidateDetailCache(row!.number!);
    await until([], 'the other worker kept the closed request listed');
  });

  it('an upload address issued by one is accepted by the other, once', async () => {
    // A real account: a token is minted only for one that exists.
    const person = (await a.authService.getOrCreateByEmail('uploader@example.com'))!;
    const issued = await a.agentUploadStore.issue({ id: person.id });
    async function* bytes() {
      yield Buffer.from('hello from the other worker\n');
    }
    const received = await b.agentUploadStore.receive(issued.token, 'note.txt', bytes());
    expect(received.filename).toBe('note.txt');
    // The record of it is one record: the worker that issued knows it was used.
    await expect(a.agentUploadStore.receive(issued.token, 'again.txt', bytes())).rejects.toThrow();
    const claimed = await a.agentUploadStore.claim(issued.token, person.id);
    expect(claimed.filename).toBe('note.txt');
    // Applied through the other again: the claim one worker made is the claim both know.
    await b.agentUploadStore.consume(issued.token);
    await expect(a.agentUploadStore.claim(issued.token, person.id)).rejects.toThrow();
  });

  it('a download link issued by one is fetched through the other, once, and counted by both', async () => {
    // A real account: a request's slot is taken only for one that exists.
    const user = { id: (await b.authService.getOrCreateByEmail('downloader@example.com'))!.id };
    const artifact = { data: Buffer.from('bytes for the other worker\n'), contentType: 'text/plain', filename: 'note.txt' };
    const issued = await a.agentDownloadStore.withRequestSlot(user, (issue) => issue([artifact]));
    const token = decodeURIComponent(issued.downloadUrls[0]!.split('/').at(-1)!);
    // The request is one request: the worker that did not issue it counts it.
    expect(await b.agentDownloadStore.openRequestsOf(user.id)).toBe(1);
    const claimed = await b.agentDownloadStore.claim(token);
    expect(claimed).toMatchObject({ filename: 'note.txt', bytes: artifact.data.byteLength });
    // A link answers once, whichever worker is asked the second time.
    await expect(a.agentDownloadStore.claim(token)).rejects.toThrow();
    await a.agentDownloadStore.finish(token);
    expect(await b.agentDownloadStore.openRequestsOf(user.id)).toBe(0);
  });

  it('a record one worker leaves in a shared store is read, changed and removed through the other', async () => {
    // The stores the modules declare are one set of records for the
    // deployment: whatever a module of one worker leaves, the other finds.
    const left = a.state.shared.store<{ n: number }>({ name: 'test-two-workers' });
    const found = b.state.shared.store<{ n: number }>({ name: 'test-two-workers' });
    await left.set('k', { n: 1 });
    expect(await found.get('k')).toEqual({ n: 1 });
    await found.update('k', (current) => ({ n: (current?.n ?? 0) + 1 }));
    expect(await left.take('k')).toEqual({ n: 2 });
    expect(await found.get('k')).toBeUndefined();
  });

  /**
   * A worker's connection to the others drops (the database fails over, the
   * network blinks) and comes back. Whatever was announced meanwhile, it did
   * not hear, and it cannot know whose secrets changed: so everything it
   * made from anybody's secrets is let go of, and it hears the others again.
   */
  it('a worker whose connection to the others dropped lets go of what it made from secrets, and hears them again', async () => {
    const forgotten = vi.spyOn(b.mcpService, 'onSecretsChanged');
    const heard = vi.spyOn(b.skillService, 'invalidateLocal');
    try {
      // The server ends this database's state connections, as a failover would.
      await a.db.$client.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and application_name = 'hexis-state' and pid <> pg_backend_pid()",
      );
      await waitFor(() => forgotten.mock.calls.some(([whose]) => whose === null), 20_000, 'the worker kept what it had made from secrets');

      heard.mockClear();
      const startedAt = Date.now();
      while (heard.mock.calls.length === 0) {
        if (Date.now() - startedAt > 20_000) throw new Error('the worker never heard the others again');
        a.skillService.invalidate();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      forgotten.mockRestore();
      heard.mockRestore();
    }
  }, 60_000);

  it('holding commits still from the worker that does not drain moves the lease to it, and back to draining after', async () => {
    await waitFor(() => a.commitWorker.held || b.commitWorker.held, 15_000, 'nobody holds the lease');
    const [holder, other] = a.commitWorker.held ? [a, b] : [b, a];
    let during = { holder: true, other: false };
    await other.whileCommitsHeld(async () => {
      during = { holder: holder.commitWorker.held, other: other.commitWorker.held };
    });
    expect(during).toEqual({ holder: false, other: true });
    expect(other.commitWorker.held).toBe(true);
    expect(holder.commitWorker.held).toBe(false);
  }, 30_000);

  it('when the worker that drains stops, the other takes the queue over', async () => {
    const [holder, other] = a.commitWorker.held ? [a, b] : [b, a];
    stopped.add(holder);
    await stopCore(holder);
    await waitFor(() => other.commitWorker.held, 20_000, 'the surviving worker never took the lease');
    expect(other.state.lease.held).toBe(true);
  }, 40_000);
});

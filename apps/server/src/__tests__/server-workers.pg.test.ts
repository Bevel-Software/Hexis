import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * SEVERAL SERVER-WORKERS, AS REAL PROCESSES.
 *
 * Everything else that tests the shared state runs two graphs in one process
 * on a hub that stands in for the database. This starts the server the way a
 * deployment does — the supervisor and three server-workers, one Postgres,
 * one workspaces folder — and asks of it what a person would notice if the
 * workers did not agree: a write through one worker read back through the
 * others, concurrent writes all kept, the queue drained by exactly one, a
 * worker that dies replaced without a failed request, a stop that leaves
 * nothing running, and a first-time setup finished through one worker that
 * opens all of them.
 *
 * Needs a Postgres it may create a database on (`TEST_DATABASE_URL`, as the
 * other `*.pg.test.ts` suites) and POSIX signals, so it is skipped elsewhere.
 */
const ADMIN_URL = process.env.TEST_DATABASE_URL;
const WORKERS = 3;
const ADMIN_EMAIL = 'admin@example.com';
const ADMIN_PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..', '..');

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Answer {
  status: number;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of whichever route was asked, read by property; a wrong read fails its assertion
  json: any;
  worker: string | undefined;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

const workersOf = (answers: Answer[]) => [...new Set(answers.map((a) => a.worker))].sort();

/**
 * One deployment: a scratch database, a workspaces folder, the supervisor and
 * its server-workers. `env` is added to what every deployment here is given,
 * which says nothing about where the knowledge base is.
 */
function deployment(env: Record<string, string>) {
  let server: ChildProcess | null = null;
  let port = 0;
  let workspaces = '';
  let database = '';
  let log = '';
  let exit: Promise<number | null> = Promise.resolve(null);
  let token = '';
  let key = '';

  /** One request on a connection of its own, so each may be taken by a different worker. */
  const request = (
    method: string,
    pathname: string,
    opts: { auth?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const payload = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: pathname,
          agent: false,
          headers: {
            connection: 'close',
            ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}),
            ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
            ...opts.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: unknown;
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
            const worker = res.headers['x-server-worker'];
            resolve({ status: res.statusCode ?? 0, text, json, worker: Array.isArray(worker) ? worker[0] : worker });
          });
        },
      );
      req.setTimeout(60_000, () => req.destroy(new Error(`timeout ${method} ${pathname}`)));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  const tool = (name: string, args: Record<string, unknown> = {}) =>
    request('POST', `/api/agent/tools/${name}`, { auth: key, body: args });
  /**
   * One message to the MCP endpoint, the way a connected agent sends it. Each
   * is a request of its own and may reach any worker; the answer is the
   * JSON-RPC message, whether it came as JSON or as one event of a stream.
   */
  let rpcId = 0;
  const mcp = async (method: string, params: Record<string, unknown> = {}): Promise<Answer> => {
    const answer = await request('POST', '/api/mcp', {
      auth: key,
      headers: { accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: ++rpcId, method, params },
    });
    const payload = answer.text.startsWith('{')
      ? answer.text
      : (answer.text.split('\n').find((line) => line.startsWith('data:')) ?? '').slice(5);
    try {
      return { ...answer, json: JSON.parse(payload) };
    } catch {
      return { ...answer, json: undefined };
    }
  };
  const logLines = () =>
    log
      .split('\n')
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((line): line is Record<string, unknown> => line !== null);

  /**
   * Ask the same thing, twelve at a time, until EVERY worker has answered it;
   * all the answers. Which worker takes a connection is the operating
   * system's choice (see `main.ts`), so one batch may miss a worker: what is
   * asserted is that each of them answers, and what each answers.
   */
  async function askedOfEveryWorker(ask: () => Promise<Answer>): Promise<Answer[]> {
    const answers: Answer[] = [];
    for (let round = 0; round < 60 && workersOf(answers).length < WORKERS; round++) {
      answers.push(...(await Promise.all(Array.from({ length: 12 }, ask))));
    }
    expect(workersOf(answers), 'not every server-worker answered').toEqual(['1', '2', '3']);
    return answers;
  }

  async function until(what: () => boolean | Promise<boolean>, ms: number, why: string): Promise<void> {
    const startedAt = Date.now();
    while (!(await what())) {
      if (Date.now() - startedAt > ms) throw new Error(`${why} (waited ${ms}ms)\n${log.slice(-3000)}`);
      await sleep(150);
    }
  }

  /** No save is waiting to be committed: what a person sees as "saved". */
  async function queueDrained(): Promise<void> {
    let quiet = 0;
    await until(
      async () => {
        const ready = await request('GET', '/api/ready', { auth: token });
        const queue = ready.json?.checks?.commitQueue;
        // Twice in a row: a save may be between its lock release and its queue row.
        quiet = queue && queue.oldestPendingSeconds === null ? quiet + 1 : 0;
        return quiet >= 2;
      },
      60_000,
      'the commit queue did not drain',
    );
  }

  /** Start it and wait until every server-worker listens. Then sign the admin in. */
  async function start(): Promise<void> {
    database = `hexis_workers_${randomBytes(6).toString('hex')}`;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${database}`);
    await admin.end();
    const databaseUrl = new URL(ADMIN_URL!);
    databaseUrl.pathname = `/${database}`;

    workspaces = await mkdtemp(path.join(tmpdir(), 'hexis-workers-'));
    port = await freePort();
    // `--import tsx`, not the tsx command: one process, which is the
    // supervisor itself, so the signals below reach it and its exit code is
    // its own. The server-workers it forks inherit the flag.
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: appDir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DATABASE_URL: databaseUrl.toString(),
        JWT_SECRET: randomBytes(32).toString('hex'),
        SECRETS_ENC_KEY: randomBytes(32).toString('base64'),
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        WORKSPACES_ROOT: path.join(workspaces, 'workspaces'),
        PORT: String(port),
        PUBLIC_BACKEND_URL: `http://127.0.0.1:${port}`,
        NODE_ENV: 'development',
        UPDATE_CHECK: 'false',
        SERVER_WORKERS: String(WORKERS),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server = child;
    child.stdout!.on('data', (chunk: Buffer) => (log += chunk.toString('utf8')));
    child.stderr!.on('data', (chunk: Buffer) => (log += chunk.toString('utf8')));
    exit = new Promise((resolve) => child.once('exit', (code) => resolve(code)));

    await until(
      async () => {
        if (child.exitCode !== null) throw new Error(`the server exited at start:\n${log.slice(-4000)}`);
        return request('GET', '/api/health')
          .then((r) => r.status === 200)
          .catch(() => false);
      },
      150_000,
      'the server did not come up',
    );
    await until(
      () => logLines().filter((l) => String(l.msg).endsWith('is listening') && l.module === 'supervisor').length >= WORKERS,
      150_000,
      'not every server-worker came up',
    );

    const login = await request('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
    expect(login.status, login.text).toBe(200);
    token = login.json.token;
  }

  /** A connection key for the admin, as an agent has one. Needs the knowledge base set up. */
  async function connect(): Promise<void> {
    const minted = await request('POST', '/api/mcp/external-api-keys', { auth: token, body: { label: 'server-workers test' } });
    expect(minted.status, minted.text).toBeLessThan(300);
    key = minted.json.plaintext;
    await tool('start_session', {});
  }

  async function stop(): Promise<void> {
    if (server && server.exitCode === null) {
      server.kill('SIGKILL');
      await exit;
    }
    if (database) {
      const admin = new pg.Client({ connectionString: ADMIN_URL });
      await admin.connect();
      await admin.query(`drop database if exists ${database} with (force)`).catch(() => undefined);
      await admin.end();
    }
    if (workspaces) await rm(workspaces, { recursive: true, force: true }).catch(() => undefined);
  }

  return {
    start,
    connect,
    stop,
    request,
    tool,
    mcp,
    logLines,
    askedOfEveryWorker,
    until,
    queueDrained,
    token: () => token,
    server: () => server!,
    exited: () => exit,
  };
}

const skipped = !ADMIN_URL || process.platform === 'win32';

// Each step waits on real processes (a commit, a lease taken over, a worker
// started again), so each gets minutes, not the default five seconds.
describe.skipIf(skipped)('several server-workers, as real processes', { timeout: 180_000 }, () => {
  const d = deployment({ GIT_MODE: 'managed', DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' });
  const { request, tool, logLines, askedOfEveryWorker, until, queueDrained } = d;

  beforeAll(async () => {
    await d.start();
    await d.connect();
  }, 320_000);

  afterAll(() => d.stop(), 60_000);

  it('answers through every worker, and exactly one of them drains the commit queue', async () => {
    const answers = await askedOfEveryWorker(() => request('GET', '/api/health'));
    expect(answers.every((a) => a.status === 200)).toBe(true);
    // Every worker says how it shares its state; none fell back to its own memory.
    const shared = logLines().filter((l) => l.module === 'worker-state' && String(l.msg).includes('through Postgres'));
    expect(new Set(shared.map((l) => l.worker)).size).toBe(WORKERS);
    const holders = logLines().filter((l) => String(l.msg).includes('holds the commit-worker lease'));
    expect(holders).toHaveLength(1);
    // The startup phase ran on one worker and was not run again by the others.
    const taken = logLines().filter((l) => String(l.msg).includes('startup phase was run by another server-worker'));
    expect(taken).toHaveLength(WORKERS - 1);
  });

  it('a file written through one worker is read back through every other at once', async () => {
    const written = await tool('write_file', {
      branch: 'main',
      path: 'KnowledgeBase/workers/first.md',
      content: '# First\n\nwritten through one worker\n',
    });
    expect(written.status, written.text).toBe(200);
    // No waiting in between: the bytes are on the shared disk before the answer.
    const reads = await askedOfEveryWorker(() => tool('read_file', { branch: 'main', path: 'KnowledgeBase/workers/first.md' }));
    expect([...new Set(reads.map((r) => r.status))]).toEqual([200]);
    expect(reads.every((r) => r.text.includes('written through one worker'))).toBe(true);
  });

  /**
   * The way agents actually arrive. A connected agent sends each message as a
   * request of its own, so consecutive messages of ONE agent land on different
   * workers: the endpoint must hold nothing about a connection between two of
   * them.
   */
  it('an agent on the MCP endpoint is served by every worker, one message after another', async () => {
    const hello = await d.mcp('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'server-workers test', version: '0' },
    });
    expect(hello.status, hello.text).toBe(200);
    expect(hello.json?.result?.serverInfo).toBeDefined();

    const lists = await askedOfEveryWorker(() => d.mcp('tools/list'));
    expect([...new Set(lists.map((l) => l.status))]).toEqual([200]);
    // One tool surface, whichever worker lists it.
    const surfaces = new Set(lists.map((l) => JSON.stringify((l.json?.result?.tools ?? []).map((t: { name: string }) => t.name).sort())));
    expect(surfaces.size).toBe(1);
    expect([...surfaces][0]).toContain('read_file');

    const written = await d.mcp('tools/call', {
      name: 'write_file',
      arguments: { body: { branch: 'main', path: 'KnowledgeBase/workers/over-mcp.md', content: '# Over MCP\n' } },
    });
    expect(written.json?.result?.isError, JSON.stringify(written.json?.result ?? written.text).slice(0, 600)).not.toBe(true);
    const reads = await askedOfEveryWorker(() =>
      d.mcp('tools/call', { name: 'read_file', arguments: { body: { branch: 'main', path: 'KnowledgeBase/workers/over-mcp.md' } } }),
    );
    expect(reads.filter((r) => r.status !== 200 || r.json?.result?.isError === true).map((r) => r.text.slice(0, 200))).toEqual([]);
    expect(reads.every((r) => JSON.stringify(r.json?.result).includes('Over MCP'))).toBe(true);
  });

  it('files written at the same time through different workers are all kept and all committed', async () => {
    const names = Array.from({ length: 18 }, (_, i) => `KnowledgeBase/workers/many-${i}.md`);
    const writes = await Promise.all(
      names.map((name, i) => tool('write_file', { branch: 'main', path: name, content: `# Many ${i}\n` })),
    );
    expect(writes.map((w) => `${w.status}`)).toEqual(Array(names.length).fill('200'));

    await queueDrained();
    const listings = await askedOfEveryWorker(() => tool('list_files', { branch: 'main', path: 'KnowledgeBase/workers' }));
    for (const listing of listings) {
      expect(listing.status, listing.text).toBe(200);
      for (const name of names) expect(listing.text).toContain(path.basename(name));
    }
    // Committed, not only on disk: nothing is left waiting, and nothing needs attention.
    const ready = await request('GET', '/api/ready', { auth: d.token() });
    expect(ready.json?.checks?.commitQueue?.oldestPendingSeconds ?? null).toBeNull();
  });

  it('twelve edits of ONE file at once never lose an edit that was acknowledged', async () => {
    const file = 'KnowledgeBase/workers/contended.md';
    const lines = Array.from({ length: 12 }, (_, i) => `line-${i}`);
    const made = await tool('write_file', { branch: 'main', path: file, content: `# Contended\n\n${lines.join('\n')}\n` });
    expect(made.status, made.text).toBe(200);
    const edits = await Promise.all(
      lines.map((line) => tool('edit_file', { branch: 'main', path: file, old_string: line, new_string: `${line}-edited` })),
    );
    const acknowledged = lines.filter((_, i) => edits[i].status === 200);
    expect(acknowledged.length).toBeGreaterThan(0);
    // An edit that lost its turn is refused in words; it is never a server fault.
    expect(edits.filter((e) => e.status >= 500).map((e) => e.text)).toEqual([]);
    const after = await tool('read_file', { branch: 'main', path: file });
    for (const line of acknowledged) expect(after.text).toContain(`${line}-edited`);
  });

  it('a worker that dies is started again, another takes the queue over, and no request fails', async () => {
    const holder = logLines().find((l) => String(l.msg).includes('holds the commit-worker lease'))!;
    const slot = Number(holder.worker);
    const started = logLines().filter((l) => l.module === 'supervisor' && l.slot === slot && typeof l.pid === 'number');
    const pid = Number(started[started.length - 1].pid);
    const leasesBefore = logLines().filter((l) => String(l.msg).includes('holds the commit-worker lease')).length;

    process.kill(pid, 'SIGKILL');
    // Asked throughout, from the very instant of the death: a request must be
    // answered by a living worker, never left with the one that died.
    const during: Answer[] = [];
    await until(
      async () => {
        during.push(...(await Promise.all(Array.from({ length: 6 }, () => request('GET', '/api/health')))));
        const lines = logLines();
        const leases = lines.filter((l) => String(l.msg).includes('holds the commit-worker lease')).length;
        const back = lines.filter((l) => l.module === 'supervisor' && l.slot === slot && String(l.msg).endsWith('is listening')).length;
        return leases > leasesBefore && back >= 2;
      },
      120_000,
      'the dead worker was not replaced, or nobody took the lease',
    );
    expect(during.filter((a) => a.status !== 200)).toEqual([]);

    // And the queue is drained by its new holder: a write after the death lands.
    const written = await tool('write_file', {
      branch: 'main',
      path: 'KnowledgeBase/workers/after-the-death.md',
      content: '# After\n',
    });
    expect(written.status, written.text).toBe(200);
    await queueDrained();
    // The worker that was started again answers too.
    await askedOfEveryWorker(() => request('GET', '/api/health'));
  });

  /**
   * SIGHUP is how an operator restarts the workers without a gap in service.
   * The supervisor must take it itself (started through a launcher that dies
   * of it, the whole deployment stopped) and replace each worker in turn,
   * the new one listening before the old one is told to stop.
   */
  it('on SIGHUP replaces every worker, one after another, and no request fails meanwhile', async () => {
    /** The process now in each slot: the last one the supervisor said it started there. */
    const pidBySlot = (): Map<number, number> => {
      const pids = new Map<number, number>();
      for (const l of logLines()) {
        if (l.module === 'supervisor' && typeof l.pid === 'number' && typeof l.slot === 'number') pids.set(l.slot, l.pid);
      }
      return pids;
    };
    const before = pidBySlot();
    expect(before.size).toBe(WORKERS);
    const listeningBefore = logLines().filter((l) => l.module === 'supervisor' && String(l.msg).endsWith('is listening')).length;

    d.server().kill('SIGHUP');
    const during: Answer[] = [];
    await until(
      async () => {
        during.push(...(await Promise.all(Array.from({ length: 6 }, () => request('GET', '/api/health')))));
        const now = pidBySlot();
        const listening = logLines().filter((l) => l.module === 'supervisor' && String(l.msg).endsWith('is listening')).length;
        return [...before].every(([slot, pid]) => now.get(slot) !== pid) && listening >= listeningBefore + WORKERS;
      },
      150_000,
      'not every server-worker was replaced',
    );
    expect(during.filter((a) => a.status !== 200)).toEqual([]);
    // The supervisor is the process that was signalled, and it is still there.
    expect(d.server().exitCode).toBeNull();
    // The workers it replaced are gone.
    await until(
      () =>
        [...before.values()].every((pid) => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        }),
      30_000,
      'a replaced server-worker is still running',
    );
    // The new ones serve, and one of them drains the queue: a write lands.
    await askedOfEveryWorker(() => request('GET', '/api/health'));
    const written = await tool('write_file', {
      branch: 'main',
      path: 'KnowledgeBase/workers/after-the-restart.md',
      content: '# After the restart\n',
    });
    expect(written.status, written.text).toBe(200);
    await queueDrained();
  });

  it('stops every process on SIGTERM, cleanly and within the grace', async () => {
    const pids = logLines()
      .filter((l) => l.module === 'supervisor' && typeof l.pid === 'number')
      .map((l) => Number(l.pid));
    const startedAt = Date.now();
    d.server().kill('SIGTERM');
    const code = await Promise.race([d.exited(), sleep(20_000).then(() => 'still running' as const)]);
    expect(code).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    // No server-worker outlives the supervisor.
    const alive = [...new Set(pids)].filter((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    expect(alive).toEqual([]);
    await expect(request('GET', '/api/health')).rejects.toThrow();
  });
});

/**
 * A deployment that was never set up: nothing says where the knowledge base
 * is. Every worker keeps the app shut. The admin finishes setup on the setup
 * screen, which is one request, served by one worker. The others were not
 * asked, and must open all the same: whether setup is finished is the
 * deployment's, not the worker's that happened to serve the save.
 */
describe.skipIf(skipped)('first-time setup with several server-workers', { timeout: 180_000 }, () => {
  const d = deployment({});
  const { request, tool, askedOfEveryWorker } = d;
  const status = () => request('GET', '/api/setup/status', { auth: d.token() });

  beforeAll(() => d.start(), 320_000);
  afterAll(() => d.stop(), 60_000);

  it('is shut on every worker before setup', async () => {
    const answers = await askedOfEveryWorker(status);
    expect([...new Set(answers.map((a) => a.status))]).toEqual([200]);
    expect(answers.filter((a) => a.json.complete !== false).map((a) => a.worker)).toEqual([]);
  });

  it('opens on every worker once the setup screen is saved through one of them', async () => {
    const saved = await request('POST', '/api/setup/settings', {
      auth: d.token(),
      body: { settings: { gitMode: 'managed', defaultBranch: 'main', protectedBranches: 'main' } },
    });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.json.complete).toBe(true);

    // The others hear of it; none of them was asked to do anything.
    let answers: Answer[] = [];
    await d
      .until(
        async () => {
          answers = await askedOfEveryWorker(status);
          return answers.every((a) => a.json.complete === true);
        },
        15_000,
        'some server-worker still says setup is not finished',
      )
      .catch((err: Error) => {
        const stale = answers.filter((a) => a.json.complete !== true).map((a) => `worker ${a.worker}: ${a.text.slice(0, 600)}`);
        throw new Error(`${err.message.split('\n')[0]}\n${[...new Set(stale)].join('\n')}`);
      });
    expect(answers.filter((a) => a.json.kbInit !== undefined).map((a) => a.worker)).toEqual([]);
  });

  it('and the knowledge base that one worker set up is read and written through all of them', async () => {
    await d.connect();
    const written = await tool('write_file', { branch: 'main', path: 'KnowledgeBase/after-setup.md', content: '# After setup\n' });
    expect(written.status, written.text).toBe(200);
    const reads = await askedOfEveryWorker(() => tool('read_file', { branch: 'main', path: 'KnowledgeBase/after-setup.md' }));
    expect([...new Set(reads.map((r) => r.status))]).toEqual([200]);
    expect(reads.every((r) => r.text.includes('After setup'))).toBe(true);
    // And it is committed, whichever worker holds the queue: each of them
    // knows where the repository is, not only the one that served the save.
    await d.queueDrained();
    const ready = await askedOfEveryWorker(() => request('GET', '/api/ready', { auth: d.token() }));
    expect([...new Set(ready.map((r) => r.json?.status))]).toEqual(['ok']);
    // One run of the phase, on the worker that served the save.
    const ran = d.logLines().filter((l) => l.module === 'kb-startup' && /phase (complete|finished)|maintained/i.test(String(l.msg)));
    expect(new Set(ran.map((l) => l.worker)).size).toBeLessThanOrEqual(1);
  });
});

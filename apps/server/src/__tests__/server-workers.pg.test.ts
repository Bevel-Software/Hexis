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
 * worker that dies replaced without a failed request, and a stop that leaves
 * nothing running.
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

// Each step waits on real processes (a commit, a lease taken over, a worker
// started again), so each gets minutes, not the default five seconds.
describe.skipIf(!ADMIN_URL || process.platform === 'win32')('several server-workers, as real processes', { timeout: 180_000 }, () => {
  let server: ChildProcess;
  let port = 0;
  let workspaces = '';
  let database = '';
  let log = '';
  let exit: Promise<number | null>;
  let token = '';
  let key = '';

  /** One request on a connection of its own, so the supervisor hands each to the next worker. */
  const request = (method: string, pathname: string, opts: { auth?: string; body?: unknown } = {}): Promise<Answer> =>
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
  const workersOf = (answers: Answer[]) => [...new Set(answers.map((a) => a.worker))].sort();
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

  beforeAll(async () => {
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
    server = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: appDir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DATABASE_URL: databaseUrl.toString(),
        JWT_SECRET: randomBytes(32).toString('hex'),
        SECRETS_ENC_KEY: randomBytes(32).toString('base64'),
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        GIT_MODE: 'managed',
        DEFAULT_BRANCH: 'main',
        PROTECTED_BRANCHES: 'main',
        WORKSPACES_ROOT: path.join(workspaces, 'workspaces'),
        PORT: String(port),
        PUBLIC_BACKEND_URL: `http://127.0.0.1:${port}`,
        NODE_ENV: 'development',
        UPDATE_CHECK: 'false',
        SERVER_WORKERS: String(WORKERS),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout!.on('data', (chunk: Buffer) => (log += chunk.toString('utf8')));
    server.stderr!.on('data', (chunk: Buffer) => (log += chunk.toString('utf8')));
    exit = new Promise((resolve) => server.once('exit', (code) => resolve(code)));

    await until(
      async () => {
        if (server.exitCode !== null) throw new Error(`the server exited at start:\n${log.slice(-4000)}`);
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
    const minted = await request('POST', '/api/mcp/external-api-keys', { auth: token, body: { label: 'server-workers test' } });
    expect(minted.status, minted.text).toBeLessThan(300);
    key = minted.json.plaintext;
    await tool('start_session', {});
  }, 320_000);

  afterAll(async () => {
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
  }, 60_000);

  it('answers through every worker, and exactly one of them drains the commit queue', async () => {
    const answers = await askedOfEveryWorker(() => request('GET', '/api/health'));
    expect(answers.every((a) => a.status === 200)).toBe(true);
    // Every worker says how it shares its state; none fell back to its own memory.
    const shared = logLines().filter((l) => l.module === 'worker-state' && String(l.msg).includes('through Postgres'));
    expect(new Set(shared.map((l) => l.worker)).size).toBe(WORKERS);
    const holders = logLines().filter((l) => String(l.msg).includes('holds the commit-worker lease'));
    expect(holders).toHaveLength(1);
    // The startup phase ran on one worker and was not run again by the others.
    const skipped = logLines().filter((l) => String(l.msg).includes('startup phase was run by another server-worker'));
    expect(skipped).toHaveLength(WORKERS - 1);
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
    const ready = await request('GET', '/api/ready', { auth: token });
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
    // Asked throughout: the port is the supervisor's, so a dead worker's turn goes to a living one.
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

  it('stops every process on SIGTERM, cleanly and within the grace', async () => {
    const pids = logLines()
      .filter((l) => l.module === 'supervisor' && typeof l.pid === 'number')
      .map((l) => Number(l.pid));
    const startedAt = Date.now();
    server.kill('SIGTERM');
    const code = await Promise.race([exit, sleep(20_000).then(() => 'still running' as const)]);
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

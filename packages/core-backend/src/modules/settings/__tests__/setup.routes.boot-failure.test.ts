import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { LOCKS } from '../../../contracts/locks.js';
import { createSetupRoutes } from '../setup.routes.js';
import { DeploymentSettingsService } from '../deployment-settings.service.js';
import type { Database } from '../../database/index.js';
import type { IAdminAccessService } from '../../admin/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

/**
 * A boot that survived an unreachable remote leaves the RUNNER standing on a
 * failure. The setup routes must treat that exactly like a failed setup-time
 * run: the app stays gated, the admin sees why, and a save retries.
 */

const ENC_KEY = 'kToAi8FXWDpDn3A6yQ/60O39bv05N7XzVOIu/0CJrFc=';
const KB_ENV = ['KB_REPO_URL', 'GIT_TOKEN', 'GIT_USERNAME', 'KB_DIR_NAME', 'GITHUB_TOKEN'] as const;

const servers: HttpServer[] = [];
let savedEnv: Partial<Record<(typeof KB_ENV)[number], string | undefined>> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of KB_ENV) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const k of KB_ENV) {
    const original = savedEnv[k];
    if (original === undefined) delete process.env[k];
    else process.env[k] = original;
  }
});

/** A runner whose standing failure the test controls. */
function runnerDouble() {
  const state = { failure: 'The knowledge-base remote could not be reached: fatal: unable to access' as string | null, runs: 0 };
  return {
    state,
    runner: {
      async runAll() {
        state.runs += 1;
        state.failure = null;
      },
      lastFailure: () => state.failure,
    },
  };
}

function listen(
  runner: { runAll(): Promise<void>; lastFailure(): string | null; runningElsewhere?(): boolean },
  /** The deployment's turn for a save, when the routes are one server-worker's of several. */
  oneSaveAtATime?: <T>(work: () => Promise<T>) => Promise<T>,
) {
  const db = {
    select: () => ({ from: () => Promise.resolve([]) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => Promise.resolve() }) }),
    delete: () => ({ where: () => Promise.resolve() }),
    transaction(run: (tx: unknown) => unknown) {
      return run(this);
    },
  } as unknown as Database;
  const settings = new DeploymentSettingsService(db, ENC_KEY);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userEmail = 'root@example.com';
    req.userId = 'user-1';
    next();
  });
  app.use(
    '/api',
    oneSaveAtATime
      ? createSetupRoutes(
          settings,
          { isAdmin: async () => true } as IAdminAccessService,
          runner,
          testKbContext(),
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { countOpen: async () => 0, closeAsRepositoryReplaced: async () => 0, oneSaveAtATime },
        )
      : createSetupRoutes(settings, { isAdmin: async () => true } as IAdminAccessService, runner, testKbContext()),
  );
  const server = app.listen(0);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, settings };
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('setup routes after a boot that survived an unreachable remote', () => {
  it('keeps the deployment gated and tells the admin why', async () => {
    const { runner } = runnerDouble();
    const { base, settings } = listen(runner);
    // Settings are complete — this deployment was configured long ago; only the remote is gone.
    await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);

    const status = await (await fetch(`${base}/api/setup/status`)).json();
    expect(status.complete).toBe(false);
    // Classified for the setup screen, never the raw message.
    expect(status.kbInit).toMatchObject({ kind: expect.any(String), cause: expect.any(String) });
    expect(JSON.stringify(status)).not.toContain('could not be reached');
  });

  it('a save retries the phase, and the gate opens once the runner no longer stands on a failure', async () => {
    const { runner, state } = runnerDouble();
    const { base, settings } = listen(runner);
    await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);

    const res = await post(base, '/api/setup/settings', { settings: { gitUsername: 'x-access-token' } });
    expect(res.status).toBe(200);
    expect(state.runs).toBe(1);
    expect((await res.json()).complete).toBe(true);

    const status = await (await fetch(`${base}/api/setup/status`)).json();
    expect(status.complete).toBe(true);
    expect(status.kbInit).toBeUndefined();
  });

  it('the runner clearing its own failure — the background retry succeeding — opens the gate without a save', async () => {
    const { runner, state } = runnerDouble();
    const { base, settings } = listen(runner);
    await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);

    expect((await (await fetch(`${base}/api/setup/status`)).json()).complete).toBe(false);
    state.failure = null;
    expect((await (await fetch(`${base}/api/setup/status`)).json()).complete).toBe(true);
  });
});

/**
 * With several server-workers, the runner's failure and "a run is under way"
 * are the DEPLOYMENT's (see `shared-startup-phase.ts`): the run this worker
 * is asked about may be another worker's. These pin what the routes make of
 * that, with a runner double standing in for what the other worker did.
 */
describe('setup routes when the startup phase ran on another server-worker', () => {
  it('stays shut while another worker is running the phase, and opens when that run has finished', async () => {
    const elsewhere = { running: true };
    const { base, settings } = listen({
      async runAll() {},
      lastFailure: () => null,
      runningElsewhere: () => elsewhere.running,
    });
    // This worker has read the settings the other one just saved: they are complete.
    await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);

    expect((await (await fetch(`${base}/api/setup/status`)).json()).complete).toBe(false);
    elsewhere.running = false;
    expect((await (await fetch(`${base}/api/setup/status`)).json()).complete).toBe(true);
  });

  /**
   * Saves are taken one at a time because a save and the phase it runs read
   * the settings live, and a second save in between would hand them half of
   * each. One process took turns by a promise chain; two admins served by two
   * workers need the turn to be the deployment's.
   */
  it('a save through one worker waits for the save another worker is in the middle of', async () => {
    const locks = new MemoryKeyedLock();
    // Who has asked for the deployment's turn, in the order they asked: what
    // shows that the second save reached the queue, and is not merely late.
    const asked: string[] = [];
    const turnOf =
      (name: string) =>
      <T,>(work: () => Promise<T>) => {
        asked.push(name);
        return locks.run(LOCKS.setupSave, ['deployment'], work);
      };
    const order: string[] = [];
    let finishFirst: () => void = () => undefined;
    // Each worker's boot met the unreachable host, so each save runs the phase.
    const worker = (name: string, hold: boolean) => {
      const state = { failure: 'The knowledge-base remote could not be reached' as string | null };
      return listen(
        {
          async runAll() {
            order.push(`${name} runs`);
            if (hold) {
              await new Promise<void>((resolve) => {
                finishFirst = resolve;
              });
            }
            state.failure = null;
            order.push(`${name} done`);
          },
          lastFailure: () => state.failure,
        },
        turnOf(name),
      );
    };
    const a = worker('a', true);
    const b = worker('b', false);
    for (const { settings } of [a, b]) {
      await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);
    }

    const first = post(a.base, '/api/setup/settings', { settings: { gitUsername: 'x-access-token' } });
    await vi.waitFor(() => expect(order).toEqual(['a runs']));
    const second = post(b.base, '/api/setup/settings', { settings: { gitUsername: 'x-access-token' } });
    // It has asked for the turn, and is given time to be let through wrongly.
    await vi.waitFor(() => expect(asked).toEqual(['a', 'b']));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual(['a runs']);

    finishFirst();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(order).toEqual(['a runs', 'a done', 'b runs', 'b done']);
  });

  /**
   * The save that failed was served here; the save that retried was served by
   * another worker, and succeeded. This worker must not stay shut on the
   * failure it remembers: the run that answered it was not its own.
   */
  it('lets go of a failed setup-time run once another worker has run the phase clean', async () => {
    // The boot met an unreachable host, so a save here retries the phase.
    const state = { failure: 'The knowledge-base remote could not be reached' as string | null };
    const { base, settings } = listen({
      async runAll() {
        state.failure = 'git fetch failed: repository not found';
        throw new Error(state.failure);
      },
      lastFailure: () => state.failure,
    });
    await settings.save({ kbRepoUrl: 'https://example.com/acme/kb.git', gitToken: 'ghp_x' }, null);

    const failed = await post(base, '/api/setup/settings', { settings: { gitUsername: 'x-access-token' } });
    expect(failed.status).toBe(500);
    const gated = await (await fetch(`${base}/api/setup/status`)).json();
    expect(gated.complete).toBe(false);
    expect(gated.kbInit).toMatchObject({ kind: 'not-found' });

    // Another worker's run finishes clean: the deployment's failure is gone.
    state.failure = null;
    const open = await (await fetch(`${base}/api/setup/status`)).json();
    expect(open.complete).toBe(true);
    expect(open.kbInit).toBeUndefined();
  });
});

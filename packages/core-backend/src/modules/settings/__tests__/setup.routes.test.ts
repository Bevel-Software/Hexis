import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InProcessKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { LOCKS } from '../../../contracts/locks.js';
import { createSetupRoutes } from '../setup.routes.js';
import { DeploymentSettingsService } from '../deployment-settings.service.js';
import { FORMER_REPOSITORY_SETTINGS } from '../repository-source.js';
import type { OidcCheck, OidcConfiguration } from '../oidc-check.js';
import type { Database } from '../../database/index.js';
import type { IAdminAccessService } from '../../admin/index.js';

/**
 * The setup routes after the first repository became a row (D114, D127):
 * nothing about a repository is asked or saved here. What is left is the
 * status (the gate on the start-up phase, the settings an admin sees) and
 * the save of the deployment's own settings, one at a time.
 */

const ENC_KEY = 'kToAi8FXWDpDn3A6yQ/60O39bv05N7XzVOIu/0CJrFc=';
const servers: HttpServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A database that stores nothing between processes: the service keeps what it saved in memory. */
const memoryDb = () =>
  ({
    // The sign-in check's record is read back by key: nothing was stored before this process.
    select: () => ({ from: () => Object.assign(Promise.resolve([]), { where: () => Promise.resolve([]) }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => Promise.resolve(), onConflictDoNothing: () => Promise.resolve() }) }),
    delete: () => ({ where: () => Promise.resolve() }),
    transaction(run: (tx: unknown) => unknown) {
      return run(this);
    },
  }) as unknown as Database;

type Runner = { lastFailure?(): string | null; runningElsewhere?(): boolean };

function listen(opts: {
  runner?: Runner;
  isAdmin?: boolean;
  env?: Record<string, string>;
  checkOidc?: (config: OidcConfiguration) => Promise<OidcCheck>;
  oneSaveAtATime?: <T>(work: () => Promise<T>) => Promise<T>;
} = {}) {
  const settings = new DeploymentSettingsService(memoryDb(), ENC_KEY, undefined, { env: opts.env ?? {} });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userEmail = 'root@example.com';
    req.userId = 'user-1';
    next();
  });
  app.use(
    '/api',
    createSetupRoutes(
      settings,
      { isAdmin: async () => opts.isAdmin ?? true } as IAdminAccessService,
      opts.runner ?? {},
      undefined,
      'https://hexis.example.test/api/auth/oidc/callback',
      opts.checkOidc ?? (async () => ({ outcome: 'verified' }) as OidcCheck),
      undefined,
      opts.oneSaveAtATime,
    ),
  );
  const server = app.listen(0);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, settings };
}

const status = async (base: string) => (await (await fetch(`${base}/api/setup/status`)).json()) as Record<string, unknown>;
const save = (base: string, settings: Record<string, unknown>) =>
  fetch(`${base}/api/setup/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) });
const keysOf = (body: Record<string, unknown>) => (body.settings as Array<{ key: string }>).map((s) => s.key);

describe('GET /setup/status', () => {
  it('is complete on a new deployment once the start-up phase ran, with nothing asked about a repository', async () => {
    const { base } = listen();
    const body = await status(base);
    expect(body).toMatchObject({ complete: true, isAdmin: true });
    expect(body.kbInit).toBeUndefined();
    const keys = keysOf(body);
    expect(keys).toEqual(expect.arrayContaining(['oidcIssuerUrl', 'knowledgeBaseDir']));
    for (const former of FORMER_REPOSITORY_SETTINGS) expect(keys).not.toContain(former);
  });

  it('lists none of the former settings even when the environment still sets them', async () => {
    const { base } = listen({
      env: { GIT_MODE: 'token', KB_REPO_URL: 'https://git.example/acme/kb.git', GIT_TOKEN: 'made-up-token', GIT_USERNAME: 'bot', DEFAULT_BRANCH: 'main' },
    });
    const body = await status(base);
    for (const former of FORMER_REPOSITORY_SETTINGS) expect(keysOf(body)).not.toContain(former);
    expect(JSON.stringify(body)).not.toContain('made-up-token');
  });

  it('tells a non-admin whether the deployment can serve, and nothing else', async () => {
    const { base } = listen({ isAdmin: false });
    expect(await status(base)).toEqual({ complete: true, isAdmin: false });
  });

  it('stays shut while the start could not bring the repositories up, says why classified, and opens when it can', async () => {
    const state = { failure: 'The knowledge-base remote could not be reached: fatal: unable to access' as string | null };
    const { base } = listen({ runner: { lastFailure: () => state.failure } });
    const shut = await status(base);
    expect(shut.complete).toBe(false);
    expect(shut.kbInit).toMatchObject({ kind: expect.any(String), cause: expect.any(String) });
    expect(JSON.stringify(shut)).not.toContain('could not be reached');
    state.failure = null;
    const open = await status(base);
    expect(open.complete).toBe(true);
    expect(open.kbInit).toBeUndefined();
  });

  it('tells a non-admin nothing about a standing failure', async () => {
    const { base } = listen({ isAdmin: false, runner: { lastFailure: () => 'git fetch failed: repository not found' } });
    expect(await status(base)).toEqual({ complete: false, isAdmin: false });
  });

  it('stays shut while another server-worker is running the phase', async () => {
    const elsewhere = { running: true };
    const { base } = listen({ runner: { lastFailure: () => null, runningElsewhere: () => elsewhere.running } });
    expect((await status(base)).complete).toBe(false);
    elsewhere.running = false;
    expect((await status(base)).complete).toBe(true);
  });

  it('never includes a stored secret', async () => {
    const { base } = listen();
    expect((await save(base, { oidcIssuerUrl: 'https://idp.example.test', oidcClientId: 'app', oidcClientSecret: 'made-up-secret' })).status).toBe(200);
    expect(JSON.stringify(await status(base))).not.toContain('made-up-secret');
  });
});

describe('POST /setup/settings: what is left to save', () => {
  it('saves the folder names, and says they apply at the next start', async () => {
    const { base, settings } = listen();
    const res = await save(base, { knowledgeBaseDir: 'Docs' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, restartRequired: true, complete: true });
    expect(settings.resolve('knowledgeBaseDir')).toBe('Docs');
  });

  it('refuses folder names that collide, and stores nothing', async () => {
    const { base, settings } = listen();
    const res = await save(base, { knowledgeBaseDir: 'Same', skillsDir: 'Same' });
    expect(res.status).toBe(400);
    expect(settings.sourceOf('knowledgeBaseDir')).toBe('unset');
  });

  it('saves a sign-in configuration the provider accepts', async () => {
    const asked: OidcConfiguration[] = [];
    const { base, settings } = listen({ checkOidc: async (c) => (asked.push(c), { outcome: 'verified' } as OidcCheck) });
    const res = await save(base, { oidcIssuerUrl: 'https://idp.example.test', oidcClientId: 'app', oidcClientSecret: 'made-up-secret' });
    expect(res.status).toBe(200);
    expect(asked).toHaveLength(1);
    expect(settings.resolve('oidcClientId')).toBe('app');
  });

  it('is for admins only', async () => {
    const { base } = listen({ isAdmin: false });
    expect((await save(base, { knowledgeBaseDir: 'Docs' })).status).toBe(403);
  });

  it('refuses a value that is not a string', async () => {
    const { base } = listen();
    expect((await save(base, { knowledgeBaseDir: 42 })).status).toBe(400);
  });

  it.each([...FORMER_REPOSITORY_SETTINGS])('does not take the former setting %s: 400, said like an unknown one, nothing stored', async (key) => {
    const { base, settings } = listen();
    const value = { gitMode: 'token', kbRepoUrl: 'https://git.example/acme/kb.git', gitToken: 'made-up-token', gitUsername: 'bot', defaultBranch: 'trunk', githubRepository: 'acme/kb' }[key];
    const res = await save(base, { [key]: value });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Some settings need fixing.', problems: { [key]: 'Unknown setting.' } });
    expect(settings.sourceOf(key)).toBe('unset');
  });

  it('refuses a whole batch that names a former setting, the valid part included', async () => {
    const { base, settings } = listen();
    const res = await save(base, { knowledgeBaseDir: 'Docs', kbRepoUrl: 'https://git.example/acme/kb.git' });
    expect(res.status).toBe(400);
    expect(settings.sourceOf('knowledgeBaseDir')).toBe('unset');
  });

  it('answers a former setting the environment still sets as unknown too, without naming the variable', async () => {
    const { base } = listen({ env: { GIT_TOKEN: 'made-up-token' } });
    const res = await save(base, { gitToken: 'another-made-up-token' });
    expect(res.status).toBe(400);
    const body = JSON.stringify(await res.json());
    expect(body).toContain('Unknown setting.');
    expect(body).not.toContain('GIT_TOKEN');
  });

  it('does not take the old repository-change fields: an unknown body field is ignored, not acted on', async () => {
    const { base } = listen();
    const res = await fetch(`${base}/api/setup/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { knowledgeBaseDir: 'Docs' }, confirmRepositoryChange: 'close', seenOpenChangeRequests: 3 }),
    });
    expect(res.status).toBe(200);
  });

  it('has no connection test any more', async () => {
    const { base } = listen();
    const res = await fetch(`${base}/api/setup/test-connection`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(404);
  });

  it('refuses an object storage save while a file size in the environment is wrong, and says it against that size', async () => {
    const { base, settings } = listen({ env: { S3_MAX_FILE_MB: '0' } });
    const res = await save(base, { objectStorageRegion: 'eu-central' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { problems: Record<string, string> }).problems).toEqual({ objectStorageMaxFileMb: expect.stringContaining('S3_MAX_FILE_MB') });
    expect(settings.sourceOf('objectStorageRegion')).toBe('unset');
  });
});

describe('POST /setup/settings: one save at a time', () => {
  /** A provider check that waits until it is let go: a save held in the middle. */
  const heldCheck = () => {
    let release: () => void = () => undefined;
    const started = vi.fn();
    const check = async (): Promise<OidcCheck> => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { outcome: 'verified' } as OidcCheck;
    };
    return { check, started, release: () => release() };
  };
  const SIGN_IN = { oidcIssuerUrl: 'https://idp.example.test', oidcClientId: 'app', oidcClientSecret: 'made-up-secret' };

  it('in one process, a save waits for the one in the middle', async () => {
    const held = heldCheck();
    const { base, settings } = listen({ checkOidc: held.check });
    const first = save(base, SIGN_IN);
    await vi.waitFor(() => expect(held.started).toHaveBeenCalled());
    let secondDone = false;
    const second = save(base, { knowledgeBaseDir: 'Docs' }).then((r) => ((secondDone = true), r));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondDone).toBe(false);
    expect(settings.sourceOf('knowledgeBaseDir')).toBe('unset');
    held.release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(settings.resolve('knowledgeBaseDir')).toBe('Docs');
  });

  it('a save that failed does not hold up the next', async () => {
    let fail = true;
    const { base } = listen({
      checkOidc: async () => {
        if (fail) throw new Error('provider exploded');
        return { outcome: 'verified' } as OidcCheck;
      },
    });
    expect((await save(base, SIGN_IN)).status).toBe(500);
    fail = false;
    expect((await save(base, { knowledgeBaseDir: 'Docs' })).status).toBe(200);
  });

  it("across server-workers, a save waits for the deployment's turn another worker holds", async () => {
    const locks = new InProcessKeyedLock();
    const asked: string[] = [];
    const turnOf =
      (name: string) =>
      <T,>(work: () => Promise<T>) => {
        asked.push(name);
        return locks.run(LOCKS.setupSave, ['deployment'], work);
      };
    const held = heldCheck();
    const a = listen({ checkOidc: held.check, oneSaveAtATime: turnOf('a') });
    const b = listen({ oneSaveAtATime: turnOf('b') });
    const first = save(a.base, SIGN_IN);
    await vi.waitFor(() => expect(held.started).toHaveBeenCalled());
    let secondDone = false;
    const second = save(b.base, { knowledgeBaseDir: 'Docs' }).then((r) => ((secondDone = true), r));
    await vi.waitFor(() => expect(asked).toEqual(['a', 'b']));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondDone).toBe(false);
    held.release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(b.settings.resolve('knowledgeBaseDir')).toBe('Docs');
  });
});

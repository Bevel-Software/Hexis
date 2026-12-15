import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';
import { AgentDescription } from '../../modules/agent-instructions/index.js';
import { DeploymentSettingsService } from '../../modules/settings/deployment-settings.service.js';
import { ADMIN_EMAIL, startPersonalPlatform, type Person, type PersonalPlatform } from './personal-platform.js';

const run = promisify(execFile);
const ROUTE = '/setup/agent-description';
const FORMER = 'Acme from the former file.\n<!-- kept out of what agents are told -->\nAsk sales first.\n';

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// Was pinned (see test-reports/agent-description.md); passes since the copy no
// longer runs as the services are built. What it was: the one copy of the former
// file runs as the services are built (`create-core-services.ts`, `void
// agentDescription.importOnce(() => readFormerDescriptionFile(...))`), and
// `readFormerDescriptionFile` checks out the default branch while the start-up
// phase is making that same checkout. The two collide (`git worktree add ...
// already exists`), the loser's rollback removes the workspace directory, and
// the start-up step "template-files" fails on the missing checkout: the first
// start does not come up, and the description is not copied (the claim is
// taken, so it never will be).
describe.skipIf(!PG_ADMIN_URL)('the first start of a deployment that kept mcp-description.md', () => {
  afterAll(() => dropScratchDatabases(), PG_TEST_TIMEOUT);

  it('comes up and copies the former text once, comments included', async () => {
    let p: PersonalPlatform | undefined;
    try {
      p = await startPersonalPlatform({ seeded: { 'mcp-description.md': FORMER } });
      const saved = await eventually('the copy', async () => {
        const got = await p!.admin.call('GET', ROUTE);
        return got.status === 200 && got.body.source ? got : null;
      });
      expect(saved.body.source).toBe(FORMER.trim());
      const told = await p.admin.withKey('GET', '/agent/instructions');
      expect(String(told.body.instructions)).toContain('Ask sales first.');
      expect(String(told.body.instructions)).not.toContain('kept out of what agents are told');
    } finally {
      await p?.stop();
    }
  }, PG_TEST_TIMEOUT);
});

/**
 * The admin's description of the deployment through the whole server: the
 * two routes behind the application's session and for admins only, and the
 * agent-facing instructions that read the setting and never the file. The
 * database is one whose copy already happened (the claim is taken before the
 * start), so the suite does not stand on the pinned first start above.
 */
describe.skipIf(!PG_ADMIN_URL)('the agent description through the whole server', () => {
  let p: PersonalPlatform;
  let member: Person;
  let base = '';
  let adminToken = '';

  beforeAll(async () => {
    const scratch = await openMigratedScratchDb('hexis_agent_description_server');
    await new DeploymentSettingsService(scratch.db, '', undefined, { env: {} }).recordIfAbsent('agentDescriptionImported', 'true', null);
    await scratch.close();
    p = await startPersonalPlatform({ databaseUrl: scratch.url, seeded: { 'mcp-description.md': FORMER } });
    member = await p.person('member@example.com', 'Mem Ber');
    base = p.core.config.publicBackendUrl;
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: 'test-password' }),
    });
    adminToken = ((await login.json()) as { token: string }).token;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const asAdmin = (method: string, body?: unknown) =>
    fetch(`${base}/api${ROUTE}`, {
      method,
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('with the copy done, the file in the repository is not read: none is saved and agents are told the platform text alone', async () => {
    expect((await p.admin.call('GET', ROUTE)).body).toEqual({ source: '' });
    const told = await p.admin.withKey('GET', '/agent/instructions');
    expect(told.status).toBe(200);
    expect(String(told.body.instructions)).not.toContain('Acme from the former file.');
  }, PG_TEST_TIMEOUT);

  it('an admin reads and saves, with no-store; a stale ifMatch is a 409 that saves nothing', async () => {
    const got = await asAdmin('GET');
    expect(got.status).toBe(200);
    expect(got.headers.get('cache-control')).toBe('no-store');
    const current = ((await got.json()) as { source: string }).source;

    const put = await asAdmin('PUT', { source: 'Edited by the admin.\n<!-- a note -->', ifMatch: current });
    expect(put.status).toBe(200);
    expect(put.headers.get('cache-control')).toBe('no-store');
    expect(await put.json()).toEqual({ source: 'Edited by the admin.\n<!-- a note -->' });

    const stale = await p.admin.call('PUT', ROUTE, { source: 'Stale.', ifMatch: current });
    expect(stale.status).toBe(409);
    expect(stale.body.kind).toBe('description-changed');
    expect(String(stale.body.error)).toMatch(/Somebody else changed the description/);
    expect((await p.admin.call('GET', ROUTE)).body.source).toBe('Edited by the admin.\n<!-- a note -->');

    const told = await p.admin.withKey('GET', '/agent/instructions');
    expect(String(told.body.instructions)).toContain('Edited by the admin.');
    expect(String(told.body.instructions)).not.toContain('a note');
  }, PG_TEST_TIMEOUT);

  it('refuses a body that is not text, and a description over 100,000 characters', async () => {
    for (const body of [{}, { source: 3 }, { source: 'x', ifMatch: 4 }, { source: null }]) {
      const res = await p.admin.call('PUT', ROUTE, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const long = await p.admin.call('PUT', ROUTE, { source: 'x'.repeat(100_001) });
    expect(long.status).toBe(400);
    expect(long.body.kind).toBe('description-too-long');
    expect((await p.admin.call('GET', ROUTE)).body.source).toBe('Edited by the admin.\n<!-- a note -->');
  }, PG_TEST_TIMEOUT);

  it('editing mcp-description.md in the repository changes nothing agents are told', async () => {
    const work = await mkdtemp(join(tmpdir(), 'agent-desc-clone-'));
    try {
      await run('git', ['clone', '-q', p.repository, work]);
      await writeFile(join(work, 'mcp-description.md'), 'Changed in the file.\n');
      await run('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'edit the former file']);
      await run('git', ['-C', work, 'push', '-q', 'origin', 'HEAD:main']);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    const told = await p.admin.withKey('GET', '/agent/instructions');
    expect(String(told.body.instructions)).not.toContain('Changed in the file.');
    expect(String(told.body.instructions)).toContain('Edited by the admin.');
  }, PG_TEST_TIMEOUT);

  it('a blank clears it, and agents are then told the platform text alone', async () => {
    const res = await p.admin.call('PUT', ROUTE, { source: '  ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ source: '' });
    const told = await p.admin.withKey('GET', '/agent/instructions');
    expect(String(told.body.instructions)).not.toContain('Edited by the admin.');
  }, PG_TEST_TIMEOUT);

  it('a member is refused with 403; a connection key and no session are refused before the route, and nothing changes', async () => {
    await p.admin.call('PUT', ROUTE, { source: 'Only admins.' });
    for (const [who, get, put] of [
      ['member', () => member.call('GET', ROUTE), () => member.call('PUT', ROUTE, { source: 'By a member.' })],
      ['admin key', () => p.admin.withKey('GET', ROUTE), () => p.admin.withKey('PUT', ROUTE, { source: 'By a key.' })],
      ['member key', () => member.withKey('GET', ROUTE), () => member.withKey('PUT', ROUTE, { source: 'By a key.' })],
      [
        'no session',
        () => fetch(`${base}/api${ROUTE}`).then(async (r) => ({ status: r.status, body: {} })),
        () =>
          fetch(`${base}/api${ROUTE}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'Anon.' }) }).then(
            async (r) => ({ status: r.status, body: {} }),
          ),
      ],
    ] as const) {
      const g = await get();
      const u = await put();
      if (who === 'member') {
        expect(g.status, who).toBe(403);
        expect(u.status, who).toBe(403);
      } else {
        expect(g.status, who).toBe(401);
        expect(u.status, who).toBe(401);
      }
      expect(JSON.stringify(g.body), who).not.toContain('Only admins.');
    }
    expect((await p.admin.call('GET', ROUTE)).body.source).toBe('Only admins.');
  }, PG_TEST_TIMEOUT);

  it('a restart does not copy the former file again', async () => {
    await p.admin.call('PUT', ROUTE, { source: '' });
    // The claim is in the database: a fresh service on it never copies.
    let asked = 0;
    await new AgentDescription(p.core.settings).importOnce(async () => {
      asked += 1;
      return FORMER;
    });
    expect(asked).toBe(0);
    expect((await p.admin.call('GET', ROUTE)).body.source).toBe('');
  }, PG_TEST_TIMEOUT);
});

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';

/**
 * Spaces through the whole server: HTTP, the agent tools, real git and a
 * scratch Postgres.
 *
 * A deployment that had one repository starts with its folders as spaces. A
 * space "Kept by Hexis" gets a repository of its own, and from then on an
 * agent reads and writes it by its space path on the default branch, the
 * change lands in that repository and not in the first, and its files become
 * nodes.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';

/** `check` until it answers something, for up to `ms`. */
async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function startPlatform() {
  const root = await mkdtemp(join(tmpdir(), 'spaces-whole-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await cp(defaultKbTemplateDir(), seed, { recursive: true });
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '# Guide\n');
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const backupsRoot = join(root, 'backups');
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_spaces_whole'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot,
    spillRoot: join(root, 'spills'), agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'spaces-whole-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'spaces-whole-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  // With the boot: the startup phase, then the first spaces.
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'spaces-whole-test');

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  const tool = async (name: string, body: unknown) => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  /** A file of a repository's default branch as git holds it, or null. */
  const committed = (repositoryDir: string, path: string) =>
    run('git', ['show', `main:${path}`], { cwd: repositoryDir }).then((r) => r.stdout, () => null);
  return { call, tool, core, repository, backupsRoot, committed };
}

type Space = { id: string; name: string; app: string; source: string; repositoryKey: string; defaultBranch: string; folder: string };

describe.skipIf(!PG_ADMIN_URL)('spaces through the whole server', () => {
  it(
    'starts with the folders of the one repository as spaces, named after them',
    async () => {
      const p = await startPlatform();
      const res = await p.call('GET', '/spaces');
      expect(res.status).toBe(200);
      expect(res.body.mayManage).toBe(true);
      const spaces = res.body.spaces as Space[];
      expect(spaces.map((s) => `${s.app}:${s.name}`).sort()).toEqual(['knowledge:KnowledgeBase', 'skills:Plugins', 'skills:Skills']);
      for (const space of spaces) {
        expect(space).toMatchObject({ source: 'first', repositoryKey: 'primary', defaultBranch: 'main', folder: space.name });
      }
      // The nodes follow: the seeded page is a node of the knowledge space.
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      const nodes = new DbNodeStore(p.core.db);
      const page = await eventually('the node of the seeded page', () => nodes.byPath(knowledge.id, 'Guide.md'));
      expect(page).toMatchObject({ kind: 'page', content: '# Guide\n' });

      // And they follow a save: the page an agent changes is the node's content once its commit is made.
      const saved = await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/Guide.md`, content: '# Guide\n\nRead me first.\n', mode: 'overwrite' });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      await eventually('the node of the changed page', async () =>
        (await nodes.byPath(knowledge.id, 'Guide.md'))?.content === '# Guide\n\nRead me first.\n',
      );
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'keeps a new space in a repository of its own, which an agent reads and writes by its space path',
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const space = made.body.space as Space;
      expect(space).toMatchObject({ source: 'hexis', repositoryKey: 'team-handbook', defaultBranch: '~team-handbook~main', folder: '' });
      const kept = join(p.backupsRoot, 'managed-repositories', 'team-handbook', 'knowledge-base.git');
      // The person who made it owns it.
      expect(await p.committed(kept, 'access.md')).toContain('<admin@example.com>');

      // It is listed, and at the repository root for an agent, once its repository is open on this server.
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name)).toContain('Team Handbook');
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });

      // Written by its space path, on the default branch.
      const path = `${KB}/Team Handbook/Welcome.md`;
      const written = await p.tool('write_file', { branch: 'main', path, content: '# Welcome\n' });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      const read = await p.tool('read_file', { branch: 'main', path });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.body.content).toBe('# Welcome\n');
      const listed = await p.tool('list_files', { branch: 'main', path: `${KB}/Team Handbook` });
      expect(listed.body.path).toBe(`${KB}/Team Handbook`);
      expect((listed.body.entries as Array<{ name: string }>).map((e) => e.name).sort()).toEqual(['Welcome.md', 'access.md']);

      // The change lands in the space's repository, and not in the first.
      expect(await eventually('the commit in the space repository', () => p.committed(kept, 'Welcome.md'))).toBe('# Welcome\n');
      expect(await p.committed(p.repository, 'Team Handbook/Welcome.md')).toBeNull();
      expect(await p.committed(p.repository, 'Welcome.md')).toBeNull();

      // Its file is a node, with nobody asking for it: the nodes follow the commit.
      const nodes = new DbNodeStore(p.core.db);
      const node = await eventually('the node of the new page', () => nodes.byPath(space.id, 'Welcome.md'));
      expect(node).toMatchObject({ kind: 'page', content: '# Welcome\n' });

      // "Sync now" answers the space.
      const synced = await p.call('POST', `/spaces/${space.id}/sync`);
      expect(synced.status, JSON.stringify(synced.body)).toBe(200);
      expect((synced.body.space as Space).id).toBe(space.id);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'lists and serves a skill kept in a Skills & Tools space of another repository, wherever in the space it is',
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'skills', name: 'Field Skills' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const space = made.body.space as Space;
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Field Skills');
      });

      // No fixed folders: a skill is any folder with a SKILL.md.
      const folder = `${KB}/Field Skills/onsite/site-visit`;
      const skillMd = '---\nname: site-visit\ndescription: Prepare a site visit.\n---\n\nBring the checklist.\n';
      const written = await p.tool('write_file', { branch: 'main', path: `${folder}/SKILL.md`, content: skillMd });
      expect(written.status, JSON.stringify(written.body)).toBe(200);

      // Listed for the browser, under the path an agent passes back to the file tools.
      const found = await eventually('the skill in the catalogue', async () => {
        const res = await p.call('GET', '/skills');
        return (res.body.skills as Array<{ name: string; path: string }> | undefined)?.find((s) => s.name === 'site-visit');
      });
      expect(found.path).toBe('Field Skills/onsite/site-visit');
      // One space's skills, and nothing for an id no space has.
      const ofSpace = (await p.call('GET', `/skills?space=${space.id}`)).body.skills as Array<{ name: string }>;
      expect(ofSpace.map((s) => s.name)).toEqual(['site-visit']);
      const ofNone = (await p.call('GET', '/skills?space=00000000-0000-4000-8000-000000000000')).body.skills as unknown[];
      expect(ofNone).toEqual([]);

      // And loaded by an agent by its name.
      const loaded = await p.tool('get_skill', { name: 'site-visit' });
      expect(loaded.status, JSON.stringify(loaded.body)).toBe(200);
      expect(JSON.stringify(loaded.body)).toContain('Bring the checklist.');
      const read = await p.tool('read_file', { branch: 'main', path: `${KB}/${found.path}/SKILL.md` });
      expect(read.body.content).toBe(skillMd);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'removes a space kept by Hexis: it is gone for people and agents, stays in the bin, and its name is free for a new space',
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const space = made.body.space as Space;
      const atRoot = async (name: string) => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === name);
      };
      await eventually('the space at the repository root', () => atRoot('Team Handbook'));
      const path = `${KB}/Team Handbook/Welcome.md`;
      const written = await p.tool('write_file', { branch: 'main', path, content: '# Welcome\n' });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      const kept = join(p.backupsRoot, 'managed-repositories', 'team-handbook', 'knowledge-base.git');
      expect(await eventually('the commit in the space repository', () => p.committed(kept, 'Welcome.md'))).toBe('# Welcome\n');

      const removed = await p.call('DELETE', `/spaces/${space.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(204);
      // Gone from the list, and from the repository root an agent sees.
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name)).not.toContain('Team Handbook');
      await eventually('the space gone from the repository root', async () => !(await atRoot('Team Handbook')));
      // In the bin: its content is still on this server.
      expect(await p.committed(kept, 'Welcome.md')).toBe('# Welcome\n');
      // Removing it again finds nothing.
      expect((await p.call('DELETE', `/spaces/${space.id}`)).status).toBe(404);

      // A new space takes the name, with a repository of its own and none of the old content.
      const again = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      const fresh = again.body.space as Space;
      expect(fresh.id).not.toBe(space.id);
      expect(fresh).toMatchObject({ source: 'hexis', repositoryKey: 'team-handbook-2', defaultBranch: '~team-handbook-2~main' });
      await eventually('the new space at the repository root', () => atRoot('Team Handbook'));
      const listed = await eventually('the files of the new space', async () => {
        const res = await p.tool('list_files', { branch: 'main', path: `${KB}/Team Handbook` });
        return res.status === 200 ? (res.body.entries as Array<{ name: string }>) : null;
      });
      expect(listed.map((entry) => entry.name)).toEqual(['access.md']);
      const rewritten = await p.tool('write_file', { branch: 'main', path, content: '# Welcome back\n' });
      expect(rewritten.status, JSON.stringify(rewritten.body)).toBe(200);
      const keptAgain = join(p.backupsRoot, 'managed-repositories', 'team-handbook-2', 'knowledge-base.git');
      expect(await eventually('the commit in the new repository', () => p.committed(keptAgain, 'Welcome.md'))).toBe('# Welcome back\n');
      expect(await p.committed(kept, 'Welcome.md')).toBe('# Welcome\n');
    },
    PG_TEST_TIMEOUT,
  );
});

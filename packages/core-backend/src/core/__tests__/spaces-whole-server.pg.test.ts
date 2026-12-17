import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import AdmZip from 'adm-zip';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultStarterPacksDir,
  type CorePorts,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { DbSpaceStore } from '../../modules/spaces/index.js';
import { DbPrincipalStore } from '../../modules/access-index/index.js';
import { seedExistingDeployment, seedNewDeployment } from '../../__tests__/existing-deployment.js';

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
/**
 * The pages these tests write carry their ids: a Markdown file without one
 * is given one by the platform (D87), in a commit of its own, which would
 * race with what a test reads back.
 */
const WELCOME = '---\nid: welcome\n---\n# Welcome\n';
const WELCOME_BACK = '---\nid: welcome-back\n---\n# Welcome back\n';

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

/**
 * `keptByHexis`: the first repository is one Hexis keeps (no address in the
 * settings), its bare repository put where the platform keeps it before the
 * start; otherwise it is on a host, the bare repository in a temp folder.
 * `newDeployment`: none of the old template's folders (D114), so no space.
 */
async function startPlatform(
  seeded: Record<string, string> = {},
  opts: { keptByHexis?: boolean; newDeployment?: boolean; kbStartupSteps?: CorePorts['kbStartupSteps']; onCore?: (core: Awaited<ReturnType<typeof createCoreServices>>) => void } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'spaces-whole-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  if (opts.newDeployment) await seedNewDeployment(seed);
  else await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  if (!opts.newDeployment) await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  for (const [file, text] of Object.entries(seeded)) {
    await mkdir(dirname(join(seed, file)), { recursive: true });
    await writeFile(join(seed, file), text);
  }
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);
  if (opts.keptByHexis) {
    await mkdir(join(root, 'backups', 'managed-repository'), { recursive: true });
    await run('git', ['clone', '-q', '--bare', seed, join(root, 'backups', 'managed-repository', 'knowledge-base.git')]);
  }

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
     agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'spaces-whole-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: opts.keptByHexis ? '' : repository, kbDirName: KB, gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'spaces-whole-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: opts.keptByHexis ? { DEFAULT_BRANCH: 'main' } : { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false, ...(opts.kbStartupSteps ? { kbStartupSteps: opts.kbStartupSteps } : {}) });
  opts.onCore?.(core);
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
  /**
   * Every change the platform queued is committed and pushed. Each space's
   * access.md files are a change of their own, so one being on the host does
   * not say the others are: a commit made on the host before they land is refused.
   */
  const settled = () =>
    eventually('every queued change applied', async () =>
      ((await core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n === 0,
    );
  return { call, tool, core, repository, backupsRoot, committed, settled, baseUrl, token };
}

type Space = { id: string; name: string; app: string; source: string; repositoryKey: string; defaultBranch: string; folder: string };

describe.skipIf(!PG_ADMIN_URL)('spaces through the whole server', () => {
  it('resolves the default plain name before a tool opens its branch', async () => {
    const p = await startPlatform();
    const status = await p.tool('branch_status', { branch: 'main' });
    expect(status.status, JSON.stringify(status.body)).toBe(200);
    expect(status.body).toMatchObject({ branch: 'main', isProtected: true, hasRemote: true });
    expect(p.core.kb.landingBranch).toBe('~primary~main');
    // The service accepts references, not the plain name the tool caller used.
    await expect(p.core.workspaceService.getOrCreateForBranch('main')).rejects.toThrow();
    expect((await p.core.workspaceService.getOrCreateForBranch('~primary~main')).id).toBe('~primary~main');
  }, PG_TEST_TIMEOUT);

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
        // The first repository is on a host here (a bare repository in a temp folder): its spaces are mirrors.
        expect(space).toMatchObject({ source: 'mirror', repositoryKey: 'primary', defaultBranch: '~primary~main', folder: space.name });
      }
      // The nodes follow: the seeded page is a node of the knowledge space.
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      const nodes = new DbNodeStore(p.core.db);
      const page = await eventually('the node of the seeded page', () => nodes.byPath(knowledge.id, 'Guide.md'));
      expect(page).toMatchObject({ kind: 'page', publicId: 'guide', content: '---\nid: guide\n---\n# Guide\n' });
    },
    PG_TEST_TIMEOUT,
  );

  // b9c99e07e: the file's own node does not hold the id it had (D87).
  it(
    'a page saved without its id gets the same id back',
    async () => {
      const p = await startPlatform();
      const res = await p.call('GET', '/spaces');
      expect(res.status).toBe(200);
      expect(res.body.mayManage).toBe(true);
      const spaces = res.body.spaces as Space[];
      expect(spaces.map((s) => `${s.app}:${s.name}`).sort()).toEqual(['knowledge:KnowledgeBase', 'skills:Plugins', 'skills:Skills']);
      for (const space of spaces) {
        // The first repository is on a host here (a bare repository in a temp folder): its spaces are mirrors.
        expect(space).toMatchObject({ source: 'mirror', repositoryKey: 'primary', defaultBranch: '~primary~main', folder: space.name });
      }
      // The nodes follow: the seeded page is a node of the knowledge space.
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      const nodes = new DbNodeStore(p.core.db);
      const page = await eventually('the node of the seeded page', () => nodes.byPath(knowledge.id, 'Guide.md'));
      expect(page).toMatchObject({ kind: 'page', publicId: 'guide', content: '---\nid: guide\n---\n# Guide\n' });

      // And they follow a save: the page an agent changes is the node's content once its commit is made.
      const saved = await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/Guide.md`, content: '# Guide\n\nRead me first.\n', mode: 'overwrite' });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      // The node keeps the page's id through the save (D87).
      const changed = await eventually('the node of the changed page, with its id', async () => {
        const node = await nodes.byPath(knowledge.id, 'Guide.md');
        return node?.content?.includes('Read me first.') && node.publicId ? node : null;
      });
      expect(changed.publicId).toBe('guide');
      expect(changed.content).toBe('---\nid: guide\n---\n# Guide\n\nRead me first.\n');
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
      // The person who made it owns it: a rule on the space, and no file.
      expect((await p.core.accessRules.snapshot()).rules.filter((rule) => rule.node.id === space.id)).toMatchObject([
        { verb: 'owner', deny: false, principal: { kind: 'person', email: 'admin@example.com' } },
      ]);
      expect(await p.committed(kept, 'access.md')).toBeNull();

      // It is listed, and at the repository root for an agent, once its repository is open on this server.
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name)).toContain('Team Handbook');
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });

      // Written by its space path, on the default branch.
      const path = `${KB}/Team Handbook/Welcome.md`;
      const written = await p.tool('write_file', { branch: 'main', path, content: WELCOME });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      const read = await p.tool('read_file', { branch: 'main', path });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.body.content).toBe(WELCOME);
      const listed = await p.tool('list_files', { branch: 'main', path: `${KB}/Team Handbook` });
      expect(listed.body.path).toBe(`${KB}/Team Handbook`);
      // The creator's rule on the space is mirrored as its access.md (C20, D115), beside the page.
      const both = await eventually('access.md beside the page', async () => {
        const again = await p.tool('list_files', { branch: 'main', path: `${KB}/Team Handbook` });
        const names = (again.body.entries as Array<{ name: string }> | undefined)?.map((e) => e.name).sort();
        return names?.includes('access.md') ? names : null;
      });
      expect(both).toEqual(['Welcome.md', 'access.md']);

      // The change lands in the space's repository, and not in the first.
      expect(await eventually('the commit in the space repository', () => p.committed(kept, 'Welcome.md'))).toBe(WELCOME);
      expect(await p.committed(p.repository, 'Team Handbook/Welcome.md')).toBeNull();
      expect(await p.committed(p.repository, 'Welcome.md')).toBeNull();

      // Its file is a node, with nobody asking for it: the nodes follow the commit.
      const nodes = new DbNodeStore(p.core.db);
      const node = await eventually('the node of the new page', () => nodes.byPath(space.id, 'Welcome.md'));
      expect(node).toMatchObject({ kind: 'page', content: WELCOME });

      // "Sync now" answers the space.
      const synced = await p.call('POST', `/spaces/${space.id}/sync`);
      expect(synced.status, JSON.stringify(synced.body)).toBe(200);
      expect((synced.body.space as Space).id).toBe(space.id);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'an agent makes a space with create_space and writes into it at once',
    async () => {
      const p = await startPlatform();
      const made = await p.tool('create_space', { name: 'Made By Agent', app: 'knowledge' });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      expect(made.body).toMatchObject({ path: `${KB}/Made By Agent`, repository: null });
      const path = `${String(made.body.path)}/Welcome.md`;
      const written = await p.tool('write_file', { branch: 'main', path, content: WELCOME });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      expect((await p.tool('read_file', { branch: 'main', path })).body.content).toBe(WELCOME);
      expect((await p.tool('get_access', { path: String(made.body.path) })).body).toMatchObject({ mayChange: true });
      // The same refusals as in the app.
      expect(await p.tool('create_space', { name: 'made by agent', app: 'skills' })).toMatchObject({ status: 409, body: { kind: 'space-name-taken' } });
      expect(await p.tool('create_space', { name: 'Other', app: 'knowledge', repository: 'acme/kb' })).toMatchObject({ status: 404, body: { kind: 'repository-not-connected' } });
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
      // Written over nodes, a Markdown file carries its id from its first save (f47a75533).
      expect(read.body.content).toBe(skillMd.replace('---\n', '---\nid: site-visit\n'));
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
      const written = await p.tool('write_file', { branch: 'main', path, content: WELCOME });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      const kept = join(p.backupsRoot, 'managed-repositories', 'team-handbook', 'knowledge-base.git');
      expect(await eventually('the commit in the space repository', () => p.committed(kept, 'Welcome.md'))).toBe(WELCOME);

      const removed = await p.call('DELETE', `/spaces/${space.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(204);
      // Gone from the list, and from the repository root an agent sees.
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name)).not.toContain('Team Handbook');
      await eventually('the space gone from the repository root', async () => !(await atRoot('Team Handbook')));
      // In the bin: its content is still on this server.
      expect(await p.committed(kept, 'Welcome.md')).toBe(WELCOME);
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
      expect(listed.map((entry) => entry.name)).toEqual([]);
      const rewritten = await p.tool('write_file', { branch: 'main', path, content: WELCOME_BACK });
      expect(rewritten.status, JSON.stringify(rewritten.body)).toBe(200);
      const keptAgain = join(p.backupsRoot, 'managed-repositories', 'team-handbook-2', 'knowledge-base.git');
      expect(await eventually('the commit in the new repository', () => p.committed(keptAgain, 'Welcome.md'))).toBe(WELCOME_BACK);
      expect(await p.committed(kept, 'Welcome.md')).toBe(WELCOME);
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * Roles and groups through the whole server: the start brings them over from
 * the files an older release kept, and from then on they are nodes in the
 * database, read and changed through the Roles routes and the file tools.
 */
describe.skipIf(!PG_ADMIN_URL)('roles and groups through the whole server', () => {
  it(
    'brings the roles over at the start, serves and changes them at Nodes/…, and keeps the index of them',
    async () => {
      const p = await startPlatform();
      type Roster = { roles: Array<{ canonical: string; members: string[]; groups: string[] }> };
      const admin = async () => ((await p.call('GET', '/access/roles')).body as Roster).roles.find((r) => r.canonical === 'admin')!;
      // The seed's roles file named the admin: the start made the Admin role of it.
      expect((await admin()).members).toEqual(['admin@example.com']);

      // An agent of the admin's finds roles and groups beside the spaces, and reads one as text.
      const root = await p.tool('list_files', { branch: 'main', path: KB });
      expect((root.body.entries as Array<{ name: string }>).map((e) => e.name)).toContain('Nodes');
      const read = await p.tool('read_file', { branch: 'main', path: `${KB}/Nodes/role/admin` });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.body.content).toBe('name: Admin\nmembers:\n  - admin@example.com\n');

      // It makes a group, and gives Admin to it: both apply at once.
      const made = await p.tool('write_file', {
        branch: 'main', path: `${KB}/Nodes/group/field-team`, content: 'name: Field Team\nmembers:\n  - fay@example.com\n', mode: 'create',
      });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const given = await p.tool('edit_file', {
        branch: 'main', path: `${KB}/Nodes/role/admin`, old_string: '  - admin@example.com\n', new_string: '  - admin@example.com\n  - group:field team\n',
      });
      expect(given.status, JSON.stringify(given.body)).toBe(200);
      expect(await admin()).toMatchObject({ members: ['admin@example.com'], groups: ['field team'] });
      expect(await p.core.accessControl.isAdmin('fay@example.com')).toBe(true);

      // The same save wrote the index: the group, its member, and the group as a member of the role.
      const index = new DbPrincipalStore(p.core.db);
      const group = (await index.find({ kind: 'group', name: 'Field Team' }))!;
      expect((await index.membersOf(group.id)).map((m) => m.email)).toEqual(['fay@example.com']);
      const role = (await index.find({ kind: 'role', name: 'Admin' }))!;
      expect((await index.membersOf(role.id)).map((m) => m.email ?? `${m.kind}/${m.name}`).sort()).toEqual(['admin@example.com', 'group/Field Team']);

      // Named on a draft, a write applies at once all the same (D117), and the root of the draft lists Nodes.
      const draft = await p.tool('create_branch', { branch: 'main', name: 'admin/draft' });
      expect(draft.status, JSON.stringify(draft.body)).toBe(200);
      const draftName = (draft.body.branch as { name: string }).name;
      const draftRoot = await p.tool('list_files', { branch: draftName, path: KB });
      expect((draftRoot.body.entries as Array<{ name: string }>).map((e) => e.name)).toContain('Nodes');
      const onDraft = await p.tool('write_file', {
        branch: draftName, path: `${KB}/Nodes/group/field-team`, content: 'name: Field Team\nmembers:\n  - fay@example.com\n  - gil@example.com\n', mode: 'overwrite',
      });
      expect(onDraft.status, JSON.stringify(onDraft.body)).toBe(200);
      expect(String(onDraft.body.note)).toMatch(/applies at once/);
      expect((await p.core.rolesGroups.current()).groups.find((g) => g.name === 'Field Team')?.members).toEqual(['fay@example.com', 'gil@example.com']);
      await p.tool('write_file', {
        branch: 'main', path: `${KB}/Nodes/group/field-team`, content: 'name: Field Team\nmembers:\n  - fay@example.com\n', mode: 'overwrite',
      });
      // And a role is not made by an agent.
      const newRole = await p.tool('write_file', {
        branch: 'main', path: `${KB}/Nodes/role/phoenix`, content: 'name: Phoenix\nmembers:\n  - p@example.com\n', mode: 'create',
      });
      expect(newRole.status).toBe(422);
      expect((await p.core.rolesGroups.current()).groups.map((g) => [g.name, g.members])).toEqual([['Field Team', ['fay@example.com']]]);

      // The file the roles came from is left as it was, and is an ordinary file now.
      expect(await p.committed(p.repository, 'roles.yaml')).toBe('roles:\n  Admin:\n    - admin@example.com\n');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'brings the rules of a space in from its access.md files once, and from then on keeps them in the database',
    async () => {
      const FAY = 'fay@example.com';
      const ZED = 'zed@example.com';
      const p = await startPlatform({
        'groups.yaml': `groups:\n  Field Team:\n    - ${FAY}\n`,
        'KnowledgeBase/access.md': '---\n---\nread:\n  - group/Field Team\nwrite:\n  - Admin\n',
      });
      const knowledge = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'KnowledgeBase')!;
      const guide = 'KnowledgeBase/Guide.md';
      const access = p.core.accessControl;
      const rulesOfSpace = async () => (await p.core.accessRules.snapshot()).rules.filter((rule) => rule.node.id === knowledge.id);
      const imports = async () => (await p.core.accessRules.changes({ nodeId: knowledge.id, limit: 500 })).filter((c) => c.action === 'import').length;

      // Imported: the file's rules are rows on the space, and they decide.
      await eventually('the rules of the space', async () => (await rulesOfSpace()).length > 0);
      expect(await access.canRead('~primary~main', FAY, guide)).toBe(true);
      expect(await access.canRead('~primary~main', ZED, guide)).toBe(false);
      const imported = await imports();
      expect(imported).toBeGreaterThan(0);

      // A grant through the route applies at once and is recorded.
      const nodes = new DbNodeStore(p.core.db);
      const page = await eventually('the node of the page', () => nodes.byPath(knowledge.id, 'Guide.md'));
      const granted = await p.call('POST', '/workspace/~primary~main/access/grant', {
        path: `${KB}/${guide}`, kind: 'file', verb: 'read', principal: { kind: 'user', email: ZED, displayName: 'Zed' },
      });
      expect(granted.status, JSON.stringify(granted.body)).toBe(200);
      expect(await access.canRead('~primary~main', ZED, guide)).toBe(true);
      const record = await p.call('GET', `/access/changes?node=${page.id}`);
      expect(record.status).toBe(200);
      expect(record.body.changes).toMatchObject([{ action: 'grant', verb: 'read', principalEmail: ZED, before: [], after: ['read'] }]);

      // A group that is renamed keeps its rules.
      const renamed = await p.call('PATCH', '/admin/groups/field%20team', { newDisplayName: 'Field Crew' });
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      expect(await access.canRead('~primary~main', FAY, guide)).toBe(true);
      expect((await p.core.accessRules.ruleCounts()).filter((c) => c.kind === 'group')).toEqual([{ kind: 'group', name: 'Field Crew', rules: 1 }]);
    },
    PG_TEST_TIMEOUT,
  );

  // The host's commit is made after the generated file reached the host. Made while the mirror's
  // commit is still unpushed, the two diverge and the host's commit is not synced in (reported, not
  // pinned here: it depends on timing).
  it(
    'syncs in a commit on the git host that changes an access.md, imports nothing from it, and writes the generated file back',
    async () => {
      const FAY = 'fay@example.com';
      const p = await startPlatform({
        'groups.yaml': `groups:\n  Field Team:\n    - ${FAY}\n`,
        'KnowledgeBase/access.md': '---\n---\nread:\n  - group/Field Team\nwrite:\n  - Admin\n',
      });
      const knowledge = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'KnowledgeBase')!;
      const guide = 'KnowledgeBase/Guide.md';
      const access = p.core.accessControl;
      const nodes = new DbNodeStore(p.core.db);
      const rulesOfSpace = async () => (await p.core.accessRules.snapshot()).rules.filter((rule) => rule.node.id === knowledge.id);
      const imports = async () => (await p.core.accessRules.changes({ nodeId: knowledge.id, limit: 500 })).filter((c) => c.action === 'import').length;
      await eventually('the rules of the space', async () => (await rulesOfSpace()).length > 0);
      const imported = await imports();
      await eventually('the generated access.md on the git host', async () =>
        (await p.committed(p.repository, 'KnowledgeBase/access.md'))?.includes(`folder: ${knowledge.id}`),
      );

      // An access.md committed afterwards changes nothing: the space is not imported again.
      const before = await rulesOfSpace();
      await p.settled();
      await run('git', ['clone', '-q', p.repository, 'later'], { cwd: join(p.repository, '..') });
      const later = join(p.repository, '..', 'later');
      await writeFile(join(later, 'KnowledgeBase/access.md'), '---\n---\nread:\n  - everyone\n');
      await writeFile(join(later, 'KnowledgeBase/Later.md'), '---\nid: later\n---\n# Later\n');
      await run('git', ['add', '.'], { cwd: later });
      await run('git', ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Open the space in its file'], { cwd: later });
      await run('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: later });
      // The server exchanges with the remote; the nodes then hold the commit's other file.
      // Its access.md is the generated one again soon after, so the other file is what is waited for.
      await eventually('the remote commit in the nodes', async () => {
        await p.call('POST', `/spaces/${knowledge.id}/sync`);
        return (await nodes.byPath(knowledge.id, 'Later.md'))?.content === '---\nid: later\n---\n# Later\n';
      });
      expect(await rulesOfSpace()).toEqual(before);
      expect(await imports()).toBe(imported);
      expect(await access.canRead('~primary~main', 'stranger@example.com', guide)).toBe(false);
      expect(await access.canRead('~primary~main', FAY, guide)).toBe(true);
      // The file people wrote is replaced by the generated one, on the git host too.
      await eventually('the generated access.md on the git host', async () => {
        const text = await p.committed(p.repository, 'KnowledgeBase/access.md');
        return text?.includes(`folder: ${knowledge.id}`) && !text.includes('everyone');
      });
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * Branches by their plain names (D112): an agent names a draft by its name
 * alone, whichever repository keeps it, and a version-control tool that takes
 * branches and no path takes the space its branches are in.
 */
describe.skipIf(!PG_ADMIN_URL)('branches of a space kept in a repository of its own, through the whole server', () => {
  it(
    'makes, writes, lists, reads and proposes a draft of the space by its plain name, and keeps a draft name in one repository',
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      const page = `${KB}/Team Handbook/Welcome.md`;
      const first = await p.tool('write_file', { branch: 'main', path: page, content: WELCOME });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      await eventually('the initial page on the remote', async () => (await p.committed(join(p.backupsRoot, 'managed-repositories', 'team-handbook', 'knowledge-base.git'), 'Welcome.md')) === WELCOME);

      // A draft of the space: forked in its repository, answered by its plain name.
      const draft = await p.tool('create_branch', { branch: 'main', name: 'admin/handbook-edit', space: 'Team Handbook' });
      expect(draft.status, JSON.stringify(draft.body)).toBe(200);
      const name = (draft.body.branch as { name: string; isProtected: boolean }).name;
      expect(name).not.toMatch(/^~/);
      expect(name).toContain('handbook-edit');

      // Written on the draft by its plain name: the name says the repository.
      const onDraft = await p.tool('write_file', { branch: name, path: page, content: '# Welcome, edited\n', mode: 'overwrite' });
      expect(onDraft.status, JSON.stringify(onDraft.body)).toBe(200);
      expect(String(onDraft.body.path)).toBe(page);
      const read = await p.tool('read_file', { branch: name, path: page });
      expect(read.body.content).toBe('# Welcome, edited\n');

      // Listed in the space's repository only, by plain names; protected ones say so.
      const ofSpace = await p.tool('list_branches', { space: 'Team Handbook' });
      expect(ofSpace.status, JSON.stringify(ofSpace.body)).toBe(200);
      const branches = ofSpace.body.branches as Array<{ name: string; isProtected?: boolean }>;
      expect(branches.map((b) => b.name)).toContain(name);
      expect(branches.map((b) => b.name)).toContain('main');
      expect(branches.every((b) => !b.name.startsWith('~'))).toBe(true);
      const everywhere = await p.tool('list_branches', {});
      expect(JSON.stringify(everywhere.body)).not.toContain('~team-handbook~');

      // A tool with branches and no path, in the space.
      const status = await p.tool('branch_status', { branch: name, space: 'Team Handbook' });
      expect(status.status, JSON.stringify(status.body)).toBe(200);
      expect(status.body).toMatchObject({ branch: name, base: 'main' });
      // The same draft named in a space of the first repository is refused: it is another repository's branch.
      const elsewhere = await p.tool('branch_status', { branch: name, space: 'KnowledgeBase' });
      expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(400);
      expect(elsewhere.body.kind).toBe('space-branch-mismatch');

      // Proposed into the space's default branch, named `main` in the space.
      const proposed = await p.tool('open_change_request', { sourceBranch: name, targetBranch: 'main', space: 'Team Handbook', title: 'Edit the welcome' });
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
      expect(JSON.stringify(proposed.body)).not.toContain('~team-handbook~');
      // Listed by its plain head and base, read in the space (a24ccda5b).
      const listedCrs = await p.tool('list_change_requests', { head: name, base: 'main', space: 'Team Handbook' });
      expect(listedCrs.status, JSON.stringify(listedCrs.body)).toBe(200);
      expect(JSON.stringify(listedCrs.body)).toContain('Edit the welcome');
      expect(JSON.stringify(listedCrs.body)).not.toContain('~team-handbook~');
      // The same base in the first repository's space lists none of it.
      const inFirst = await p.tool('list_change_requests', { base: 'main', space: 'KnowledgeBase' });
      expect(JSON.stringify(inFirst.body)).not.toContain('Edit the welcome');

      // A draft name is taken in one repository only.
      const twice = await p.tool('create_branch', { branch: 'main', name: 'admin/handbook-edit' });
      expect(twice.status, JSON.stringify(twice.body)).toBe(409);
      expect(twice.body.kind).toBe('branch-name-taken');
    },
    PG_TEST_TIMEOUT,
  );

  // Both repository defaults are qualified, so the first repository is not mistaken for the space.
  it(
    'makes a first-repository draft beside a space kept in a repository of its own, and does not take it as the space\'s',
    async () => {
      const p = await startPlatform();
      expect((await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' })).status).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      const page = `${KB}/Team Handbook/Welcome.md`;
      expect((await p.tool('write_file', { branch: 'main', path: page, content: WELCOME })).status).toBe(200);
      await eventually('the initial page on the remote', async () => (await p.committed(join(p.backupsRoot, 'managed-repositories', 'team-handbook', 'knowledge-base.git'), 'Welcome.md')) === WELCOME);
      // As in the test above: a draft of the space, written and proposed.
      const draft = await p.tool('create_branch', { branch: 'main', name: 'admin/handbook-edit', space: 'Team Handbook' });
      const name = (draft.body.branch as { name: string }).name;
      expect((await p.tool('write_file', { branch: name, path: page, content: WELCOME.replace('Welcome', 'Welcome, edited'), mode: 'overwrite' })).status).toBe(200);
      expect((await p.tool('open_change_request', { sourceBranch: name, targetBranch: 'main', space: 'Team Handbook', title: 'Edit' })).status).toBe(200);
      expect((await p.tool('create_branch', { branch: 'main', name: 'admin/handbook-edit' })).status).toBe(409);
      const kbDraft = await p.tool('create_branch', { branch: 'main', name: 'admin/kb-edit', space: 'KnowledgeBase' });
      expect(kbDraft.status, JSON.stringify(kbDraft.body)).toBe(200);
      const crossed = await p.tool('branch_status', { branch: (kbDraft.body.branch as { name: string }).name, space: 'Team Handbook' });
      expect(crossed.status, JSON.stringify(crossed.body)).toBeGreaterThanOrEqual(400);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'answers the path of list_file_changes of a page of the space as its space path',
    async () => {
      const p = await startPlatform();
      expect((await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' })).status).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      const page = `${KB}/Team Handbook/Welcome.md`;
      expect((await p.tool('write_file', { branch: 'main', path: page, content: WELCOME })).status).toBe(200);
      const changes = await eventually('the history of the page', async () => {
        const res = await p.tool('list_file_changes', { branch: 'main', path: page });
        return ((res.body.changes as unknown[] | undefined)?.length ?? 0) >= 1 ? res : null;
      });
      expect(String(changes.body.path)).toMatch(/^(knowledge-base\/)?Team Handbook\/Welcome\.md$/);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'answers branch_status of a draft of the space with no storage reference in it',
    async () => {
      const p = await startPlatform();
      expect((await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' })).status).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      expect((await p.tool('write_file', { branch: 'main', path: `${KB}/Team Handbook/Welcome.md`, content: WELCOME })).status).toBe(200);
      const draft = await p.tool('create_branch', { branch: 'main', name: 'admin/fork-base', space: 'Team Handbook' });
      const name = (draft.body.branch as { name: string }).name;
      const status = await p.tool('branch_status', { branch: name, space: 'Team Handbook' });
      expect(status.status, JSON.stringify(status.body)).toBe(200);
      expect(JSON.stringify(status.body)).not.toContain('~team-handbook~');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'answers the paths of a history tool of the space by its space path, and leaves a commit sha alone',
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      const page = `${KB}/Team Handbook/Welcome.md`;
      const one = await p.tool('write_file', { branch: 'main', path: page, content: '---\nid: welcome\n---\n# One\n' });
      expect(one.status, JSON.stringify(one.body)).toBe(200);
      // Committed before the next save, so the two are two commits.
      await eventually('the first commit of the page', async () => {
        const res = await p.tool('list_file_changes', { branch: 'main', path: page });
        return ((res.body.changes as unknown[] | undefined)?.length ?? 0) >= 1;
      });
      expect((await p.tool('write_file', { branch: 'main', path: page, content: '---\nid: welcome\n---\n# Two\n', mode: 'overwrite' })).status).toBe(200);

      let last: unknown = null;
      const changes = await eventually('the history of the page', async () => {
        const res = await p.tool('list_file_changes', { branch: 'main', path: page });
        last = res;
        return res.status === 200 && ((res.body.changes as unknown[] | undefined)?.length ?? 0) >= 2 ? res : null;
      }, 30_000).catch((err: Error) => {
        throw new Error(`${err.message}; last answer: ${JSON.stringify(last)}`);
      });
      expect(JSON.stringify(changes.body)).not.toContain('~team-handbook~');
      // Each commit of the page reads by its sha, which no space conversion touches.
      const read: string[] = [];
      for (const { sha } of changes.body.changes as Array<{ sha: string }>) {
        const at = await p.tool('read_file_at', { branch: 'main', path: page, at: sha });
        expect(at.status, JSON.stringify(at.body)).toBe(200);
        expect(String(at.body.path)).toMatch(/Welcome\.md$/);
        expect(JSON.stringify(at.body)).not.toContain('~team-handbook~');
        read.push(String(at.body.content));
      }
      expect(read.some((text) => text.includes('# One'))).toBe(true);
      expect(read.some((text) => text.includes('# Two'))).toBe(true);
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * The rules written back into the repository: a change through `set_access`
 * ends as a generated `access.md` committed on the default branch, writing
 * again commits nothing, and a folder moved on the git host keeps its rules.
 */
describe.skipIf(!PG_ADMIN_URL)('access.md written from the rules through the whole server', () => {
  const ZED = 'zed@example.com';
  /**
   * The commits that touched the folder granted to. The access mirror writes each space's root access.md once, as a change of
   * its own, whenever its job gets to it,
   * so a count of every commit depends on when that job ran.
   */
  const commitCount = async (repositoryDir: string) =>
    Number((await run('git', ['rev-list', '--count', 'main', '--', 'KnowledgeBase/Team'], { cwd: repositoryDir })).stdout.trim());

  it(
    'commits a generated access.md after a grant through set_access, and nothing more when written again',
    async () => {
      const p = await startPlatform({ 'KnowledgeBase/Team/Plan.md': '# Plan\n' });
      const knowledge = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'KnowledgeBase')!;
      const nodes = new DbNodeStore(p.core.db);
      const team = await eventually('the node of the folder', () => nodes.byPath(knowledge.id, 'Team'));

      const granted = await p.tool('set_access', { path: `${KB}/KnowledgeBase/Team`, action: 'grant', verb: 'write', principal: `Zed <${ZED}>` });
      expect(granted.status, JSON.stringify(granted.body)).toBe(200);
      expect(granted.body.changed).toBe(true);
      expect(await p.core.accessControl.canWrite('~primary~main', ZED, 'KnowledgeBase/Team/Plan.md')).toBe(true);
      // The record names the change.
      const record = (await p.core.accessRules.changes({ nodeId: team.id, limit: 10 }))[0];
      expect(record).toMatchObject({ action: 'grant', verb: 'write', principalEmail: ZED });

      const file = await eventually('the generated access.md', async () => {
        const text = await p.committed(p.repository, 'KnowledgeBase/Team/access.md');
        return text?.includes(ZED) ? text : null;
      });
      expect(file).toContain(`folder: ${team.id}\n`);
      expect(file).toMatch(new RegExp(`write:\\n  - Zed <${ZED.replace('.', '\\.')}>`));
      // get_access reads the same.
      const read = await p.tool('get_access', { path: `${KB}/KnowledgeBase/Team` });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.body.write).toContainEqual(expect.objectContaining({ principal: expect.stringContaining(`<${ZED}>`), from: 'this item' }));

      // Its own commit is read into the nodes, which asks for another write: that one commits nothing.
      const after = await commitCount(p.repository);
      await p.call('POST', `/spaces/${knowledge.id}/sync`);
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      await p.call('POST', `/spaces/${knowledge.id}/sync`);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      expect(await commitCount(p.repository)).toBe(after);
      expect(await p.committed(p.repository, 'KnowledgeBase/Team/access.md')).toBe(file);

      // A person's or an agent's write of an access.md is still refused at the lock.
      const written = await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/Team/access.md`, content: '---\n---\nread:\n  - everyone\n', mode: 'overwrite' });
      expect(written.status).toBeGreaterThanOrEqual(400);
      expect(written.status).toBeLessThan(500);
      expect(await p.committed(p.repository, 'KnowledgeBase/Team/access.md')).toBe(file);
      expect(await commitCount(p.repository)).toBe(after);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'keeps the rules of a folder moved on the git host and synced in',
    async () => {
      const p = await startPlatform({ 'KnowledgeBase/Team/Plan.md': '# Plan\n' });
      const knowledge = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'KnowledgeBase')!;
      const nodes = new DbNodeStore(p.core.db);
      const team = await eventually('the node of the folder', () => nodes.byPath(knowledge.id, 'Team'));
      const granted = await p.tool('set_access', { path: `${KB}/KnowledgeBase/Team`, action: 'grant', verb: 'write', principal: `Zed <${ZED}>` });
      expect(granted.status, JSON.stringify(granted.body)).toBe(200);
      await eventually('the generated access.md', async () => (await p.committed(p.repository, 'KnowledgeBase/Team/access.md'))?.includes(team.id));

      // Someone renames the folder on the git host; its access.md goes with it.
      await p.settled();
      await run('git', ['clone', '-q', p.repository, 'mover'], { cwd: join(p.repository, '..') });
      const mover = join(p.repository, '..', 'mover');
      await run('git', ['mv', 'KnowledgeBase/Team', 'KnowledgeBase/Crew'], { cwd: mover });
      await run('git', ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Rename Team to Crew'], { cwd: mover });
      await run('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: mover });

      const crew = await eventually('the moved folder in the nodes', async () => {
        await p.call('POST', `/spaces/${knowledge.id}/sync`);
        return nodes.byPath(knowledge.id, 'Crew');
      });
      // The same node, and with it the same rules.
      expect(crew.id).toBe(team.id);
      expect(await p.core.accessControl.canWrite('~primary~main', ZED, 'KnowledgeBase/Crew/Plan.md')).toBe(true);
      expect((await p.core.accessRules.snapshot()).rules.filter((rule) => rule.node.id === team.id)).toMatchObject([
        { verb: 'write', deny: false, principal: { kind: 'person', email: ZED } },
      ]);
      // The file stays where the folder is now, naming it.
      await eventually('the access.md of the moved folder', async () => (await p.committed(p.repository, 'KnowledgeBase/Crew/access.md'))?.includes(`folder: ${team.id}`));
      expect(await p.committed(p.repository, 'KnowledgeBase/Team/access.md')).toBeNull();
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * c4fe85ba9: the spaces a deployment older than spaces was given for its
 * folders are spaces like any other. Only the bin keeps the first repository.
 */
describe.skipIf(!PG_ADMIN_URL)('the spaces of a deployment older than spaces, through the whole server', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const rowOf = async (p: Awaited<ReturnType<typeof startPlatform>>, table: 'repositories' | 'spaces', column: 'key' | 'id', value: string) =>
    (await p.core.db.execute(sql`select * from ${sql.identifier(table)} where ${sql.identifier(column)} = ${value}`)).rows[0] as
      | Record<string, unknown>
      | undefined;

  it(
    'kept by Hexis: lists them as hexis, one changes app and back, one is removed and purged, and the first repository stays',
    async () => {
      const p = await startPlatform({}, { keptByHexis: true });
      const listed = (await p.call('GET', '/spaces')).body.spaces as Array<Space & { mirror: unknown }>;
      expect(listed.map((s) => `${s.app}:${s.name}`).sort()).toEqual(['knowledge:KnowledgeBase', 'skills:Plugins', 'skills:Skills']);
      for (const space of listed) {
        expect(space).toMatchObject({ source: 'hexis', repositoryKey: 'primary', defaultBranch: '~primary~main', folder: space.name, mirror: null });
      }
      expect(await rowOf(p, 'repositories', 'key', 'primary')).toMatchObject({ source: 'managed', url: null });

      // It changes its app, and back.
      const knowledge = listed.find((s) => s.name === 'KnowledgeBase')!;
      const moved = await p.call('PATCH', `/spaces/${knowledge.id}`, { app: 'skills' });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body.space).toMatchObject({ id: knowledge.id, app: 'skills', source: 'hexis' });
      const back = await p.call('PATCH', `/spaces/${knowledge.id}`, { app: 'knowledge' });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
      expect(back.body.space).toMatchObject({ app: 'knowledge' });

      // One is removed: gone from the list, its repository row and its folder still there.
      const plugins = listed.find((s) => s.name === 'Plugins')!;
      const removed = await p.call('DELETE', `/spaces/${plugins.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(204);
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name).sort()).toEqual(['KnowledgeBase', 'Skills']);
      expect(await rowOf(p, 'repositories', 'key', 'primary')).toBeDefined();
      const managed = join(p.backupsRoot, 'managed-repository', 'knowledge-base.git');
      expect(await p.committed(managed, 'Plugins/.gitkeep')).toBe('');

      // The bin is emptied 31 days on: the space is purged, the first repository is not.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * DAY });
      try {
        await p.core.spaces.bin.empty();
      } finally {
        vi.useRealTimers();
      }
      expect(await rowOf(p, 'spaces', 'id', plugins.id)).toBeUndefined();
      expect(await rowOf(p, 'repositories', 'key', 'primary')).toMatchObject({ source: 'managed' });
      expect(await p.committed(managed, 'KnowledgeBase/Guide.md')).toContain('# Guide');
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).map((s) => s.name).sort()).toEqual(['KnowledgeBase', 'Skills']);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'on a host: each space carries the mirror block, a sync direction of both is saved, and the five-minute check exchanges it',
    async () => {
      const p = await startPlatform();
      const listed = (await p.call('GET', '/spaces')).body.spaces as Array<Space & { mirror: Record<string, unknown> | null }>;
      expect(listed).toHaveLength(3);
      for (const space of listed) {
        expect(space).toMatchObject({ source: 'mirror', repositoryKey: 'primary' });
        expect(space.mirror).toMatchObject({ url: p.repository, branch: 'main', hasToken: false, syncDirection: 'hexis' });
      }
      const knowledge = listed.find((s) => s.name === 'KnowledgeBase')!;
      const both = await p.call('PATCH', `/spaces/${knowledge.id}`, { syncDirection: 'both' });
      expect(both.status, JSON.stringify(both.body)).toBe(200);
      expect((both.body.space as { mirror: unknown }).mirror).toMatchObject({ syncDirection: 'both' });
      expect(await rowOf(p, 'repositories', 'key', 'primary')).toMatchObject({ sync_direction: 'both' });
      // Every space of the repository says so: the setting is the repository's.
      for (const space of (await p.call('GET', '/spaces')).body.spaces as Array<{ mirror: unknown }>) {
        expect(space.mirror).toMatchObject({ syncDirection: 'both' });
      }

      // Someone commits on the host; the five-minute check brings it in.
      const work = await mkdtemp(join(tmpdir(), 'spaces-whole-host-'));
      stops.push(() => rm(work, { recursive: true, force: true }));
      await run('git', ['clone', '-q', p.repository, work]);
      await writeFile(join(work, 'KnowledgeBase', 'From the host.md'), '---\nid: from-the-host\n---\n# From the host\n');
      await run('git', ['add', '.'], { cwd: work });
      await run('git', ['-c', 'user.name=Host', '-c', 'user.email=host@example.com', 'commit', '-qm', 'From the host'], { cwd: work });
      await run('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: work });

      await p.core.spaces.sync.checkAll();
      const read = await eventually('the page from the host on the default branch', async () => {
        const res = await p.tool('read_file', { branch: 'main', path: `${KB}/KnowledgeBase/From the host.md` });
        return res.status === 200 ? res : null;
      });
      expect(JSON.stringify(read.body)).toContain('# From the host');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'after its Skills space is removed: what list_skills and the skill catalogue serve of the Skills folder',
    async () => {
      const p = await startPlatform({ 'Skills/brief-writer/SKILL.md': '---\nname: brief-writer\ndescription: Writes briefs.\n---\n# Brief writer\n' });
      const names = async () => {
        const tool = await p.tool('list_skills', {});
        const catalogue = await p.call('GET', '/skills');
        return { tool: JSON.stringify(tool.body).includes('brief-writer'), catalogue: JSON.stringify(catalogue.body).includes('brief-writer') };
      };
      await eventually('the skill listed while its space is there', async () => {
        const seen = await names();
        return seen.tool && seen.catalogue;
      });
      const skills = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'Skills')!;
      expect((await p.call('DELETE', `/spaces/${skills.id}`)).status).toBe(204);
      // Task question 5: neither serves them once the space is removed.
      const after = await names();
      // The files stay in the first repository's Skills folder, and its name stays taken while they are there.
      expect(await p.committed(p.repository, 'Skills/brief-writer/SKILL.md')).toContain('brief-writer');
      const again = await p.call('POST', '/spaces', { app: 'skills', name: 'Skills' });
      expect(again).toMatchObject({ status: 409, body: { kind: 'space-name-taken' } });
      expect(after).toEqual({ tool: false, catalogue: false });
    },
    PG_TEST_TIMEOUT,
  );
});

/** c4fe85ba9: a starter pack is offered while no space for the team exists, through its routes. */
describe.skipIf(!PG_ADMIN_URL)('the starter pack offer, through the whole server', () => {
  type Status = { offered: boolean; packs: Array<{ id: string; name: string }> };
  const REFUSED = 'This deployment already has a space, so starter pages are no longer offered.';

  it(
    'is offered with no space, still with a personal or a pack-named space, and no longer once a team space exists',
    async () => {
      const p = await startPlatform({}, { newDeployment: true });
      expect((await p.call('GET', '/spaces')).body.spaces).toEqual([]);
      const status = async () => (await p.call('GET', '/onboarding/starter-packs')).body as Status;
      const first = await status();
      expect(first.offered).toBe(true);
      const pack = first.packs.find((candidate) => candidate.id === 'sales')!;
      expect(pack).toBeDefined();

      // A personal space is its owner's alone.
      const personal = await p.call('POST', '/spaces/personal', { app: 'knowledge' });
      expect(personal.status, JSON.stringify(personal.body)).toBeLessThan(300);
      expect((await status()).offered).toBe(true);

      // A space with the name a pack gives its own is what an interrupted try left.
      const packNamed = await p.call('POST', '/spaces', { app: 'knowledge', name: pack.name });
      expect(packNamed.status, JSON.stringify(packNamed.body)).toBe(201);
      expect((await status()).offered).toBe(true);

      // A space for the team ends the offer, and the choice is refused.
      const team = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Handbook' });
      expect(team.status, JSON.stringify(team.body)).toBe(201);
      expect((await status()).offered).toBe(false);
      expect(await p.call('POST', '/onboarding/starter-pack', { id: 'sales' })).toEqual({ status: 409, body: { error: REFUSED } });
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'is not offered on a deployment older than spaces, whose seeded spaces are team spaces',
    async () => {
      const p = await startPlatform();
      expect(((await p.call('GET', '/spaces')).body.spaces as Space[]).length).toBe(3);
      expect(((await p.call('GET', '/onboarding/starter-packs')).body as Status).offered).toBe(false);
      expect(await p.call('POST', '/onboarding/starter-pack', { id: 'sales' })).toEqual({ status: 409, body: { error: REFUSED } });
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * Ignore rules start at a space's root (f8aadc176), and the platform's own
 * hide rules apply in every space (6a13f07e6): through the app's tree, a
 * folder download and the folder size the agent's download answers with, on
 * a default branch and on a draft. (`list_files` applies no ignore rule, by
 * design, so it is not used here.)
 */
describe.skipIf(!PG_ADMIN_URL)('ignore rules of a space, through the whole server', () => {
  type Tree = { name: string; relativePath: string; type: 'file' | 'directory'; children?: Tree[] };
  type Platform = Awaited<ReturnType<typeof startPlatform>>;
  const page = (id: string) => `---\nid: ${id}\n---\n# ${id}\n`;
  /** The workspace of a branch the tools name by `branch`: a plain draft name is a draft of the first repository. */
  const workspaceOf = (branch: string) => (branch === 'main' ? '~primary~main' : branch.startsWith('~') ? branch : `~primary~${branch}`);
  const repositoryPathOf = (p: string) => p.replace(new RegExp(`^${KB}/`), '');
  const filesIn = (tree: Tree): string[] =>
    tree.type === 'file' ? [repositoryPathOf(tree.relativePath)] : (tree.children ?? []).flatMap(filesIn);

  /**
   * Where the app reads a space: the workspace of its repository's branch,
   * and the space's folder in that repository (`''` for a space that is the
   * whole repository, whose tree is its own).
   */
  type At = { workspace: string; inRepository: string };

  /** The files under `folder` (as the tools name it), as the tree, the folder's zip and the folder's size each see them. */
  async function seen(p: Platform, branch: string, folder: string, at: At = { workspace: workspaceOf(branch), inRepository: folder }, sized = true) {
    const ws = encodeURIComponent(at.workspace);
    const toToolPath = (repositoryPath: string) => (at.inRepository === '' ? `${folder}/${repositoryPath}` : repositoryPath);
    const treeRes = await p.call('GET', `/workspace/${ws}/files`);
    expect(treeRes.status, JSON.stringify(treeRes.body)).toBe(200);
    const tree = filesIn(treeRes.body as unknown as Tree).map(toToolPath).filter((f) => f.startsWith(`${folder}/`));

    const zipFolder = at.inRepository === '' ? KB : `${KB}/${at.inRepository}`;
    const zipRes = await fetch(`${p.baseUrl}/api/workspace/${ws}/folder/zip?path=${encodeURIComponent(zipFolder)}&download=1`, {
      headers: { Authorization: `Bearer ${p.token}` },
    });
    expect(zipRes.status, await zipRes.clone().text()).toBe(200);
    const base = zipFolder.split('/').pop()!;
    const zip = new AdmZip(Buffer.from(await zipRes.arrayBuffer()))
      .getEntries()
      .filter((e) => !e.isDirectory)
      .map((e) => `${folder}/${e.entryName.replace(new RegExp(`^${base}/`), '')}`);

    if (!sized) return { tree: tree.sort(), zip: zip.sort(), sized: null, bytes: 0 };
    const size = await p.tool('request_file_download', { branch, paths: [`${KB}/${folder}`] });
    expect(size.status, JSON.stringify(size.body)).toBe(200);
    const folders = (size.body.folders ?? []) as Array<{ bytes: number; files: string[] }>;
    const files = (folders[0]?.files ?? []).map(repositoryPathOf);
    return { tree: tree.sort(), zip: zip.sort(), sized: files.sort(), bytes: folders[0]?.bytes ?? 0 };
  }

  /** Every view shows each of `shown` and none of `hidden`; the size counts exactly what the zip holds. */
  /**
   * `sized: false` leaves the folder size out: `request_file_download` does
   * not find a space kept in a repository of its own (pinned below).
   */
  async function expectSeen(p: Platform, branch: string, folder: string, shown: string[], hidden: string[], at?: At, sized = true) {
    const views = await seen(p, branch, folder, at, sized);
    for (const view of sized ? (['tree', 'zip', 'sized'] as const) : (['tree', 'zip'] as const)) {
      for (const file of shown) expect(views[view], `${branch} ${view}: ${file} shows`).toContain(file);
      for (const file of hidden) expect(views[view], `${branch} ${view}: ${file} is hidden`).not.toContain(file);
    }
    if (sized) {
      expect(views.zip).toEqual(views.sized);
      // The size is the bytes of exactly the files shown.
      const bytes = (await Promise.all(views.zip.map(async (file) => {
        const read = await p.tool('read_file', { branch, path: `${KB}/${file}` });
        return Buffer.byteLength(String(read.body.content ?? ''));
      }))).reduce((a, b) => a + b, 0);
      expect(views.bytes, `${branch}: the size of ${folder}`).toBe(bytes);
    }
    return views;
  }

  /** The default branch's tree is what its nodes say: wait until `file` is among them. */
  const nodesHold = (p: Platform, file: string, workspace = '~primary~main') =>
    eventually(`${file} in the tree`, async () => {
      const res = await p.call('GET', `/workspace/${encodeURIComponent(workspace)}/files`);
      return res.status === 200 && filesIn(res.body as unknown as Tree).includes(file);
    });

  async function draftOf(p: Platform, name: string, space?: string): Promise<string> {
    const made = await p.tool('create_branch', { branch: 'main', name, ...(space ? { space } : {}) });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    return (made.body.branch as { name: string }).name;
  }

  /** What the template gave a space before 6a13f07e6: the admin may download. Nothing grants it now (see the report). */
  const ADMIN_DOWNLOADS = '---\n---\nwrite:\n  - role/Admin\ndownload:\n  - role/Admin\n';
  const SEEDED: Record<string, string> = {
    'KnowledgeBase/access.md': ADMIN_DOWNLOADS,
    'Skills/access.md': ADMIN_DOWNLOADS,
    // The repository root's file: in no space, so not read (1).
    '.bevelignore': 'Visible.md\nKnowledgeBase/Root-named.md\nKnowledgeBase/Deep/\n',
    'KnowledgeBase/Visible.md': page('visible'),
    'KnowledgeBase/Root-named.md': page('root-named'),
    // The space's own rules (2).
    'KnowledgeBase/.bevelignore': 'Secret.md\n',
    'KnowledgeBase/Secret.md': page('secret'),
    'KnowledgeBase/Open/.bevelignore': '!Secret.md\n',
    'KnowledgeBase/Open/Secret.md': page('open-secret'),
    'KnowledgeBase/Notes.md': page('notes'),
    'KnowledgeBase/Team/.bevelignore': 'Notes.md\n',
    'KnowledgeBase/Team/Page.md': page('team-page'),
    'KnowledgeBase/Team/Notes.md': page('team-notes'),
    'KnowledgeBase/Team/Sub/Notes.md': page('team-sub-notes'),
    // The platform's own hide rules, at any depth (4).
    'KnowledgeBase/.gitattributes': '* text=auto\n',
    'KnowledgeBase/.gitignore': '',
    'KnowledgeBase/.github/workflows/ci.yml': 'on: push\n',
    'KnowledgeBase/Deep/Page.md': page('deep-page'),
    'KnowledgeBase/Deep/.gitkeep': '',
    'KnowledgeBase/Deep/.claude/settings.json': '{}\n',
    'KnowledgeBase/Deep/More/access.md': '---\n---\n',
    'KnowledgeBase/Deep/More/.gitignore': '',
    'KnowledgeBase/Deep/More/.gitattributes': '',
    // `!access.md` in a space's own file shows it again.
    'Skills/.bevelignore': '!access.md\n',
    // A rule of its own: an access.md that grants nothing is removed when the
    // server writes the access files from the rules, and this one must stay.
    'Skills/Team/access.md': '---\n---\nwrite:\n  - role/Admin\n',
    'Skills/Team/.gitkeep': '',
    'Skills/Team/Guide.md': page('skills-guide'),
  };
  const SHOWN = [
    'KnowledgeBase/Guide.md', 'KnowledgeBase/Visible.md', 'KnowledgeBase/Root-named.md', 'KnowledgeBase/Notes.md',
    'KnowledgeBase/Open/Secret.md', 'KnowledgeBase/Team/Page.md', 'KnowledgeBase/Deep/Page.md',
  ];
  const HIDDEN = [
    'KnowledgeBase/Secret.md', 'KnowledgeBase/Team/Notes.md', 'KnowledgeBase/Team/Sub/Notes.md',
    'KnowledgeBase/.gitattributes', 'KnowledgeBase/.gitignore', 'KnowledgeBase/.github/workflows/ci.yml',
    'KnowledgeBase/Deep/.gitkeep', 'KnowledgeBase/Deep/.claude/settings.json', 'KnowledgeBase/Deep/More/access.md',
    'KnowledgeBase/Deep/More/.gitignore', 'KnowledgeBase/Deep/More/.gitattributes', 'KnowledgeBase/access.md',
  ];

  it(
    'reads no rule at the repository root, the space\'s own from its root down, and hides the platform\'s files, on the default branch and on a draft',
    async () => {
      const p = await startPlatform(SEEDED);
      // The server writes the access files from the rules once it has read
      // them, in commits of its own: a seeded access.md becomes its version, and
      // one that grants nothing (Deep/More) goes. Every view below, and the
      // draft, is of the branch after that.
      await eventually('the access files written from the rules', async () => {
        const team = await p.committed(p.repository, 'Skills/Team/access.md');
        const top = await p.committed(p.repository, 'Skills/access.md');
        const none = await p.committed(p.repository, 'KnowledgeBase/Deep/More/access.md');
        return !!team?.includes('Written by Hexis') && !!top?.includes('Written by Hexis') && none === null;
      });
      await p.settled();
      await nodesHold(p, 'KnowledgeBase/Deep/Page.md');
      await nodesHold(p, 'Skills/Team/Guide.md');
      await expectSeen(p, 'main', 'KnowledgeBase', SHOWN, HIDDEN);
      await expectSeen(p, 'main', 'Skills', ['Skills/access.md', 'Skills/Team/access.md', 'Skills/Team/Guide.md'], ['Skills/Team/.gitkeep']);

      const draft = await draftOf(p, 'admin/ignore-rules');
      await expectSeen(p, draft, 'KnowledgeBase', SHOWN, HIDDEN);
      await expectSeen(p, draft, 'Skills', ['Skills/access.md', 'Skills/Team/access.md', 'Skills/Team/Guide.md'], ['Skills/Team/.gitkeep']);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "keeps the root .bevelignore of a space that is a whole repository, and hides the platform's files in a repository that never had one",
    async () => {
      const p = await startPlatform();
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      const files: Record<string, string> = {
        '.bevelignore': 'Hidden.md\n',
        'Hidden.md': page('hidden'),
        'Shown.md': page('shown'),
        'Deep/Hidden.md': page('deep-hidden'),
        'Deep/Page.md': page('deep-page'),
        'Deep/.gitkeep': '',
        '.gitattributes': '* text=auto\n',
        '.github/workflows/ci.yml': 'on: push\n',
        'Deep/.claude/settings.json': '{}\n',
      };
      const refused: string[] = [];
      for (const [file, content] of Object.entries(files)) {
        const wrote = await p.tool('write_file', { branch: 'main', path: `${KB}/Team Handbook/${file}`, content });
        if (wrote.status !== 200) refused.push(`${file}: ${wrote.status} ${JSON.stringify(wrote.body)}`);
      }
      expect(refused).toEqual([]);
      await p.settled();
      const space = ((await p.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'Team Handbook')!;
      expect(space).toMatchObject({ folder: '' });
      await nodesHold(p, 'Deep/Page.md', '~team-handbook~main');
      const shown = ['Team Handbook/Shown.md', 'Team Handbook/Deep/Page.md'];
      const hidden = [
        'Team Handbook/Hidden.md', 'Team Handbook/Deep/Hidden.md', 'Team Handbook/Deep/.gitkeep',
        'Team Handbook/.gitattributes', 'Team Handbook/.github/workflows/ci.yml', 'Team Handbook/Deep/.claude/settings.json',
        'Team Handbook/access.md',
      ];
      await expectSeen(p, 'main', 'Team Handbook', shown, hidden, { workspace: '~team-handbook~main', inRepository: '' }, false);
      const draft = await draftOf(p, 'admin/handbook-ignore', 'Team Handbook');
      await expectSeen(p, draft, 'Team Handbook', shown, hidden, { workspace: `~team-handbook~${draft}`, inRepository: '' }, false);
    },
    PG_TEST_TIMEOUT,
  );

  // request_file_download reads each path in the repository of its space
  // (f2226ec21), as read_file and write_file do.
  it(
    'request_file_download finds a file of a space kept in a repository of its own',
    async () => {
      const p = await startPlatform();
      expect((await p.call('POST', '/spaces', { app: 'knowledge', name: 'Team Handbook' })).status).toBe(201);
      await eventually('the space at the repository root', async () => {
        const listed = await p.tool('list_files', { branch: 'main', path: KB });
        return (listed.body.entries as Array<{ name: string }> | undefined)?.some((entry) => entry.name === 'Team Handbook');
      });
      expect((await p.tool('write_file', { branch: 'main', path: `${KB}/Team Handbook/Shown.md`, content: page('shown') })).status).toBe(200);
      expect((await p.tool('read_file', { branch: 'main', path: `${KB}/Team Handbook/Shown.md` })).body.content).toBe(page('shown'));
      const asked = await p.tool('request_file_download', { branch: 'main', paths: [`${KB}/Team Handbook/Shown.md`] });
      expect(asked.body.refused).toEqual([]);
      expect((asked.body.files as Array<{ path: string }>).map((file) => file.path)).toEqual([`${KB}/Team Handbook/Shown.md`]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "keeps the first-run note of a starter pack's space, whatever the first repository's root .bevelignore names",
    async () => {
      // The root rule names the pack's space and the page written below: neither is read.
      const p = await startPlatform({ '.bevelignore': 'Sales/\nSales\nOur notes.md\n*.md\n' }, { newDeployment: true });
      const pack = await p.call('POST', '/onboarding/starter-pack', { id: 'sales' });
      expect(pack.status, JSON.stringify(pack.body)).toBe(200);
      const first = await p.tool('start_session', {});
      expect(first.body.firstRun).toEqual(expect.stringContaining('the space `Sales/` holds the Sales starter pages'));
      const mine = await p.tool('write_file', { branch: 'main', path: 'Sales/Our notes.md', content: page('our-notes') });
      expect(mine.status, JSON.stringify(mine.body)).toBe(200);
      expect((await p.tool('start_session', {})).body.firstRun).toBeUndefined();
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "lists in a draft's tree only the spaces and the folders that lead to one, as the default branch's tree does",
    async () => {
      const p = await startPlatform({
        'README.md': '# The repository\n',
        'Archive/Old.md': page('old'),
        'Customers/Acme/Plan.md': page('acme-plan'),
        'Customers/Other/Note.md': page('other-note'),
        'Customers/Loose.md': page('loose'),
      });
      // A space two folders deep in the first repository.
      const store = new DbSpaceStore(p.core.db, new DbNodeStore(p.core.db));
      const knowledge = (await store.list()).find((space) => space.name === 'KnowledgeBase')!;
      await store.create({ app: 'knowledge', name: 'Acme', repositoryId: knowledge.repositoryId, folder: 'Customers/Acme' });
      await p.core.spaces.directory.changed();

      const draft = await draftOf(p, 'admin/beside-spaces');
      const res = await p.call('GET', `/workspace/${encodeURIComponent(workspaceOf(draft))}/files`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const files = filesIn(res.body as unknown as Tree);
      // Nothing beside the spaces: no root file, no folder that is no space, nothing in Customers/ but Acme.
      expect(files.filter((file) => !/^(KnowledgeBase|Skills|Plugins|Customers\/Acme)\//.test(file))).toEqual([]);
      expect(files).toContain('Customers/Acme/Plan.md');
      expect(files).toContain('KnowledgeBase/Guide.md');
      const root = res.body as unknown as Tree;
      const repository = root.name === KB ? root : (root.children ?? []).find((entry) => entry.name === KB)!;
      const top = (repository.children ?? []).map((entry) => entry.name).sort();
      expect(top).toEqual(['Customers', 'KnowledgeBase', 'Plugins', 'Skills']);
      const customers = repository.children!.find((entry) => entry.name === 'Customers')!;
      expect((customers.children ?? []).map((entry) => entry.name)).toEqual(['Acme']);

      // The default branch's tree says the same of what is beside the spaces.
      const onMain = filesIn((await p.call('GET', `/workspace/${encodeURIComponent('~primary~main')}/files`)).body as unknown as Tree);
      expect(onMain.filter((file) => /^(README\.md|roles\.yaml|Archive\/|Customers\/(Other|Loose))/.test(file))).toEqual([]);
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * The start no longer shapes a repository (6a13f07e6), through the whole
 * server: a repository in the 0.46 layout is started over and keeps every
 * file; the only commits after the seed are a distribution's own step and the
 * access mirror's `access.md`.
 */
describe.skipIf(!PG_ADMIN_URL)('the start writes nothing into a repository, through the whole server', () => {
  const MIRROR = 'Update access.md from the access settings';
  // Its Markdown files carry their ids: one without is given one after the start (D87), a commit of its own (the last test).
  const LAYOUT_046: Record<string, string> = {
    'Plugins/Sales/plugin.json': '{\n  "name": "sales",\n  "displayName": "Sales"\n}\n',
    'Plugins/Sales/prospecting/SKILL.md': '---\nid: prospecting\ndescription: Prospecting.\n---\n# Prospecting\n',
    'Plugins/Old Kit/kit/SKILL.md': '---\nid: kit\ndescription: A kit.\n---\n# Kit\n',
    'Skills/outreach/SKILL.md': '---\nid: outreach\ndescription: Outreach.\n---\n# Outreach\n',
    '.bevelignore': 'access.md\n.gitkeep\n.gitignore\n.gitattributes\n.github/\n.claude/\n',
    '.gitignore': '.DS_Store\n',
    'access.md': '---\n---\nwrite:\n  - role/Admin\ndownload:\n  - role/Admin\n',
    'groups.yaml': 'groups:\n  Field Team:\n    - fay@example.com\n',
  };

  it(
    "brings a 0.46 repository's plugins to the current layout once, lists its plugins, runs a distribution's step after the roles import, and imports the roles once",
    async () => {
      let core: Awaited<ReturnType<typeof createCoreServices>> | null = null;
      const saw: string[] = [];
      const distribution = {
        name: 'distribution-own',
        run: async (ctx: Parameters<NonNullable<CorePorts['kbStartupSteps']>[number]['run']>[0]) => {
          saw.push((await core!.rolesGroups.current()).roles.map((role) => role.name).join(','));
          const branch = await ctx.defaultBranch();
          branch.write('Distribution/marker.md', 'written by the distribution\n');
          branch.note('The distribution wrote its marker');
          return { outcome: 'ok' as const };
        },
      };
      const p = await startPlatform(LAYOUT_046, { kbStartupSteps: [distribution], onCore: (made) => { core = made; } });
      // The roles import ran before the distribution's step.
      expect(saw).toEqual(['Admin']);
      expect((await p.core.rolesGroups.current()).groups.map((group) => group.name)).toEqual(['Field Team']);

      await p.settled();
      const git = async (...args: string[]) => (await run('git', args, { cwd: p.repository })).stdout;
      const subjects = (await git('log', '--format=%s', 'main')).split('\n').filter(Boolean);
      // The first start on this release runs the one migration from before
      // spaces (UPGRADING.md): the 0.46 plugin folders are brought to the
      // current layout, and the distribution's marker goes in the same commit.
      expect(subjects.filter((subject) => subject !== MIRROR)).toEqual(['Reorganise Plugins/ to the Agent Plugins layout', 'Seed test knowledge base']);
      expect(await git('log', '--format=%B', 'main')).toContain('The distribution wrote its marker');
      // Every file of the seed is there, byte for byte, at its place in the current layout, but the space access.md files the mirror owns.
      const MOVED: Record<string, string> = {
        'Plugins/Sales/prospecting/SKILL.md': 'Plugins/Sales/skills/prospecting/SKILL.md',
        'Plugins/Old Kit/kit/SKILL.md': 'Plugins/Old Kit/skills/kit/SKILL.md',
      };
      const seedFiles = { ...LAYOUT_046, 'roles.yaml': 'roles:\n  Admin:\n    - admin@example.com\n', 'KnowledgeBase/Guide.md': '---\nid: guide\n---\n# Guide\n' };
      const seedAt = Object.fromEntries(Object.entries(seedFiles).map(([file, text]) => [MOVED[file] ?? file, text]));
      for (const [file, text] of Object.entries(seedAt)) expect(await p.committed(p.repository, file), file).toBe(text);
      const files = (await git('ls-tree', '-r', '--name-only', 'main')).split('\n').filter(Boolean);
      for (const old of Object.keys(MOVED)) expect(files).not.toContain(old);
      const added = files.filter((file) => !(file in seedAt) && !/^(KnowledgeBase|Skills|Plugins)\/\.gitkeep$/.test(file));
      expect(added.filter((file) => !/^(KnowledgeBase|Skills|Plugins)\/access\.md$/.test(file)).sort()).toEqual(['Distribution/marker.md', 'Plugins/Old Kit/plugin.json']);

      // Both plugins are listed: the legacy folder got its plugin.json.
      const plugins = await eventually('the plugin listed', async () => {
        const listed = ((await p.call('GET', '/plugins')).body.plugins ?? []) as Array<{ name: string }>;
        return listed.some((plugin) => plugin.name === 'sales') ? listed : null;
      }, 20_000);
      expect(plugins.map((plugin) => plugin.name)).toContain('sales');
      expect(plugins.map((plugin) => plugin.name).join(',')).toMatch(/old[- ]kit/i);

      // The default branch's working copy is clean.
      const dir = join(await p.core.workspaceService.getWorkspacePath('~primary~main'), KB);
      expect((await run('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir })).stdout).toBe('');
    },
    PG_TEST_TIMEOUT,
  );

  // What else writes into a repository after a start: the projection gives a
  // Markdown file with no id one (D87), in a commit of its own, as the
  // platform. Recorded here, not a fault.
  it(
    'gives a Markdown file with no id one after the start, in a commit of its own',
    async () => {
      const p = await startPlatform({ 'KnowledgeBase/No id.md': '# No id\n' });
      const git = async (...args: string[]) => (await run('git', args, { cwd: p.repository })).stdout;
      await eventually('the id commit', async () => (await git('log', '--format=%s', 'main')).includes('Give No id.md an id of its own'));
      expect(await p.committed(p.repository, 'KnowledgeBase/No id.md')).toMatch(/^---\nid: no-id\n---\n/);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'gives all Markdown files of a space that have no id one in a single commit',
    async () => {
      const p = await startPlatform({ 'KnowledgeBase/One.md': '# One\n', 'KnowledgeBase/Sub/Two.md': '# Two\n', 'KnowledgeBase/Three.md': '# Three\n' });
      const subjects = async () => (await run('git', ['log', '--format=%s', 'main'], { cwd: p.repository })).stdout.split('\n');
      await eventually('the id commit', async () => (await subjects()).includes('Give 3 pages an id of their own'));
      expect((await subjects()).filter((subject) => subject.startsWith('Give '))).toEqual(['Give 3 pages an id of their own']);
      expect(await p.committed(p.repository, 'KnowledgeBase/One.md')).toMatch(/^---\nid: one\n---\n/);
      expect(await p.committed(p.repository, 'KnowledgeBase/Sub/Two.md')).toMatch(/^---\nid: two\n---\n/);
      expect(await p.committed(p.repository, 'KnowledgeBase/Three.md')).toMatch(/^---\nid: three\n---\n/);
    },
    PG_TEST_TIMEOUT,
  );
});

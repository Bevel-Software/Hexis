import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
} from '../../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../../__tests__/pg-scratch.js';
import { seedExistingDeployment } from '../../../__tests__/existing-deployment.js';

/**
 * Drafts, change requests and merges in a repository other than the first.
 *
 * A deployment with its first repository and a second one (a space kept by
 * Hexis, key `docs`, whose default branch is `main` too). Everything a person
 * does to a branch of the second repository stays in it: a save on its
 * default branch, a draft forked from that branch, the draft's saves made
 * commits, the draft on its remote, a change request into its default
 * branch, and the merge. The first repository never moves.
 *
 * The whole server over HTTP, real git and a scratch Postgres. Run once with
 * each operation pushing for itself, and once with the draft mirror pushing
 * after.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';
/** Pages that carry their ids: one without is given one in a commit of the platform's (D87). */
const WELCOME_PAGE = '---\nid: welcome\n---\n# Welcome\n';
const HANDBOOK_PAGE = '---\nid: handbook\n---\n# Handbook\n';
const GUIDE_PAGE = '---\nid: guide\n---\n# Guide\n';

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

/** The commit `ref` names in the bare repository `dir`, or null when it has no such ref. */
async function tipOf(dir: string, ref: string): Promise<string | null> {
  try {
    return (await run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: dir })).stdout.trim();
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return null;
    throw err;
  }
}

/** `path` on `branch` of the bare repository `dir`, or null when it is not there. */
const fileOf = (dir: string, branch: string, path: string): Promise<string | null> =>
  run('git', ['show', `${branch}:${path}`], { cwd: dir }).then((r) => r.stdout, () => null);

async function startPlatform(opts: { mirror: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'vc-several-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  // The draft mirror is on by its setting. An hour between its own passes: the test makes each pass itself.
  const mirrorBefore = process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
  if (opts.mirror) process.env.KB_DRAFT_MIRROR_INTERVAL_MS = '3600000';
  else delete process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
  stops.push(async () => {
    if (mirrorBefore === undefined) delete process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
    else process.env.KB_DRAFT_MIRROR_INTERVAL_MS = mirrorBefore;
  });
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  // With its id: the platform would otherwise commit one into it (D87) on the first repository's main.
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), GUIDE_PAGE);
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const first = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, first]);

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
    port, databaseUrl: await scratchDatabaseUrl('hexis_vc_several'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot,
     agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'vc-several-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: first, kbDirName: KB, gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'vc-several-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: first, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  // With the boot: the startup phase, and the worker that commits a save made on a default branch.
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'vc-several-test');

  /** The app's request, as the signed-in person; answers the status and the body. */
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  const ok = async (method: string, url: string, body?: unknown) => {
    const res = await call(method, url, body);
    if (res.status >= 300) throw new Error(`${method} ${url} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 400)}`);
    return res.body;
  };
  const tool = async (name: string, body: unknown) => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${name} answered ${res.status}: ${(await res.text()).slice(0, 400)}`);
    return (await res.json()) as Record<string, unknown>;
  };
  return { call, ok, tool, core, first, backupsRoot };
}

describe.skipIf(!PG_ADMIN_URL)('drafts, change requests and merges in a second repository', () => {
  it.each([
    { mirror: false, how: 'each operation pushing for itself' },
    { mirror: true, how: 'the draft mirror pushing after' },
  ])(
    'stay in that repository from the first save to the merge, with $how',
    async ({ mirror }) => {
      const p = await startPlatform({ mirror });
      const firstMain = await tipOf(p.first, 'main');
      expect(firstMain).not.toBeNull();

      // A space kept by Hexis: a second repository, key `docs`, default branch `main`.
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Docs' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect(made.body.space).toMatchObject({ repositoryKey: 'docs', defaultBranch: '~docs~main' });
      const docs = join(p.backupsRoot, 'managed-repositories', 'docs', 'knowledge-base.git');
      const DOCS_MAIN = '~docs~main';
      const file = (branch: string, path: string) =>
        `/workspace/${encodeURIComponent(branch)}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const read = async (branch: string, path: string) => {
        const res = await p.call('GET', file(branch, path));
        // A working copy on Windows may hold git's own line endings; what is committed is asserted from the remotes.
        return res.status === 200 ? (res.body.content as string).replace(/\r\n/g, '\n') : null;
      };

      // A save on its default branch reaches its remote, and not the first repository's.
      // A new space starts empty: its repository is open once a file that is not there is answered as not found.
      await eventually(
        'the second repository open on this server',
        async () => ((await p.call('GET', file(DOCS_MAIN, 'Welcome.md'))).status === 404 ? true : null),
      );
      await p.ok('PUT', file(DOCS_MAIN, 'Welcome.md'), { content: WELCOME_PAGE });
      expect(await eventually('the save on the remote of the second repository', () => fileOf(docs, 'main', 'Welcome.md'))).toBe(WELCOME_PAGE);
      expect(await fileOf(p.first, 'main', 'Welcome.md')).toBeNull();
      const docsMain = await tipOf(docs, 'main');

      // A draft made from it is a branch of the second repository, forked from its default branch.
      const created = await p.ok('POST', `/workspace/${encodeURIComponent(DOCS_MAIN)}/workflow/branches`, { name: 'admin/handbook' });
      const draft = created.name as string;
      expect(draft).toBe('~docs~admin/handbook');
      expect(await read(draft, 'Welcome.md')).toBe(WELCOME_PAGE);
      expect(await read(draft, 'KnowledgeBase/Guide.md')).toBeNull();
      const listed = ((await p.tool('list_branches', {})).branches as Array<{ name: string }>).map((b) => b.name);
      // An agent names branches by their plain names (D112): each repository's `main`, and the draft.
      expect(listed).toEqual(expect.arrayContaining(['main', 'admin/handbook']));
      expect(listed.filter((name) => name === 'main')).toHaveLength(2);
      expect(listed.some((name) => name.startsWith('~'))).toBe(false);
      const mirrorOfDocs = mirror ? p.core.draftMirrorOf!(draft) : null;
      if (mirrorOfDocs) {
        // Made here: its remote has not heard of it yet, and the first repository's mirror knows nothing of it.
        expect(await tipOf(docs, 'admin/handbook')).toBeNull();
        expect(await mirrorOfDocs.aheadBranches()).toEqual(['admin/handbook']);
        expect(await p.core.draftMirror!.aheadBranches()).toEqual([]);
      } else {
        expect(await tipOf(docs, 'admin/handbook')).toBe(docsMain);
      }
      expect(await tipOf(p.first, 'admin/handbook')).toBeNull();

      // A save in the draft is read at once, and the bundle makes it a commit on the draft of the second repository.
      await p.ok('PUT', file(draft, 'Handbook.md'), { content: HANDBOOK_PAGE });
      expect(await read(draft, 'Handbook.md')).toBe(HANDBOOK_PAGE);
      await p.core.versionControlService.bundleDraft(draft);
      if (mirrorOfDocs) {
        // One pass of its own mirror: pushed to its own remote, under the same name.
        expect((await mirrorOfDocs.pushDue()).pushed).toEqual([draft]);
        expect(await mirrorOfDocs.aheadBranches()).toEqual([]);
      }
      expect(await fileOf(docs, 'admin/handbook', 'Handbook.md')).toBe(HANDBOOK_PAGE);
      expect((await run('git', ['merge-base', 'main', 'admin/handbook'], { cwd: docs })).stdout.trim()).toBe(docsMain);
      expect(await tipOf(p.first, 'admin/handbook')).toBeNull();

      // Proposed into the default branch of its own repository. The target is
      // named bare, as a person or an agent names it: beside a draft of docs
      // it is the `main` of docs, never the first repository's.
      const opened = (await p.ok('POST', '/workflow/change-requests', {
        sourceBranch: draft,
        targetBranch: 'main',
        title: 'The handbook',
      })) as { number: number; branch: string; base: string };
      expect(opened).toMatchObject({ branch: draft, base: DOCS_MAIN });

      // Its changed files and their diff, read in its own repository.
      const summary = (await p.ok('GET', `/workflow/change-requests/${opened.number}`)) as { touchedNodePaths: string[] };
      expect(summary.touchedNodePaths.map((path) => path.replace(`${KB}/`, ''))).toEqual(['Handbook.md']);
      const detail = (await p.ok('GET', `/workflow/change-requests/${opened.number}/detail`)) as {
        files: Array<{ path: string; patch?: string }>;
        base: string;
      };
      expect(detail.files.map((f) => f.path.replace(`${KB}/`, ''))).toEqual(['Handbook.md']);
      expect(detail.files[0]!.patch).toContain('+# Handbook');
      const open = (await p.tool('list_change_requests', {})).changeRequests as Array<{ number: number }>;
      expect(open.map((cr) => cr.number)).toContain(opened.number);

      // Approved and applied: the default branch of the second repository holds the change, on its remote.
      await p.tool('merge_change_request', { number: opened.number });
      expect(await eventually('the merge on the remote of the second repository', () => fileOf(docs, 'main', 'Handbook.md'))).toBe(HANDBOOK_PAGE);
      // The nodes of its default branch follow the merge: read once they have it (a moment after the remote, under load).
      expect(await eventually('the merge in the nodes of the second repository', () => read(DOCS_MAIN, 'Handbook.md'))).toBe(HANDBOOK_PAGE);
      const after = (await p.ok('GET', `/workflow/change-requests/${opened.number}`)) as { state: string };
      expect(after.state).toBe('merged');

      // The first repository behaved as if none of it happened.
      // Its main moves only by the ids the platform writes into its own pages (D87): nothing of the second repository's.
      const since = (await run('git', ['log', '--format=%s', `${firstMain}..main`], { cwd: p.first })).stdout.trim();
      for (const subject of since ? since.split('\n') : []) expect(subject).not.toMatch(/Handbook|Welcome/);
      expect(await fileOf(p.first, 'main', 'Handbook.md')).toBeNull();
      expect((await run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: p.first })).stdout.trim()).toBe('main');
      expect(await read('~primary~main', 'KnowledgeBase/Guide.md')).toBe(GUIDE_PAGE);
    },
    PG_TEST_TIMEOUT * 2,
  );
});

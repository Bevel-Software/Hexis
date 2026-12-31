import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import type { ObjectStore } from '../../modules/file-storage/index.js';
import { scratchDatabaseUrl } from '../../__tests__/pg-scratch.js';
import { seedExistingDeployment, seedNewDeployment } from '../../__tests__/existing-deployment.js';

/**
 * One whole server for the tests of personal spaces: HTTP, the agent tools,
 * real git and a scratch Postgres. Each person signs in with a password and
 * holds a connection key, so a test calls the app's routes as them and the
 * agent tools as their agent.
 */

const run = promisify(execFile);

/** The folder the agent tools address the knowledge base by. */
export const KB = 'knowledge-base';
export const ADMIN_EMAIL = 'admin@example.com';
/** Holds the "Create Spaces" role from the seeded roles file. */
export const MAKER_EMAIL = 'maker@example.com';
const PASSWORD = 'Personal-spaces-test-1!';

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

export interface Person {
  id: string;
  email: string;
  /** An app route under `/api`, with this person's session. */
  call(method: string, url: string, body?: unknown): Promise<Answer>;
  /** An agent tool, with this person's connection key. */
  tool(name: string, body: unknown): Promise<Answer>;
  /** A tool hosted on a route of its own (`/api<url>`), with this person's connection key. */
  toolAt(url: string, body: unknown): Promise<Answer>;
  /** Any route under `/api`, with this person's connection key. */
  withKey(method: string, url: string, body?: unknown): Promise<Answer>;
  /** An app route under `/api` with this person's session, sending and answering raw bytes. A redirect is not followed: `location` is where it leads. */
  raw(method: string, url: string, body?: Buffer): Promise<{ status: number; bytes: Buffer; location: string | null }>;
  /**
   * Upload `bytes` to `path` on `branch` as the app does (`mode`: `overwrite` unless given; a `.zip` kept as a file unless `unzip`):
   * `request_file_upload`, every part to its address, `apply_file_upload`. Answers the apply, or the
   * refusal of the step that refused.
   */
  upload(branch: string, path: string, bytes: Buffer, mode?: string, unzip?: boolean): Promise<Answer>;
}

const answerOf = async (res: Response): Promise<Answer> => {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { text };
    }
  }
  return { status: res.status, body };
};

export async function startPersonalPlatform(opts: {
  /** More branches of the repository, made from `main` before the server starts. */
  branches?: readonly string[];
  /** More settings from the environment, as a deployment sets them. */
  env?: Record<string, string>;
  /**
   * False: a deployment that started with spaces, whose repository is the
   * template alone, with none of the old knowledge, skills and plugins
   * folders. Default true: an existing deployment that has them.
   */
  existing?: boolean;
  /** More files of the first repository, by their path from its root, committed with the seed. */
  seeded?: Record<string, string | Buffer>;
  /** A database to start on, made (and filled) by the suite; a fresh scratch database otherwise. */
  databaseUrl?: string;
  /** The bucket of the deployment's file storage; none otherwise. */
  objectStore?: ObjectStore;
} = {}) {
  const stops: Array<() => Promise<void>> = [];
  const root = await mkdtemp(join(tmpdir(), 'personal-spaces-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  if (opts.existing === false) await seedNewDeployment(seed);
  else await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), `roles:\n  Admin:\n    - ${ADMIN_EMAIL}\n  Create Spaces:\n    - ${MAKER_EMAIL}\n`);
  if (opts.existing !== false) await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  for (const [file, content] of Object.entries(opts.seeded ?? {})) {
    await mkdir(dirname(join(seed, file)), { recursive: true });
    await writeFile(join(seed, file), content);
  }
  const identity = ['-c', 'user.name=Test', '-c', `user.email=${ADMIN_EMAIL}`];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  for (const branch of opts.branches ?? []) await run('git', ['branch', branch], { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config: TenantConfig = {
    port, databaseUrl: opts.databaseUrl ?? (await scratchDatabaseUrl('hexis_personal_spaces')), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'personal-spaces-test-secret', adminEmail: ADMIN_EMAIL, adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'personal-spaces-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', ...opts.env },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false, ...(opts.objectStore ? { objectStore: opts.objectStore } : {}) });
  stops.push(() => stopCore(core));
  const app = await createCoreServer(core, {});
  server.on('request', app);
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  const signIn = async (email: string, password: string): Promise<Person> => {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (login.status !== 200) throw new Error(`${email} could not sign in: ${login.status} ${await login.text()}`);
    const { token, user } = (await login.json()) as { token: string; user: { id: string } };
    const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'personal-spaces-test');
    const tool = async (name: string, body: unknown): Promise<Answer> =>
      answerOf(
        await fetch(`${baseUrl}/api/agent/tools/${name}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    return {
      id: user.id,
      email,
      call: async (method, url, body) =>
        answerOf(
          await fetch(`${baseUrl}/api${url}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        ),
      raw: async (method, url, body) => {
        const res = await fetch(`${baseUrl}/api${url}`, {
          method,
          redirect: 'manual',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
          ...(body === undefined ? {} : { body: new Uint8Array(body) }),
        });
        return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), location: res.headers.get('location') };
      },
      withKey: async (method, url, body) =>
        answerOf(
          await fetch(`${baseUrl}/api${url}`, {
            method,
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        ),
      toolAt: async (url, body) =>
        answerOf(
          await fetch(`${baseUrl}/api${url}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        ),
      tool: async (name, body) => tool(name, body),
      upload: async (branch, path, bytes, mode = 'overwrite', unzip = false) => {
        const requested = await tool('request_file_upload', { branch, path, size: bytes.byteLength, mode, unzip });
        if (requested.status !== 200) return requested;
        const issued = requested.body as { token: string; partBytes: number; uploadUrl: string };
        // Every page of addresses, following `next`. Hexis's own addresses are reached here, at this server's
        // address (the public one it names may not be reachable from the test); a bucket's are used as they are.
        const local = (url: string): string => (new URL(url).pathname.startsWith('/api/agent/uploads/') ? `${baseUrl}${new URL(url).pathname}` : url);
        for (let from: number | undefined = 1; from !== undefined; ) {
          const page = await fetch(`${local(issued.uploadUrl)}?from=${from}&count=1000`);
          // A token refused between the request and this page is the refused step's answer, as the others are.
          if (page.status !== 200) return answerOf(page);
          const { parts, next } = (await page.json()) as { parts: Array<{ part: number; bytes: number; url: string }>; next?: number };
          for (const part of parts) {
            const chunk = bytes.subarray((part.part - 1) * issued.partBytes, (part.part - 1) * issued.partBytes + part.bytes);
            const status = part.url.startsWith('memory://')
              ? (opts.objectStore as unknown as { sendPart(url: string, bytes: Buffer): number }).sendPart(part.url, chunk)
              : (await fetch(local(part.url), { method: 'PUT', body: new Uint8Array(chunk) })).status;
            if (status !== 200) return { status, body: { error: `part ${part.part} was refused` } };
          }
          from = next;
        }
        return tool('apply_file_upload', { token: issued.token, all: true });
      },
    };
  };

  /** A new account with this name, signed in. */
  const person = async (email: string, name: string): Promise<Person> => {
    await core.authService.createAccount(email, name, PASSWORD);
    return signIn(email, PASSWORD);
  };

  const admin = await signIn(ADMIN_EMAIL, 'test-password');

  return {
    core,
    admin,
    person,
    /** The bare repository the server clones from and pushes to: the git host. */
    repository,
    /** Where the repositories of spaces kept by Hexis are: `<backupsRoot>/managed-repositories/<key>/knowledge-base.git`. */
    backupsRoot: join(root, 'backups'),
    /** Where the server keeps its checkouts. */
    workspacesRoot: join(root, 'workspaces'),
    stop: async () => {
      for (const stop of stops.reverse()) await stop();
    },
  };
}

export type PersonalPlatform = Awaited<ReturnType<typeof startPersonalPlatform>>;

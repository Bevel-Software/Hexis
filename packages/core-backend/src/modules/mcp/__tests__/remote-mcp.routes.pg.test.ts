import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, cp, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  createCoreServices,
  createCoreServer,
  createRemoteMcpRoutes,
  stopCore,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../../__tests__/pg-scratch.js';

/**
 * The remote callers' routes, mounted ALONE on an app of their own, over the
 * same core as core's own server — imported from the package root, as a host
 * imports them. Real Streamable HTTP, a real OAuth provider over a scratch
 * Postgres. Core's own server is the reference every answer is compared with,
 * and where the person's browser does `/authorize` and the consent.
 */

const stops: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await dropScratchDatabases();
}, PG_TEST_TIMEOUT);

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Core's own server, and a host's app with only {@link createRemoteMcpRoutes}, over one core. */
async function startBoth() {
  const root = await mkdtemp(join(tmpdir(), 'remote-mcp-routes-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const repository = join(root, 'repository');
  await cp(defaultKbTemplateDir(), repository, { recursive: true });
  await writeFile(join(repository, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  const git = (args: string[]) => promisify(execFile)('git', args, { cwd: repository });
  await git(['init', '-q', '-b', 'main']);
  await git(['add', '.']);
  await git(['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Seed']);

  const coreHttp = createServer();
  const coreUrl = await listen(coreHttp);
  const config: TenantConfig = {
    port: Number(new URL(coreUrl).port), databaseUrl: await scratchDatabaseUrl('hexis_remote_mcp'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'remote-mcp-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: 'knowledge-base', gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'remote-mcp-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: coreUrl, publicFrontendUrl: coreUrl, configuredPublicFrontendUrl: coreUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  coreHttp.on('request', await createCoreServer(core, {}, { boot: false }));

  // The host's app: nothing but the new router.
  const hostApp = express();
  hostApp.use(createRemoteMcpRoutes(core));
  const hostUrl = await listen(createServer(hostApp));

  const login = await fetch(`${coreUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token: session, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'remote-mcp-test');
  return { coreUrl, hostUrl, session, key };
}

async function toolNames(baseUrl: string, bearer: string): Promise<string[]> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  const client = new Client({ name: 'remote-caller', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport); // `initialize`
  try {
    return (await client.listTools()).tools.map((t) => t.name).sort();
  } finally {
    await client.close();
  }
}

const postMcp = (baseUrl: string, headers: Record<string, string>) =>
  fetch(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

const form = (body: Record<string, string>) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(body).toString(),
});

describe.skipIf(!PG_ADMIN_URL)('the remote callers\' routes, mounted alone on a host\'s app', () => {
  let env: Awaited<ReturnType<typeof startBoth>>;
  beforeAll(async () => {
    env = await startBoth();
  }, PG_TEST_TIMEOUT);

  it('serves MCP initialize and tools/list to a connection key, as core\'s own server does', async () => {
    const onHost = await toolNames(env.hostUrl, env.key);
    expect(onHost.length).toBeGreaterThan(0);
    expect(onHost).toEqual(await toolNames(env.coreUrl, env.key));
  }, PG_TEST_TIMEOUT);

  it('serves the two OAuth metadata documents core\'s own server serves', async () => {
    for (const doc of ['/.well-known/oauth-protected-resource/api/mcp', '/.well-known/oauth-authorization-server']) {
      const [host, own] = await Promise.all([fetch(env.hostUrl + doc), fetch(env.coreUrl + doc)]);
      expect(host.status).toBe(200);
      expect(await host.json()).toEqual(await own.json());
    }
  });

  it('answers GET and DELETE /api/mcp with 405, as core\'s own server does', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(`${env.hostUrl}/api/mcp`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
  });

  it('serves none of the browser\'s routes: each is a 404 there', async () => {
    const asked: Array<[string, string]> = [
      ['GET', '/authorize?response_type=code&client_id=x'],
      ['GET', '/api/mcp/oauth/request'],
      ['POST', '/api/mcp/oauth/complete'],
      ['GET', '/api/mcp/external-api-keys'],
      ['POST', '/api/mcp/external-api-keys'],
      ['DELETE', '/api/mcp/external-api-keys/some-id'],
      ['GET', '/api/mcp/bot-choices'],
      ['POST', '/api/mcp/page-refusals'],
      ['POST', '/api/mcp/local-token'],
    ];
    for (const [method, path] of asked) {
      const res = await fetch(env.hostUrl + path, {
        method,
        headers: { Authorization: `Bearer ${env.session}`, 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
    }
  });

  it('refuses a browser session 401: a session cookie alone, and a session bearer', async () => {
    const cookie = await postMcp(env.hostUrl, { Cookie: `bevel_token=${env.session}` });
    expect(cookie.status).toBe(401);
    const bearer = await postMcp(env.hostUrl, { Authorization: `Bearer ${env.session}` });
    expect(bearer.status).toBe(401);
    expect(bearer.headers.get('www-authenticate')).toContain('resource_metadata=');
    // Core's own server still takes the session, as the app's pages need.
    expect((await postMcp(env.coreUrl, { Authorization: `Bearer ${env.session}` })).status).toBe(200);
  });

  it('refuses a request with no credential 401, with the challenge core\'s own server sends', async () => {
    const [host, own] = await Promise.all([postMcp(env.hostUrl, {}), postMcp(env.coreUrl, {})]);
    expect(host.status).toBe(401);
    expect(host.headers.get('www-authenticate')).toBeTruthy();
    expect(host.headers.get('www-authenticate')).toBe(own.headers.get('www-authenticate'));
    expect(await host.json()).toEqual(await own.json());
  });

  it('completes a remote sign-in across the two apps: register, token, refresh and revoke on the host\'s, authorize and consent on core\'s', async () => {
    const redirectUri = 'http://127.0.0.1:9/callback';
    // Registration, on the host's app.
    const registered = await fetch(`${env.hostUrl}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Cloud agent', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
    });
    expect(registered.status).toBe(201);
    const { client_id: clientId } = (await registered.json()) as { client_id: string };

    // `/authorize`, in the person's browser, on core's own server.
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authorizeQuery = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
      code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1',
    });
    expect((await fetch(`${env.hostUrl}/authorize?${authorizeQuery}`, { redirect: 'manual' })).status).toBe(404);
    const authorized = await fetch(`${env.coreUrl}/authorize?${authorizeQuery}`, { redirect: 'manual' });
    expect(authorized.status).toBe(302);
    const oauthState = new URL(authorized.headers.get('location')!).searchParams.get('oauth');
    expect(oauthState).toBeTruthy();

    // Consent, under the person's session, on core's own server.
    const consent = await fetch(`${env.coreUrl}/api/mcp/oauth/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.session}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: oauthState }),
    });
    expect(consent.status).toBe(200);
    const back = new URL(((await consent.json()) as { redirectTo: string }).redirectTo);
    expect(back.searchParams.get('state')).toBe('st-1');
    const code = back.searchParams.get('code')!;

    // The code, exchanged on the host's app.
    const exchanged = await fetch(`${env.hostUrl}/token`, form({
      grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri,
    }));
    expect(exchanged.status).toBe(200);
    const first = (await exchanged.json()) as { access_token: string; refresh_token: string };

    // The token works on /api/mcp of either app, with the same answers.
    const onHost = await toolNames(env.hostUrl, first.access_token);
    expect(onHost.length).toBeGreaterThan(0);
    expect(onHost).toEqual(await toolNames(env.coreUrl, first.access_token));

    // A refresh, on the host's app.
    const refreshed = await fetch(`${env.hostUrl}/token`, form({
      grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId,
    }));
    expect(refreshed.status).toBe(200);
    const second = (await refreshed.json()) as { access_token: string };
    expect(await toolNames(env.hostUrl, second.access_token)).toEqual(onHost);

    // A revoke, on the host's app: the token stops working on both.
    const revoked = await fetch(`${env.hostUrl}/revoke`, form({ token: second.access_token, client_id: clientId }));
    expect(revoked.status).toBe(200);
    expect((await postMcp(env.hostUrl, { Authorization: `Bearer ${second.access_token}` })).status).toBe(401);
    expect((await postMcp(env.coreUrl, { Authorization: `Bearer ${second.access_token}` })).status).toBe(401);
  }, PG_TEST_TIMEOUT);
});

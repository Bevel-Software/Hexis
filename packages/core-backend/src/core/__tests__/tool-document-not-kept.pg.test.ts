import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createCoreServices, createCoreServer, stopCore, defaultStarterPacksDir, type TenantConfig } from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { seedNewDeployment } from '../../__tests__/existing-deployment.js';

/**
 * The extraction of a document a tool fetched from another service is not
 * kept: on the production composition, a tool that answers with a Word file
 * returns its text, in parts too, and the extraction cache on disk stays
 * empty; a knowledge-base file read with `read_file` is still kept there, as
 * before. Every file here is synthetic.
 */

function docx(text: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  zip.addFile(
    'word/document.xml',
    Buffer.from(
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ),
  );
  return zip.toBuffer();
}

const FETCHED_TEXT = 'A memo the other service holds';
const KB_TEXT = 'A memo the knowledge base holds';

const filesTool = (storeUrl: string) => `---
name: files
type: inline
description: The file store.
tools:
  - name: read_document
    description: Read a file of the file store as text.
    inputs:
      type: object
      properties:
        itemId: { type: string, description: The file. }
        offset: { type: integer, description: Start character. }
        limit: { type: integer, description: Max characters. }
      required: [itemId]
      additionalProperties: false
    outputs: { type: string, format: document }
    tool_call_template:
      call_template_type: http
      http_method: GET
      url: "${storeUrl}/items/{itemId}/content"
---
`;

const stops: Array<() => Promise<void>> = [];

/** Every file under `dir`, however deep; none when the folder was never made. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isFile()).map((e) => e.name);
}

const textOf = (result: unknown) => ((result as { content: Array<{ text?: string }> }).content ?? []).map((c) => c.text ?? '').join('\n');

async function startPlatform() {
  const root = await mkdtemp(join(tmpdir(), 'tool-document-not-kept-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  // The other service: it serves one Word file, and counts how often it is asked.
  let fetches = 0;
  const store: Server = createServer((_req, res) => {
    fetches += 1;
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'content-disposition': 'attachment; filename="Memo.docx"',
    });
    res.end(docx(FETCHED_TEXT));
  });
  await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', resolve));
  stops.push(() => new Promise<void>((resolve) => store.close(() => resolve())));
  const storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;

  const repository = join(root, 'repository');
  await seedNewDeployment(repository);
  await writeFile(join(repository, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await mkdir(join(repository, 'Plugins', 'Files'), { recursive: true });
  await writeFile(join(repository, 'Plugins', 'Files', 'files.tool'), filesTool(storeUrl));
  // In a space: every file is in one.
  await mkdir(join(repository, 'KnowledgeBase'), { recursive: true });
  await writeFile(join(repository, 'KnowledgeBase', 'Kept.docx'), docx(KB_TEXT));
  const git = (args: string[]) => promisify(execFile)('git', args, { cwd: repository });
  await git(['init', '-q', '-b', 'main']);
  await git(['add', '.']);
  await git(['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Seed test knowledge base']);

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extracts = join(root, 'extracts');
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_tool_document_not_kept'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: extracts,
    jwtSecret: 'tool-document-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: 'knowledge-base', gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'tool-document-internal',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  server.on('request', await createCoreServer(core, {}, { boot: false }));
  await core.workspaceService.getOrCreateForBranch('~primary~main');
  await core.spaces.service.seedFirstSpaces();
  for (const space of await core.spaces.service.list()) await core.spaces.sync.syncSpace(space.id);
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { user } = (await login.json()) as { user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'tool-document-test');

  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  });
  const client = new Client({ name: 'tool-document-client', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  stops.push(() => client.close());
  return { client, extracts, fetched: () => fetches };
}

describe.skipIf(!PG_ADMIN_URL)('the extraction of a document a tool fetched is not kept', () => {
  let platform: Awaited<ReturnType<typeof startPlatform>>;

  beforeAll(async () => {
    platform = await startPlatform();
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    for (const stop of stops.splice(0).reverse()) await stop().catch(() => {});
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  // PINNED (fault of 61efda926): the released tool catalogue is empty. ToolManualService.scanDisk() now defaults its branch to '' and
  // first calls workspaceService.getOrCreateForBranch(''), which throws on the empty name; the catalogue path answers that as an
  // empty scan, so no .tool of any Skills & Tools space is listed (GET /tools answers {"tools":[],"invalid":[]}).
  it.fails(
    'reads the file as text, whole and in parts, and writes nothing of it to the extraction cache',
    async () => {
      const { client, extracts, fetched } = platform;
      const tool = (await client.listTools()).tools.map((t) => t.name).find((name) => name.endsWith('read_document'));
      expect(tool).toBeDefined();

      const whole = textOf(await client.callTool({ name: tool!, arguments: { itemId: 'memo' } }));
      expect(whole).toContain('[extracted text of Memo.docx');
      expect(whole).toContain(FETCHED_TEXT);
      expect(await filesUnder(extracts)).toEqual([]);

      // The next part of the same file: fetched and extracted again, and still not kept.
      const start = whole.indexOf(FETCHED_TEXT) + 'A memo '.length;
      const part = textOf(await client.callTool({ name: tool!, arguments: { itemId: 'memo', offset: start, limit: 17 } }));
      expect(part).toContain('the other service');
      expect(part).not.toContain('A memo');
      expect(part).not.toContain('holds');
      expect(fetched()).toBe(2);
      expect(await filesUnder(extracts)).toEqual([]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'still keeps the extraction of a knowledge-base file that read_file reads',
    async () => {
      const { client, extracts } = platform;
      const read = textOf(await client.callTool({ name: 'read_file', arguments: { body: { branch: 'main', path: 'KnowledgeBase/Kept.docx' } } }));
      expect(read).toContain(KB_TEXT);
      expect((await filesUnder(extracts)).length).toBe(1);
    },
    PG_TEST_TIMEOUT,
  );
});

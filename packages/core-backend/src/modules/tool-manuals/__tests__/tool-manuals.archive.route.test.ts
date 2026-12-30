import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server as HttpServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { createToolManualsAgentRoutes } from '../tool-manuals.routes.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { IToolManualService } from '../tool-manuals.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { firstRepositorySpaces, releasedPlacesOf, secondRepositorySpace } from '../../../__tests__/released-places.js';
import type { ReleasedPlaces } from '../../spaces/index.js';
import { ConnectionScope } from '../../agent-scope/index.js';

/**
 * `GET /agent/plugins/:folder/archive` — error taxonomy of the plugin-folder
 * probe. An ABSENT folder is a 404; a folder the process cannot lstat
 * (EACCES, EIO) is a real failure that must surface as a 500, because a 404
 * would report a permission problem as "this plugin does not exist" and the
 * caller would delete its local copy of a plugin that is still there.
 */

const KB = 'knowledge-base';

/** The plugin index the suite's plugins are found by: each id, and the catalogue folder it lives in. */
const PLUGINS = {
  catalog: async () => [
    { name: 'gtm', folders: ['Plugins/GTM'] },
    { name: 'private', folders: ['Plugins/Private'] },
  ],
};

let httpServer: HttpServer | undefined;
let root: string;
let wsDir: string;

async function baseUrl(
  pluginIndex?: { catalog(): Promise<{ name: string; folders: string[] }[]> },
  /** What the connection loads, as the verifier resolved it; absent is Myself. */
  connection?: {
    scope: ConnectionScope;
    /** Whether the person may read the plugin's files; default yes. */
    readable?: boolean;
  },
  toolManualService: IToolManualService = {} as unknown as IToolManualService,
  /** Where each plugin folder is kept; the first repository's spaces by default. */
  places?: ReleasedPlaces,
): Promise<string> {
  const app = express();
  const manualAuth: express.RequestHandler = (req, _res, next) => {
    req.toolAuth = { userId: 'u-1', ...(connection ? { connection: connection.scope } : {}) } as never;
    next();
  };
  // One folder per workspace: the default branch's is `wsDir`.
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: workspaceIdForBranch(branch) })),
    getWorkspacePath: vi.fn(async (id: string) => path.join(root, id)),
  } as unknown as WorkspaceService;
  const accessControl = {
    canReadBatch: vi.fn(async (_ws: string, _email: string, rels: string[]) => {
      return new Map(rels.map((r) => [r, connection?.readable ?? true]));
    }),
  } as unknown as IAccessControl;
  app.use(
    '/api',
    createToolManualsAgentRoutes(
      toolManualService,
      manualAuth,
      async () => 'ali@example.com',
      {
        workspaceService,
        accessControl,
        kb: testKbContext({ kbDirName: KB }),
        disk: realDisk(),
        pluginIndex: (pluginIndex ?? PLUGINS) as never,
        places: places ?? releasedPlacesOf(testKbContext({ kbDirName: KB })),
      },
    ),
  );
  httpServer = await new Promise<HttpServer>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = (httpServer.address() as { port: number }).port;
  return `http://127.0.0.1:${port}`;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-archive-'));
  wsDir = path.join(root, workspaceIdForBranch(DEFAULT_BRANCH));
  await fs.mkdir(wsDir, { recursive: true });
});

afterEach(async () => {
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const OPS = { path: 'Agents/ops.agent', name: 'Ops' };
/** A resolver that narrows every connection to `connectors`. */
/** A connection whose bot cannot be used: it loads nothing. */
const UNAVAILABLE = ConnectionScope.unavailable(OPS, 'It loads nothing.', 'fp');

describe('GET /agent/plugins/:folder/archive', () => {
  it('a connection made as a bot archives what the bot may read; one that loads nothing is refused, before anything is read', async () => {
    const pluginDir = path.join(wsDir, KB, 'Plugins', 'GTM');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'mcp.json'), '{"mcpServers":{}}', 'utf-8');
    const archive = async (scope: ConnectionScope) => {
      const base = await baseUrl(undefined, { scope });
      const res = await fetch(`${base}/api/agent/plugins/gtm/archive`);
      await new Promise<void>((r) => httpServer!.close(() => r()));
      httpServer = undefined;
      return res;
    };
    expect((await archive(ConnectionScope.asBot(OPS, null, 'fp'))).status).toBe(200);
    const refused = await archive(UNAVAILABLE);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe('not_available_to_connection');
  });

  it('a connection that loads nothing is refused the same way for a readable folder, an unreadable one and an absent one', async () => {
    const pluginDir = path.join(wsDir, KB, 'Plugins', 'Private');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'mcp.json'), '{"mcpServers":{}}', 'utf-8');
    const answers: Array<{ status: number; body: string }> = [];
    for (const readable of [true, false]) {
      const base = await baseUrl(undefined, { scope: UNAVAILABLE, readable });
      for (const name of ['private', 'nowhere']) {
        const res = await fetch(`${base}/api/agent/plugins/${name}/archive`);
        // The refusal names the folder the caller asked for, and nothing else differs.
        answers.push({ status: res.status, body: (await res.text()).replace(name, '<name>') });
      }
      await new Promise<void>((r) => httpServer!.close(() => r()));
      httpServer = undefined;
    }
    expect(answers[0]!.status).toBe(403);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  });

  it('an unreadable plugin folder answers the 404 an absent one does', async () => {
    const pluginDir = path.join(wsDir, KB, 'Plugins', 'Private');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'mcp.json'), '{"mcpServers":{}}', 'utf-8');
    const base = await baseUrl(undefined, { scope: ConnectionScope.asBot(OPS, null, 'fp'), readable: false });
    const existing = await fetch(`${base}/api/agent/plugins/private/archive`);
    const absent = await fetch(`${base}/api/agent/plugins/Nowhere/archive`);
    expect(existing.status).toBe(404);
    expect(await existing.json()).toEqual(await absent.json());
    expect(absent.status).toBe(404);
  });

  it('zips a readable plugin folder', async () => {
    const pluginDir = path.join(wsDir, KB, 'Plugins', 'GTM');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'web-search.tool'), '{"name":"web_search"}', 'utf-8');
    const base = await baseUrl();
    const res = await fetch(`${base}/api/agent/plugins/gtm/archive`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/zip');
  });

  it('zips a plugin nested below the root by its IDENTITY, which the index maps to its folder', async () => {
    const pluginDir = path.join(wsDir, KB, 'Plugins', 'departments', 'engineering', 'ado');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'plugin.bundle.json'), '{"name":"ado"}', 'utf-8');
    await fs.writeFile(path.join(pluginDir, 'CONVENTIONS.md'), '# conventions', 'utf-8');
    const base = await baseUrl({
      catalog: async () => [{ name: 'ado', folders: ['Plugins/departments/engineering/ado'] }],
    });
    const res = await fetch(`${base}/api/agent/plugins/ado/archive`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/zip');
    // A name the index does not know either is still an absence.
    expect((await fetch(`${base}/api/agent/plugins/nope/archive`)).status).toBe(404);
    // A stray FILE at the root name is not a plugin folder: the identity still resolves.
    await fs.writeFile(path.join(wsDir, KB, 'Plugins', 'ado'), 'not a folder', 'utf-8');
    expect((await fetch(`${base}/api/agent/plugins/ado/archive`)).status).toBe(200);
  });

  it('zips a plugin kept in a space of a second repository, by its id, from that repository', async () => {
    const kb = testKbContext({ kbDirName: KB });
    const vendor = secondRepositorySpace(kb, { name: 'Vendor Tools' });
    const places = releasedPlacesOf(kb, [...firstRepositorySpaces(), vendor]);
    // Only the second repository holds the folder: a read of the first would be an absence.
    const pluginDir = path.join(root, workspaceIdForBranch(kb.defaultBranchOfRepository('second')), KB, 'Kits', 'Billing');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(path.join(pluginDir, 'billing.tool'), '{"name":"billing"}', 'utf-8');
    const base = await baseUrl({ catalog: async () => [{ name: 'billing', folders: ['Vendor Tools/Kits/Billing'] }] }, undefined, undefined, places);
    const res = await fetch(`${base}/api/agent/plugins/billing/archive`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/zip');
    expect(Buffer.from(await res.arrayBuffer()).includes(Buffer.from('billing.tool'))).toBe(true);
  });

  it('404s an absent plugin folder — ENOENT is an absence', async () => {
    const base = await baseUrl();
    const res = await fetch(`${base}/api/agent/plugins/Nope/archive`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('500s when the folder probe fails for a non-ENOENT reason', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const denied: NodeJS.ErrnoException = Object.assign(new Error('EACCES: permission denied'), {
      code: 'EACCES',
    });
    vi.spyOn(fs, 'lstat').mockRejectedValueOnce(denied);
    const base = await baseUrl();
    const res = await fetch(`${base}/api/agent/plugins/gtm/archive`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to archive plugin', requestId: expect.any(String) });
  });
});

describe('GET /tools/:slug/manual', () => {
  it('reads an inline manual for whom the connection acts as, and narrows nothing but a connection that loads nothing', async () => {
    const resolveInlineManual = vi.fn(async () => ({ utcp_version: '1.1.0', manual_version: '1.0.0', tools: [] }));
    const service = { resolveInlineManual } as unknown as IToolManualService;
    let base = await baseUrl(undefined, undefined, service);
    expect((await fetch(`${base}/api/tools/weather/manual`)).status).toBe(200);
    expect(resolveInlineManual).toHaveBeenLastCalledWith('ali@example.com', 'weather', undefined);
    await new Promise<void>((r) => httpServer!.close(() => r()));

    base = await baseUrl(undefined, { scope: UNAVAILABLE }, service);
    // The stub answers a manual whatever it is asked, so the status says the
    // route asked; the filter it was handed is what narrows a real service.
    expect((await fetch(`${base}/api/tools/weather/manual`)).status).toBe(200);
    expect(resolveInlineManual).toHaveBeenLastCalledWith('ali@example.com', 'weather', { within: expect.any(Function) });
    const last = resolveInlineManual.mock.calls.at(-1) as unknown as [string, string, { within: (p: string) => boolean }];
    expect(last[2].within('Plugins/GTM/weather.tool')).toBe(false);
  });
});

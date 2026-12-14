import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { realDisk } from '../../../__tests__/real-disk.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf, withSpaces, withWorkingCopyReads } from '../../../__tests__/released-places.js';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { MemoryAccessRequests } from '../../../__tests__/memory-access-requests.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { AccessRequestsService } from '../../access/access-requests.service.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { ISkillService, SkillSummary } from '../../skills/index.js';
import type { IToolManualService, ToolManualSummary } from '../../tool-manuals/index.js';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import { PluginProvisionError } from '../plugin-provision.service.js';
import { PluginIndexService } from '../plugins.service.js';
import { createPluginCreationRoutes, createPluginsRoutes } from '../plugins.routes.js';
import type { PluginSummary, IPluginIndexService } from '../plugins.contract.js';

/**
 * The plugin routes over HTTP: the sign-in gate, who is shown which plugin
 * and with which verbs, the owner's delete, and the requests to join, which
 * are rows and are answered at once.
 *
 * The plugin index, the access rules and the requests are the real ones over
 * a temp knowledge base. The rules are stated as `access.md` files, which
 * the importer reads once. Provisioning is a stub: the routes are asked what
 * they hand it and when they refuse to.
 */

const KB = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);
const ADMIN = 'admin@bevel.software';
const OLGA = 'olga@bevel.software';
const ALI = 'ali@bevel.software';
const BO = 'bo@bevel.software';
const userOf = (email: string) => ({ id: `u-${email.split('@')[0]}`, email, name: email.split('@')[0]! });

const tmpDirs: string[] = [];

/** The rules of a folder, as an `access.md` states them. */
const rulesFile = (body: string) => `---\n---\n${body}`;
const person = (email: string) => `${email.split('@')[0]} <${email}>`;
/** A plugin Olga runs: she reads, writes and owns it. `more` adds lines. */
const olgas = (more = '') => rulesFile(`read:\n  - ${person(OLGA)}\nwrite:\n  - ${person(OLGA)}\nowner:\n  - ${person(OLGA)}\n${more}`);
/** A plugin kept private to Olga: read denied to everyone, nobody else named. */
const PRIVATE = rulesFile(`read:\n  - deny everyone\n  - ${person(OLGA)}\nwrite:\n  - ${person(OLGA)}\nowner:\n  - ${person(OLGA)}\n`);

interface HarnessOpts {
  /** The rules of each plugin folder, by folder name. Absent: Olga's. */
  rules?: Record<string, string>;
  /** Override the whole index (used to force the 500 path). */
  index?: IPluginIndexService;
  skills?: SkillSummary[];
  tools?: ToolManualSummary[];
}

async function makeHarness(opts: HarnessOpts = {}) {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-plugins-routes-'));
  tmpDirs.push(workspaceDir);
  const kbRoot = path.join(workspaceDir, KB);
  // Folder, identity, display name. GTM's three spellings are all different:
  // nothing here may read the folder for either name.
  const fixtures: [string, string, string][] = [
    ['GTM', 'gtm', 'Google Tag Manager'],
    ['Finance', 'finance', 'Finance'],
  ];
  await fs.mkdir(kbRoot, { recursive: true });
  await fs.writeFile(path.join(kbRoot, 'roles.yaml'), `roles:\n  Admin:\n    - ${ADMIN}\n`);
  await fs.writeFile(path.join(kbRoot, 'access.md'), rulesFile('write:\n  - Admin\n'));
  for (const [folder, name, displayName] of fixtures) {
    await fs.mkdir(path.join(kbRoot, 'Plugins', folder), { recursive: true });
    await fs.writeFile(path.join(kbRoot, 'Plugins', folder, 'plugin.json'), `{"name":"${name}","displayName":"${displayName}"}`);
    await fs.writeFile(path.join(kbRoot, 'Plugins', folder, 'access.md'), opts.rules?.[folder] ?? olgas());
  }

  const workspaceService = withWorkingCopyReads(
    {
      getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: workspaceIdForBranch(branch) })),
      getWorkspacePath: async () => workspaceDir,
    },
    KB,
  ) as unknown as WorkspaceService;
  const kb = testKbContext({ kbDirName: KB });
  const accessControl = new FixtureAccessControlService(workspaceService, KB);
  const store = new MemoryAccessRequests();
  const requests = new AccessRequestsService({
    store,
    rules: accessControl.fixture.live,
    accessControl,
    spaces: () => accessControl.fixture.theSpaces(),
  });
  const index =
    opts.index ??
    withSpaces(
      new PluginIndexService(
        workspaceService,
        accessControl,
        { listSkills: async () => opts.skills ?? [] } as unknown as ISkillService,
        { listAllSummaries: async () => opts.tools ?? [] } as unknown as IToolManualService,
        kb,
        new KbPluginSource(realDisk(), kb),
      ),
      kb,
    );

  // Who is calling: a header the suite sets, as a session would.
  const callerOf = (req: express.Request) => {
    const email = req.header('x-caller');
    return email ? userOf(email) : null;
  };
  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    const caller = callerOf(req);
    if (caller) {
      req.userEmail = caller.email;
      req.userId = caller.id;
    }
    next();
  });
  const provision = {
    createPlugin: vi.fn(async () => ({ folder: 'GTM', created: true })),
    ensurePersonalPlugin: vi.fn(async () => ({ folder: 'personal-u-1', created: false })),
    deletePlugin: vi.fn(async () => undefined),
  };
  app.use('/api', createPluginCreationRoutes(provision as never, async (req) => callerOf(req)));
  app.use('/api', createPluginsRoutes(index, accessControl, requests, provision as never, async (req) => callerOf(req), releasedPlacesOf(kb)));

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (as: string | null, method: string, url: string, body?: unknown) =>
    fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...(as ? { 'x-caller': as } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const list = async (as: string) => {
    const res = await call(as, 'GET', '/plugins');
    const body = (await res.json()) as { plugins: PluginSummary[] };
    return { status: res.status, plugins: body.plugins, byName: new Map(body.plugins.map((p) => [p.name, p])) };
  };
  return { server, call, list, accessControl, store, provision };
}

function close(s: Server): Promise<void> {
  return new Promise((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
}

describe('/api/plugins routes', () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) await close(server);
    server = null;
    await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  it('401s every endpoint when nobody is signed in', async () => {
    const h = await makeHarness();
    server = h.server;
    for (const [method, url] of [
      ['GET', '/plugins'],
      ['POST', '/plugins/gtm/join-request'],
      ['GET', '/plugins/gtm/join-requests'],
      ['POST', '/plugins/gtm/join-requests/request-1/approve'],
      ['DELETE', '/plugins/gtm'],
      ['POST', '/plugins/personal'],
    ] as const) {
      expect((await h.call(null, method, url)).status, `${method} ${url}`).toBe(401);
    }
    expect(h.provision.ensurePersonalPlugin).not.toHaveBeenCalled();
  });

  it('POST /plugins hands the service the name and the space or folder of one to make it in', async () => {
    const h = await makeHarness();
    server = h.server;
    expect((await h.call(ALI, 'POST', '/plugins', { name: 'Sales', in: 'Plugins' })).status).toBe(201);
    expect(h.provision.createPlugin).toHaveBeenLastCalledWith(expect.objectContaining({ email: ALI }), 'Sales', 'Plugins');
    expect((await h.call(ALI, 'POST', '/plugins', { name: 'Sales', in: 'Plugins/Teams/EU' })).status).toBe(201);
    expect(h.provision.createPlugin).toHaveBeenLastCalledWith(expect.anything(), 'Sales', 'Plugins/Teams/EU');
    // No place, or a place that is not a string, is a bad request, not a service error.
    expect((await h.call(ALI, 'POST', '/plugins', { name: 'Sales' })).status).toBe(400);
    expect((await h.call(ALI, 'POST', '/plugins', { name: 'Sales', in: 7 })).status).toBe(400);
    expect(h.provision.createPlugin).toHaveBeenCalledTimes(2);
  });

  it("POST /plugins/personal ensures the caller's own space and returns it, and keeps the service's own status", async () => {
    const h = await makeHarness();
    server = h.server;
    const res = await h.call(ALI, 'POST', '/plugins/personal');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ folder: 'personal-u-1', created: false });
    expect(h.provision.ensurePersonalPlugin).toHaveBeenCalledWith(expect.objectContaining({ email: ALI }));

    // A 503 for incomplete discovery can be tried again, which a 500 would not say.
    h.provision.ensurePersonalPlugin.mockRejectedValueOnce(new PluginProvisionError('Plugin discovery is incomplete', 503));
    const refused = await h.call(ALI, 'POST', '/plugins/personal');
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'Plugin discovery is incomplete' });
  });

  it('lists the plugins a member reads, sorted, with the counts of what each holds', async () => {
    const h = await makeHarness({
      skills: [{ name: 'outreach', description: '', path: 'Plugins/GTM/outreach' }],
      tools: [
        { slug: 'ledger', name: 'ledger', path: 'Plugins/Finance/ledger.tool', type: 'inline' },
        { slug: 'slack', name: 'slack', path: 'Plugins/slack.tool', type: 'inline' },
      ],
    });
    server = h.server;
    const { status, plugins } = await h.list(OLGA);
    expect(status).toBe(200);
    // Named by identity and labelled by display name, both the manifest's.
    expect(plugins.map((g) => [g.name, g.displayName])).toEqual([
      ['finance', 'Finance'],
      ['gtm', 'Google Tag Manager'],
    ]);
    // An empty `linkedRoots` says that nothing is linked; a dropped mapping would be `undefined`.
    expect(plugins[0]).toMatchObject({ canRead: true, canWrite: true, isOwner: true, skillCount: 0, toolCount: 1, linkedRoots: [] });
    expect(plugins[1]).toMatchObject({ canRead: true, skillCount: 1, toolCount: 0, linkedRoots: [] });
    expect(plugins[1]!.owners.users.map((u) => u.email)).toEqual([OLGA]);
  });

  it("carries the index's broken-link count, linked roots and warnings into the summary", async () => {
    const entry = {
      name: 'gtm',
      displayName: 'GTM',
      folders: ['Plugins/GTM'],
      linkedRoots: ['Skills/Testing'],
      linksAreManaged: true,
      skillCount: 2,
      toolCount: 0,
      brokenLinks: 2,
      owners: { roles: [], users: [] },
      writers: { roles: [], users: [] },
      readers: { restricted: true, roles: [], users: [] },
      isPrivate: false,
      warnings: ['mcpProfile "global" named but no registry could be read'],
    };
    const h = await makeHarness({ index: { catalog: async () => [entry], invalidate: () => {} } as unknown as IPluginIndexService });
    server = h.server;
    const { plugins } = await h.list(OLGA);
    expect(plugins).toHaveLength(1);
    expect(plugins[0]).toMatchObject({
      name: 'gtm',
      brokenLinks: 2,
      linkedRoots: ['Skills/Testing'],
      warnings: ['mcpProfile "global" named but no registry could be read'],
    });
  });

  it('lists a plugin that is not private, locked, for someone who cannot read it', async () => {
    const h = await makeHarness();
    server = h.server;
    const { byName } = await h.list(ALI);
    expect(byName.get('gtm')).toMatchObject({ canRead: false, canWrite: false, isOwner: false, hasRequested: false, requestId: null });
    // And it is locked for real: the verdict behind the page is a refusal.
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/GTM/plugin.json')).toBe(false);
  });

  it('omits a private plugin for everyone who cannot read it, an Admin included: nothing about it leaves the backend', async () => {
    const h = await makeHarness({ rules: { Finance: PRIVATE } });
    server = h.server;
    for (const caller of [ALI, ADMIN]) {
      const res = await h.call(caller, 'GET', '/plugins');
      const raw = await res.text();
      expect(raw, caller).not.toMatch(/finance/i);
      expect((JSON.parse(raw) as { plugins: PluginSummary[] }).plugins.map((p) => p.name), caller).toEqual(['gtm']);
    }
    // Its owner sees it, marked private.
    expect((await h.list(OLGA)).byName.get('finance')).toMatchObject({ canRead: true, isOwner: true, isPrivate: true });
    // Asking to join it, answering for it and deleting it answer as for a plugin that is not there.
    for (const caller of [ALI, ADMIN]) {
      for (const [method, url] of [
        ['POST', '/plugins/finance/join-request'],
        ['DELETE', '/plugins/finance'],
      ] as const) {
        const [hidden, unknown] = [await h.call(caller, method, url), await h.call(caller, method, url.replace('finance', 'nope'))];
        expect(hidden.status, `${caller} ${method} ${url}`).toBe(404);
        expect(await hidden.json()).toEqual(await unknown.json());
      }
      expect(await (await h.call(caller, 'GET', '/plugins/finance/join-requests')).json()).toEqual({ requests: [] });
    }
    expect(h.store.rows).toEqual([]);
    expect(h.provision.deletePlugin).not.toHaveBeenCalled();
  });

  it('shows the verbs each caller holds: a reader reads, a writer manages, only an owner owns, and an Admin who reads manages', async () => {
    const h = await makeHarness({
      rules: { GTM: olgas().replace(`write:\n  - ${person(OLGA)}\n`, `write:\n  - ${person(OLGA)}\n  - ${person(BO)}\n`) },
    });
    server = h.server;
    // Bo writes GTM and does not own it. Olga owns it.
    expect((await h.list(BO)).byName.get('gtm')).toMatchObject({ canRead: true, canWrite: true, isOwner: false });
    expect((await h.list(OLGA)).byName.get('gtm')).toMatchObject({ canRead: true, canWrite: true, isOwner: true });
    // The Admin floor reads and writes a plugin that is not private, and owns nothing.
    expect((await h.list(ADMIN)).byName.get('gtm')).toMatchObject({ canRead: true, canWrite: true, isOwner: false });
    expect((await h.list(ALI)).byName.get('gtm')).toMatchObject({ canRead: false, canWrite: false, isOwner: false });
  });

  it('delete: 404 for unknown and for someone who does not own it, a writer and an Admin included', async () => {
    const h = await makeHarness({
      rules: { GTM: olgas().replace(`write:\n  - ${person(OLGA)}\n`, `write:\n  - ${person(OLGA)}\n  - ${person(BO)}\n`) },
    });
    server = h.server;
    for (const [caller, name] of [
      [OLGA, 'Nope'],
      [BO, 'gtm'],
      [ADMIN, 'gtm'],
      [ALI, 'gtm'],
    ] as const) {
      const res = await h.call(caller, 'DELETE', `/plugins/${name}`);
      expect(res.status, `${caller} ${name}`).toBe(404);
      expect(await res.json()).toEqual({ error: 'Unknown plugin', kind: 'unknown-plugin' });
    }
    expect(h.provision.deletePlugin).not.toHaveBeenCalled();
  });

  it('delete: an owner deletes through the provision door, found by identity and deleted by folder', async () => {
    const h = await makeHarness();
    server = h.server;
    const res = await h.call(OLGA, 'DELETE', '/plugins/gtm');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.provision.deletePlugin).toHaveBeenCalledWith(expect.objectContaining({ email: OLGA }), 'Plugins/GTM');
  });

  it("delete: passes a provision refusal through with the service's own status and words, and 500s with its own when the mechanism fails", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = await makeHarness();
    server = h.server;
    h.provision.deletePlugin.mockRejectedValueOnce(new PluginProvisionError('Unknown plugin', 404));
    const refused = await h.call(OLGA, 'DELETE', '/plugins/gtm');
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: 'Unknown plugin' });
    h.provision.deletePlugin.mockRejectedValueOnce(new Error('push refused'));
    const failed = await h.call(OLGA, 'DELETE', '/plugins/gtm');
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: 'Failed to delete the plugin' });
    error.mockRestore();
  });

  it('join-request: 404 for a plugin that is not there, 409 for someone who reads it already', async () => {
    const h = await makeHarness();
    server = h.server;
    const unknown = await h.call(ALI, 'POST', '/plugins/nope/join-request');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'Unknown plugin', kind: 'unknown-plugin' });
    const member = await h.call(OLGA, 'POST', '/plugins/gtm/join-request');
    expect(member.status).toBe(409);
    expect(await member.json()).toMatchObject({ kind: 'already-readable' });
    expect(h.store.rows).toEqual([]);
  });

  it('join-request: records the ask as one row, shows it as requested, and gives no access yet', async () => {
    const h = await makeHarness();
    server = h.server;
    const first = await h.call(ALI, 'POST', '/plugins/gtm/join-request');
    expect(first.status).toBe(200);
    const asked = (await first.json()) as { ok: boolean; state: string; id: string };
    expect(asked).toEqual({ ok: true, state: 'pending', id: expect.any(String) });
    // Two clicks leave one request.
    expect(((await (await h.call(ALI, 'POST', '/plugins/gtm/join-request')).json()) as { id: string }).id).toBe(asked.id);
    expect(h.store.rows).toHaveLength(1);
    expect(h.store.rows[0]).toMatchObject({ requesterEmail: ALI, verb: 'read', status: 'pending' });

    expect((await h.list(ALI)).byName.get('gtm')).toMatchObject({ canRead: false, hasRequested: true, requestId: asked.id });
    // Somebody else's request is not Bo's, and the other plugin is not asked for.
    expect((await h.list(BO)).byName.get('gtm')).toMatchObject({ hasRequested: false, requestId: null });
    expect((await h.list(ALI)).byName.get('finance')).toMatchObject({ hasRequested: false });
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/GTM')).toBe(false);
  });

  it('join-requests: whoever manages the plugin gets the list; anyone else gets none, without being told why', async () => {
    const h = await makeHarness();
    server = h.server;
    const { id } = (await (await h.call(ALI, 'POST', '/plugins/gtm/join-request')).json()) as { id: string };
    const listed = (await (await h.call(OLGA, 'GET', '/plugins/gtm/join-requests')).json()) as { requests: Record<string, unknown>[] };
    expect(listed.requests).toEqual([expect.objectContaining({ id, requesterEmail: ALI, requesterName: 'ali', verb: 'read' })]);
    // An Admin reads this plugin, so may answer for it too.
    expect(((await (await h.call(ADMIN, 'GET', '/plugins/gtm/join-requests')).json()) as { requests: unknown[] }).requests).toHaveLength(1);
    for (const [caller, name] of [
      [ALI, 'gtm'],
      [BO, 'gtm'],
      [OLGA, 'nope'],
    ] as const) {
      const res = await h.call(caller, 'GET', `/plugins/${name}/join-requests`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ requests: [] });
    }
  });

  it('approve: only whoever manages the plugin may, and the requester reads it at once', async () => {
    const h = await makeHarness();
    server = h.server;
    const { id } = (await (await h.call(ALI, 'POST', '/plugins/gtm/join-request')).json()) as { id: string };

    // The requester, a stranger, and a request that is not this plugin's: each a 404 that changes nothing.
    for (const [caller, url] of [
      [ALI, `/plugins/gtm/join-requests/${id}/approve`],
      [BO, `/plugins/gtm/join-requests/${id}/approve`],
      [OLGA, `/plugins/finance/join-requests/${id}/approve`],
      [OLGA, '/plugins/gtm/join-requests/request-99/approve'],
    ] as const) {
      const res = await h.call(caller, 'POST', url);
      expect(res.status, `${caller} ${url}`).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
    }
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/GTM')).toBe(false);
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/Finance')).toBe(false);

    const approved = await h.call(OLGA, 'POST', `/plugins/gtm/join-requests/${id}/approve`);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ ok: true, state: 'approved' });
    // Read, and no more than read, on that plugin alone.
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/GTM/plugin.json')).toBe(true);
    expect(await h.accessControl.canWrite(wsId, ALI, 'Plugins/GTM/plugin.json')).toBe(false);
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/Finance')).toBe(false);
    expect((await h.list(ALI)).byName.get('gtm')).toMatchObject({ canRead: true, canWrite: false, hasRequested: false });
    // Answered once: a second answer finds nothing pending.
    expect((await h.call(OLGA, 'POST', `/plugins/gtm/join-requests/${id}/approve`)).status).toBe(404);
    expect(((await (await h.call(OLGA, 'GET', '/plugins/gtm/join-requests')).json()) as { requests: unknown[] }).requests).toEqual([]);
  });

  it('decline: gives no access, hands the button back, and the next ask is a new request', async () => {
    const h = await makeHarness();
    server = h.server;
    const { id } = (await (await h.call(ALI, 'POST', '/plugins/gtm/join-request')).json()) as { id: string };
    const declined = await h.call(OLGA, 'POST', `/plugins/gtm/join-requests/${id}/decline`);
    expect(declined.status).toBe(200);
    expect(await declined.json()).toEqual({ ok: true, state: 'declined' });
    expect(await h.accessControl.canRead(wsId, ALI, 'Plugins/GTM')).toBe(false);
    expect((await h.list(ALI)).byName.get('gtm')).toMatchObject({ canRead: false, hasRequested: false, requestId: null });

    const again = (await (await h.call(ALI, 'POST', '/plugins/gtm/join-request')).json()) as { id: string };
    expect(again.id).not.toBe(id);
    expect((await h.list(ALI)).byName.get('gtm')).toMatchObject({ hasRequested: true, requestId: again.id });
  });

  it('500s with { error: "Failed to list plugins" } when the index throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = await makeHarness({
      index: {
        catalog: async () => {
          throw new Error('boom');
        },
        invalidate: () => {},
      },
    });
    server = h.server;
    const res = await h.call(OLGA, 'GET', '/plugins');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to list plugins' });
    error.mockRestore();
  });
});

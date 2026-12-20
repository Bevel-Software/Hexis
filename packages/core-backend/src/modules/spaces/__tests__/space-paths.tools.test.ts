import type { Server as HttpServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalFilesystem } from '@mastra/core/workspace';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { createToolHandlerFactory } from '../../tool-helpers/tool-handler.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import type { ToolAuth } from '../../tool-auth/index.js';
import { registerWorkspaceTools } from '../../workspace/workspace.tools.js';
import { RoutineWritePolicyService } from '../../workspace/routine-write-policy.js';
import { VersionControlHooks } from '../../version-control/version-control-hooks.js';
import { DocExtractService, ToolDescriptionNotes, WorkerDocumentExtractor } from '../../workspace/index.js';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { importAccessRules } from '../../access/access-import.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { RepositoryRecord } from '../../repositories/index.js';
import { SpaceDirectory } from '../space-directory.js';
import type { SpaceRecord } from '../spaces.contract.js';

/**
 * The agent tools over a deployment with a space in a repository of its own.
 *
 * An agent names every file as `<kbDirName>/<Space>/<rest>` on the default
 * branch. For a space of the first repository that is the path it always
 * was. For the space `Handbook`, kept in the repository `handbook`, the call
 * runs on that repository's default branch at the path from its root, and
 * what the tool answers names the space path again.
 */

const KB = 'knowledge-base';
const MAIN = '~primary~main';
const HANDBOOK = branchRefFor('handbook', 'main');
const ADMIN = 'admin@x.io';
const ENG = 'eng@x.io';

const TREES: Record<string, Record<string, string>> = {
  [MAIN]: {
    'KnowledgeBase/Welcome.md': '# Welcome\n',
  },
  [HANDBOOK]: {
    'access.md': '---\n---\nread:\n  - Engineer\nwrite:\n  - Engineer\n',
    'Guide.md': '# Guide\n',
    'Policies/Leave.md': '# Leave\n',
  },
};

/** What each space holds, by space id and path inside the space. An `access.md` states the rules of its folder. */
const SPACE_FILES: Record<string, Record<string, string>> = {
  'space-KnowledgeBase': {
    'access.md': '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n',
    'Welcome.md': TREES[MAIN]!['KnowledgeBase/Welcome.md']!,
  },
  'space-Handbook': TREES[HANDBOOK]!,
};

let root = '';
let docCache = '';
let base = '';
let server: HttpServer;
let caller = ENG;

const wsDir = (branch: string) => join(root, workspaceIdForBranch(branch));

const repository = (key: string): RepositoryRecord =>
  ({ id: `repo-${key}`, key, defaultBranch: 'main', source: key === 'primary' ? 'external' : 'managed' }) as RepositoryRecord;
const space = (name: string, key: string, folder: string): SpaceRecord =>
  ({ id: `space-${name}`, app: 'knowledge', name, kind: 'space', repositoryId: `repo-${key}`, folder, formerNames: [], deletedAt: null }) as unknown as SpaceRecord;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'space-paths-tools-'));
  for (const [branch, tree] of Object.entries(TREES)) {
    for (const [rel, text] of Object.entries(tree)) {
      const abs = join(wsDir(branch), KB, rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }
  }
  const kb = testKbContext({ kbDirName: KB, branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
  kb.applyRepositories(new Map([['handbook', 'main']]));
  const workspaceService = {
    getWorkspacePath: async (id: string) => join(root, id),
    ensureRemotesFetched: async () => undefined,
    getOrCreateForBranch: async (branch: string) => {
      if (!(branch in TREES)) throw new BranchNotFoundError(branch);
      return { id: workspaceIdForBranch(branch) };
    },
    readFile: async (id: string, rel: string) => readFile(join(root, id, rel), 'utf-8'),
  } as unknown as WorkspaceService;
  const directory = new SpaceDirectory({
    spaces: { list: async () => [space('KnowledgeBase', 'primary', 'KnowledgeBase'), space('Handbook', 'handbook', '')] },
    repositories: { list: async () => [repository('primary'), repository('handbook')] },
    defaults: kb,
  } as never);
  await directory.load();
  // The rules of each space, stated as text and brought in as rows.
  const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN], Engineer: [ENG] } });
  const { access, rules } = accessOverMemory(rolesGroups, { spaces: directory.spaces() });
  for (const [spaceId, files] of Object.entries(SPACE_FILES)) {
    rules.addSpace(spaceId, spaceId);
    for (const file of Object.keys(files)) {
      const parts = file.split('/');
      for (let i = 1; i < parts.length; i++) rules.putNode(spaceId, parts.slice(0, i).join('/'), 'folder');
      rules.putNode(spaceId, file, 'file');
    }
    await importAccessRules(rules, await rolesGroups.current(), {
      spaceId,
      files: Object.entries(files).map(([path, text]) => ({ path, text })),
    });
  }

  const resolve = async (auth: ToolAuth, signal: AbortSignal, sessionId?: string): Promise<ToolContext> => ({
    user: { id: caller, email: caller, name: caller },
    scope: auth.scope,
    source: auth.source,
    sessionId,
    abortSignal: signal,
    workspaceService: workspaceService as never,
    versionControlService: {} as never,
    events: {} as never,
    getFilesystem: async (branch: string) => new LocalFilesystem({ basePath: wsDir(branch), contained: true }),
  });
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const toolAuth = ((req, _res, next) => {
    req.toolAuth = { source: 'internal', userId: caller, scope: 'write' };
    next();
  }) as express.RequestHandler;
  docCache = await mkdtemp(join(tmpdir(), 'space-paths-tools-doc-'));
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    toolAuth,
    createToolHandlerFactory(resolve),
    new DocExtractService(docCache, new WorkerDocumentExtractor()),
    access,
    kb,
    { recoveryBotEmail: 'recovery-bot@bevel.local', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    directory,
  );
  app.use('/api', router);
  server = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(root, { recursive: true, force: true });
  await rm(docCache, { recursive: true, force: true });
});

async function call(tool: string, body: Record<string, unknown>, as = ENG): Promise<{ status: number; body: Record<string, unknown> }> {
  caller = as;
  const res = await fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const names = (listing: Record<string, unknown>) => (listing.entries as Array<{ name: string }>).map((e) => e.name).sort();

describe('agent tools over a space in its own repository', () => {
  it('reads a file of the space by its space path, on the default branch', async () => {
    const res = await call('read_file', { branch: MAIN, path: `${KB}/Handbook/Guide.md` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.content).toBe('# Guide\n');
  });

  it('names a picture and a file it cannot show by the space path it was asked', async () => {
    const policies = join(wsDir(HANDBOOK), KB, 'Policies');
    await writeFile(join(policies, 'logo.png'), 'a picture');
    await writeFile(join(policies, 'old.doc'), Buffer.from([0xd0, 0xcf, 0x00]));
    try {
      const picture = await call('read_file', { branch: MAIN, path: `${KB}/Handbook/Policies/logo.png` });
      expect(picture.body.note).toContain(`[image: ${KB}/Handbook/Policies/logo.png`);
      const old = await call('read_file', { branch: MAIN, path: `${KB}/Handbook/Policies/old.doc` });
      expect(old.body.content).toContain(`[${KB}/Handbook/Policies/old.doc is a legacy office format`);
    } finally {
      await rm(join(policies, 'logo.png'));
      await rm(join(policies, 'old.doc'));
    }
  });

  it('still reads a file of a first space exactly as before', async () => {
    const res = await call('read_file', { branch: MAIN, path: `${KB}/KnowledgeBase/Welcome.md` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.content).toBe('# Welcome\n');
  });

  it('lists a folder of the space, and answers the space path it was asked', async () => {
    const res = await call('list_files', { branch: MAIN, path: `${KB}/Handbook` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.path).toBe(`${KB}/Handbook`);
    expect(names(res.body)).toEqual(['Guide.md', 'Policies', 'access.md']);
    const inner = await call('list_files', { branch: MAIN, path: `${KB}/Handbook/Policies` });
    expect(inner.body.path).toBe(`${KB}/Handbook/Policies`);
    expect(names(inner.body)).toEqual(['Leave.md']);
  });

  it('shows the space at the repository root to whoever may read it, and to nobody else', async () => {
    const forEngineer = await call('list_files', { branch: MAIN, path: KB }, ENG);
    expect(forEngineer.status, JSON.stringify(forEngineer.body)).toBe(200);
    expect(names(forEngineer.body)).toContain('Handbook');
    expect(names(forEngineer.body)).toContain('KnowledgeBase');
    const handbook = (forEngineer.body.entries as Array<{ name: string; type: string; canWrite: boolean }>).find((e) => e.name === 'Handbook');
    expect(handbook).toMatchObject({ type: 'directory', canWrite: true });
    const forStranger = await call('list_files', { branch: MAIN, path: KB }, 'stranger@x.io');
    expect(names(forStranger.body)).not.toContain('Handbook');
  });

  it("judges a read by the space's own rules and the deployment's roles", async () => {
    const res = await call('read_file', { branch: MAIN, path: `${KB}/Handbook/Guide.md` }, 'stranger@x.io');
    expect(res.status).toBe(403);
  });

  it('refuses one call whose paths lie in two repositories', async () => {
    const res = await call('copy_file', {
      branch: MAIN,
      src: `${KB}/Handbook/Guide.md`,
      dest: `${KB}/KnowledgeBase/Guide.md`,
    });
    expect(res.status).toBe(400);
    expect(res.body.kind).toBe('space-branch-mismatch');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { WorkspaceMutex } from '../../kb-fs/index.js';
import { LOCKS } from '../../../contracts/locks.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { StarterPackSpace } from '../onboarding.contract.js';
import { CLAIM_TTL_MS, StarterPackError, StarterPackService, commitSubjectOf, packSpaceNames, summaryOf } from '../starter-pack.service.js';

/**
 * The starter-pack question end to end against real checkout folders, with
 * the lock/commit pipeline, the admin check and the spaces stubbed at their
 * seams: who is asked and when, that a choice makes the pack's own spaces
 * (D126) and writes ONE commit of only what is absent into each, with the
 * plugin run by the admin who chose it, and that the question is not asked
 * twice.
 */

const KB = 'knowledge-base';
const ADMIN: AuthUser = { id: 'u-admin', email: 'ada@example.com', name: 'Ada Admin' } as AuthUser;
const MEMBER: AuthUser = { id: 'u-member', email: 'mo@example.com', name: 'Mo Member' } as AuthUser;

const SHIPPED_ACCESS = ['---', 'read:', '  - everyone', '---', 'read:', '  - everyone', 'write:', '  - Admin', ''].join('\n');

/** The branch a space kept by Hexis is read on, as the fake spaces make it. */
const branchOfSpace = (name: string) => `~${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}~main`;
const SALES_BRANCH = branchOfSpace('Sales');
const SALES_SKILLS_BRANCH = branchOfSpace('Sales Skills and Tools');
const SALES_WS = workspaceIdForBranch(SALES_BRANCH);
const SALES_SKILLS_WS = workspaceIdForBranch(SALES_SKILLS_BRANCH);

/** The spaces a deployment older than spaces has: its first repository's folders. */
const FIRST_SPACES: StarterPackSpace[] = [
  { name: 'KnowledgeBase', app: 'knowledge', source: 'first', defaultBranch: '~primary~target-company-state' },
  { name: 'Skills', app: 'skills', source: 'first', defaultBranch: '~primary~target-company-state' },
  { name: 'Plugins', app: 'skills', source: 'first', defaultBranch: '~primary~target-company-state' },
];

let packsDir = '';
let root = '';

async function put(base: string, rel: string, content: string): Promise<void> {
  const abs = path.join(base, ...rel.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
}

/** The checkout of a workspace, by its id: one folder each. */
const wsDir = (workspaceId: string) => path.join(root, workspaceId);
/** The repository folder of the checkout of the space read on `branch`. */
const repoOf = (branch: string) => path.join(wsDir(workspaceIdForBranch(branch)), KB);
/** The first repository's checkout (the default branch's). */
const firstRepo = () => repoOf(testKbContext().defaultBranch);

/** The lock every acquire here is granted, as the lock service words one. */
const GRANTED = { holderName: 'x', acquiredAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:01:00.000Z' };

type Commit = [string, AuthUser, string, string[]];

/**
 * `store` stands for the deployment-settings table and `spaces` for the
 * spaces table: pass the same to two harnesses and they are two replicas
 * sharing a database.
 */
function harness({
  admins = [ADMIN.email],
  store = {} as Record<string, string>,
  spaces = [] as StarterPackSpace[],
} = {}) {
  const settings = {
    reload: vi.fn(async (key: string) => store[key] ?? ''),
    record: vi.fn(async (entries: Record<string, string>) => {
      Object.assign(store, entries);
    }),
    recordIfAbsent: vi.fn(async (key: string, value: string) => {
      if (key in store) return false;
      store[key] = value;
      return true;
    }),
    swapIfValue: vi.fn(async (key: string, expected: string, next: string | null) => {
      if (store[key] !== expected) return false;
      if (next === null) delete store[key];
      else store[key] = next;
      return true;
    }),
  };
  const kb = testKbContext({ kbDirName: KB });
  /** The spaces of the deployment; a new one is kept by Hexis, on a branch of its own repository. */
  const spaceService = {
    list: vi.fn(async () => [...spaces]),
    create: vi.fn(async (request: { app: 'knowledge' | 'skills'; name: string; createdBy: string; creatorEmail: string }) => {
      const made: StarterPackSpace = { name: request.name, app: request.app, source: 'hexis', defaultBranch: branchOfSpace(request.name) };
      spaces.push(made);
      await fs.mkdir(repoOf(made.defaultBranch!), { recursive: true });
      return made;
    }),
  };
  // The plugin creation's identity lock, as `PluginProvisionService.withIdentities` keys it.
  const locks = new WorkspaceMutex(LOCKS.plugin);
  /** The keys the service asked for, in order — noted before the lock is granted. */
  const lockRequests: string[] = [];
  /** Plugins of any Skills and Tools space, by the name they answer to → their catalogue path. */
  const otherPlugins = new Map<string, string>();
  const pluginLocks = {
    withIdentities: <T>(names: string[], fn: () => Promise<T>) => {
      const keys = names.map((n) => `plugin:${n.toLowerCase()}`);
      lockRequests.push(...keys);
      return locks.runAll(keys, fn);
    },
    pluginNamed: vi.fn(async (name: string) => otherPlugins.get(name.toLowerCase()) ?? null),
  };
  /** The paths a commit holds, as `<workspace id>:<path>`: HEAD, as far as a reset cares. */
  const committed = new Set<string>();
  const versionControl = {
    acquireLock: vi.fn(async () => ({ acquired: true, lock: GRANTED })),
    // A batch's ownership check answers the lock the acquire granted: the
    // same holder and the same `acquiredAt`, which is what makes it that lock.
    heartbeatLock: vi.fn(async () => GRANTED),
    releaseLock: vi.fn(async () => null),
    // Resets a path to HEAD: a no-op for a path a commit holds, and for a file
    // HEAD never had (every file a pack writes is new to its space), the
    // reset takes it away, as `git checkout` of such a path does. This is
    // how a batch's own failed writes are discarded.
    releaseLockNoCommit: vi.fn(async (workspaceId: string, _branch: string, inputPath: string) => {
      if (committed.has(`${workspaceId}:${inputPath}`)) return;
      await fs.rm(path.join(wsDir(workspaceId), ...inputPath.split('/')), { force: true });
    }),
    releaseLockUntouched: vi.fn(async () => undefined),
    commitChanges: vi.fn(async (workspaceId: string, _author: AuthUser, _subject: string, paths: string[]) => {
      for (const p of paths) committed.add(`${workspaceId}:${p}`);
      return { sha: 'abc' };
    }),
  };
  const commits = () => versionControl.commitChanges.mock.calls as unknown as Commit[];
  const events = { emit: vi.fn() };
  /**
   * Who may read what: everything, unless a test narrows it by path — a
   * folder's name closes what is below it, as the folder chain does in the
   * real verdict.
   */
  const unreadable = new Set<string>();
  const denied = (p: string) => [...unreadable].some((u) => p === u || p.startsWith(`${u}/`));
  const accessControl = {
    canReadBatch: vi.fn(async (_ws: string, _email: string, paths: string[]) => new Map(paths.map((p) => [p, !denied(p)]))),
  };
  /** Where the rules of a pack's plugin are written: the composition root's, recorded here. */
  const seedPluginRules = vi.fn<(workspaceId: string, user: AuthUser, folder: string, plugin: string, shipped: string | null) => Promise<void>>(
    async () => undefined,
  );
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: workspaceIdForBranch(branch) })),
    getWorkspacePath: vi.fn(async (workspaceId: string) => wsDir(workspaceId)),
    hasBootstrappedWorkspace: vi.fn(async () => true),
  };
  const svc = new StarterPackService({
    packsDir,
    kb,
    disk: realDisk(),
    spaces: spaceService,
    pluginLocks,
    workspaceService,
    versionControl: versionControl as unknown as IVersionControlService,
    adminAccess: { isAdmin: async (email) => admins.includes(email ?? '') },
    settings: settings as never,
    accessControl,
    seedPluginRules,
    events,
    // The two locks as the composition root makes them: a choice is taken
    // first, a plugin's name inside it, which is their order.
    choosing: new WorkspaceMutex(LOCKS.starterPack),
  });
  return {
    svc,
    store,
    spaces,
    spaceService,
    settings,
    locks,
    lockRequests,
    otherPlugins,
    pluginLocks,
    versionControl,
    commits,
    events,
    accessControl,
    unreadable,
    seedPluginRules,
  };
}

/** A deployment older than spaces, its knowledge folder holding the starter guide its template seeded and nothing else. */
async function olderDeployment() {
  await put(firstRepo(), 'KnowledgeBase/How to get started.md', '# How to get started\n');
  await put(firstRepo(), 'Plugins/.gitkeep', '');
  return [...FIRST_SPACES];
}

beforeEach(async () => {
  packsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-packs-'));
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-pack-ws-'));
  await put(
    packsDir,
    'sales/pack.yaml',
    [
      'id: sales',
      'name: Sales',
      'description: Pages about what you sell.',
      'order: 2',
      'firstPagePrompt: Fill in the Customers page.',
      'suggestedPages: [About us, Customers]',
    ].join('\n'),
  );
  await put(packsDir, 'sales/KnowledgeBase/About us.md', '# About us\n\nAsk your agent: _Draft this_\n');
  await put(packsDir, 'sales/KnowledgeBase/Customers.md', '# Customers\n');
  await put(packsDir, 'sales/Plugins/sales-starter/plugin.json', '{"name":"sales-starter","displayName":"Sales starter"}\n');
  await put(packsDir, 'sales/Plugins/sales-starter/access.md', SHIPPED_ACCESS);
  await put(packsDir, 'sales/Plugins/sales-starter/LICENSE', 'Apache-2.0\n');
  await put(packsDir, 'sales/Plugins/sales-starter/skills/call-prep/SKILL.md', '---\nname: call-prep\n---\n');
  await put(packsDir, 'sales/Plugins/sales-starter/skills/forecast/SKILL.md', '---\nname: forecast\n---\n');
  // A new deployment (D114): its first repository has no knowledge folder.
  await fs.mkdir(firstRepo(), { recursive: true });
});

afterEach(async () => {
  await fs.rm(packsDir, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
});

/** The paths of the commit made in `workspaceId`. */
function committedIn(commits: Commit[], workspaceId: string): string[] {
  const found = commits.filter(([ws]) => ws === workspaceId);
  expect(found, workspaceId).toHaveLength(1);
  return found[0]![3];
}

describe('who is asked', () => {
  it('an admin of a new deployment, which has no space (D114), with the packs as chips', async () => {
    const { svc } = harness();
    expect(await svc.status(ADMIN)).toEqual({
      offered: true,
      chosen: null,
      packs: [{ id: 'sales', name: 'Sales', description: 'Pages about what you sell.', order: 2 }],
      chosenPack: null,
    });
  });

  it('never a member, who is not shown the packs either', async () => {
    const { svc } = harness();
    expect(await svc.status(MEMBER)).toMatchObject({ offered: false, packs: [] });
  });

  it('an admin while the only spaces are personal ones: a personal space is nobody\'s but its owner\'s', async () => {
    const { svc } = harness({ spaces: [{ name: "Ada's Knowledge", app: 'knowledge', source: 'database', defaultBranch: null }] });
    expect((await svc.status(ADMIN)).offered).toBe(true);
  });

  it('nobody once there is a team space, whatever it holds', async () => {
    for (const source of ['hexis', 'mirror'] as const) {
      const { svc } = harness({ spaces: [{ name: 'Handbook', app: 'knowledge', source, defaultBranch: '~handbook~main' }] });
      expect((await svc.status(ADMIN)).offered, source).toBe(false);
      await expect(svc.choose(ADMIN, 'sales'), source).rejects.toMatchObject({ status: 409 });
    }
  });

  it('an admin of a deployment older than spaces whose knowledge folder holds only the starter guide', async () => {
    const { svc } = harness({ spaces: await olderDeployment() });
    expect((await svc.status(ADMIN)).offered).toBe(true);
  });

  it('still asks an admin who may not read the one page there is: it is not theirs to know of', async () => {
    const { svc, unreadable } = harness({ spaces: await olderDeployment() });
    await put(firstRepo(), 'KnowledgeBase/Leadership/Plan.md', '# Plan\n');
    unreadable.add('KnowledgeBase/Leadership');
    expect((await svc.status(ADMIN)).offered).toBe(true);
    unreadable.clear();
    expect((await svc.status(ADMIN)).offered).toBe(false);
  });

  it('nobody who may not read the knowledge folder itself, admin or not', async () => {
    const { svc, unreadable } = harness({ spaces: await olderDeployment() });
    unreadable.add('KnowledgeBase');
    expect((await svc.status(ADMIN)).offered).toBe(false);
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
  });

  it('nobody once the knowledge folder of an older deployment has a page', async () => {
    const spaces = await olderDeployment();
    await put(firstRepo(), 'KnowledgeBase/Team/Roadmap.md', '# Roadmap\n');
    const { svc } = harness({ spaces });
    expect((await svc.status(ADMIN)).offered).toBe(false);
  });

  it('nobody once the question was answered, skip included', async () => {
    const { svc, store } = harness();
    store.starterPack = 'none';
    expect(await svc.status(ADMIN)).toMatchObject({ offered: false, chosen: 'none', chosenPack: null });
  });

  it('nobody when there are no packs to offer', async () => {
    await fs.rm(packsDir, { recursive: true, force: true });
    const { svc } = harness();
    expect((await svc.status(ADMIN)).offered).toBe(false);
  });
});

describe('choosing a pack', () => {
  it('makes the pack\'s two spaces, owned by the admin, and adds it in ONE commit to each; records the choice and refreshes the trees', async () => {
    const { svc, store, settings, spaceService, versionControl, commits, events } = harness();

    const applied = await svc.choose(ADMIN, 'sales');

    // The claim is taken BEFORE anything is made, so another replica's is
    // found and nothing is made twice; it is released once the choice is recorded.
    expect(settings.recordIfAbsent).toHaveBeenCalledWith('starterPackClaim', expect.stringMatching(/^u-admin \d+$/), ADMIN.id);
    expect(settings.recordIfAbsent.mock.invocationCallOrder[0]!).toBeLessThan(spaceService.create.mock.invocationCallOrder[0]!);
    // The answer is recorded after the commits, and only where none is.
    const answered = settings.recordIfAbsent.mock.calls.findIndex(([key]) => key === 'starterPack');
    expect(settings.recordIfAbsent.mock.invocationCallOrder[answered]!).toBeGreaterThan(Math.max(...versionControl.commitChanges.mock.invocationCallOrder));
    expect(settings.record).not.toHaveBeenCalled();
    expect(store.starterPackClaim).toBeUndefined();
    expect(store.starterPack).toBe('sales');

    // A Knowledge space named after the pack, and a Skills and Tools space for its plugin.
    expect(spaceService.create.mock.calls).toEqual([
      [{ app: 'knowledge', name: 'Sales', createdBy: ADMIN.id, creatorEmail: ADMIN.email }],
      [{ app: 'skills', name: 'Sales Skills and Tools', createdBy: ADMIN.id, creatorEmail: ADMIN.email }],
    ]);
    expect(applied).toEqual({
      id: 'sales',
      name: 'Sales',
      pages: 2,
      skills: 2,
      summary: 'Added 2 pages and 2 skills for Sales.',
      spaces: ['Sales', 'Sales Skills and Tools'],
    });

    // One commit a space, by the admin; nothing in the first repository.
    expect(commits()).toHaveLength(2);
    for (const [, author, subject] of commits()) expect([author, subject]).toEqual([ADMIN, 'Add starter pages and skills for Sales']);
    expect(committedIn(commits(), SALES_WS)).toEqual([`${KB}/About us.md`, `${KB}/Customers.md`]);
    expect(committedIn(commits(), SALES_SKILLS_WS)).toEqual([
      `${KB}/sales-starter/LICENSE`,
      `${KB}/sales-starter/plugin.json`,
      `${KB}/sales-starter/skills/call-prep/SKILL.md`,
      `${KB}/sales-starter/skills/forecast/SKILL.md`,
    ]);
    expect(await fs.readFile(path.join(repoOf(SALES_BRANCH), 'About us.md'), 'utf8')).toBe(
      // Written with the id the platform would give it (D87), so no commit of the id follows.
      '---\nid: about-us\n---\n# About us\n\nAsk your agent: _Draft this_\n',
    );
    expect(await fs.readdir(firstRepo())).toEqual([]);
    expect(events.emit.mock.calls).toEqual([
      [{ kind: 'fs-tree-changed', workspaceId: SALES_WS, branch: SALES_BRANCH }],
      [{ kind: 'fs-tree-changed', workspaceId: SALES_SKILLS_WS, branch: SALES_SKILLS_BRANCH }],
    ]);
  });

  it('makes "Team" and "Team Skills and Tools" for the catch-all pack, whose name is the chip', async () => {
    await put(packsDir, 'general/pack.yaml', ['id: general', 'name: Something else', 'description: Anything.', 'order: 9', 'firstPagePrompt: Write a page.', 'suggestedPages: [About us]'].join('\n'));
    await put(packsDir, 'general/KnowledgeBase/About us.md', '# About us\n');
    await put(packsDir, 'general/Plugins/team-starter/skills/notes/SKILL.md', '---\nname: notes\n---\n');
    const { svc, spaceService, commits } = harness();

    const applied = await svc.choose(ADMIN, 'general');

    expect(spaceService.create.mock.calls.map(([request]) => [request.app, request.name])).toEqual([
      ['knowledge', 'Team'],
      ['skills', 'Team Skills and Tools'],
    ]);
    expect(applied).toMatchObject({ name: 'Something else', spaces: ['Team', 'Team Skills and Tools'], summary: 'Added 1 page and 1 skill.' });
    expect(commits().map(([, , subject]) => subject)).toEqual(['Add starter pages and skills', 'Add starter pages and skills']);
    expect(committedIn(commits(), workspaceIdForBranch(branchOfSpace('Team')))).toEqual([`${KB}/About us.md`]);
    expect(packSpaceNames({ id: 'general', name: 'Something else' })).toEqual({ knowledge: 'Team', skills: 'Team Skills and Tools' });
    expect(packSpaceNames({ id: 'sales', name: 'Sales' })).toEqual({ knowledge: 'Sales', skills: 'Sales Skills and Tools' });
  });

  it('names the pack\'s folders in its texts by the spaces they became', async () => {
    await put(packsDir, 'sales/KnowledgeBase/Customers.md', '# Customers\n\nSee {{knowledgeBaseDir}}/About us.md and {{pluginsDir}}/sales-starter.\n');
    const { svc } = harness();
    await svc.choose(ADMIN, 'sales');
    expect(await fs.readFile(path.join(repoOf(SALES_BRANCH), 'Customers.md'), 'utf8')).toBe(
      '---\nid: customers\n---\n# Customers\n\nSee Sales/About us.md and Sales Skills and Tools/sales-starter.\n',
    );
  });

  it('runs the plugin by the admin who chose it, on top of the rules the pack ships', async () => {
    const { svc, seedPluginRules, versionControl } = harness();
    await svc.choose(ADMIN, 'sales');

    // The rules are asked for once, for the admin, in the Skills and Tools
    // space's workspace, by the folder's path inside the space, with what the
    // pack ships for the folder, and before the files are committed. The
    // rules file itself is not written.
    expect(seedPluginRules.mock.calls).toEqual([[SALES_SKILLS_WS, ADMIN, 'sales-starter', 'sales-starter', SHIPPED_ACCESS]]);
    expect(seedPluginRules.mock.invocationCallOrder[0]!).toBeLessThan(versionControl.commitChanges.mock.invocationCallOrder[1]!);
    await expect(fs.stat(path.join(repoOf(SALES_SKILLS_BRANCH), 'sales-starter/access.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('gives a pack plugin without rules or a manifest the ones "Create a plugin" writes', async () => {
    await fs.rm(path.join(packsDir, 'sales/Plugins/sales-starter/access.md'));
    await fs.rm(path.join(packsDir, 'sales/Plugins/sales-starter/plugin.json'));
    const { svc, seedPluginRules } = harness();
    await svc.choose(ADMIN, 'sales');

    const manifest = JSON.parse(await fs.readFile(path.join(repoOf(SALES_SKILLS_BRANCH), 'sales-starter/plugin.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'sales-starter', displayName: 'sales-starter' });
    // The admin's own rules alone: the pack ships none to bring in beside them.
    expect(seedPluginRules.mock.calls).toEqual([[SALES_SKILLS_WS, ADMIN, 'sales-starter', 'sales-starter', null]]);
  });

  it('writes only what is absent: a page made meanwhile is never replaced', async () => {
    const { svc, versionControl, commits } = harness();
    // Between the space being made and the locks, someone writes About us.
    versionControl.acquireLock.mockImplementationOnce(async () => {
      await put(repoOf(SALES_BRANCH), 'About us.md', '# Ours\n');
      return { acquired: true, lock: GRANTED };
    });

    const applied = await svc.choose(ADMIN, 'sales');

    expect(await fs.readFile(path.join(repoOf(SALES_BRANCH), 'About us.md'), 'utf8')).toBe('# Ours\n');
    expect(committedIn(commits(), SALES_WS)).toEqual([`${KB}/Customers.md`]);
    expect(applied.pages).toBe(1);
  });

  it('leaves alone a plugin folder made in its space meanwhile, files and rules', async () => {
    const { svc, spaceService, commits, seedPluginRules } = harness();
    const create = spaceService.create.getMockImplementation()!;
    // Someone puts a folder of that name in the new space before the pack writes there.
    spaceService.create.mockImplementation(async (request) => {
      const made = await create(request);
      if (request.app === 'skills') await put(repoOf(made.defaultBranch!), 'Sales-Starter/notes.md', '# theirs\n');
      return made;
    });

    const applied = await svc.choose(ADMIN, 'sales');

    expect(commits().filter(([ws]) => ws === SALES_SKILLS_WS)).toEqual([]);
    expect(seedPluginRules).not.toHaveBeenCalled();
    expect(applied).toMatchObject({ pages: 2, skills: 0 });
  });

  it('leaves alone a plugin of the same name in another Skills and Tools space', async () => {
    const { svc, commits, otherPlugins, pluginLocks, seedPluginRules } = harness();
    otherPlugins.set('sales-starter', 'Field Skills/teams/Sales Starter');

    const applied = await svc.choose(ADMIN, 'sales');

    expect(pluginLocks.pluginNamed).toHaveBeenCalledWith('sales-starter');
    expect(commits().filter(([ws]) => ws === SALES_SKILLS_WS)).toEqual([]);
    expect(seedPluginRules).not.toHaveBeenCalled();
    expect(applied).toMatchObject({ pages: 2, skills: 0 });
  });

  it('skipping records "none" and makes and writes nothing', async () => {
    const { svc, store, spaceService, versionControl } = harness();

    expect(await svc.choose(ADMIN, 'none')).toEqual({ id: 'none', name: null, pages: 0, skills: 0, summary: '', spaces: [] });
    expect(store.starterPack).toBe('none');
    expect(spaceService.create).not.toHaveBeenCalled();
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
  });

  it('is asked once: a second choice is 409, and so is one on an older knowledge base with pages', async () => {
    const { svc, versionControl } = harness();
    await svc.choose(ADMIN, 'none');
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });

    const spaces = await olderDeployment();
    await put(firstRepo(), 'KnowledgeBase/Ours.md', '# Ours\n');
    const fresh = harness({ spaces });
    await expect(fresh.svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(fresh.versionControl.commitChanges).not.toHaveBeenCalled();
    expect(fresh.spaceService.create).not.toHaveBeenCalled();
  });

  it('judges the question under the claim: an answer recorded meanwhile is found, not written over', async () => {
    const store: Record<string, string> = {};
    const { svc, settings, versionControl } = harness({ store });
    // Another replica answered `none` and released while this call was on its way to its claim.
    settings.recordIfAbsent.mockImplementationOnce(async (key: string, value: string) => {
      store[key] = value;
      store.starterPack = 'none';
      return true;
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    expect(settings.recordIfAbsent.mock.invocationCallOrder[0]!).toBeLessThan(
      settings.reload.mock.invocationCallOrder.find((_, i) => settings.reload.mock.calls[i]![0] === 'starterPack')!,
    );
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(store.starterPack).toBe('none');
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('two quick clicks add the pack once', async () => {
    const { svc, spaceService, commits } = harness();
    const results = await Promise.allSettled([svc.choose(ADMIN, 'sales'), svc.choose(ADMIN, 'sales')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(spaceService.create).toHaveBeenCalledTimes(2);
    expect(commits()).toHaveLength(2);
  });

  it('two replicas choosing at once add the pack once: the second finds the first’s claim', async () => {
    const store: Record<string, string> = {};
    const spaces: StarterPackSpace[] = [];
    const one = harness({ store, spaces });
    const two = harness({ store, spaces });
    const results = await Promise.allSettled([one.svc.choose(ADMIN, 'sales'), two.svc.choose(ADMIN, 'sales')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409 });
    expect(one.commits().length + two.commits().length).toBe(2);
    expect(spaces.map((s) => s.name)).toEqual(['Sales', 'Sales Skills and Tools']);
    expect(store.starterPack).toBe('sales');
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('refuses while another admin’s claim is live, and takes over one left by a process that died', async () => {
    const store: Record<string, string> = { starterPackClaim: `u-other ${Date.now()}` };
    const { svc, commits } = harness({ store });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow(/being added right now/);
    expect(commits()).toHaveLength(0);

    store.starterPackClaim = `u-other ${Date.now() - CLAIM_TTL_MS - 1}`;
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    expect(commits()).toHaveLength(2);
    expect(store.starterPack).toBe('sales');
  });

  it('takes over an expired claim by replacing THAT claim, so two replicas cannot both take it', async () => {
    const stale = `u-other ${Date.now() - CLAIM_TTL_MS - 1}`;
    const store: Record<string, string> = { starterPackClaim: stale };
    const { svc, settings, versionControl } = harness({ store });
    // Another replica took the expired claim over between this one's read and its take-over.
    settings.reload.mockImplementation(async (key: string) => {
      const held = store[key] ?? '';
      if (key === 'starterPackClaim') store[key] = `u-fast ${Date.now()}`;
      return held;
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow(/being added right now/);
    expect(settings.swapIfValue).toHaveBeenCalledWith('starterPackClaim', stale, expect.stringMatching(/^u-admin /), ADMIN.id);
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(store.starterPackClaim).toMatch(/^u-fast /);
  });

  it('claims an expired claim whose holder finished and released it meanwhile, rather than refusing', async () => {
    const stale = `u-other ${Date.now() - CLAIM_TTL_MS - 1}`;
    const store: Record<string, string> = { starterPackClaim: stale };
    const { svc, settings, commits } = harness({ store });
    // Between this replica's read and its take-over, the holder finished and released: the row is gone.
    settings.reload.mockImplementation(async (key: string) => {
      const held = store[key] ?? '';
      if (key === 'starterPackClaim') delete store[key];
      return held;
    });
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    // The refused first try, the one at the empty row — and the answer itself.
    expect(settings.recordIfAbsent.mock.calls.map(([key]) => key)).toEqual(['starterPackClaim', 'starterPackClaim', 'starterPack']);
    expect(commits()).toHaveLength(2);
    expect(store.starterPack).toBe('sales');
  });

  it('releases only its own claim: one taken over after it expired is left to its new holder', async () => {
    const store: Record<string, string> = {};
    const { svc, versionControl } = harness({ store });
    // While this write was failing — past the fence, in the commit — its
    // claim expired and another replica took it over.
    versionControl.commitChanges.mockImplementationOnce(async () => {
      store.starterPackClaim = `u-other ${Date.now()}`;
      throw new Error('disk full');
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow('disk full');
    expect(store.starterPackClaim).toMatch(/^u-other /);
  });

  it('checks its claim at the last moment: one taken over mid-write adds nothing, and leaves the answer the new holder gave', async () => {
    const store: Record<string, string> = {};
    const { svc, settings, versionControl } = harness({ store });
    // The clone took longer than the claim lives; another replica took the
    // claim over and answered `none` while this one was taking its locks.
    versionControl.acquireLock.mockImplementationOnce(async () => {
      store.starterPackClaim = 'u-other 1';
      store.starterPack = 'none';
      return { acquired: true, lock: GRANTED };
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(store.starterPack).toBe('none');
    expect(store.starterPackClaim).toBe('u-other 1');
    // Asked the database with the locks held, not before them: the renewal
    // before the space was made, then the one at the commit, refused because
    // the claim is no longer its own.
    const renewals = settings.swapIfValue.mock.calls
      .map(([key, expected, next], i) => ({ key, expected, next, at: settings.swapIfValue.mock.invocationCallOrder[i]! }))
      .filter((c) => c.key === 'starterPackClaim' && c.next !== null);
    expect(renewals).toHaveLength(2);
    expect(renewals[1]!.expected).toMatch(/^u-admin /);
    expect(renewals[1]!.at).toBeGreaterThan(versionControl.acquireLock.mock.invocationCallOrder[0]!);
  });

  it('makes no space for a claim taken over before anything was made', async () => {
    const store: Record<string, string> = {};
    const { svc, settings, spaceService } = harness({ store });
    // Between the claim and the first effect, another replica took the claim over.
    let reads = 0;
    settings.reload.mockImplementation(async (key: string) => {
      if (key === 'starterPack' && ++reads === 1) store.starterPackClaim = 'u-other 1';
      return store[key] ?? '';
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    expect(spaceService.create).not.toHaveBeenCalled();
    expect(store.starterPackClaim).toBe('u-other 1');
  });

  it('renews its claim as it checks it, so the commit that follows has the whole lease to itself', async () => {
    const store: Record<string, string> = {};
    const { svc, settings, versionControl } = harness({ store });
    let claimed = '';
    settings.recordIfAbsent.mockImplementationOnce(async (key: string, value: string) => {
      store[key] = value;
      claimed = value;
      return true;
    });
    // The work before the commit takes a moment, so a renewal is dated later than the claim.
    versionControl.acquireLock.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { acquired: true, lock: GRANTED };
    });
    let claimAtCommit = '';
    versionControl.commitChanges.mockImplementationOnce(async () => {
      claimAtCommit = store.starterPackClaim!;
      return { sha: 'abc' };
    });
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    const dated = (claim: string) => Number(claim.split(' ').pop());
    expect(claimAtCommit.startsWith(`${ADMIN.id} `)).toBe(true);
    expect(dated(claimAtCommit)).toBeGreaterThan(dated(claimed));
    // Released by its renewed value, so the row is gone.
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('releases a renewal whose outcome it never learned: the row is not left closed until it expires', async () => {
    const store: Record<string, string> = {};
    const { svc, settings, versionControl, spaceService } = harness({ store });
    // The renewal reached the database and landed, but its answer did not come back.
    settings.swapIfValue.mockImplementationOnce(async (key: string, expected: string, next: string | null) => {
      if (store[key] === expected && next !== null) store[key] = next;
      throw new Error('connection reset');
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow('connection reset');
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(spaceService.create).not.toHaveBeenCalled();
    expect(store.starterPackClaim).toBeUndefined();
    // Open again at once, not in ten minutes.
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
  });

  it('records a skip only where nothing is answered: an answer that landed meanwhile stands', async () => {
    const store: Record<string, string> = {};
    const { svc, settings } = harness({ store });
    // Between the fence's read of the answer — the second — and this call's
    // record, another replica's pack landed and was recorded.
    let reads = 0;
    settings.reload.mockImplementation(async (key: string) => {
      const held = store[key] ?? '';
      if (key === 'starterPack' && ++reads === 2) store.starterPack = 'sales';
      return held;
    });
    await expect(svc.choose(ADMIN, 'none')).rejects.toMatchObject({ status: 409 });
    expect(store.starterPack).toBe('sales');
    // The fence passed; it was the insert-if-absent that found the answer.
    expect(settings.recordIfAbsent).toHaveBeenCalledWith('starterPack', 'none', ADMIN.id);
    expect(settings.record).not.toHaveBeenCalled();
  });

  it('never writes its answer over another: a pack added as another replica answered keeps that answer', async () => {
    const store: Record<string, string> = {};
    const { svc, versionControl } = harness({ store });
    // The last commit landed; in the moment before the record, another replica answered.
    versionControl.commitChanges.mockImplementation(async () => {
      store.starterPack = 'none';
      return { sha: 'abc' };
    });
    // The fence at the second commit would find that answer: it lands after the last one.
    versionControl.commitChanges.mockImplementationOnce(async () => ({ sha: 'abc' }));
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    expect(store.starterPack).toBe('none');
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('waits for a plugin creation of the same name, on the lock creations take', async () => {
    const { svc, locks, lockRequests, versionControl } = harness();
    let released = false;
    let finishCreating!: () => void;
    const creating = locks.run(
      'plugin:sales-starter',
      () =>
        new Promise<void>((resolve) => {
          finishCreating = () => {
            released = true;
            resolve();
          };
        }),
    );
    const committed: string[] = [];
    versionControl.commitChanges.mockImplementation(async (workspaceId: string) => {
      if (workspaceId === SALES_SKILLS_WS) committed.push(released ? 'after the creation released the lock' : 'while the creation held the lock');
      return { sha: 'abc' };
    });

    const choosing = svc.choose(ADMIN, 'sales');
    // The pack has asked for the lock the creation holds, and nothing is
    // committed to its Skills and Tools space until that creation lets go.
    await vi.waitFor(() => expect(lockRequests).toEqual(['plugin:sales-starter']));
    expect(committed).toEqual([]);
    finishCreating();
    await creating;
    await expect(choosing).resolves.toMatchObject({ id: 'sales' });
    expect(committed).toEqual(['after the creation released the lock']);
  });

  // The question stays open until an answer is recorded (2161b6d50): the
  // spaces the pack made do not close it, and choosing the pack again
  // completes it, with nothing more to make or write.
  it('adds the pack even when recording the choice fails afterwards, and the same choice again completes it', async () => {
    const { svc, store, commits, settings, spaceService } = harness();
    const recordIfAbsent = settings.recordIfAbsent.getMockImplementation()!;
    settings.recordIfAbsent.mockImplementation(async (key: string, value: string) => {
      if (key === 'starterPack') throw new Error('database unreachable');
      if (key in store) return false;
      store[key] = value;
      return true;
    });
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales', pages: 2 });
    expect(commits()).toHaveLength(2);
    expect(store.starterPack).toBeUndefined();
    expect(store.starterPackClaim).toBeUndefined();
    expect((await svc.status(ADMIN)).offered).toBe(true);

    settings.recordIfAbsent.mockImplementation(recordIfAbsent);
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({
      id: 'sales',
      pages: 0,
      skills: 0,
      summary: 'Everything in this pack was already here.',
    });
    expect(store.starterPack).toBe('sales');
    expect(store.starterPackClaim).toBeUndefined();
    expect(commits()).toHaveLength(2);
    expect(spaceService.create).toHaveBeenCalledTimes(2);
    expect((await svc.status(ADMIN)).offered).toBe(false);
  });

  it('refuses a member (403) and a pack that does not exist (404), recording and making nothing', async () => {
    const { svc, store, spaceService } = harness();
    await expect(svc.choose(MEMBER, 'sales')).rejects.toBeInstanceOf(StarterPackError);
    await expect(svc.choose(MEMBER, 'sales')).rejects.toMatchObject({ status: 403 });
    await expect(svc.choose(ADMIN, 'astronomy')).rejects.toMatchObject({ status: 404 });
    expect(store.starterPack).toBeUndefined();
    expect(spaceService.create).not.toHaveBeenCalled();
  });

  it('leaves the question open when the commit fails: the claim is taken back', async () => {
    const { svc, store, settings, versionControl } = harness();
    versionControl.commitChanges.mockRejectedValueOnce(new Error('disk full'));
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow('disk full');
    expect(settings.recordIfAbsent).toHaveBeenCalledTimes(1);
    expect(settings.swapIfValue).toHaveBeenCalledWith('starterPackClaim', expect.stringMatching(/^u-admin /), null, null);
    expect(store.starterPack).toBeUndefined();
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('uses again the space an interrupted try made, and asks the question again', async () => {
    const { svc, spaces, spaceService, versionControl, commits } = harness();
    versionControl.commitChanges.mockRejectedValueOnce(new Error('disk full'));
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow('disk full');
    // The try made the Knowledge space before its commit failed.
    expect(spaces.map((s) => s.name)).toEqual(['Sales']);

    expect((await svc.status(ADMIN)).offered).toBe(true);
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales', spaces: ['Sales', 'Sales Skills and Tools'] });
    expect(spaceService.create.mock.calls.map(([request]) => request.name)).toEqual(['Sales', 'Sales Skills and Tools']);
    expect(committedIn(commits().slice(1), SALES_WS)).toEqual([`${KB}/About us.md`, `${KB}/Customers.md`]);
  });
});

describe('after the choice', () => {
  it('the chosen pack carries its prompt, its space, and the pages still as it wrote them, by space path', async () => {
    const { svc } = harness();
    await svc.choose(ADMIN, 'sales');

    expect((await svc.status(MEMBER)).chosenPack).toEqual({
      id: 'sales',
      name: 'Sales',
      firstPagePrompt: 'Fill in the Customers page.',
      space: 'Sales',
      starterPages: ['Sales/About us.md', 'Sales/Customers.md'],
      written: false,
    });

    await fs.writeFile(path.join(repoOf(SALES_BRANCH), 'Customers.md'), '# Customers\n\nAcme, Globex.\n');
    expect((await svc.status(MEMBER)).chosenPack).toMatchObject({ starterPages: ['Sales/About us.md'], written: true });
  });

  it('takes a pack page the platform only gave an id as still a placeholder', async () => {
    const { svc } = harness();
    await svc.choose(ADMIN, 'sales');
    await fs.writeFile(path.join(repoOf(SALES_BRANCH), 'About us.md'), '---\nid: about-us-1a2b\n---\n# About us\n\nAsk your agent: _Draft this_\n');

    expect((await svc.status(MEMBER)).chosenPack).toMatchObject({ starterPages: ['Sales/About us.md', 'Sales/Customers.md'], written: false });
  });

  it('counts a page somebody wrote beside the pack\'s as written, but not one the caller may not read', async () => {
    const { svc, unreadable } = harness();
    await svc.choose(ADMIN, 'sales');
    await put(repoOf(SALES_BRANCH), 'Leadership/Plan.md', '# Plan\n');
    unreadable.add('Leadership');
    expect((await svc.status(MEMBER)).chosenPack?.written).toBe(false);
    unreadable.clear();
    expect((await svc.status(MEMBER)).chosenPack?.written).toBe(true);
  });

  it('names no untouched page the caller may not read: the list would say the page exists and what it holds', async () => {
    const { svc, unreadable, accessControl } = harness();
    await svc.choose(ADMIN, 'sales');
    unreadable.add('About us.md');

    expect((await svc.status(MEMBER)).chosenPack?.starterPages).toEqual(['Sales/Customers.md']);
    // Asked for the caller, by the pages' paths inside the space, on the space's own workspace.
    expect(accessControl.canReadBatch).toHaveBeenCalledWith(SALES_WS, MEMBER.email, ['About us.md', 'Customers.md']);
  });

  it('has no space, and no pages, once the pack\'s Knowledge space is gone', async () => {
    const { svc, spaces } = harness();
    await svc.choose(ADMIN, 'sales');
    spaces.splice(spaces.findIndex((s) => s.name === 'Sales'), 1);
    expect((await svc.status(MEMBER)).chosenPack).toMatchObject({ space: null, starterPages: [], written: false });
  });

  it("the agent's first-run note learns the pack's space, its suggestions and its pages", async () => {
    const { svc, store, spaces } = harness();
    expect(await svc.firstRunStarter()).toBeNull();
    store.starterPack = 'sales';
    // Chosen, but its space is not there: nothing to name.
    expect(await svc.firstRunStarter()).toBeNull();
    spaces.push({ name: 'Sales', app: 'knowledge', source: 'hexis', defaultBranch: SALES_BRANCH });
    const starter = await svc.firstRunStarter();
    expect(starter).toMatchObject({ name: 'Sales', suggestedPages: ['About us', 'Customers'], space: 'Sales', branch: SALES_BRANCH });
    expect([...(starter?.pages.keys() ?? [])]).toEqual(['About us.md', 'Customers.md']);
  });

  it('does not take a space of the pack\'s name that Hexis does not keep as the pack\'s', async () => {
    const { svc, store, spaces } = harness();
    store.starterPack = 'sales';
    spaces.push({ name: 'Sales', app: 'knowledge', source: 'mirror', defaultBranch: '~sales-mirror~main' });
    expect(await svc.firstRunStarter()).toBeNull();
  });
});

describe('wording', () => {
  it('names the team, except for the catch-all pack whose name is the chip "Something else"', () => {
    expect(commitSubjectOf({ id: 'sales', name: 'Sales' })).toBe('Add starter pages and skills for Sales');
    expect(commitSubjectOf({ id: 'general', name: 'Something else' })).toBe('Add starter pages and skills');
    expect(summaryOf({ id: 'general', name: 'Something else' }, 3, 1)).toBe('Added 3 pages and 1 skill.');
    expect(summaryOf({ id: 'sales', name: 'Sales' }, 0, 0)).toBe('Everything in this pack was already here.');
  });
});

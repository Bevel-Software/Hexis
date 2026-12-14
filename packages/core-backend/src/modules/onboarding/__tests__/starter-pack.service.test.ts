import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KB_LAYOUT, type AuthUser, type IVersionControlService, type KbLayout } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { WorkspaceMutex } from '../../kb-fs/index.js';
import { LOCKS } from '../../../contracts/locks.js';
import { KbPluginSource } from '../../plugins/index.js';
import { CLAIM_TTL_MS, StarterPackError, StarterPackService, commitSubjectOf, summaryOf } from '../starter-pack.service.js';

/**
 * The starter-pack question end to end against a real checkout folder, with
 * the lock/commit pipeline and the admin check stubbed at their seams:
 * who is asked and when, that a choice is ONE commit of only what is absent,
 * under the deployment's own folder names, with the plugin run by the admin
 * who chose it — and that the question is not asked twice.
 */

const KB = 'knowledge-base';
const ADMIN: AuthUser = { id: 'u-admin', email: 'ada@example.com', name: 'Ada Admin' } as AuthUser;
const MEMBER: AuthUser = { id: 'u-member', email: 'mo@example.com', name: 'Mo Member' } as AuthUser;

const SHIPPED_ACCESS = ['---', 'read:', '  - everyone', '---', 'read:', '  - everyone', 'write:', '  - Admin', ''].join('\n');

let packsDir = '';
let wsDir = '';

async function put(base: string, rel: string, content: string): Promise<void> {
  const abs = path.join(base, ...rel.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
}

/**
 * `store` stands for the deployment-settings table: pass one to two
 * harnesses and they are two replicas sharing a database.
 */
/** The lock every acquire here is granted, as the lock service words one. */
const GRANTED = { holderName: 'x', acquiredAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:01:00.000Z' };

function harness({
  layout = DEFAULT_KB_LAYOUT as KbLayout,
  admins = [ADMIN.email],
  store = {} as Record<string, string>,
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
  const kb = testKbContext({ kbDirName: KB, layout });
  // The plugin creation's identity lock, as `PluginProvisionService.withIdentities` keys it.
  const locks = new WorkspaceMutex(LOCKS.plugin);
  /** The keys the service asked for, in order — noted before the lock is granted. */
  const lockRequests: string[] = [];
  const pluginLocks = {
    withIdentities: <T>(names: string[], fn: () => Promise<T>) => {
      const keys = names.map((n) => `plugin:${n.toLowerCase()}`);
      lockRequests.push(...keys);
      return locks.runAll(keys, fn);
    },
  };
  const versionControl = {
    acquireLock: vi.fn(async () => ({ acquired: true, lock: GRANTED })),
    // A batch's ownership check answers the lock the acquire granted: the
    // same holder and the same `acquiredAt`, which is what makes it that lock.
    heartbeatLock: vi.fn(async () => GRANTED),
    releaseLock: vi.fn(async () => null),
    releaseLockNoCommit: vi.fn(async () => undefined),
    releaseLockUntouched: vi.fn(async () => undefined),
    commitChanges: vi.fn(async () => ({ sha: 'abc' })),
  };
  const events = { emit: vi.fn() };
  /**
   * Who may read what: everything, unless a test narrows it by repo-relative
   * path — a folder's name closes what is below it, as the folder chain does
   * in the real verdict.
   */
  const unreadable = new Set<string>();
  const denied = (p: string) => [...unreadable].some((u) => p === u || p.startsWith(`${u}/`));
  const accessControl = {
    canReadBatch: vi.fn(async (_ws: string, _email: string, paths: string[]) => new Map(paths.map((p) => [p, !denied(p)]))),
  };
  /** Where the rules of a pack's plugin are written: the composition root's, recorded here. */
  const seedPluginRules = vi.fn(async (_ws: string, _user: AuthUser, _folder: string, _plugin: string, _shipped: string | null) => undefined);
  const svc = new StarterPackService({
    packsDir,
    kb,
    disk: realDisk(),
    pluginSource: new KbPluginSource(realDisk(), kb),
    pluginLocks,
    workspaceService: {
      getOrCreateForBranch: vi.fn(async () => ({ id: 'ws-main' })),
      getWorkspacePath: vi.fn(async () => wsDir),
      hasBootstrappedWorkspace: vi.fn(async () => true),
    } as never,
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
  return { svc, store, settings, locks, lockRequests, versionControl, events, accessControl, unreadable, seedPluginRules };
}

beforeEach(async () => {
  packsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-packs-'));
  wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-pack-ws-'));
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
  // The seeded knowledge base: nothing but the starter guide.
  await put(wsDir, `${KB}/KnowledgeBase/How to get started.md`, '# How to get started\n');
  await put(wsDir, `${KB}/Plugins/.gitkeep`, '');
});

afterEach(async () => {
  await fs.rm(packsDir, { recursive: true, force: true });
  await fs.rm(wsDir, { recursive: true, force: true });
});

describe('who is asked', () => {
  it('an admin of a new knowledge base, with the packs as chips', async () => {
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

  it('still asks an admin who may not read the one page there is: it is not theirs to know of', async () => {
    const { svc, unreadable } = harness();
    await put(wsDir, `${KB}/KnowledgeBase/Leadership/Plan.md`, '# Plan\n');
    unreadable.add('KnowledgeBase/Leadership');
    expect((await svc.status(ADMIN)).offered).toBe(true);
    unreadable.clear();
    expect((await svc.status(ADMIN)).offered).toBe(false);
  });

  it('nobody who may not read the knowledge folder itself, admin or not', async () => {
    const { svc, unreadable } = harness();
    unreadable.add('KnowledgeBase');
    expect((await svc.status(ADMIN)).offered).toBe(false);
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
  });

  it('nobody once the knowledge base has a page', async () => {
    await put(wsDir, `${KB}/KnowledgeBase/Team/Roadmap.md`, '# Roadmap\n');
    const { svc } = harness();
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
  it('adds the pack in ONE commit by the admin, records the choice, and refreshes the tree', async () => {
    const { svc, store, settings, versionControl, events } = harness();

    const applied = await svc.choose(ADMIN, 'sales');

    // The claim is taken BEFORE the write, so another replica's is found and
    // nothing is written twice; it is released once the choice is recorded.
    expect(settings.recordIfAbsent).toHaveBeenCalledWith('starterPackClaim', expect.stringMatching(/^u-admin \d+$/), ADMIN.id);
    expect(settings.recordIfAbsent.mock.invocationCallOrder[0]!).toBeLessThan(
      versionControl.commitChanges.mock.invocationCallOrder[0]!,
    );
    // The answer is recorded after the commit, and only where none is.
    const answered = settings.recordIfAbsent.mock.calls.findIndex(([key]) => key === 'starterPack');
    expect(settings.recordIfAbsent.mock.invocationCallOrder[answered]!).toBeGreaterThan(versionControl.commitChanges.mock.invocationCallOrder[0]!);
    expect(settings.record).not.toHaveBeenCalled();
    expect(store.starterPackClaim).toBeUndefined();

    expect(applied).toEqual({ id: 'sales', name: 'Sales', pages: 2, skills: 2, summary: 'Added 2 pages and 2 skills for Sales.' });
    expect(versionControl.commitChanges).toHaveBeenCalledTimes(1);
    const [wsId, author, subject, paths] = versionControl.commitChanges.mock.calls[0] as unknown as [string, AuthUser, string, string[]];
    expect([wsId, author, subject]).toEqual(['ws-main', ADMIN, 'Add starter pages and skills for Sales']);
    expect(paths).toEqual([
      `${KB}/KnowledgeBase/About us.md`,
      `${KB}/KnowledgeBase/Customers.md`,
      `${KB}/Plugins/sales-starter/LICENSE`,
      `${KB}/Plugins/sales-starter/plugin.json`,
      `${KB}/Plugins/sales-starter/skills/call-prep/SKILL.md`,
      `${KB}/Plugins/sales-starter/skills/forecast/SKILL.md`,
    ]);
    expect(store.starterPack).toBe('sales');
    expect(events.emit).toHaveBeenCalledWith({ kind: 'fs-tree-changed', workspaceId: 'ws-main', branch: '~primary~target-company-state' });
  });

  it('runs the plugin by the admin who chose it, on top of the rules the pack ships', async () => {
    const { svc, seedPluginRules, versionControl } = harness();
    await svc.choose(ADMIN, 'sales');

    // The rules are asked for once, for the admin, with what the pack ships
    // for the folder, and before the files are committed. The rules file
    // itself is not written into the knowledge base.
    expect(seedPluginRules.mock.calls).toEqual([['ws-main', ADMIN, 'Plugins/sales-starter', 'sales-starter', SHIPPED_ACCESS]]);
    expect(seedPluginRules.mock.invocationCallOrder[0]!).toBeLessThan(versionControl.commitChanges.mock.invocationCallOrder[0]!);
    await expect(fs.stat(path.join(wsDir, KB, 'Plugins/sales-starter/access.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('gives a pack plugin without rules or a manifest the ones "Create a plugin" writes', async () => {
    await fs.rm(path.join(packsDir, 'sales/Plugins/sales-starter/access.md'));
    await fs.rm(path.join(packsDir, 'sales/Plugins/sales-starter/plugin.json'));
    const { svc, seedPluginRules } = harness();
    await svc.choose(ADMIN, 'sales');

    const manifest = JSON.parse(await fs.readFile(path.join(wsDir, KB, 'Plugins/sales-starter/plugin.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'sales-starter', displayName: 'sales-starter' });
    // The admin's own rules alone: the pack ships none to bring in beside them.
    expect(seedPluginRules.mock.calls).toEqual([['ws-main', ADMIN, 'Plugins/sales-starter', 'sales-starter', null]]);
  });

  it('writes only what is absent: a page made meanwhile is never replaced', async () => {
    const { svc, versionControl } = harness();
    // Between the question and the locks, someone writes About us.
    versionControl.acquireLock.mockImplementationOnce(async () => {
      await put(wsDir, `${KB}/KnowledgeBase/About us.md`, '# Ours\n');
      return { acquired: true, lock: GRANTED };
    });

    const applied = await svc.choose(ADMIN, 'sales');

    expect(await fs.readFile(path.join(wsDir, KB, 'KnowledgeBase/About us.md'), 'utf8')).toBe('# Ours\n');
    const paths = (versionControl.commitChanges.mock.calls[0] as unknown as [string, AuthUser, string, string[]])[3];
    expect(paths).not.toContain(`${KB}/KnowledgeBase/About us.md`);
    expect(applied.pages).toBe(1);
  });

  it('leaves a plugin that is already there alone, files and rules', async () => {
    await put(wsDir, `${KB}/Plugins/Sales-Starter/notes.md`, '# theirs\n');
    const { svc, versionControl, seedPluginRules } = harness();

    const applied = await svc.choose(ADMIN, 'sales');

    const paths = (versionControl.commitChanges.mock.calls[0] as unknown as [string, AuthUser, string, string[]])[3];
    expect(paths.filter((p) => p.includes('/Plugins/'))).toEqual([]);
    expect(seedPluginRules).not.toHaveBeenCalled();
    expect(applied).toMatchObject({ pages: 2, skills: 0 });
  });

  it('leaves alone a plugin of the same name that lives in a grouping folder', async () => {
    // Not at the plugins root: discovery lists it, a folder listing would not.
    await put(wsDir, `${KB}/Plugins/teams/Sales Starter/plugin.json`, '{"name":"sales-starter"}\n');
    await put(wsDir, `${KB}/Plugins/teams/Sales Starter/access.md`, '# theirs\n');
    const { svc, versionControl } = harness();

    const applied = await svc.choose(ADMIN, 'sales');

    const paths = (versionControl.commitChanges.mock.calls[0] as unknown as [string, AuthUser, string, string[]])[3];
    expect(paths.filter((p) => p.includes('/Plugins/'))).toEqual([]);
    expect(applied).toMatchObject({ pages: 2, skills: 0 });
  });

  it('writes under the folder names this deployment chose', async () => {
    await fs.rm(path.join(wsDir, KB), { recursive: true });
    await put(wsDir, `${KB}/Wiki/How to get started.md`, '# How to get started\n');
    const { svc, versionControl } = harness({ layout: { ...DEFAULT_KB_LAYOUT, knowledgeBaseDir: 'Wiki', pluginsDir: 'Teams' } });

    await svc.choose(ADMIN, 'sales');

    const paths = (versionControl.commitChanges.mock.calls[0] as unknown as [string, AuthUser, string, string[]])[3];
    expect(paths).toContain(`${KB}/Wiki/About us.md`);
    expect(paths).toContain(`${KB}/Teams/sales-starter/skills/forecast/SKILL.md`);
    expect(paths.some((p) => p.includes('KnowledgeBase/') || p.includes('/Plugins/'))).toBe(false);
  });

  it('skipping records "none" and writes nothing', async () => {
    const { svc, store, versionControl } = harness();

    expect(await svc.choose(ADMIN, 'none')).toEqual({ id: 'none', name: null, pages: 0, skills: 0, summary: '' });
    expect(store.starterPack).toBe('none');
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
  });

  it('is asked once: a second choice is 409, and so is one on a knowledge base with pages', async () => {
    const { svc, versionControl } = harness();
    await svc.choose(ADMIN, 'none');
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });

    const fresh = harness();
    await put(wsDir, `${KB}/KnowledgeBase/Ours.md`, '# Ours\n');
    await expect(fresh.svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    expect(fresh.versionControl.commitChanges).not.toHaveBeenCalled();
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
    const { svc, versionControl } = harness();
    const results = await Promise.allSettled([svc.choose(ADMIN, 'sales'), svc.choose(ADMIN, 'sales')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(versionControl.commitChanges).toHaveBeenCalledTimes(1);
  });

  it('two replicas choosing at once add the pack once: the second finds the first’s claim', async () => {
    const store: Record<string, string> = {};
    const one = harness({ store });
    const two = harness({ store });
    const results = await Promise.allSettled([one.svc.choose(ADMIN, 'sales'), two.svc.choose(ADMIN, 'sales')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409 });
    expect(one.versionControl.commitChanges.mock.calls.length + two.versionControl.commitChanges.mock.calls.length).toBe(1);
    expect(store.starterPack).toBe('sales');
    expect(store.starterPackClaim).toBeUndefined();
  });

  it('refuses while another admin’s claim is live, and takes over one left by a process that died', async () => {
    const store: Record<string, string> = { starterPackClaim: `u-other ${Date.now()}` };
    const { svc, versionControl } = harness({ store });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow(/being added right now/);
    expect(versionControl.commitChanges).not.toHaveBeenCalled();

    store.starterPackClaim = `u-other ${Date.now() - CLAIM_TTL_MS - 1}`;
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    expect(versionControl.commitChanges).toHaveBeenCalledTimes(1);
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
    const { svc, settings, versionControl } = harness({ store });
    // Between this replica's read and its take-over, the holder finished and released: the row is gone.
    settings.reload.mockImplementation(async (key: string) => {
      const held = store[key] ?? '';
      if (key === 'starterPackClaim') delete store[key];
      return held;
    });
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales' });
    // The refused first try, the one at the empty row — and the answer itself.
    expect(settings.recordIfAbsent.mock.calls.map(([key]) => key)).toEqual(['starterPackClaim', 'starterPackClaim', 'starterPack']);
    expect(versionControl.commitChanges).toHaveBeenCalledTimes(1);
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
    // of its own claim, refused because the claim is no longer its own.
    const renewals = settings.swapIfValue.mock.calls
      .map(([key, expected, next], i) => ({ key, expected, next, at: settings.swapIfValue.mock.invocationCallOrder[i]! }))
      .filter((c) => c.key === 'starterPackClaim' && c.next !== null);
    expect(renewals).toHaveLength(1);
    expect(renewals[0]!.expected).toMatch(/^u-admin /);
    expect(renewals[0]!.at).toBeGreaterThan(versionControl.acquireLock.mock.invocationCallOrder[0]!);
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
    const { svc, settings, versionControl } = harness({ store });
    // The renewal reached the database and landed, but its answer did not come back.
    settings.swapIfValue.mockImplementationOnce(async (key: string, expected: string, next: string | null) => {
      if (store[key] === expected && next !== null) store[key] = next;
      throw new Error('connection reset');
    });
    await expect(svc.choose(ADMIN, 'sales')).rejects.toThrow('connection reset');
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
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
    // The commit landed; in the moment before the record, another replica answered.
    versionControl.commitChanges.mockImplementationOnce(async () => {
      store.starterPack = 'none';
      return { sha: 'abc' };
    });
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
    const commits: string[] = [];
    versionControl.commitChanges.mockImplementation(async () => {
      commits.push(released ? 'after the creation released the lock' : 'while the creation held the lock');
      return { sha: 'abc' };
    });

    const choosing = svc.choose(ADMIN, 'sales');
    // The pack has asked for the lock the creation holds, and nothing is
    // committed until that creation lets go.
    await vi.waitFor(() => expect(lockRequests).toEqual(['plugin:sales-starter']));
    expect(versionControl.commitChanges).not.toHaveBeenCalled();
    finishCreating();
    await creating;
    await expect(choosing).resolves.toMatchObject({ id: 'sales' });
    expect(commits).toEqual(['after the creation released the lock']);
  });

  it('adds the pack even when recording the choice fails afterwards: the pages close the question', async () => {
    const { svc, store, versionControl, settings } = harness();
    settings.recordIfAbsent.mockImplementation(async (key: string, value: string) => {
      if (key === 'starterPack') throw new Error('database unreachable');
      if (key in store) return false;
      store[key] = value;
      return true;
    });
    await expect(svc.choose(ADMIN, 'sales')).resolves.toMatchObject({ id: 'sales', pages: 2 });
    expect(versionControl.commitChanges).toHaveBeenCalledTimes(1);
    expect(store.starterPack).toBeUndefined();
    expect(store.starterPackClaim).toBeUndefined();
    expect((await svc.status(ADMIN)).offered).toBe(false);
    await expect(svc.choose(ADMIN, 'sales')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a member (403) and a pack that does not exist (404), recording nothing', async () => {
    const { svc, store } = harness();
    await expect(svc.choose(MEMBER, 'sales')).rejects.toBeInstanceOf(StarterPackError);
    await expect(svc.choose(MEMBER, 'sales')).rejects.toMatchObject({ status: 403 });
    await expect(svc.choose(ADMIN, 'astronomy')).rejects.toMatchObject({ status: 404 });
    expect(store.starterPack).toBeUndefined();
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
});

describe('after the choice', () => {
  it('the chosen pack carries its prompt and the pages still as it wrote them', async () => {
    const { svc } = harness();
    await svc.choose(ADMIN, 'sales');
    await fs.writeFile(path.join(wsDir, KB, 'KnowledgeBase/Customers.md'), '# Customers\n\nAcme, Globex.\n');

    expect((await svc.status(MEMBER)).chosenPack).toEqual({
      id: 'sales',
      name: 'Sales',
      firstPagePrompt: 'Fill in the Customers page.',
      starterPages: [`${KB}/KnowledgeBase/About us.md`],
    });
  });

  it('names no untouched page the caller may not read: the list would say the page exists and what it holds', async () => {
    const { svc, unreadable, accessControl } = harness();
    await svc.choose(ADMIN, 'sales');
    unreadable.add('KnowledgeBase/About us.md');

    expect((await svc.status(MEMBER)).chosenPack?.starterPages).toEqual([`${KB}/KnowledgeBase/Customers.md`]);
    // Asked for the caller, by the pages' repo-relative paths, on the default branch's workspace.
    expect(accessControl.canReadBatch).toHaveBeenLastCalledWith(expect.any(String), MEMBER.email, [
      'KnowledgeBase/About us.md',
      'KnowledgeBase/Customers.md',
    ]);
  });

  it("the agent's first-run note learns the pack's suggestions and its pages", async () => {
    const { svc, store } = harness();
    expect(await svc.firstRunStarter()).toBeNull();
    store.starterPack = 'sales';
    const starter = await svc.firstRunStarter();
    expect(starter?.name).toBe('Sales');
    expect(starter?.suggestedPages).toEqual(['About us', 'Customers']);
    expect([...(starter?.pages.keys() ?? [])]).toEqual(['About us.md', 'Customers.md']);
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

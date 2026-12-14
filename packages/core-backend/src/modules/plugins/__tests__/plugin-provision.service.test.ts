import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH, personalPluginFolderName } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import type { AuthUser } from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../../workspace/index.js';
import { PluginProvisionError, PluginProvisionService } from '../plugin-provision.service.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';

const KB = 'knowledge-base';
const WS = workspaceIdForBranch(DEFAULT_BRANCH);
const USER: AuthUser = { id: 'u1-abcd', email: 'ali@example.com', name: 'Ali Vega' } as AuthUser;
const ADMIN = 'admin@example.com';
const STRANGER = 'sam@example.com';

/**
 * The service is exercised against a REAL temp directory (the existence
 * check and the rollback are filesystem semantics, not mockable branches),
 * with the workspace and the commit stubbed at their seams. The access rules
 * are the real ones, kept in memory: what a provision leaves is asked of them.
 */
async function makeHarness() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-provision-'));
  // The deployment: an Admin, and a knowledge base whose top only the Admin writes.
  await fs.mkdir(path.join(dir, KB, 'Plugins'), { recursive: true });
  await fs.writeFile(path.join(dir, KB, 'roles.yaml'), `roles:\n  Admin:\n    - ${ADMIN}\n`);
  await fs.writeFile(path.join(dir, KB, 'access.md'), '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
  const writeFile = vi.fn(
    async (_id: string, rel: string, content: string, opts?: { failIfExists?: boolean }) => {
      const abs = path.join(dir, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      try {
        await fs.writeFile(abs, content, { encoding: 'utf-8', flag: opts?.failIfExists ? 'wx' : 'w' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          const conflict: Error & { status?: number } = new Error(`"${rel}" already exists.`);
          conflict.status = 409;
          throw conflict;
        }
        throw err;
      }
    },
  );
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async () => ({ id: WS })),
    getWorkspacePath: vi.fn(async () => dir),
    openForReading: vi.fn(async () => ({ id: WS })),
    readPlaceOf: vi.fn(async () => ({ repoDir: path.join(dir, KB), store: null })),
    writeFile,
  } as unknown as WorkspaceService;
  const commits = { runPendingCommit: vi.fn(async () => undefined) };
  const events = { emit: vi.fn() };
  const kb = testKbContext({ kbDirName: KB });
  const onDisk = (rel: string) => existsSync(path.join(dir, KB, rel));
  const access = new FixtureAccessControlService(workspaceService, KB);
  const provision = new PluginProvisionService(
    workspaceService,
    commits,
    access,
    access.fixture.live,
    () => access.fixture.theSpaces(),
    releasedPlacesOf(kb),
    kb,
    events,
    new KbPluginSource(realDisk(), kb),
    realDisk(),
  );
  /**
   * The service with every folder named inside the `Plugins` space, as the
   * suite was written: `where` and the deleted folder are below that space.
   * What the service answers is asserted as it is (catalogue paths).
   */
  const inPlugins = (rel: string): string => (rel === '' ? 'Plugins' : `Plugins/${rel}`);
  const svc = {
    createPlugin: (user: AuthUser, name: string, where = '') => provision.createPlugin(user, name, inPlugins(where)),
    deletePlugin: (user: AuthUser, folder: string) => provision.deletePlugin(user, inPlugins(folder)),
    ensurePersonalPlugin: (user: AuthUser) => provision.ensurePersonalPlugin(user),
  };
  /** What a person may do at a path, as the real rules answer. */
  const may = async (email: string, rel: string) => ({
    read: await access.canRead(WS, email, rel),
    write: await access.canWrite(WS, email, rel),
    owner: await access.canOwner(WS, email, rel),
  });
  /** The rules on the folder at a path, each as `<verb> <who>`, sorted. */
  const rulesAt = async (rel: string): Promise<string[]> =>
    (await access.fixture.live.snapshot()).rules
      .filter((rule) => rule.node.path === rel)
      .map((rule) => `${rule.deny ? 'deny ' : ''}${rule.verb} ${rule.principal.email ?? rule.principal.name ?? rule.principal.kind}`)
      .sort();
  return { svc, dir, commits, events, writeFile, onDisk, access, may, rulesAt };
}

/** Wait until a delete has parked `dir` (it is gone from its place) — the moment a racing creation may start. */
async function untilParked(dir: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await fs.stat(dir).then(() => false, () => true)) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`${dir} was never parked`);
}

/** Let every pending microtask and short timer run — enough for a queued lock waiter to be queued. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
}

describe('PluginProvisionService.createPlugin', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  beforeEach(async () => {
    h = await makeHarness();
  });

  it('writes the discoverable template, commits it inline', async () => {
    const result = await h.svc.createPlugin(USER, 'GTM');
    // The folder is where it lives; the name is what it IS (the identity the
    // page navigates to and the grants spell).
    expect(result).toEqual({
      folder: 'Plugins/GTM',
      path: 'Plugins/GTM',
      skillsDir: 'Plugins/GTM/skills',
      name: 'gtm',
      // The name its creator typed, trimmed — persisted, and reported back
      // exactly as persisted.
      displayName: 'GTM',
      created: true,
    });

    // The folder is its creator's to run: they read, write and own it, by
    // name, and nobody else is named. No file states it: the rules are rows.
    expect(await h.rulesAt('Plugins/GTM')).toEqual(['owner ali@example.com', 'read ali@example.com', 'write ali@example.com']);
    expect(await h.may(USER.email, 'Plugins/GTM/skills/x/SKILL.md')).toEqual({ read: true, write: true, owner: true });
    expect(await h.may(STRANGER, 'Plugins/GTM/skills/x/SKILL.md')).toMatchObject({ write: false, owner: false });
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins/GTM'))).toEqual(['plugin.json']);
    // It is a plugin from then on, one that people can be granted to and that is listed: its rules are not private.
    expect((await h.access.kbPrincipals(WS)).plugins).toEqual([{ name: 'gtm', folder: 'Plugins/GTM' }]);
    expect((await h.access.ownFolderRules(WS, 'Plugins/GTM')).isPrivate).toBe(false);

    // The commit ran INLINE — the gate reads at HEAD, so an async commit
    // would 403 the creator's very next write into the folder.
    // `systemAuthorized`: the endpoint is the authorization — without it the
    // push gate reads origin (where the folder does not exist) and refuses
    // every non-admin the product promised a plugin to.
    expect(h.commits.runPendingCommit).toHaveBeenCalledWith(
      WS,
      DEFAULT_BRANCH,
      // Scoped to the folder.
      `${KB}/Plugins/GTM`,
      USER,
      { systemAuthorized: true },
    );
  });

  it('makes a plugin INSIDE a grouping folder when one is named — the folder path is where it lives, the leaf is what it is', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/Teams/EU'), { recursive: true });
    const result = await h.svc.createPlugin(USER, 'Sales', 'Teams/EU');
    expect(result).toEqual({
      folder: 'Plugins/Teams/EU/Sales',
      path: 'Plugins/Teams/EU/Sales',
      skillsDir: 'Plugins/Teams/EU/Sales/skills',
      name: 'sales',
      displayName: 'Sales',
      created: true,
    });
    const manifest = JSON.parse(await fs.readFile(path.join(h.dir, KB, 'Plugins/Teams/EU/Sales/plugin.json'), 'utf-8'));
    expect(manifest.name).toBe('sales');
    expect(await h.may(USER.email, 'Plugins/Teams/EU/Sales')).toEqual({ read: true, write: true, owner: true });
    expect(await h.rulesAt('Plugins/Teams/EU')).toEqual([]);
    // One folder-scoped commit, at the nested path.
    expect(h.commits.runPendingCommit).toHaveBeenCalledWith(WS, DEFAULT_BRANCH, `${KB}/Plugins/Teams/EU/Sales`, USER, {
      systemAuthorized: true,
    });
    // Taken is judged by IDENTITY, which is global: the slug a nested plugin
    // publishes is the one a client keys it by, so the same name is taken in
    // that folder and at the root alike.
    await expect(h.svc.createPlugin(USER, 'sales', 'Teams/EU')).rejects.toMatchObject({ status: 409 });
    await expect(h.svc.createPlugin(USER, 'sales')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a parent that is not there (404), not a folder name (422), a personal space, or a plugin — a plugin cannot hold another', async () => {
    await expect(h.svc.createPlugin(USER, 'X', 'Nope')).rejects.toMatchObject({ status: 404 });
    // The NAME is judged first: a name that can never be created is refused
    // as such, whatever the parent — not as a missing folder.
    await expect(h.svc.createPlugin(USER, 'a/b', 'Nope')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.createPlugin(USER, 'X', 'a/../b')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.createPlugin(USER, 'X', '.hidden')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.createPlugin(USER, 'X', personalPluginFolderName(USER.id))).rejects.toMatchObject({ status: 422 });
    // Discovery says GTM is a plugin: nothing may be made inside it, at any depth.
    await h.svc.createPlugin(USER, 'GTM');
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/GTM/skills'), { recursive: true });
    await expect(h.svc.createPlugin(USER, 'X', 'GTM')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.createPlugin(USER, 'X', 'GTM/skills')).rejects.toMatchObject({ status: 422 });
    // A TWIN of GTM — same slug, so discovery lists it under no catalog —
    // still claims its subtree: a plugin made inside it would be invisible.
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/Teams/GTM/sub'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/Teams/GTM/plugin.json'), '{"name":"gtm"}');
    await expect(h.svc.createPlugin(USER, 'X', 'Teams/GTM')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.createPlugin(USER, 'X', 'Teams/GTM/sub')).rejects.toMatchObject({ status: 422 });
    // A padded spelling names no folder: refused, never trimmed into one.
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/Teams'), { recursive: true });
    await expect(h.svc.createPlugin(USER, 'X', 'Teams ')).rejects.toMatchObject({ status: 422 });
    // The root, spelled as absence or as the empty string, is still the root.
    expect((await h.svc.createPlugin(USER, 'Root', '')).folder).toBe('Plugins/Root');
  });

  it('makes a plugin at the top of a space whose folder is not on disk yet', async () => {
    await fs.rm(path.join(h.dir, KB, 'Plugins'), { recursive: true, force: true });
    await expect(h.svc.createPlugin(USER, 'GTM')).resolves.toMatchObject({ folder: 'Plugins/GTM', created: true });
  });

  it('writes a conformant plugin.json: the identifier in slug form, the typed name as the display name', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    const manifest = JSON.parse(
      await fs.readFile(path.join(h.dir, KB, 'Plugins/GTM/plugin.json'), 'utf-8'),
    );
    expect(manifest).toEqual({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'gtm',
      displayName: 'GTM',
    });
    // The schema's `name` pattern is the thing a conformant client refuses on.
    expect(manifest.name).toMatch(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
  });

  it('refuses a taken name case-insensitively with 409', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    await expect(h.svc.createPlugin(USER, 'gtm')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a name whose manifest slug is already claimed by another folder with 409', async () => {
    // The manifest `name` is a LOSSY slug of the folder — `Sales Team` and
    // `Sales-Team` both become `sales-team` — and it is the identity a
    // conformant client keys plugins on. Folder uniqueness alone would let
    // two plugins publish one name.
    await h.svc.createPlugin(USER, 'Sales Team');
    await expect(h.svc.createPlugin(USER, 'Sales-Team')).rejects.toMatchObject({ status: 409 });
    await expect(h.svc.createPlugin(USER, 'Sales_Team')).rejects.toMatchObject({ status: 409 });
    // Only the first folder landed.
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toEqual(['Sales Team']);
    // A genuinely distinct slug still goes through.
    await expect(h.svc.createPlugin(USER, 'Sales Ops')).resolves.toMatchObject({
      folder: 'Plugins/Sales Ops',
      name: 'sales-ops',
      created: true,
    });
  });

  it('serialises concurrent creations of two SPELLINGS of one slug — exactly one lands', async () => {
    // Different lowercased names take different name-keyed locks; only a
    // slug-keyed lock makes the twin check above hold under concurrency.
    const results = await Promise.allSettled([
      h.svc.createPlugin(USER, 'Growth Team'),
      h.svc.createPlugin(USER, 'Growth-Team'),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter(
      (r) => r.status === 'rejected' && (r.reason as { status?: number }).status === 409,
    );
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toHaveLength(1);
  });

  it('a loose file at the Plugins root claims no slug — "Slack Tool" is not its twin', async () => {
    // Loose files are not plugins (the catalog skips them); only a real
    // plugin FOLDER publishes a manifest identity.
    await fs.mkdir(path.join(h.dir, KB, 'Plugins'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins', 'slack.tool'), 'id: slack\n', 'utf-8');
    await expect(h.svc.createPlugin(USER, 'Slack Tool')).resolves.toMatchObject({
      folder: 'Plugins/Slack Tool',
      name: 'slack-tool',
      created: true,
    });
  });

  it('refuses names the filesystem or the model cannot carry with 422', async () => {
    for (const bad of ['', '  ', 'a/b', 'a\\b', '.', '..', '.hidden', 'personal-anything', 'Personal Abc', 'a\u0000b', 'a\tb']) {
      await expect(h.svc.createPlugin(USER, bad)).rejects.toBeInstanceOf(PluginProvisionError);
      await expect(h.svc.createPlugin(USER, bad)).rejects.toMatchObject({ status: 422 });
    }
    // Nothing landed on disk for any of them.
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toEqual([]);
  });

  it('serialises concurrent creations of one name in different casings — exactly one lands', async () => {
    // On a case-sensitive filesystem `GTM` and `gtm` are different paths, so
    // the wx writes alone would BOTH succeed; the per-name lock is what makes
    // the case-insensitive uniqueness hold under concurrency.
    const results = await Promise.allSettled([
      h.svc.createPlugin(USER, 'GTM'),
      h.svc.createPlugin(USER, 'gtm'),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter(
      (r) => r.status === 'rejected' && (r.reason as PluginProvisionError).status === 409,
    );
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toHaveLength(1);
  });

  it('rolls the seeded file back when the commit fails, so a retry is not told "already exists"', async () => {
    h.commits.runPendingCommit.mockRejectedValueOnce(new Error('push refused'));
    await expect(h.svc.createPlugin(USER, 'GTM')).rejects.toThrow('push refused');
    // The folder is gone again — the next attempt starts clean.
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM'))).rejects.toThrow();
    // The rules it had given the folder are taken back with it.
    expect(await h.rulesAt('Plugins/GTM')).toEqual([]);
    expect(await h.may(USER.email, 'Plugins/GTM')).toMatchObject({ write: false, owner: false });
    await expect(h.svc.createPlugin(USER, 'GTM')).resolves.toMatchObject({ folder: 'Plugins/GTM', name: 'gtm', created: true });
    expect(await h.may(USER.email, 'Plugins/GTM')).toEqual({ read: true, write: true, owner: true });
  });
});

describe('PluginProvisionService.deletePlugin', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  beforeEach(async () => {
    h = await makeHarness();
  });

  it('removes the whole folder in ONE folder-scoped commit', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    // A plugin with content — the delete takes the skills with the folder.
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/GTM/outreach'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/GTM/outreach/SKILL.md'), '# outreach\n');
    h.commits.runPendingCommit.mockClear();

    await h.svc.deletePlugin(USER, 'GTM');

    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM'))).rejects.toThrow();
    // No parked remnant either — the commit landed, so the bytes may go.
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toEqual([]);
    // FOLDER-scoped (`git add -- <folder>` stages every deletion under it),
    // inline, and `systemAuthorized` — the endpoint already authorized the
    // delete (owner verdict), and the per-user push gate would re-read the
    // very access.md this commit removes.
    expect(h.commits.runPendingCommit).toHaveBeenCalledWith(
      WS,
      DEFAULT_BRANCH,
      `${KB}/Plugins/GTM`,
      USER,
      { systemAuthorized: true },
    );
    expect(h.events.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'fs-tree-changed' }),
    );
  });

  it('takes the rules of the plugin away with it: a plugin made there later starts with its own maker and nobody else', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    // A member, and a rule on something inside it.
    const member = { kind: 'user' as const, email: STRANGER, displayName: 'Sam' };
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/GTM/skills'), { recursive: true });
    h.access.fixture.rules.putNode('fixture-space', 'Plugins/GTM/skills', 'folder');
    await h.access.mutation().grant(WS, 'folder', 'Plugins/GTM', 'read', member, { userId: USER.id });
    await h.access.mutation().grant(WS, 'folder', 'Plugins/GTM/skills', 'write', member, { userId: USER.id });
    expect(await h.may(STRANGER, 'Plugins/GTM/skills')).toMatchObject({ read: true, write: true });

    await h.svc.deletePlugin(USER, 'GTM');
    expect(await h.rulesAt('Plugins/GTM')).toEqual([]);
    expect(await h.rulesAt('Plugins/GTM/skills')).toEqual([]);

    const next = { id: 'u2-ffff', email: 'bo@example.com', name: 'Bo' } as AuthUser;
    await expect(h.svc.createPlugin(next, 'GTM')).resolves.toMatchObject({ folder: 'Plugins/GTM', created: true });
    expect(await h.may(next.email, 'Plugins/GTM/skills')).toEqual({ read: true, write: true, owner: true });
    // The plugin that was deleted gave these two what they held. This one gives them nothing.
    expect(await h.may(USER.email, 'Plugins/GTM/skills')).toMatchObject({ write: false, owner: false });
    expect(await h.may(STRANGER, 'Plugins/GTM/skills')).toMatchObject({ write: false, owner: false });
  });

  it('puts the folder back when the commit fails, and its creator still owns it', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    let parked: boolean | null = null;
    h.commits.runPendingCommit.mockImplementationOnce(async () => {
      parked = !h.onDisk('Plugins/GTM/plugin.json');
      throw new Error('push refused');
    });

    await expect(h.svc.deletePlugin(USER, 'GTM')).rejects.toThrow('push refused');

    // The folder was out of its place while the commit ran, and is back.
    expect(parked).toBe(true);
    expect(h.onDisk('Plugins/GTM/plugin.json')).toBe(true);
    expect(await h.may(USER.email, 'Plugins/GTM')).toEqual({ read: true, write: true, owner: true });
  });

  it('refuses a folder path the filesystem cannot carry with 422 — control characters, a reserved name, a dot-prefix', async () => {
    for (const bad of ['teams/De ep', 'a\tb', 'teams/NUL', '.deleting-x', 'teams/.hidden']) {
      await expect(h.svc.deletePlugin(USER, bad)).rejects.toMatchObject({ status: 422 });
    }
  });

  it('a bundle-shaped plugin locks on the SLUG of the name its bundle declares — the one a creation would take', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/Ext'), { recursive: true });
    // Declared as people write it, not as the marketplace publishes it.
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/Ext/plugin.bundle.json'), '{"name":"Ext Id"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/Ext/access.md'), '---\n---\n');
    let refuse: (err: Error) => void = () => {};
    h.commits.runPendingCommit.mockImplementationOnce(
      () => new Promise<undefined>((_resolve, reject) => { refuse = reject; }),
    );
    const deleting = h.svc.deletePlugin(USER, 'Ext');
    await untilParked(path.join(h.dir, KB, 'Plugins/Ext'));
    // Spelled differently, same identity: must wait for the delete, then see the twin.
    const creating = h.svc.createPlugin(USER, 'Ext Id');
    await settle();
    refuse(new Error('push refused'));
    await expect(deleting).rejects.toThrow('push refused');
    await expect(creating).rejects.toMatchObject({ status: 409 });
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/Ext/plugin.bundle.json'))).resolves.toBeDefined();
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/Ext Id'))).rejects.toThrow();
  });

  it('validates the folder path AS GIVEN — a padded spelling is refused, never trimmed into a real folder', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    for (const padded of [' GTM', 'GTM ', 'teams/ Deep']) {
      await expect(h.svc.deletePlugin(USER, padded)).rejects.toMatchObject({ status: 422 });
    }
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM/plugin.json'))).resolves.toBeDefined();
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1); // the create above only
  });

  it('a hole ANYWHERE in discovery stops a delete — even of a plugin whose own folder was read fine', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/Other'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/Other/plugin.json'), '{"name":"other"}');
    const real = fs.readFile;
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((file: string, opts: unknown) =>
      String(file).endsWith(path.join('Other', 'plugin.json'))
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : (real as (f: string, o: unknown) => Promise<unknown>).call(fs, file, opts)) as never);
    try {
      await expect(h.svc.deletePlugin(USER, 'GTM')).rejects.toMatchObject({ status: 503 });
    } finally {
      spy.mockRestore();
    }
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM/plugin.json'))).resolves.toBeDefined();
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1); // the create above only
  });

  it('a manifest that is there but cannot be read stops the delete — never a guessed identity lock', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    const real = fs.readFile;
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((file: string, opts: unknown) =>
      String(file).endsWith(path.join('GTM', 'plugin.json'))
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : (real as (f: string, o: unknown) => Promise<unknown>).call(fs, file, opts)) as never);
    try {
      // Discovery reports the hole; the delete refuses the way a creation would.
      await expect(h.svc.deletePlugin(USER, 'GTM')).rejects.toMatchObject({ status: 503 });
    } finally {
      spy.mockRestore();
    }
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM/plugin.json'))).resolves.toBeDefined();
  });

  it('a nested plugin holds its identity against a creation at the root — taken is discovery\'s answer', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/Deep'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'), '{"name":"deep"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/access.md'), '---\n---\n');
    await expect(h.svc.createPlugin(USER, 'Deep')).rejects.toMatchObject({ status: 409 });
    await expect(h.svc.createPlugin(USER, 'Deep')).rejects.toThrow('Plugins/teams/Deep');
  });

  it('a delete and a creation of one IDENTITY never overlap — even when the identity is not the folder path', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/Deep'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'), '{"name":"deep"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/access.md'), '---\n---\n');
    // The delete's commit hangs, then is REFUSED — the folder comes back.
    let refuse: (err: Error) => void = () => {};
    h.commits.runPendingCommit.mockImplementationOnce(
      () => new Promise<undefined>((_resolve, reject) => { refuse = reject; }),
    );
    const deleting = h.svc.deletePlugin(USER, 'teams/Deep');
    await untilParked(path.join(h.dir, KB, 'Plugins/teams/Deep'));
    // A creation of the same identity, started while the folder is parked
    // and invisible: it must wait for the delete, not slip in beside it.
    const creating = h.svc.createPlugin(USER, 'Deep');
    await settle();
    refuse(new Error('push refused'));
    await expect(deleting).rejects.toThrow('push refused');
    // The delete rolled back, so `deep` is still taken — and the creation sees it.
    await expect(creating).rejects.toMatchObject({ status: 409 });
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'))).resolves.toBeDefined();
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/Deep'))).rejects.toThrow();
  });

  it('deletes a plugin whose name sits at the filesystem component limit — the park adds nothing to the name', async () => {
    // 240 characters: valid to create (≤ 255 bytes), and long enough that a
    // park spelled `.<name>.deleting-<uuid>` would not be a legal component.
    const long = 'a'.repeat(240);
    await h.svc.createPlugin(USER, long);
    await h.svc.deletePlugin(USER, long);
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toEqual([]);
  });

  it('refuses an unknown name — and a casing mismatch, which is the same thing — with 404', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    for (const name of ['Nope', 'gtm']) {
      await expect(h.svc.deletePlugin(USER, name)).rejects.toMatchObject({ status: 404 });
    }
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins'))).toEqual(['GTM']);
  });

  it('deletes a plugin nested below the root by its folder PATH, parking it beside itself', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/Deep'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'), '{"name":"deep"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/access.md'), '---\n---\n');

    await h.svc.deletePlugin(USER, 'teams/Deep');

    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/teams/Deep'))).rejects.toThrow();
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins/teams'))).toEqual([]);
    expect(h.commits.runPendingCommit).toHaveBeenCalledWith(
      WS,
      DEFAULT_BRANCH,
      `${KB}/Plugins/teams/Deep`,
      USER,
      { systemAuthorized: true },
    );
    // Segments only — nothing climbs out of the root, and no backslash (a
    // second separator on Windows); a missing nested folder is unknown.
    await expect(h.svc.deletePlugin(USER, '../etc')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.deletePlugin(USER, 'teams\\Deep')).rejects.toMatchObject({ status: 422 });
    await expect(h.svc.deletePlugin(USER, 'teams/Nope')).rejects.toMatchObject({ status: 404 });
  });

  it('removes nothing but the plugin it names — a sibling that happens to look like a park survives', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/Deep'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'), '{"name":"deep"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/access.md'), '---\n---\n');
    // Whatever this is — a person's folder, the residue of a crashed run — it is not ours to delete.
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/.Deep.deleting'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/.Deep.deleting/keep.md'), 'mine');

    await h.svc.deletePlugin(USER, 'teams/Deep');

    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/teams/Deep'))).rejects.toThrow();
    expect(await fs.readFile(path.join(h.dir, KB, 'Plugins/teams/.Deep.deleting/keep.md'), 'utf-8')).toBe('mine');
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins/teams'))).toEqual(['.Deep.deleting']);
  });

  it('deletes only the exact spelling, at every depth — a stale casing must not park a replacement at the same place', async () => {
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/teams/Deep'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/plugin.json'), '{"name":"deep"}');
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/teams/Deep/access.md'), '---\n---\n');

    // On a case-insensitive filesystem both of these `stat` fine — and must still be refused.
    await expect(h.svc.deletePlugin(USER, 'teams/deep')).rejects.toMatchObject({ status: 404 });
    await expect(h.svc.deletePlugin(USER, 'Teams/Deep')).rejects.toMatchObject({ status: 404 });
    expect(await fs.readdir(path.join(h.dir, KB, 'Plugins/teams'))).toEqual(['Deep']);
    expect(h.commits.runPendingCommit).not.toHaveBeenCalled();
  });

  it('a folder that cannot be LISTED is an error, never "unknown plugin" — absence and failure are different answers', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    const real = fs.readdir;
    const spy = vi.spyOn(fs, 'readdir').mockImplementation(((dir: string, opts: unknown) => {
      if (String(dir).endsWith('Plugins')) {
        return Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
      }
      return (real as (d: string, o: unknown) => Promise<unknown>).call(fs, dir, opts);
    }) as never);
    try {
      // Discovery cannot list the root: a hole, refused as such — never "unknown plugin" (404).
      await expect(h.svc.deletePlugin(USER, 'GTM')).rejects.toMatchObject({ status: 503 });
      await expect(h.svc.createPlugin(USER, 'Ops')).rejects.toMatchObject({ status: 503 });
    } finally {
      spy.mockRestore();
    }
    // Nothing moved, nothing committed: the plugin is exactly where it was.
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM/plugin.json'))).resolves.toBeDefined();
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1); // the create above only
  });

  it('never deletes a personal folder through the plugin door', async () => {
    await h.svc.ensurePersonalPlugin(USER);
    const folder = 'personal/ali-u1-abcd'; // <plugins root>/personal/<email part>-<id>
    await expect(h.svc.deletePlugin(USER, folder)).rejects.toMatchObject({ status: 404 });
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins', folder))).resolves.toBeDefined();
  });

  it('puts the folder back, content intact, when the commit is refused', async () => {
    await h.svc.createPlugin(USER, 'GTM');
    await fs.mkdir(path.join(h.dir, KB, 'Plugins/GTM/outreach'), { recursive: true });
    await fs.writeFile(path.join(h.dir, KB, 'Plugins/GTM/outreach/SKILL.md'), '# outreach\n');
    h.commits.runPendingCommit.mockRejectedValueOnce(new Error('push refused'));

    await expect(h.svc.deletePlugin(USER, 'GTM')).rejects.toThrow('push refused');

    // A failed delete is a NO-OP: origin still carries the plugin, so the
    // working tree must too — bytes included, not just the folder shell.
    expect(
      await fs.readFile(path.join(h.dir, KB, 'Plugins/GTM/outreach/SKILL.md'), 'utf-8'),
    ).toBe('# outreach\n');
    // And the retry goes through.
    await expect(h.svc.deletePlugin(USER, 'GTM')).resolves.toBeUndefined();
    await expect(fs.stat(path.join(h.dir, KB, 'Plugins/GTM'))).rejects.toThrow();
  });
});

describe('PluginProvisionService.ensurePersonalPlugin', () => {
  it('creates the private personal folder once, then reports it as existing', async () => {
    const h = await makeHarness();
    const folder = 'personal/ali-u1-abcd'; // <plugins root>/personal/<email part>-<id>

    const first = await h.svc.ensurePersonalPlugin(USER);
    expect(first).toEqual({
      folder: `Plugins/${folder}`,
      path: `Plugins/${folder}`,
      skillsDir: `Plugins/${folder}/skills`,
      // The identifier a personal plugin has always had: the path moved, the identity did not.
      name: personalPluginFolderName(USER.id),
      displayName: personalPluginFolderName(USER.id),
      created: true,
    });
    // Private: read is denied to everyone, so the knowledge base's own
    // `read: everyone` above it cannot open it, and the owner alone is
    // named. Nobody else holds anything there, an Admin included.
    expect(await h.rulesAt(`Plugins/${folder}`)).toEqual([
      'deny read everyone',
      'owner ali@example.com',
      'read ali@example.com',
      'write ali@example.com',
    ]);
    expect(await h.may(STRANGER, 'Plugins')).toMatchObject({ read: true });
    for (const at of [`Plugins/${folder}`, `Plugins/${folder}/skills/x/SKILL.md`]) {
      expect(await h.may(USER.email, at)).toEqual({ read: true, write: true, owner: true });
      expect(await h.may(ADMIN, at)).toEqual({ read: false, write: false, owner: false });
      expect(await h.may(STRANGER, at)).toEqual({ read: false, write: false, owner: false });
    }
    expect((await h.access.ownFolderRules(WS, `Plugins/${folder}`)).isPrivate).toBe(true);

    const second = await h.svc.ensurePersonalPlugin(USER);
    expect(second).toMatchObject({ folder: `Plugins/${folder}`, path: `Plugins/${folder}`, created: false });
    // Idempotent for real: one provision (its plugin.json), one commit.
    expect(h.writeFile).toHaveBeenCalledTimes(1);
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1);
    // A personal folder is a plugin too — its id is slugged from the folder,
    // which is where a doubled separator would have produced an invalid name.
    const manifest = JSON.parse(
      await fs.readFile(path.join(h.dir, KB, 'Plugins', folder, 'plugin.json'), 'utf-8'),
    );
    expect(manifest.name).toMatch(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
  });

  it('two concurrent ensures both succeed — one creates, the other reports existing', async () => {
    const h = await makeHarness();
    const folder = 'personal/ali-u1-abcd'; // <plugins root>/personal/<email part>-<id>
    const [a, b] = await Promise.all([
      h.svc.ensurePersonalPlugin(USER),
      h.svc.ensurePersonalPlugin(USER),
    ]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.folder).toBe(`Plugins/${folder}`);
    expect(b.folder).toBe(`Plugins/${folder}`);
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1);
  });
});


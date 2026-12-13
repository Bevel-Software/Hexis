import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  isPersonalPluginDir,
  formerPersonalPluginPaths,
  isReservedPersonalPluginName,
  personalFolderLeaf,
  personalFolderPath,
  personalLeafHoldsId,
  personalPluginFolderName,
  personalPluginFolderOf,
  DEFAULT_BRANCH,
  DEFAULT_KB_LAYOUT,
  type AuthUser,
} from '@bevel-software/platform-shared';
import { realDisk } from '../../../__tests__/real-disk.js';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { assertRepoRootNameFree } from '../../kb-fs/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { KbPluginSource, PluginProvisionService } from '../index.js';
import { PERSONAL_FOLDER_CANDIDATES } from '../plugin-provision.service.js';

/**
 * Personal folders: one layout, `<root>/personal/<email part>-<id>/`, under
 * the knowledge root (private knowledge) and the plugins root (the personal
 * plugin), each found by the owner's id and never by the email part.
 * Exercised through the provisioning service over a real directory, with the
 * workspace and the commit stubbed at their seams. The rules are the real
 * ones, kept in memory: a folder that was there before is stated with an
 * `access.md`, which the importer reads once.
 *
 * A personal folder is invisible to everyone but its owner, an Admin
 * included. Every folder the service makes or hands over is asked for that.
 */

const KB = 'knowledge-base';
const WS = workspaceIdForBranch(DEFAULT_BRANCH);
const ALI: AuthUser = { id: 'u1-abcd', email: 'ali@example.com', name: 'Ali Vega' } as AuthUser;
const MAL = { name: 'Mal Lory', email: 'mal@example.com' };
const ADMIN = 'admin@example.com';
const STRANGER = 'sam@example.com';

/** The deployment the folders are made in: an Admin, and a knowledge base everyone signed in may read. */
const DEPLOYMENT: Record<string, string> = {
  'roles.yaml': `roles:\n  Admin:\n    - ${ADMIN}\n`,
  'access.md': '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n',
};

/** The rules of a folder kept to one person, as an `access.md` a fixture states them with. */
const privateTo = (person: { name?: string | null; email: string }): string => {
  const who = `${person.name ?? person.email} <${person.email}>`;
  return `---\n---\nread:\n  - deny everyone\n  - ${who}\nwrite:\n  - ${who}\nowner:\n  - ${who}\n`;
};

const VERBS = ['read', 'write', 'download', 'owner'] as const;
const NOTHING = { read: false, write: false, download: false, owner: false };

async function harness(seedOfTest: Record<string, string> = {}) {
  const seed = { ...DEPLOYMENT, ...seedOfTest };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-personal-'));
  for (const [rel, content] of Object.entries(seed)) {
    const abs = path.join(dir, KB, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content);
  }
  const writeFile = vi.fn(async (_id: string, rel: string, content: string, opts?: { failIfExists?: boolean }) => {
    const abs = path.join(dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    try {
      await fs.writeFile(abs, content, { encoding: 'utf-8', flag: opts?.failIfExists ? 'wx' : 'w' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw Object.assign(new Error(`"${rel}" already exists.`), { status: 409 });
      throw err;
    }
  });
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async () => ({ id: WS })),
    getWorkspacePath: vi.fn(async () => dir),
    openForReading: vi.fn(async () => ({ id: WS })),
    readPlaceOf: vi.fn(async () => ({ repoDir: path.join(dir, KB), store: null })),
    writeFile,
  } as unknown as WorkspaceService;
  const commits = { runPendingCommit: vi.fn(async () => undefined) };
  const kb = testKbContext({ kbDirName: KB });
  const access = new FixtureAccessControlService(workspaceService, KB);
  const svc = new PluginProvisionService(
    workspaceService,
    commits,
    access,
    access.fixture.live,
    () => access.fixture.theSpaces(),
    releasedPlacesOf(kb),
    kb,
    { emit: vi.fn() },
    new KbPluginSource(realDisk(), kb),
    realDisk(),
  );
  const exists = (rel: string) => fs.stat(path.join(dir, KB, rel)).then(() => true, () => false);
  const read = (rel: string) => fs.readFile(path.join(dir, KB, rel), 'utf-8');
  const children = async (rel: string) => (await fs.readdir(path.join(dir, KB, rel)).catch(() => [])).sort();
  /** What a person may do at a path, as the real rules answer. */
  const may = async (email: string, rel: string) => {
    const ask = { read: access.canRead, write: access.canWrite, download: access.canDownload, owner: access.canOwner };
    const out = { ...NOTHING };
    for (const verb of VERBS) out[verb] = await ask[verb].call(access, WS, email, rel);
    return out;
  };
  /**
   * The folder is its owner's alone: the owner reads, writes and owns it and
   * what is in it, and nobody else holds anything there, an Admin included.
   */
  const expectPrivateTo = async (owner: string, folder: string) => {
    for (const at of [folder, `${folder}/notes.md`]) {
      expect(await may(owner, at), `${owner} at ${at}`).toMatchObject({ read: true, write: true, owner: true });
      for (const other of [ADMIN, STRANGER, MAL.email, ALI.email].filter((email) => email !== owner)) {
        expect(await may(other, at), `${other} at ${at}`).toEqual(NOTHING);
      }
    }
    const listed = await access.canReadBatch(WS, ADMIN, [folder]);
    expect(listed.get(folder)).toBe(false);
    for (const holders of [await access.eligibleReaders(WS, folder), await access.eligibleWriters(WS, folder), await access.eligibleOwners(WS, folder)]) {
      expect(holders.roles).toEqual([]);
      expect(holders.users.map((user) => user.email)).toEqual([owner]);
    }
  };
  /** Every rule there is, as text: to say that a call changed none. */
  const allRules = async () => JSON.stringify((await access.fixture.live.snapshot()).rules);
  return { svc, commits, writeFile, exists, read, children, may, expectPrivateTo, allRules, access, wsDir: async () => dir };
}

describe('the name rule', () => {
  it('is <email part>-<id>, each through the segment sanitizer, the WHOLE id, and user-<id> for an empty email part', () => {
    expect(personalFolderLeaf({ id: 'u1-abcd', email: 'ali@example.com' })).toBe('ali-u1-abcd');
    expect(personalFolderLeaf({ id: '7F3A', email: 'Ali.Vega+ops@x.io' })).toBe('ali.vega-ops-7f3a');
    expect(personalFolderLeaf({ id: 'u9', email: '@x.io' })).toBe('user-u9');
    expect(personalFolderLeaf({ id: 'u9', email: '+++@x.io' })).toBe('user-u9');
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(personalFolderLeaf({ id: uuid, email: 'bo@x.io' })).toBe(`bo-${uuid}`);
    expect(personalFolderPath('KnowledgeBase', ALI)).toBe('KnowledgeBase/personal/ali-u1-abcd');
  });

  it('gives the next names to try as <email part>-<n>-<id> from n = 2, each still ending in the whole id', () => {
    expect(personalFolderLeaf(ALI, 1)).toBe('ali-u1-abcd');
    expect(personalFolderLeaf(ALI, 2)).toBe('ali-2-u1-abcd');
    expect(personalFolderLeaf(ALI, 3)).toBe('ali-3-u1-abcd');
    expect(personalFolderLeaf({ id: 'u9', email: '@x.io' }, 2)).toBe('user-2-u9');
    expect(personalFolderPath('KnowledgeBase', ALI, 2)).toBe('KnowledgeBase/personal/ali-2-u1-abcd');
    for (const n of [1, 2, 17]) expect(personalLeafHoldsId(personalFolderLeaf(ALI, n), ALI.id)).toBe(true);
  });

  it('names where a file in a personal plugin of today may have sat before: one legacy folder per id its leaf can hold', () => {
    const layout = DEFAULT_KB_LAYOUT;
    expect(formerPersonalPluginPaths('Plugins/personal/ali-u1-abcd/tools/x.tool', layout)).toEqual([
      'Plugins/personal-ali-u1-abcd/tools/x.tool',
      'Plugins/personal-u1-abcd/tools/x.tool',
      'Plugins/personal-abcd/tools/x.tool',
    ]);
    // The owner's account was gone when it moved: the leaf is the bare id.
    expect(formerPersonalPluginPaths('Plugins/personal/u9/mcp.json', layout)).toEqual(['Plugins/personal-u9/mcp.json']);
    // The legacy folder itself, a folder with no file named, knowledge, a shared plugin: nothing.
    for (const elsewhere of [
      'Plugins/personal-u1-abcd/tools/x.tool',
      'Plugins/personal/ali-u1-abcd',
      'KnowledgeBase/personal/ali-u1-abcd/notes.md',
      'Plugins/Teams/personal/ali-u1-abcd/x.tool',
    ]) {
      expect(formerPersonalPluginPaths(elsewhere, layout)).toEqual([]);
    }
    // The id that made the legacy folder is always among them.
    expect(formerPersonalPluginPaths(`${personalFolderPath('Plugins', ALI)}/mcp.json`, layout)).toContain(
      `Plugins/${personalPluginFolderName(ALI.id)}/mcp.json`,
    );
  });

  it('recognises a personal plugin folder at the new path and at the legacy one, and nothing deeper', () => {
    const layout = DEFAULT_KB_LAYOUT;
    expect(isPersonalPluginDir('Plugins/personal/ali-u1', layout)).toBe(true);
    expect(isPersonalPluginDir('Plugins/personal-u1', layout)).toBe(true);
    expect(isPersonalPluginDir('Plugins/personal', layout)).toBe(false);
    expect(isPersonalPluginDir('Plugins/personal/ali-u1/skills', layout)).toBe(false);
    expect(isPersonalPluginDir('Plugins/Teams/personal-u1', layout)).toBe(false);
    expect(isPersonalPluginDir('KnowledgeBase/personal/ali-u1', layout)).toBe(false);
  });

  it('names the one person a path under a personal plugin belongs to, so two people\'s paths are told apart', () => {
    const layout = DEFAULT_KB_LAYOUT;
    expect(personalPluginFolderOf('Plugins/personal/ali-u1/skills/a/SKILL.md', layout)).toBe('personal/ali-u1');
    expect(personalPluginFolderOf('Plugins/personal/bo-u2/skills/a/SKILL.md', layout)).toBe('personal/bo-u2');
    expect(personalPluginFolderOf('Plugins/personal-u1/skills/a/SKILL.md', layout)).toBe('personal-u1');
    for (const shared of ['Plugins/GTM/skills/a/SKILL.md', 'Plugins/personal/README.md', 'Plugins/personal/ali-u1', 'KnowledgeBase/personal/ali-u1/x.md']) {
      expect(personalPluginFolderOf(shared, layout), shared).toBeNull();
    }
  });
});

describe('the personal knowledge folder', () => {
  it('is made once, private, with nothing but a placeholder and one commit; a second call makes nothing', async () => {
    const h = await harness();
    const first = await h.svc.ensurePersonalKnowledgeFolder(ALI);
    expect(first).toEqual({ path: 'KnowledgeBase/personal/ali-u1-abcd', created: true });
    expect(await h.children('KnowledgeBase/personal/ali-u1-abcd')).toEqual(['.gitkeep']);
    // Its owner's alone, though the knowledge base above it is read by everyone.
    expect(await h.may(STRANGER, 'KnowledgeBase')).toMatchObject({ read: true });
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd');
    expect(h.commits.runPendingCommit).toHaveBeenCalledWith(WS, expect.any(String), `${KB}/KnowledgeBase/personal/ali-u1-abcd`, ALI, {
      systemAuthorized: true,
    });

    expect(await h.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-u1-abcd', created: false });
    expect(h.writeFile).toHaveBeenCalledTimes(1);
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1);
  });

  it('after an email change, makes a new folder: the old one names an owner the person no longer is, and is left as it is', async () => {
    const h = await harness();
    await h.svc.ensurePersonalKnowledgeFolder(ALI);
    const renamed = { ...ALI, email: 'ali.vega@newco.io' };
    expect(await h.svc.ensurePersonalKnowledgeFolder(renamed)).toEqual({ path: 'KnowledgeBase/personal/ali.vega-u1-abcd', created: true });
    await h.expectPrivateTo(renamed.email, 'KnowledgeBase/personal/ali.vega-u1-abcd');
    // The old folder still names the old address, and nobody else.
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd');
    expect(await h.may(renamed.email, 'KnowledgeBase/personal/ali-u1-abcd')).toEqual(NOTHING);
  });

  it('after a change of only the part after the @, makes a new folder at the next name and leaves the old one as it is', async () => {
    const h = await harness();
    await h.svc.ensurePersonalKnowledgeFolder(ALI);
    await fs.writeFile(path.join(await h.wsDir(), KB, 'KnowledgeBase/personal/ali-u1-abcd/diary.md'), 'mine\n');
    const moved = { ...ALI, email: 'ali@example.org' };
    expect(await h.svc.ensurePersonalKnowledgeFolder(moved)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: true });
    await h.expectPrivateTo(moved.email, 'KnowledgeBase/personal/ali-2-u1-abcd');
    expect(await h.svc.ensurePersonalKnowledgeFolder(moved)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: false });
    // The old folder is not returned, and not changed.
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd');
    expect(await h.may(moved.email, 'KnowledgeBase/personal/ali-u1-abcd')).toEqual(NOTHING);
    expect(await h.children('KnowledgeBase/personal/ali-u1-abcd')).toEqual(['.gitkeep', 'diary.md']);

    // A second such change takes the next free name.
    const again = { ...ALI, email: 'ali@example.net' };
    expect(await h.svc.ensurePersonalKnowledgeFolder(again)).toEqual({ path: 'KnowledgeBase/personal/ali-3-u1-abcd', created: true });
    // Back to an earlier address: the folder made under it.
    expect(await h.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-u1-abcd', created: false });
    expect(await h.svc.ensurePersonalKnowledgeFolder(moved)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: false });
    expect(await h.children('KnowledgeBase/personal')).toEqual(['ali-2-u1-abcd', 'ali-3-u1-abcd', 'ali-u1-abcd']);
  });

  it('two calls at once past a taken first name make one folder, and both answer it', async () => {
    const h = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/access.md': privateTo(MAL) });
    const [a, b] = await Promise.all([h.svc.ensurePersonalKnowledgeFolder(ALI), h.svc.ensurePersonalKnowledgeFolder(ALI)]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect([a.path, b.path]).toEqual(['KnowledgeBase/personal/ali-2-u1-abcd', 'KnowledgeBase/personal/ali-2-u1-abcd']);
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1);
    await h.expectPrivateTo(MAL.email, 'KnowledgeBase/personal/ali-u1-abcd');
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-2-u1-abcd');
  });

  it('refuses, saying no free name was found, when every name it may take is held by a folder that is not the caller\'s', async () => {
    const seed: Record<string, string> = {};
    for (let n = 1; n <= PERSONAL_FOLDER_CANDIDATES; n++) seed[`KnowledgeBase/personal/${personalFolderLeaf(ALI, n)}/access.md`] = privateTo(MAL);
    const h = await harness(seed);
    const refusal = h.svc.ensurePersonalKnowledgeFolder(ALI);
    await expect(refusal).rejects.toMatchObject({ status: 409, message: expect.stringContaining('No free name was found') });
    await expect(refusal).rejects.not.toMatchObject({ message: expect.stringContaining('private') });
    expect(h.commits.runPendingCommit).not.toHaveBeenCalled();
    expect(h.writeFile).not.toHaveBeenCalled();
    for (const leaf of await h.children('KnowledgeBase/personal')) {
      expect(await h.children(`KnowledgeBase/personal/${leaf}`)).toEqual(['access.md']);
      expect(await h.may(ALI.email, `KnowledgeBase/personal/${leaf}`)).toEqual(NOTHING);
    }
    await h.expectPrivateTo(MAL.email, 'KnowledgeBase/personal/ali-u1-abcd');
  });

  it('never hands over a folder carrying the id that somebody else made private and named themselves a reader of', async () => {
    // Read as private (denies everyone, names only people) and names Ali its owner: what a person who may
    // write under personal/ would plant before Ali's first use, to read what Ali then keeps there.
    const planted = privateTo(ALI).replace('read:\n', `read:\n  - ${MAL.name} <${MAL.email}>\n`);
    expect(planted).toContain(MAL.email);
    const h = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/access.md': planted });
    const before = await h.allRules();
    await expect(h.svc.ensurePersonalKnowledgeFolder(ALI)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('do not keep it private to you alone'),
    });
    expect(await h.allRules()).toBe(before);
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it('never hands over a private folder carrying the id whose rules name somebody else its owner', async () => {
    // At the path Ali's own folder would be made at: left alone, never returned, and Ali's is made at the next name.
    const atTarget = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/access.md': privateTo(MAL) });
    expect(await atTarget.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: true });
    expect(await atTarget.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: false });
    await atTarget.expectPrivateTo(MAL.email, 'KnowledgeBase/personal/ali-u1-abcd');
    await atTarget.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-2-u1-abcd');
    expect(await atTarget.children('KnowledgeBase/personal/ali-u1-abcd')).toEqual(['access.md']);
    // Under another email part: left alone, and Ali's own is made beside it.
    const beside = await harness({ 'KnowledgeBase/personal/old-u1-abcd/access.md': privateTo(MAL) });
    expect(await beside.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-u1-abcd', created: true });
    await beside.expectPrivateTo(MAL.email, 'KnowledgeBase/personal/old-u1-abcd');
    await beside.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd');
  });

  it('gives two people with the same email part two folders', async () => {
    const h = await harness();
    const other = { ...ALI, id: 'u2-ffff', email: 'ali@othercorp.io' } as AuthUser;
    await h.svc.ensurePersonalKnowledgeFolder(ALI);
    expect(await h.svc.ensurePersonalKnowledgeFolder(other)).toEqual({ path: 'KnowledgeBase/personal/ali-u2-ffff', created: true });
    expect(await h.children('KnowledgeBase/personal')).toEqual(['ali-u1-abcd', 'ali-u2-ffff']);
  });

  it("does not take another person's folder whose id ends like the caller's: the owner named in the rules decides", async () => {
    // Ids that are not UUIDs: `b-7`'s folder `x-b-7` also ends in `-7`.
    const seven = { id: '7', email: 'ann@x.io', name: 'Ann' } as AuthUser;
    const h = await harness({
      'KnowledgeBase/personal/x-b-7/access.md': privateTo({ name: 'Xi', email: 'x@x.io' }),
      'KnowledgeBase/personal/ann-7/access.md': privateTo(seven),
    });
    expect(await h.svc.ensurePersonalKnowledgeFolder(seven)).toEqual({ path: 'KnowledgeBase/personal/ann-7', created: false });
    expect(await h.may(seven.email, 'KnowledgeBase/personal/x-b-7')).toEqual(NOTHING);
  });

  it('leaves the files of a personal folder the knowledge base already had as they are, and makes the folder inside it', async () => {
    const h = await harness({ 'KnowledgeBase/personal/README.md': '# Our personal notes\n', 'KnowledgeBase/personal/team/a.md': 'a\n' });
    await h.svc.ensurePersonalKnowledgeFolder(ALI);
    expect(await h.read('KnowledgeBase/personal/README.md')).toBe('# Our personal notes\n');
    expect(await h.read('KnowledgeBase/personal/team/a.md')).toBe('a\n');
    expect(await h.children('KnowledgeBase/personal')).toEqual(['README.md', 'ali-u1-abcd', 'team']);
  });

  it('gives a folder made by hand under the person\'s name the private rules before handing it to them', async () => {
    const h = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/planted.md': 'x\n' });
    expect(await h.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-u1-abcd', created: true });
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd');
    expect(await h.read('KnowledgeBase/personal/ali-u1-abcd/planted.md')).toBe('x\n');
  });

  it('never hands over or changes a folder holding the id whose rules do not keep it private, and makes the caller\'s at the next name', async () => {
    const h = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/access.md': '---\n---\nread:\n  - everyone\n' });
    const before = await h.may(STRANGER, 'KnowledgeBase/personal/ali-u1-abcd');
    expect(before).toMatchObject({ read: true, write: false });
    expect(await h.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: true });
    await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-2-u1-abcd');
    // The open folder is as open as it was, and no more Ali's than anybody's.
    expect(await h.may(STRANGER, 'KnowledgeBase/personal/ali-u1-abcd')).toEqual(before);
    expect(await h.may(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd')).toEqual(before);
    expect(await h.children('KnowledgeBase/personal/ali-u1-abcd')).toEqual(['access.md']);
  });

  it.each(['write', 'download', 'owner'])(
    'never hands over a folder whose rules deny everyone read but grant %s, which confers read, to a role',
    async (verb) => {
      const opened = `---\n---\nread:\n  - deny everyone\n  - Ali Vega <ali@example.com>\n${verb}:\n  - everyone\n`;
      const h = await harness({ 'KnowledgeBase/personal/ali-u1-abcd/access.md': opened });
      const before = await h.allRules();
      expect(await h.svc.ensurePersonalKnowledgeFolder(ALI)).toEqual({ path: 'KnowledgeBase/personal/ali-2-u1-abcd', created: true });
      await h.expectPrivateTo(ALI.email, 'KnowledgeBase/personal/ali-2-u1-abcd');
      // The opened folder keeps the rules it had, and gets none of Ali's.
      expect(await h.may(ALI.email, 'KnowledgeBase/personal/ali-u1-abcd')).toMatchObject({ owner: verb === 'owner' });
      expect(await h.children('KnowledgeBase/personal/ali-u1-abcd')).toEqual(['access.md']);
      h.access.fixture.rules.removeNode('fixture-space', 'KnowledgeBase/personal/ali-2-u1-abcd');
      expect(await h.allRules()).toBe(before);
    },
  );

  it("never hands over another person's private folder whose id ends like the caller's, alone or beside a folder of the caller's with no rules", async () => {
    // `x-b-7` is b-7's, private, and also ends in `-7`. Ann (id 7) has no folder, or one made by hand with no rules.
    const seven = { id: '7', email: 'ann@x.io', name: 'Ann' } as AuthUser;
    const xi = { name: 'Xi', email: 'x@x.io' };
    for (const hers of [{}, { 'KnowledgeBase/personal/ann-7/planted.md': 'x\n' }]) {
      const h = await harness({ ...hers, 'KnowledgeBase/personal/x-b-7/access.md': privateTo(xi) });
      // Her own is made; Xi's is neither handed over nor named.
      expect(await h.svc.ensurePersonalKnowledgeFolder(seven)).toEqual({ path: 'KnowledgeBase/personal/ann-7', created: true });
      await h.expectPrivateTo(seven.email, 'KnowledgeBase/personal/ann-7');
      await h.expectPrivateTo(xi.email, 'KnowledgeBase/personal/x-b-7');
    }
  });

  it("tells candidates apart by the owner the rules grant: the caller's address in a comment or a denial names no owner", async () => {
    const seven = { id: '7', email: 'ann@x.io', name: 'Ann' } as AuthUser;
    // Ann in the `owner:` block of Xi's folder: denied, or granted (the control).
    const xiWithAnn = (entry: string) => {
      const base = privateTo({ name: 'Xi', email: 'x@x.io' });
      const text = base.replace('owner:\n  - Xi <x@x.io>', `# was shared with Ann <ann@x.io>\nowner:\n  - Xi <x@x.io>\n  - ${entry}`);
      expect(text).not.toBe(base);
      return text;
    };
    const folders = (xi: string) =>
      harness({
        'KnowledgeBase/personal/x-b-7/access.md': xi,
        'KnowledgeBase/personal/ann-7/access.md': privateTo(seven),
      });

    const denied = await folders(xiWithAnn('deny Ann <ann@x.io>'));
    expect(await denied.svc.ensurePersonalKnowledgeFolder(seven)).toEqual({ path: 'KnowledgeBase/personal/ann-7', created: false });

    // The same file granting Ann `owner` names her in both folders: the denial above is what decided.
    const granted = await folders(xiWithAnn('Ann <ann@x.io>'));
    await expect(granted.svc.ensurePersonalKnowledgeFolder(seven)).rejects.toMatchObject({ status: 409 });
  });

  it('two calls at once make one folder, and both answer it', async () => {
    const h = await harness();
    const [a, b] = await Promise.all([h.svc.ensurePersonalKnowledgeFolder(ALI), h.svc.ensurePersonalKnowledgeFolder(ALI)]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.path).toBe(b.path);
    expect(h.commits.runPendingCommit).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind when the commit is refused', async () => {
    const h = await harness();
    h.commits.runPendingCommit.mockRejectedValueOnce(new Error('push refused'));
    const before = await h.allRules();
    await expect(h.svc.ensurePersonalKnowledgeFolder(ALI)).rejects.toThrow('push refused');
    expect(await h.exists('KnowledgeBase/personal/ali-u1-abcd')).toBe(false);
    expect(await h.allRules()).toBe(before);
  });
});

describe('the personal plugin, found by the id', () => {
  it('is made at the new path for a person who has none, keeping the personal-<id> identifier', async () => {
    const h = await harness();
    const made = await h.svc.ensurePersonalPlugin(ALI);
    expect(made).toEqual({
      folder: 'Plugins/personal/ali-u1-abcd',
      path: 'Plugins/personal/ali-u1-abcd',
      skillsDir: 'Plugins/personal/ali-u1-abcd/skills',
      name: personalPluginFolderName(ALI.id),
      displayName: personalPluginFolderName(ALI.id),
      created: true,
    });
    expect(JSON.parse(await h.read('Plugins/personal/ali-u1-abcd/plugin.json')).name).toBe('personal-u1-abcd');
    await h.expectPrivateTo(ALI.email, 'Plugins/personal/ali-u1-abcd');
    // Nobody is offered it as a plugin to grant to.
    expect((await h.access.kbPrincipals(WS)).plugins).toEqual([]);
  });

  it('is found at the new path after the email changes', async () => {
    const h = await harness();
    await h.svc.ensurePersonalPlugin(ALI);
    expect(await h.svc.ensurePersonalPlugin({ ...ALI, email: 'vega@newco.io' })).toMatchObject({
      path: 'Plugins/personal/ali-u1-abcd',
      created: false,
    });
  });

  // Fault: since 23900bee4 the legacy Plugins/personal-<id> folder is not looked for, so a second plugin with the same id is made.
  it.fails('is found at the legacy path when the move left it there', async () => {
    const legacy = await harness({
      'Plugins/personal-u1-abcd/plugin.json': JSON.stringify({ name: 'personal-u1-abcd', displayName: 'My kit' }),
      'Plugins/personal-u1-abcd/access.md': privateTo(ALI),
    });
    expect(await legacy.svc.ensurePersonalPlugin(ALI)).toEqual({
      folder: 'Plugins/personal-u1-abcd',
      path: 'Plugins/personal-u1-abcd',
      skillsDir: 'Plugins/personal-u1-abcd/skills',
      name: 'personal-u1-abcd',
      displayName: 'My kit',
      created: false,
    });
    expect(legacy.writeFile).not.toHaveBeenCalled();
    await legacy.expectPrivateTo(ALI.email, 'Plugins/personal-u1-abcd');
  });

  // Fault: since 23900bee4 a plugin at Plugins/personal is not checked for, so the personal plugin is made inside it and listed nowhere.
  it.fails('is made at the legacy path when a plugin already claims Plugins/personal, never inside it', async () => {
    const h = await harness({
      'Plugins/personal/plugin.json': JSON.stringify({ name: 'personal-tools' }),
      'Plugins/personal/access.md': '---\n---\nread:\n  - everyone\n',
    });
    expect(await h.svc.ensurePersonalPlugin(ALI)).toMatchObject({ path: 'Plugins/personal-u1-abcd', created: true });
    await h.expectPrivateTo(ALI.email, 'Plugins/personal-u1-abcd');
  });
});

describe('the name personal under the plugins root is reserved', () => {
  it('refuses a plugin created as personal, in any spelling, saying the name is reserved', async () => {
    const h = await harness();
    for (const name of ['personal', 'Personal', ' PERSONAL ', 'personal-x']) {
      await expect(h.svc.createPlugin(ALI, name)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('reserved for personal folders'),
      });
    }
    expect(isReservedPersonalPluginName('personalized')).toBe(false);
    expect(await h.exists('Plugins/personal')).toBe(false);
  });

  it('refuses a move or a rename to Plugins/personal, and nothing below it', () => {
    for (const dest of [`${KB}/Plugins/personal`, `${KB}/Plugins/Personal/`]) {
      expect(() => assertRepoRootNameFree(dest, KB, 'Plugins'), dest).toThrow(/is reserved: the folder "personal"/);
    }
    expect(() => assertRepoRootNameFree(`${KB}/Plugins/personal/ali-u1/skills/x/SKILL.md`, KB, 'Plugins')).not.toThrow();
    expect(() => assertRepoRootNameFree(`${KB}/KnowledgeBase/personal`, KB, 'Plugins')).not.toThrow();
    // The deployment's own plugins root name decides.
    expect(() => assertRepoRootNameFree(`${KB}/Extensions/personal`, KB, 'Extensions')).toThrow(/reserved/);
  });
});

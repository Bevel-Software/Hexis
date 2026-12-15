import { withRecordedChanges } from '../../../__tests__/recorded-changes.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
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
  DEFAULT_BRANCH as DEFAULT_GIT_BRANCH,
  DEFAULT_KB_LAYOUT,
  type AuthUser,
} from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { realDisk } from '../../../__tests__/real-disk.js';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { assertRepoRootNameFree } from '../../kb-fs/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { KbPluginSource, PluginProvisionService } from '../index.js';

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
  // The branch as it is now is the folder; each change a feature makes is recorded as the nodes take it.
  const made = withRecordedChanges(
    {
      getOrCreateForBranch: vi.fn(async () => ({ id: WS })),
      getWorkspacePath: vi.fn(async () => dir),
      openForReading: vi.fn(async () => ({ id: WS })),
      readPlaceOf: vi.fn(async () => ({ repoDir: path.join(dir, KB), store: null })),
    },
    dir,
  );
  const recorded = made.recorded;
  const writeFile = vi.spyOn(made.workspace as { writeFile: (...args: never[]) => Promise<void> }, 'writeFile');
  const workspaceService = made.workspace as unknown as WorkspaceService;
  const kb = testKbContext({ kbDirName: KB });
  const access = new FixtureAccessControlService(workspaceService, KB);
  const svc = new PluginProvisionService(
    workspaceService,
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
  return { svc, recorded, writeFile, exists, read, children, may, expectPrivateTo, allRules, access, wsDir: async () => dir };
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

describe('the name personal under the plugins root is reserved', () => {
  it('refuses a plugin created as personal, in any spelling, saying the name is reserved', async () => {
    const h = await harness();
    for (const name of ['personal', 'Personal', ' PERSONAL ', 'personal-x']) {
      await expect(h.svc.createPlugin(ALI, name, 'Plugins')).rejects.toMatchObject({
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

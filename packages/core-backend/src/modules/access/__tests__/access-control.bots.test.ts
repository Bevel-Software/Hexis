import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../__tests__/real-disk.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { AccessControlService } from '../access-control.service.js';
import { botAddressBook, type BotAddressBook } from '../../../__tests__/bot-address-book.js';

/**
 * A bot's access, through the public resolver over a real on-disk tree: it is
 * granted by its address, through the groups it is in, through `everyone`
 * like any account, and through the built-in `Agents` principal only bots
 * hold. Never through a role (a role that folds its group in included) or
 * Admin. It writes an access file where it is granted to, as a person does,
 * and roles.yaml never, as no one but an admin. A bare name is a role or a
 * group, never a bot.
 */

const KB_DIR = 'knowledge-base';
const BOT = 'release-helper@agent.hexis';
const rules = (body: string) => `---\n${body}---\n`;
/** How an access rule names a bot: by its address, as it names a person. */
const REF = `Release helper <${BOT}>`;

const ROLES_YAML = `roles:
  Admin:
    - admin@x.io
    - ${BOT}
  Engineer:
    - eng@x.io
    - ${BOT}
  Leads:
    - group:Releasers
`;

const GROUPS_YAML = `groups:
  Releasers:
    - ${BOT}
  release-helper:
    - eve@x.io
  Agents:
    - eve@x.io
`;

const TREE: Record<string, string> = {
  'roles.yaml': ROLES_YAML,
  'groups.yaml': GROUPS_YAML,
  'access.md': rules('write:\n  - Admin\n'),
  'Granted/access.md': rules(`read:\n  - ${REF}\n`),
  'Granted/notes.md': '# notes\n',
  'Public/access.md': rules('read:\n  - everyone\n'),
  'Public/page.md': '# public\n',
  'Group/access.md': rules('read:\n  - everyone\nwrite:\n  - Releasers\n'),
  'Group/page.md': '# group\n',
  'Engineering/access.md': rules('read:\n  - Engineer\nwrite:\n  - Engineer\n'),
  'Engineering/page.md': '# eng\n',
  'ByLeads/access.md': rules('read:\n  - Leads\n'),
  'ByLeads/page.md': '# leads\n',
  'BareName/access.md': rules('read:\n  - release-helper\n'),
  'BareName/page.md': '# bare\n',
  'Old/access.md': rules('read:\n  - Release helper <release-helper@old.example>\n'),
  'Old/page.md': '# old\n',
  'Own.md': rules(`read:\n  - ${REF}\n`) + '# own\n',
  'Denied/access.md': rules(`read:\n  - Releasers\n  - deny ${REF}\n`),
  'Denied/page.md': '# denied\n',
  'Group/Private/access.md': rules('read:\n  - deny everyone\n'),
  'Group/Private/page.md': '# private\n',
  'NoBots/access.md': rules('read:\n  - everyone\n  - deny Agents\n'),
  'NoBots/page.md': '# people only\n',
  'OneBot/access.md': rules(`read:\n  - everyone\n  - deny Agents\n  - ${REF}\n`),
  'OneBot/page.md': '# one bot\n',
  'BotsOnly/access.md': rules('write:\n  - Agents\n'),
  'BotsOnly/page.md': '# bots only\n',
  // Three plugins (a folder with a manifest; the body of its access.md is its
  // roster): one names the bot's address, one a role that lists it, and one
  // the built-in `Agents`.
  'Plugins/Tools/plugin.json': '{"name":"tools"}',
  'Plugins/Tools/access.md': `---\nread:\n  - everyone\n---\nread:\n  - ${REF}\n`,
  'Plugins/Eng/plugin.json': '{"name":"eng"}',
  'Plugins/Eng/access.md': '---\nread:\n  - everyone\n---\nread:\n  - Engineer\n',
  'Plugins/Robots/plugin.json': '{"name":"robots"}',
  'Plugins/Robots/access.md': '---\nread:\n  - everyone\n---\nread:\n  - Agents\n',
  'ForRobots/access.md': rules('read:\n  - plugin/robots/read\n'),
  'ForRobots/page.md': '# for the robots plugin\n',
  'NoRobots/access.md': rules('read:\n  - everyone\n  - deny plugin/robots/read\n'),
  'NoRobots/page.md': '# not for the robots plugin\n',
  'ForTools/access.md': rules('read:\n  - plugin/tools/read\n'),
  'ForTools/page.md': '# for the tools plugin\n',
  'ForEng/access.md': rules('read:\n  - plugin/eng/read\n'),
  'ForEng/page.md': '# for the eng plugin\n',
};

describe('a bot in the access model', () => {
  let root: string;
  const workspaceId = 'ws-bots-1';
  let book: BotAddressBook;
  let access: AccessControlService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-bots-access-'));
    const workspaceDir = path.join(root, workspaceId);
    for (const [rel, contents] of Object.entries(TREE)) {
      const abs = path.join(workspaceDir, KB_DIR, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents);
    }
    const workspaceService = {
      getWorkspacePath: async () => workspaceDir,
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    book = botAddressBook();
    book.replace(['release-helper']);
    access = new AccessControlService(workspaceService, KB_DIR, realDisk(), [BOT], undefined, undefined, {}, undefined, undefined, undefined, undefined, book);
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('is granted by its address: a folder granting it read is readable to it, and not to a person with no grant', async () => {
    expect(await access.canRead(workspaceId, BOT, 'Granted/notes.md')).toBe(true);
    expect(await access.canRead(workspaceId, 'nobody@x.io', 'Granted/notes.md')).toBe(false);
    expect(await access.canRead(workspaceId, BOT, 'Own.md')).toBe(true);
  });

  it('is part of everyone: a folder readable by everyone is readable to it, as to a person', async () => {
    expect(await access.canRead(workspaceId, 'nobody@x.io', 'Public/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'Public/page.md')).toBe(true);
    expect(await access.canReadBatch(workspaceId, BOT, ['Public/page.md', 'Granted/notes.md'])).toEqual(
      new Map([
        ['Public/page.md', true],
        ['Granted/notes.md', true],
      ]),
    );
  });

  it('is shut out by a nearer deny everyone, though a folder above grants its group', async () => {
    expect(await access.canWrite(workspaceId, BOT, 'Group/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'Group/Private/page.md')).toBe(false);
    expect(await access.canWrite(workspaceId, BOT, 'Group/Private/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, 'nobody@x.io', 'Group/Private/page.md')).toBe(false);
  });

  it('is kept out by deny Agents where everyone else may read, unless the same file grants its address', async () => {
    expect(await access.canRead(workspaceId, 'nobody@x.io', 'NoBots/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'NoBots/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, BOT, 'OneBot/page.md')).toBe(true);
    // A folder that keeps the bots out is not one everyone may read.
    expect((await access.eligibleReaders(workspaceId, 'NoBots/page.md')).restricted).toBe(true);
    expect((await access.eligibleReaders(workspaceId, 'Public/page.md')).restricted).toBe(false);
  });

  it('is granted through Agents, which no person holds, a member of a group of that name included', async () => {
    expect(await access.canWrite(workspaceId, BOT, 'BotsOnly/page.md')).toBe(true);
    expect(await access.canWrite(workspaceId, 'nobody@x.io', 'BotsOnly/page.md')).toBe(false);
    expect(await access.canWrite(workspaceId, 'eve@x.io', 'BotsOnly/page.md')).toBe(false);
    expect((await access.eligibleWriters(workspaceId, 'BotsOnly/page.md')).roles).toContain('agents');
  });

  it('is granted through a group it is a member of', async () => {
    expect(await access.canWrite(workspaceId, BOT, 'Group/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'Group/page.md')).toBe(true);
  });

  it('holds no role, a role that folds its group in included', async () => {
    expect(await access.canRead(workspaceId, 'eng@x.io', 'Engineering/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'Engineering/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, BOT, 'ByLeads/page.md')).toBe(false);
  });

  it('is a member of a plugin whose rules name its address, and not of one it would join only through a role', async () => {
    expect(await access.canRead(workspaceId, BOT, 'ForTools/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, 'eng@x.io', 'ForTools/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, 'eng@x.io', 'ForEng/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'ForEng/page.md')).toBe(false);
  });

  it('is a member of a plugin whose rules name Agents, and a person is not', async () => {
    expect(await access.canRead(workspaceId, BOT, 'ForRobots/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, 'eng@x.io', 'ForRobots/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, 'eve@x.io', 'ForRobots/page.md')).toBe(false);
    // Denying that plugin keeps every bot out where people may read, so the
    // folder is not one everyone may read.
    expect(await access.canRead(workspaceId, 'nobody@x.io', 'NoRobots/page.md')).toBe(true);
    expect(await access.canRead(workspaceId, BOT, 'NoRobots/page.md')).toBe(false);
    expect((await access.eligibleReaders(workspaceId, 'NoRobots/page.md')).restricted).toBe(true);
  });

  it('is never an admin, though roles.yaml and the deployment owners list name it', async () => {
    expect(await access.holdsAdminRootWrite(workspaceId, BOT)).toBe(false);
    expect(await access.canWrite(workspaceId, BOT, 'Anything.md')).toBe(false);
    expect(await access.canWrite(workspaceId, 'admin@x.io', 'Anything.md')).toBe(true);
  });

  it('writes an access file where its grants let it, and roles.yaml never, as a person who is not an admin', async () => {
    expect(await access.canWrite(workspaceId, BOT, 'Group/access.md')).toBe(true);
    expect(await access.canWrite(workspaceId, BOT, 'Group/page.md')).toBe(true);
    expect(await access.canWrite(workspaceId, BOT, 'Engineering/access.md')).toBe(false);
    expect(await access.canWrite(workspaceId, BOT, 'roles.yaml')).toBe(false);
    expect(await access.canWrite(workspaceId, 'eng@x.io', 'roles.yaml')).toBe(false);
  });

  it('is never named by a bare name: that is the role or group of that name', async () => {
    expect(await access.canRead(workspaceId, BOT, 'BareName/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, 'eve@x.io', 'BareName/page.md')).toBe(true);
  });

  it('is denied by its address, over a grant to its group', async () => {
    expect(await access.canRead(workspaceId, BOT, 'Denied/page.md')).toBe(false);
  });

  it('is granted only at agent.hexis: its id at another domain is somebody else', async () => {
    expect(await access.canRead(workspaceId, BOT, 'Old/page.md')).toBe(false);
    expect(await access.canRead(workspaceId, BOT, 'Granted/notes.md')).toBe(true);
    expect(access.isBot('release-helper@old.example')).toBe(false);
  });

  it('says whether an address is a bot\'s', () => {
    expect(access.isBot('Release-Helper@Agent.Hexis')).toBe(true);
    expect(access.isBot('eng@x.io')).toBe(false);
  });
});

import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH, withLinkedSkillIds, type AuthUser } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { FixtureAccessControlService as AccessControlService } from '../../../__tests__/real-access.js';
import type { IAccessMutation } from '../../access/access-mutation.service.js';
import { SkillService } from '../../skills/skills.service.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { PluginLinkIndex } from '../plugin-links.js';
import { PluginLinksService, PluginLinkError } from '../plugin-links.service.js';
import { withRecordedChanges, type RecordedChanges } from '../../../__tests__/recorded-changes.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { withSpaces, withWorkingCopyReads } from '../../../__tests__/released-places.js';

/**
 * Linking end to end over a real tree: the real resolver decides who may
 * link and who may read afterwards, the real catalog resolves roots, and the
 * workspace is a stand-in that records the changes made to the nodes (what the queue would commit).
 */

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

const manager: AuthUser = { id: 'u-mia', email: 'mia@x.io', name: 'Mia' } as AuthUser;
const editor: AuthUser = { id: 'u-eve', email: 'eve@x.io', name: 'Eve' } as AuthUser;
const member: AuthUser = { id: 'u-sam', email: 'sam@x.io', name: 'Sam' } as AuthUser;

const ROLES_YAML = `roles:
  Admin:
    - admin@x.io
`;

describe('PluginLinksService', () => {
  let root: string;
  let repo: string;
  /** The changes the features made to the nodes, each the one commit the queue makes of it. */
  let recorded: RecordedChanges;
  /** The paths changed, one per change, in order. */
  const commits = () => recorded.changes.flatMap((change) => change.items.map((item) => item.path));
  /** Set to make a grant on every path containing it fail. */
  let failGrantsUnder: string | null;
  let access: AccessControlService;
  let skills: SkillService;
  let index: PluginLinkIndex;
  let svc: PluginLinksService;

  const write = async (rel: string, text: string) => {
    const abs = path.join(repo, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  };
  const read = (rel: string) => fs.readFile(path.join(repo, rel), 'utf-8');

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-links-'));
    repo = path.join(root, wsId, KB_DIR);
    failGrantsUnder = null;
    const standIn = withWorkingCopyReads(
      {
        getOrCreateForBranch: async () => ({ id: wsId }),
        getWorkspacePath: async (id: string) => path.join(root, id),
        readFile: async (id: string, rel: string) => fs.readFile(path.join(root, id, rel), 'utf-8'),
        writeFile: async (id: string, rel: string, text: string) => {
          const abs = path.join(root, id, rel);
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await fs.writeFile(abs, text);
        },
        ensureRemotesFetched: async () => undefined,
      },
      KB_DIR,
    );
    const made = withRecordedChanges(standIn, root);
    recorded = made.recorded;
    const workspaceService = made.workspace as unknown as WorkspaceService;

    await write('roles.yaml', ROLES_YAML);
    await write('access.md', '---\nwrite:\n  - Admin\n---\n');
    // GTM: Mia manages, Sam is a member.
    await write(
      'Plugins/GTM/access.md',
      '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\nowner:\n  - Mia <mia@x.io>\n',
    );
    await write('Plugins/GTM/plugin.json', '{\n  "name": "gtm",\n  "version": "1.0.0"\n}\n');
    // A shared scope Eve edits, holding two skills.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n');
    await write('Skills/Eng/deploy/SKILL.md', '---\ndescription: Ship it.\n---\n');
    await write('Skills/Eng/rollback/SKILL.md', '---\ndescription: Undo it.\n---\n');

    const disk = new NodeFs();
    access = new AccessControlService(workspaceService, KB_DIR, disk);
    const kb = testKbContext({ kbDirName: KB_DIR });
    skills = withSpaces(new SkillService(workspaceService, access, kb, disk), kb);
    index = withSpaces(new PluginLinkIndex(workspaceService, skills, access, kb, new KbPluginSource(disk, kb)), kb);
    // The real write side, with a switch that makes a grant below one folder fail.
    const mutation = access.mutation();
    const grants: IAccessMutation = {
      grant: async (ws, kind, target, ...rest) => {
        if (failGrantsUnder !== null && target.includes(failGrantsUnder)) throw new Error('the database said no');
        return mutation.grant(ws, kind, target, ...rest);
      },
      revoke: (...args) => mutation.revoke(...args),
    };
    svc = withSpaces(new PluginLinksService(workspaceService, access, grants, skills, index, kb), kb);
  });

  /** The rules on the folder at a path, each as `<verb> <who>`, sorted. A plugin's group is `plugin/<id>/<verb>`. */
  const rulesAt = async (rel: string): Promise<string[]> =>
    (await access.fixture.live.snapshot()).rules
      .filter((rule) => rule.node.path === rel)
      .map((rule) => {
        const who = rule.principal.email ?? (rule.principal.kind === 'plugin' ? `plugin/${rule.principal.name}` : rule.principal.name);
        return `${rule.deny ? 'deny ' : ''}${rule.verb} ${who}`;
      })
      .sort();
  const pluginRulesAt = async (rel: string): Promise<string[]> => (await rulesAt(rel)).filter((rule) => rule.includes(' plugin/'));
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it('links a skill: the manifest entry, committed, and read and write for the plugin groups on the skill', async () => {
    // Mia manages GTM but cannot edit Skills/Eng — Eve grants her write first.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);

    const result = await svc.link(manager, 'gtm', 'Skills/Eng/deploy');
    expect(result).toEqual({ root: 'Skills/Eng/deploy', skills: ['Skills/Eng/deploy'] });

    const manifest = JSON.parse(await read('Plugins/GTM/plugin.json'));
    expect(manifest.version).toBe('1.0.0'); // untouched
    // The manifest names the skill by its id, not its folder.
    expect(manifest.extensions['software.bevel.hexis'].skills).toEqual(['deploy']);
    expect(await rulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
    // The rules are rows: the manifest is the one file that changes.
    expect(commits()).toEqual([`${KB_DIR}/Plugins/GTM/plugin.json`]);
    // As the person who linked it: the queue commits it as them.
    expect(recorded.changes.map((change) => change.author)).toEqual([manager.email]);

    // The point of it all: Sam, a GTM member, can now read the skill; Mia can edit it.
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
    expect(await access.canWrite(wsId, manager.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
    // And the index reports the membership as linked and granted.
    expect(await index.pluginsOf('Skills/Eng/deploy')).toEqual([{ name: 'gtm', linked: true, granted: true }]);
    expect(await index.pluginsOf('Skills/Eng/rollback')).toEqual([]);
  });

  it('a plugin whose folder is not its own slug links, re-links and unlinks through ONE spelling', async () => {
    // The folder "Sales Team" is only where the plugin lives; its manifest
    // name "sales-team" is the plugin. Every grant, comparison and revocation
    // goes through that one key, so a second link adds nothing and an unlink
    // finds what it wrote.
    await write(
      'Plugins/Sales Team/access.md',
      '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\nowner:\n  - Mia <mia@x.io>\n',
    );
    await write('Plugins/Sales Team/plugin.json', '{"name":"sales-team"}');
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);

    await svc.link(manager, 'sales-team', 'Skills/Eng/deploy');
    await svc.link(manager, 'sales-team', 'Skills/Eng/deploy');
    expect(await rulesAt('Skills/Eng/deploy')).toEqual(['read plugin/sales-team/read', 'write plugin/sales-team/write']);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);

    await svc.unlink(manager, 'sales-team', 'Skills/Eng/deploy');
    expect(await rulesAt('Skills/Eng/deploy')).toEqual([]);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(false);
  });

  it('two plugins linking one root at once both land their grants — the root is locked, not only the plugin', async () => {
    await write(
      'Plugins/Ops/access.md',
      '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\nowner:\n  - Mia <mia@x.io>\n',
    );
    await write('Plugins/Ops/plugin.json', '{"name":"ops"}');
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);

    await Promise.all([svc.link(manager, 'gtm', 'Skills/Eng/deploy'), svc.link(manager, 'ops', 'Skills/Eng/deploy')]);
    expect(await pluginRulesAt('Skills/Eng/deploy')).toEqual([
      'read plugin/gtm/read',
      'read plugin/ops/read',
      'write plugin/gtm/write',
      'write plugin/ops/write',
    ]);
  });

  it('refuses with needs-skill-write when the manager cannot edit the skill\'s rules', async () => {
    await expect(svc.link(manager, 'gtm', 'Skills/Eng/deploy')).rejects.toMatchObject({
      status: 409,
      payload: { kind: 'needs-skill-write' },
    });
    expect(commits()).toEqual([]);
    expect(await fs.readFile(path.join(repo, 'Plugins/GTM/plugin.json'), 'utf-8')).not.toContain('skills');
  });

  it('refuses a folder of skills: only a skill folder is linked', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await expect(svc.link(manager, 'gtm', 'Skills/Eng')).rejects.toMatchObject({ status: 422, payload: { kind: 'no-skills' } });
    expect(commits()).toEqual([]);
    expect(await pluginRulesAt('Skills/Eng')).toEqual([]);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/rollback/SKILL.md')).toBe(false);
  });

  it('is fail-closed on the plugin side: a non-manager, or an unknown plugin, gets the same 404', async () => {
    await expect(svc.link(member, 'gtm', 'Skills/Eng/deploy')).rejects.toMatchObject({ status: 404 });
    await expect(svc.link(manager, 'Ghost', 'Skills/Eng/deploy')).rejects.toMatchObject({ status: 404 });
    await expect(svc.link(manager, 'personal-abc', 'Skills/Eng/deploy')).rejects.toMatchObject({ status: 404 });
  });

  it('rejects a root that holds no released skill, and a path that could escape the repo', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await expect(svc.link(manager, 'gtm', 'Skills/Nowhere')).rejects.toMatchObject({
      status: 422,
      payload: { kind: 'no-skills' },
    });
    await expect(svc.link(manager, 'gtm', '../etc')).rejects.toMatchObject({ status: 422, payload: { kind: 'bad-root' } });
  });

  it('links a root whose skills carry any frontmatter — a governance key is no longer a refusal', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    await write('Skills/Eng/old-deploy/SKILL.md', '---\ndescription: Gone.\nmetadata:\n  lifecycle: retired\n---\n');
    access.invalidate(wsId);
    skills.invalidate();

    const result = await svc.link(manager, 'gtm', 'Skills/Eng/old-deploy');
    expect(result.skills).toEqual(['Skills/Eng/old-deploy']);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/old-deploy/SKILL.md')).toBe(true);
  });

  it('unlink removes the entry and revokes the tokens when the actor may edit the skill', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await svc.link(manager, 'gtm', 'Skills/Eng/deploy');
    recorded.changes.length = 0;

    expect(await svc.unlink(manager, 'gtm', 'Skills/Eng/deploy')).toEqual({ root: 'Skills/Eng/deploy', revoked: true });
    expect(JSON.parse(await read('Plugins/GTM/plugin.json')).extensions).toBeUndefined();
    expect(await rulesAt('Skills/Eng/deploy')).toEqual([]);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(false);
    expect(commits()).toEqual([`${KB_DIR}/Plugins/GTM/plugin.json`]);
  });

  it('a manifest from before 1.0 names folders, not ids: its skills stay linked, and unlink takes the folder entry out', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    // A folder of skills, as a 0.46 manifest linked it.
    await write(
      'Plugins/GTM/plugin.json',
      '{\n  "name": "gtm",\n  "extensions": { "software.bevel.hexis": { "skills": ["Skills/Eng"] } }\n}\n',
    );
    access.invalidate(wsId);
    index.invalidate();

    expect(await index.pluginsOf('Skills/Eng/deploy')).toMatchObject([{ name: 'gtm', linked: true, granted: false }]);
    expect(await index.pluginsOf('Skills/Eng/rollback')).toMatchObject([{ name: 'gtm', linked: true }]);

    // A repair grants on the folder the entry names, which is where the index looks.
    await svc.repair(manager, 'gtm', 'Skills/Eng/deploy');
    expect(await pluginRulesAt('Skills/Eng')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
    expect(await index.pluginsOf('Skills/Eng/deploy')).toMatchObject([{ name: 'gtm', linked: true, granted: true }]);

    // The entry goes, and the grant on its folder with it.
    expect(await svc.unlink(manager, 'gtm', 'Skills/Eng/deploy')).toEqual({ root: 'Skills/Eng/deploy', revoked: true });
    expect(JSON.parse(await read('Plugins/GTM/plugin.json')).extensions).toBeUndefined();
    expect(await pluginRulesAt('Skills/Eng')).toEqual([]);
    expect(await index.pluginsOf('Skills/Eng/rollback')).toEqual([]);
  });

  it('unlink takes the grants away before the manifest: when the manifest cannot be committed the link is still listed, with no grant', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    await svc.link(manager, 'gtm', 'Skills/Eng/deploy');
    recorded.failUnder = 'Plugins/GTM';
    await expect(svc.unlink(manager, 'gtm', 'Skills/Eng/deploy')).rejects.toThrow('the change was refused');
    // The half-state that shows: never a grant left behind a link nobody lists.
    expect(await rulesAt('Skills/Eng/deploy')).toEqual([]);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(false);
  });

  it('unlink leaves the grant in place when the actor may not edit the skill — and says so', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await svc.link(manager, 'gtm', 'Skills/Eng/deploy');
    // Eve takes Mia's write on the scope away, and the skill's own rules are
    // down to the read group: the link's write group, which would still let
    // GTM's managers edit, is gone. The fixture states that as files, read again.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n');
    await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - plugin/gtm/read\n');
    access.invalidate(wsId);

    expect(await svc.unlink(manager, 'gtm', 'Skills/Eng/deploy')).toEqual({ root: 'Skills/Eng/deploy', revoked: false });
    expect(await rulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read']);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
    await expect(svc.unlink(manager, 'gtm', 'Skills/Eng/deploy')).rejects.toMatchObject({ status: 404, payload: { kind: 'not-linked' } });
  });

  it('a hand-removed grant shows as not granted, and repair puts it back', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await svc.link(manager, 'gtm', 'Skills/Eng/deploy');

    await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - Sam <sam@x.io>\n');
    access.invalidate(wsId);
    index.invalidate();
    expect(await index.pluginsOf('Skills/Eng/deploy')).toEqual([{ name: 'gtm', linked: true, granted: false }]);

    await svc.repair(manager, 'gtm', 'Skills/Eng/deploy');
    expect(await index.pluginsOf('Skills/Eng/deploy')).toEqual([{ name: 'gtm', linked: true, granted: true }]);
    // Repair is a skill-editor's action, not a plugin-manager's: with both the
    // scope grant and the link's write token gone, Mia may not touch the rules.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n');
    await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - Sam <sam@x.io>\n');
    access.invalidate(wsId);
    await expect(svc.repair(manager, 'gtm', 'Skills/Eng/deploy')).rejects.toBeInstanceOf(PluginLinkError);
    // Eve, who edits the scope, can.
    await svc.repair(editor, 'gtm', 'Skills/Eng/deploy');
    expect(await pluginRulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
  });

  it('a plugin nested below the root links like any other — position means nothing', async () => {
    await write('Plugins/teams/Deep/plugin.json', '{\n  "name": "deep"\n}\n');
    await write('Plugins/teams/Deep/access.md', '---\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\n');
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    index.invalidate();

    await svc.link(manager, 'deep', 'Skills/Eng/rollback');
    expect(JSON.parse(await read('Plugins/teams/Deep/plugin.json')).extensions['software.bevel.hexis'].skills).toEqual(['rollback']);
    expect(await rulesAt('Skills/Eng/rollback')).toEqual(['read plugin/deep/read', 'write plugin/deep/write']);
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/rollback/SKILL.md')).toBe(true);
    expect(await index.pluginsOf('Skills/Eng/rollback')).toEqual([{ name: 'deep', linked: true, granted: true }]);
  });

  it('a link through a parent folder names that root, and repair and unlink take it', async () => {
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    await svc.link(manager, 'gtm', 'Skills/Eng');
    expect(await index.pluginsOf('Skills/Eng/deploy')).toEqual([
      { name: 'gtm', linked: true, granted: true, root: 'Skills/Eng' },
    ]);

    // A hand edit takes the grant away. The skill page sends the root it was given.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    access.invalidate(wsId);
    index.invalidate();
    const [m] = await index.pluginsOf('Skills/Eng/deploy');
    expect(m).toEqual({ name: 'gtm', linked: true, granted: false, root: 'Skills/Eng' });
    // The service still matches a declared root exactly: the skill's own path is not one.
    await expect(svc.repair(manager, 'gtm', 'Skills/Eng/deploy')).rejects.toMatchObject({
      status: 404,
      payload: { kind: 'not-linked' },
    });
    expect(await svc.repair(manager, 'gtm', m!.root!)).toMatchObject({ root: 'Skills/Eng', written: true });
    index.invalidate();
    expect(await index.pluginsOf('Skills/Eng/rollback')).toEqual([
      { name: 'gtm', linked: true, granted: true, root: 'Skills/Eng' },
    ]);

    expect(await svc.unlink(manager, 'gtm', m!.root!)).toMatchObject({ root: 'Skills/Eng' });
    index.invalidate();
    expect(await index.pluginsOf('Skills/Eng/deploy')).toEqual([]);
  });

  it('a skill inside a plugin folder is inline membership, never a link', async () => {
    await write('Plugins/GTM/skills/outreach/SKILL.md', '---\ndescription: Reach out.\n---\n');
    skills.invalidate();
    index.invalidate();
    expect(await index.pluginsOf('Plugins/GTM/skills/outreach')).toEqual([{ name: 'gtm', linked: false, granted: true }]);
  });

  /**
   * A link written into the manifest WITHOUT its grants — the hand edit this
   * whole surface exists for. `link()` writes both lines; every test below is
   * about what the index and the repair say when they are absent.
   */
  const linkByHand = async (...skillFolders: string[]) => {
    // A manifest names a linked skill by its id: the catalogue name, here the folder's own name.
    const ids = skillFolders.map((folder) => folder.split('/').pop()!);
    await write(
      'Plugins/GTM/plugin.json',
      `${JSON.stringify(withLinkedSkillIds({ name: 'gtm', version: '1.0.0' }, ids), null, 2)}\n`,
    );
    access.invalidate(wsId);
    skills.invalidate();
    index.invalidate();
  };

  /** Whether the index calls the link to one skill healthy. */
  const grantedOf = async (skillPath: string) =>
    (await index.pluginsOf(skillPath)).find((m) => m.name === 'gtm')?.granted;

  describe('granted — the two lines at the root, and nothing else', () => {
    it('a PUBLIC root is not granted: the grant is the link, not the readability', async () => {
      // The demo-core shape: the repository root says `read: everyone`, so
      // GTM's members can read the skill and the link still names nothing.
      await write('access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
      await linkByHand('Skills/Eng/deploy');

      expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });

    it('a plugin grant INHERITED from a folder above the root does not count', async () => {
      await write(
        'Skills/Eng/access.md',
        '---\n---\nread:\n  - plugin/gtm/read\nwrite:\n  - Eve <eve@x.io>\n  - plugin/gtm/write\n',
      );
      await linkByHand('Skills/Eng/deploy');

      // The members CAN read it — and the root the manifest names still says
      // nothing about GTM, so the link is one edit of Skills/Eng away from
      // silently sharing nothing.
      expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });

    it('both lines on the skill\'s own folder are granted', async () => {
      await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - plugin/gtm/read\nwrite:\n  - plugin/gtm/write\n');
      await linkByHand('Skills/Eng/deploy');

      expect(await grantedOf('Skills/Eng/deploy')).toBe(true);
    });

    it('a deny AT the root beside the lines is not granted — the deny is the operator\'s', async () => {
      // What a repair leaves behind when someone has denied the plugin: the
      // grant is spliced in, the deny stays, and the link stays broken.
      await write(
        'Skills/Eng/deploy/access.md',
        '---\n---\nread:\n  - plugin/gtm/read\n  - deny plugin/gtm/read\nwrite:\n  - plugin/gtm/write\n',
      );
      await linkByHand('Skills/Eng/deploy');

      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });
  });

  describe('repairAll — what opening the plugin page runs', () => {
    it('does not call a link denied at its root repaired: nothing to write, and the banner keeps it', async () => {
      // The lines are there; a `deny` beside them is what breaks the link.
      // The repair has nothing to write, and a root it did not write is not
      // one it fixed — reporting it repaired would hide it from the one
      // person who could act, and reload the page for nothing.
      await write(
        'Skills/Eng/deploy/access.md',
        '---\n---\nread:\n  - plugin/gtm/read\n  - deny plugin/gtm/read\nwrite:\n  - Mia <mia@x.io>\n  - plugin/gtm/write\n',
      );
      await linkByHand('Skills/Eng/deploy');
      recorded.changes.length = 0;

      const report = await svc.repairAll(manager, 'gtm');
      expect(report.repaired).toEqual([]);
      expect(report.skipped).toMatchObject([
        { root: 'Skills/Eng/deploy', reason: 'denied', skills: [{ path: 'Skills/Eng/deploy', name: 'deploy' }] },
      ]);
      // Eve edits Skills/Eng (the fixture's own rule) and Mia the root itself:
      // both can remove the deny, so both are named.
      expect(report.skipped[0].editors.users.map((u) => u.email).sort()).toEqual(['eve@x.io', 'mia@x.io']);
      expect(commits()).toEqual([]);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });

    it('repairs every link the writer may write, silently, and says nothing about them', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
      await linkByHand('Skills/Eng/deploy', 'Skills/Eng/rollback');
      recorded.changes.length = 0;

      expect(await svc.repairAll(manager, 'gtm')).toEqual({
        repaired: ['Skills/Eng/deploy', 'Skills/Eng/rollback'],
        skipped: [],
      });
      // A repair writes rules, and no file.
      expect(commits()).toEqual([]);
      // The record of changes is the trace a silent repair leaves: who, where, what.
      const trace = (await access.fixture.live.changes({ limit: 4 })).map((c) => `${c.actorUserId} ${c.action} ${c.verb} ${c.nodeLabel}`);
      expect(trace.sort()).toEqual([
        'u-mia grant read Fixture/Skills/Eng/deploy',
        'u-mia grant read Fixture/Skills/Eng/rollback',
        'u-mia grant write Fixture/Skills/Eng/deploy',
        'u-mia grant write Fixture/Skills/Eng/rollback',
      ]);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(true);
      expect(await grantedOf('Skills/Eng/rollback')).toBe(true);
    });

    it('writes exactly what the manual repair writes', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
      await linkByHand('Skills/Eng/deploy', 'Skills/Eng/rollback');

      await svc.repair(manager, 'gtm', 'Skills/Eng/deploy');
      await svc.repairAll(manager, 'gtm');
      expect(await rulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
      expect(await rulesAt('Skills/Eng/rollback')).toEqual(await rulesAt('Skills/Eng/deploy'));
    });

    it('leaves a link the writer may not repair alone, and names who can', async () => {
      // Skills/Eng is Eve's. Mia manages GTM and nothing else.
      await linkByHand('Skills/Eng/deploy');
      recorded.changes.length = 0;

      const report = await svc.repairAll(manager, 'gtm');
      expect(report.repaired).toEqual([]);
      expect(report.skipped).toEqual([
        {
          root: 'Skills/Eng/deploy',
          reason: 'needs-skill-write',
          skills: [{ path: 'Skills/Eng/deploy', name: 'deploy' }],
          // Admin holds the write floor on any access.md, so an admin can
          // always repair a link; the eligible lists carry no display names,
          // so Eve is named by the address a reader can write to.
          editors: { roles: ['Admin'], users: [{ name: 'eve@x.io', email: 'eve@x.io' }] },
        },
      ]);
      expect(commits()).toEqual([]);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });

    it('is refused for someone who may not write the plugin — the same 404 as an unknown one', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Sam <sam@x.io>\n');
      await linkByHand('Skills/Eng/deploy');

      await expect(svc.repairAll(member, 'gtm')).rejects.toMatchObject({ status: 404 });
      await expect(svc.repairAll(manager, 'Ghost')).rejects.toMatchObject({ status: 404 });
      // Sam may write the skill; being unable to write GTM is what stopped it.
      expect(commits()).toEqual([]);
      expect(await grantedOf('Skills/Eng/deploy')).toBe(false);
    });

    it('writes nothing the second time: a root that already carries both lines is left alone', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
      await linkByHand('Skills/Eng/deploy');
      await svc.repairAll(manager, 'gtm');
      recorded.changes.length = 0;

      expect(await svc.repairAll(manager, 'gtm')).toEqual({ repaired: [], skipped: [] });
      expect(commits()).toEqual([]);
      expect(await rulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
    });

    it('a repair that fails leaves the others repaired, and stays in the report', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Eve <eve@x.io>\n  - Mia <mia@x.io>\n');
      await linkByHand('Skills/Eng/deploy', 'Skills/Eng/rollback');
      failGrantsUnder = 'Skills/Eng/rollback';
      recorded.changes.length = 0;

      const report = await svc.repairAll(manager, 'gtm');
      expect(report.repaired).toEqual(['Skills/Eng/deploy']);
      expect(report.skipped).toMatchObject([{ root: 'Skills/Eng/rollback', reason: 'failed' }]);
      // Eve and Mia both edit the scope, so both are named as able to repair it.
      expect(report.skipped[0].editors.users.map((u) => u.email).sort()).toEqual([
        'eve@x.io',
        'mia@x.io',
      ]);
      expect(await pluginRulesAt('Skills/Eng/deploy')).toEqual(['read plugin/gtm/read', 'write plugin/gtm/write']);
      expect(await pluginRulesAt('Skills/Eng/rollback')).toEqual([]);
    });

    it('has nothing to do for a plugin whose links are all healthy', async () => {
      await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
      await svc.link(manager, 'gtm', 'Skills/Eng/deploy');
      recorded.changes.length = 0;

      expect(await svc.repairAll(manager, 'gtm')).toEqual({ repaired: [], skipped: [] });
      expect(commits()).toEqual([]);
    });
  });
});

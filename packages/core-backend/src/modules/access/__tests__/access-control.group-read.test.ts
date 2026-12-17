import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { AccessControlService } from '../access-control.service.js';

/**
 * `canReadAsGroupBatch`: what being in a group confers, asked of the GROUP
 * rather than of one of its members. Driven over a real on-disk tree through
 * the public resolver, like the plugin-principal tests, because the answer
 * has to agree with what a member holds for the group's sake — and with
 * nothing they hold for their own.
 */

const KB_DIR = 'knowledge-base';

function stubWorkspaceService(workspaceId: string, workspaceDir: string): WorkspaceService {
  return {
    getWorkspacePath: async (id: string) => {
      if (id !== workspaceId) throw new Error(`unexpected workspace ${id}`);
      return workspaceDir;
    },
    ensureRemotesFetched: async () => undefined,
  } as unknown as WorkspaceService;
}

const ROLES_YAML = `roles:
  Admin:
    - admin@x.io
  Engineer:
    - eng@x.io
  Leads:
    - group:Sales Team
`;

const GROUPS_YAML = `groups:
  Sales Team:
    - sam@x.io
    - sue@x.io
  Design:
    - dee@x.io
`;

const rules = (body: string) => `---\n${body}---\n`;

describe('canReadAsGroupBatch', () => {
  let root: string;
  const workspaceId = 'ws-group-read-1';

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-group-read-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function makeService(files: Record<string, string>) {
    const workspaceDir = path.join(root, workspaceId);
    const repo = path.join(workspaceDir, KB_DIR);
    for (const [rel, contents] of Object.entries(files)) {
      const abs = path.join(repo, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents);
    }
    return new AccessControlService(stubWorkspaceService(workspaceId, workspaceDir), KB_DIR, new NodeFs());
  }

  const TREE = {
    'roles.yaml': ROLES_YAML,
    'groups.yaml': GROUPS_YAML,
    'access.md': rules('write:\n  - Admin\n'),
    // A plugin that admits the group by name.
    'Plugins/GTM/plugin.json': '{"name":"gtm"}',
    'Plugins/GTM/access.md': rules('read:\n  - everyone\n') + 'read:\n  - Sales Team\nwrite:\n  - Engineer\n',
    // A plugin that admits the group only through a ROLE that lists it.
    'Plugins/Ops/plugin.json': '{"name":"ops"}',
    'Plugins/Ops/access.md': rules('read:\n  - everyone\n') + 'read:\n  - Leads\n',
    // A plugin that admits someone else entirely.
    'Plugins/Studio/plugin.json': '{"name":"studio"}',
    'Plugins/Studio/access.md': rules('read:\n  - everyone\n') + 'read:\n  - Design\n',
    // A shared skill the GTM plugin's members reach through the plugin principal.
    'Skills/Sales/access.md': rules('read:\n  - plugin/gtm/read\n'),
    'Skills/Sales/deal/SKILL.md': '# Deal\n',
    // A shared skill that names the group directly.
    'Skills/Direct/access.md': rules('read:\n  - Sales Team\n'),
    'Skills/Direct/pitch/SKILL.md': '# Pitch\n',
    // One that names a MEMBER, not the group: theirs, not the team's.
    'Skills/Personal/access.md': rules('read:\n  - Sam <sam@x.io>\n'),
    'Skills/Personal/notes/SKILL.md': '# Notes\n',
    // Public, so every team can read it.
    'Skills/Open/access.md': rules('read:\n  - everyone\n'),
    'Skills/Open/hello/SKILL.md': '# Hello\n',
    // Granted above, denied closer in: the closer rule wins for a group too.
    'Skills/Direct/secret/access.md': rules('read:\n  - deny Sales Team\n'),
    'Skills/Direct/secret/SKILL.md': '# Secret\n',
  };

  const PATHS = [
    'Plugins/GTM',
    'Plugins/Ops',
    'Plugins/Studio',
    'Skills/Sales/deal/SKILL.md',
    'Skills/Direct/pitch/SKILL.md',
    'Skills/Personal/notes/SKILL.md',
    'Skills/Open/hello/SKILL.md',
    'Skills/Direct/secret/SKILL.md',
  ];

  it('answers for the group: its own grants, the roles that list it, the plugins that admit it, and the public', async () => {
    const svc = await makeService(TREE);
    const verdict = await svc.canReadAsGroupBatch(workspaceId, 'Sales Team', PATHS);
    expect(verdict && Object.fromEntries(verdict)).toEqual({
      'Plugins/GTM': true, // admitted by name
      'Plugins/Ops': true, // admitted through the Leads role
      'Plugins/Studio': false, // someone else's
      'Skills/Sales/deal/SKILL.md': true, // through plugin/gtm/read
      'Skills/Direct/pitch/SKILL.md': true, // named directly
      'Skills/Personal/notes/SKILL.md': false, // a member's own grant is not the team's
      'Skills/Open/hello/SKILL.md': true, // everyone
      'Skills/Direct/secret/SKILL.md': false, // a closer deny wins
    });
  });

  it('agrees with what a member holds for the group alone', async () => {
    // Sue is in the team and nothing else: her verdicts ARE the team's.
    const svc = await makeService(TREE);
    const team = await svc.canReadAsGroupBatch(workspaceId, 'Sales Team', PATHS);
    const sue = await svc.canReadBatch(workspaceId, 'sue@x.io', PATHS);
    expect(team).toEqual(sue);
    // Sam holds one thing more, for himself — the difference is exactly that.
    const sam = await svc.canReadBatch(workspaceId, 'sam@x.io', PATHS);
    expect(sam.get('Skills/Personal/notes/SKILL.md')).toBe(true);
    expect(team?.get('Skills/Personal/notes/SKILL.md')).toBe(false);
  });

  it('takes the display name as spelled, in any case', async () => {
    const svc = await makeService(TREE);
    const verdict = await svc.canReadAsGroupBatch(workspaceId, 'sales team', ['Plugins/GTM']);
    expect(verdict?.get('Plugins/GTM')).toBe(true);
  });

  it('is null for a name that is not a group — a role of that name included', async () => {
    const svc = await makeService(TREE);
    expect(await svc.canReadAsGroupBatch(workspaceId, 'Nobody', ['Plugins/GTM'])).toBeNull();
    expect(await svc.canReadAsGroupBatch(workspaceId, 'Engineer', ['Plugins/GTM'])).toBeNull();
  });

  it('holds only the grants spelled for it: a group named like a role takes the bare token, never the role/ one', async () => {
    const svc = await makeService({
      ...TREE,
      'groups.yaml': `groups:\n  Admin:\n    - boss@x.io\n`,
      // The root's write grant pins the ROLE; the group that shares its name
      // gets nothing from it, and there is no admin rescue for a group.
      'access.md': rules('write:\n  - role/Admin\n'),
    });
    const verdict = await svc.canReadAsGroupBatch(workspaceId, 'Admin', ['Plugins/Studio', 'Plugins/GTM']);
    expect(verdict?.get('Plugins/Studio')).toBe(false);
    expect(verdict?.get('Plugins/GTM')).toBe(false);
  });

  /**
   * `readersByGroup` is the teams page's one pass over every group: it must
   * answer exactly what the per-group calls it replaces answered.
   */
  describe('readersByGroup', () => {
    // More probes than one chunk, so the pass yields between chunks.
    const MANY = [...PATHS, ...Array.from({ length: 100 }, (_, i) => `Skills/Open/extra-${i}/SKILL.md`)];
    const GROUPS = ['Sales Team', 'Design', 'Empty', 'Gone'];

    it('equals the per-group calls: nested grants, a denial, an empty group, and a missing one', async () => {
      const svc = await makeService({
        ...TREE,
        'groups.yaml': `${GROUPS_YAML}  Empty: []\n`,
      });
      const { everyone, byGroup } = await svc.readersByGroup(workspaceId, GROUPS, MANY);
      expect(everyone).toEqual(await svc.canReadAsEveryoneBatch(workspaceId, MANY));
      for (const group of GROUPS) {
        const single = await svc.canReadAsGroupBatch(workspaceId, group, MANY);
        expect(byGroup.get(group) ?? null).toEqual(single);
      }
      expect([...byGroup.keys()]).toEqual(['Sales Team', 'Design', 'Empty']);
      // The fixture's interesting verdicts survive the one pass.
      expect(byGroup.get('Sales Team')?.get('Plugins/Ops')).toBe(true);
      expect(byGroup.get('Sales Team')?.get('Skills/Direct/secret/SKILL.md')).toBe(false);
      expect(byGroup.get('Empty')?.get('Skills/Open/hello/SKILL.md')).toBe(true);
    });

    it('gives the event loop back between chunks', async () => {
      const svc = await makeService(TREE);
      await svc.readersByGroup(workspaceId, GROUPS, MANY); // warm the rules and own-entries
      // Warm, the pass needs no I/O: without a yield it would finish on
      // microtasks alone, before any queued callback. 4 principals x 108
      // probes is more than one chunk, so the callback runs first.
      const order: string[] = [];
      setImmediate(() => order.push('other request'));
      await svc.readersByGroup(workspaceId, GROUPS, MANY).then(() => order.push('teams'));
      expect(order).toEqual(['other request', 'teams']);
    });
  });
});

describe('groupsOfUser', () => {
  let root: string;
  const workspaceId = 'ws-groups-of-user-1';

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-groups-of-user-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function makeService() {
    const workspaceDir = path.join(root, workspaceId);
    const repo = path.join(workspaceDir, KB_DIR);
    await fs.mkdir(repo, { recursive: true });
    // `lee@x.io` holds Leads, the role that lists `group:Sales Team`, without
    // being in the group: the role reaches the group, not the other way round.
    await fs.writeFile(path.join(repo, 'roles.yaml'), ROLES_YAML.replace('    - group:Sales Team\n', '    - group:Sales Team\n    - lee@x.io\n'));
    await fs.writeFile(
      path.join(repo, 'groups.yaml'),
      `groups:\n  Sales Team:\n    - sam@x.io\n    - sue@x.io\n  Design:\n    - dee@x.io\n    - sue@x.io\n`,
    );
    await fs.writeFile(path.join(repo, 'access.md'), rules('write:\n  - Admin\n'));
    return new AccessControlService(stubWorkspaceService(workspaceId, workspaceDir), KB_DIR, new NodeFs());
  }

  it('names the groups a person is in, as groups.yaml spells them', async () => {
    const svc = await makeService();
    expect(await svc.groupsOfUser(workspaceId, 'sam@x.io')).toEqual(['Sales Team']);
    expect((await svc.groupsOfUser(workspaceId, 'sue@x.io')).sort()).toEqual(['Design', 'Sales Team']);
  });

  it('matches the email in any case', async () => {
    const svc = await makeService();
    expect(await svc.groupsOfUser(workspaceId, 'Sam@X.io')).toEqual(['Sales Team']);
  });

  it('is empty for someone in no group, however many roles they hold', async () => {
    const svc = await makeService();
    expect(await svc.groupsOfUser(workspaceId, 'eng@x.io')).toEqual([]);
    expect(await svc.groupsOfUser(workspaceId, 'admin@x.io')).toEqual([]);
  });

  it('does not count holding a role that names a group as being in it', async () => {
    const svc = await makeService();
    expect(await svc.groupsOfUser(workspaceId, 'lee@x.io')).toEqual([]);
  });

  describe('visibleGroups: the one answer the Groups tab, the share dialog and a grant use', () => {
    // The active source's groups, in the order a caller happens to hold them.
    const listed = ['Sales Team', 'Design'];

    it('is every group, as given, for an admin', async () => {
      const svc = await makeService();
      expect(await svc.visibleGroups(workspaceId, 'admin@x.io', listed)).toEqual(listed);
    });

    it('is only the groups a person is in, in the order given, for anyone else', async () => {
      const svc = await makeService();
      expect(await svc.visibleGroups(workspaceId, 'sue@x.io', listed)).toEqual(['Sales Team', 'Design']);
      expect(await svc.visibleGroups(workspaceId, 'sam@x.io', listed)).toEqual(['Sales Team']);
      expect(await svc.visibleGroups(workspaceId, 'dee@x.io', listed)).toEqual(['Design']);
    });

    it('is empty for someone in no group, a role that names a group included', async () => {
      const svc = await makeService();
      expect(await svc.visibleGroups(workspaceId, 'eng@x.io', listed)).toEqual([]);
      expect(await svc.visibleGroups(workspaceId, 'lee@x.io', listed)).toEqual([]);
      expect(await svc.visibleGroups(workspaceId, 'admin@x.io', [])).toEqual([]);
    });
  });
});

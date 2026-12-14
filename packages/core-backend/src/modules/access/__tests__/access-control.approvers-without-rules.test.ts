import { describe, it, expect, beforeEach } from 'vitest';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { repositoryKeyOfWorkspaceId, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { SpaceView } from '../../spaces/index.js';
import type { AccessControlService } from '../access-control.service.js';
import { importAccessRules } from '../access-import.js';

/**
 * Who approves a change to a file that no rule names. The merge gate asks
 * who may write each changed path, and a path with nobody to ask needs no
 * approval. So a path in no space, and a path of a space whose rules have
 * not been brought in yet, must name the Admins: the people who may write
 * there.
 */

const WS = workspaceIdForBranch('main');
const DRAFT = workspaceIdForBranch('ana/draft');
const ADMIN = 'admin@acme.test';
const OWNER = 'owner@acme.test';
const ANA = 'ana@acme.test';
const BOT = 'helper@agent.hexis';

const spaceOf = (id: string, folder: string): SpaceView =>
  ({ id, app: 'knowledge', name: id, kind: 'space', repositoryKey: repositoryKeyOfWorkspaceId(WS), folder, formerNames: [] }) as SpaceView;
/** A space with rules, and one whose first import has not run: it has no rows at all. */
const SPACES = [spaceOf('knowledge', 'Knowledge'), spaceOf('fresh', 'Fresh')];

describe('the approvers of a path that no rule names', () => {
  let access: AccessControlService;

  beforeEach(async () => {
    const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN, BOT], Editor: [ANA] } });
    const made = accessOverMemory(rolesGroups, { spaces: SPACES, deploymentOwners: [OWNER], bots: { isBot: (email) => email === BOT, domain: () => 'agent.hexis' } });
    access = made.access;
    made.rules.addSpace('knowledge', 'Knowledge');
    made.rules.addSpace('fresh', 'Fresh');
    made.rules.putNode('knowledge', 'Page.md', 'file');
    made.rules.putNode('fresh', 'Page.md', 'file');
    await importAccessRules(made.rules, await rolesGroups.current(), {
      spaceId: 'knowledge',
      files: [{ path: 'access.md', text: '---\n---\nread:\n  - everyone\nwrite:\n  - Editor\n' }],
    });
  });

  for (const [what, path] of [
    ['a file in no space', 'README.md'],
    ['a folder above the spaces', ''],
    ['a file of a space whose rules have not been brought in', 'Fresh/Page.md'],
  ] as const) {
    it(`${what} is the Admins' to approve, on the main branch and on a draft`, async () => {
      for (const workspace of [WS, DRAFT]) {
        const writers = (await access.eligibleWritersForPaths(workspace, [path])).get(path)!;
        expect(writers.roles).toEqual(['Admin']);
        // Everyone who is an admin, the deployment's own admin included. A bot never is.
        expect([...writers.emails].sort()).toEqual([ADMIN, OWNER]);
        for (const admin of [ADMIN, OWNER]) expect(writers.excludedEmails?.has(admin) ?? false).toBe(false);
      }
      // The same people the write verdict lets in, and nobody else.
      expect(await access.canWrite(WS, ADMIN, path)).toBe(true);
      expect(await access.canWrite(WS, OWNER, path)).toBe(true);
      expect(await access.canWrite(WS, ANA, path)).toBe(false);
      expect(await access.canWrite(WS, BOT, path)).toBe(false);
    });
  }

  it('names the Admins as the owners of a path in no space too', async () => {
    const owners = (await access.eligibleOwnersForPaths(WS, ['README.md'])).get('README.md')!;
    expect(owners.roles).toEqual(['Admin']);
    expect([...owners.emails].sort()).toEqual([ADMIN, OWNER]);
  });

  it('leaves a path with rules to the people its rules name', async () => {
    const writers = (await access.eligibleWritersForPaths(WS, ['Knowledge/Page.md'])).get('Knowledge/Page.md')!;
    expect(writers.roles.sort()).toEqual(['Admin', 'Editor']);
    expect([...writers.emails].sort()).toEqual([ADMIN, ANA, OWNER]);
  });

  it('answers every path of one question, whatever place each is in', async () => {
    const paths = ['README.md', 'Fresh/Page.md', 'Knowledge/Page.md'];
    const answered = await access.eligibleWritersForPaths(WS, paths);
    expect([...answered.keys()]).toEqual(paths);
    for (const path of paths) expect(answered.get(path)!.emails.size, path).toBeGreaterThan(0);
  });
});

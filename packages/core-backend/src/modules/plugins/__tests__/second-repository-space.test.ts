import { withRecordedChanges } from '../../../__tests__/recorded-changes.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH, type AuthUser } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk, realPluginSource } from '../../../__tests__/real-disk.js';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { realSkillService } from '../../../__tests__/real-skills.js';
import { realToolManualService } from '../../../__tests__/tool-manuals.js';
import { firstRepositorySpaces, releasedPlacesOf, secondRepositorySpace, withSpaces, withWorkingCopyReads } from '../../../__tests__/released-places.js';
import { PluginLinkIndex } from '../plugin-links.js';
import { PluginProvisionService } from '../plugin-provision.service.js';
import { MarketplaceCompilerService } from '../compile/marketplace-compiler.service.js';

/**
 * A Skills & Tools space kept in a second repository, named unlike its
 * folder: "Vendor Tools" is the folder `Kit` of the repository `second`.
 * Its skills, tools and plugins are listed and read, compiled, and made and
 * removed there, each path judged in the repository that holds it.
 *
 * The first repository holds a decoy at `Kit/` too: a reader that looked in
 * the wrong repository would find it, and a verdict asked there would differ.
 */

const KB = 'knowledge-base';
const FIRST = workspaceIdForBranch(DEFAULT_BRANCH);
const SAM = 'sam@x.io';
const USER: AuthUser = { id: 'u-sam', email: SAM, name: 'Sam' } as AuthUser;

let root: string;

const write = async (wsId: string, rel: string, text: string) => {
  const abs = path.join(root, wsId, KB, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
};
const exists = (wsId: string, rel: string) => fs.stat(path.join(root, wsId, KB, rel)).then(() => true, () => false);

/** One folder per workspace id, so each repository's files stay apart. */
function workspace(): WorkspaceService {
  return withWorkingCopyReads(
    {
      getOrCreateForBranch: async (branch: string) => ({ id: workspaceIdForBranch(branch) }),
      getWorkspacePath: async (id: string) => path.join(root, id),
      readFile: async (id: string, rel: string) => fs.readFile(path.join(root, id, rel), 'utf-8'),
      writeFile: async (id: string, rel: string, text: string, opts?: { failIfExists?: boolean }) => {
        const abs = path.join(root, id, rel);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, text, { flag: opts?.failIfExists ? 'wx' : 'w' }).catch((err: NodeJS.ErrnoException) => {
          throw err.code === 'EEXIST' ? Object.assign(new Error(`"${rel}" already exists.`), { status: 409 }) : err;
        });
      },
    },
    KB,
  ) as unknown as WorkspaceService;
}

/**
 * Read verdicts per repository: a path is readable unless it is denied in
 * the workspace asked. Every question is recorded with the workspace it was
 * asked in.
 */
function accessDenying(denied: ReadonlyArray<readonly [string, string]>) {
  const asked: Array<[string, string]> = [];
  const may = (ws: string, p: string) => {
    asked.push([ws, p]);
    return !denied.some(([dws, dp]) => dws === ws && (p === dp || p.startsWith(`${dp}/`)));
  };
  const access = {
    canRead: async (ws: string, _email: string, p: string) => may(ws, p),
    canReadBatch: async (ws: string, _email: string, paths: string[]) => new Map(paths.map((p) => [p, may(ws, p)])),
  } as unknown as IAccessControl;
  return { access, asked };
}

describe('a Skills & Tools space in a second repository', () => {
  let second: string;
  let kb: ReturnType<typeof testKbContext>;
  let spaces: ReturnType<typeof firstRepositorySpaces>;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-second-repo-'));
    kb = testKbContext({ kbDirName: KB });
    const vendor = secondRepositorySpace(kb, { name: 'Vendor Tools', folder: 'Kit' });
    spaces = [...firstRepositorySpaces(), vendor];
    second = workspaceIdForBranch(kb.defaultBranchOfRepository('second'));

    // The first repository: a shared skill, a plugin with an inline skill, a tool.
    await write(FIRST, 'Skills/Sales/pitch/SKILL.md', '---\ndescription: Pitch.\n---\n');
    await write(FIRST, 'Plugins/GTM/plugin.json', JSON.stringify({ name: 'gtm', displayName: 'GTM' }));
    await write(FIRST, 'Plugins/GTM/skills/outreach/SKILL.md', '---\ndescription: Reach out.\n---\n');
    await write(FIRST, 'Plugins/weather.tool', JSON.stringify({ name: 'weather', type: 'http', url: 'https://w.example/openapi.json' }));
    // The decoy: the first repository's own Kit folder is in no space.
    await write(FIRST, 'Kit/close/SKILL.md', '---\ndescription: Decoy.\n---\n');
    // The second repository: a plugin with an inline skill, a shared skill, a tool.
    await write(second, 'Kit/Billing/plugin.json', JSON.stringify({ name: 'billing', displayName: 'Billing' }));
    await write(second, 'Kit/Billing/skills/invoice/SKILL.md', '---\ndescription: Invoice.\n---\nSend it.\n');
    await write(second, 'Kit/close/SKILL.md', '---\ndescription: Close the books.\n---\n');
    await write(second, 'Kit/stripe.tool', JSON.stringify({ name: 'stripe', type: 'http', url: 'https://s.example/openapi.json' }));
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it('lists and reads its skills and tools by catalogue path, each judged in the repository that holds it', async () => {
    // Sam may not read close in the second repository; the first repository's decoy says nothing about it.
    const { access, asked } = accessDenying([[second, 'Kit/close']]);
    const ws = workspace();
    const skills = realSkillService(ws, access, kb, realDisk(), spaces);
    const listed = (await skills.listSkills(SAM)).map((s) => s.path).sort();
    expect(listed).toEqual(['Plugins/GTM/skills/outreach', 'Skills/Sales/pitch', 'Vendor Tools/Billing/skills/invoice']);
    expect((await skills.listSkills()).map((s) => s.path)).toContain('Vendor Tools/close');
    expect(asked).toContainEqual([second, 'Kit/close/SKILL.md']);
    expect(asked.some(([w, p]) => w === FIRST && p.startsWith('Kit/'))).toBe(false);

    const invoice = await skills.getSkill(SAM, 'invoice');
    expect(invoice.ok && invoice.kind === 'skill' && [invoice.skill.path, invoice.skill.body.trim()]).toEqual([
      'Vendor Tools/Billing/skills/invoice',
      'Send it.',
    ]);
    expect(await skills.getSkill(SAM, 'close')).toMatchObject({ ok: false });

    const tools = realToolManualService({ workspaceService: ws, accessControl: access, kb, spaces });
    expect((await tools.listAccessible(SAM)).map((t) => t.path).sort()).toEqual(['Plugins/weather.tool', 'Vendor Tools/stripe.tool']);
  });

  it('compiles a plugin and a skill from each repository, filtered by read access judged in each', async () => {
    const { access } = accessDenying([[second, 'Kit/close']]);
    const ws = workspace();
    const places = releasedPlacesOf(kb, spaces);
    const source = realPluginSource(realDisk(), kb);
    const skills = realSkillService(ws, access, kb, realDisk(), spaces);
    const links = withSpaces(new PluginLinkIndex(ws, skills, access, kb, source), kb, spaces);
    const compiler = new MarketplaceCompilerService(ws, access, skills, links, kb, { name: 'acme', owner: 'Acme' }, source, realDisk(), async () => null);
    compiler.setSpaces(places);

    const tree = await compiler.compileFor({ userEmail: SAM });
    expect(tree.plugins).toEqual(expect.arrayContaining(['gtm', 'billing']));
    const paths = [...tree.files.keys()];
    expect(paths).toContain('plugins/gtm/skills/outreach/SKILL.md');
    expect(paths).toContain('plugins/billing/skills/invoice/SKILL.md');
    expect(paths).toContain('skills/pitch/SKILL.md');
    expect(tree.files.get('plugins/billing/skills/invoice/SKILL.md')?.toString('utf-8')).toContain('Send it.');
    // Denied where it lives: neither the second repository's skill nor the decoy ships.
    expect(paths.some((p) => p.includes('close'))).toBe(false);

    // Denied in the first repository only: the second repository's skill still ships.
    const firstDenied = accessDenying([[FIRST, 'Kit/close']]);
    const skills2 = realSkillService(ws, firstDenied.access, kb, realDisk(), spaces);
    const links2 = withSpaces(new PluginLinkIndex(ws, skills2, firstDenied.access, kb, source), kb, spaces);
    const compiler2 = new MarketplaceCompilerService(ws, firstDenied.access, skills2, links2, kb, { name: 'acme', owner: 'Acme' }, source, realDisk(), async () => null);
    compiler2.setSpaces(places);
    const tree2 = await compiler2.compileFor({ userEmail: SAM });
    expect(tree2.files.get('skills/close/SKILL.md')?.toString('utf-8')).toContain('Close the books.');
  });

  it("names the source by every repository's head: one repository's commit, or a digest that moves when either does", async () => {
    const heads = new Map<string, string>([
      [DEFAULT_BRANCH, 'a'.repeat(40)],
      [kb.defaultBranchOfRepository('second'), 'b'.repeat(40)],
    ]);
    const ws = workspace();
    const { access } = accessDenying([]);
    const skills = realSkillService(ws, access, kb, realDisk(), spaces);
    const source = realPluginSource(realDisk(), kb);
    const compilerOver = (over: typeof spaces) => {
      const c = new MarketplaceCompilerService(ws, access, skills, new PluginLinkIndex(ws, skills, access, kb, source), kb, { name: 'acme', owner: 'Acme' }, source, realDisk(), async (branch) => heads.get(branch) ?? null);
      c.setSpaces(releasedPlacesOf(kb, over));
      return c;
    };

    expect(await compilerOver(firstRepositorySpaces()).sourceCommit()).toBe('a'.repeat(40));
    const both = compilerOver(spaces);
    const before = await both.sourceCommit();
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    heads.set(kb.defaultBranchOfRepository('second'), 'c'.repeat(40));
    const afterSecond = await both.sourceCommit();
    expect(afterSecond).not.toBe(before);
    heads.set(DEFAULT_BRANCH, 'd'.repeat(40));
    expect(await both.sourceCommit()).not.toBe(afterSecond);
    // A head that cannot be told is refused, never stamped with a placeholder.
    heads.delete(DEFAULT_BRANCH);
    await expect(both.sourceCommit()).rejects.toThrow();
  });

  describe('plugins made and removed there', () => {
    async function provision() {
      const { access, rules } = accessOverMemory(await rolesGroupsOf({ roles: { Admin: ['admin@x.io'] } }), { spaces });
      for (const space of spaces) rules.addSpace(space.id, space.name);
      const { workspace: changed, recorded } = withRecordedChanges(workspace(), root);
      const svc = new PluginProvisionService(
        changed,
        access,
        rules,
        () => spaces,
        releasedPlacesOf(kb, spaces),
        kb,
        undefined,
        realPluginSource(realDisk(), kb),
        realDisk(),
      );
      return { svc, recorded };
    }

    it('makes a plugin in the space, in its own repository, and deletes it there', async () => {
      const { svc, recorded } = await provision();
      const made = await svc.createPlugin(USER, 'Ledger', 'Vendor Tools');
      expect(made).toMatchObject({ folder: 'Vendor Tools/Ledger', name: 'ledger', created: true });
      expect(JSON.parse(await fs.readFile(path.join(root, second, KB, 'Kit/Ledger/plugin.json'), 'utf-8'))).toMatchObject({ name: 'ledger' });
      expect(await exists(FIRST, 'Kit/Ledger/plugin.json')).toBe(false);
      // One change in the second repository's workspace, as the person.
      expect(recorded.changes).toEqual([{ author: USER.email, message: null, items: [{ op: 'write', path: `${KB}/Kit/Ledger/plugin.json` }] }]);

      await svc.deletePlugin(USER, 'Vendor Tools/Billing');
      expect(await exists(second, 'Kit/Billing/plugin.json')).toBe(false);
      expect(recorded.changes.at(-1)).toEqual({ author: USER.email, message: null, items: [{ op: 'delete', path: `${KB}/Kit/Billing` }] });
    });

    it('refuses a plugin id taken in another space, in either direction', async () => {
      const { svc } = await provision();
      // billing is taken in Vendor Tools (second repository); gtm in Plugins (first).
      await expect(svc.createPlugin(USER, 'Billing', 'Plugins')).rejects.toMatchObject({ status: 409 });
      await expect(svc.createPlugin(USER, 'GTM', 'Vendor Tools')).rejects.toMatchObject({ status: 409 });
      expect(await exists(FIRST, 'Plugins/Billing/plugin.json')).toBe(false);
      expect(await exists(second, 'Kit/GTM/plugin.json')).toBe(false);
    });
  });
});

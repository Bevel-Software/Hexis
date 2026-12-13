import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_BRANCH, HEXIS_EXTENSION_NS, HEXIS_LINKED_SKILLS_KEY } from '@bevel-software/platform-shared';
import { PluginIndexService } from '../plugins.service.js';
import type { PluginLinkIndex } from '../plugin-links.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/workspace.service.js';
import type { IAccessControl } from '../../access/access-control.interface.js';
import type { ISkillService, SkillSummary } from '../../skills/skills.contract.js';
import type { IToolManualService, ToolManualSummary } from '../../tool-manuals/tool-manuals.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { withSpaces, withWorkingCopyReads } from '../../../__tests__/released-places.js';

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);
const kbContext = testKbContext({ kbDirName: KB_DIR });

const OLGA = { name: 'Olga Ivanova', email: 'olga@bevel.software' };

function skills(...paths: string[]): SkillSummary[] {
  return paths.map((path) => ({ name: path.split('/').pop()!, description: '', path }));
}

function tools(...paths: string[]): ToolManualSummary[] {
  return paths.map((path) => {
    const name = path.split('/').pop()!.replace(/\.tool$/, '');
    return { slug: name, name, path, type: 'inline' as const };
  });
}

describe('PluginIndexService', () => {
  let root: string;

  const workspaceService = {
    getOrCreateForBranch: async () => ({ id: wsId }),
    getWorkspacePath: async (id: string) => join(root, id),
  } as unknown as WorkspaceService;

  const principals: IAccessControl = {
    eligibleOwners: async () => ({ roles: [], users: [OLGA] }),
    eligibleWriters: async () => ({ roles: ['Admin'], users: [] }),
    eligibleReaders: async () => ({ restricted: true, roles: ['GTM Team'], users: [] }),
    ownFolderRules: async () => ({ isPrivate: false, ownerEmails: [], readerEmails: [] }),
  } as unknown as IAccessControl;

  const skillService = (list: SkillSummary[] = []): ISkillService =>
    ({ listSkills: async () => list }) as unknown as ISkillService;

  const toolService = (list: ToolManualSummary[] = []): IToolManualService =>
    ({ listAllSummaries: async () => list }) as unknown as IToolManualService;

  /**
   * A link index that resolves no memberships — enough to put the service in
   * the mode every real host runs in (counts follow links), without a tree to
   * discover. Omit it to get the degraded, inline-only host.
   */
  const emptyLinks = () =>
    ({ membership: async () => ({ bySkill: new Map(), byPlugin: new Map() }) }) as unknown as PluginLinkIndex;

  /** A link index that resolves each named plugin's linked skill ids to these folders. */
  const linksResolving = (rootsByPlugin: Record<string, string[]>) =>
    ({
      membership: async () => ({
        bySkill: new Map(),
        byPlugin: new Map(Object.entries(rootsByPlugin).map(([name, roots]) => [name, { name, roots }])),
      }),
    }) as unknown as PluginLinkIndex;

  const svc = (opts: {
    access?: IAccessControl;
    skills?: SkillSummary[];
    tools?: ToolManualSummary[];
    workspace?: WorkspaceService;
    /** Absent: the host that composes no link index — inline-only counts. */
    links?: PluginLinkIndex;
  } = {}) =>
    withSpaces(
      new PluginIndexService(
        withWorkingCopyReads(opts.workspace ?? workspaceService, KB_DIR),
        opts.access ?? principals,
        skillService(opts.skills),
        toolService(opts.tools),
        kbContext,
        new KbPluginSource(new NodeFs(), kbContext),
        Date.now,
        opts.links,
      ),
      kbContext,
    );

  const kb = () => join(root, wsId, KB_DIR);

  /** A plugin: a folder carrying the manifest discovery reads. */
  const pluginDir = async (
    folder: string,
    linkedRoots: string[] = [],
    names?: { name: string; displayName: string },
  ) => {
    await mkdir(join(kb(), 'Plugins', folder), { recursive: true });
    // Both names, as every manifest carries them: the identity the folder
    // folds to, and the spelling people see. The folder itself is not an
    // input to either — creation writes both, and the boot backfill gave
    // them to the manifests written before the field was mandatory. Pass
    // `names` for a folder spelled like neither, which is what makes a
    // reader that consulted it fail.
    const manifest: Record<string, unknown> = names
      ? { ...names }
      : { name: folder.toLowerCase(), displayName: folder };
    // The roots a manifest links, where `linkedSkillRoots` reads them.
    if (linkedRoots.length > 0) {
      manifest.extensions = { [HEXIS_EXTENSION_NS]: { [HEXIS_LINKED_SKILLS_KEY]: linkedRoots } };
    }
    await writeFile(join(kb(), 'Plugins', folder, 'plugin.json'), JSON.stringify(manifest));
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'plugin-index-'));
    await mkdir(kb(), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test('enumerates the Plugins/ folders that carry a manifest, sorted by name', async () => {
    await pluginDir('GTM');
    await pluginDir('Engineering');
    // A folder spelled like NEITHER of its names: both answers can only have
    // come from the file, so a reader that fell back to the folder would say
    // 'mktg' here, or call it 'Mktg'.
    await pluginDir('Mktg', [], { name: 'marketing', displayName: 'Marketing Platform' });

    const catalog = await svc().catalog();
    // The manifest's `name` is the identity and its `displayName` what people
    // see — both read from the file, neither from the folder.
    expect(catalog.map((g) => g.name)).toEqual(['engineering', 'gtm', 'marketing']);
    expect(catalog[1]).toMatchObject({ displayName: 'GTM', folders: ['Plugins/GTM'] });
    expect(catalog[2]).toMatchObject({ displayName: 'Marketing Platform', folders: ['Plugins/Mktg'] });
  });

  test('a folder without a manifest is not a plugin, whatever else it holds', async () => {
    // The residue a deleted plugin leaves behind: git cannot record an empty
    // directory, so the folder outlives its files on live checkouts. A
    // folder with content, or with an old rules file, and no manifest is
    // just as much a non-plugin.
    await mkdir(join(kb(), 'Plugins', 'Ghost'), { recursive: true });
    await mkdir(join(kb(), 'Plugins', 'Residue'), { recursive: true });
    await writeFile(join(kb(), 'Plugins', 'Residue', 'notes.md'), 'leftover');
    await writeFile(join(kb(), 'Plugins', 'Residue', 'access.md'), '---\n---\nread:\n  - everyone\n');
    await pluginDir('Real');

    const catalog = await svc().catalog();
    expect(catalog.map((g) => g.name)).toEqual(['real']);
  });

  test('the retired Skills/ and Tools/ roots are NOT plugin roots', async () => {
    await mkdir(join(kb(), 'Skills', 'GTM'), { recursive: true });
    await mkdir(join(kb(), 'Tools', 'GTM'), { recursive: true });
    await pluginDir('Engineering');

    const catalog = await svc().catalog();
    expect(catalog.map((g) => g.name)).toEqual(['engineering']);
  });

  test('ignores loose files and dot-dirs under the plugin root', async () => {
    // The dot filter wins even over a folder that carries a manifest.
    await mkdir(join(kb(), 'Plugins', '.hidden'), { recursive: true });
    await writeFile(join(kb(), 'Plugins', '.hidden', 'plugin.json'), '{"name":"hidden"}');
    await pluginDir('GTM');
    await writeFile(join(kb(), 'Plugins', 'slack.tool'), '{}');

    const catalog = await svc().catalog();
    expect(catalog.map((g) => g.name)).toEqual(['gtm']);
  });

  test('counts skills and tools from the global catalogs by pluginOfPath', async () => {
    await pluginDir('GTM');
    await pluginDir('Product');

    const catalog = await svc({
      skills: skills('Plugins/GTM/outreach', 'Plugins/GTM/newsletter', 'Plugins/Product/roadmap'),
      // `Plugins/slack.tool` is ungrouped (two segments) — it counts nowhere.
      tools: tools('Plugins/GTM/heyreach.tool', 'Plugins/slack.tool'),
    }).catalog();

    const gtm = catalog.find((g) => g.name === 'gtm')!;
    expect(gtm.skillCount).toBe(2);
    expect(gtm.toolCount).toBe(1);
    const product = catalog.find((g) => g.name === 'product')!;
    expect(product.skillCount).toBe(1);
    expect(product.toolCount).toBe(0);
  });

  /**
   * A plugin's manifest points at roots elsewhere, and the catalog has to say
   * so: the page uses them to tell a card that LIVES in the plugin from one it
   * only reaches. A skill under such a root carries its own membership record;
   * a `.tool` manual beside it carries none, so the root is the only witness —
   * which is why the tools it brings in are counted here too.
   */
  test("serves a plugin's linked roots, and counts the tools that reach it through them", async () => {
    await pluginDir('GTM', ['testing', 'observability']);
    await pluginDir('Product');

    const catalog = await svc({
      links: linksResolving({ gtm: ['Skills/Testing', 'Plugins/Shared/observability'] }),
      tools: tools(
        'Plugins/GTM/heyreach.tool',
        'Plugins/Shared/observability/grafana.tool',
        // A sibling folder sharing a prefix is NOT under the root.
        'Plugins/Shared/observability-archive/old.tool',
      ),
    }).catalog();

    const gtm = catalog.find((g) => g.name === 'gtm')!;
    expect(gtm.linkedRoots).toEqual(['Skills/Testing', 'Plugins/Shared/observability']);
    // Its own, plus the one under the linked root; never the archive's.
    expect(gtm.toolCount).toBe(2);
    // Product links nothing and holds nothing.
    const product = catalog.find((g) => g.name === 'product')!;
    expect(product.linkedRoots).toEqual([]);
    expect(product.toolCount).toBe(0);
  });

  test('counts a tool ONCE for a plugin whose linked root sits inside its own folder', async () => {
    await pluginDir('GTM', ['tools']);

    const catalog = await svc({ links: linksResolving({ gtm: ['Plugins/GTM/tools'] }), tools: tools('Plugins/GTM/tools/grafana.tool') }).catalog();
    expect(catalog.find((g) => g.name === 'gtm')!.toolCount).toBe(1);
  });

  /**
   * A host that composes no link index counts what each plugin's FOLDER holds
   * — for skills (see `countThroughLinks`) and, for the same reason, for
   * tools. Counting a plugin's linked tools there while its linked skills went
   * uncounted would describe a plugin that exists on no screen.
   */
  test('counts tools inline-only when the host has no link index', async () => {
    await pluginDir('GTM', ['test-shared-linking', 'observability']);

    const catalog = await svc({
      skills: skills('Plugins/GTM/outreach', 'Skills/Testing/test-shared-linking'),
      tools: tools('Plugins/GTM/heyreach.tool', 'Plugins/Shared/observability/grafana.tool'),
    }).catalog();

    // A manifest names skills by id, and only the link index resolves an id
    // to a folder: without it no root is served, and only what the folder holds is counted.
    const gtm = catalog.find((g) => g.name === 'gtm')!;
    expect(gtm.linkedRoots).toEqual([]);
    expect(gtm).toMatchObject({ skillCount: 1, toolCount: 1 });
  });

  test("counts the linked skills a plugin's members cannot read, from the unfiltered link index", async () => {
    await pluginDir('GTM');
    await pluginDir('Product');
    // The link index's view: GTM links two shared skills, one of which lost
    // its grant; Product's inline skill is granted by definition.
    const membership = vi.fn(async () => ({
      bySkill: new Map([
        ['Skills/Eng/deploy', [{ name: 'gtm', linked: true, granted: false }]],
        ['Skills/Eng/rollback', [{ name: 'gtm', linked: true, granted: true }]],
        ['Plugins/Product/roadmap', [{ name: 'product', linked: false, granted: true }]],
      ]),
      byPlugin: new Map(),
    }));
    const links = { membership } as unknown as PluginLinkIndex;
    const catalog = await withSpaces(
      new PluginIndexService(
        withWorkingCopyReads(workspaceService, KB_DIR),
        principals,
        skillService(skills('Skills/Eng/deploy', 'Skills/Eng/rollback', 'Plugins/Product/roadmap')),
        toolService(),
        kbContext,
        new KbPluginSource(new NodeFs(), kbContext),
        Date.now,
        links,
      ),
      kbContext,
    ).catalog();

    expect(catalog.find((g) => g.name === 'gtm')).toMatchObject({ skillCount: 2, brokenLinks: 1 });
    expect(catalog.find((g) => g.name === 'product')).toMatchObject({ skillCount: 1, brokenLinks: 0 });
    // Without a link index there are no links to be broken.
    expect((await svc().catalog()).every((g) => g.brokenLinks === 0)).toBe(true);
  });

  // Fault: since a9fb2045a the catalogue reads the link index twice per build (roots, then counts); an incomplete read is built twice.
  test.fails('reads the link index once per catalogue build', async () => {
    await pluginDir('GTM');
    const membership = vi.fn(async () => ({ bySkill: new Map(), byPlugin: new Map() }));
    await svc({ links: { membership } as unknown as PluginLinkIndex }).catalog();
    // Its cache has no single-flight, so every read of a cold index builds the tree.
    expect(membership).toHaveBeenCalledTimes(1);
  });

  test('marks a plugin private when the rules on its folder deny everyone and name only people', async () => {
    const rules = (folder: string, body: string) => writeFile(join(kb(), 'Plugins', folder, 'access.md'), `---\n---\n${body}`);
    await writeFile(join(kb(), 'roles.yaml'), 'roles:\n  Admin:\n    - admin@x.io\n  Sales Team:\n    - sal@x.io\n');
    await pluginDir('GTM');
    await rules('GTM', 'read:\n  - everyone\n');
    await pluginDir('Mine');
    await rules('Mine', 'read:\n  - deny everyone\n  - Ali Vega <ali@x.io>\nowner:\n  - Ali Vega <ali@x.io>\n');
    // A role beside the denial is a roster, not a private list.
    await pluginDir('Team');
    await rules('Team', 'read:\n  - deny everyone\n  - Sales Team\n');
    // Rules that never mention everyone make no statement.
    await pluginDir('Quiet');
    await rules('Quiet', 'read:\n  - Ali Vega <ali@x.io>\n');

    // The real rules, read from those files.
    const catalog = await svc({ access: new FixtureAccessControlService(workspaceService, KB_DIR) }).catalog();
    expect(Object.fromEntries(catalog.map((g) => [g.name, g.isPrivate]))).toEqual({
      gtm: false,
      mine: true,
      team: false,
      quiet: false,
    });
  });

  test("carries what discovery left out of a plugin, in that plugin's entry, without the folder prefix", async () => {
    await pluginDir('GTM');
    await mkdir(join(kb(), 'Plugins', 'Ado'), { recursive: true });
    await writeFile(
      join(kb(), 'Plugins', 'Ado', 'plugin.bundle.json'),
      JSON.stringify({ name: 'ado', mcpProfile: 'global', sourceSkillRoots: ['../escape'] }),
    );
    const catalog = await svc().catalog();
    const ado = catalog.find((g) => g.name === 'ado')!;
    expect(ado.warnings).toEqual([
      'sourceSkillRoots entry "../escape" is not a folder path — ignored',
      'mcpProfile "global" named but no registry could be read',
    ]);
    // Nothing of that is GTM's.
    expect(catalog.find((g) => g.name === 'gtm')!.warnings).toEqual([]);
  });

  test('resolves principals on the plugin folder', async () => {
    await pluginDir('GTM');

    const seen: string[] = [];
    const access = {
      eligibleOwners: async (_w: string, p: string) => {
        seen.push(p);
        return { roles: [], users: [OLGA] };
      },
      eligibleWriters: async () => ({ roles: [], users: [] }),
      eligibleReaders: async () => ({ restricted: false, roles: [], users: [] }),
      ownFolderRules: async () => ({ isPrivate: false, ownerEmails: [], readerEmails: [] }),
    } as unknown as IAccessControl;

    const catalog = await svc({ access }).catalog();
    expect(catalog[0].folders).toEqual(['Plugins/GTM']);
    expect(seen).toEqual(['Plugins/GTM']);
    expect(catalog[0].owners.users).toEqual([OLGA]);
    expect(catalog[0].readers).toEqual({ restricted: false, roles: [], users: [] });
  });

  test('a missing Plugins/ root yields an empty list, not an error', async () => {
    await expect(svc().catalog()).resolves.toEqual([]);
  });

  test('degrades to [] when the workspace cannot be created', async () => {
    const broken = {
      getOrCreateForBranch: async () => {
        throw new Error('no clone');
      },
      getWorkspacePath: async () => root,
    } as unknown as WorkspaceService;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(svc({ workspace: broken }).catalog()).resolves.toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('a failed scan is served but NOT cached — the next call retries', async () => {
    await pluginDir('GTM');
    let fail = true;
    const flaky = {
      // Fails once, the way a default-branch clone mid-creation does, then
      // recovers. If the empty result were cached, GTM would stay hidden from
      // every user for the full TTL after the cause was gone.
      getOrCreateForBranch: async () => {
        if (fail) throw new Error('clone in progress');
        return { id: wsId };
      },
      getWorkspacePath: async (id: string) => join(root, id),
    } as unknown as WorkspaceService;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = svc({ workspace: flaky });

    await expect(service.catalog()).resolves.toEqual([]);

    fail = false;
    expect((await service.catalog()).map((g) => g.name)).toEqual(['gtm']);
    warn.mockRestore();
  });

  test('a genuinely empty KB IS cached — an empty result is a fact, not a failure', async () => {
    let scans = 0;
    const counting = {
      getOrCreateForBranch: async () => {
        scans += 1;
        return { id: wsId };
      },
      getWorkspacePath: async (id: string) => join(root, id),
    } as unknown as WorkspaceService;
    const service = svc({ workspace: counting });

    await expect(service.catalog()).resolves.toEqual([]);
    // One scan opens the branch once per Skills & Tools space.
    const oneScan = scans;
    expect(oneScan).toBeGreaterThan(0);
    await expect(service.catalog()).resolves.toEqual([]);
    expect(scans).toBe(oneScan);
  });

  test('caches for the TTL and rescans after invalidate()', async () => {
    await pluginDir('GTM');
    const service = svc();

    expect((await service.catalog()).map((g) => g.name)).toEqual(['gtm']);
    // A plugin added out of band is NOT seen while the cache holds…
    await pluginDir('Finance');
    expect((await service.catalog()).map((g) => g.name)).toEqual(['gtm']);
    // …and IS seen once the file-change subscriber drops it.
    service.invalidate();
    expect((await service.catalog()).map((g) => g.name)).toEqual(['finance', 'gtm']);
  });
});

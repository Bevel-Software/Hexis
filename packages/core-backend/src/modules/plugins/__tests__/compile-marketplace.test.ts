import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';

import type { WorkspaceService } from '../../workspace/index.js';
import { registerSkillsTools, type SkillService } from '../../skills/index.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { PluginLinkIndex } from '../plugin-links.js';
import { MarketplaceCompilerService } from '../compile/marketplace-compiler.service.js';
import { compileMarketplace } from '../compile/compile-marketplace.js';
import { folderDigest } from '../../../shared/marketplace-digest.js';
import { NodeGitRunner } from '../../version-control/index.js';
import express from 'express';
import { ToolRegistry } from '../../tool-registry/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { realAccessControl } from '../../../__tests__/real-access.js';
import { realSkillService } from '../../../__tests__/real-skills.js';

/**
 * Source in, distribution out — for one caller. The real resolver decides
 * what is readable, the real catalog and link index say what is where; the
 * assertions are on the produced tree.
 */

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

describe('compileMarketplace', () => {
  let root: string;
  let repo: string;
  let compiler: MarketplaceCompilerService;
  let catalog: SkillService;
  let source: KbPluginSource;
  let links: PluginLinkIndex;
  let access: ReturnType<typeof realAccessControl>;

  const write = async (rel: string, text: string) => {
    const abs = path.join(repo, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-compile-'));
    repo = path.join(root, wsId, KB_DIR);
    const workspaceService = {
      getOrCreateForBranch: async () => ({ id: wsId }),
      getWorkspacePath: async (id: string) => path.join(root, id),
      readFile: async (id: string, rel: string) => fs.readFile(path.join(root, id, rel), 'utf-8'),
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;

    await write('roles.yaml', 'roles:\n  Admin:\n    - admin@x.io\n');
    await write('access.md', '---\nwrite:\n  - Admin\n---\n');
    // GTM: Sam is a member. One inline skill, one MCP server with a vault header.
    await write(
      'Plugins/GTM/access.md',
      '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\n',
    );
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({
        name: 'gtm',
        // Both names, as every manifest this platform writes carries them —
        // and spelled differently from the folder `Plugins/GTM`, so a compiler
        // that fell back to the folder for either would fail here.
        displayName: 'Go To Market',
        version: '2.1.0',
        description: 'Go to market',
        extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy'] } },
      }),
    );
    await write('Plugins/GTM/skills/outreach/SKILL.md', '---\ndescription: Reach out.\n---\nBody\n');
    await write('Plugins/GTM/skills/outreach/scripts/run.py', 'print(1)\n');
    await write('Plugins/GTM/software.bevel.hexis/tools/web.tool', 'not shipped');
    await write(
      'Plugins/GTM/mcp.json',
      JSON.stringify({
        mcpServers: {
          notion: { type: 'streamable-http', url: 'https://mcp.notion.com', headers: { Authorization: 'Bearer ${NOTION_TOKEN}', 'X-Client': 'hexis' } },
          local: { type: 'stdio', command: 'npx', args: ['-y', 'x'] },
        },
      }),
    );
    // Shared skills: Eng/deploy linked into GTM and readable by its members;
    // Eng/secret readable by nobody but admins; Sales/pitch public.
    await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - plugin/GTM/read\n');
    await write('Skills/Eng/deploy/SKILL.md', '---\ndescription: Ship it.\n---\n');
    await write('Skills/Eng/deploy/references/notes.md', 'notes');
    await write('Skills/Eng/secret/SKILL.md', '---\ndescription: Hush.\n---\n');
    await write('Skills/Sales/access.md', '---\n---\nread:\n  - everyone\n');
    await write('Skills/Sales/pitch/SKILL.md', '---\ndescription: Pitch.\n---\n');

    const disk = realDisk();
    const kb = testKbContext({ kbDirName: KB_DIR });
    source = new KbPluginSource(disk, kb);
    access = realAccessControl(workspaceService, KB_DIR, disk);
    const skills = realSkillService(workspaceService, access, kb, disk);
    catalog = skills;
    links = new PluginLinkIndex(workspaceService, skills, access, kb, source);
    compiler = new MarketplaceCompilerService(
      workspaceService,
      access,
      skills,
      links,
      kb,
      {
        name: 'acme-hexis',
        owner: 'Acme',
        knowledgeBaseMcp: { name: 'hexis', url: 'https://kb.acme.com/api/mcp' },
      },
      source,
      disk,
      new NodeGitRunner(),
    );
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  const text = (tree: { files: Map<string, Buffer> }, rel: string) => tree.files.get(rel)?.toString('utf-8');
  const json = (tree: { files: Map<string, Buffer> }, rel: string) => JSON.parse(text(tree, rel) ?? 'null');

  it('compiles exactly what the caller may read, in the layouts the clients want', async () => {
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()].sort();

    // GTM: inline + linked skills copied in, tools and access files left out.
    expect(paths).toContain('plugins/gtm/skills/outreach/SKILL.md');
    expect(paths).toContain('plugins/gtm/skills/outreach/scripts/run.py');
    expect(paths).toContain('plugins/gtm/skills/deploy/SKILL.md');
    expect(paths).toContain('plugins/gtm/skills/deploy/references/notes.md');
    expect(paths.some((p) => p.includes('.tool') || p.endsWith('access.md'))).toBe(false);
    // The unreadable skill is nowhere — not in a plugin, not in the flat copy.
    expect(paths.some((p) => p.includes('secret'))).toBe(false);

    // Three manifests per plugin, with the source manifest's identity.
    expect(json(tree, 'plugins/gtm/plugin.json')).toMatchObject({ name: 'gtm', version: '2.1.0', description: 'Go to market' });
    expect(json(tree, 'plugins/gtm/.claude-plugin/plugin.json')).toMatchObject({ name: 'gtm', version: '2.1.0' });
    expect(json(tree, 'plugins/gtm/.codex-plugin/plugin.json')).toMatchObject({ name: 'gtm' });

    // The portable half of mcp.json: the vault header is gone, the literal stays.
    const mcp = json(tree, 'plugins/gtm/.mcp.json');
    expect(mcp.mcpServers.notion).toEqual({ type: 'streamable-http', url: 'https://mcp.notion.com', headers: { 'X-Client': 'hexis' } });
    expect(mcp.mcpServers.local).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'x'] });

    // The leftovers plugin holds what no real plugin ships (pitch), never what
    // one does (deploy is GTM's); the flat copy carries everything once.
    expect(paths).toContain('plugins/skills-and-knowledge/skills/pitch/SKILL.md');
    expect(paths).not.toContain('plugins/skills-and-knowledge/skills/deploy/SKILL.md');
    // …and the knowledge base itself as an MCP server, URL only.
    expect(json(tree, 'plugins/skills-and-knowledge/.mcp.json')).toEqual({
      mcpServers: { hexis: { type: 'streamable-http', url: 'https://kb.acme.com/api/mcp' } },
    });
    expect(paths).toContain('skills/deploy/SKILL.md');
    expect(paths).toContain('skills/pitch/SKILL.md');
    expect(paths).toContain('skills/outreach/SKILL.md');

    // The bundle IS everything the caller may read — every skill once and the
    // knowledge base's MCP endpoint — with no dependency list: only Claude
    // Code resolves one, and Cowork and claude.ai install content alone.
    const bundleManifest = json(tree, 'plugins/hexis-all/.claude-plugin/plugin.json');
    expect(bundleManifest).not.toHaveProperty('dependencies');
    expect(bundleManifest.version).toMatch(/^0\.0\.0-/);
    for (const name of ['deploy', 'pitch', 'outreach']) expect(paths).toContain(`plugins/hexis-all/skills/${name}/SKILL.md`);
    expect(paths).toContain('plugins/hexis-all/skills/deploy/references/notes.md');
    expect(json(tree, 'plugins/hexis-all/.mcp.json')).toEqual({
      mcpServers: { hexis: { type: 'streamable-http', url: 'https://kb.acme.com/api/mcp' } },
    });
    // Claude's catalogue lists it; Codex's does not, since Codex installs
    // every entry on add and the bundle repeats what the others carry.
    const claude = json(tree, '.claude-plugin/marketplace.json');
    expect(claude.name).toBe('acme-hexis');
    expect(claude.plugins.map((p: { name: string; source: string }) => [p.name, p.source])).toEqual([
      ['gtm', './plugins/gtm'],
      ['skills-and-knowledge', './plugins/skills-and-knowledge'],
      ['hexis-all', './plugins/hexis-all'],
    ]);
    const codex = json(tree, '.agents/plugins/marketplace.json');
    expect(codex.plugins.map((p: { name: string }) => p.name)).toEqual(['gtm', 'skills-and-knowledge']);
    expect(codex.plugins.every((p: { policy: { installation: string } }) => p.policy.installation === 'INSTALLED_BY_DEFAULT')).toBe(true);
    expect(codex.plugins[0].source).toEqual({ source: 'local', path: './plugins/gtm' });
    expect(text(tree, 'README.md')).toContain('Compiled from Acme');
    expect(tree.warnings).toEqual([]);
  });

  it('ships a skill whose frontmatter carries a lifecycle, and lists it over MCP like any other', async () => {
    // `metadata.lifecycle` is not a field this platform reads any more. A
    // SKILL.md that still carries one is an ordinary readable skill: it
    // compiles into every layout and the agent surfaces name it.
    await write(
      'Skills/Sales/legacy-pitch/SKILL.md',
      '---\ndescription: The old pitch.\nmetadata:\n  lifecycle: retired\n  owner: "Sales"\n---\nBody\n',
    );

    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()];
    expect(paths).toContain('plugins/skills-and-knowledge/skills/legacy-pitch/SKILL.md');
    expect(paths).toContain('plugins/hexis-all/skills/legacy-pitch/SKILL.md');
    expect(paths).toContain('skills/legacy-pitch/SKILL.md');
    expect(tree.warnings).toEqual([]);

    // The MCP surface: `list_skills` answers with the catalog verbatim, and
    // the tool's own description names what is available.
    const listed = await catalog.listSkills('sam@x.io');
    expect(listed.map((x) => x.name)).toContain('legacy-pitch');
    expect(listed.find((x) => x.name === 'legacy-pitch')).not.toHaveProperty('lifecycle');

    const registry = new ToolRegistry();
    // The routes are registered but never called here: only the DEFINITION,
    // which names the catalog, is under test.
    registerSkillsTools(registry, express.Router(), () => undefined, () => () => undefined, catalog);
    const listSkills = (await registry.listExternal({ userEmail: 'sam@x.io' })).find((t) => t.name === 'list_skills');
    expect(listSkills?.description).toContain('`legacy-pitch`');
  });

  it('ships only mcp servers a client could run, and names each one it leaves out', async () => {
    // Written as text, not from an object literal: a literal `__proto__` key
    // sets the prototype instead of an own property, and the point is a
    // repository file that CARRIES that key.
    await write(
      'Plugins/GTM/mcp.json',
      `{"mcpServers": {
        "notion": { "type": "streamable-http", "url": "https://mcp.notion.com" },
        "events": { "type": "sse", "url": "https://events.example" },
        "Bad Name": { "type": "stdio", "command": "x" },
        "empty": { "type": "stdio" },
        "creds": { "type": "streamable-http", "url": "https://user:pw@mcp.example" },
        "badenv": { "type": "stdio", "command": "x", "env": { "A": 1 } },
        "badargs": { "type": "stdio", "command": "x", "args": [1, "b"] },
        "badheaders": { "type": "streamable-http", "url": "https://x.example", "headers": { "A": 1 } },
        "__proto__": { "type": "stdio", "command": "x" }
      }}`,
    );
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const mcp = json(tree, 'plugins/gtm/mcp.json');
    expect(Object.keys(mcp.mcpServers)).toEqual(['notion']);
    const left = (name: string) => tree.warnings.find((w) => w.includes(`"${name}" not shipped`)) ?? '';
    expect(left('events')).toContain('sse');
    expect(left('Bad Name')).toContain('name');
    expect(left('empty')).toContain('no command');
    expect(left('creds')).toContain('credentials');
    expect(left('badenv')).toContain('env');
    expect(left('badargs')).toContain('args');
    expect(left('badheaders')).toContain('headers');
    expect(left('__proto__')).toContain('name');
  });

  it('the manifest name is the identity: a folder called something else publishes, and is granted, under the name', async () => {
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({ name: 'go-to-market', version: '2.1.0', extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy'] } } }),
    );
    // The linked skill's grant spelled by the name reaches Sam…
    await write('Skills/Eng/deploy/access.md', '---\n---\nread:\n  - plugin/go-to-market/read\n');
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(tree.plugins).toContain('go-to-market');
    expect(tree.plugins).not.toContain('gtm');
    expect([...tree.files.keys()]).toContain('plugins/go-to-market/skills/deploy/SKILL.md');
    // …and a name that differs from the folder is nothing to warn about.
    expect(tree.warnings).toEqual([]);
  });

  it('a grant spelled by the folder names no plugin once the manifest says otherwise', async () => {
    await write('Plugins/GTM/plugin.json', JSON.stringify({ name: 'go-to-market', extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy'] } } }));
    // The fixture's grant on Skills/Eng/deploy still says plugin/GTM/read.
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect([...tree.files.keys()].some((p) => p.includes('deploy'))).toBe(false);
  });

  it('for a stranger a plugin they may not read is absent, servers and all, and the public scope is all that ships', async () => {
    await write('Plugins/GTM/CONVENTIONS.md', '# How we do GTM\n');
    const tree = await compiler.compileFor({ userEmail: 'nobody@elsewhere.io' });
    const paths = [...tree.files.keys()].sort();
    // GTM has portable servers, but its mcp.json is GTM's content like any other file.
    expect(paths.some((p) => p.startsWith('plugins/gtm/'))).toBe(false);
    expect(paths).toContain('plugins/skills-and-knowledge/skills/pitch/SKILL.md');
    expect(paths.some((p) => p.includes('deploy'))).toBe(false);
    expect(tree.plugins).toEqual(['skills-and-knowledge', 'hexis-all']);
    expect(text(tree, '.claude-plugin/marketplace.json')).not.toContain('gtm');
    expect(text(tree, '.agents/plugins/marketplace.json')).not.toContain('gtm');
  });

  it('an Admin-only plugin ships nothing of its own to a person without a role, and everything to an Admin', async () => {
    // The reported shape: a plugin folder only Admins may read, with a
    // CONVENTIONS.md, a portable MCP server, an inline skill — and a link to
    // a public skill, which the person may read wherever it is shipped.
    await write('Plugins/Ado/access.md', '---\n---\nread:\n  - Admin\n');
    await write(
      'Plugins/Ado/plugin.json',
      JSON.stringify({ name: 'ado', description: 'Azure DevOps', extensions: { 'software.bevel.hexis': { skills: ['Skills/Sales/pitch'] } } }),
    );
    await write('Plugins/Ado/CONVENTIONS.md', '# Admin-only conventions\n');
    await write('Plugins/Ado/mcp.json', JSON.stringify({ mcpServers: { ado: { type: 'streamable-http', url: 'https://ado.example/mcp' } } }));
    await write('Plugins/Ado/skills/pipelines/SKILL.md', '---\ndescription: Pipelines.\n---\n');

    const person = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const personPaths = [...person.files.keys()];
    expect(personPaths.some((p) => p.startsWith('plugins/ado/'))).toBe(false);
    expect(personPaths.some((p) => p.includes('pipelines'))).toBe(false);
    expect(person.plugins).not.toContain('ado');
    for (const rel of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', 'README.md']) {
      expect(text(person, rel)).not.toContain('ado');
      expect(text(person, rel)).not.toContain('Azure DevOps');
    }
    // No file anywhere carries the plugin's own content.
    for (const content of person.files.values()) {
      expect(content.toString('utf-8')).not.toContain('Admin-only conventions');
      expect(content.toString('utf-8')).not.toContain('ado.example');
    }
    // The linked skill is the person's to read: it still ships, as a leftover.
    expect(personPaths).toContain('plugins/skills-and-knowledge/skills/pitch/SKILL.md');

    const admin = await compiler.compileFor({ userEmail: 'admin@x.io' });
    expect(admin.plugins).toContain('ado');
    expect(text(admin, 'plugins/ado/CONVENTIONS.md')).toBe('# Admin-only conventions\n');
    expect(json(admin, 'plugins/ado/plugin.json')).toMatchObject({ name: 'ado', description: 'Azure DevOps' });
    expect(json(admin, 'plugins/ado/mcp.json').mcpServers).toEqual({ ado: { type: 'streamable-http', url: 'https://ado.example/mcp' } });
    expect(json(admin, 'plugins/ado/.mcp.json').mcpServers).toEqual({ ado: { type: 'streamable-http', url: 'https://ado.example/mcp' } });
    expect([...admin.files.keys()]).toContain('plugins/ado/skills/pipelines/SKILL.md');
    expect([...admin.files.keys()]).toContain('plugins/ado/skills/pitch/SKILL.md');
  });

  it('inside a plugin the caller may read, a file they may not read stays behind', async () => {
    await write('Plugins/GTM/CONVENTIONS.md', '# How we do GTM\n');
    await write('Plugins/GTM/internal/access.md', '---\n---\nread:\n  - deny Sam <sam@x.io>\n');
    await write('Plugins/GTM/internal/pricing.md', 'floor prices');

    const person = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(text(person, 'plugins/gtm/CONVENTIONS.md')).toBe('# How we do GTM\n');
    expect([...person.files.keys()].some((p) => p.startsWith('plugins/gtm/internal/'))).toBe(false);

    const admin = await compiler.compileFor({ userEmail: 'admin@x.io' });
    expect(text(admin, 'plugins/gtm/internal/pricing.md')).toBe('floor prices');
  });

  it('inside a skill the caller may read, a file they may not read stays behind wherever the skill is copied', async () => {
    // Inline in a plugin (GTM/outreach) and shared (Sales/pitch): the skill
    // ships in its plugin, the flat skills/ folder and the bundle — each copy
    // without the denied file.
    await write('Plugins/GTM/skills/outreach/private/access.md', '---\n---\nread:\n  - deny Sam <sam@x.io>\n');
    await write('Plugins/GTM/skills/outreach/private/targets.md', 'target list');
    await write('Skills/Sales/pitch/internal/access.md', '---\n---\nread:\n  - deny Sam <sam@x.io>\n');
    await write('Skills/Sales/pitch/internal/discounts.md', 'discount table');

    const person = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const personPaths = [...person.files.keys()];
    expect(personPaths).toContain('plugins/gtm/skills/outreach/SKILL.md');
    expect(personPaths).toContain('skills/pitch/SKILL.md');
    expect(personPaths).toContain('plugins/hexis-all/skills/pitch/SKILL.md');
    for (const content of person.files.values()) {
      expect(content.toString('utf-8')).not.toContain('target list');
      expect(content.toString('utf-8')).not.toContain('discount table');
    }

    const admin = await compiler.compileFor({ userEmail: 'admin@x.io' });
    expect(text(admin, 'plugins/gtm/skills/outreach/private/targets.md')).toBe('target list');
    expect(text(admin, 'skills/pitch/internal/discounts.md')).toBe('discount table');
    expect(text(admin, 'plugins/hexis-all/skills/pitch/internal/discounts.md')).toBe('discount table');
  });

  it("a plugin's servers ship only when its mcp.json is readable, each file asked by its own path", async () => {
    // The pure compiler against the real fixture, with a verdict that
    // refuses one path at a time — what folder rules alone cannot isolate.
    await write('Plugins/GTM/CONVENTIONS.md', '# How we do GTM\n');
    const skills = await catalog.listSkills(undefined);
    const compileWith = async (refused: string) =>
      compileMarketplace({
        disk: realDisk(),
        kbRoot: repo,
        skills,
        plugins: (await source.discover(repo)).plugins,
        membership: await links.membership(),
        readable: async (p) => p !== refused && !p.startsWith('Skills/Eng/secret/'),
        options: { name: 'acme-hexis', owner: 'Acme', sourceCommit: 'abc' },
      });

    const noMcp = await compileWith('Plugins/GTM/mcp.json');
    expect(noMcp.plugins).toContain('gtm');
    expect(noMcp.files.has('plugins/gtm/mcp.json')).toBe(false);
    expect(noMcp.files.has('plugins/gtm/.mcp.json')).toBe(false);
    expect(noMcp.files.has('plugins/gtm/CONVENTIONS.md')).toBe(true);

    const noConventions = await compileWith('Plugins/GTM/CONVENTIONS.md');
    expect(noConventions.files.has('plugins/gtm/CONVENTIONS.md')).toBe(false);
    expect(noConventions.files.has('plugins/gtm/mcp.json')).toBe(true);

    const noManifest = await compileWith('Plugins/GTM/plugin.json');
    expect(noManifest.plugins).not.toContain('gtm');
    expect([...noManifest.files.keys()].some((p) => p.startsWith('plugins/gtm/'))).toBe(false);
  });

  it("a bundle plugin is gated on its own files: the bundle as its manifest, the registry its servers come from", async () => {
    // A bundle has no `plugin.json` and no `mcp.json`: asking for those
    // would ask about files that do not exist.
    await write(
      'configs/mcp/registry.json',
      JSON.stringify({
        servers: [{ id: 'confluence', config: { type: 'http', url: 'https://mcp.confluence.example' } }],
        profiles: [{ id: 'base', servers: ['confluence'] }],
      }),
    );
    await write(
      'Plugins/Kit/plugin.bundle.json',
      JSON.stringify({ name: 'kit', mcpProfile: 'base', sourceSkillRoots: ['Skills/Sales'] }),
    );
    const skills = await catalog.listSkills(undefined);
    const compileWith = async (refused: string | null) =>
      compileMarketplace({
        disk: realDisk(),
        kbRoot: repo,
        skills,
        plugins: (await source.discover(repo)).plugins,
        membership: await links.membership(),
        readable: async (p) => p !== refused,
        options: { name: 'acme-hexis', owner: 'Acme', sourceCommit: 'abc' },
      });

    const all = await compileWith(null);
    expect(all.plugins).toContain('kit');
    expect(Object.keys(json(all, 'plugins/kit/mcp.json').mcpServers)).toEqual(['confluence']);

    const noRegistry = await compileWith('configs/mcp/registry.json');
    expect(noRegistry.plugins).toContain('kit');
    expect(noRegistry.files.has('plugins/kit/mcp.json')).toBe(false);
    expect(noRegistry.files.has('plugins/kit/.mcp.json')).toBe(false);

    const noBundle = await compileWith('Plugins/Kit/plugin.bundle.json');
    expect(noBundle.plugins).not.toContain('kit');
    expect([...noBundle.files.keys()].some((p) => p.startsWith('plugins/kit/'))).toBe(false);
  });

  it('the everyone audience carries the public subset only', async () => {
    const tree = await compiler.compileFor({ everyone: true });
    const paths = [...tree.files.keys()];
    expect(paths).toContain('skills/pitch/SKILL.md');
    expect(paths.some((p) => p.includes('deploy') || p.includes('outreach') || p.includes('secret'))).toBe(false);
  });

  it('with the endpoint configured, the skills plugin exists even for a caller with no leftover skill', async () => {
    // Make the one public skill part of GTM, so nothing is left over.
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({ name: 'gtm', extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy', 'Skills/Sales'] } } }),
    );
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()];
    expect(paths.some((p) => p.startsWith('plugins/skills-and-knowledge/skills/'))).toBe(false);
    expect(paths).toContain('plugins/skills-and-knowledge/.mcp.json');
    expect(tree.plugins).toEqual(['gtm', 'skills-and-knowledge', 'hexis-all']);
  });

  it('a manifest name that is no identifier is ignored, with a warning — the folder names the plugin', async () => {
    // A hostile or mistaken manifest name must never become a path segment
    // that escapes the compiled tree, nor an identity grants could spell.
    await write('Plugins/GTM/plugin.json', JSON.stringify({ name: '../../etc/passwd' }));
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()];
    expect(paths.every((p) => !p.includes('..') && !p.startsWith('/'))).toBe(true);
    expect(paths).toContain('plugins/gtm/skills/outreach/SKILL.md');
    expect(tree.warnings.some((w) => w.includes('Plugins/GTM') && w.includes('not a plugin identifier'))).toBe(true);
  });

  it('two folders claiming one identity: the first by path keeps it, the second is skipped and named', async () => {
    await write('Plugins/Twin/plugin.json', JSON.stringify({ name: 'gtm' }));
    await write('Plugins/Twin/access.md', '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\n');
    await write('Plugins/Twin/skills/twin-skill/SKILL.md', '---\ndescription: t\n---\n');

    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()];
    expect(paths).toContain('plugins/gtm/skills/outreach/SKILL.md');
    expect(paths).not.toContain('plugins/gtm/skills/twin-skill/SKILL.md');
    expect(tree.warnings.some((w) => w.includes('Plugins/Twin') && w.includes('already used'))).toBe(true);
  });

  it('a compile reads the checkout as it is now, not the catalogs a moment ago', async () => {
    // Warm every cache: the skill catalog, the link index, the access model.
    const before = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect([...before.files.keys()]).not.toContain('skills/late/SKILL.md');
    expect([...before.files.keys()].some((p) => p.includes('secret'))).toBe(false);

    // Then the knowledge base moves under them, the way an MCP `write_files`
    // moves it: a new public skill, linked into GTM by its manifest, and a
    // grant that opens the secret skill — all within every cache's TTL.
    await write('Skills/Sales/late/SKILL.md', '---\ndescription: Just landed.\n---\n');
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({
        name: 'gtm',
        version: '2.1.0',
        description: 'Go to market',
        extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy', 'Skills/Sales/late'] } },
      }),
    );
    await write('Skills/Eng/secret/access.md', '---\n---\nread:\n  - everyone\n');
    // The commit that lands them reports its paths, as the git layer does.
    access.filesChanged(wsId, ['Skills/Sales/late/SKILL.md', 'Plugins/GTM/plugin.json', 'Skills/Eng/secret/access.md']);

    const after = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...after.files.keys()];
    expect(paths).toContain('skills/late/SKILL.md');
    expect(paths).toContain('plugins/gtm/skills/late/SKILL.md');
    expect(paths).toContain('skills/secret/SKILL.md');
  });

  it('a name clash inside one plugin keeps the first by path and says so', async () => {
    // A second `deploy` skill, linked from the same plugin via a folder root.
    await write('Skills/Ops/deploy/SKILL.md', '---\ndescription: Ops deploy.\n---\n');
    await write('Skills/Ops/access.md', '---\n---\nread:\n  - plugin/GTM/read\n');
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({ name: 'gtm', extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng/deploy', 'Skills/Ops'] } } }),
    );
    // Catalog-level dedup already keeps ONE `deploy` (Skills/Eng wins by path),
    // so the compiled plugin has one and the tree stays coherent.
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(text(tree, 'plugins/gtm/skills/deploy/SKILL.md')).toContain('Ship it.');
  });

  it("ships the plugin folder's own files beside the skills — not the platform's, not the tools, not a second copy of the skills", async () => {
    await write('Plugins/GTM/CONVENTIONS.md', '# How we do GTM\n');
    await write('Plugins/GTM/docs/playbook.md', 'playbook');
    await write('Plugins/GTM/.bevelignore', 'x');
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    const paths = [...tree.files.keys()];
    expect(text(tree, 'plugins/gtm/CONVENTIONS.md')).toBe('# How we do GTM\n');
    expect(text(tree, 'plugins/gtm/docs/playbook.md')).toBe('playbook');
    // The skills folder is copied by NAME once, never as a second tree.
    expect(paths.filter((p) => p.startsWith('plugins/gtm/skills/outreach/SKILL.md'))).toHaveLength(1);
    expect(paths.some((p) => p.endsWith('.bevelignore') || p.endsWith('access.md') || p.includes('software.bevel.hexis'))).toBe(false);
    // The manifests are the compiler's, not the checked-in source's.
    expect(json(tree, 'plugins/gtm/plugin.json').extensions).toBeUndefined();
  });

  it('carries what the source manifest says about itself, and every server field it does not judge', async () => {
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({
        name: 'gtm',
        version: '2.1.0',
        description: 'Go to market',
        author: { name: 'Acme' },
        keywords: ['sales', 'crm'],
        interface: { displayName: 'Go To Market', category: 'Sales', brandColor: '#123456' },
      }),
    );
    await write(
      'Plugins/GTM/mcp.json',
      JSON.stringify({
        mcpServers: {
          local: { type: 'stdio', command: 'npx', args: ['-y', 'x'], startup_timeout_sec: 120 },
          remote: { type: 'streamable-http', url: 'https://mcp.example', timeout_ms: 5000, note: 'uses ${SECRET}' },
        },
      }),
    );
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(json(tree, 'plugins/gtm/plugin.json')).toMatchObject({ author: { name: 'Acme' }, keywords: ['sales', 'crm'] });
    expect(json(tree, 'plugins/gtm/.claude-plugin/plugin.json')).toMatchObject({ author: { name: 'Acme' }, keywords: ['sales', 'crm'] });
    expect(json(tree, 'plugins/gtm/.codex-plugin/plugin.json')).toMatchObject({
      author: { name: 'Acme' },
      interface: { displayName: 'Go To Market', category: 'Sales', brandColor: '#123456' },
    });
    const mcp = json(tree, 'plugins/gtm/.mcp.json');
    expect(mcp.mcpServers.local).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'x'], startup_timeout_sec: 120 });
    // A field holding a vault reference is not a client's to see.
    expect(mcp.mcpServers.remote).toEqual({ type: 'streamable-http', url: 'https://mcp.example', timeout_ms: 5000 });
  });

  it('a plugin with no presentation block of its own still tells Codex what it is called', async () => {
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(json(tree, 'plugins/gtm/.codex-plugin/plugin.json').interface).toEqual({ displayName: 'Go To Market' });
  });

  it('a partial presentation block keeps what it says and gains the name it does not', async () => {
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({ name: 'gtm', displayName: 'Go To Market', version: '2.1.0', description: 'Go to market', interface: { category: 'Sales' } }),
    );
    const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
    expect(json(tree, 'plugins/gtm/.codex-plugin/plugin.json').interface).toEqual({ category: 'Sales', displayName: 'Go To Market' });
  });

  describe('delivery index (marketplace-index.json)', () => {
    it('lists every readable plugin at the tree root, with what a client needs, and never the bundle', async () => {
      const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
      const paths = [...tree.files.keys()];
      expect(paths).toContain('marketplace-index.json');
      // Never inside a plugin folder: its own digest would fold into the
      // folder it describes.
      expect(paths.some((p) => p !== 'marketplace-index.json' && p.endsWith('/marketplace-index.json'))).toBe(false);
      const index = json(tree, 'marketplace-index.json');
      expect(index.version).toBe(1);
      expect(index.name).toBe('acme-hexis');
      // The bundle is content, not a listing entry; the skills plugin is
      // retained: its skills are one install away too.
      expect(index.plugins.map((p: { name: string }) => p.name)).toEqual(['gtm', 'skills-and-knowledge']);
      const gtm = index.plugins.find((p: { name: string }) => p.name === 'gtm');
      // Read back from the tree the compiler wrote: the vendor manifest's
      // description and version, the emitted `.mcp.json` servers.
      expect(gtm.description).toBe('Go to market');
      expect(gtm.version).toBe('2.1.0');
      expect(gtm.mcpServers).toMatchObject({ notion: { url: 'https://mcp.notion.com' }, local: { command: 'npx' } });
      expect(gtm.extras).toEqual([]);
      expect(gtm.skills.map((s: { name: string; description: string }) => [s.name, s.description])).toEqual([
        ['deploy', 'Ship it.'],
        ['outreach', 'Reach out.'],
      ]);
      // The digests, recomputed here from the finished tree over the wire
      // contract rather than from the implementation under test.
      expect(gtm.digest).toBe(folderDigest(tree.files, 'plugins/gtm'));
      for (const skill of gtm.skills) {
        expect(skill.digest).toBe(folderDigest(tree.files, `plugins/gtm/skills/${skill.name}`));
      }
      const leftovers = index.plugins.find((p: { name: string }) => p.name === 'skills-and-knowledge');
      expect(leftovers.skills.map((s: { name: string }) => s.name)).toEqual(['pitch']);
    });

    it('names commands and hooks as extras when the plugin folder carries them', async () => {
      await write('Plugins/GTM/commands/ship.md', '---\ndescription: Ship.\n---\n');
      await write('Plugins/GTM/hooks/on-save.json', '{}');
      const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
      const index = json(tree, 'marketplace-index.json');
      expect(index.plugins.find((p: { name: string }) => p.name === 'gtm').extras).toEqual(['commands', 'hooks']);
    });

    it('leaves a skill the content interface cannot address out of the index, and says so', async () => {
      // A skill folder name may carry a backslash on POSIX, but the delivery
      // protocol refuses backslashes in request paths, so an indexed entry
      // would be content no request can ever fetch.
      await write('Plugins/GTM/skills/bad\\name/SKILL.md', '---\ndescription: Broken.\n---\n');
      const tree = await compiler.compileFor({ userEmail: 'sam@x.io' });
      const index = json(tree, 'marketplace-index.json');
      const gtm = index.plugins.find((p: { name: string }) => p.name === 'gtm');
      expect(gtm.skills.map((s: { name: string }) => s.name)).toEqual(['deploy', 'outreach']);
      expect(tree.warnings.some((w: string) => w.includes('bad\\name') && w.includes('index'))).toBe(true);
    });

    it('describes a plugin from what shipped: a caller who may not read the manifest finds no entry', async () => {
      // A stranger to GTM gets the leftovers plugin only, and no gtm anywhere.
      const tree = await compiler.compileFor({ userEmail: 'nobody@x.io' });
      const index = json(tree, 'marketplace-index.json');
      // The positive assertion first: readable content stays listed, so the
      // absence of `gtm` below cannot be satisfied by an empty index.
      expect(index.plugins.map((p: { name: string }) => p.name)).toEqual(['skills-and-knowledge']);
      expect(index.plugins.map((p: { name: string }) => p.name)).not.toContain('gtm');
    });
  });
});

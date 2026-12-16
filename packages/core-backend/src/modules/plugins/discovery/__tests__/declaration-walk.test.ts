import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KB_LAYOUT, type KbLayout } from '@bevel-software/platform-shared';
import { NodeFs } from '../../../kb-fs/node-fs.js';
import { KbPluginSource } from '../kb-plugin-source.js';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import type { KbContext } from '../../../../shared/kb-context.js';

/**
 * The declarations-only walk answers the same discovery as the full walk over
 * the same tree, and asks the disk for strictly fewer folders: it stops at
 * the top of every subtree that cannot hold a plugin declaration (everything
 * outside the plugins root, and everything beneath a folder a manifest
 * already claims).
 */
class CountedFs extends NodeFs {
  listed = 0;
  readonly paths: string[] = [];
  override async listDir(p: string) {
    this.listed += 1;
    this.paths.push(p);
    return super.listDir(p);
  }
}

describe('KbPluginSource.discoverDeclarations prunes the walk', () => {
  let kb: string;
  const write = async (rel: string, text: string) => {
    const abs = path.join(kb, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  };

  /** Both scans of one tree: the full walk, the declarations-only walk, and what each listed. */
  const scanBoth = async (kbObj: Pick<KbContext, 'layout'> = testKbContext()) => {
    const fullDisk = new CountedFs();
    const fastDisk = new CountedFs();
    const full = await new KbPluginSource(fullDisk, kbObj).discover(kb);
    const declarations = await new KbPluginSource(fastDisk, kbObj).discoverDeclarations(kb);
    return { full, declarations, fullVisits: fullDisk.listed, fastVisits: fastDisk.listed, fastPaths: fastDisk.paths };
  };

  /** No listing of the fast walk went BENEATH the named folders. The folders
   * themselves are listed once: that is where the walk decides to stop and
   * where a hole would be found. Nothing inside them is ever listed. */
  const neverListed = (fastPaths: readonly string[], folders: string[]) =>
    folders.every((f) => !fastPaths.some((p) => p.startsWith(path.join(kb, f) + path.sep)));

  beforeEach(async () => {
    kb = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-decl-'));
  });
  afterEach(async () => {
    await fs.rm(kb, { recursive: true, force: true });
  });

  it('matches full discovery after mixed permission and declaration changes', async () => {
    await write('Plugins/Team/plugin.json', '{"name":"team"}');
    await write('Plugins/Other/plugin.json', '{"name":"other"}');
    const before = await scanBoth();
    expect(before.declarations).toEqual(before.full);
    await write('Plugins/Team/access.md', '---\nread: []\n---\n');
    await write('Plugins/Team/plugin.json', '{"name":"renamed"}');
    await write('Skills/Eng/SKILL.md', '---\ndescription: x\n---\nChanged');
    const after = await scanBoth();
    expect(after.declarations).toEqual(after.full);
    expect(after.declarations.plugins.map((p) => p.name)).toContain('renamed');
  });

  it('finds the same plugins with strictly fewer folder listings, and never enters an unrelated subtree', async () => {
    await write(
      'Plugins/GTM/plugin.json',
      JSON.stringify({
        name: 'gtm',
        displayName: 'Go To Market',
        description: ' x ',
        extensions: { 'software.bevel.hexis': { skills: ['Skills/Eng'] } },
      }),
    );
    // Beneath a claimed plugin: the full walk enters it, the fast walk does
    // not, and neither finds a plugin there.
    await write('Plugins/GTM/skills/outreach/plugin.json', '{"name":"outreach"}');
    await write('Plugins/functional/team/plugin.json', '{"name":"team"}');
    await write('Plugins/Plain/README.md', 'a container, not a plugin');
    // The walker stops at the top of each unrelated subtree.
    await write('Skills/Eng/SKILL.md', '---\ndescription: x\n---\n');
    await write('Skills/Eng/deep/nested.md', 'deep');
    await write('KnowledgeBase/notes.md', 'note');
    await write('Folders/project/file.txt', 'file');

    const { full, declarations, fullVisits, fastVisits, fastPaths } = await scanBoth();
    // FULL PARITY: the same plugins, warnings, holes and claims.
    expect(declarations).toEqual(full);
    expect(declarations.plugins.map((p) => p.name).sort()).toEqual(['gtm', 'team']);
    // FEWER VISITS: the walk stopped where the listener reads nothing anyway.
    expect(fastVisits).toBeLessThan(fullVisits);
    expect(neverListed(fastPaths, ['Skills', 'KnowledgeBase', 'Folders', 'Plugins/GTM'])).toBe(true);
  });

  it('keeps the first of two plugins whose names fold to one slug, claims the twins, and skips what is beneath them', async () => {
    await write('Plugins/a/GTM/plugin.json', '{}');
    await write('Plugins/b/GTM/plugin.json', '{}');
    await write('Plugins/c/gtm/plugin.json', '{}');
    await write('Plugins/b/GTM/hidden/plugin.json', '{"name":"hidden"}');

    const { full, declarations, fullVisits, fastVisits } = await scanBoth();
    expect(declarations).toEqual(full);
    expect(declarations.plugins.map((p) => p.folder)).toEqual(['Plugins/a/GTM']);
    expect(declarations.warnings).toEqual([
      expect.stringContaining(`Plugins/b/GTM: plugin name "gtm" is already used by Plugins/a/GTM`),
      expect.stringContaining(`Plugins/c/gtm: plugin name "gtm" is already used by Plugins/a/GTM`),
    ]);
    expect(declarations.claimed.sort()).toEqual(['Plugins/a/GTM', 'Plugins/b/GTM', 'Plugins/c/gtm']);
    expect(fastVisits).toBeLessThan(fullVisits);
  });

  it('counts what could not be read under the plugins root, and leaves outside holes to the walk', async () => {
    await write('Plugins/GTM/plugin.json', '{"name":"gtm"}');
    await write('Plugins/Hidden/plugin.json', '{"name":"hidden"}');
    await write('Plugins/Hidden/Sub/plugin.json', '{"name":"sub"}');
    await write('Plugins/teams/Deep/plugin.json', '{"name":"deep"}');
    await write('Folders/x.txt', 'outside the plugins root');
    const realReaddir = fs.readdir;
    const realReadFile = fs.readFile;
    const eacces = () => Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    const spies = [
      vi.spyOn(fs, 'readdir').mockImplementation(((dir: string, opts: unknown) =>
        String(dir).endsWith('teams') || String(dir).endsWith('Folders')
          ? eacces()
          : (realReaddir as (d: string, o: unknown) => Promise<unknown>).call(fs, dir, opts)) as never),
      vi.spyOn(fs, 'readFile').mockImplementation(((file: string, opts: unknown) =>
        String(file).endsWith(path.join('Hidden', 'plugin.json'))
          ? eacces()
          : (realReadFile as (f: string, o: unknown) => Promise<unknown>).call(fs, file, opts)) as never),
    ];
    try {
      const { full, declarations, fastPaths } = await scanBoth();
      expect(declarations).toEqual(full);
      // Both holes sit under the plugins root: identity nobody could see.
      expect(declarations.unreadable).toEqual(['Plugins/Hidden/plugin.json', 'Plugins/teams']);
      expect(declarations.plugins.map((p) => p.name)).toEqual(['gtm']);
      // A hole OUTSIDE the root is the walk's, never the discovery's.
      expect(declarations.unreadable).not.toContain('Folders');
      // The failed listing of the hole itself is the hole being found; what
      // the fast walk skipped is everything BENEATH it.
      expect(fastPaths.some((p) => p.startsWith(path.join(kb, 'Plugins', 'teams') + path.sep))).toBe(false);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('walkWith keeps the FULL traversal: every listener event and every hole, wherever they fall', async () => {
    await write('Plugins/GTM/plugin.json', '{"name":"gtm"}');
    await write('Skills/Deep/notes.md', 'note');
    await write('Folders/x.txt', 'outside the plugins root');
    const realReaddir = fs.readdir;
    const spy = vi.spyOn(fs, 'readdir').mockImplementation(((dir: string, opts: unknown) =>
      String(dir).endsWith('Folders')
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : (realReaddir as (d: string, o: unknown) => Promise<unknown>).call(fs, dir, opts)) as never);
    const seen: string[] = [];
    try {
      const walk = await new KbPluginSource(new NodeFs(), testKbContext()).walkWith(kb, [
        { onDir: (rel) => void seen.push(rel) },
      ]);
      // The outside folders were walked, and the outside hole was reported.
      expect(seen).toEqual(expect.arrayContaining(['Plugins', 'Plugins/GTM', 'Skills', 'Skills/Deep']));
      expect(walk.holes).toContain('Folders');
      // The shared path still discovers what discover() discovers.
      expect(walk.discovery).toEqual(await new KbPluginSource(new NodeFs(), testKbContext()).discover(kb));
    } finally {
      spy.mockRestore();
    }
  });

  it('reads the current plugins root after a layout change', async () => {
    const layout: KbLayout = { ...DEFAULT_KB_LAYOUT };
    const source = new KbPluginSource(new NodeFs(), { layout });
    await write('Plugins/old/plugin.json', '{"name":"old"}');
    await write('Extensions/Team/new/plugin.json', '{"name":"new"}');
    expect((await source.discoverDeclarations(kb)).plugins.map((p) => p.name)).toEqual(['old']);
    layout.pluginsDir = 'Extensions';
    const current = await source.discoverDeclarations(kb);
    expect(current).toEqual(await source.discover(kb));
    expect(current.plugins.map((p) => p.name)).toEqual(['new']);
  });

  it('reads the checkout anew on every call, so an edit between scans changes the declarations', async () => {
    await write('Plugins/one/plugin.json', '{"name":"one"}');
    const source = new KbPluginSource(new CountedFs(), testKbContext());
    const before = await source.discoverDeclarations(kb);
    expect(before.plugins.map((p) => p.name)).toEqual(['one']);

    await fs.rm(path.join(kb, 'Plugins/one'), { recursive: true, force: true });
    await write('Plugins/two/plugin.json', '{"name":"two"}');
    await write('Plugins/three/plugin.json', '{"name":"three","displayName":"Three"}');

    const after = await source.discoverDeclarations(kb);
    expect(after.plugins.map((p) => p.name).sort()).toEqual(['three', 'two']);
    expect(after.plugins.find((p) => p.name === 'three')?.displayName).toEqual('Three');
    // Parity with a fresh full read of the edited tree.
    expect(after).toEqual(await new KbPluginSource(new NodeFs(), testKbContext()).discover(kb));
  });
});

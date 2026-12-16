import { describe, expect, it } from 'vitest';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { planVersionBumps } from '../version-bump.js';

const skill = (version: string) =>
  `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: "${version}" # pinned\n  author: Jane Doe\n---\n\n# RFI\n`;
const plugin = (version: string, links: string[] = []) =>
  `{\n  "name": "sales",\n  "version": "${version}",\n  "extensions": { "software.bevel.hexis": { "skills": ${JSON.stringify(links)} } }\n}\n`;

const RFI = 'Skills/Sales/rfi/SKILL.md';
const SALES = 'Plugins/Sales/plugin.json';

function plan(base: Record<string, string>, next: Record<string, string>, changedPaths: string[]) {
  return planVersionBumps(
    { layout: DEFAULT_KB_LAYOUT },
    {
      changedPaths,
      manifestPaths: Object.keys(next).filter((p) => p.endsWith('/plugin.json')),
      readBase: async (p) => base[p] ?? null,
      readNext: async (p) => next[p] ?? null,
    },
  );
}

describe('planVersionBumps', () => {
  it('bumps the patch of a changed skill and keeps every other byte', async () => {
    const bumps = await plan({ [RFI]: skill('1.2.3') }, { [RFI]: skill('1.2.3'), 'Skills/Sales/rfi/ref.md': 'x' }, ['Skills/Sales/rfi/ref.md']);
    expect(bumps).toEqual([{ path: RFI, content: skill('1.2.4'), from: '1.2.3', to: '1.2.4' }]);
  });

  it('bumps from the tip when the change is behind it, and not at all when it is ahead', async () => {
    const behind = await plan({ [RFI]: skill('1.3.0') }, { [RFI]: skill('1.2.9') }, [RFI]);
    expect(behind.map((b) => b.to)).toEqual(['1.3.1']);
    expect(await plan({ [RFI]: skill('1.2.3') }, { [RFI]: skill('2.0.0') }, [RFI])).toEqual([]);
  });

  it('leaves a new skill, a deleted skill and a non-semver version alone', async () => {
    expect(await plan({}, { [RFI]: skill('0.1.0') }, [RFI])).toEqual([]);
    expect(await plan({ [RFI]: skill('1.0.0') }, {}, [RFI])).toEqual([]);
    expect(await plan({ [RFI]: skill('1.0') }, { [RFI]: skill('1.0') }, [RFI])).toEqual([]);
  });

  it('bumps a plugin whose own folder or linked skill changed, and no other plugin', async () => {
    const base = { [RFI]: skill('1.0.0'), [SALES]: plugin('2.0.0', ['Skills/Sales']), 'Plugins/HR/plugin.json': plugin('1.0.0') };
    const next = { ...base };
    const bumps = await plan(base, next, [RFI]);
    expect(bumps.map((b) => [b.path, b.to])).toEqual([[RFI, '1.0.1'], [SALES, '2.0.1']]);
    expect(bumps[1]!.content).toBe(plugin('2.0.1', ['Skills/Sales']));
    const own = await plan(base, { ...next, 'Plugins/HR/mcp.json': '{}' }, ['Plugins/HR/mcp.json']);
    expect(own.map((b) => [b.path, b.to])).toEqual([['Plugins/HR/plugin.json', '1.0.1']]);
  });

  it('bumps the metadata version, not a version nested in another metadata key', async () => {
    const nested = `---\nname: rfi\ndescription: RFI.\nmetadata:\n  author:\n    version: 9.9.9\n  version: 1.0.0\n---\n\n# RFI\n`;
    const bumps = await plan({ [RFI]: nested }, { [RFI]: nested }, [RFI]);
    expect(bumps.map((b) => [b.from, b.to])).toEqual([['1.0.0', '1.0.1']]);
    expect(bumps[0]!.content).toContain('version: 1.0.1');
    expect(bumps[0]!.content).toContain('version: 9.9.9');
  });

  it('keeps the trailing whitespace of a version line that carries no comment', async () => {
    const padded = `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: 1.0.0   \n---\n\n# RFI\n`;
    const bumps = await plan({ [RFI]: padded }, { [RFI]: padded }, [RFI]);
    expect(bumps).toHaveLength(1);
    expect(bumps[0]!.content).toBe(padded.replace('1.0.0', '1.0.1'));
  });

  it('bumps an inline skill and its plugin once each', async () => {
    const inline = 'Plugins/Sales/skills/quote/SKILL.md';
    const base = { [inline]: skill('0.1.0'), [SALES]: plugin('1.0.0') };
    const bumps = await plan(base, { ...base }, [inline]);
    expect(bumps.map((b) => [b.path, b.to])).toEqual([[inline, '0.1.1'], [SALES, '1.0.1']]);
  });
});

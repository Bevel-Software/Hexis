import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import type { ToolManualService } from '../index.js';
import type { ToolManualHistorySource } from '../tool-manuals.contract.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realToolManualService } from '../../../__tests__/tool-manuals.js';
import { realGitService, realVersionControlHooks } from '../../../__tests__/real-version-control.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';

/**
 * ONE PERSON'S PRIVATE TOOL NEVER TAKES ANOTHER PERSON'S AWAY.
 *
 * A tool id is the secret-variable namespace the vault keys its secrets by,
 * so two people's personal tools with one id cannot both be served. Which one
 * is served used to follow folder-path order: a newcomer whose personal folder
 * sorted first took an existing tool — and the secrets set for it — away from
 * its owner. The one that declared it first keeps it; the newcomer is told, at its
 * own path, without being told whose it collided with.
 *
 * Against a real git repository and the real GitService, because the
 * deciding fact (since when a file has declared the id) is git's answer, not ours.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
// The workspace of the default branch, as the context names it: the released catalogue dates a clash there (8013ad667).
const wsId = testKbContext({ kbDirName: KB_DIR }).defaultWorkspaceId();

const AAA = 'Plugins/personal-aaa/software.bevel.hexis/tools/qa_zen.tool';
const ZZZ = 'Plugins/personal-zzz/software.bevel.hexis/tools/qa_zen.tool';
const OWNER: Record<string, string> = { [AAA]: 'aaa@x.eu', [ZZZ]: 'zzz@x.eu' } as const;

/** What a clash's later claimant is told: all of it (a decided exception, 2026-12-07). */
const CLASH_REASON =
  'this manual resolves to a secret-variable namespace another manual already uses, ' +
  'possibly one you cannot see — rename this one. Names differing only in `-` vs `_` share one namespace.';

const tool = (host: string, id = 'qa_zen') =>
  `---\nid: ${id}\ntype: http\nurl: https://${host}.example/utcp\nheaders:\n  Authorization: "Bearer \${API_KEY}"\n---\n`;

/** A personal plugin's mcp.json declaring these servers. */
const MCP: Record<string, string> = { [AAA]: 'Plugins/personal-aaa/mcp.json', [ZZZ]: 'Plugins/personal-zzz/mcp.json' } as const;
const mcpJson = (...servers: string[]) =>
  JSON.stringify({
    mcpServers: Object.fromEntries(servers.map((n) => [n, { type: 'streamable-http', url: `https://${n}.example/mcp` }])),
  });

/** Each person reads their own personal folder and nothing of the other's. */
const ownFolderOnly: IAccessControl = {
  canRead: async (_w: string, email: string, p: string) => readsOwn(email, p),
  canReadBatch: async (_w: string, email: string, paths: string[]) =>
    new Map(paths.map((p) => [p, readsOwn(email, p)])),
} as unknown as IAccessControl;

function readsOwn(email: string, p: string): boolean {
  // A personal folder at the path it had (`personal-<id>/`) or has (`personal/<email part>-<id>/`).
  if (/^Plugins\/personal(-|\/[a-z]+-)aaa\//.test(p)) return email === 'aaa@x.eu';
  if (/^Plugins\/personal(-|\/[a-z]+-)zzz\//.test(p)) return email === 'zzz@x.eu';
  return true;
}

describe('two people, one tool id, each in their own personal plugin', () => {
  let root: string;
  let repo: string;
  let commitAt: number;

  const workspaceService = {
    getOrCreateForBranch: async () => ({ id: wsId }),
    getWorkspacePath: async (id: string) => join(root, id),
    hasBootstrappedWorkspace: async () => false,
  } as unknown as WorkspaceService;

  const git = (args: string[], date?: number) =>
    execFileAsync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com',
        ...(date === undefined ? {} : { GIT_AUTHOR_DATE: `@${date} +0000`, GIT_COMMITTER_DATE: `@${date} +0000` }),
      },
    });

  const put = async (rel: string, body: string) => {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), body);
  };
  /**
   * Write and commit, every commit in the SAME second: which one came first
   * is the commits' order, never the clock's. With commit dates the
   * zzz-first case below fell back to path order and served aaa's newcomer.
   */
  const land = async (rel: string, body: string) => {
    await put(rel, body);
    await git(['add', '--', rel]);
    await git(['commit', '-m', `add ${rel}`], commitAt);
  };

  const catalog = (history?: ToolManualHistorySource) => {
    const svc = realToolManualService({
      workspaceService,
      accessControl: ownFolderOnly,
      kb: testKbContext({ kbDirName: KB_DIR }),
    });
    if (history) svc.setHistory(history);
    return svc;
  };
  const realGit = (): ToolManualHistorySource => {
    const g = realGitService(
      { getWorkspacePath: async (id: string) => join(root, id) } as unknown as WorkspaceService,
      realVersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    return { heldSince: g.heldSince.bind(g) };
  };
  const servedTo = async (svc: ToolManualService, email: string) => (await svc.listAccessibleCatalog(email)).tools;
  const reportedTo = async (svc: ToolManualService, email: string) => (await svc.listAccessibleCatalog(email)).invalid;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tools-personal-clash-'));
    repo = join(root, wsId, KB_DIR);
    await mkdir(repo, { recursive: true });
    commitAt = 1_700_000_000;
    await git(['init', '-b', DEFAULT_BRANCH]);
    await land('README.md', 'kb\n');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  // Both directions: the incumbent's folder sorting FIRST (aaa) and LAST (zzz).
  // Before the fix the zzz-first case served aaa's newcomer to nobody's benefit
  // and took zzz's tool away.
  describe.each([
    { first: AAA, second: ZZZ },
    { first: ZZZ, second: AAA },
  ])('$first landed before $second', ({ first, second }) => {
    test('the owner of the earlier tool keeps it; the newcomer is told, without being told whose', async () => {
      await land(first, tool('incumbent'));
      await land(second, tool('newcomer'));
      const svc = catalog(realGit());

      const kept = await servedTo(svc, OWNER[first]);
      expect(kept.map((t) => [t.name, t.path])).toEqual([['qa_zen', first]]);
      expect(await reportedTo(svc, OWNER[first])).toEqual([]);

      expect(await servedTo(svc, OWNER[second])).toEqual([]);
      const told = await reportedTo(svc, OWNER[second]);
      expect(told.map((i) => i.path)).toEqual([second]);
      // The whole reason, word for word: the decided exception (the namespace is
      // taken, possibly by a manual they cannot see) and nothing else, so no
      // owner, folder, path or name of the other manual can be in it.
      expect(told[0]!.reason).toBe(CLASH_REASON);

      // The secrets the incumbent's owner set stay theirs: the namespace's
      // admin variable is declared by the incumbent's manual alone.
      expect(await svc.scopeOfVariable('qa__zen_API_KEY')).toBe('admin');
      expect((await svc.listAllSummaries()).filter((t) => t.name === 'qa_zen').map((t) => t.path)).toEqual([first]);
    });

    test('a newcomer written but not committed yet does not displace the committed tool', async () => {
      await land(first, tool('incumbent'));
      await put(second, tool('newcomer'));
      const svc = catalog(realGit());

      expect((await servedTo(svc, OWNER[first])).map((t) => t.path)).toEqual([first]);
      expect((await reportedTo(svc, OWNER[second])).map((i) => i.path)).toEqual([second]);
    });
  });

  // The upgrade moves every personal plugin from `Plugins/personal-<id>/` to
  // `Plugins/personal/<email part>-<id>/`, all of them in one commit. Dated
  // from that commit every moved claim would be equally new, and the order of
  // the new paths, which follows the email part, would say who keeps it. In
  // both cases below that order puts the later claimant first.
  describe.each([
    { first: AAA, second: ZZZ, leaf: { aaa: 'zoe-aaa', zzz: 'amy-zzz' } },
    { first: ZZZ, second: AAA, leaf: { aaa: 'amy-aaa', zzz: 'zoe-zzz' } },
  ])('$first landed before $second, then both folders moved in one commit', ({ first, second, leaf }) => {
    const moved = (p: string) =>
      p.replace('Plugins/personal-aaa/', `Plugins/personal/${leaf.aaa}/`).replace('Plugins/personal-zzz/', `Plugins/personal/${leaf.zzz}/`);

    test('the owner of the earlier tool still keeps it, and the secrets set under it', async () => {
      await land(first, tool('incumbent'));
      await land(second, tool('newcomer'));
      await mkdir(join(repo, 'Plugins/personal'), { recursive: true });
      await git(['mv', 'Plugins/personal-aaa', `Plugins/personal/${leaf.aaa}`]);
      await git(['mv', 'Plugins/personal-zzz', `Plugins/personal/${leaf.zzz}`]);
      await git(['commit', '-m', 'Move 2 personal plugins to Plugins/personal/'], commitAt);
      const svc = catalog(realGit());

      expect((await servedTo(svc, OWNER[first])).map((t) => [t.name, t.path])).toEqual([['qa_zen', moved(first)]]);
      expect(await reportedTo(svc, OWNER[first])).toEqual([]);
      expect(await servedTo(svc, OWNER[second])).toEqual([]);
      const told = await reportedTo(svc, OWNER[second]);
      expect(told.map((i) => [i.path, i.reason])).toEqual([[moved(second), CLASH_REASON]]);
      // The secrets set under the namespace stay with the tool that keeps it:
      // its admin variable is declared by that manual alone.
      expect(await svc.scopeOfVariable('qa__zen_API_KEY')).toBe('admin');
      expect((await svc.listAllSummaries()).filter((t) => t.name === 'qa_zen').map((t) => t.path)).toEqual([moved(first)]);
    });
  });

  // The CLAIM is dated, not the file: an mcp.json server and a .tool claim one
  // namespace alike, and a server added to an mcp.json that is older than the
  // incumbent, or an id edited into an older .tool, is the newcomer.
  describe.each([
    { incumbent: AAA, newcomer: ZZZ },
    { incumbent: ZZZ, newcomer: AAA },
  ])('$incumbent declared it before $newcomer did', ({ incumbent, newcomer }) => {
    const folderOf = (p: string) => p.split('/').slice(0, 2).join('/');
    const plugin = (p: string) => `${folderOf(p)}/plugin.json`;

    test('a server added to an older mcp.json does not take the incumbent .tool away', async () => {
      await land(plugin(newcomer), JSON.stringify({ name: folderOf(newcomer).split('/')[1] }));
      await land(MCP[newcomer], mcpJson('other'));
      await land(incumbent, tool('incumbent'));
      await land(MCP[newcomer], mcpJson('other', 'qa_zen'));
      const svc = catalog(realGit());

      expect((await servedTo(svc, OWNER[incumbent])).map((t) => [t.name, t.path])).toEqual([['qa_zen', incumbent]]);
      expect((await servedTo(svc, OWNER[newcomer])).map((t) => t.name)).toEqual(['other']);
      expect((await reportedTo(svc, OWNER[newcomer])).map((i) => i.path)).toEqual([MCP[newcomer]]);
    });

    test('an incumbent mcp.json server keeps it against a later .tool', async () => {
      await land(plugin(incumbent), JSON.stringify({ name: folderOf(incumbent).split('/')[1] }));
      await land(MCP[incumbent], mcpJson('qa_zen'));
      await land(newcomer, tool('newcomer'));
      const svc = catalog(realGit());

      expect((await servedTo(svc, OWNER[incumbent])).map((t) => [t.name, t.path])).toEqual([['qa_zen', MCP[incumbent]]]);
      expect(await servedTo(svc, OWNER[newcomer])).toEqual([]);
      expect((await reportedTo(svc, OWNER[newcomer])).map((i) => i.path)).toEqual([newcomer]);
    });

    test('an id edited into an older .tool does not take the incumbent .tool away', async () => {
      await land(newcomer, tool('newcomer', 'qa_other'));
      await land(incumbent, tool('incumbent'));
      await land(newcomer, tool('newcomer'));
      const svc = catalog(realGit());

      expect((await servedTo(svc, OWNER[incumbent])).map((t) => t.path)).toEqual([incumbent]);
      expect(await servedTo(svc, OWNER[newcomer])).toEqual([]);
      expect((await reportedTo(svc, OWNER[newcomer])).map((i) => i.path)).toEqual([newcomer]);
    });
  });

  test('when history cannot be read, neither is served rather than the wrong one', async () => {
    await land(AAA, tool('a'));
    await land(ZZZ, tool('z'));
    const svc = catalog({
      heldSince: async () => {
        throw new Error('git is unavailable');
      },
    });

    expect(await servedTo(svc, 'aaa@x.eu')).toEqual([]);
    expect(await servedTo(svc, 'zzz@x.eu')).toEqual([]);
    expect((await reportedTo(svc, 'aaa@x.eu')).map((i) => i.path)).toEqual([AAA]);
    expect((await reportedTo(svc, 'zzz@x.eu')).map((i) => i.path)).toEqual([ZZZ]);
    // Neither owner learns of the other's tool: the whole reason, word for word,
    // speaks of their own manual only.
    for (const who of ['aaa@x.eu', 'zzz@x.eu']) {
      const [told] = await reportedTo(svc, who);
      expect(told!.reason).toBe('this manual could not be checked just now — it is left out until it can be.');
    }
  });

  test('one person with no clash keeps their tool even when no history is wired', async () => {
    await land(ZZZ, tool('z'));
    const svc = catalog();
    expect((await servedTo(svc, 'zzz@x.eu')).map((t) => t.path)).toEqual([ZZZ]);
  });
});

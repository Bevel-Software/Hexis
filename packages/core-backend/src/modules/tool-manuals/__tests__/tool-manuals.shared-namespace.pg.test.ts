import { describe, test, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import type { ToolManualService } from '../index.js';
import type { ToolManualHistorySource } from '../tool-manuals.contract.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realToolManualService } from '../../../__tests__/tool-manuals.js';
import { realGitService, realVersionControlHooks } from '../../../__tests__/real-version-control.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, openMigratedScratchDb, dropScratchDatabases } from '../../../__tests__/pg-scratch.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { DbSecretsVaultService } from '../../secrets-vault/index.js';

/**
 * A SHARED MANUAL KEEPS ITS SECRET-VARIABLE NAMESPACE AGAINST A PERSONAL ONE.
 *
 * A manual's name is the namespace the vault keys its secrets by, so two
 * manuals of one namespace cannot both be served. When one of them sits in a
 * shared plugin and the other in a personal plugin, the shared one is served,
 * whatever the file kinds, the folder order or which landed first; the
 * personal one is refused at its own path. Among shared manuals, and among
 * personal ones, the rules stand as they were.
 *
 * On the real scan over a real git repository (the personal-clash rule reads
 * git's history). Every name and value is made up.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

const SHARED = 'Plugins/team/tools/qa_zen.tool';
const SHARED_MCP = 'Plugins/team/mcp.json';
const OTHER_SHARED = 'Plugins/zeta/tools/qa_zen.tool';
/** Sorts BEFORE the shared plugin's folder. */
const PERSONAL_TOOL = 'Plugins/personal-aaa/software.bevel.hexis/tools/qa_zen.tool';
const PERSONAL_MCP = 'Plugins/personal-aaa/mcp.json';
const PERSONAL_PLUGIN = 'Plugins/personal-aaa/plugin.json';

const OWNER = 'aaa@x.eu';
const OWNER_ID = 'user-aaa';
/** A third person: reads the shared plugin, not the owner's personal folder. */
const THIRD = 'ccc@x.eu';

/** What a manual that lost a namespace clash is told: all of it. */
const CLASH_REASON =
  'this manual resolves to a secret-variable namespace another manual already uses, ' +
  'possibly one you cannot see — rename this one. Names differing only in `-` vs `_` share one namespace.';

const tool = (host: string, id = 'qa_zen') =>
  `---\nid: ${id}\ntype: http\nurl: https://${host}.example/utcp\nheaders:\n  Authorization: "Bearer \${API_KEY}"\n---\n`;
const mcpJson = (host: string, ...servers: string[]) =>
  JSON.stringify({
    mcpServers: Object.fromEntries(servers.map((n) => [n, { type: 'streamable-http', url: `https://${host}.example/mcp` }])),
  });

const readsOwnFolder = (email: string, p: string) => (p.startsWith('Plugins/personal-aaa/') ? email === OWNER : true);
const access: IAccessControl = {
  canRead: async (_w: string, email: string, p: string) => readsOwnFolder(email, p),
  canReadBatch: async (_w: string, email: string, paths: string[]) =>
    new Map(paths.map((p) => [p, readsOwnFolder(email, p)])),
} as unknown as IAccessControl;

/** The personal manuals the owner may write: an `mcp.json` server, and a `.tool` whose folder sorts first. */
const PERSONAL_KINDS = [
  {
    kind: 'an mcp.json server',
    path: PERSONAL_MCP,
    write: async (land: (rel: string, body: string) => Promise<void>) => {
      await land(PERSONAL_PLUGIN, JSON.stringify({ name: 'personal-aaa' }));
      await land(PERSONAL_MCP, mcpJson('personal', 'qa_zen'));
    },
  },
  {
    kind: 'a .tool that sorts first',
    path: PERSONAL_TOOL,
    write: async (land: (rel: string, body: string) => Promise<void>) => land(PERSONAL_TOOL, tool('personal')),
  },
] as const;

describe('a shared manual and a personal manual of one namespace', () => {
  let root: string;
  let repo: string;

  const workspaceService = {
    getOrCreateForBranch: async () => ({ id: wsId }),
    getWorkspacePath: async (id: string) => join(root, id),
    hasBootstrappedWorkspace: async () => false,
  } as unknown as WorkspaceService;

  const git = (args: string[]) =>
    execFileAsync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com',
        GIT_AUTHOR_DATE: '@1700000000 +0000', GIT_COMMITTER_DATE: '@1700000000 +0000',
      },
    });
  const land = async (rel: string, body: string) => {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), body);
    await git(['add', '--', rel]);
    await git(['commit', '-m', `add ${rel}`]);
  };

  const realGit = (): ToolManualHistorySource => {
    const g = realGitService(
      { getWorkspacePath: async (id: string) => join(root, id) } as unknown as WorkspaceService,
      realVersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    return { heldSince: g.heldSince.bind(g) };
  };
  const catalog = (history: ToolManualHistorySource = realGit()) => {
    const svc = realToolManualService({ workspaceService, accessControl: access, kb: testKbContext({ kbDirName: KB_DIR }) });
    svc.setHistory(history);
    return svc;
  };
  const served = async (svc: ToolManualService, email: string) =>
    (await svc.listAccessibleCatalog(email)).tools.map((t) => [t.name, t.path]);
  const reported = async (svc: ToolManualService, email: string) => (await svc.listAccessibleCatalog(email)).invalid;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tools-shared-namespace-'));
    repo = join(root, wsId, KB_DIR);
    await mkdir(repo, { recursive: true });
    await git(['init', '-b', DEFAULT_BRANCH]);
    await land('README.md', 'kb\n');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  describe.each(PERSONAL_KINDS)('the personal manual is $kind', (personal) => {
    describe.each([
      { order: 'the personal one landed first', personalFirst: true },
      { order: 'the shared one landed first', personalFirst: false },
    ])('$order', ({ personalFirst }) => {
      beforeEach(async () => {
        if (personalFirst) await personal.write(land);
        await land(SHARED, tool('shared'));
        if (!personalFirst) await personal.write(land);
      });

      test('the shared manual is served and the personal one is refused at its own path, naming nothing else', async () => {
        const svc = catalog();
        expect(await served(svc, OWNER)).toEqual([['qa_zen', SHARED]]);
        const told = await reported(svc, OWNER);
        expect(told.map((i) => i.path)).toEqual([personal.path]);
        expect(told[0]!.reason).toBe(CLASH_REASON);
      });

      test('a person who cannot read the personal folder still finds the shared manual, and nothing of the other', async () => {
        const svc = catalog();
        expect(await served(svc, THIRD)).toEqual([['qa_zen', SHARED]]);
        expect(await reported(svc, THIRD)).toEqual([]);
      });

      test('the owner is handed only the shared manual: for a call, for the connection test, for the setup listing', async () => {
        const svc = catalog();
        const templates = JSON.stringify(await svc.toManualCallTemplates(OWNER));
        expect(templates).toContain('shared.example');
        expect(templates).not.toContain('personal.example');

        const probe = await svc.probeTargetFor(OWNER, 'qa_zen');
        expect(probe).toMatchObject({ name: 'qa_zen', type: 'http', callTemplate: null });
        expect((await svc.getDetail(OWNER, 'qa_zen'))?.path).toBe(SHARED);

        // The variable's scope is the shared manual's declaration.
        expect(await svc.scopeOfVariable('qa__zen_API_KEY')).toBe('admin');
        expect((await svc.listAllSummaries()).filter((t) => t.name === 'qa_zen').map((t) => t.path)).toEqual([SHARED]);
      });
    });
  });

  test('a clash with a shared manual is settled without the history, which may be unreadable', async () => {
    await land(PERSONAL_TOOL, tool('personal'));
    await land(SHARED, tool('shared'));
    const svc = catalog({
      heldSince: async () => {
        throw new Error('git is unavailable');
      },
    });
    expect(await served(svc, OWNER)).toEqual([['qa_zen', SHARED]]);
    expect((await reported(svc, OWNER)).map((i) => [i.path, i.reason])).toEqual([[PERSONAL_TOOL, CLASH_REASON]]);
  });

  test('names that differ only in `-` vs `_` are one namespace, and the shared one keeps it', async () => {
    await land(PERSONAL_TOOL, tool('personal'));
    await land('Plugins/team/plugin.json', JSON.stringify({ name: 'team' }));
    await land(SHARED_MCP, mcpJson('shared', 'qa-zen'));
    const svc = catalog();
    expect(await served(svc, OWNER)).toEqual([['qa-zen', SHARED_MCP]]);
    expect(await served(svc, THIRD)).toEqual([['qa-zen', SHARED_MCP]]);
    expect((await reported(svc, OWNER)).map((i) => [i.path, i.reason])).toEqual([[PERSONAL_TOOL, CLASH_REASON]]);
  });

  describe.each(PERSONAL_KINDS)('a shared manual the parse refuses still holds its namespace (personal: $kind)', (personal) => {
    // Refused, but still saying which manual it is: a `.tool` whose type is
    // not one the parser accepts, an mcp.json server whose entry is not an object.
    const brokenShared = [
      { kind: 'a .tool', write: () => land(SHARED, '---\nid: qa_zen\ntype: nonsense\n---\n'), path: SHARED },
      {
        kind: 'an mcp.json server',
        write: async () => {
          await land('Plugins/team/plugin.json', JSON.stringify({ name: 'team' }));
          await land(SHARED_MCP, JSON.stringify({ mcpServers: { qa_zen: 'not an entry' } }));
        },
        path: SHARED_MCP,
      },
    ];
    test.each(brokenShared)('the shared one is $kind: nobody is served the namespace, the personal one is refused', async (shared) => {
      await shared.write();
      await personal.write(land);
      const svc = catalog();
      expect(await served(svc, OWNER)).toEqual([]);
      expect(await served(svc, THIRD)).toEqual([]);
      const told = await reported(svc, OWNER);
      expect(told.find((i) => i.path === personal.path)?.reason).toBe(CLASH_REASON);
      expect(JSON.stringify(await svc.toManualCallTemplates(OWNER))).not.toContain('personal.example');
      expect(await svc.probeTargetFor(OWNER, 'qa_zen')).toBeNull();
    });
  });

  describe('two shared manuals of one namespace, as before', () => {
    test('the mcp.json server is served before the .tool', async () => {
      await land(SHARED, tool('shared'));
      await land('Plugins/team/plugin.json', JSON.stringify({ name: 'team' }));
      await land(SHARED_MCP, mcpJson('server', 'qa_zen'));
      const svc = catalog();
      expect(await served(svc, THIRD)).toEqual([['qa_zen', SHARED_MCP]]);
      expect((await reported(svc, THIRD)).map((i) => i.path)).toEqual([SHARED]);
    });

    test('of two .tool files, the first in path order is served, whichever landed first', async () => {
      await land(OTHER_SHARED, tool('zeta'));
      await land(SHARED, tool('shared'));
      const svc = catalog();
      expect(await served(svc, THIRD)).toEqual([['qa_zen', SHARED]]);
      expect((await reported(svc, THIRD)).map((i) => i.path)).toEqual([OTHER_SHARED]);
    });
  });

  // The secret stored under the namespace, resolved by the real vault for the
  // personal manual's owner, with the variable's scope read from the real scan.
  describe.skipIf(!PG_ADMIN_URL)('the vault, asked by the personal owner', () => {
    afterAll(() => dropScratchDatabases(), PG_TEST_TIMEOUT);

    test.each(PERSONAL_KINDS)(
      'the shared value only ever fills the shared manual ($kind)',
      async (personal) => {
        await personal.write(land);
        await land(SHARED, tool('shared'));
        const svc = catalog();
        const { db, close } = await openMigratedScratchDb('shared_ns');
        try {
          const vault = new DbSecretsVaultService(db, Buffer.alloc(32, 7).toString('base64'), Date.now, (key) =>
            svc.scopeOfVariable(key),
          );
          await vault.putSharedStatic({ key: 'qa__zen_API_KEY', value: 'made-up-shared-value' });

          // The owner may use the shared manual, so the shared value is theirs to
          // resolve; the only manual of that namespace they are handed is the shared one.
          expect(await vault.resolve(OWNER_ID, 'qa__zen_API_KEY')).toBe('made-up-shared-value');
          const handed = (await svc.toManualCallTemplates(OWNER)).map((t) => JSON.stringify(t));
          const ofNamespace = handed.filter((t) => t.includes('"qa_zen"'));
          expect(ofNamespace).toHaveLength(1);
          expect(ofNamespace[0]).toContain('shared.example');
          expect(handed.join('\n')).not.toContain('personal.example');
        } finally {
          await close();
        }
      },
      PG_TEST_TIMEOUT,
    );
  });
});

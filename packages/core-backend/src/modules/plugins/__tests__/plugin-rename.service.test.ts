import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH, pluginDisplayNameOf, type AuthUser } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);

import type { WorkspaceService } from '../../workspace/index.js';
import { realAccessControl } from '../../../__tests__/real-access.js';
import { PushNeedsAgentResolutionError } from '../../../shared/domain-errors.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { KbPluginSource } from '../discovery/kb-plugin-source.js';
import { PluginRenameError, PluginRenameService } from '../plugin-rename.service.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf, withWorkingCopyReads } from '../../../__tests__/released-places.js';
import type { SpaceToDiscover } from '../discovery/plugin-source.js';

// The one walk of the checkout, with a switch that makes it report a hole —
// the way a folder it cannot list would — to every listener on it. The
// walk is injected, so the switch is a disk that lies, not a module mock:
// the real disk the shared fixture hands out, its walk wrapped.
const walkMock = { holeInTheWalk: false };
function holedDisk(): ReturnType<typeof realDisk> {
  const disk = realDisk();
  const walkKb = disk.walkKb.bind(disk);
  disk.walkKb = async (root, listeners, options) => {
    const result = await walkKb(root, listeners, options);
    // The hole is in the Plugins space, named from the walked folder.
    if (walkMock.holeInTheWalk && path.basename(root) === 'Plugins') {
      const err = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      for (const l of listeners) await l.onHole?.('Hidden', err);
      result.holes.push('Hidden');
    }
    return result;
  };
  return disk;
}

/**
 * Renaming over a real tree: the real resolver decides who may rename and
 * who still reads afterwards, real discovery finds the plugin, and the commit
 * driver is the only thing stubbed (it records what would land).
 */

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

const manager: AuthUser = { id: 'u-mia', email: 'mia@x.io', name: 'Mia' } as AuthUser;
const member: AuthUser = { id: 'u-sam', email: 'sam@x.io', name: 'Sam' } as AuthUser;

const GTM_RULES = '---\nread:\n  - everyone\n---\nread:\n  - Sam <sam@x.io>\nwrite:\n  - Mia <mia@x.io>\nowner:\n  - Mia <mia@x.io>\n';
const GTM_MANIFEST = '{\n  "name": "gtm",\n  "version": "1.0.0"\n}\n';
// The linked skill's grants, in BOTH spellings a knowledge base may hold:
// the folder's casing from before the manifest became the identity, and the
// identifier itself.
const DEPLOY_RULES = '---\n---\nread:\n  - plugin/GTM/read\nwrite:\n  - plugin/gtm/write\n';

describe('PluginRenameService', () => {
  let root: string;
  let repo: string;
  let commits: { summary: string; paths: string[] }[];
  let failNextCommit: Error | null;
  /** What each workspace-relative path last read as when it was committed — the driver's picture of the tree. */
  let committed: Map<string, string>;
  let failWriteMatching: string | null;
  let invalidated: number;
  let access: ReturnType<typeof realAccessControl>;
  let svc: PluginRenameService;

  // A seed is a committed file: what origin has before the rename runs.
  const write = async (rel: string, text: string) => {
    const abs = path.join(repo, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
    committed.set(`${KB_DIR}/${rel}`, text);
  };
  const read = (rel: string) => fs.readFile(path.join(repo, rel), 'utf-8');
  const manifest = async () => JSON.parse(await read('Plugins/GTM/plugin.json'));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-rename-'));
    repo = path.join(root, wsId, KB_DIR);
    commits = [];
    failNextCommit = null;
    failWriteMatching = null;
    committed = new Map();
    walkMock.holeInTheWalk = false;
    invalidated = 0;
    const workspaceStub = {
      getOrCreateForBranch: async () => ({ id: wsId }),
      getWorkspacePath: async (id: string) => path.join(root, id),
      readFile: async (id: string, rel: string) => fs.readFile(path.join(root, id, rel), 'utf-8'),
      writeFile: async (id: string, rel: string, text: string) => {
        if (failWriteMatching && rel.endsWith(failWriteMatching)) {
          failWriteMatching = null;
          throw new Error('disk full');
        }
        const abs = path.join(root, id, rel);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, text);
      },
      ensureRemotesFetched: async () => undefined,
    };
    const workspaceService = withWorkingCopyReads(workspaceStub, KB_DIR) as unknown as WorkspaceService;
    const driver = {
      commitChanges: async (_ws: string, _user: AuthUser, summary: string, paths: string[]) => {
        if (failNextCommit) {
          const err = failNextCommit;
          failNextCommit = null;
          throw err;
        }
        // Git's rule: a tree whose files all read as they were last committed
        // has nothing to commit, and the service is answered null.
        let changed = false;
        for (const p of paths) {
          const now = await fs.readFile(path.join(root, wsId, p), 'utf-8');
          if (now !== committed.get(p)) {
            changed = true;
            committed.set(p, now);
          }
        }
        if (!changed) return null;
        commits.push({ summary, paths });
        return { sha: 'c0ffee' } as never;
      },
    };

    await write('roles.yaml', 'roles:\n  Admin:\n    - admin@x.io\n');
    await write('access.md', '---\nwrite:\n  - Admin\n---\n');
    await write('Plugins/GTM/access.md', GTM_RULES);
    await write('Plugins/GTM/plugin.json', GTM_MANIFEST);
    // A scope Mia edits, holding the skill GTM is granted on.
    await write('Skills/Eng/access.md', '---\n---\nwrite:\n  - Mia <mia@x.io>\n');
    await write('Skills/Eng/deploy/access.md', DEPLOY_RULES);
    await write('Skills/Eng/deploy/SKILL.md', '---\ndescription: Ship it.\n---\n');

    access = realAccessControl(workspaceService, KB_DIR, realDisk());
    const disk = holedDisk();
    svc = new PluginRenameService(
      workspaceService,
      driver,
      access,
      access.fixture.live,
      () => access.fixture.theSpaces(),
      releasedPlacesOf(testKbContext({ kbDirName: KB_DIR })),
      new KbPluginSource(disk, testKbContext({ kbDirName: KB_DIR })),
      testKbContext({ kbDirName: KB_DIR }),
      undefined,
      () => {
        invalidated += 1;
      },
    );
  });

  /** The ids of the plugins the rules know, sorted. */
  const pluginIds = async (): Promise<string[]> => (await access.fixture.live.snapshot()).plugins.map((p) => p.plugin).sort();
  /** Sam reads the linked skill through the plugin's read group, and Mia writes it. */
  const expectSameHolders = async (): Promise<void> => {
    expect(await access.canRead(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
    expect(await access.canWrite(wsId, member.email, 'Skills/Eng/deploy/SKILL.md')).toBe(false);
    expect(await access.canWrite(wsId, manager.email, 'Skills/Eng/deploy/SKILL.md')).toBe(true);
  };
  /** A service over a discovery that reports a folder it could not read. */
  const overHole = (): PluginRenameService => {
    const real = new KbPluginSource(realDisk(), testKbContext({ kbDirName: KB_DIR }));
    return new PluginRenameService(
      withWorkingCopyReads({ getWorkspacePath: async (id: string) => path.join(root, id) }, KB_DIR) as unknown as WorkspaceService,
      { commitChanges: async () => { throw new Error('must not commit'); } },
      access,
      access.fixture.live,
      () => access.fixture.theSpaces(),
      releasedPlacesOf(testKbContext({ kbDirName: KB_DIR })),
      {
        dialect: 'kb',
        discover: async (dir: string, space: SpaceToDiscover) => ({ ...(await real.discover(dir, space)), unreadable: ['Plugins/Hidden'] }),
      } as never,
      testKbContext({ kbDirName: KB_DIR }),
    );
  };
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it('refuses to claim a name against a listing with a hole in it — an unreadable folder may hold that very plugin', async () => {
    // Discovery as the walker reports it when a folder exists but could not
    // be read: the plugins it did see, plus the hole.
    await expect(overHole().rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toMatchObject({
      status: 503,
      payload: { kind: 'incomplete-discovery', unreadable: ['Plugins/Hidden'] },
    });
    expect(await read('Plugins/GTM/plugin.json')).toBe(GTM_MANIFEST);
    expect(await pluginIds()).toEqual(['gtm']);
    await expectSameHolders();
  });

  it('a display-name change claims nothing, so a hole elsewhere does not stop it', async () => {
    walkMock.holeInTheWalk = true;
    await svc.rename(manager, 'gtm', { displayName: 'Go To Market' });
    expect((await manifest()).displayName).toBe('Go To Market');
    expect(commits).toHaveLength(1);
    // The same hole still refuses an identifier change.
    await expect(svc.rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toMatchObject({ status: 503 });
  });

  it('tells a NON-manager nothing about the tree — a holed discovery is still just "unknown plugin" to them', async () => {
    const refusal = await overHole().rename(member, 'gtm', { name: 'go-to-market' }).catch((e: unknown) => e);
    expect(refusal).toMatchObject({ status: 404, payload: { kind: 'unknown-plugin' } });
    expect(JSON.stringify(refusal)).not.toContain('Hidden');
  });

  it('renames the identifier: the manifest in one commit, and every rule that names the plugin keeps naming it', async () => {
    await expectSameHolders();

    const result = await svc.rename(manager, 'gtm', { name: 'go-to-market' });
    // The fixture's manifest carries no `displayName`: it predates the boot
    // backfill, which would not have left it this way either — the folder
    // `GTM` and the identifier `gtm` differ, so the step would have recorded
    // the folder's spelling. With the field absent, the plugin is called by
    // its identifier, and the new identifier is what it is now called.
    // Nothing here reads `Plugins/GTM`.
    expect(result).toEqual({ name: 'go-to-market', displayName: 'go-to-market' });

    // The manifest keeps everything else it had, and gains the field every
    // write path persists.
    expect(await manifest()).toEqual({ name: 'go-to-market', version: '1.0.0', displayName: 'go-to-market' });
    // No rules file is rewritten: the commit holds the manifest alone.
    expect(await read('Skills/Eng/deploy/access.md')).toBe(DEPLOY_RULES);
    expect(commits).toEqual([{ summary: 'Rename plugin gtm to go-to-market', paths: [`${KB_DIR}/Plugins/GTM/plugin.json`] }]);
    // The point of it all: the same people hold the same verbs under the new name.
    await expectSameHolders();
    expect(await pluginIds()).toEqual(['go-to-market']);
    expect((await access.kbPrincipals(wsId)).plugins).toEqual([{ name: 'go-to-market', folder: 'Plugins/GTM' }]);
    expect(invalidated).toBe(1);
    // The old name now names nothing: it cannot be granted to, and the new one can.
    const grant = (plugin: string) =>
      access.mutation().grant(wsId, 'folder', 'Skills/Eng', 'read', { kind: 'role', role: `plugin/${plugin}/read` }, { userId: manager.id });
    await expect(grant('gtm')).rejects.toMatchObject({ status: 404, payload: { kind: 'unknown-principal' } });
    await expect(grant('go-to-market')).resolves.toMatchObject({ changed: true });
  });

  it('changes the display name without touching a single grant, and stores it whatever it equals', async () => {
    await svc.rename(manager, 'gtm', { displayName: '  Go To Market ' });
    expect(await manifest()).toEqual({ name: 'gtm', version: '1.0.0', displayName: 'Go To Market' });
    expect(await pluginIds()).toEqual(['gtm']);
    await expectSameHolders();
    expect(commits).toEqual([{ summary: 'Rename plugin gtm: display name', paths: [`${KB_DIR}/Plugins/GTM/plugin.json`] }]);

    // Equal to the FOLDER's spelling: stored all the same. The field used to
    // be deleted here, which handed the folder's spelling back the job of
    // saying what the plugin is called.
    const toFolder = await svc.rename(manager, 'gtm', { displayName: 'GTM' });
    expect(await manifest()).toEqual({ name: 'gtm', version: '1.0.0', displayName: 'GTM' });
    expect(toFolder).toMatchObject({ name: 'gtm', displayName: 'GTM' });

    // Equal to the IDENTIFIER: stored too, and the identifier is untouched.
    const toIdentifier = await svc.rename(manager, 'gtm', { displayName: 'gtm' });
    expect(await manifest()).toEqual({ name: 'gtm', version: '1.0.0', displayName: 'gtm' });
    expect(toIdentifier).toMatchObject({ name: 'gtm', displayName: 'gtm' });

    // Blanked: the field is never DELETED — it falls back to the identifier,
    // which is what the plugin is then called, and every reader sees the same.
    const blanked = await svc.rename(manager, 'gtm', { displayName: '   ' });
    expect(await manifest()).toEqual({ name: 'gtm', version: '1.0.0', displayName: 'gtm' });
    expect(blanked).toMatchObject({ name: 'gtm', displayName: 'gtm' });
  });

  it('round-trips a display name: what comes back is what the file holds, and what every reader then says', async () => {
    for (const typed of ['Go To Market', 'GTM', 'gtm', '  Sales & Marketing  ']) {
      const result = await svc.rename(manager, 'gtm', { displayName: typed });
      expect(result.displayName).toBe(typed.trim());
      expect((await manifest()).displayName).toBe(typed.trim());
      // The identifier never moves with a display-name edit.
      expect(result.name).toBe('gtm');
      expect(await pluginIds()).toEqual(['gtm']);
      // The three answers that must never diverge: the rename's, the
      // discovery source's, and the shared reader's over the file itself.
      const { plugins } = await new KbPluginSource(realDisk(), testKbContext({ kbDirName: KB_DIR })).discover(repo, { folder: 'Plugins' });
      const found = plugins.find((p) => p.folder === 'Plugins/GTM')!;
      expect([found.name, found.displayName]).toEqual([result.name, result.displayName]);
      expect(pluginDisplayNameOf(JSON.parse(await read('Plugins/GTM/plugin.json')))).toBe(result.displayName);
    }
  });

  it('carries a stored display name through an identifier change, and never the identifier it stopped being', async () => {
    await svc.rename(manager, 'gtm', { displayName: 'Go To Market' });
    const result = await svc.rename(manager, 'gtm', { name: 'go-to-market' });
    expect(result).toMatchObject({ name: 'go-to-market', displayName: 'Go To Market' });
    expect(await manifest()).toEqual({ name: 'go-to-market', version: '1.0.0', displayName: 'Go To Market' });
  });

  it('changes both at once, and the answer is what the file holds', async () => {
    const result = await svc.rename(manager, 'gtm', { name: 'go-to-market', displayName: '  Go To Market  ' });
    expect(result).toMatchObject({ name: 'go-to-market', displayName: 'Go To Market' });
    expect(await manifest()).toEqual({ name: 'go-to-market', version: '1.0.0', displayName: 'Go To Market' });
  });

  it('judges only a NEW identifier: a plugin whose manifest already wears the reserved prefix can still change its display name', async () => {
    // Hand-written before the rule existed; the folder is not a personal shelf.
    await write('Plugins/Legacy/plugin.json', '{"name":"personal-legacy"}');
    await write('Plugins/Legacy/access.md', GTM_RULES);
    await svc.rename(manager, 'personal-legacy', { displayName: 'Legacy Team' });
    expect(JSON.parse(await read('Plugins/Legacy/plugin.json'))).toEqual({ name: 'personal-legacy', displayName: 'Legacy Team' });
    // Moving it to ANOTHER reserved name is still refused; moving it out of the namespace is fine.
    await expect(svc.rename(manager, 'personal-legacy', { name: 'personal-other' })).rejects.toMatchObject({ payload: { kind: 'bad-name' } });
    await svc.rename(manager, 'personal-legacy', { name: 'legacy' });
    expect(JSON.parse(await read('Plugins/Legacy/plugin.json')).name).toBe('legacy');
  });

  it('is fail-closed: a member, an unknown name, and the folder spelled as a name all get the same 404', async () => {
    for (const [user, name] of [
      [member, 'gtm'],
      [manager, 'ghost'],
      [manager, 'GTM'],
    ] as const) {
      await expect(svc.rename(user, name, { name: 'x' })).rejects.toMatchObject({ status: 404, payload: { kind: 'unknown-plugin' } });
    }
    expect(commits).toEqual([]);
  });

  it('refuses an identifier that is not one, a personal one, or one already taken — writing nothing', async () => {
    await write('Plugins/Ops/plugin.json', '{"name":"ops"}');
    await write('Plugins/Ops/access.md', GTM_RULES);
    for (const [name, kind] of [
      ['Sales Team', 'bad-name'],
      ['sales--team', 'bad-name'],
      ['personal-mia', 'bad-name'],
      // The folder every personal plugin sits in: reserved too.
      ['personal', 'bad-name'],
      // Kebab-case but longer than the slug the marketplace keys on: not its own slug.
      [`${'a'.repeat(60)}-${'b'.repeat(10)}`, 'bad-name'],
      ['ops', 'name-taken'],
    ] as const) {
      await expect(svc.rename(manager, 'gtm', { name })).rejects.toMatchObject({ payload: { kind } });
    }
    expect(await read('Plugins/GTM/plugin.json')).toBe(GTM_MANIFEST);
    expect(commits).toEqual([]);
  });

  it('a grant in a folder the caller cannot write does not stop the rename, and keeps naming the plugin', async () => {
    // Only admins write there. The rule points at the plugin, so nothing in that folder changes.
    await write('KnowledgeBase/Notes/access.md', '---\n---\nread:\n  - plugin/gtm/read\n');
    await write('KnowledgeBase/Notes/Page.md', '# Page\n');
    expect(await access.canWrite(wsId, manager.email, 'KnowledgeBase/Notes')).toBe(false);
    expect(await access.canRead(wsId, member.email, 'KnowledgeBase/Notes/Page.md')).toBe(true);

    await svc.rename(manager, 'gtm', { name: 'go-to-market' });
    expect(await access.canRead(wsId, member.email, 'KnowledgeBase/Notes/Page.md')).toBe(true);
    expect(await access.canWrite(wsId, manager.email, 'KnowledgeBase/Notes')).toBe(false);
  });

  it('puts the manifest and the name back when the commit is refused, so a retry starts from what origin has', async () => {
    failNextCommit = new Error('push refused');
    await expect(svc.rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toThrow('push refused');
    expect(await read('Plugins/GTM/plugin.json')).toBe(GTM_MANIFEST);
    expect(await pluginIds()).toEqual(['gtm']);
    await expectSameHolders();
    expect(invalidated).toBe(0);

    await svc.rename(manager, 'gtm', { name: 'go-to-market' });
    expect((await manifest()).name).toBe('go-to-market');
    expect(await pluginIds()).toEqual(['go-to-market']);
  });

  it('a name is taken by SLUG: a bundle spelled "Sales Team" already holds sales-team', async () => {
    await write('Plugins/Ext/plugin.bundle.json', '{"name":"Sales Team"}');
    await expect(svc.rename(manager, 'gtm', { name: 'sales-team' })).rejects.toMatchObject({
      status: 409,
      payload: { kind: 'name-taken' },
    });
    expect(commits).toEqual([]);
  });

  it('a folder it cannot list stops the rename before a byte is written', async () => {
    walkMock.holeInTheWalk = true;
    // The same refusal as a discovery hole — a 503 naming the folder, never a raw errno.
    await expect(svc.rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toMatchObject({
      status: 503,
      payload: { kind: 'incomplete-discovery', unreadable: ['Plugins/Hidden'] },
    });
    expect(await read('Plugins/GTM/plugin.json')).toBe(GTM_MANIFEST);
    expect(await pluginIds()).toEqual(['gtm']);
    expect(commits).toEqual([]);
  });

  it('puts the name back when the manifest cannot be written', async () => {
    failWriteMatching = 'Plugins/GTM/plugin.json';
    await expect(svc.rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toThrow('disk full');
    expect(await read('Plugins/GTM/plugin.json')).toBe(GTM_MANIFEST);
    expect(await pluginIds()).toEqual(['gtm']);
    await expectSameHolders();
    expect(commits).toEqual([]);
  });

  it('leaves a rename that COMMITTED but could not push alone — the recovery flow owns that state', async () => {
    failNextCommit = new PushNeedsAgentResolutionError(DEFAULT_BRANCH, 'Plugins/GTM/plugin.json', 'rejected', 'n/a');
    await expect(svc.rename(manager, 'gtm', { name: 'go-to-market' })).rejects.toBeInstanceOf(PushNeedsAgentResolutionError);
    // Restoring the old bytes here would stack an uncommitted inverse on a
    // real commit; the working tree stays as the commit left it — and since
    // it changed, the caches keyed on the old identity are dropped as on success.
    expect((await manifest()).name).toBe('go-to-market');
    expect(await pluginIds()).toEqual(['go-to-market']);
    expect(invalidated).toBe(1);
    await expectSameHolders();
  });

  it('changes no bytes when the manifest already reads as the rename writes it — a clean tree, nothing to commit', async () => {
    // The manifest already reads exactly as the rename will write it.
    const asWritten = `${JSON.stringify({ name: 'gtm', version: '1.0.0', displayName: 'GTM' }, null, 2)}\n`;
    await write('Plugins/GTM/plugin.json', asWritten);
    await svc.rename(manager, 'gtm', { displayName: 'GTM' });
    expect(await read('Plugins/GTM/plugin.json')).toBe(asWritten);
    expect(commits).toEqual([]);
  });

  it('will not rename a plugin read from an external format — that repository owns its name', async () => {
    await write('Plugins/Ext/plugin.bundle.json', '{"name":"ext"}');
    await write('Plugins/Ext/access.md', GTM_RULES);
    await expect(svc.rename(manager, 'ext', { name: 'ext-2' })).rejects.toBeInstanceOf(PluginRenameError);
    await expect(svc.rename(manager, 'ext', { name: 'ext-2' })).rejects.toMatchObject({ status: 409, payload: { kind: 'read-only' } });
  });
});


import { describe, it, expect, vi } from 'vitest';
const DEFAULT_BRANCH = testKbContext().landingBranch;
import { FileChangeNotifier } from '../../modules/kb-fs/file-change-notifier.js';
import { VersionControlEventBus } from '../../modules/version-control/index.js';
import { registerCatalogCacheInvalidation } from '../catalog-cache-invalidation.js';
import { testKbContext } from '../../__tests__/kb-context.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';
import { spaceHolding, type SpaceView } from '../../modules/spaces/space-paths.js';
import { repositoryKeyOfBranch } from '../../shared/workspace-id.js';

const KB_DIR = 'knowledge-base';

const view = (name: string, repositoryKey: string, folder: string, app: SpaceView['app']): SpaceView => ({
  id: `id-${name}`, app, name, kind: 'space', ownerUserId: null, repositoryKey, folder, formerNames: [],
} as SpaceView);
/**
 * A deployment from before spaces (the first repository's `Plugins/`,
 * `Skills/` and `KnowledgeBase/`) plus a repository `docs` (default
 * branch `trunk`) holding a Skills & Tools space `tools/` and a Knowledge
 * space `wiki/`.
 */
const SPACES: SpaceView[] = [
  view('Plugins', 'primary', 'Plugins', 'skills'),
  view('Skills', 'primary', 'Skills', 'skills'),
  view('KnowledgeBase', 'primary', 'KnowledgeBase', 'knowledge'),
  view('Tools', 'docs', 'tools', 'skills'),
  view('Wiki', 'docs', 'wiki', 'knowledge'),
];
/** As the composition root wires it, over `SPACES`. */
const inSkillsSpace = (branch: string, workspacePath: string): boolean => {
  const below = workspacePath.startsWith(`${KB_DIR}/`) ? workspacePath.slice(KB_DIR.length + 1) : null;
  return below !== null && spaceHolding(SPACES, repositoryKeyOfBranch(branch), below)?.app === 'skills';
};

const USER = {
  id: 'u1',
  email: 'someone@example.com',
  name: 'Someone',
} as unknown as Parameters<Parameters<FileChangeNotifier['onFilesChanged']>[0]>[0]['byUser'];

function setup() {
  const eventBus = new VersionControlEventBus();
  const fileChangeNotifier = new FileChangeNotifier();
  // `invalidateLocal`: the listeners run on every server-worker for each
  // change, so each drops its own copies. `invalidate` (which also tells the
  // other workers) must NOT be what they call, or every worker would tell
  // every other to drop again; the spies below show it is never called.
  const catalogs = [
    { invalidateLocal: vi.fn(), invalidate: vi.fn() },
    { invalidateLocal: vi.fn(), invalidate: vi.fn() },
    { invalidateLocal: vi.fn(), invalidate: vi.fn() },
  ];
  const kb = testKbContext({ kbDirName: KB_DIR });
  kb.applyRepositories(new Map([['docs', 'trunk'], ['notes', 'trunk']]));
  let learned = () => {};
  const off = registerCatalogCacheInvalidation({
    eventBus,
    fileChangeNotifier,
    kb,
    catalogs,
    inSkillsSpace,
    holdsSkillsSpace: (branch) => SPACES.some((space) => space.app === 'skills' && space.repositoryKey === repositoryKeyOfBranch(branch)),
    repositories: {
      onLoaded: (listener) => {
        learned = listener;
        return () => {
          learned = () => {};
        };
      },
    },
  });
  /** How many times EVERY catalog was dropped — they are only ever dropped together. */
  const drops = () => {
    for (const c of catalogs) expect(c.invalidate).not.toHaveBeenCalled();
    const counts = catalogs.map((c) => c.invalidateLocal.mock.calls.length);
    expect(new Set(counts).size).toBe(1);
    return counts[0];
  };
  return { eventBus, fileChangeNotifier, drops, off, repositoriesLoaded: () => learned() };
}

describe('registerCatalogCacheInvalidation', () => {
  describe('commit-time (FileChangeNotifier)', () => {
    it('drops the catalogs when a default-branch commit touches Plugins/', () => {
      const { fileChangeNotifier, drops } = setup();
      fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: DEFAULT_BRANCH,
        paths: [`${KB_DIR}/Plugins/Engineering/coding/SKILL.md`],
        byUser: USER,
      });
      expect(drops()).toBe(1);
    });

    /**
     * The four files a released catalog is MADE of. A commit touching any of
     * them has to drop the caches at once — the agent tester's report was a
     * valid `.tool` that stayed absent and uncallable until the connection was
     * recreated, and each of these declares tools or skills the same way.
     */
    it.each([
      ['a `.tool` manual', `${KB_DIR}/Plugins/Everyone/software.bevel.hexis/tools/serper.tool`],
      ['an mcp.json', `${KB_DIR}/Plugins/Everyone/mcp.json`],
      ['a plugin.json', `${KB_DIR}/Plugins/Everyone/plugin.json`],
      ['a SKILL.md under a plugin', `${KB_DIR}/Plugins/Everyone/skills/rfi/SKILL.md`],
      ['a SKILL.md under the shared root', `${KB_DIR}/Skills/Ops/rfi/SKILL.md`],
    ])('drops the catalogs when a default-branch commit touches %s', (_what, path) => {
      const { fileChangeNotifier, drops } = setup();
      fileChangeNotifier.emit({ workspaceId: 'ws', branch: DEFAULT_BRANCH, paths: [path], byUser: USER });
      expect(drops()).toBe(1);
    });

    /**
     * A REMOVAL is the same signal as an addition: the notifier reports the
     * paths a commit touched, and a deleted manual is one of them. Without
     * this the removed tool stays listed — and callable — for a full TTL.
     */
    it('drops them for a removal, which reaches here as the same touched path', () => {
      const { fileChangeNotifier, drops } = setup();
      fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: DEFAULT_BRANCH,
        paths: [`${KB_DIR}/Plugins/Everyone/software.bevel.hexis/tools/retired.tool`],
        byUser: USER,
      });
      expect(drops()).toBe(1);
    });

    /** One drop per commit, whichever of its paths qualified. */
    it('drops them once for a batch that touches several catalog files', () => {
      const { fileChangeNotifier, drops } = setup();
      fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: DEFAULT_BRANCH,
        paths: [
          `${KB_DIR}/KnowledgeBase/Note.md`,
          `${KB_DIR}/Plugins/Everyone/mcp.json`,
          `${KB_DIR}/Plugins/Everyone/plugin.json`,
        ],
        byUser: USER,
      });
      expect(drops()).toBe(1);
    });

    describe('drops for a Skills & Tools space and not for a Knowledge space, in every repository alike', () => {
      const cases: Array<[string, string, string, number]> = [
        ['a Skills space of the first repository', DEFAULT_BRANCH, `${KB_DIR}/Skills/coding/SKILL.md`, 1],
        ['a Knowledge space of the first repository', DEFAULT_BRANCH, `${KB_DIR}/KnowledgeBase/Note.md`, 0],
        ['a Skills space of another repository', '~docs~trunk', `${KB_DIR}/tools/x/y.tool`, 1],
        ['a Knowledge space of another repository', '~docs~trunk', `${KB_DIR}/wiki/Note.md`, 0],
        ['a path of another repository in no space', '~docs~trunk', `${KB_DIR}/README.md`, 0],
        ['a Skills space of another repository, on a draft', '~docs~alice/x', `${KB_DIR}/tools/x/y.tool`, 0],
        // `Skills/` is a Skills space of the FIRST repository only: in docs it is nothing.
        ["the first repository's Skills folder name, in another repository", '~docs~trunk', `${KB_DIR}/Skills/a/SKILL.md`, 0],
      ];
      for (const [what, branch, path, expected] of cases) {
        it(what, () => {
          const { fileChangeNotifier, drops } = setup();
          fileChangeNotifier.emit({ workspaceId: 'ws', branch, paths: [path], byUser: USER });
          expect(drops()).toBe(expected);
        });
      }
    });

    it('ignores commits on other branches, and commits outside Plugins/', () => {
      const { fileChangeNotifier, drops } = setup();
      fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: 'feature/x',
        paths: [`${KB_DIR}/Plugins/Engineering/coding/SKILL.md`],
        byUser: USER,
      });
      fileChangeNotifier.emit({
        workspaceId: 'ws',
        branch: DEFAULT_BRANCH,
        paths: [`${KB_DIR}/KnowledgeBase/Note.md`],
        byUser: USER,
      });
      expect(drops()).toBe(0);
    });
  });

  describe("the default branch's tree changed", () => {
    /**
     * The bug this exists for: approving a proposed skill closed its change
     * request (so it left the pending shelf at once) while the released catalog
     * kept serving its pre-merge scan, and the card vanished from the library
     * until the TTL ran out.
     *
     * One test, because the subscriber sees ONE signal: the merge reaches here
     * as the `fs-tree-changed` its post-merge pull emits, exactly as a
     * working-tree write does — NOT as a `change-request-merged` special
     * case. That a pull of the default workspace actually emits this event
     * (only after it resolves, and only when it changed the tree's content) is the emitter's
     * own contract, pinned in version-control.service.releaseLock.test.ts under
     * "the tree-change announcement".
     */
    it('drops the catalogs when the default tree changes (write or post-merge pull alike)', () => {
      const { eventBus, drops } = setup();
      eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: DEFAULT_BRANCH });
      expect(drops()).toBe(1);
    });

    it('keeps them when the tree that changed belongs to a repository with no Skills & Tools space', () => {
      const { eventBus, drops } = setup();
      eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: '~notes~trunk' });
      expect(drops()).toBe(0);
      eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: '~docs~trunk' });
      expect(drops()).toBe(1);
    });

    it('drops them when the repositories are read again, until it is switched off', () => {
      const { repositoriesLoaded, drops, off } = setup();
      repositoriesLoaded();
      expect(drops()).toBe(1);
      off();
      repositoriesLoaded();
      expect(drops()).toBe(1);
    });

    it('drops them when a diverged workspace is reconciled', () => {
      const { eventBus, drops } = setup();
      eventBus.emit({ kind: 'git-sync-recovered', workspaceId: 'ws', branch: DEFAULT_BRANCH });
      expect(drops()).toBe(1);
    });

    it('ignores both events on another branch', () => {
      const { eventBus, drops } = setup();
      eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: 'feature/x' });
      eventBus.emit({ kind: 'git-sync-recovered', workspaceId: 'ws', branch: 'feature/x' });
      expect(drops()).toBe(0);
    });

    it('drops them BEFORE the event reaches a browser session', () => {
      const { eventBus, drops } = setup();
      const seenAtPush: number[] = [];
      eventBus.subscribe({
        sessionId: 's1',
        userId: 'u1',
        // `fs-tree-changed` is workspace-scoped, so a session only receives
        // it while watching that workspace.
        getFocusedWorkspaceIds: () => ['ws'],
        // The browser reloads the library off this event; if the caches were
        // still warm here, the reload would re-read the stale catalog.
        push: () => seenAtPush.push(drops()),
      });
      eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: DEFAULT_BRANCH });
      expect(seenAtPush).toEqual([1]);
    });

    it('does not drop them when a merge fails', () => {
      const { eventBus, drops } = setup();
      eventBus.emit({
        kind: 'change-request-merge-failed',
        forUserId: 'u1',
        number: 42,
        reason: 'conflicts',
        conflicts: true,
      });
      expect(drops()).toBe(0);
    });
  });

  it('with several server-workers, a change on one drops the catalogs of every one, once each', async () => {
    const hub = new MemorySignalHub();
    const worker = (name: string) => {
      const signal = hub.join(name);
      const eventBus = new VersionControlEventBus(signal);
      const fileChangeNotifier = new FileChangeNotifier(signal);
      const catalog = { invalidateLocal: vi.fn() };
      registerCatalogCacheInvalidation({
        eventBus,
        fileChangeNotifier,
        kb: testKbContext({ kbDirName: KB_DIR }),
        catalogs: [catalog],
      });
      return { eventBus, fileChangeNotifier, catalog };
    };
    const a = worker('a');
    const b = worker('b');

    // A commit lands on worker a.
    a.fileChangeNotifier.emit({
      workspaceId: 'ws',
      branch: DEFAULT_BRANCH,
      paths: [`${KB_DIR}/Skills/Ops/rfi/SKILL.md`],
      byUser: USER,
    });
    expect(a.catalog.invalidateLocal).toHaveBeenCalledTimes(1);
    expect(b.catalog.invalidateLocal).not.toHaveBeenCalled();
    await hub.settled();
    expect(b.catalog.invalidateLocal).toHaveBeenCalledTimes(1);

    // Bytes hit the default tree through worker b.
    b.eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: DEFAULT_BRANCH });
    await hub.settled();
    await hub.settled();
    expect(a.catalog.invalidateLocal).toHaveBeenCalledTimes(2);
    expect(b.catalog.invalidateLocal).toHaveBeenCalledTimes(2);
  });

  it('detaches every subscription on unsubscribe', () => {
    const { eventBus, fileChangeNotifier, drops, off } = setup();
    off();
    eventBus.emit({ kind: 'change-request-merged', number: 42 });
    eventBus.emit({ kind: 'fs-tree-changed', workspaceId: 'ws', branch: DEFAULT_BRANCH });
    fileChangeNotifier.emit({
      workspaceId: 'ws',
      branch: DEFAULT_BRANCH,
      paths: [`${KB_DIR}/Plugins/Engineering/coding/SKILL.md`],
      byUser: USER,
    });
    expect(drops()).toBe(0);
  });
});

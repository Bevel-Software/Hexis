import type { FileChangeNotifier } from '../modules/kb-fs/file-change-notifier.js';
import type { VersionControlEventBus } from '../modules/version-control/event-bus.js';
import type { KbContext } from '../shared/kb-context.js';

/**
 * A catalog that scans the DEFAULT branch's working tree and caches the result
 * behind a TTL — the skill catalog, the tool-manual catalog, the plugin index.
 * All three answer the same question ("what is released?") off the same folder,
 * so they go stale together and are dropped together.
 */
export interface InvalidatableCatalog {
  /**
   * Drop this server-worker's copy. The listeners below run on EVERY worker
   * for each change, so each drops its own and none tells the others (the
   * catalog's `invalidate` does that, for the code that changes something).
   */
  invalidateLocal(): void;
}

/**
 * Every way a released catalog can go stale, wired in one place.
 *
 * The TTL inside each catalog is a backstop, not the freshness mechanism: at a
 * minute wide it is far longer than the gap between "the user did the thing"
 * and "the user looks for the result". These three subscribers are what make
 * the next read see the change instead of the previous minute's answer.
 *
 * Returns an unsubscribe that detaches all three.
 */
export function registerCatalogCacheInvalidation(deps: {
  eventBus: VersionControlEventBus;
  fileChangeNotifier: FileChangeNotifier;
  /**
   * The KB folder inside the workspace (`paths` are workspace-relative), the
   * released branch, and the roots the catalogs read — read per event, never
   * captured: a deployment may rename the roots from the setup screen.
   */
  kb: Pick<KbContext, 'isDefaultBranch'>;
  catalogs: InvalidatableCatalog[];
  /**
   * Whether a workspace path of a default branch lies in a Skills & Tools
   * space. Absent (no space directory): any change to a default branch counts.
   */
  inSkillsSpace?: (branch: string, workspacePath: string) => boolean;
  /**
   * The space directory, when the deployment has one. Each server-worker
   * loads its own copy, and a space added, renamed, moved or archived changes
   * which folders the catalogs read and what their paths are called.
   */
  spaces?: { onLoaded(listener: () => void): () => void };
  /**
   * The repositories, when the deployment keeps them in its database. A
   * catalog leaves out a space whose repository has no default branch known
   * yet, so learning one is a change to what the catalogs read.
   */
  repositories?: { onLoaded(listener: () => void): () => void };
  /** Whether the repository of this default branch holds a Skills & Tools space. Absent: any of them counts. */
  holdsSkillsSpace?: (branch: string) => boolean;
}): () => void {
  const { eventBus, fileChangeNotifier, kb, catalogs } = deps;
  // Both listeners below have the `every-worker` audience: each server-worker
  // hears every change and drops ITS OWN copies here. Announcing the drop as
  // well would have every worker tell every other to drop again.
  const invalidateAll = () => {
    // The read gate the catalogs are filtered through is not dropped here: a
    // write's bytes reach it as `file-changed` (`registerAccessChangeReports`),
    // a commit's paths from `GitService.landed`, and a pull, reset, sync or
    // recovery as the head's move (`headMoved`).
    for (const c of catalogs) c.invalidateLocal();
  };

  // Subscriber A — COMMIT-time freshness: a committed change drops the affected
  // caches immediately instead of waiting out their TTLs. The catalogs are
  // global but read the DEFAULT branch only, so only default-branch changes
  // under their folders matter. (The kb-graph id-index invalidation that used
  // to live here is registered by the enterprise overlay, next to the kb-graph
  // service it belongs to — the caches are independent, so the split preserves
  // behavior.)
  const offFiles = fileChangeNotifier.onFilesChanged(({ branch, paths }) => {
    // The catalogues read the default branch of each repository, and only
    // what lies in a Skills & Tools space: skills, tools, the plugin index
    // and the link index. One touch check drives every cache. An access
    // grant lands as a change to an `access.md` there, so this is also what
    // makes a newly granted plugin or link unlock within one round-trip
    // instead of one TTL. A change to a Knowledge space drops nothing.
    if (!kb.isDefaultBranch(branch)) return;
    const inSkillsSpace = deps.inSkillsSpace;
    if (!inSkillsSpace || paths.some((p) => inSkillsSpace(branch, p))) invalidateAll();
    // Every server-worker keeps its own catalogs, so each drops its own.
  }, 'every-worker');

  // Subscriber B — the DEFAULT branch's tree changed under the catalogs.
  //
  // `fs-tree-changed` is emitted the moment bytes hit a working tree: by the
  // workspace routes when someone writes a file, and by `pullWorkspace` when a
  // pull rewrites the default workspace — a merge landing an approved skill,
  // the non-fast-forward recovery ladder, a plain sync from the remote. That
  // is deliberately ONE signal rather than one per occasion: the catalogs do
  // not care which path rewrote the tree, only that it is no longer the tree
  // they scanned. Enumerating the occasions instead (a subscriber for merges,
  // another for recoveries) left every path nobody had thought of yet serving
  // a stale catalog for a full TTL — which is exactly how the merge case got
  // missed.
  //
  // `git-sync-recovered` is the same fact arriving by the other road: a
  // workspace that had diverged from origin has been reconciled, so its tree
  // moved. The pull inside that recovery announces itself, but the recovery
  // can also complete by paths that do not run one, and a catalog left holding
  // a scan of the diverged tree is the failure this exists to prevent.
  const offEmit = eventBus.onEmit((event) => {
    if (event.kind !== 'fs-tree-changed' && event.kind !== 'git-sync-recovered') return;
    // Both events declare `branch`, so no `in` guard: the kind check above has
    // already narrowed the union to the two that carry one.
    // Any repository's default branch: the catalogues read each one that
    // holds a Skills & Tools space.
    if (!kb.isDefaultBranch(event.branch)) return;
    if (deps.holdsSkillsSpace && !deps.holdsSkillsSpace(event.branch)) return;
    invalidateAll();
  }, 'every-worker');

  // Subscriber C: the spaces themselves changed, or where they are kept.
  const offSpaces = deps.spaces?.onLoaded(invalidateAll);
  const offRepositories = deps.repositories?.onLoaded(invalidateAll);

  return () => {
    offSpaces?.();
    offRepositories?.();
    offFiles();
    offEmit();
  };
}

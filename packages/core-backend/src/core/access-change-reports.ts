import type { FileChangeNotifier } from '../modules/kb-fs/file-change-notifier.js';
import type { VersionControlEventBus } from '../modules/version-control/event-bus.js';
import type { KbContext } from '../shared/kb-context.js';

/**
 * The changes every branch's access model hears of without anyone calling it:
 * each file whose bytes landed (`file-changed`, emitted when a write's bytes
 * are on disk, and again when bytes taken back are restored) and each commit
 * landed (with every path it changed: a batch, a merge, a restore). Both run
 * on EVERY server-worker, so each applies the paths to its own models and
 * none tells the others. Reporting a path twice costs nothing: the model
 * reads a rule file as it is now, never a delta.
 *
 * Returns an unsubscribe that detaches both.
 */
export function registerAccessChangeReports(deps: {
  eventBus: VersionControlEventBus;
  fileChangeNotifier: FileChangeNotifier;
  /** The KB folder inside the workspace: the events' paths are workspace-relative, the model's repo-relative. */
  kb: Pick<KbContext, 'kbDirName'>;
  accessControl: { filesChangedLocal(workspaceId: string, repoRelativePaths: readonly string[]): void };
}): () => void {
  const { eventBus, fileChangeNotifier, kb, accessControl } = deps;
  const repoRelative = (paths: readonly string[]): string[] => {
    const prefix = `${kb.kbDirName}/`;
    return paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  };
  const offFiles = fileChangeNotifier.onFilesChanged(({ workspaceId, paths }) => {
    accessControl.filesChangedLocal(workspaceId, repoRelative(paths));
  }, 'every-worker');
  const offEmit = eventBus.onEmit((event) => {
    if (event.kind !== 'file-changed') return;
    accessControl.filesChangedLocal(event.workspaceId, repoRelative([event.path]));
  }, 'every-worker');
  return () => {
    offFiles();
    offEmit();
  };
}

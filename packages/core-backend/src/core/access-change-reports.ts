import type { VersionControlEventBus } from '../modules/version-control/event-bus.js';
import type { KbContext } from '../shared/kb-context.js';

/**
 * The bytes every branch's access model hears of without their writer
 * calling it: each file whose bytes landed in a working tree (`file-changed`,
 * emitted when a write's bytes are on disk, and again when bytes taken back
 * are restored). The listener runs on EVERY server-worker, so each applies
 * the path to its own models and none tells the others. A commit's paths are
 * reported by the git layer where it lands them (`GitService.landed`).
 * Reporting a path twice costs nothing: the model reads a rule file as it is
 * now, never a delta.
 *
 * Returns an unsubscribe.
 */
export function registerAccessChangeReports(deps: {
  eventBus: VersionControlEventBus;
  /** The KB folder inside the workspace: the events' paths are workspace-relative, the model's repo-relative. */
  kb: Pick<KbContext, 'kbDirName'>;
  accessControl: { filesChangedLocal(workspaceId: string, repoRelativePaths: readonly string[]): void };
}): () => void {
  const { eventBus, kb, accessControl } = deps;
  const prefix = `${kb.kbDirName}/`;
  return eventBus.onEmit((event) => {
    if (event.kind !== 'file-changed' || !event.path.startsWith(prefix)) return;
    accessControl.filesChangedLocal(event.workspaceId, [event.path.slice(prefix.length)]);
  }, 'every-worker');
}

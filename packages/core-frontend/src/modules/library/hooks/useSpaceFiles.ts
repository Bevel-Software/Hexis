import { useCallback, useEffect, useState } from 'react';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { checkoutRoot, findEntryByPath, getOrCreateWorkspace } from '../../workspace';
import { spaceRootPath, type ReachableSpace } from '../../spaces';

/** The files of a space kept in a repository of its own, as its branch holds them. */
export type SpaceFilesState =
  | { state: 'loading' }
  | { state: 'failed' }
  /** `root` is the workspace path of the space's folder. `folder` is that folder, or null when the branch has none yet. */
  | { state: 'ready'; root: string; folder: FileTreeEntry | null };

/**
 * Reads the files of a space on its own branch. Skills & Tools stays on the
 * first repository's workspace, so a space kept elsewhere is read beside it.
 * Read again when the space changes (a change, or the person came back to
 * the tab) and on `retry`.
 */
export function useSpaceFiles(space: ReachableSpace): SpaceFilesState & { retry(): void } {
  const [files, setFiles] = useState<SpaceFilesState>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getOrCreateWorkspace(space.defaultBranch)
      .then(({ workspace, fileTree }) => {
        if (cancelled) return;
        const checkout = checkoutRoot(fileTree, workspace.kbDirName);
        const root = spaceRootPath(space, workspace.kbDirName);
        const found = checkout ? (space.folder === '' ? checkout : findEntryByPath(checkout, root)) : null;
        setFiles({ state: 'ready', root, folder: found && found.type === 'directory' ? found : null });
      })
      .catch(() => {
        if (!cancelled) setFiles({ state: 'failed' });
      });
    return () => {
      cancelled = true;
    };
  }, [space, attempt]);

  const retry = useCallback(() => {
    setFiles({ state: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  return { ...files, retry };
}

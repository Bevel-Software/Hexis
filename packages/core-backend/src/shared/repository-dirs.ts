import path from 'node:path';
import { PRIMARY_REPOSITORY_KEY, isRepositoryKey, repositoryKeyOfWorkspaceId } from './workspace-id.js';

/**
 * Where each repository of a deployment lives on disk, and which repository a
 * folder belongs to.
 *
 * The first repository stays where it always was. Every other repository has
 * a folder of its own under {@link OTHER_REPOSITORIES_DIR}, named by its key.
 * A working copy, and every other folder kept per branch, is named by the
 * workspace id, and the id of a branch of another repository starts with
 * `~<key>~` (`workspace-id.ts`).
 *
 * So the repository a git command is for can be read from the folder it runs
 * in ({@link repositoryKeyOfDir}), which is how the git runner picks the
 * credential and turns branch references into git names without any caller
 * saying which repository it means.
 */

/** The folder, beside the first repository's, that holds every other repository by key. */
export const OTHER_REPOSITORIES_DIR = '.kb-repositories';

/**
 * The folder of the repository `repositoryKey`, given the first repository's
 * own folder (`…/.kb-repository/<kb dir>.git`): that folder for the first
 * repository, and `…/.kb-repositories/<key>/<kb dir>.git` for any other.
 */
export function repositoryDirOf(primaryRepositoryDir: string, repositoryKey: string): string {
  if (repositoryKey === PRIMARY_REPOSITORY_KEY) return primaryRepositoryDir;
  if (!isRepositoryKey(repositoryKey)) throw new Error(`"${repositoryKey}" is not a repository key`);
  const primary = path.resolve(primaryRepositoryDir);
  return path.join(path.dirname(path.dirname(primary)), OTHER_REPOSITORIES_DIR, repositoryKey, path.basename(primary));
}

/**
 * The key of the repository the folder `dir` belongs to: the one named after
 * {@link OTHER_REPOSITORIES_DIR} in its path, else the one a workspace id
 * among its segments names, else the first repository.
 */
export function repositoryKeyOfDir(dir: string): string {
  const segments = dir.split(/[\\/]+/);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]!;
    if (segment === OTHER_REPOSITORIES_DIR) {
      const key = segments[i + 1];
      if (key !== undefined && isRepositoryKey(key) && key !== PRIMARY_REPOSITORY_KEY) return key;
      continue;
    }
    if (segment.startsWith('~')) {
      const key = repositoryKeyOfWorkspaceId(segment);
      if (key !== PRIMARY_REPOSITORY_KEY) return key;
    }
  }
  return PRIMARY_REPOSITORY_KEY;
}

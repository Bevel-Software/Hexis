import path from 'node:path';
import { PRIMARY_REPOSITORY_KEY, isRepositoryKey, repositoryKeyOfWorkspaceId } from './workspace-id.js';

/**
 * Where each repository of a deployment lives on disk, and which repository a
 * folder belongs to.
 *
 * Every repository has a folder of its own under {@link OTHER_REPOSITORIES_DIR},
 * named by its key: one rule, the first repository included (it was moved
 * there from `.kb-repository/` at the first start of a release that has this).
 * A working copy, and every other folder kept per branch, is named by the
 * workspace id, which starts with `~<key>~` (`workspace-id.ts`).
 *
 * So the repository a git command is for can be read from the folder it runs
 * in ({@link repositoryKeyOfDir}), which is how the git runner picks the
 * credential and turns branch references into git names without any caller
 * saying which repository it means.
 */

/** The folder that holds every repository by key. */
export const OTHER_REPOSITORIES_DIR = '.kb-repositories';

/**
 * The folder of the repository `repositoryKey`, given the folder of any
 * repository of the deployment (`…/.kb-repositories/<a key>/<kb dir>.git`):
 * `…/.kb-repositories/<key>/<kb dir>.git`.
 */
export function repositoryDirOf(aRepositoryDir: string, repositoryKey: string): string {
  if (!isRepositoryKey(repositoryKey)) throw new Error(`"${repositoryKey}" is not a repository key`);
  const known = path.resolve(aRepositoryDir);
  return path.join(path.dirname(path.dirname(known)), repositoryKey, path.basename(known));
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
      if (key !== undefined && isRepositoryKey(key)) return key;
      continue;
    }
    const key = repositoryKeyOfWorkspaceId(segment);
    if (key !== '') return key;
  }
  return PRIMARY_REPOSITORY_KEY;
}

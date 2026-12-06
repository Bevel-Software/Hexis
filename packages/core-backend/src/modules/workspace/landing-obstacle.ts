import path from 'node:path';
import { assertNotGitInternals } from '../../shared/git-internals.js';
import { GitInternalsError } from '../../shared/domain-errors.js';
import { linkedAncestor } from '../../shared/no-link-below.js';
import type { StoreReadFiles } from './workspace.service.js';

/** The first link at or above `absolute` below `repoDir` in a draft's files, or null. */
async function linkedAncestorIn(files: StoreReadFiles, repoDir: string, absolute: string): Promise<string | null> {
  const rel = path.relative(repoDir, absolute);
  // Outside the repository only when it climbs out of it: a name that merely begins with two dots (`..notes`) is inside.
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  let at = repoDir;
  for (const part of rel.split(path.sep)) {
    at = path.join(at, part);
    const entry = await files.lstatOrNull(at);
    if (entry === null) return null;
    if (entry.isSymbolicLink()) return at;
  }
  return null;
}

/**
 * What stops bytes from landing at a workspace path, read from what is on disk
 * at and above it: a symbolic link on the way inside the repository (`link`,
 * the workspace path of the first one), or the repository's git folder, which
 * the path names or resolves into (`git-internals`).
 */
export type LandingObstacle = { kind: 'link'; link: string } | { kind: 'git-internals' };

/**
 * The ONE check of a landing target both archive doors ask: `unzipFile` and
 * `apply_file_upload`, each in the `check` it hands `LockingFilesystem.writeFiles`.
 * Its answer depends on what is on disk at and above the target, so it tells
 * whoever reads it what lies in the target's folders: it is asked only with
 * the target's lock held, after the lock's own write rule and read-before-write
 * have let the path through. Null when nothing stands in the way.
 */
export async function landingObstacle(
  workspaceDir: string,
  kbDirName: string,
  wsPath: string,
  /** For a draft with no checkout: its files (its commit with its saves), read in place of the disk. */
  files?: StoreReadFiles,
): Promise<LandingObstacle | null> {
  const absolute = path.resolve(workspaceDir, wsPath);
  try {
    await assertNotGitInternals(workspaceDir, wsPath, absolute, files);
  } catch (err) {
    if (err instanceof GitInternalsError) return { kind: 'git-internals' };
    throw err;
  }
  const link = files ? await linkedAncestorIn(files, path.join(workspaceDir, kbDirName), absolute) : await linkedAncestor(path.join(workspaceDir, kbDirName), absolute);
  return link === null ? null : { kind: 'link', link: path.relative(workspaceDir, link).replace(/\\/g, '/') };
}

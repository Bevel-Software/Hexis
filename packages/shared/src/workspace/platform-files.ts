import { reservedRootDirNames, type KbLayout } from './kb-layout.js';

/**
 * The file the platform reads as configuration, not content: `.bevelignore`,
 * which layers like `.gitignore` and so counts in any folder. Moving one
 * changes what the platform hides, so moves refuse it.
 *
 * `access.md` is not here: the platform writes it from the access rules,
 * and every surface refuses a change of it with its own sentence
 * (core-backend's `kb-fs/access-file.ts`). The agent guide is not here
 * either: the backend serves it from code, and a root `AGENTS.md` is the
 * organisation's own conventions page.
 */
export const PLATFORM_FILE_NAMES: readonly string[] = Object.freeze(['.bevelignore']);

const normalize = (path: string): string => path.replace(/^\.?\/+/, '').replace(/\/+$/, '');

const baseName = (path: string): string => {
  const trimmed = normalize(path);
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
};

/**
 * Whether the repository-relative `repoRelativePath` is a platform file.
 * Exact spelling, as the platform reads it. A caller on a case-insensitive
 * disk passes the path's on-disk spelling.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- every caller asks with its layout, as it asks the other questions here
export function isPlatformFile(repoRelativePath: string, _layout: KbLayout): boolean {
  return PLATFORM_FILE_NAMES.includes(baseName(repoRelativePath));
}

/** The one sentence every surface refuses a platform-file move with. */
export function platformFileRefusal(pathOrName: string): string {
  return `${baseName(pathOrName)} is a platform file and stays in its folder.`;
}

/**
 * The sentence a move is refused with when the DESTINATION would be a
 * platform file: a note renamed to `.bevelignore`. The other refusal keeps a
 * platform file where the platform reads it; this one keeps everything else
 * from becoming one.
 */
export function platformFileCreationRefusal(pathOrName: string): string {
  return `${baseName(pathOrName)} is a platform file name; a move cannot create a platform file.`;
}

/**
 * Whether `repoRelativeDir` is a folder the platform owns rather than content:
 * the repository root itself, or one of its reserved top-level folders.
 * Deleting or moving one takes a whole section of the knowledge base with it.
 * Exact spelling; a caller on a case-insensitive disk passes the path's
 * on-disk spelling.
 */
export function isPlatformFolder(repoRelativeDir: string, layout: KbLayout): boolean {
  const norm = normalize(repoRelativeDir);
  if (norm === '') return true;
  return !norm.includes('/') && reservedRootDirNames(layout).has(norm);
}

/** The sentence a delete or move of a platform folder is refused with. */
export function platformFolderRefusal(repoRelativeDir: string): string {
  const norm = normalize(repoRelativeDir);
  return norm === ''
    ? 'The repository root is a platform folder and cannot be moved or deleted.'
    : `${norm}/ is a platform folder and cannot be moved or deleted.`;
}

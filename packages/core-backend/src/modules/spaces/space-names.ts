import { MAX_NAME_BYTES } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { NODE_ADDRESS_ROOT, nodePathProblem } from '../nodes/index.js';

/** A space could not be made or changed as asked. `payload.kind` says which rule refused. */
export class SpaceRefusedError extends VersionControlDomainError {
  constructor(message: string, status: number, kind: string) {
    super(message, status, { kind });
    this.name = 'SpaceRefusedError';
  }
}

/** The first part of the path of a node outside any space (`Nodes/<Kind>/<id>`), so no space may take it. */
export const RESERVED_SPACE_NAME = NODE_ADDRESS_ROOT;

/**
 * What is wrong with `name` as the name of a space, or null when nothing is.
 * A space's name is the first part of every path into it, so it has no
 * slash, does not start with a dot, is not the reserved name, and is no
 * longer than any other part of a path may be.
 */
export function spaceNameProblem(name: string): string | null {
  if (name.trim() === '') return 'A space needs a name.';
  if (name !== name.trim()) return 'A space name cannot start or end with a space.';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return 'A space name cannot contain a control character.';
  if (name.includes('/') || name.includes('\\')) return 'A space name cannot contain a slash.';
  if (name.startsWith('.')) return 'A space name cannot start with a dot.';
  if (name.toLowerCase() === RESERVED_SPACE_NAME.toLowerCase()) return `"${RESERVED_SPACE_NAME}" is reserved and cannot name a space.`;
  if (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) return `A space name cannot be longer than ${MAX_NAME_BYTES} bytes.`;
  return null;
}

/**
 * What is wrong with `folder` as the folder of a repository a space is, or
 * null when nothing is. `''` is the whole repository; anything else is a
 * path from the repository root.
 */
export function spaceFolderProblem(folder: string): string | null {
  if (folder === '') return null;
  const problem = nodePathProblem(folder);
  return problem ? `${JSON.stringify(folder)} cannot be a space's folder: ${problem}.` : null;
}

/**
 * Whether two folders of one repository share files: they are the same, or
 * one is inside the other. `''` is the whole repository and overlaps everything.
 */
export function spaceFoldersOverlap(a: string, b: string): boolean {
  if (a === '' || b === '' || a === b) return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

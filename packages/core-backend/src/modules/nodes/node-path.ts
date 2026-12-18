import { VersionControlDomainError } from '../../shared/domain-errors.js';

/** A node could not be written as asked. `payload.kind` says which rule refused. */
export class NodeRefusedError extends VersionControlDomainError {
  constructor(message: string, status: number, kind: string) {
    super(message, status, { kind });
    this.name = 'NodeRefusedError';
  }
}

/**
 * What is wrong with `path` as a path inside a space or a repository, or
 * null when nothing is: parts separated by `/`, no leading or trailing
 * slash, no backslash or control character, no empty, `.`, `..` or `.git`
 * part. What git, and the commit of a change, would refuse is refused here:
 * a queued change that can never be committed holds up the ones behind it.
 */
export function nodePathProblem(path: string): string | null {
  if (path === '') return 'it is empty';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(path)) return 'it has a control character';
  if (path.split('/').some((part) => part.toLowerCase() === '.git')) return 'it has a ".git" part';
  if (path.includes('\\')) return 'it has a backslash';
  if (path.startsWith('/')) return 'it starts with a slash';
  if (path.endsWith('/')) return 'it ends with a slash';
  if (path.split('/').some((part) => part === '' || part === '.' || part === '..')) return 'it has an empty, "." or ".." part';
  return null;
}

/** Throw unless `path` is a path inside a space (`nodePathProblem`). */
export function assertNodePath(path: string): void {
  const problem = nodePathProblem(path);
  if (problem) throw new NodeRefusedError(`${JSON.stringify(path)} is not a path inside a space: ${problem}.`, 400, 'node-path-invalid');
}

/**
 * A folder as a listing or a removal names it: `''` for the space itself,
 * otherwise a path, with a trailing slash allowed and taken off.
 */
export function folderPrefix(prefix: string): string {
  // A lone slash is no spelling of the space itself: it is refused, not read as `''`.
  if (prefix === '/') assertNodePath(prefix);
  const folder = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  if (folder !== '') assertNodePath(folder);
  return folder;
}

/** `text` with the characters `LIKE` reads as wildcards escaped, to match it as it is. */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

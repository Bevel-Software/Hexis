import path from 'node:path';

/** What is at a repo-relative path, as far as the op-path rule cares: a link, anything else, or nothing. */
export type OpPathKind = 'link' | 'other' | null;

/**
 * The write layer's rule for the path a startup step names in an op, in its
 * one form: a non-empty repo-relative path with no backslash, no escape out
 * of the repository, nothing under `.git`, and no link anywhere along it (a
 * link is a second path to other content, and the two can disagree about
 * what a write touched). Answers the path normalised, `/`-separated, with no
 * trailing slash.
 *
 * One rule for both places an op lands: a checkout (`containedPath` in the
 * runner, probing the disk) and a draft read from the repository
 * (`StoreTree`, probing its tree). `kindAt` says what is at each prefix of
 * the path, shortest first; the walk stops at the first prefix with nothing
 * there, as nothing below it can be a link either.
 */
export async function containedOpPath(rel: string, kindAt: (prefix: string) => Promise<OpPathKind>): Promise<string> {
  if (!rel || path.isAbsolute(rel) || path.posix.isAbsolute(rel)) {
    throw new Error(`op path "${rel}" must be a non-empty repo-relative path`);
  }
  // A backslash is a character of a name to git and a separator to Windows:
  // never one or the other here, so the op is refused, not rewritten.
  if (rel.includes('\\')) throw new Error(`op path "${rel}" may not contain a backslash`);
  const at = path.posix.normalize(rel).replace(/\/+$/, '');
  if (at === '.' || at === '') throw new Error(`op path "${rel}" must be a non-empty repo-relative path`);
  if (at === '..' || at.startsWith('../')) throw new Error(`op path "${rel}" escapes the repository`);
  if (at === '.git' || at.startsWith('.git/')) throw new Error(`op path "${rel}" targets .git`);
  const parts = at.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join('/');
    const kind = await kindAt(prefix);
    if (kind === 'link') throw new Error(`op path "${rel}" traverses a symlink at "${prefix}"`);
    if (kind === null) break;
  }
  return at;
}

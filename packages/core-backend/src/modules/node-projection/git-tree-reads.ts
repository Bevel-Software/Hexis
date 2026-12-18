import type { IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { nodePathProblem } from '../nodes/index.js';

const log = logger('node-projection');

/** One file of a commit's tree. */
export interface TreeFile {
  /** The path in the repository. */
  readonly path: string;
  readonly mode: string;
  readonly blobId: string;
  /** In bytes; null when git did not say. */
  readonly size: number | null;
}

/** What changed for one path between two commits. */
export type TreeChange =
  | { readonly kind: 'written'; readonly file: TreeFile }
  | { readonly kind: 'removed'; readonly path: string }
  /** The same content at another path. */
  | { readonly kind: 'moved'; readonly from: string; readonly file: TreeFile };

/** The mode git gives a submodule: a commit of another repository, not a file. */
const SUBMODULE_MODE = '160000';

/** The NUL-separated fields of a `-z` listing. */
function fields(out: Buffer): string[] {
  const parts = out.toString('utf-8').split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/**
 * Whether a node can have this path. Git allows names that no node can (a
 * backslash, a line break): such a file stays in git and is left out here,
 * so it keeps no other file of its space from being read.
 */
function canBeNode(path: string): boolean {
  const problem = nodePathProblem(path);
  if (problem) log.warn(`${JSON.stringify(path)} is not shown: ${problem}. Rename it in git.`);
  return problem === null;
}

/** A pathspec that names exactly this folder, whatever characters its name has. */
function literal(folder: string): string {
  return `:(literal)${folder}`;
}

/** The commit a branch of the repository at `dir` points at, or null when it has no such branch. */
export async function headOf(git: IGitRunner, dir: string, gitBranch: string): Promise<string | null> {
  try {
    const { stdout } = await git.run(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${gitBranch}^{commit}`]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Whether the repository at `dir` holds this commit. */
export async function hasCommit(git: IGitRunner, dir: string, commit: string): Promise<boolean> {
  try {
    await git.run(dir, ['cat-file', '-e', `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** Every file of `commit` in `folder` (`''`: the whole repository). Submodules are left out. */
export async function filesAt(git: IGitRunner, dir: string, commit: string, folder: string): Promise<TreeFile[]> {
  const args = ['ls-tree', '-r', '-z', '--long', commit];
  // ls-tree reads what follows as plain paths, never as patterns.
  if (folder !== '') args.push('--', `${folder}/`);
  const { stdout } = await git.run(dir, args, { encoding: 'buffer' });
  const files: TreeFile[] = [];
  for (const entry of fields(stdout)) {
    // `<mode> <type> <object> <size>\t<path>`, the size padded with spaces.
    const tab = entry.indexOf('\t');
    const [mode, type, blobId, size] = entry.slice(0, tab).split(/ +/);
    if (type !== 'blob' || mode === SUBMODULE_MODE) continue;
    const path = entry.slice(tab + 1);
    if (!canBeNode(path)) continue;
    files.push({ path, mode: mode!, blobId: blobId!, size: size === '-' ? null : Number(size) });
  }
  return files;
}

/**
 * What changed in `folder` between two commits of the repository at `dir`.
 * A file whose content is the same at another path is one move, not a
 * removal and a new file. Sizes are not known here.
 */
export async function changesBetween(git: IGitRunner, dir: string, from: string, to: string, folder: string): Promise<TreeChange[]> {
  const args = ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '-M100%', from, to];
  if (folder !== '') args.push('--', literal(folder));
  const { stdout } = await git.run(dir, args, { encoding: 'buffer' });
  const parts = fields(stdout);
  const changes: TreeChange[] = [];
  for (let i = 0; i < parts.length; ) {
    // `:<old mode> <new mode> <old object> <new object> <status>`, then one path, or two for a move.
    const [, mode, , blobId, status] = parts[i]!.slice(1).split(' ');
    const letter = status![0];
    if (letter === 'R' || letter === 'C') {
      const [from, path] = [parts[i + 1]!, parts[i + 2]!];
      i += 3;
      if (mode === SUBMODULE_MODE) continue;
      const file = { path, mode: mode!, blobId: blobId!, size: null };
      // A copy leaves the first file where it was, and a file whose name no node could have had no node to move.
      const moved = letter === 'R' && canBeNode(from);
      if (!canBeNode(path)) {
        if (moved) changes.push({ kind: 'removed', path: from });
      } else changes.push(moved ? { kind: 'moved', from, file } : { kind: 'written', file });
      continue;
    }
    const path = parts[i + 1]!;
    i += 2;
    if (!canBeNode(path)) continue;
    if (letter === 'D') changes.push({ kind: 'removed', path });
    else if (mode !== SUBMODULE_MODE) changes.push({ kind: 'written', file: { path, mode: mode!, blobId: blobId!, size: null } });
    // A file that became a submodule is no longer a file.
    else changes.push({ kind: 'removed', path });
  }
  return changes;
}

/** The size in bytes of each object, in the order asked. */
export async function sizesOf(git: IGitRunner, dir: string, blobIds: readonly string[]): Promise<number[]> {
  if (blobIds.length === 0) return [];
  const { stdout } = await git.run(dir, ['cat-file', '--batch-check'], { input: `${blobIds.join('\n')}\n` });
  const lines = stdout.split('\n').filter((line) => line !== '');
  if (lines.length !== blobIds.length) throw new Error('unexpected git cat-file --batch-check output');
  return lines.map((line) => {
    const size = Number(line.split(' ')[2]);
    if (!Number.isInteger(size) || size < 0) throw new Error(`unexpected git cat-file --batch-check line: ${line}`);
    return size;
  });
}

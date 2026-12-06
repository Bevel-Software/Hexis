import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GitRunError, type IGitRunner } from '../../../shared/git.contract.js';

/**
 * A merge made in the repository itself, with no checkout: what a draft that
 * has none is merged with. Git merges two commits into a TREE
 * (`merge-tree --write-tree`), and says of every path it could not settle
 * which file each side holds; a caller settles those, and the tree becomes a
 * commit of both. Nothing here moves a branch or writes a working tree, so a
 * merge that is only asked about (does it conflict?) leaves no trace but
 * objects no ref names.
 *
 * The merge is the one `git merge` makes in a checkout (the same strategy,
 * the same markers in a conflicted file), so a draft merges the same with a
 * checkout or without.
 */

/** One side of a conflicted path: the file it holds there. */
export interface MergeSide {
  readonly mode: string;
  readonly id: string;
}

/** A path the merge could not settle: the file at the commit both sides share, and on each side. A side with no file is null. */
export interface StoreConflict {
  readonly path: string;
  readonly base: MergeSide | null;
  readonly ours: MergeSide | null;
  readonly theirs: MergeSide | null;
}

/** What two commits merge into. */
export interface StoreMergeResult {
  /**
   * The merged tree. Where a path conflicted it holds git's own answer for
   * it: the file with conflict markers, or one side's file when the two
   * could not be laid side by side (a binary file, a file one side removed).
   */
  readonly tree: string;
  /** The paths not settled, in git's order; none for a clean merge. */
  readonly conflicts: readonly StoreConflict[];
}

/** How a conflicted path is settled in the merged tree: a file it now holds, or its removal. */
export type StoreSettlement = { readonly path: string; readonly mode: string; readonly id: string } | { readonly path: string; readonly remove: true };

/** This git cannot merge without a checkout (`merge-tree --write-tree` came with git 2.38). */
export class StoreMergeUnsupportedError extends Error {
  constructor(detail: string) {
    super(`this git cannot merge without a checkout (git 2.38 or later is needed): ${detail}`);
    this.name = 'StoreMergeUnsupportedError';
  }
}

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Merge the commits `ours` and `theirs` into a tree, in the repository at
 * `repoDir`. Nothing is committed and no ref moves.
 */
export async function mergeInStore(runner: IGitRunner, repoDir: string, ours: string, theirs: string): Promise<StoreMergeResult> {
  let out: string;
  try {
    out = (await runner.run(repoDir, ['merge-tree', '--write-tree', '-z', '--no-messages', ours, theirs])).stdout;
  } catch (err) {
    // Exit 1 is git's answer "merged, with conflicts", and its output is the answer. Anything else is a failure.
    if (!(err instanceof GitRunError) || err.timedOut) throw err;
    if (err.exitCode === 129) throw new StoreMergeUnsupportedError((err.stderr ?? err.message).split('\n')[0] ?? '');
    if (err.exitCode !== 1 || typeof err.stdout !== 'string' || err.stdout === '') throw err;
    out = err.stdout;
  }
  // `<tree>` NUL, then for each stage of each conflicted path `<mode> <id> <stage>` TAB `<path>` NUL.
  const records = out.split('\0');
  const tree = records.shift() ?? '';
  if (!OID.test(tree)) throw new Error(`git merge-tree answered no tree: ${tree.slice(0, 80)}`);
  const byPath = new Map<string, { base: MergeSide | null; ours: MergeSide | null; theirs: MergeSide | null }>();
  for (const record of records) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, id, stage] = tab < 0 ? [] : record.slice(0, tab).split(' ');
    if (!mode || !id || !OID.test(id) || !['1', '2', '3'].includes(stage ?? '')) throw new Error(`unexpected git merge-tree output: ${record.slice(0, 120)}`);
    const file = record.slice(tab + 1);
    const sides = byPath.get(file) ?? { base: null, ours: null, theirs: null };
    sides[stage === '1' ? 'base' : stage === '2' ? 'ours' : 'theirs'] = { mode, id };
    byPath.set(file, sides);
  }
  return { tree, conflicts: [...byPath].map(([file, sides]) => ({ path: file, ...sides })) };
}

/**
 * `tree` with each of `settlements` laid over it: the tree a merge commits
 * once its conflicts are settled. A file where a folder was, or a folder
 * where a file was, takes its place, as a write does.
 */
export async function settleInTree(runner: IGitRunner, repoDir: string, tree: string, settlements: readonly StoreSettlement[]): Promise<string> {
  if (settlements.length === 0) return tree;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-merge-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    await runner.run(repoDir, ['read-tree', tree], { env });
    const none = '0'.repeat(tree.length);
    // Removals first, so a file settled where a folder stood has room.
    const lines = [
      ...settlements.filter((s) => 'remove' in s).map((s) => `0 ${none}\t${s.path}`),
      ...settlements.filter((s): s is Extract<StoreSettlement, { id: string }> => !('remove' in s)).map((s) => `${s.mode} ${s.id}\t${s.path}`),
    ];
    await runner.run(repoDir, ['update-index', '-z', '--index-info'], { env, input: `${lines.join('\0')}\0` });
    const settled = (await runner.run(repoDir, ['write-tree'], { env })).stdout.trim();
    if (!OID.test(settled)) throw new Error(`git write-tree answered no tree: ${settled.slice(0, 80)}`);
    return settled;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** The file `tree` holds at `file` (`mode` and content id); null when it holds none there, or a folder. */
export async function entryInTree(runner: IGitRunner, repoDir: string, tree: string, file: string): Promise<MergeSide | null> {
  const out = (await runner.run(repoDir, ['ls-tree', '-z', tree, '--', file])).stdout;
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0 || record.slice(tab + 1) !== file) continue;
    const [mode, type, id] = record.slice(0, tab).split(' ');
    return type === 'blob' && mode && id ? { mode, id } : null;
  }
  return null;
}

/**
 * The commit of `tree` whose parents are `parents`, authored and committed
 * as given. Nothing names it yet: the caller publishes it.
 */
export async function commitInStore(
  runner: IGitRunner,
  repoDir: string,
  tree: string,
  parents: readonly string[],
  who: { author: { name: string; email: string }; committer: { name: string; email: string } },
  message: string,
): Promise<string> {
  const sha = (
    await runner.run(repoDir, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], {
      env: {
        GIT_AUTHOR_NAME: who.author.name,
        GIT_AUTHOR_EMAIL: who.author.email,
        GIT_COMMITTER_NAME: who.committer.name,
        GIT_COMMITTER_EMAIL: who.committer.email,
      },
      input: message,
    })
  ).stdout.trim();
  if (!OID.test(sha)) throw new Error(`git commit-tree answered no commit: ${sha.slice(0, 80)}`);
  return sha;
}

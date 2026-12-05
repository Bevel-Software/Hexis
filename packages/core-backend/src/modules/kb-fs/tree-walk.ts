import path from 'node:path';
import { WalkError, type ITreeWalker, type IgnoreRules, type TreeWalkOptions, type WalkListener, type WalkResult, type WalkedDir, type WalkedEntry } from '../../shared/fs.contract.js';

/**
 * What a walk lists a folder through: the one thing a tree has to answer for
 * {@link walkTree} to walk it. `null` is "no folder here", never an error.
 */
export interface FolderLister {
  listDir(abs: string): Promise<WalkedEntry[] | null>;
}

/**
 * The walk `ITreeWalker.walk` promises (see `shared/fs.contract.ts`), over
 * any tree that can list a folder: a checkout on disk (`NodeFs`) or a commit
 * in the repository (`StoreTree`). `rules` are the ignore rules in force
 * above the root when the caller passes none of its own; the tree supplies
 * them, since only it knows where a `.bevelignore` is read from.
 */
export async function walkTree(
  tree: FolderLister,
  rules: IgnoreRules,
  root: string,
  options: TreeWalkOptions,
  listeners: readonly WalkListener[],
): Promise<WalkResult> {
  const { skip, ignore = false, leaf, until, unreadable = 'hole' } = options;
  const holes: string[] = [];

  const visit = async (abs: string, rel: string, inherited: IgnoreRules): Promise<void> => {
    if (until?.()) return;
    let raw: WalkedEntry[];
    let folderRules: IgnoreRules;
    // Only the TREE's failures are holes: the listing and the folder's own
    // rules. A reader's callback that throws is the reader's error, and
    // propagates untouched like every other listener error.
    try {
      const listed = await tree.listDir(abs);
      // The root: a tree without this folder, an empty walk. Deeper: a
      // folder that vanished between listing and visiting — not a hole.
      if (listed === null) return;
      raw = listed;
      // A folder whose own `.bevelignore` is there but cannot be read is as
      // much a hole as one that cannot be listed: its rules are unknown, so
      // nothing in it can be judged. (No file is no rules, never an error.)
      folderRules = ignore ? await inherited.extendedWith(abs) : inherited;
    } catch (err) {
      if (unreadable === 'throw') throw err;
      holes.push(rel);
      for (const l of listeners) await l.onHole?.(rel, err);
      return;
    }
    const seen = raw.filter((e) => !skip?.(e));
    const isEntry = (e: WalkedEntry) => e.isDirectory() || e.isFile();
    const listed = seen.filter(isEntry);
    // The rules apply to everything that is there — a link a rule names is as hidden as a file.
    const visible = ignore ? seen.filter((e) => !folderRules.isIgnored(path.join(abs, e.name), e.isDirectory())) : seen;
    const entries = visible.filter(isEntry);
    const dir: WalkedDir = { rel, abs, listed, ignore: folderRules };
    for (const l of listeners) await l.onDir?.(rel, entries, dir);
    if (leaf?.(dir, entries)) return;
    for (const entry of visible) {
      if (until?.()) return;
      if (!isEntry(entry)) {
        for (const l of listeners) await l.onOther?.(rel, entry);
      } else if (entry.isDirectory()) {
        await visit(path.join(abs, entry.name), rel ? `${rel}/${entry.name}` : entry.name, folderRules);
      } else {
        for (const l of listeners) await l.onFile?.(rel, entry.name);
      }
    }
  };

  await visit(root, '', typeof ignore === 'object' ? ignore : rules);
  return { holes };
}

/**
 * `ITreeWalker.walkFiles` over any walker: the repo-relative paths of every
 * file whose basename matches, in walk order (which is component order: a
 * folder's entries come sorted, and its files before its sibling's).
 */
export async function walkFiles(
  walker: Pick<ITreeWalker, 'walkKb'>,
  root: string,
  match: (basename: string) => boolean,
  opts: { strict?: boolean } = {},
): Promise<string[]> {
  const out: string[] = [];
  await walker.walkKb(root, [
    {
      onFile(dir, name) {
        if (match(name)) out.push(dir ? `${dir}/${name}` : name);
      },
      onHole(rel, err) {
        if (opts.strict) throw new WalkError(rel, err);
      },
    },
  ]);
  return out;
}

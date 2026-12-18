import fs from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { IGNORE_FILENAME, isAbsence, type IgnoreRules } from '../../shared/fs.contract.js';

/**
 * What is never content, at any depth, wherever ignore rules are honoured:
 * tooling folders, git's own files, the empty-folder placeholder, and the
 * `access.md` Hexis writes from the access rules. These were the rules of
 * the `.bevelignore` earlier releases seeded at a repository's root; ignore
 * rules start at a space's root now, so they are the platform's own.
 */
const PLATFORM_HIDDEN: Ignore = ignore().add(['.git/', '.github/', '.claude/', '.gitignore', '.gitattributes', '.gitkeep', 'access.md']);

/** One .bevelignore file's rules, scoped to the directory it lives in. */
interface IgnoreLayer {
  /** Absolute path of the directory where the .bevelignore lives. */
  readonly root: string;
  readonly matcher: Ignore;
}

/**
 * A hierarchical stack of `.bevelignore` rule sets.
 *
 * Each `.bevelignore` file applies to paths beneath the directory it lives in,
 * using standard gitignore syntax (negations, `**`, directory-only patterns, anchoring).
 * Deeper files combine with — and can override — rules from shallower files,
 * mirroring how git layers `.gitignore` files.
 *
 * The one implementation of {@link IgnoreRules}. A reader honours the files
 * by walking with `ignore: true` (see `ITreeWalker.walk`); the walk layers
 * them on the way down. The stack is used directly only to judge a single
 * path, or to hand a walk the rules in force above its root.
 */
export class BevelIgnoreStack implements IgnoreRules {
  private constructor(
    private readonly layers: readonly IgnoreLayer[],
    private readonly read: (file: string) => Promise<string>,
  ) {}

  /**
   * No rules yet. `read` is how a `.bevelignore` is read when the stack is
   * extended: the disk by default; a tree that is not on disk (a commit in
   * the repository) passes its own, failing as the disk does (`ENOENT` for a
   * file that is not there).
   */
  static empty(read: (file: string) => Promise<string> = (file) => fs.readFile(file, 'utf-8')): BevelIgnoreStack {
    return new BevelIgnoreStack([], read);
  }

  /**
   * Return a new stack that additionally includes a `.bevelignore` from `dir`.
   * No file is no rules: the stack comes back unchanged. A file that is there
   * but cannot be read is NOT — the rules are unknown and nothing under `dir`
   * can be judged — so that error is the caller's (the walk makes it a hole).
   */
  async extendedWith(dir: string): Promise<BevelIgnoreStack> {
    const file = path.join(dir, IGNORE_FILENAME);
    let contents: string;
    try {
      contents = await this.read(file);
    } catch (err) {
      if (isAbsence(err)) return this;
      throw err;
    }
    const matcher = ignore().add(contents);
    return new BevelIgnoreStack([...this.layers, { root: dir, matcher }], this.read);
  }

  /**
   * Whether the given entry should be hidden from the file tree — layered
   * like git: shallow to deep, the LAST rule that speaks wins, so a deeper
   * `!pattern` restores what a shallower file hid.
   * @param absolutePath absolute path of the entry
   * @param isDirectory needed because gitignore patterns ending in `/` match directories only
   */
  isIgnored(absolutePath: string, isDirectory: boolean): boolean {
    // The platform's own rules come first, as the root file every repository
    // was seeded with had them: a rule file of the space may still say otherwise.
    const name = path.basename(absolutePath);
    const platform = PLATFORM_HIDDEN.test(isDirectory ? `${name}/` : name);
    let ignored = platform.ignored;
    for (const layer of this.layers) {
      const rel = path.relative(layer.root, absolutePath).replace(/\\/g, '/');
      // Skip entries that aren't under this layer's root (shouldn't happen in normal
      // recursion, but guards against absolute-path quirks on Windows).
      if (!rel || rel.startsWith('..')) continue;
      // Append trailing slash for directories so `foo/`-style rules match correctly.
      const verdict = layer.matcher.test(isDirectory ? `${rel}/` : rel);
      if (verdict.ignored) ignored = true;
      else if (verdict.unignored) ignored = false;
    }
    return ignored;
  }
}

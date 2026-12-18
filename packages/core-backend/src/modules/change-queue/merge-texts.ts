import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IGitRunner } from '../../shared/git.contract.js';

/**
 * The three-way merge of two texts over the text both were made from, as
 * git merges a file: `ours` with what `theirs` changed since `base`. Null
 * when the two changed the same lines differently.
 *
 * `git merge-file` reads files, so the three texts are written into a
 * folder of their own for the call, and the folder is removed after it.
 */
export async function mergeTexts(git: Pick<IGitRunner, 'run'>, base: string, ours: string, theirs: string): Promise<string | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-merge-'));
  try {
    await Promise.all([
      fs.writeFile(path.join(dir, 'ours'), ours, 'utf-8'),
      fs.writeFile(path.join(dir, 'base'), base, 'utf-8'),
      fs.writeFile(path.join(dir, 'theirs'), theirs, 'utf-8'),
    ]);
    try {
      // `-p`: the result goes to stdout, and no file is changed.
      const { stdout } = await git.run(dir, ['merge-file', '-p', 'ours', 'base', 'theirs']);
      return stdout;
    } catch (err) {
      // It exits with the number of conflicts (1 to 127); anything else is a failure to run it.
      const { exitCode: code, timedOut } = err as { exitCode?: number; timedOut?: boolean };
      if (!timedOut && typeof code === 'number' && code >= 1 && code <= 127) return null;
      throw err;
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

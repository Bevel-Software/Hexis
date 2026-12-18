import fs from 'node:fs/promises';
import path from 'node:path';
import type { IGitRunner } from '../../shared/git.contract.js';

/** Who the first commit of a repository Hexis keeps is made by. */
export interface ManagedSpaceAuthor {
  readonly name: string;
  readonly email: string;
}

/**
 * Make the repository Hexis keeps for a space, at `dir`, with one empty
 * commit on `defaultBranch`: a repository with no branch cannot be opened.
 *
 * Does nothing when the repository is there. One left without its branch by
 * a start that was cut short gets the commit now.
 */
export async function ensureManagedSpaceRepository(
  runner: IGitRunner,
  dir: string,
  defaultBranch: string,
  author: ManagedSpaceAuthor,
): Promise<void> {
  const made = await fs.access(path.join(dir, 'HEAD')).then(
    () => true,
    () => false,
  );
  if (!made) {
    await fs.mkdir(path.dirname(dir), { recursive: true });
    await runner.run(path.dirname(dir), ['init', '--bare', `--initial-branch=${defaultBranch}`, dir]);
  }
  const ref = `refs/heads/${defaultBranch}`;
  const has = await runner.run(dir, ['rev-parse', '--verify', '--quiet', ref]).then(
    () => true,
    () => false,
  );
  if (has) return;

  const tree = (await runner.run(dir, ['mktree'], { input: '' })).stdout.trim();
  const env = {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  const commit = (await runner.run(dir, ['commit-tree', tree, '-m', 'Start the space'], { env })).stdout.trim();
  // Only when the branch is still not there: two requests at once make one
  // first commit, and the one that comes second finds the branch made.
  await runner.run(dir, ['update-ref', ref, commit, '']).catch(async (err: unknown) => {
    await runner.run(dir, ['rev-parse', '--verify', '--quiet', ref]).catch(() => {
      throw err;
    });
  });
}

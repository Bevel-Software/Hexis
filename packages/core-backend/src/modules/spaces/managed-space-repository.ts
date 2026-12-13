import fs from 'node:fs/promises';
import path from 'node:path';
import type { IGitRunner } from '../../shared/git.contract.js';
import { freshAccessMd } from '../access-model/index.js';

/** Who the first commit of a repository Hexis keeps is made by. */
export interface ManagedSpaceAuthor {
  readonly name: string;
  readonly email: string;
}

const EMAIL = /^[^\s<>@"']+@[^\s<>@"']+\.[^\s<>@"']+$/;

/**
 * The `access.md` a new space starts with: the person who made it owns it.
 * Null when there is no such person to name (no email, or one that could not
 * be written safely into the file): the space then starts open to Admin only.
 */
export function firstAccessMdOf(creatorEmail: string | null): string | null {
  const email = creatorEmail?.trim().toLowerCase() ?? '';
  if (!EMAIL.test(email)) return null;
  const name = email.split('@')[0]!.replace(/[^a-z0-9._-]+/g, ' ').trim() || 'Owner';
  return freshAccessMd(`owner:\n  - ${name} <${email}>`);
}

/**
 * Make the repository Hexis keeps for a space, at `dir`, with one commit on
 * `defaultBranch`: a repository with no branch cannot be opened, and a space
 * nobody but Admin can see cannot be used by the person who made it. The
 * commit holds the `access.md` that makes `creatorEmail` the owner, or
 * nothing when there is no creator.
 *
 * Does nothing when the repository is there. One left without its branch by
 * a start that was cut short gets the commit now.
 */
export async function ensureManagedSpaceRepository(
  runner: IGitRunner,
  dir: string,
  defaultBranch: string,
  creatorEmail: string | null,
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

  const accessMd = firstAccessMdOf(creatorEmail);
  let listing = '';
  if (accessMd !== null) {
    const blob = (await runner.run(dir, ['hash-object', '-w', '--stdin'], { input: accessMd })).stdout.trim();
    listing = `100644 blob ${blob}\taccess.md\n`;
  }
  const tree = (await runner.run(dir, ['mktree'], { input: listing })).stdout.trim();
  const env = {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  const commit = (await runner.run(dir, ['commit-tree', tree, '-m', 'Start the space'], { env })).stdout.trim();
  // Only when the branch is still not there: two requests at once make one first commit.
  await runner.run(dir, ['update-ref', ref, commit, '']);
}

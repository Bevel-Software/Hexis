import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';

/** A commit and its tree. */
export interface ReadCommit {
  commit: string;
  tree: string;
}

/** One file a draft changed since it left the default branch: what it now is, or that it is gone. */
export interface ChangedFile {
  path: string;
  /** Null when the draft removed the file. */
  mode: string | null;
  id: string | null;
}

/** Who the commit a draft is read at is made by: nobody's work, so nobody's name. */
const READER = { name: 'Hexis', email: 'hexis@localhost' };

const MESSAGE = 'The draft as it is read: its own changes over the default branch\n';

/** How many answers are remembered: each is two ids, so many cost little. */
const REMEMBERED = 4_096;

/**
 * Where a draft with no checkout is READ while the default branch moves on:
 * the default branch as it stands now, with the files the draft itself
 * changed since it left it. A file the draft did not change is read as the
 * default branch has it today, so a read of the draft and a search of it
 * (which searches the default branch's folder) say the same.
 *
 * The answer is a commit, so every reader that reads a draft "at its commit"
 * (the files, the access rules) reads this one and needs no rule of its own.
 * Its parents are the draft's tip and the default branch's, and it is made
 * from them alone, with fixed words and dates, so the same two tips always
 * give the same commit. No ref names it and it is never pushed: the draft's
 * branch stays where it is. (The repository collects unreferenced objects
 * only at a boot, before anything is read, and what was remembered here is
 * gone with the process, so a commit asked for again is made again.)
 *
 * A file BOTH changed is the draft's: its own version is what it reads until
 * a real merge brings the two together.
 *
 * Nothing is made when nothing needs it: a default branch with nothing new
 * since the draft left it is the draft's own commit, and a draft with no
 * change of its own is the default branch's.
 */
export class FloatingReads {
  // eslint-disable-next-line bevel/no-worker-local-state -- a copy kept for speed of what two commits give, which never changes: every worker makes the same commit of the same two tips
  private readonly answers = new Map<string, Promise<ReadCommit>>();
  // eslint-disable-next-line bevel/no-worker-local-state -- a copy kept for speed of the difference between two commits, which never changes
  private readonly changeLists = new Map<string, Promise<ChangedFile[]>>();

  constructor(
    private readonly runner: IGitRunner,
    private readonly repoDir: string,
  ) {}

  /**
   * The commit a draft at `tip` is read at while the default branch stands
   * at `main`, with its tree. Git is asked once for each pair of tips; a
   * read of a draft whose tips have not moved starts no process.
   */
  at(tip: string, main: string): Promise<ReadCommit> {
    const key = `${tip} ${main}`;
    let found = this.answers.get(key);
    if (found) {
      // Asked again: the newest, so the least recently asked goes first.
      this.answers.delete(key);
      this.answers.set(key, found);
      return found;
    }
    found = this.make(tip, main);
    const made = found;
    // One that failed is not remembered: the next read asks git again. Only
    // if it is still the one remembered: evicted and asked again since, the
    // key holds a newer answer, which this failure says nothing of.
    found.catch(() => {
      if (this.answers.get(key) === made) this.answers.delete(key);
    });
    this.answers.set(key, found);
    while (this.answers.size > REMEMBERED) this.answers.delete(this.answers.keys().next().value!);
    return found;
  }

  /**
   * The commit `tip` and `main` both come from, or null when they share none
   * (`merge-base` says so with exit 1 and nothing else).
   */
  async baseOf(tip: string, main: string): Promise<string | null> {
    try {
      return (await this.runner.run(this.repoDir, ['merge-base', tip, main])).stdout.trim() || null;
    } catch (err) {
      // Exit 1 with nothing said is "no commit shared"; with something said it is a failure, and is said.
      if (err instanceof GitRunError && err.exitCode === 1 && !err.timedOut && (err.stderr ?? '').trim() === '') return null;
      throw err;
    }
  }

  /** The files that differ between the commits `from` and `to`, as `to` has them. Remembered: two commits never change. */
  changes(from: string, to: string): Promise<ChangedFile[]> {
    if (from === to) return Promise.resolve([]);
    const key = `${from} ${to}`;
    let found = this.changeLists.get(key);
    if (!found) {
      found = this.runner
        .run(this.repoDir, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', from, to])
        .then((r) => parseRawDiff(r.stdout));
      const made = found;
      found.catch(() => {
        if (this.changeLists.get(key) === made) this.changeLists.delete(key);
      });
      this.changeLists.set(key, found);
      while (this.changeLists.size > REMEMBERED) this.changeLists.delete(this.changeLists.keys().next().value!);
    }
    return found;
  }

  private async make(tip: string, main: string): Promise<ReadCommit> {
    // Each tip's tree and date, the draft's first (one line when the two are the same commit).
    const shown = (await this.runner.run(this.repoDir, ['show', '-s', '--format=%T %ct', ...new Set([tip, main])])).stdout.trim().split('\n');
    const [tipTree, tipTime] = (shown[0] ?? '').trim().split(' ');
    const [mainTree, mainTime] = (shown[tip === main ? 0 : 1] ?? '').trim().split(' ');
    if (!tipTree || !mainTree || !tipTime || !mainTime) throw new Error(`git show gave no tree and date for ${tip} and ${main}`);
    const own: ReadCommit = { commit: tip, tree: tipTree };
    if (tip === main) return own;
    const base = await this.baseOf(tip, main);
    // Unrelated histories float on nothing; a default branch with nothing new is the draft as it is.
    if (base === null || base === main) return own;
    const theirs: ReadCommit = { commit: main, tree: mainTree };
    // A draft with no commit of its own is the default branch.
    if (base === tip) return theirs;
    const changes = await this.changes(base, tip);
    if (changes.length === 0) return theirs;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-read-'));
    try {
      const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
      await this.runner.run(this.repoDir, ['read-tree', main], { env });
      const none = '0'.repeat(tip.length);
      // What the draft removed goes first, so a folder it made where a file was has room.
      const lines = [
        ...changes.filter((c) => c.id === null).map((c) => `0 ${none}\t${c.path}`),
        ...changes.filter((c) => c.id !== null).map((c) => `${c.mode} ${c.id}\t${c.path}`),
      ];
      await this.runner.run(this.repoDir, ['update-index', '-z', '--index-info'], { env, input: `${lines.join('\0')}\0` });
      const tree = (await this.runner.run(this.repoDir, ['write-tree'], { env })).stdout.trim();
      if (tree === mainTree) return theirs;
      if (tree === tipTree) return own;
      const date = `${Math.max(Number(tipTime), Number(mainTime))} +0000`;
      const commit = (
        await this.runner.run(this.repoDir, ['commit-tree', tree, '-p', tip, '-p', main, '-F', '-'], {
          env: {
            GIT_AUTHOR_NAME: READER.name,
            GIT_AUTHOR_EMAIL: READER.email,
            GIT_AUTHOR_DATE: date,
            GIT_COMMITTER_NAME: READER.name,
            GIT_COMMITTER_EMAIL: READER.email,
            GIT_COMMITTER_DATE: date,
          },
          input: MESSAGE,
        })
      ).stdout.trim();
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error(`git commit-tree answered no commit: ${commit}`);
      return { commit, tree };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}

/** `diff-tree -r -z --raw`: `:<old mode> <new mode> <old id> <new id> <status>` NUL `<path>` NUL, for each file. */
export function parseRawDiff(out: string): ChangedFile[] {
  if (out !== '' && !out.endsWith('\0')) throw new Error('git diff-tree output ended without its last NUL: the list is incomplete');
  const fields = out.split('\0');
  fields.pop();
  if (fields.length % 2 !== 0) throw new Error('unexpected git diff-tree output: a record without its path');
  const changes: ChangedFile[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const meta = fields[i]!;
    const file = fields[i + 1]!;
    const [, mode, , id, status] = meta.replace(/^:/, '').split(' ');
    if (!meta.startsWith(':') || !mode || !id || !status || file === '') throw new Error(`unexpected git diff-tree output: ${meta}`);
    changes.push(status === 'D' ? { path: file, mode: null, id: null } : { path: file, mode, id });
  }
  return changes;
}

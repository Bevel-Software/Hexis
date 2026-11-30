import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';

/**
 * The store a draft with no checkout saves into, behind its two operations:
 * put content in, and move a branch only where the caller expected it. Every
 * save, and every bundle of saves made into a commit, goes through these two,
 * so the storage behind them can change without the save path changing.
 */
export interface DraftStore {
  /** Put `bytes` into the store; answers their content id (the git blob id), the same for the same bytes. */
  putContent(bytes: Buffer): Promise<string>;
  /**
   * Point `ref` at `to`, only if it points at `from` now (`null`: only if it
   * does not exist yet). Answers false, and moves nothing, when it pointed
   * elsewhere: someone moved it first.
   */
  moveRef(ref: string, from: string | null, to: string): Promise<boolean>;
}

/** {@link DraftStore} over the shared repository (`KbRepository`), with git. */
export class GitDraftStore implements DraftStore {
  constructor(
    private readonly runner: IGitRunner,
    private readonly repoDir: string,
  ) {}

  async putContent(bytes: Buffer): Promise<string> {
    const { stdout } = await this.runner.run(this.repoDir, ['hash-object', '-w', '--stdin'], { input: bytes });
    const id = stdout.trim();
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id)) throw new Error(`git hash-object answered no object id: ${id}`);
    return id;
  }

  async moveRef(ref: string, from: string | null, to: string): Promise<boolean> {
    if (!ref.startsWith('refs/')) throw new Error(`not a full ref name: ${ref}`);
    try {
      // An empty old value is git's "must not exist yet".
      await this.runner.run(this.repoDir, ['update-ref', '--no-deref', ref, to, from ?? '']);
      return true;
    } catch (err) {
      // Only "it was elsewhere" is an answer. Anything else (a lock held
      // past its time, a disk error) is a failure to move it, and is said.
      const stderr = err instanceof GitRunError ? (err.stderr ?? '') : '';
      if (/but expected|reference already exists/i.test(stderr)) return false;
      throw err;
    }
  }
}

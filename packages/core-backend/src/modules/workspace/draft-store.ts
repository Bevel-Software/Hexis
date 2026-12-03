import type { IGitRunner } from '../../shared/git.contract.js';

/**
 * The store a draft with no checkout saves into: content is put in, and
 * answered by its id. Every save goes through it, so the storage behind it
 * can change without the save path changing. A draft's branch is moved by
 * what makes its commits (the bundler, a merge made in the repository), each
 * only from the commit it was made on.
 */
export interface DraftStore {
  /** Put `bytes` into the store; answers their content id (the git blob id), the same for the same bytes. */
  putContent(bytes: Buffer): Promise<string>;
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
}

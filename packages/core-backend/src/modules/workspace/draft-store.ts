import type { IGitRunner } from '../../shared/git.contract.js';

/**
 * The store a draft with no checkout saves its content into: every save puts
 * its bytes in through this one operation, so the storage behind it can
 * change without the save path changing. (Moving the draft's branch to a
 * commit made of those saves is the bundler's, in the shared repository.)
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

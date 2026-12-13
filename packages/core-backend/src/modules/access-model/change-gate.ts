/**
 * The contract of the READ-BEFORE-WRITE gate: nothing is created, changed or
 * removed at a place its author cannot read. The service that answers
 * (filesystem stats, access checks) is `modules/access/change-read-gate.ts`;
 * this file carries only the types, so the version-control, kb-fs and tool modules
 * depend on the contract and never on the access module.
 *
 * Why `read`, when every write already needs `write`: on a draft branch no
 * write grant is needed at all — anyone may propose anything, and the change
 * request is where the real boundary lives. Without this gate a proposal
 * could land in a folder its author cannot see, where it would vanish from
 * them the moment it was added. And a write grant only IMPLIES read; a
 * nearer `deny read` can take the read away while the write stands. The gate
 * makes the one rule hold everywhere: you can only change what you can see.
 *
 * The one exception is a new folder at the top of a space. A space's top may
 * grant read to nobody, and a new folder has to start somewhere. Its creator
 * gets a read rule on the new folder (see `ICreatorAccess`), so what they
 * create there is visible to them from the first byte. A loose file directly
 * at the top of a space is not excepted.
 */

/**
 * Where a change is asked about. `'file'` is what every lock acquire is (the
 * path being written, moved, or deleted — a `.gitkeep` included); `'dir'` is
 * for a caller asking about a folder itself before it fills it, such as the
 * destination of an archive extraction.
 */
export type ChangeTargetKind = 'file' | 'dir';

export type ChangeReadVerdict =
  | {
      allowed: true;
      via:
        /** The caller reads the path (or, for a new path, where it lands). */
        | 'readable'
        /** A new folder at the top of a space: the exception. */
        | 'new-top-level-folder'
        /** Outside the knowledge-base repository: no read rules apply. */
        | 'outside-kb';
    }
  | {
      allowed: false;
      /**
       * The repo-relative path being changed (`''` = the root), whether or not
       * something is at it: a refused path is named the same either way. The
       * verdict itself can still differ, where a file's own entries deny a
       * caller who may read its folder: the file is refused while it is there
       * and the name is allowed once it is not.
       */
      unreadable: string;
    };

export interface IChangeReadGate {
  /** The verdict for `wsPath` (workspace-relative), with why it holds. */
  judge(
    workspaceId: string,
    userEmail: string,
    wsPath: string,
    kind: ChangeTargetKind,
  ): Promise<ChangeReadVerdict>;

  /** `judge`, throwing `AccessDeniedError` (with `unreadable` set) on a refusal. */
  assertMayChange(
    workspaceId: string,
    userEmail: string,
    wsPath: string,
    kind: ChangeTargetKind,
  ): Promise<void>;
}

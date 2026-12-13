/**
 * `access.md` is written by Hexis from the access rules in the database. No
 * person and no agent writes, moves or deletes one. The lock refuses it
 * (`VersionControlService.acquireLock`), so every surface answers the same.
 */
import type { AcquireLockResult, AuthUser } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';

const ACCESS_FILE_NAME = 'access.md';

/** Whether `path` names an `access.md`, in any folder. Exact spelling, as Hexis writes it. */
export function isAccessFile(path: string): boolean {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) === ACCESS_FILE_NAME;
}

/** The one sentence every surface refuses a change of an `access.md` with. */
export const ACCESS_FILE_REFUSAL =
  'access.md is written by Hexis from the access settings and is not edited; change access in the Share dialog.';

/** A person or an agent asked to write, move or delete an `access.md`. A 409 of kind `access-file-not-edited`. */
export class AccessFileNotEditedError extends VersionControlDomainError {
  readonly kind = 'access-file-not-edited' as const;
  constructor(readonly path: string) {
    super(ACCESS_FILE_REFUSAL, 409, { kind: 'access-file-not-edited', path });
    this.name = 'AccessFileNotEditedError';
  }
}

/**
 * The lock as a folder's delete or move takes it for each file of the
 * folder. `withFolder` says the file goes with its whole folder, which is
 * the one way an `access.md` is deleted or moved by a person or an agent.
 * The shared contract of `acquireLock` does not carry the option yet.
 */
export interface FolderLocks {
  acquireLock(
    workspaceId: string,
    branch: string,
    path: string,
    user: AuthUser,
    opts?: { coordination?: boolean; withFolder?: boolean },
  ): Promise<AcquireLockResult>;
}

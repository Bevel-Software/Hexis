/**
 * `access.md` is written by Hexis from the access rules in the database. No
 * person and no agent writes, moves or deletes one. The lock refuses it
 * (`VersionControlService.acquireLock`), so every surface answers the same.
 */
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

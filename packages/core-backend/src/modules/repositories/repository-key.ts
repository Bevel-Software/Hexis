import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { isRepositoryKey } from '../../shared/workspace-id.js';

/** A repository could not be made, changed or removed as asked. `payload.kind` says which rule refused. */
export class RepositoryRefusedError extends VersionControlDomainError {
  constructor(message: string, status: number, kind: string) {
    super(message, status, { kind });
    this.name = 'RepositoryRefusedError';
  }
}

/**
 * The one check of a repository key: lowercase letters, digits and inner
 * hyphens, at most 40 characters (`isRepositoryKey`, the grammar a workspace
 * id is parsed with). Throws for anything else.
 */
export function assertRepositoryKey(key: string): void {
  if (!isRepositoryKey(key)) {
    throw new RepositoryRefusedError(
      `"${key}" cannot be a repository key. Use lowercase letters, digits and hyphens, starting and ending with a letter or digit, at most 40 characters.`,
      400,
      'repository-key-invalid',
    );
  }
}

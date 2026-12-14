import type { DbExecutor } from '../database/index.js';

/** Where a repository's commits live: Hexis keeps it itself, or it is on a host. */
export type RepositorySource = 'managed' | 'external';

/** What the deployment's settings say of the repository it was set up with. */
export interface FirstRepositoryFacts {
  readonly source: RepositorySource;
  /** Its address on a host; null for one Hexis keeps. */
  readonly url: string | null;
  readonly defaultBranch: string;
}

/** `hexis`: changes are made in Hexis and pushed. `both`: commits made on the host are taken in too. */
export type RepositorySyncDirection = 'hexis' | 'both';

/** The host whose pull requests mirror a repository's change requests. */
export type RepositoryCrMirror = 'github' | 'gitlab' | 'azure-devops';

/** One repository of the deployment, as the `repositories` table holds it. */
export interface RepositoryRecord {
  readonly id: string;
  /** The short name a workspace id carries. Never changes. */
  readonly key: string;
  readonly source: RepositorySource;
  readonly url: string | null;
  /** The access token, encrypted (`TokenCrypto`). Never the token itself, and never sent to a client. */
  readonly credentialSealed: string | null;
  readonly defaultBranch: string;
  readonly syncDirection: RepositorySyncDirection;
  readonly crMirror: RepositoryCrMirror | null;
  readonly lastSyncCommit: string | null;
  readonly lastSyncAt: Date | null;
  readonly lastSyncError: string | null;
  readonly lastSyncErrorKind: RepositorySyncErrorKind | null;
  readonly createdAt: Date;
  readonly createdBy: string | null;
}

export interface CreateRepositoryInput {
  readonly key: string;
  /** The first repository is made by `ensureFirst` only. */
  readonly source: RepositorySource;
  readonly url?: string | null;
  readonly credentialSealed?: string | null;
  readonly defaultBranch: string;
  readonly syncDirection?: RepositorySyncDirection;
  readonly crMirror?: RepositoryCrMirror | null;
  readonly createdBy?: string | null;
}

/** What may change on a repository after it was made. A field left out stays as it is. */
export interface RepositoryPatch {
  readonly url?: string | null;
  readonly credentialSealed?: string | null;
  readonly defaultBranch?: string;
  readonly syncDirection?: RepositorySyncDirection;
  readonly crMirror?: RepositoryCrMirror | null;
}

/** How an exchange with the remote went: the commit it reached, or what it said when it failed. */
export interface RepositorySyncOutcome {
  /** The commit the exchange reached. Left out, the recorded commit stays. */
  readonly commit?: string;
  /** What the failure said; null or left out for a success, which clears the recorded error. */
  readonly error?: string | null;
  /** Why it failed. Recorded with an error only; `other` when left out. */
  readonly errorKind?: RepositorySyncErrorKind;
}

/**
 * Why an exchange with the remote failed, as far as the interface acts on it.
 * `credentials`: the host refused the token. `conflict`: changes here and
 * there touch the same files. `branch-gone`: the mirrored branch is no longer
 * in the repository. `unreachable`: the host could not be reached. `other`:
 * anything else; the sentence says what.
 */
export type RepositorySyncErrorKind = 'credentials' | 'conflict' | 'branch-gone' | 'unreachable' | 'other';

/**
 * The repositories of the deployment. Every write method takes an optional
 * `tx`, so a caller can make it part of a transaction of its own.
 */
export interface IRepositoryStore {
  /** Every repository, the first one first, the others by key. */
  list(): Promise<RepositoryRecord[]>;
  byId(id: string): Promise<RepositoryRecord | null>;
  byKey(key: string): Promise<RepositoryRecord | null>;
  /**
   * The row of the deployment's first repository, made on the first call and
   * brought in step with `facts` on every call: the settings are still where
   * its address and default branch are changed.
   * Safe to call from several server-workers at once: one row comes of it.
   */
  ensureFirst(facts: FirstRepositoryFacts, tx?: DbExecutor): Promise<RepositoryRecord>;
  /** Add a repository. Refuses a malformed key, a key in use, and the first repository's own key. */
  create(input: CreateRepositoryInput, tx?: DbExecutor): Promise<RepositoryRecord>;
  /** Change a repository's settings. Answers the row afterwards, or null when there is none. */
  update(id: string, patch: RepositoryPatch, tx?: DbExecutor): Promise<RepositoryRecord | null>;
  /** Record how the last exchange with the remote went. */
  recordSync(id: string, outcome: RepositorySyncOutcome, tx?: DbExecutor): Promise<void>;
  /**
   * Remove a repository's row. Refuses the first repository, and one a space,
   * a change request or a queued change still names. Answers whether a row went.
   */
  remove(id: string, tx?: DbExecutor): Promise<boolean>;
}

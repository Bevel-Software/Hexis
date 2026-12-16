import type { DbExecutor } from '../database/index.js';

/** The app a space is shown in. */
export type SpaceApp = 'knowledge' | 'skills';

/** `personal`: one person's own space. `space`: everything else. */
export type SpaceKind = 'space' | 'personal';

/** One space as the `spaces` table holds it. */
export interface SpaceRecord {
  /** Also the id of the space's own node. */
  readonly id: string;
  readonly app: SpaceApp;
  readonly name: string;
  /** One line on what the space is for; `''` when nobody wrote one. */
  readonly description: string;
  readonly kind: SpaceKind;
  readonly ownerUserId: string | null;
  /** The repository the space's files live in; null for a space kept in the database only. */
  readonly repositoryId: string | null;
  /** The folder of the repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  /** The names the space had before, oldest first. */
  readonly formerNames: readonly string[];
  /** The commit of the repository's default branch the space's nodes reflect; null before the first projection. */
  readonly nodesCommit: string | null;
  /** When the access rules its files carried were brought into the database; null before that. */
  readonly accessImportedAt: Date | null;
  readonly createdAt: Date;
  readonly createdBy: string | null;
  readonly deletedAt: Date | null;
}

export interface CreateSpaceInput {
  readonly app: SpaceApp;
  readonly name: string;
  readonly description?: string;
  readonly kind?: SpaceKind;
  /** Required for a personal space. */
  readonly ownerUserId?: string | null;
  readonly repositoryId?: string | null;
  /** Default `''`. A space with no repository has no folder. */
  readonly folder?: string;
  readonly createdBy?: string | null;
}

/** A space found by a name, and whether the name is one it used to have. */
export interface SpaceByName {
  readonly space: SpaceRecord;
  readonly viaFormerName: boolean;
}

/**
 * The spaces of the deployment. Reads answer live spaces unless they say
 * otherwise. Every write method takes an optional `tx`, so a caller can make
 * it part of a transaction of its own.
 */
export interface ISpaceStore {
  /** The spaces, by name; of one app or of both; with the removed ones when asked. */
  list(filter?: { app?: SpaceApp; includeDeleted?: boolean }): Promise<SpaceRecord[]>;
  /** The space with this id, removed or not. */
  byId(id: string): Promise<SpaceRecord | null>;
  /**
   * The live space with this name, compared without case. A space that has
   * the name now wins over one that used to have it.
   */
  byName(name: string): Promise<SpaceByName | null>;
  /**
   * Make a space and its node together. Refuses a name that is reserved,
   * malformed or taken, a personal space with no owner, and a folder that
   * overlaps the folder of another live space of the same repository.
   */
  create(input: CreateSpaceInput, tx?: DbExecutor): Promise<SpaceRecord>;
  /** Give a live space a new name; the old one stays as a former name. Refuses a reserved, malformed or taken name. Null when there is no live space. */
  rename(id: string, name: string, tx?: DbExecutor): Promise<SpaceRecord | null>;
  /** Change what a live space says about itself: its description, the app it is shown in. Null when there is no live space. */
  describe(id: string, patch: { description?: string; app?: SpaceApp }, tx?: DbExecutor): Promise<SpaceRecord | null>;
  /**
   * Point a live space at another repository, with its folder there. Refuses
   * a folder that overlaps another live space of that repository. The next
   * projection reads the whole folder. Null when there is no live space.
   */
  moveToRepository(id: string, repositoryId: string, folder: string, tx?: DbExecutor): Promise<SpaceRecord | null>;
  /** The spaces removed before `before` and still kept, oldest first. */
  removedBefore(before: Date): Promise<SpaceRecord[]>;
  /**
   * Remove a space and its own node, keeping the rows. The nodes in the space
   * are left as they are: whoever removes a space decides what becomes of them.
   * Answers whether a live space was there.
   */
  softDelete(id: string, tx?: DbExecutor): Promise<boolean>;
  /**
   * Delete a removed space for good: its row, its own node and every node in
   * it. Nothing brings it back. A live space is left alone. Answers whether a
   * removed space was there.
   */
  purge(id: string, tx?: DbExecutor): Promise<boolean>;
  /** Record the commit the space's nodes now reflect; null makes the next projection read the whole folder. */
  setNodesCommit(id: string, commit: string | null, tx?: DbExecutor): Promise<void>;
  /** Say that the access rules the space's files carried are in the database now. They are not read from the files again. */
  markAccessImported(id: string, tx?: DbExecutor): Promise<void>;
}

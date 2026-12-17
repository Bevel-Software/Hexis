import type { DbExecutor } from '../database/index.js';

/** One node as the `nodes` table holds it. */
export interface NodeRecord {
  /** The internal key. Not shown to people or agents. */
  readonly id: string;
  /** The id the content declares for itself, when it declares one. */
  readonly publicId: string | null;
  readonly kind: string;
  readonly name: string;
  /** The space the node is in; null for a space's own node and for a node outside any space. */
  readonly spaceId: string | null;
  /** The path inside the space, with no leading slash; null outside a space. */
  readonly path: string | null;
  readonly content: string | null;
  readonly blobId: string | null;
  readonly mode: string | null;
  readonly storageUrl: string | null;
  readonly extractedText: string | null;
  readonly meta: Record<string, unknown>;
  readonly sizeBytes: number | null;
  /**
   * Goes up with every change of the node, with two exceptions: a move, and a
   * file saved with nothing but another name (`upsertFile`). Its earlier
   * versions are numbered by it, and neither makes one.
   */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly updatedBy: string | null;
  /** When the node was removed; null while it is live. */
  readonly deletedAt: Date | null;
}

/** A file of a space, as it now is. A field left out is null on a new node. */
export interface UpsertFileInput {
  readonly spaceId: string;
  readonly path: string;
  readonly kind: string;
  readonly name: string;
  readonly content?: string | null;
  readonly blobId?: string | null;
  readonly mode?: string | null;
  readonly meta?: Record<string, unknown>;
  readonly sizeBytes?: number | null;
  readonly publicId?: string | null;
  /** Left out, an existing node keeps its value. */
  readonly storageUrl?: string | null;
  /** Left out, an existing node keeps its value. */
  readonly extractedText?: string | null;
  readonly updatedBy?: string | null;
}

export interface UpsertFileResult {
  readonly node: NodeRecord;
  /** A new node was made: no live node had the path. */
  readonly created: boolean;
  /** The row was written. False when the node already was exactly this. */
  readonly changed: boolean;
  /** The content differs from what the node held: its text or its blob id. True for a new node. */
  readonly contentChanged: boolean;
}

/** A node that lives in no space. */
export interface CreateNodeInput {
  readonly kind: string;
  readonly name: string;
  readonly content?: string | null;
  readonly meta?: Record<string, unknown>;
  readonly publicId?: string | null;
  readonly updatedBy?: string | null;
}

/** What may change on a node by its id. A field left out stays as it is. */
export interface NodePatch {
  readonly name?: string;
  readonly content?: string | null;
  readonly meta?: Record<string, unknown>;
  readonly publicId?: string | null;
  readonly updatedBy?: string | null;
}

export interface ListUnderOptions {
  /** True: every node below the folder. False (the default): only the nodes directly in it. */
  readonly recursive?: boolean;
  /** At most this many nodes. Default 1,000. */
  readonly limit?: number;
  /** Only nodes whose path sorts after this one: the last path of the page before. */
  readonly after?: string;
}

export interface NodePage {
  /** In path order, byte by byte. */
  readonly nodes: NodeRecord[];
  /** What to pass as `after` for the next page; null when this was the last. */
  readonly next: string | null;
}

/** What a tree of files and folders needs of a node: where it is and what it is, never its content. */
export interface NodeOutline {
  readonly path: string;
  readonly name: string;
  readonly kind: string;
}

/**
 * The nodes: the content of every space's default branch, and the nodes
 * outside any space. Reads answer live nodes only, except `get`. Every write
 * method takes an optional `tx`, so a caller can compose several writes, of
 * this store and of others, in one transaction.
 */
export interface INodeStore {
  /** The node with this id, removed or not. */
  get(id: string, tx?: DbExecutor): Promise<NodeRecord | null>;
  byPublicId(publicId: string, tx?: DbExecutor): Promise<NodeRecord | null>;
  byPath(spaceId: string, path: string, tx?: DbExecutor): Promise<NodeRecord | null>;
  /** The nodes of the folder `prefix` of a space (`''` is the space itself), by path. */
  listUnder(spaceId: string, prefix: string, options?: ListUnderOptions, tx?: DbExecutor): Promise<NodePage>;
  /**
   * The same nodes as `listUnder`, all of them in ONE query and without their
   * content: what a listing or a tree reads, so that neither asks once per
   * folder nor loads and decrypts text it does not show. In no order.
   */
  outlineUnder(spaceId: string, prefix: string, options?: Pick<ListUnderOptions, 'recursive'>, tx?: DbExecutor): Promise<NodeOutline[]>;
  /** The nodes of one kind that are in no space (a role, a group), in the order they were made; those made in one save, by name. */
  listOutsideSpaces(kind: string, tx?: DbExecutor): Promise<NodeRecord[]>;
  /** The names of the folders directly in the folder `prefix` of a space, sorted. */
  foldersUnder(spaceId: string, prefix: string, tx?: DbExecutor): Promise<string[]>;
  /**
   * Make the file at (space, path) what `input` says: a new node when no live
   * one has the path, a change of the live one otherwise. A change raises the
   * node's version; a node that already is exactly this is left alone.
   */
  upsertFile(input: UpsertFileInput, tx?: DbExecutor): Promise<UpsertFileResult>;
  /** Make a node outside any space. */
  create(input: CreateNodeInput, tx?: DbExecutor): Promise<NodeRecord>;
  /** Change a live node by its id. Answers it afterwards, or null when there is no live one. */
  update(id: string, patch: NodePatch, tx?: DbExecutor): Promise<NodeRecord | null>;
  /**
   * Move a file, or a folder with everything below it, inside one space.
   * Names are left as they are. Refuses when a live node already has a path
   * the move would give. Answers how many nodes moved.
   */
  move(spaceId: string, fromPath: string, toPath: string, tx?: DbExecutor): Promise<number>;
  /** Remove a node, keeping its row. Answers whether a live node was there. */
  softDelete(id: string, tx?: DbExecutor): Promise<boolean>;
  /** Remove the file at `prefix` or every node below that folder (`''`: every node of the space). Answers how many. */
  softDeleteUnder(spaceId: string, prefix: string, tx?: DbExecutor): Promise<number>;
  /** Bring a removed node back. Refuses when a live node has taken its path or its public id. */
  restore(id: string, tx?: DbExecutor): Promise<NodeRecord | null>;
  /**
   * Delete a node for good, removed or not: its row, its versions and its
   * links. Nothing brings it back. Answers whether a row went.
   */
  purge(id: string, tx?: DbExecutor): Promise<boolean>;
  /**
   * Delete for good every node of a space, removed or not, with their
   * versions and links. The space's own node is not one of them. Answers how many.
   */
  purgeUnder(spaceId: string, tx?: DbExecutor): Promise<number>;
  /**
   * The files, in any space, whose name holds `text`, whatever its case:
   * shortest name first, at most `limit`. Folders and deleted files are left
   * out. Who may read each is the caller's to judge. `spaceIds`: only in these
   * spaces, so the limit is spent on files the caller may be answered.
   * `offset`: how many to pass over first, for a caller that reads on past
   * the ones it may not answer.
   */
  findFilesByName(text: string, limit: number, tx?: DbExecutor, spaceIds?: readonly string[], offset?: number): Promise<NodeRecord[]>;
  /** The deleted nodes of a space that had a path, last deleted first. */
  deletedIn(spaceId: string, tx?: DbExecutor): Promise<NodeRecord[]>;
  /** Remove for good every node deleted before `date`, with what hangs on it. Answers how many went. */
  purgeDeletedBefore(date: Date, tx?: DbExecutor): Promise<number>;
}

/** What a node was at one version. */
export interface NodeVersionSnapshot {
  readonly version: number;
  readonly name: string;
  readonly content?: string | null;
  readonly meta?: Record<string, unknown>;
  /** True for the version at which the node was removed. */
  readonly deleted?: boolean;
  readonly savedBy?: string | null;
}

export interface NodeVersionRecord {
  readonly nodeId: string;
  readonly version: number;
  readonly name: string;
  readonly content: string | null;
  readonly meta: Record<string, unknown>;
  readonly deleted: boolean;
  readonly savedBy: string | null;
  readonly savedAt: Date;
}

/** A version without its content, for a list. */
export type NodeVersionSummary = Omit<NodeVersionRecord, 'content' | 'meta'>;

/** The earlier versions of nodes whose history is not in git. */
export interface INodeVersionStore {
  /** Keep what the node was at `snapshot.version`. Recording a version twice keeps the first. */
  record(nodeId: string, snapshot: NodeVersionSnapshot, tx?: DbExecutor): Promise<void>;
  /** The node's versions, newest first, without their content. */
  list(nodeId: string): Promise<NodeVersionSummary[]>;
  get(nodeId: string, version: number): Promise<NodeVersionRecord | null>;
  /** Remove every version saved before `date`. Answers how many went. */
  pruneOlderThan(date: Date, tx?: DbExecutor): Promise<number>;
}

export interface EdgeRecord {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly kind: string;
  readonly createdAt: Date;
}

/** The typed links between nodes. */
export interface IEdgeStore {
  /** Link two nodes. Linking them again with the same kind changes nothing. */
  link(fromNode: string, toNode: string, kind: string, tx?: DbExecutor): Promise<void>;
  /** Take a link away. Answers whether there was one. */
  unlink(fromNode: string, toNode: string, kind: string, tx?: DbExecutor): Promise<boolean>;
  /** The links that start at the node, of one kind or of all. */
  outgoing(nodeId: string, kind?: string): Promise<EdgeRecord[]>;
  /** The links that end at the node, of one kind or of all. */
  incoming(nodeId: string, kind?: string): Promise<EdgeRecord[]>;
}

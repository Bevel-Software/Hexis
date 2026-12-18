import { sql } from 'drizzle-orm';
import { parse as parseYaml } from 'yaml';
import { setFrontmatterField } from '@bevel-software/platform-shared';
import { catFileBatchBytes } from '../../shared/cat-file-batch.js';
import { extractFrontmatter, extractFrontmatterId, resolveDeclaredId } from '../../shared/frontmatter-id.js';
import type { IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { isTextBytes } from '../../shared/utf8-text.js';
import type { DbExecutor } from '../database/index.js';
import { storedFileAddress, storedFileOf } from '../file-storage/index.js';
import { NodeRefusedError, type INodeStore, type NodeRecord, type UpsertFileInput } from '../nodes/index.js';
import { changesBetween, filesAt, hasCommit, headOf, sizesOf, type TreeChange, type TreeFile } from './git-tree-reads.js';
import type { TakenId } from './id-repair.js';

const log = logger('node-projection');

/** A space whose files live in a repository, as the projection needs it. */
export interface ProjectedSpace {
  readonly id: string;
  /** The folder of the repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  readonly repositoryKey: string;
  /** The repository's default branch, as git names it. */
  readonly gitBranch: string;
  /** The commit the space's nodes reflect; null before the first projection. */
  readonly nodesCommit: string | null;
}

export interface NodeProjectionDeps {
  git: IGitRunner;
  /** The folder of the repository with this key, on this machine. */
  repositoryDir: (repositoryKey: string) => string;
  /** The live spaces that have a repository, as they are in the database now. */
  spaces: () => Promise<ProjectedSpace[]>;
  /** Record the commit a space's nodes now reflect. */
  setNodesCommit: (spaceId: string, commit: string, tx: DbExecutor) => Promise<void>;
  nodes: INodeStore;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /** The ids of the folder nodes of a space that have access rules. A whole read keeps them when they are empty. */
  foldersWithRules?: (spaceId: string) => Promise<ReadonlySet<string>>;
  /** A text file larger than this keeps no copy of its content in the database. Default 4 MiB. */
  maxTextBytes?: number;
  /**
   * Asked in each transaction that writes nodes from git, before it writes:
   * whether git at `head` still is what the nodes are to become. The nodes
   * are the truth for a default branch (build note 22), and git follows
   * them: while a change made in Hexis waits for its commit, or once the
   * branch has moved past `head`, what was read from git is older than the
   * nodes, and writing it would put an old text back. The answer is given
   * under the lock a change takes, so no change lands in between. False:
   * nothing is written, and the next read does it. Absent: always written.
   */
  stillCurrent?: (space: ProjectedSpace, head: string, tx: DbExecutor) => Promise<boolean>;
}

/** What was read from git is older than the nodes by now: this read writes nothing more. */
class Overtaken extends Error {}

/** What one projection of one space did. */
export interface ProjectionOutcome {
  readonly spaceId: string;
  /** The commit the nodes reflect now; null when the repository has no such branch yet. */
  readonly commit: string | null;
  /** `none`: the nodes already reflected the commit. `changes`: only what changed was applied. `whole`: the whole folder was read. */
  readonly read: 'none' | 'changes' | 'whole';
  /** Files written (new, changed or moved). */
  readonly written: number;
  /** Files removed. */
  readonly removed: number;
  /** Markdown files kept without the id they declare, because another node has it: for `IdRepair`. */
  readonly idsTaken?: TakenId[];
}

/** The kind of the node of a folder. */
export const FOLDER_NODE_KIND = 'folder';
/** The kind of the node of an `access.md`. */
const ACCESS_FILE_NODE_KIND = 'access-rules';

const DEFAULT_MAX_TEXT_BYTES = 4 * 1024 * 1024;
/** More changes than this between two commits, and reading the whole folder is the cheaper way. */
const MAX_CHANGES_APPLIED = 2000;
/** Files written per transaction when a whole folder is read. */
const WHOLE_READ_CHUNK = 300;
/** Blobs read per git process, and their bytes together. */
const BLOBS_PER_READ = 400;
const BYTES_PER_READ = 48 * 1024 * 1024;
/** Git's mode for a symbolic link: its content is a path, not text of the knowledge base. */
const SYMLINK_MODE = '120000';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The folders a path lies in, nearest last: `a/b/c.md` is in `a` and `a/b`. */
function foldersOf(path: string): string[] {
  const out: string[] = [];
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) out.push(path.slice(0, at));
  return out;
}

/**
 * The id a Markdown file is given when it has none (D87): its name in lower
 * case, each run of other characters than letters and digits one `-`. A
 * skill keeps the id it is already known by (its `name`, else its folder):
 * writing another would change the skill links and allowed tools name.
 */
function idOfFile(input: UpsertFileInput): string {
  if (input.kind === 'skill') {
    const parts = input.path.split('/');
    const frontmatter = frontmatterOf(input.content ?? '') ?? {};
    return resolveDeclaredId(frontmatter, parts.length > 1 ? parts[parts.length - 2]! : 'skill');
  }
  const id = baseName(input.path).replace(/\.md$/i, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return id === '' ? 'page' : id;
}

/** The kind of the node of a file, from its name alone. */
export function fileNodeKind(path: string): string {
  const name = baseName(path);
  if (name === 'SKILL.md') return 'skill';
  if (name === 'access.md') return ACCESS_FILE_NODE_KIND;
  const lower = name.toLowerCase();
  if (lower.endsWith('.tool')) return 'tool';
  if (lower.endsWith('.md')) return 'page';
  return 'file';
}

/** What a file's frontmatter says; null when it has none or it does not parse to a mapping. */
function frontmatterOf(text: string): Record<string, unknown> | null {
  const split = extractFrontmatter(text);
  if (!split) return null;
  try {
    const parsed: unknown = parseYaml(split.frontmatter);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * What the node of the file at `path` of a space holds, from the file's name
 * and its text (null for a file whose text is not kept): its kind, its name,
 * and the id it declares. One shaping for a file read from a repository and
 * for one saved to a space kept in the database. The frontmatter is not kept
 * beside the text: it can name people, and only the text is encrypted.
 */
export function fileNodeInput(spaceId: string, path: string, content: string | null): UpsertFileInput {
  const markdown = content !== null && path.toLowerCase().endsWith('.md');
  return {
    spaceId,
    path,
    kind: fileNodeKind(path),
    name: baseName(path),
    content,
    publicId: markdown ? extractFrontmatterId(content) : null,
    // Said every time: a file saved as text or kept in git is no longer one the file storage holds.
    storageUrl: null,
  };
}

/** Whether a file is one the platform writes an id into when it has none (D87). */
function wantsAnId(input: UpsertFileInput): boolean {
  return !input.publicId && input.content !== null && input.kind !== ACCESS_FILE_NODE_KIND && input.path.toLowerCase().endsWith('.md');
}

/**
 * The text of a Markdown file with the id the platform would write into it,
 * for whoever writes many new files at once: a file that arrives with its id
 * needs no commit of its own afterwards. A file that has an id, and one that
 * gets none, comes back as it is. An id another node already has is numbered
 * by the repair, as for any file.
 */
export function withItsId(path: string, text: string): string {
  const input = fileNodeInput('', path, text);
  // A `SKILL.md` at the top of a space is named after the space, which only
  // its reader knows: no id is formed for it here.
  if (input.kind === 'skill' && !path.includes('/')) return text;
  return wantsAnId(input) ? setFrontmatterField(text, 'id', idOfFile(input)) : text;
}

/** A generated `access.md` and the folder it says it was written for. */
interface FolderClaim {
  /** The folder the file is in, by its path in the space. */
  readonly path: string;
  /** The id of the folder node the file names (`folder:` in its frontmatter). */
  readonly folderId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The folders the `access.md` files among `inputs` name. The one at the top of a space names the space, which does not move. */
function folderClaimsOf(inputs: readonly UpsertFileInput[]): FolderClaim[] {
  const claims: FolderClaim[] = [];
  for (const input of inputs) {
    if (input.kind !== ACCESS_FILE_NODE_KIND || !input.path.includes('/')) continue;
    const folderId = frontmatterOf(input.content ?? '')?.folder;
    if (typeof folderId === 'string' && UUID.test(folderId)) claims.push({ path: input.path.slice(0, input.path.lastIndexOf('/')), folderId });
  }
  return claims;
}

/**
 * Keeps the nodes of every space equal to the files of its repository's
 * default branch.
 *
 * Git is where a space's files are changed; this reads what a commit holds
 * and writes it to the `nodes` table, so that listings, search and access
 * can ask the database. Each space remembers the commit its nodes reflect.
 * From there to the branch's head only the changed files are read; with no
 * commit remembered, or one the repository no longer has, the whole folder
 * is read and whatever the nodes hold beyond it is removed.
 *
 * A file keeps its node when it moves: git names a move whose content is the
 * same, and a Markdown file carries its id with it. Every folder that holds
 * a file has a node too, so a rule can be attached to it.
 *
 * Running it twice, or on two server-workers at once, ends in the same nodes.
 */
export class NodeProjection {
  private readonly maxTextBytes: number;

  constructor(private readonly deps: NodeProjectionDeps) {
    this.maxTextBytes = deps.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
  }

  /** Bring every space up to its repository. One space failing does not stop the others. */
  async projectAll(): Promise<ProjectionOutcome[]> {
    return this.projectEach(await this.deps.spaces());
  }

  /** Bring the spaces of one repository up to it. */
  async projectRepository(repositoryKey: string): Promise<ProjectionOutcome[]> {
    return this.projectEach((await this.deps.spaces()).filter((space) => space.repositoryKey === repositoryKey));
  }

  private async projectEach(spaces: ProjectedSpace[]): Promise<ProjectionOutcome[]> {
    const outcomes: ProjectionOutcome[] = [];
    for (const space of spaces) {
      try {
        outcomes.push(await this.projectSpace(space));
      } catch (err) {
        log.error(`the nodes of space ${space.id} could not be brought up to its repository:`, { err });
      }
    }
    return outcomes;
  }

  /** Bring one space up to the head of its repository's default branch. */
  async projectSpace(space: ProjectedSpace): Promise<ProjectionOutcome> {
    const dir = this.deps.repositoryDir(space.repositoryKey);
    const head = await headOf(this.deps.git, dir, space.gitBranch);
    if (!head) return { spaceId: space.id, commit: null, read: 'none', written: 0, removed: 0 };
    if (head === space.nodesCommit) return { spaceId: space.id, commit: head, read: 'none', written: 0, removed: 0 };

    if (space.nodesCommit && (await hasCommit(this.deps.git, dir, space.nodesCommit))) {
      const changes = await changesBetween(this.deps.git, dir, space.nodesCommit, head, space.folder);
      if (changes.length <= MAX_CHANGES_APPLIED) return this.applyChanges(space, dir, head, changes);
    }
    return this.readWhole(space, dir, head).catch((err: unknown) => {
      if (!(err instanceof Overtaken)) throw err;
      // The next read does it, from where git is by then.
      return { spaceId: space.id, commit: space.nodesCommit, read: 'none' as const, written: 0, removed: 0 };
    });
  }

  /** The path inside the space of a path of the repository. */
  private inSpace(space: ProjectedSpace, repositoryPath: string): string {
    return space.folder === '' ? repositoryPath : repositoryPath.slice(space.folder.length + 1);
  }

  private async applyChanges(space: ProjectedSpace, dir: string, head: string, changes: TreeChange[]): Promise<ProjectionOutcome> {
    const written = changes.flatMap((change) => (change.kind === 'removed' ? [] : [change.file]));
    const sizes = await sizesOf(this.deps.git, dir, written.map((file) => file.blobId));
    const sized = written.map((file, i) => ({ ...file, size: sizes[i]! }));
    const inputs = await this.inputsFor(space, dir, sized);
    const movedFrom = new Map(changes.flatMap((change) => (change.kind === 'moved' ? [[change.file.path, change.from] as const] : [])));
    const removedPaths = changes.flatMap((change) => (change.kind === 'removed' ? [this.inSpace(space, change.path)] : []));

    return this.deps.transact(async (tx) => {
      // One projection of a space at a time, on every server-worker.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`node-projection:${space.id}`}))`);
      if (this.deps.stillCurrent && !(await this.deps.stillCurrent(space, head, tx))) {
        return { spaceId: space.id, commit: space.nodesCommit, read: 'none' as const, written: 0, removed: 0 };
      }
      // Moves first, so a file that took the path of a moved one finds it free.
      for (const [to, from] of movedFrom) {
        await this.deps.nodes.softDeleteUnder(space.id, this.inSpace(space, to), tx);
        await this.deps.nodes.move(space.id, this.inSpace(space, from), this.inSpace(space, to), tx);
      }
      // A Markdown file that moved AND changed is a removal and a new file to git: its id says it is the same file.
      const stillRemoved = new Set(removedPaths);
      for (const input of inputs) {
        if (!input.publicId) continue;
        const holder = await this.deps.nodes.byPublicId(input.publicId, tx);
        if (holder?.spaceId === space.id && holder.path && holder.path !== input.path && stillRemoved.has(holder.path)) {
          await this.deps.nodes.softDeleteUnder(space.id, input.path, tx);
          await this.deps.nodes.move(space.id, holder.path, input.path, tx);
          stillRemoved.delete(holder.path);
        }
      }
      let removed = 0;
      for (const path of stillRemoved) removed += await this.deps.nodes.softDeleteUnder(space.id, path, tx);
      const idsTaken: TakenId[] = [];
      for (const input of inputs) await this.write(input, tx, idsTaken);
      // Before the folders are made: a folder that moved keeps its node.
      await this.followFolders(space.id, folderClaimsOf(inputs), (path) => this.holdsFile(space.id, path, tx), tx);
      await this.ensureFolders(space.id, inputs.map((input) => input.path), tx);
      await this.dropEmptyFolders(space.id, [...removedPaths, ...[...movedFrom.values()].map((from) => this.inSpace(space, from))], tx);
      await this.deps.setNodesCommit(space.id, head, tx);
      return { spaceId: space.id, commit: head, read: 'changes' as const, written: inputs.length, removed, idsTaken };
    });
  }

  private async readWhole(space: ProjectedSpace, dir: string, head: string): Promise<ProjectionOutcome> {
    const files = await filesAt(this.deps.git, dir, head, space.folder);
    const kept = new Set<string>();
    const claims: FolderClaim[] = [];
    const idsTaken: TakenId[] = [];
    for (let at = 0; at < files.length; at += WHOLE_READ_CHUNK) {
      const inputs = await this.inputsFor(space, dir, files.slice(at, at + WHOLE_READ_CHUNK));
      await this.deps.transact(async (tx) => {
        if (this.deps.stillCurrent && !(await this.deps.stillCurrent(space, head, tx))) throw new Overtaken();
        for (const input of inputs) await this.write(input, tx, idsTaken);
        await this.ensureFolders(space.id, inputs.map((input) => input.path), tx);
      });
      for (const input of inputs) {
        kept.add(input.path);
        for (const folder of foldersOf(input.path)) kept.add(folder);
      }
      claims.push(...folderClaimsOf(inputs));
    }
    // A folder that moved keeps its node: before what the commit no longer holds is removed.
    if (claims.length > 0) {
      await this.deps.transact(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`node-projection:${space.id}`}))`);
        await this.followFolders(space.id, claims, async (path) => kept.has(path), tx);
      });
    }
    // Whatever the nodes hold that the commit does not: removed, page by page.
    // Not a folder that has access rules: it was reserved for what is about to be put in it.
    const ruled = (await this.deps.foldersWithRules?.(space.id)) ?? new Set<string>();
    const gone: string[] = [];
    for (let after: string | undefined; ; ) {
      const page = await this.deps.nodes.listUnder(space.id, '', { recursive: true, limit: 1000, after });
      for (const node of page.nodes) {
        if (!node.path || kept.has(node.path)) continue;
        if (node.kind === FOLDER_NODE_KIND && ruled.has(node.id)) continue;
        gone.push(node.id);
      }
      if (page.next === null) break;
      after = page.next;
    }
    return this.deps.transact(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`node-projection:${space.id}`}))`);
      // What the nodes hold beyond this commit may be a change made since: nothing is removed for it.
      if (this.deps.stillCurrent && !(await this.deps.stillCurrent(space, head, tx))) throw new Overtaken();
      let removed = 0;
      for (const id of gone) if (await this.deps.nodes.softDelete(id, tx)) removed += 1;
      await this.deps.setNodesCommit(space.id, head, tx);
      return { spaceId: space.id, commit: head, read: 'whole' as const, written: files.length, removed, idsTaken };
    });
  }

  /** What each file's node is to hold. The content of a text file is read from the repository. */
  private async inputsFor(space: ProjectedSpace, dir: string, files: readonly TreeFile[]): Promise<UpsertFileInput[]> {
    const texts = await this.textsOf(dir, files);
    return files.map((file) => {
      const text = texts.get(file.blobId) ?? null;
      // A file the file storage holds is its address in git (D15): the node keeps the address and
      // the file's own size, and no text. An address of another space's file is text like any other.
      const address = storedFileOf(text);
      const stored = address !== null && address.key.startsWith(`${space.id}/`) ? address : null;
      const input = fileNodeInput(space.id, this.inSpace(space, file.path), stored ? null : text);
      return {
        ...input,
        blobId: file.blobId,
        mode: file.mode,
        sizeBytes: stored ? stored.size : file.size,
        storageUrl: stored ? storedFileAddress(stored) : null,
      };
    });
  }

  /** The text of each blob that is text and small enough to keep, by blob id. */
  private async textsOf(dir: string, files: readonly TreeFile[]): Promise<Map<string, string>> {
    const wanted = new Map<string, number>();
    for (const file of files) {
      if (file.mode !== SYMLINK_MODE && file.size !== null && file.size <= this.maxTextBytes) wanted.set(file.blobId, file.size);
    }
    const texts = new Map<string, string>();
    let batch: string[] = [];
    let bytes = 0;
    const read = async (): Promise<void> => {
      if (batch.length === 0) return;
      const answers = await catFileBatchBytes(this.deps.git, dir, batch);
      answers.forEach((answer, i) => {
        // Text the database can hold: valid UTF-8 with no NUL character.
        if (answer.kind === 'blob' && isTextBytes(answer.bytes)) texts.set(batch[i]!, answer.bytes.toString('utf-8'));
      });
      batch = [];
      bytes = 0;
    };
    for (const [blobId, size] of wanted) {
      if (batch.length >= BLOBS_PER_READ || bytes + size > BYTES_PER_READ) await read();
      batch.push(blobId);
      bytes += size;
    }
    await read();
    return texts;
  }

  /**
   * Write one file's node. An id another node already has is not taken: the
   * file is kept without it, and the clash is added to `taken` for the repair.
   */
  private async write(input: UpsertFileInput, tx: DbExecutor, taken: TakenId[]): Promise<void> {
    try {
      // A savepoint, so a refused id leaves the transaction usable.
      await tx.transaction((inner) => this.deps.nodes.upsertFile(input, inner));
    } catch (err) {
      if (!(err instanceof NodeRefusedError) || !input.publicId) throw err;
      await this.deps.nodes.upsertFile({ ...input, publicId: null, meta: { ...input.meta, idTakenByAnotherNode: input.publicId } }, tx);
      taken.push({ spaceId: input.spaceId, path: input.path, id: input.publicId });
      return;
    }
    // A Markdown file carries its id (D78, D81): one with none gets one formed
    // from its name (D87). A generated `access.md` is the platform's own file.
    if (wantsAnId(input)) {
      // A file that lost its id gets back the one its node had last (D87).
      const node = await this.deps.nodes.byPath(input.spaceId, input.path, tx);
      const former = (node?.meta as { formerIds?: unknown } | null | undefined)?.formerIds;
      const last = Array.isArray(former) ? former[former.length - 1] : undefined;
      taken.push({ spaceId: input.spaceId, path: input.path, id: typeof last === 'string' ? last : idOfFile(input), missing: true });
    }
  }

  /** Whether a file is below `folder` in the nodes as they are now. */
  private async holdsFile(spaceId: string, folder: string, tx: DbExecutor): Promise<boolean> {
    for (let after: string | undefined; ; ) {
      const page = await this.deps.nodes.listUnder(spaceId, folder, { recursive: true, limit: 200, after }, tx);
      if (page.nodes.some((node) => node.kind !== FOLDER_NODE_KIND)) return true;
      if (page.next === null) return false;
      after = page.next;
    }
  }

  /**
   * Keep the node of a folder that moved, or came back.
   *
   * A generated `access.md` names the folder it was written for. When the
   * node it names is a folder of this space that is somewhere else, and that
   * place holds no file any more (`holds`), the folder moved: its node is
   * put where the file now is, and the rules on it go with it. A node that
   * was removed is brought back the same way: a folder that is restored has
   * its rules again. This holds for a move merged from a draft and for one
   * made on the git host.
   *
   * A file that names a folder which still holds files where it is, is
   * ignored: of two files that claim one folder, the one at the node's own
   * path wins. So is a file in a place whose folder node has rules of its
   * own. Only the folder's identity is read from the file, never a rule.
   */
  private async followFolders(spaceId: string, claims: readonly FolderClaim[], holds: (path: string) => Promise<boolean>, tx: DbExecutor): Promise<void> {
    if (claims.length === 0) return;
    const named: Array<{ claim: FolderClaim; node: NodeRecord }> = [];
    for (const claim of claims) {
      const node = await this.deps.nodes.get(claim.folderId, tx);
      if (node?.spaceId === spaceId && node.kind === FOLDER_NODE_KIND && node.path !== null) named.push({ claim, node });
    }
    if (named.length === 0) return;
    const ruled = (await this.deps.foldersWithRules?.(spaceId)) ?? new Set<string>();
    // Deepest first: a folder inside a moved folder is followed before what is left of its old place goes.
    named.sort((a, b) => b.node.path!.length - a.node.path!.length || (a.claim.path < b.claim.path ? -1 : 1));
    for (const { claim, node: asNamed } of named) {
      try {
        // A savepoint, so a move that is refused leaves the transaction usable.
        await tx.transaction(async (inner) => {
          // Read again: an earlier claim may have moved it.
          const node = await this.deps.nodes.get(asNamed.id, inner);
          if (!node || node.path === null) return;
          const live = node.deletedAt === null;
          if (live && (node.path === claim.path || (await holds(node.path)))) return;
          const there = await this.deps.nodes.byPath(spaceId, claim.path, inner);
          if (there && there.id !== node.id && (there.kind !== FOLDER_NODE_KIND || ruled.has(there.id))) return;
          if (live) {
            // What is left below the old place is in the commit no more.
            for (;;) {
              const below = await this.deps.nodes.listUnder(spaceId, node.path, { recursive: true, limit: 500 }, inner);
              for (const left of below.nodes) await this.deps.nodes.softDelete(left.id, inner);
              if (below.next === null) break;
            }
          } else if (!(await this.deps.nodes.restore(node.id, inner))) {
            // Its old place is taken: it stays removed, and nothing here changed.
            return;
          }
          // The folder node made for the new place gives way to the one that moved there.
          if (there && there.id !== node.id) await this.deps.nodes.softDelete(there.id, inner);
          if (node.path !== claim.path) await this.deps.nodes.move(spaceId, node.path, claim.path, inner);
          await this.deps.nodes.update(node.id, { name: baseName(claim.path) }, inner);
        });
      } catch (err) {
        if (!(err instanceof NodeRefusedError)) throw err;
        log.warn(`the folder ${asNamed.id} of space ${spaceId} could not follow its access.md to "${claim.path}": ${err.message}`);
      }
    }
  }

  /** Give every folder that holds one of these paths its node. */
  private async ensureFolders(spaceId: string, paths: readonly string[], tx: DbExecutor): Promise<void> {
    const folders = new Set<string>();
    for (const path of paths) for (const folder of foldersOf(path)) folders.add(folder);
    for (const folder of folders) {
      const there = await this.deps.nodes.byPath(spaceId, folder, tx);
      if (there?.kind === FOLDER_NODE_KIND) continue;
      await this.deps.nodes.upsertFile({ spaceId, path: folder, kind: FOLDER_NODE_KIND, name: baseName(folder) }, tx);
    }
  }

  /** Remove the node of every folder that held one of these paths and now holds nothing. Deepest first. */
  private async dropEmptyFolders(spaceId: string, paths: readonly string[], tx: DbExecutor): Promise<void> {
    const folders = new Set<string>();
    for (const path of paths) for (const folder of foldersOf(path)) folders.add(folder);
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
      const inside = await this.deps.nodes.listUnder(spaceId, folder, { limit: 1 }, tx);
      if (inside.nodes.length > 0) continue;
      const node = await this.deps.nodes.byPath(spaceId, folder, tx);
      if (node?.kind === FOLDER_NODE_KIND) await this.deps.nodes.softDelete(node.id, tx);
    }
  }
}

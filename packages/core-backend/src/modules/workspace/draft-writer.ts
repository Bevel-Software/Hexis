import path from 'node:path';
import { NotDirectoryError, PermissionError } from '@mastra/core/workspace';
import type { DraftStore } from './draft-store.js';
import { StoredFileError, storedFileOf } from '../file-storage/index.js';
import { gitBlobSha, objectFormatOf } from '../../shared/git-blob-sha.js';
import type { StoreReadFiles } from './workspace.service.js';
import type { StoreReadFilesystem } from './store-read-filesystem.js';

/** One file's save of a draft not in a commit yet, as it is recorded and put back. */
export interface DraftSaveRecord {
  readonly path: string;
  readonly blobId: string | null;
  readonly mode: '100644' | '100755' | '120000' | null;
  readonly authorEmail: string;
  readonly authorName: string;
  /** The person behind the author, when the author is a bot. */
  readonly madeBy?: { name: string; email: string };
  /** What the file held when it was saved, as a content id; null when no file was there (`change_queue_items.base_blob_id`). */
  readonly baseBlobId: string | null;
}

/** Where a draft's saves are held until a bundle commits them (`DraftSavesService`). */
export interface DraftSaveSink {
  recordMany(inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>): Promise<void>;
  saveAt(workspaceId: string, path: string): Promise<DraftSaveRecord | null>;
  forget(workspaceId: string, path: string): Promise<void>;
}

/** What a draft with no checkout is read through, fresh for each operation (`WorkspaceService.storeWritePlaceOf`). */
export interface DraftReadNow {
  /** The draft's files now: its commit with its saves. */
  files(): Promise<StoreReadFiles>;
  /** The read-only filesystem of the draft now, as the read tools have it. */
  reader(): Promise<StoreReadFilesystem>;
}

/**
 * The review ledger of a draft with no checkout, as its writers keep it (the
 * diff module's `DraftReviewLedger`): an agent's change is noted with what
 * the file held before, so its person can review it; a person's own change
 * confirms the file as it now is. Paths are from the repository root.
 */
export interface DraftReviewSink {
  /** Answers the paths it made a row for: those that had none. */
  noteBefore(workspaceId: string, entries: ReadonlyArray<{ path: string; before: Buffer | null }>): Promise<readonly string[]>;
  confirm(workspaceId: string, paths: readonly string[]): Promise<void>;
}

/** Whose change a writer records: an agent's is reviewed by its person, a person's own is not. */
export type DraftWriterKind = 'agent' | 'person';

/** What every writer of drafts with no checkout shares: set once by the composition root. */
export interface DraftWriteDeps {
  readonly store: DraftStore;
  readonly saves: DraftSaveSink;
  /** Absent, no change is noted for review (a harness about the saves alone). */
  readonly review?: DraftReviewSink;
  /**
   * What a save of `bytes` at a path (from the repository's root) holds in
   * the repository: the address of the file, when the deployment's file
   * storage took it (D15), else the bytes. `before` is what the repository
   * holds there now. Absent: always the bytes. `movedFrom`: `bytes` are an
   * address, moved here from that path by the same change.
   */
  readonly stored?: (workspaceId: string, repositoryPath: string, bytes: Buffer, before: Buffer | null, movedFrom?: string) => Promise<Buffer>;
  /**
   * Whether `bytes` are the address of a file the file storage kept from disk
   * for a write at this path that is not over yet (`FileStorage.keepFile`):
   * then the address is the file, and is saved as it is.
   */
  readonly placing?: (workspaceId: string, repositoryPath: string, bytes: Buffer) => boolean;
}

/** The one draft a writer writes to. */
export interface DraftWritePlace {
  readonly workspaceId: string;
  readonly branch: string;
  /** The repository folder (`<workspace>/<kbDir>`), under which the draft's paths are named. No folder is there. */
  readonly repoDir: string;
  readonly read: DraftReadNow;
}

/** What is at a path of the draft now, for a change to it. */
export interface DraftEntry {
  readonly kind: 'file' | 'dir' | null;
  readonly bytes: Buffer | null;
  readonly mode: string | null;
}

/** One file's change: its new content (null removes it) and mode, and what it held before (for the access flag). */
export interface DraftChange {
  /** Absolute, under the repository folder. */
  readonly abs: string;
  readonly bytes: Buffer | null;
  readonly mode: string | null;
  readonly before: Buffer | null;
}

export interface DraftAuthor {
  /** The account's id, kept beside a change to the nodes. Absent, or no account's: the change names nobody there. */
  readonly id?: string;
  readonly email: string;
  readonly name: string;
  /** The person behind the author, when the author is a bot acting through their connection. */
  readonly madeBy?: { name: string; email: string };
}

/**
 * Whom a write to a draft is made as, from the account making it: its address
 * and name, and, when the account is a bot, the person behind it. ONE
 * spelling, so no writer names a bot and drops the person.
 */
export function draftAuthorOf(user: DraftAuthor): DraftAuthor {
  return { ...(user.id ? { id: user.id } : {}), email: user.email, name: user.name, ...(user.madeBy ? { madeBy: user.madeBy } : {}) };
}

export const FILE_MODE = '100644';
export const EXECUTABLE_MODE = '100755';

/**
 * Writes to a draft with no checkout: a change puts its content in the store
 * and records the file's save in the database (the change queue) as its author;
 * nothing is written to a disk and no folder is made. Every file of one
 * `record` is recorded together, so a change of several files (a move) never
 * half-lands. The bundler later commits the draft's saves, one commit per
 * author. Shared by the agent's filesystem (`StoreLockingFilesystem`) and the
 * app's writes (`WorkspaceService`), which keep their own locks and guards.
 */
export class DraftWriter {
  constructor(
    readonly place: DraftWritePlace,
    private readonly deps: DraftWriteDeps,
    /** Whose changes these are, for the review ledger (`DraftReviewSink`). */
    private readonly by: DraftWriterKind = 'person',
  ) {}

  /** Whether `abs` is inside the repository folder (the folder itself is not). */
  holds(abs: string): boolean {
    const rel = path.relative(this.place.repoDir, abs);
    // Outside is the `..` folder itself or a path through it; a file named `..notes.md` is inside.
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  }

  /** `abs` from the repository root, `/`-separated: the key of its save. Refused outside the repository. */
  keyOf(abs: string, shownAs: string): string {
    if (!this.holds(abs)) throw new PermissionError(shownAs, 'write');
    return path.relative(this.place.repoDir, abs).split(path.sep).join('/');
  }

  /**
   * What is at `abs` now: nothing, a folder, or a file with its bytes and
   * mode. Refused as the disk refuses a write there: a path through a link
   * the repository holds, or below a file. `shownAs` is the path the refusal
   * names.
   */
  async at(abs: string, shownAs: string): Promise<DraftEntry> {
    if (!this.holds(abs)) throw new PermissionError(shownAs, 'write');
    const files = await this.place.read.files();
    if (await files.linkAlong(abs)) throw new PermissionError(shownAs, 'write');
    await this.refuseBelowFile(files, abs, shownAs);
    const entry = await files.lstatOrNull(abs);
    if (entry === null) return { kind: null, bytes: null, mode: null };
    if (entry.isDirectory()) return { kind: 'dir', bytes: null, mode: null };
    // As the repository holds them: a save is made over these, and a move takes them along as they are.
    return { kind: 'file', bytes: await files.keptBytes(abs), mode: await files.modeOf(abs) };
  }

  /** What a reader is shown for the file at `abs`, whose `bytes` are as {@link at} answers them: the file itself, where they are its address. */
  async shown(abs: string, bytes: Buffer | null): Promise<Buffer | null> {
    if (bytes === null || storedFileOf(bytes) === null) return bytes;
    return (await this.place.read.files()).readBytes(abs);
  }

  /** Refuse `abs` when a file stands where one of its folders would be: nothing is below a file, as on a disk (`ENOTDIR`). */
  private async refuseBelowFile(files: StoreReadFiles, abs: string, shownAs: string): Promise<void> {
    const root = this.place.repoDir;
    for (let dir = path.dirname(abs); dir !== root && dir.startsWith(root); dir = path.dirname(dir)) {
      if ((await files.lstatOrNull(dir))?.isFile()) throw new NotDirectoryError(shownAs);
    }
  }

  /** The files below the folder `abs`, absolute; just `abs` when it is not a folder. */
  async filesBelow(abs: string): Promise<string[]> {
    const files = await this.place.read.files();
    if (!(await files.lstatOrNull(abs))?.isDirectory()) return [abs];
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const e of (await files.listDir(dir)) ?? []) {
        const child = path.join(dir, e.name);
        if (e.isDirectory()) await walk(child);
        else out.push(child);
      }
    };
    await walk(abs);
    return out;
  }

  /**
   * The changes that remove what is at `abs`: the file (or the link itself,
   * as the disk removes a link and not what it points at), or every file
   * below the folder; none when nothing is there. Refused when `abs` is
   * reached through a link.
   */
  async removalOf(abs: string, shownAs: string): Promise<DraftChange[]> {
    if (!this.holds(abs)) throw new PermissionError(shownAs, 'write');
    const files = await this.place.read.files();
    if (await files.linkAlong(path.dirname(abs))) throw new PermissionError(shownAs, 'write');
    await this.refuseBelowFile(files, abs, shownAs);
    const entry = await files.lstatOrNull(abs);
    if (entry === null) return [];
    const out: DraftChange[] = [];
    for (const file of entry.isDirectory() ? await this.filesBelow(abs) : [abs]) {
      const at = await files.lstatOrNull(file);
      out.push({ abs: file, bytes: null, mode: null, before: at?.isFile() ? await files.keptBytes(file) : null });
    }
    return out;
  }

  /**
   * Put each change's content in the store and record every save together,
   * as `author`. Answers each file's save as it was before, by key, for the
   * keys `wantPrior` asks for: what a discard puts back.
   */
  async record(
    changes: ReadonlyArray<DraftChange>,
    author: DraftAuthor,
    wantPrior: (key: string) => boolean = () => false,
  ): Promise<Map<string, DraftSaveRecord | null>> {
    const { workspaceId, branch } = this.place;
    const priors = new Map<string, DraftSaveRecord | null>();
    const rows: Array<DraftSaveRecord & { workspaceId: string; branch: string }> = [];
    for (const change of changes) {
      const key = this.keyOf(change.abs, change.abs);
      if (wantPrior(key) && !priors.has(key)) priors.set(key, await this.deps.saves.saveAt(workspaceId, key));
      const blobId = change.bytes === null ? null : await this.deps.store.putContent(await this.kept(key, change.bytes, change.before, changes));
      // What the save was made over. Its id is worked out here where the new content's id says which
      // hash the repository uses; a removal has none to say it, so the repository is asked (the content is in it already).
      const baseBlobId =
        change.before === null
          ? null
          : blobId !== null
            ? gitBlobSha(change.before, objectFormatOf(blobId))
            : await this.deps.store.putContent(change.before);
      rows.push({
        workspaceId,
        branch,
        path: key,
        blobId,
        mode: blobId === null ? null : (change.mode as DraftSaveRecord['mode']),
        authorEmail: author.email,
        authorName: author.name,
        ...(author.madeBy ? { madeBy: author.madeBy } : {}),
        baseBlobId,
      });
    }
    if (rows.length === 0) return priors;
    // Noted before the saves land, so a change is never there without what it replaced;
    // confirmed after, so a file is never confirmed as something it is not yet.
    let noted: readonly string[] = [];
    if (this.by === 'agent') {
      noted = (await this.deps.review?.noteBefore(workspaceId, changes.map((c, i) => ({ path: rows[i]!.path, before: c.before })))) ?? [];
    }
    try {
      await this.deps.saves.recordMany(rows);
    } catch (err) {
      // No save landed, so there is no change to review: the rows made for it go (and only those).
      await this.deps.review?.confirm(workspaceId, noted).catch(() => undefined);
      throw err;
    }
    if (this.by === 'person') await this.deps.review?.confirm(workspaceId, rows.map((r) => r.path));
    return priors;
  }

  /**
   * What the repository holds for a save of `bytes` at `key`: the bytes, or
   * the address of the file when the file storage took it. An address is
   * saved only where it is there already, unchanged, or where the same
   * change takes it away elsewhere (a move): one written by hand could name
   * a file its writer may not read.
   */
  private async kept(key: string, bytes: Buffer, before: Buffer | null, changes: ReadonlyArray<DraftChange>): Promise<Buffer> {
    if (storedFileOf(bytes)) {
      if (before?.equals(bytes)) return bytes;
      // A move: `stored` says what the file is at its new place (one of that space, when it changes space).
      const from = changes.find((other) => other.bytes === null && other.before?.equals(bytes));
      if (from) return this.deps.stored ? this.deps.stored(this.place.workspaceId, key, bytes, before, this.keyOf(from.abs, from.abs)) : bytes;
      if (this.deps.placing?.(this.place.workspaceId, key, bytes)) return bytes;
      throw new StoredFileError(`"${key}" would hold the address of a stored file, which only Hexis writes. Copy the file itself.`, 400, 'stored-file-address');
    }
    return this.deps.stored ? this.deps.stored(this.place.workspaceId, key, bytes, before) : bytes;
  }

  /** Put back `key`'s earlier save, or none (the commit holds the file as it was). */
  async restore(key: string, prior: DraftSaveRecord | null): Promise<void> {
    const { workspaceId, branch } = this.place;
    if (prior === null) await this.deps.saves.forget(workspaceId, key);
    else await this.deps.saves.recordMany([{ ...prior, workspaceId, branch }]);
  }
}

import path from 'node:path';
import type { FileDiffPayload, PendingChange, ReviewSession, ChangeKind } from '@bevel-software/platform-shared';
import type { IDiffService } from './diff.interface.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { WorkspaceMutex } from '../kb-fs/index.js';
import { isAbsence } from '../../shared/fs.contract.js';
import { isDiffable } from './diff.config.js';
import { assertWithinDirectory } from '../../shared/path-containment.js';
import { assertNotGitInternals } from '../../shared/git-internals.js';
import { countLineChanges } from './line-diff.js';
import { branchForWorkspaceId } from '../../shared/workspace-id.js';

/**
 * The review of what an agent changed on a draft. See `diff.interface.ts`.
 *
 * A draft is read from the repository, and its ledger is one row per file an
 * agent changed, holding what the file was before (`DraftReviewRows`). A
 * default branch has nothing to review: a change to it is live at once.
 */
export class DiffService implements IDiffService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly mutex: WorkspaceMutex,
    private readonly kbDirName: string,
  ) {}

  private draftLedger: DraftReviewRows | null = null;

  /** The ledger the review is kept in. Until it is given, nothing is pending anywhere. */
  reviewDraftsWith(ledger: DraftReviewRows): void {
    this.draftLedger = ledger;
  }

  // ── public API ─────────────────────────────────────────────────

  async currentSession(workspaceId: string): Promise<ReviewSession | null> {
    return this.mutex.run(workspaceId, () => this.sessionUnlocked(workspaceId));
  }

  async fileDiff(workspaceId: string, relativePath: string): Promise<FileDiffPayload> {
    return this.mutex.run(workspaceId, async () => {
      const draft = await this.draftOf(workspaceId);
      // Nothing is pending on a default branch, so no path of it has a diff to show.
      if (!draft) throw new Error(`Path not in pending changes: ${relativePath}`);
      // Resolved, and so judged (git folder, containment), before anything is read.
      const fileAbs = await this.resolve(draft.workspaceDir, relativePath);
      const current = await draft.read(fileAbs);
      const key = this.repoPathOf(relativePath);
      const row = key === null ? undefined : await draft.rows.before(workspaceId, key);
      // A file with no row is as it was.
      const before = row ? row.before : current;
      if (current === null && before === null) {
        // The caller asked for a diff of a path that was never there.
        throw new Error(`Path not in pending changes: ${relativePath}`);
      }
      const isBinary = (current !== null && looksBinary(current)) || (before !== null && looksBinary(before));
      const kind: ChangeKind = before === null ? 'added' : current === null ? 'deleted' : 'modified';
      return {
        path: relativePath,
        kind,
        baseline: before && !isBinary ? before.toString('utf-8') : null,
        current: current && !isBinary ? current.toString('utf-8') : null,
        isBinary,
      };
    });
  }

  async acceptOne(workspaceId: string, relativePath: string): Promise<ReviewSession | null> {
    return this.mutex.run(workspaceId, async () => {
      const draft = await this.draftOf(workspaceId);
      if (!draft) return null;
      // The file is confirmed as it is, and its row goes. Only as it stood
      // when this was asked: a save an agent makes while this runs keeps its row (`asOf`).
      const asOf = await draft.rows.clock();
      await this.resolve(draft.workspaceDir, relativePath);
      const key = this.repoPathOf(relativePath);
      if (key !== null) await draft.rows.confirm(workspaceId, [key], asOf);
      return this.sessionUnlocked(workspaceId);
    });
  }

  async forgetDraft(workspaceId: string): Promise<void> {
    // In the workspace's turn, as every read and settlement of the ledger is: never beside one of them.
    await this.mutex.run(workspaceId, async () => {
      await this.draftLedger?.clear(workspaceId);
    });
  }

  async acceptAll(workspaceId: string, paths?: string[]): Promise<void> {
    return this.mutex.run(workspaceId, async () => {
      const draft = await this.draftOf(workspaceId);
      if (!draft) return;
      // What is confirmed is what was read: a file an agent saves again
      // between the read and the confirmation keeps its row, and is shown again.
      const asOf = await draft.rows.clock();
      const allowed = paths ? new Set(paths) : null;
      const pending = (await this.pendingOf(workspaceId, draft)).filter((c) => !allowed || allowed.has(c.path));
      await draft.rows.confirm(workspaceId, pending.map((c) => this.repoPathOf(c.path)!), asOf);
    });
  }

  async revertPlan(workspaceId: string, paths: string[]): Promise<{ writes: { path: string; content: Buffer }[]; deletes: string[] }> {
    return this.mutex.run(workspaceId, async () => {
      const draft = await this.draftOf(workspaceId);
      if (!draft) return { writes: [], deletes: [] };
      // Each file's row says what to put back. Nothing is written here; the
      // caller writes the plan as saves. A row goes here only as it stood
      // when the plan was read (`asOf`): the caller has no lock on these
      // files yet, and an agent's save that lands meanwhile is a change this
      // plan knows nothing of.
      const asOf = await draft.rows.clock();
      const writes: { path: string; content: Buffer }[] = [];
      const deletes: string[] = [];
      const settled: string[] = [];
      for (const rel of paths) {
        // Resolved before the diffable test: the git folder is refused for every path the caller names.
        const fileAbs = await this.resolve(draft.workspaceDir, rel);
        const key = this.repoPathOf(rel);
        if (!isDiffable(rel) || key === null) continue;
        const row = await draft.rows.before(workspaceId, key);
        if (!row) continue;
        if (row.before !== null) writes.push({ path: rel, content: row.before });
        // A file that was not there before and is not there now needs no removal: its row alone goes.
        else if ((await draft.read(fileAbs)) !== null) deletes.push(rel);
        else settled.push(key);
      }
      await draft.rows.confirm(workspaceId, settled, asOf);
      return { writes, deletes };
    });
  }

  // ── internals (mutex assumed held) ──────────────────────────────────────

  private async sessionUnlocked(workspaceId: string): Promise<ReviewSession | null> {
    const draft = await this.draftOf(workspaceId);
    if (!draft) return null;
    const changes = await this.pendingOf(workspaceId, draft);
    if (changes.length === 0) return null;
    return {
      branchName: branchForWorkspaceId(workspaceId),
      baselineRef: '',
      createdAt: new Date(0).toISOString(),
      changes,
    };
  }

  /** The draft the workspace is, as the review reads it; null for a default branch, which has nothing to review. */
  private async draftOf(workspaceId: string): Promise<Draft | null> {
    const rows = this.draftLedger;
    if (!rows) return null;
    const place = await this.workspaceService.readPlaceOf(workspaceId);
    const store = place.store;
    if (!store) return null;
    const repoDir = place.repoDir;
    const under = (abs: string) => {
      const rel = path.relative(repoDir, abs);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    return {
      workspaceDir: path.dirname(repoDir),
      rows,
      // Nothing there, or a folder, is no file to diff; any other failure
      // (git, the object store) is said, never read as an added or deleted file.
      read: async (abs) => {
        if (!under(abs)) return null;
        try {
          return await store.files.readBytes(abs);
        } catch (err) {
          if (isAbsence(err) || (err as { code?: unknown }).code === 'EISDIR') return null;
          throw err;
        }
      },
    };
  }

  /** A workspace-relative path as the ledger names it, from the repository root; null outside the repository folder. */
  private repoPathOf(relativePath: string): string | null {
    const rel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    return rel.startsWith(`${this.kbDirName}/`) ? rel.slice(this.kbDirName.length + 1) : null;
  }

  /**
   * The pending changes of a draft: each file with a row whose content now
   * is not what the row holds. A row whose file is as it was again (an
   * agent's change undone) is removed once it has stood a minute: sooner, it
   * may be a change whose save is still on its way.
   */
  private async pendingOf(workspaceId: string, draft: Draft): Promise<PendingChange[]> {
    const pending: PendingChange[] = [];
    const settled: string[] = [];
    const now = Date.now();
    const asOf = await draft.rows.clock();
    for (const [key, row] of await draft.rows.rows(workspaceId)) {
      const rel = `${this.kbDirName}/${key}`;
      if (!isDiffable(rel)) continue;
      const [current, before] = await Promise.all([
        draft.read(path.resolve(draft.workspaceDir, rel)),
        row.blobId === null ? null : draft.rows.bytesOf(row.blobId, workspaceId),
      ]);
      const change = pendingBetween(rel, current, before);
      if (change) pending.push(change);
      else if (now - row.notedAt.getTime() > SETTLED_AFTER_MS) settled.push(key);
    }
    // Only the rows as they were read: one an agent changed again meanwhile is no longer settled.
    await draft.rows.confirm(workspaceId, settled, asOf);
    pending.sort((a, b) => a.path.localeCompare(b.path));
    return pending;
  }

  /**
   * Where `relativePath` is in the workspace. Every review operation
   * resolves its path here, so the git folder is refused for all of them in
   * one place, links into it included. The caller's SPELLING is what is
   * judged, not the resolved path: `path.resolve` reads a backslash as an
   * ordinary character and carries a leading climb out of the workspace.
   */
  private async resolve(workspaceDir: string, relativePath: string): Promise<string> {
    const fileAbs = path.resolve(workspaceDir, relativePath);
    await assertNotGitInternals(workspaceDir, relativePath);
    assertWithinDirectory(fileAbs, workspaceDir);
    return fileAbs;
  }
}

// ── module-private helpers ────────────────────────────────────────────

/** How long a row whose file is as it was again stands before it is removed (`pendingOf`). */
const SETTLED_AFTER_MS = 60_000;

/** One file's row of a draft's review ledger. */
export interface DraftReviewRow {
  /** What the file held before, as a content id; null when it was not there. */
  readonly blobId: string | null;
  readonly notedAt: Date;
}

/** The review ledger of drafts, as the review reads and settles it (`DraftReviewLedger`). */
export interface DraftReviewRows {
  rows(workspaceId: string): Promise<Map<string, DraftReviewRow>>;
  before(workspaceId: string, path: string): Promise<{ before: Buffer | null } | undefined>;
  /** The bytes kept under `blobId` in the repository the workspace is a branch of. */
  bytesOf(blobId: string, workspaceId: string): Promise<Buffer>;
  /** `asOf` (from `clock`, taken before the files were read): only the rows no agent changed again since. */
  confirm(workspaceId: string, paths: readonly string[], asOf?: { readonly at: string }): Promise<void>;
  /** The moment now, on the clock the rows are stamped with. */
  clock(): Promise<{ readonly at: string }>;
  clear(workspaceId: string): Promise<void>;
}

/** A draft as the review reads it: its folder's name (no folder is made), its ledger, and a file's bytes from the repository. */
interface Draft {
  readonly workspaceDir: string;
  readonly rows: DraftReviewRows;
  /** A file's bytes; null when it cannot be read (absent, a folder). */
  read(abs: string): Promise<Buffer | null>;
}

function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  return sample.indexOf(0) !== -1;
}

/** The pending change of one file between what it holds now (`current`) and what it held when last confirmed (`before`); null when they are the same. */
function pendingBetween(relativePath: string, current: Buffer | null, before: Buffer | null): PendingChange | null {
  if (current === null && before === null) return null;
  if (current !== null && before !== null && current.equals(before)) return null;

  // Either side being binary is enough to disable text decoding: the
  // pending list and `fileDiff` then agree on what is binary.
  const isBinary = (current !== null && looksBinary(current)) || (before !== null && looksBinary(before));
  const kind: ChangeKind = before === null ? 'added' : current === null ? 'deleted' : 'modified';
  let linesAdded: number | null = null;
  let linesRemoved: number | null = null;
  if (!isBinary) {
    const counts = countLineChanges(before === null ? '' : before.toString('utf-8'), current === null ? '' : current.toString('utf-8'));
    linesAdded = counts.added;
    linesRemoved = counts.removed;
  }
  return { path: relativePath, kind, isBinary, linesAdded, linesRemoved };
}

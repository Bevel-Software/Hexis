import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileDiffPayload, PendingChange, ReviewSession, ChangeKind } from '@bevel-software/platform-shared';
import type { IDiffService } from './diff.interface.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { WorkspaceMutex } from '../kb-fs/index.js';
import { gitDirOf } from '../kb-fs/index.js';
import { isAbsence, type ITreeWalker, type TreeWalkOptions } from '../../shared/fs.contract.js';
import { isDiffable } from './diff.config.js';
import { assertWithinDirectory } from '../../shared/path-containment.js';
import { assertNotGitInternals, hasGitInternalsSegment } from '../../shared/git-internals.js';
import { countLineChanges } from './line-diff.js';
import { branchForWorkspaceId } from '../../shared/workspace-id.js';

/**
 * On-disk backup ledger. Owns `<backupsRoot>/<userId>/<repoName>/...` and
 * exposes pending-change / accept / reject ops over it. See `diff.interface.ts`
 * for trigger semantics.
 */
export class DiffService implements IDiffService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly mutex: WorkspaceMutex,
    private readonly workspacesRoot: string,
    private readonly backupsRoot: string,
    private readonly kbDirName: string,
    private readonly disk: ITreeWalker,
  ) {}

  // ── public API ──────────────────────────────────────────────────────────

  async resetBackup(workspaceId: string): Promise<void> {
    return this.mutex.run(workspaceId, () => this.reseedUnlocked(workspaceId));
  }

  async resetBackupUnlocked(workspaceId: string): Promise<void> {
    return this.reseedUnlocked(workspaceId);
  }

  async currentSession(workspaceId: string): Promise<ReviewSession | null> {
    return this.mutex.run(workspaceId, () => this.sessionUnlocked(workspaceId));
  }

  async fileDiff(workspaceId: string, relativePath: string): Promise<FileDiffPayload> {
    return this.mutex.run(workspaceId, async () => {
      // Resolved — and so judged, git folder and containment, links followed
      // — BEFORE the ledger is seeded: the seed copies the whole tree, which
      // a refused request must not set in motion, and a seed that failed
      // would otherwise mask the refusal. The pair needs no ledger to resolve.
      const side = await this.readSide(workspaceId);
      const { fileAbs, backupAbs } = await this.resolvePair(workspaceId, relativePath, side.workspaceDir);
      // Seed the backup ledger if this is the first call on a fresh workspace
      // — otherwise every untouched file would surface as `kind: 'added'`
      // because the backup side is empty.
      await this.ensureSeededUnlocked(workspaceId, side);
      const [diskBuf, backupBuf] = await Promise.all([side.read(fileAbs), fs.readFile(backupAbs).catch(() => null)]);
      if (diskBuf === null && backupBuf === null) {
        // Path doesn't exist on either side — the caller asked for a diff of
        // a path that was never tracked. Fail fast instead of returning a
        // garbage `modified` payload with both sides null.
        throw new Error(`Path not in pending changes: ${relativePath}`);
      }
      const isBinary =
        (diskBuf !== null && looksBinary(diskBuf)) ||
        (backupBuf !== null && looksBinary(backupBuf));
      const kind: ChangeKind =
        backupBuf === null ? 'added' : diskBuf === null ? 'deleted' : 'modified';
      return {
        path: relativePath,
        kind,
        baseline: backupBuf && !isBinary ? backupBuf.toString('utf-8') : null,
        current: diskBuf && !isBinary ? diskBuf.toString('utf-8') : null,
        isBinary,
      };
    });
  }

  async syncFromDisk(workspaceId: string, relativePath: string): Promise<void> {
    return this.mutex.run(workspaceId, async () => {
      const { fileAbs, backupAbs, workspaceDir, backupDir } = await this.resolvePair(
        workspaceId,
        relativePath,
      );
      let stat;
      try {
        stat = await fs.stat(fileAbs);
      } catch {
        // Disk-gone — nothing to sync; let `markUserDeleted` handle removals explicitly.
        return;
      }
      if (stat.isDirectory()) {
        await fs.mkdir(backupAbs, { recursive: true });
        await this.copyDiffableTree(workspaceDir, backupDir, fileAbs);
      } else if (stat.isFile() && isDiffable(relativePath)) {
        await fs.mkdir(path.dirname(backupAbs), { recursive: true });
        await atomicCopy(fileAbs, backupAbs);
      }
    });
  }

  async markUserDeleted(workspaceId: string, relativePath: string): Promise<void> {
    return this.mutex.run(workspaceId, async () => {
      const { backupAbs } = await this.resolvePair(workspaceId, relativePath);
      await fs.rm(backupAbs, { recursive: true, force: true });
    });
  }

  async acceptOne(workspaceId: string, relativePath: string): Promise<ReviewSession | null> {
    return this.mutex.run(workspaceId, async () => {
      // Seed the backup baseline before mutating so single-file accept on a
      // never-listed workspace doesn't leave a partial backup folder that
      // would phantom every other untouched .md as `added` on the next list.
      // Mirrors the seed `acceptAll` gets via `listPendingUnlocked`.
      await this.ensureSeededUnlocked(workspaceId);
      await this.acceptOneUnlocked(workspaceId, relativePath);
      return this.sessionUnlocked(workspaceId);
    });
  }

  async rejectOne(workspaceId: string, relativePath: string): Promise<ReviewSession | null> {
    return this.mutex.run(workspaceId, async () => {
      // Same seeding rationale as `acceptOne` — without this, a reject on a
      // fresh workspace would partial-create the backup folder, then ghost-add
      // every other unedited .md.
      await this.ensureSeededUnlocked(workspaceId);
      await this.rejectOneUnlocked(workspaceId, relativePath);
      return this.sessionUnlocked(workspaceId);
    });
  }

  async acceptAll(workspaceId: string, paths?: string[]): Promise<void> {
    return this.mutex.run(workspaceId, async () => {
      // Accepting changes the ledger: read from the checkout, made if missing, as before.
      const changes = await this.listPendingUnlocked(workspaceId, this.checkoutSide(await this.workspaceService.getWorkspacePath(workspaceId)));
      // Optional allow-list (the route passes the caller's READABLE paths so
      // restricted nodes stay pending). One mutex hold + ONE pending-list walk
      // for the whole batch — accepting N of M workspace files is O(M + N).
      // Looping the public `acceptOne` per path instead re-walks and re-diffs
      // the entire workspace after every single accept (O(N×M)), which on a
      // large agent change-set pins the accept request for minutes.
      const allow = paths ? new Set(paths) : null;
      for (const c of changes) {
        if (allow && !allow.has(c.path)) continue;
        await this.acceptOneUnlocked(workspaceId, c.path);
      }
    });
  }

  async revertPlan(
    workspaceId: string,
    paths: string[],
  ): Promise<{ workspaceDir: string; writes: { path: string; content: Buffer }[]; deletes: string[] }> {
    return this.mutex.run(workspaceId, async () => {
      await this.ensureSeededUnlocked(workspaceId);
      const workspaceDir = await this.workspaceService.getWorkspacePath(workspaceId);
      const writes: { path: string; content: Buffer }[] = [];
      const deletes: string[] = [];
      for (const rel of paths) {
        // Resolved BEFORE the diffable test, like accept and reject: the git
        // folder is refused for every path the caller names.
        const { backupAbs } = await this.resolvePair(workspaceId, rel);
        if (!isDiffable(rel)) continue;
        try {
          // Backup exists → the revert is a write of the pre-agent baseline
          // bytes (Buffer: pending changes can be binary).
          writes.push({ path: rel, content: await fs.readFile(backupAbs) });
        } catch (err) {
          // ONLY a missing backup means "agent-added file → the revert
          // discards it". Any other read failure (EACCES, EMFILE, …) must
          // abort the plan — misclassifying it as no-backup would DELETE a
          // file whose baseline we merely failed to read.
          if (!isAbsence(err)) throw err;
          deletes.push(rel);
        }
      }
      return { workspaceDir, writes, deletes };
    });
  }

  // ── internals (mutex assumed held) ──────────────────────────────────────

  private async sessionUnlocked(workspaceId: string): Promise<ReviewSession | null> {
    const side = await this.readSide(workspaceId);
    const changes = await this.listPendingUnlocked(workspaceId, side);
    if (changes.length === 0) return null;
    // A branch read from the repository is on no checkout's HEAD: its name is the workspace's.
    const branchName = side.fromStore ? branchForWorkspaceId(workspaceId) : await this.tryReadCurrentBranch(workspaceId);
    return {
      branchName,
      baselineRef: '',
      createdAt: new Date(0).toISOString(),
      changes,
    };
  }

  private async listPendingUnlocked(workspaceId: string, side: WorkspaceSide): Promise<PendingChange[]> {
    await this.ensureSeededUnlocked(workspaceId, side);
    const { workspaceDir } = side;
    const backupDir = this.backupDirOf(workspaceDir);
    const candidates = new Set<string>();
    await walkDiffable(side.walker, workspaceDir, candidates);
    await walkAll(this.disk, backupDir, candidates);
    const pending: PendingChange[] = [];
    for (const rel of candidates) {
      const change = await computePending(side, backupDir, rel);
      if (change) pending.push(change);
    }
    pending.sort((a, b) => a.path.localeCompare(b.path));
    return pending;
  }

  private readsFromStore = false;

  /**
   * From here on, the review session and a file's diff read a branch with no
   * checkout from the repository (`WorkspaceService.readPlaceOf`, which must
   * be on too), with no checkout made for them. Accepting and rejecting still
   * make it. Off, every review reads the checkout, made if it is missing.
   */
  readCheckoutlessFromStore(): void {
    this.readsFromStore = true;
  }

  /** Where a review READS the workspace: its checkout (made if missing), or, for a branch with no checkout, the repository. */
  private async readSide(workspaceId: string): Promise<WorkspaceSide> {
    if (this.readsFromStore) {
      const place = await this.workspaceService.readPlaceOf(workspaceId);
      const store = place.store;
      if (store) {
        const repoDir = place.repoDir;
        const under = (abs: string) => {
          const rel = path.relative(repoDir, abs);
          return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
        };
        return {
          workspaceDir: path.dirname(repoDir),
          walker: store.files,
          // Nothing there, or a folder, is no file to diff; any other failure
          // (git, the object store) is said, never read as an added or deleted file.
          read: (abs) =>
            (under(abs) ? store.files.readBytes(abs) : fs.readFile(abs)).catch((err: unknown) => {
              if (isAbsence(err) || (err as { code?: unknown }).code === 'EISDIR') return null;
              throw err;
            }),
          fromStore: true,
        };
      }
      return this.checkoutSide(path.dirname(place.repoDir));
    }
    return this.checkoutSide(await this.workspaceService.getWorkspacePath(workspaceId));
  }

  private checkoutSide(workspaceDir: string): WorkspaceSide {
    return { workspaceDir, walker: this.disk, read: (abs) => fs.readFile(abs).catch(() => null), fromStore: false };
  }

  private async ensureSeededUnlocked(workspaceId: string, side?: WorkspaceSide): Promise<void> {
    const at = side ?? this.checkoutSide(await this.workspaceService.getWorkspacePath(workspaceId));
    const backupDir = this.backupDirOf(at.workspaceDir);
    try {
      await fs.access(backupDir);
      return;
    } catch {
      // missing → seed
    }
    const workspaceDir = at.workspaceDir;
    // **Stage into a tmp dir, then rename.** If `copyDiffableTree` throws
    // mid-stream (out-of-space, a transient EACCES on one file, etc.) we
    // must NOT leave a half-populated `backupDir` behind: future calls
    // would see `fs.access(backupDir)` succeed and skip the seed entirely,
    // then `listPendingUnlocked` would report every cloned file as a
    // phantom `added` change (workspace has it, backup doesn't). The
    // rename is the atomic commit — either the fully-seeded backup
    // appears at its final path, or nothing does and the next call
    // retries from scratch.
    //
    // Also protects against two concurrent processes (clustered Node
    // worker) racing — only one rename wins; the loser sees backupDir
    // present on its next access check and bails.
    await fs.mkdir(path.dirname(backupDir), { recursive: true });
    const stagingDir = `${backupDir}.seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      await this.copyDiffableTree(workspaceDir, stagingDir, workspaceDir, at);
      try {
        await fs.rename(stagingDir, backupDir);
      } catch (renameErr) {
        // EEXIST / ENOTEMPTY: a concurrent seeder won the race. Their
        // backupDir is the canonical one — drop our staging and move on.
        const code = (renameErr as NodeJS.ErrnoException | null)?.code;
        if (code === 'EEXIST' || code === 'ENOTEMPTY') {
          await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
          return;
        }
        throw renameErr;
      }
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async reseedUnlocked(workspaceId: string): Promise<void> {
    const workspaceDir = await this.workspaceService.getWorkspacePath(workspaceId);
    const backupDir = await this.getBackupDir(workspaceId);
    // Same atomic-replace pattern as `ensureSeededUnlocked`: stage into
    // a tmp dir, then swap with the existing backup. A failure mid-copy
    // leaves the previous backup intact instead of vaporising it; a
    // success swaps the new tree in cleanly.
    await fs.mkdir(path.dirname(backupDir), { recursive: true });
    const stagingDir = `${backupDir}.reseed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const oldBackupTrash = `${backupDir}.trash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      await this.copyDiffableTree(workspaceDir, stagingDir, workspaceDir);
      // Move-aside-then-rename: rename only works if the destination is
      // missing OR empty (Linux). We swap via a trash path to keep this
      // atomic-ish even when the old backup is populated.
      try {
        await fs.rename(backupDir, oldBackupTrash);
      } catch (err) {
        if (!isAbsence(err)) throw err; // no existing backup is fine
      }
      await fs.rename(stagingDir, backupDir);
      await fs.rm(oldBackupTrash, { recursive: true, force: true }).catch(() => undefined);
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      // If we already moved the old backup aside but the second rename
      // failed, restore it so the next caller sees the previous state.
      try {
        await fs.access(oldBackupTrash);
        try { await fs.rename(oldBackupTrash, backupDir); } catch { /* leave for cleanup sweep */ }
      } catch {
        /* old backup was never moved aside */
      }
      throw err;
    }
  }

  private async acceptOneUnlocked(workspaceId: string, relativePath: string): Promise<void> {
    // Resolved BEFORE the diffable test, so the git folder is refused for
    // every path rather than left to the fact that nothing in it is markdown.
    const { fileAbs, backupAbs } = await this.resolvePair(workspaceId, relativePath);
    if (!isDiffable(relativePath)) return;
    let diskExists = true;
    try {
      await fs.access(fileAbs);
    } catch {
      diskExists = false;
    }
    if (diskExists) {
      await fs.mkdir(path.dirname(backupAbs), { recursive: true });
      await atomicCopy(fileAbs, backupAbs);
    } else {
      // Confirmed delete — drop the backup so the path no longer surfaces as pending.
      await fs.rm(backupAbs, { force: true });
    }
  }

  private async rejectOneUnlocked(workspaceId: string, relativePath: string): Promise<void> {
    // Resolved first, like `acceptOneUnlocked` — same reason.
    const { fileAbs, backupAbs } = await this.resolvePair(workspaceId, relativePath);
    if (!isDiffable(relativePath)) return;
    let backupExists = true;
    try {
      await fs.access(backupAbs);
    } catch {
      backupExists = false;
    }
    if (backupExists) {
      await fs.mkdir(path.dirname(fileAbs), { recursive: true });
      await fs.copyFile(backupAbs, fileAbs);
    } else {
      // No backup — agent-added file. Reject discards it.
      await fs.rm(fileAbs, { force: true });
    }
  }

  // ── path + walk helpers ─────────────────────────────────────────────────

  private async getBackupDir(workspaceId: string): Promise<string> {
    return this.backupDirOf(await this.workspaceService.getWorkspacePath(workspaceId));
  }

  /** The ledger of the workspace at `workspaceDir`. */
  private backupDirOf(workspaceDir: string): string {
    const rel = path.relative(this.workspacesRoot, workspaceDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Workspace lives outside workspacesRoot');
    }
    return path.join(this.backupsRoot, rel);
  }

  private async resolvePair(
    workspaceId: string,
    relativePath: string,
    /** Where the caller reads the workspace (`readSide`); the checkout, made if missing, when not given. */
    at?: string,
  ): Promise<{ workspaceDir: string; backupDir: string; fileAbs: string; backupAbs: string }> {
    const workspaceDir = at ?? (await this.workspaceService.getWorkspacePath(workspaceId));
    const backupDir = this.backupDirOf(workspaceDir);
    const fileAbs = path.resolve(workspaceDir, relativePath);
    const backupAbs = path.resolve(backupDir, relativePath);
    // Every review operation resolves its pair here — the file diff, accept,
    // reject, the ledger sync — so the git folder is refused for all of them
    // in one place, links into it included. FIRST, so a path into the folder
    // gets the one sanitized refusal rather than a containment error.
    //
    // The caller's SPELLING is what is judged, not `fileAbs`: `path.resolve`
    // reads a backslash as an ordinary character and carries a leading climb
    // out of the workspace, so a link reached either way resolved to nothing
    // here and passed. The check reads every way the spelling could land.
    await assertNotGitInternals(workspaceDir, relativePath);
    assertWithinDirectory(fileAbs, workspaceDir);
    assertWithinDirectory(backupAbs, backupDir);
    return { workspaceDir, backupDir, fileAbs, backupAbs };
  }

  /** Mirror every diffable file under `currentDir` into `backupDir`, at the same path relative to `workspaceDir`. */
  private async copyDiffableTree(
    workspaceDir: string,
    backupDir: string,
    currentDir: string,
    side: WorkspaceSide = this.checkoutSide(workspaceDir),
  ): Promise<void> {
    await side.walker.walk(currentDir, diffableWalk(), [
      {
        async onFile(dir, name) {
          if (!isDiffable(name)) return;
          const srcPath = path.join(currentDir, dir, name);
          const dstPath = path.join(backupDir, path.relative(workspaceDir, srcPath));
          await fs.mkdir(path.dirname(dstPath), { recursive: true });
          if (!side.fromStore) {
            await fs.copyFile(srcPath, dstPath);
            return;
          }
          // Read from the repository: the bytes a checkout would hold.
          const bytes = await side.read(srcPath);
          if (bytes !== null) await fs.writeFile(dstPath, bytes);
        },
      },
    ]);
  }

  /**
   * Read the current branch name from `<repo>/.git/HEAD` without going through
   * GitService (which would create a circular dep). Returns '' if HEAD points
   * at a detached commit or anything else we can't parse — the field is
   * cosmetic on the response and the frontend tolerates an empty string.
   */
  private async tryReadCurrentBranch(workspaceId: string): Promise<string> {
    const workspaceDir = await this.workspaceService.getWorkspacePath(workspaceId);
    try {
      // A worktree's `.git` is a FILE naming its folder in the repository,
      // where its HEAD lives; a full clone's is the folder itself.
      const gitDir = await gitDirOf(path.join(workspaceDir, this.kbDirName));
      if (gitDir === null) return '';
      const head = await fs.readFile(path.join(gitDir, 'HEAD'), 'utf-8');
      const m = head.match(/^ref:\s+refs\/heads\/(.+?)\s*$/);
      return m ? m[1] : '';
    } catch {
      return '';
    }
  }
}

// ── module-private helpers ────────────────────────────────────────────────

async function atomicCopy(src: string, dst: string): Promise<void> {
  const tmp = dst + '.tmp';
  try {
    await fs.copyFile(src, tmp);
    await fs.rename(tmp, dst);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  return sample.indexOf(0) !== -1;
}

/**
 * The walk of a workspace the diff ledger mirrors: no git internals, no
 * workspace marker, `.bevelignore` honoured on the way down, and a folder
 * that cannot be listed is left out — the ledger shows what it can.
 */
function diffableWalk(): TreeWalkOptions {
  return { skip: (e) => hasGitInternalsSegment(e.name) || e.name === '.workspace.json', ignore: true };
}

/** Every diffable file under `root`, as `/`-separated paths relative to it. */
async function walkDiffable(disk: ITreeWalker, root: string, out: Set<string>): Promise<void> {
  await disk.walk(root, diffableWalk(), [
    {
      onFile(dir, name) {
        if (isDiffable(name)) out.add(dir ? `${dir}/${name}` : name);
      },
    },
  ]);
}

/**
 * Every file under the backup `root`, as `/`-separated paths relative to it.
 * The git folder is skipped here as well as on the workspace side: a ledger
 * seeded before this rule existed can still hold `.git`/`.GIT` entries, and
 * listing one would pair it with the workspace path and read the folder back
 * out through the review session.
 */
async function walkAll(disk: ITreeWalker, root: string, out: Set<string>): Promise<void> {
  await disk.walk(root, { skip: (e) => hasGitInternalsSegment(e.name) }, [
    {
      onFile(dir, name) {
        // Strip the .tmp suffix from in-flight atomic writes so a crashed write
        // doesn't surface as a phantom "modified" entry on the next list call.
        if (name.endsWith('.tmp')) return;
        out.add(dir ? `${dir}/${name}` : name);
      },
    },
  ]);
}

/** Where a review reads the workspace side of the ledger: the checkout, or the repository for a branch with none. */
interface WorkspaceSide {
  readonly workspaceDir: string;
  readonly walker: ITreeWalker;
  /** A file's bytes; null when it cannot be read (absent, a folder), as the checkout's read answers. */
  read(abs: string): Promise<Buffer | null>;
  readonly fromStore: boolean;
}

async function computePending(
  side: WorkspaceSide,
  backupDir: string,
  relativePath: string,
): Promise<PendingChange | null> {
  if (!isDiffable(relativePath)) return null;
  const fileAbs = path.resolve(side.workspaceDir, relativePath);
  const backupAbs = path.resolve(backupDir, relativePath);
  const [diskBuf, backupBuf] = await Promise.all([side.read(fileAbs), fs.readFile(backupAbs).catch(() => null)]);
  if (diskBuf === null && backupBuf === null) return null;
  if (diskBuf !== null && backupBuf !== null && diskBuf.equals(backupBuf)) return null;

  // Either side being binary is enough to disable text decoding + LCS — keeps
  // `computePending` and `fileDiff` agreeing on the binary classification, and
  // avoids decoding a binary buffer as utf-8 just because the other side
  // happens to be text.
  const isBinary =
    (diskBuf !== null && looksBinary(diskBuf)) ||
    (backupBuf !== null && looksBinary(backupBuf));

  let kind: ChangeKind;
  let linesAdded: number | null = null;
  let linesRemoved: number | null = null;

  if (backupBuf === null) {
    kind = 'added';
    if (!isBinary) {
      const counts = countLineChanges('', diskBuf!.toString('utf-8'));
      linesAdded = counts.added;
      linesRemoved = counts.removed;
    }
  } else if (diskBuf === null) {
    kind = 'deleted';
    if (!isBinary) {
      const counts = countLineChanges(backupBuf.toString('utf-8'), '');
      linesAdded = counts.added;
      linesRemoved = counts.removed;
    }
  } else {
    kind = 'modified';
    if (!isBinary) {
      const counts = countLineChanges(backupBuf.toString('utf-8'), diskBuf.toString('utf-8'));
      linesAdded = counts.added;
      linesRemoved = counts.removed;
    }
  }

  return { path: relativePath, kind, isBinary, linesAdded, linesRemoved };
}

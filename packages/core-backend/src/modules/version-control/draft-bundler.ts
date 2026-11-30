import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import type { DraftSave, DraftSavesService } from './draft-saves.service.js';

const log = logger('draft-bundler');

/** The bundling window from its setting: a whole number of milliseconds, three minutes when unset or not one. */
export function bundleWindowMs(setting: string | undefined): number {
  const ms = Number(setting);
  return Number.isInteger(ms) && ms > 0 ? ms : 3 * 60_000;
}

/** How many times a bundle is made again on a tip someone else moved, before it waits for the next pass. */
const PUSH_ATTEMPTS = 3;

/** One person's commit of a bundle: whose, and the paths of the repository it changed. */
export interface BundledCommit {
  readonly commit: string;
  readonly paths: string[];
  readonly authorName: string;
  readonly authorEmail: string;
}

/** What a bundle did. */
export type BundleOutcome =
  | { kind: 'nothing' }
  | { kind: 'committed'; commits: string[]; paths: string[] }
  /** The saves made no difference to the draft (it already holds them): removed, nothing committed. */
  | { kind: 'unchanged' }
  /** The draft is not on the remote: its saves stay until it is. */
  | { kind: 'no-branch' };

export interface DraftBundlerOptions {
  readonly saves: Pick<DraftSavesService, 'savesOf' | 'removeBundled' | 'draftsWithSavesBefore'>;
  readonly runner: IGitRunner;
  /** The shared repository (`KbRepository.dir`). */
  readonly repoDir: string;
  /** Told of each person's commit once its bundle landed, as a save's commit tells (`commitLanded`). */
  readonly landed?: (event: BundledCommit & { workspaceId: string; branch: string }) => void;
}

/**
 * Makes a draft's saves held in the database (`draft_saves`) into commits on
 * the draft, and publishes them: ONE COMMIT PER PERSON per bundle, so each
 * change is blamed on whoever made it, in the order of each person's first
 * save. Made with no checkout: a scratch index over the draft's published
 * tip, the saves' objects laid over it, `commit-tree`, then a push. A push
 * someone else's commit got to first is made again on their commit (a save
 * says what a file now is, so it lands the same on either). Only once the
 * push has landed are the saves it committed removed, each only if no newer
 * save of the file came meanwhile.
 */
export class DraftBundler {
  /** One bundle of a draft at a time in this process. */
  private readonly running = new Map<string, Promise<BundleOutcome>>();

  constructor(private readonly opts: DraftBundlerOptions) {}

  /** Bundle the draft's saves now: on a change request, a merge, a save of an access rule, or the window's end. */
  bundle(workspaceId: string, branch: string): Promise<BundleOutcome> {
    const prior = this.running.get(workspaceId) ?? Promise.resolve<BundleOutcome>({ kind: 'nothing' });
    const next = prior.catch(() => undefined).then(() => this.bundleOnce(workspaceId, branch));
    this.running.set(workspaceId, next);
    void next.finally(() => {
      if (this.running.get(workspaceId) === next) this.running.delete(workspaceId);
    }).catch(() => undefined);
    return next;
  }

  /** Bundle every draft with a save older than `windowMs`. A draft that fails is logged and tried on the next pass. */
  async bundleDue(windowMs: number, now = Date.now()): Promise<void> {
    for (const { workspaceId, branch } of await this.opts.saves.draftsWithSavesBefore(new Date(now - windowMs))) {
      try {
        await this.bundle(workspaceId, branch);
      } catch (err) {
        log.warn(`could not bundle the saves of ${branch}; they stay, and the next pass tries again`, { err });
      }
    }
  }

  private async bundleOnce(workspaceId: string, branch: string): Promise<BundleOutcome> {
    const saves = await this.opts.saves.savesOf(workspaceId);
    if (saves.length === 0) return { kind: 'nothing' };
    const ref = `refs/remotes/origin/${branch}`;
    for (let attempt = 1; ; attempt++) {
      const tip = await this.publishedTip(branch);
      if (tip === null) return { kind: 'no-branch' };
      const commits = await this.commitsFor(tip, saves);
      if (commits.length === 0) {
        await this.opts.saves.removeBundled(workspaceId, saves);
        return { kind: 'unchanged' };
      }
      const head = commits[commits.length - 1]!.commit;
      try {
        await this.git(['push', 'origin', `${head}:refs/heads/${branch}`]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/non-fast-forward|fetch first|rejected/i.test(msg) || attempt >= PUSH_ATTEMPTS) throw err;
        log.info(`${branch}: the draft moved on the remote while its saves were bundled; made again on its new tip`);
        continue;
      }
      // What the remote now holds, so every read of the draft is at it; the next fetch says the same.
      await this.git(['update-ref', ref, head, tip]).catch(() => undefined);
      await this.opts.saves.removeBundled(workspaceId, saves);
      for (const made of commits) this.opts.landed?.({ workspaceId, branch, ...made });
      return { kind: 'committed', commits: commits.map((c) => c.commit), paths: saves.map((s) => s.path) };
    }
  }

  /** The draft's tip on the remote, fetched now; null when the remote has no such branch. */
  private async publishedTip(branch: string): Promise<string | null> {
    try {
      await this.git(['fetch', '--no-write-fetch-head', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/couldn't find remote ref|no such ref/i.test(msg)) return null;
      throw err;
    }
    return (await this.git(['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`])).trim();
  }

  /**
   * The commits of `saves` over `tip`, one per person in the order of each
   * person's first save, each over the one before; a person whose saves
   * change nothing gets no commit.
   */
  private async commitsFor(tip: string, saves: readonly DraftSave[]): Promise<BundledCommit[]> {
    const byPerson = new Map<string, DraftSave[]>();
    for (const save of [...saves].sort((a, b) => a.savedAt.getTime() - b.savedAt.getTime())) {
      const own = byPerson.get(save.authorEmail);
      if (own) own.push(save);
      else byPerson.set(save.authorEmail, [save]);
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-bundle-'));
    try {
      const index = { GIT_INDEX_FILE: path.join(dir, 'index') };
      let parent = tip;
      const commits: BundledCommit[] = [];
      for (const own of byPerson.values()) {
        await this.git(['read-tree', parent], { env: index });
        const before = (await this.git(['write-tree'], { env: index })).trim();
        const none = '0'.repeat(tip.length);
        const lines = own.map((s) => (s.blobId === null ? `0 ${none}\t${s.path}` : `${s.mode} ${s.blobId}\t${s.path}`));
        await this.git(['update-index', '-z', '--index-info'], { env: index, input: `${lines.join('\0')}\0` });
        const tree = (await this.git(['write-tree'], { env: index })).trim();
        if (tree === before) continue;
        const { authorName, authorEmail } = own[own.length - 1]!;
        const message = commitMessage(own.map((s) => s.path));
        parent = (
          await this.git(['commit-tree', tree, '-p', parent, '-F', '-'], {
            env: { ...index, GIT_AUTHOR_NAME: authorName, GIT_AUTHOR_EMAIL: authorEmail },
            input: message,
          })
        ).trim();
        commits.push({ commit: parent, paths: own.map((s) => s.path), authorName, authorEmail });
      }
      return commits;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  private async git(args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<string> {
    try {
      return (await this.opts.runner.run(this.opts.repoDir, args, opts)).stdout;
    } catch (err) {
      if (err instanceof GitRunError && err.stderr) throw Object.assign(new Error(`${err.message}\n${err.stderr}`), { cause: err });
      throw err;
    }
  }
}

/** As a save's own commit says it (`Update <path>`), or `Update N files` with each named in the body. */
export function commitMessage(paths: readonly string[]): string {
  const sorted = [...paths].sort();
  if (sorted.length === 1) {
    const full = `Update ${sorted[0]}`;
    return `${full.length <= 200 ? full : `Update ${sorted[0]!.split('/').pop()}`}\n`;
  }
  return `Update ${sorted.length} files\n\n${sorted.map((p) => `- ${p}`).join('\n')}\n`;
}

/**
 * Runs {@link DraftBundler.bundleDue} every `everyMs` while started: the
 * window's end for every draft. Started and stopped with the commit worker,
 * so only the process holding its lease bundles on a schedule.
 */
export class DraftBundleWorker {
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;

  constructor(
    private readonly bundler: Pick<DraftBundler, 'bundleDue'>,
    private readonly windowMs: number,
    private readonly everyMs = 30_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.pass) return;
      this.pass = this.bundler
        .bundleDue(this.windowMs)
        .catch((err: unknown) => log.warn('a bundling pass failed; the next one tries again', { err }))
        .finally(() => {
          this.pass = null;
        });
    }, this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.pass;
  }
}

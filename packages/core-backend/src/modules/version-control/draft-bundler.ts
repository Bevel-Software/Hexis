import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { gitBranchOf } from '../../shared/workspace-id.js';
import type { DraftSave, DraftSavesService } from './draft-saves.service.js';
import { withMadeBy } from './made-by.js';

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
  | { kind: 'committed'; commits: string[]; paths: string[]; held?: string[] }
  /**
   * Nothing was committed, and these saves stay as saves: each needs the
   * default branch merged into the draft first, and that merge has a conflict
   * (see {@link DraftBundler}).
   */
  | { kind: 'held'; paths: string[] }
  /** The saves made no difference to the draft (it already holds them): removed, nothing committed. */
  | { kind: 'unchanged' }
  /** The draft is not on the remote: its saves stay until it is. */
  | { kind: 'no-branch' };

export interface DraftBundlerOptions {
  readonly saves: Pick<DraftSavesService, 'savesOf' | 'removeBundled' | 'draftsWithSavesOlderThan'>;
  readonly runner: IGitRunner;
  /** The shared repository (`KbRepository.dir`). */
  readonly repoDir: string;
  /**
   * The default branch, as the draft's reads follow it (`FloatingReads`):
   * its name, and its commit as its checkout stands. Without it no save is
   * weighed against the default branch, as before drafts were read over it.
   */
  readonly defaultBranch?: { name(): string; head(): Promise<string | null> };
  /**
   * The draft mirror (`DraftMirror`): with it a bundle moves the draft in the
   * shared repository and is done, and the mirror pushes it to the remote
   * after. Without it the bundle pushes, as before.
   */
  readonly mirror?: { advance(branch: string, from: string | null, to: string): Promise<boolean> };
  /**
   * Told when a bundle of the draft failed (its saves stay, and the next pass
   * tries again), and when one went through after that: what raises and
   * clears the "not reaching the remote" notice a checkout's failed push
   * raises. A draft whose saves only wait (`held`, `no-branch`) is neither.
   */
  readonly failed?: (event: { workspaceId: string; branch: string; err: unknown }) => void;
  readonly published?: (event: { workspaceId: string; branch: string }) => void;
  /** Told of each person's commit once its bundle landed, as a save's commit tells (`commitLanded`). */
  readonly landed?: (event: BundledCommit & { workspaceId: string; branch: string }) => void;
}

/**
 * Makes a draft's saves held in the database (its entries of the change queue) into commits on
 * the draft, and publishes them: ONE COMMIT PER PERSON per bundle, so each
 * change is blamed on whoever made it, in the order of each person's first
 * save. Made with no checkout: a scratch index over the draft's published
 * tip, the saves' objects laid over it, `commit-tree`, then a push. A push
 * someone else's commit got to first is made again on their commit (a save
 * says what a file now is, so it lands the same on either). Only once the
 * push has landed are the saves it committed removed, each only if no newer
 * save of the file came meanwhile.
 *
 * A draft is read over the default branch as it stands now
 * (`FloatingReads`): a file it did not change is the default branch's of
 * today. So a save can be made over the default branch's newer version of a
 * file, which the draft's own history does not hold; each save says which
 * version it was made over (`baseBlobId`). Such a save is
 * committed AFTER the default branch is merged into the draft, in the store:
 * the draft then holds the version the person edited, and the save is a
 * change to it. Committed on the draft alone it would read as the draft's
 * rewrite of the old version, and meet the default branch's change as a
 * conflict when the two are merged.
 *
 * One kind of save cannot be kept without that merge at all: one that puts a
 * file back to exactly what it was when the draft left the default branch
 * (the removal of a file the default branch added is one: the file was not
 * there then). On the draft alone the draft would again hold no change to
 * the file, and read the default branch's. When the merge has a conflict,
 * such a save stays a save (read as before) and the rest of the bundle
 * lands on the draft as it is; `settle` (every save is to become a commit)
 * commits it as it is too, and the file follows the default branch.
 *
 * A removal is never committed that way. Of a file only the default branch
 * has, it changes nothing on the draft's own commits, whatever version of
 * the file the person saw; dropped, the draft would read the file again. It
 * always waits for the merge, and under `settle` it stays a save too.
 */
export class DraftBundler {
  /** One bundle of a draft at a time in this process. */
  // eslint-disable-next-line bevel/no-worker-local-state -- spares this worker a second bundle of a draft it is already bundling; two workers bundling one draft are settled by the push (the later one is refused, reads the saves again, and is made on the first's commit)
  private readonly running = new Map<string, Promise<BundleOutcome>>();

  constructor(private readonly opts: DraftBundlerOptions) {}

  /** What a pass left held, by draft: its tip, the default branch's and the saves then. The same again is not tried again. */
  // eslint-disable-next-line bevel/no-worker-local-state -- a note that spares this worker a fetch; a worker without it bundles again and comes to the same answer
  private readonly heldAt = new Map<string, { key: string; at: number }>();

  /**
   * Bundle the draft's saves now: on a change request, a merge, a save of an
   * access rule, or the window's end. `settle`: no save may stay a save
   * (a checkout is about to be made of the draft).
   */
  bundle(workspaceId: string, branch: string, opts: { settle?: boolean } = {}): Promise<BundleOutcome> {
    const prior = this.running.get(workspaceId) ?? Promise.resolve<BundleOutcome>({ kind: 'nothing' });
    const next = prior.catch(() => undefined).then(() => this.bundleOnce(workspaceId, branch, opts.settle ?? false));
    this.running.set(workspaceId, next);
    void next.then(
      (outcome) => {
        if (outcome.kind === 'committed' || outcome.kind === 'unchanged') this.tell(() => this.opts.published?.({ workspaceId, branch }));
      },
      (err: unknown) => this.tell(() => this.opts.failed?.({ workspaceId, branch, err })),
    );
    void next.finally(() => {
      if (this.running.get(workspaceId) === next) this.running.delete(workspaceId);
    }).catch(() => undefined);
    return next;
  }

  /** Bundle every draft with a save older than `windowMs`. A draft that fails is logged and tried on the next pass. */
  async bundleDue(windowMs: number): Promise<void> {
    for (const { workspaceId, branch } of await this.opts.saves.draftsWithSavesOlderThan(windowMs)) {
      try {
        await this.bundle(workspaceId, branch);
      } catch (err) {
        log.warn(`could not bundle the saves of ${branch}; they stay, and the next pass tries again`, { err });
      }
    }
  }

  /**
   * Whether any of `saves` is still the same save in the table and now names
   * another author, or another person behind a bot (an account was erased).
   */
  private async authorsChanged(workspaceId: string, saves: readonly DraftSave[]): Promise<boolean> {
    const now = new Map((await this.opts.saves.savesOf(workspaceId)).map((s) => [s.saveId, s]));
    return saves.some((s) => {
      const row = now.get(s.saveId);
      return (
        row !== undefined &&
        (row.authorEmail !== s.authorEmail ||
          row.authorName !== s.authorName ||
          row.madeBy?.email !== s.madeBy?.email ||
          row.madeBy?.name !== s.madeBy?.name)
      );
    });
  }

  /** A listener that throws changes nothing about the bundle it was told of. */
  private tell(listener: () => void): void {
    try {
      listener();
    } catch (err) {
      log.warn('a listener of a bundle threw:', { err });
    }
  }

  private async bundleOnce(workspaceId: string, branch: string, settle: boolean): Promise<BundleOutcome> {
    const waiting = await this.opts.saves.savesOf(workspaceId);
    if (waiting.length === 0) {
      this.heldAt.delete(workspaceId);
      return { kind: 'nothing' };
    }
    const ref = `refs/remotes/origin/${branch}`;
    const mainThen = (await this.opts.defaultBranch?.head()) ?? null;
    // What was held stays held while nothing it was weighed against has moved: no fetch is spent on it.
    // Only for a while: the draft's tip is read here as this repository last
    // heard of it, and a draft that moved on the remote since (a merge that
    // settles the conflict) must be weighed again without waiting on a fetch
    // someone else happens to make.
    const heldBefore = this.heldAt.get(workspaceId);
    if (heldBefore !== undefined && !settle && Date.now() - heldBefore.at < HELD_RECHECK_MS) {
      const known = (await this.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '')).trim();
      if (heldBefore.key === heldKey(known, mainThen, waiting)) return { kind: 'held', paths: waiting.map((s) => s.path) };
    }
    for (let attempt = 1; ; attempt++) {
      const tip = await this.publishedTip(branch);
      if (tip === null) return { kind: 'no-branch' };
      // Read AFTER the tip, on every attempt: another server-worker bundling
      // this draft may have committed a NEWER save of a file and removed its
      // row since. Saves read before the tip would then be laid over that
      // commit and put the older content back. Read after it, a save that
      // another worker committed is either gone from here or its commit is
      // not in `tip`, and then the draft is no longer at `tip` when this
      // bundle is published: it is refused, and made again.
      const saves = await this.opts.saves.savesOf(workspaceId);
      if (saves.length === 0) {
        this.heldAt.delete(workspaceId);
        return { kind: 'nothing' };
      }
      // The default branch, read after the saves and on every attempt: a save
      // says which version of a file it was made over, and one made over a
      // version the default branch reached a moment ago must be weighed
      // against a head that holds it, not one from before.
      const main = (await this.opts.defaultBranch?.head()) ?? null;
      const { plain, after, must, base } =
        main === null ? { plain: saves, after: [], must: [], base: null } : await this.split(tip, main, saves);
      const commits = await this.commitsFor(tip, plain);
      let head = commits.length > 0 ? commits[commits.length - 1]!.commit : tip;
      let held: readonly DraftSave[] = [];
      if (after.length > 0) {
        const merged = await this.mergedWith(head, main!, base === head, branch, after[0]!);
        // No merge without a conflict: only the saves that cannot be kept without one wait for it.
        // A removal waits even when everything is to become a commit
        // (`settle`): committed as it is it would change nothing, and the
        // draft would read the file again. It stays a save, read as before,
        // and lands once the default branch can be merged in.
        if (merged === null) held = settle ? must.filter((s) => s.blobId === null) : must;
        const followsMain = merged === null && settle ? must.filter((s) => !held.includes(s)) : [];
        if (followsMain.length > 0) {
          log.warn(
            `${branch}: ${followsMain.length} save(s) put a file back to what it was before the default branch changed it, and the default branch ` +
              `cannot be merged in without a conflict; every save is to become a commit now, so they are committed as they are and those files follow the default branch: ${followsMain.map((s) => s.path).join(', ')}`,
          );
        }
        if (merged !== null) {
          // The default branch's files now on the draft: a commit landed on it like any other, told as the person's whose save asked for it.
          const brought = (await this.git(['diff-tree', '-r', '--name-only', '--no-renames', '-z', head, merged])).split('\0').filter(Boolean);
          commits.push({ commit: merged, paths: brought, authorName: after[0]!.authorName, authorEmail: after[0]!.authorEmail });
        }
        const over = await this.commitsFor(merged ?? head, held.length === 0 ? after : after.filter((s) => !held.includes(s)));
        commits.push(...over);
        head = over.length > 0 ? over[over.length - 1]!.commit : (merged ?? head);
      }
      const landing = held.length === 0 ? saves : saves.filter((s) => !held.includes(s));
      const heldPaths = held.map((s) => s.path);
      if (held.length > 0) this.heldAt.set(workspaceId, { key: heldKey(head, main, held), at: Date.now() });
      else this.heldAt.delete(workspaceId);
      if (head === tip) {
        await this.opts.saves.removeBundled(workspaceId, landing);
        return held.length > 0 ? { kind: 'held', paths: heldPaths } : { kind: 'unchanged' };
      }
      // The commits are made, and name each save's author as the row did
      // when it was read. An account erased since has had its rows rewritten
      // to the placeholder: published as they are, the commits would carry
      // the erased name for good. Asked again just before they are
      // published, and made again from the rows as they are now.
      if (await this.authorsChanged(workspaceId, landing)) {
        if (attempt >= PUSH_ATTEMPTS) throw new Error(`${branch}: its saves' authors kept changing while they were bundled; they stay, and the next pass tries again`);
        log.info(`${branch}: a save's author changed while its bundle was made; made again`);
        continue;
      }
      if (this.opts.mirror) {
        // Moved here, only from the tip the bundle was made on; the mirror pushes it.
        if (!(await this.opts.mirror.advance(branch, tip, head))) {
          if (attempt >= PUSH_ATTEMPTS) throw new Error(`${branch} kept moving while its saves were bundled; they stay, and the next pass tries again`);
          log.info(`${branch}: the draft moved while its saves were bundled; made again on its new tip`);
          continue;
        }
      } else {
        try {
          await this.git(['push', 'origin', `${head}:refs/heads/${branch}`]);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/non-fast-forward|fetch first|rejected/i.test(msg) || attempt >= PUSH_ATTEMPTS) throw err;
          log.info(`${branch}: the draft moved on the remote while its saves were bundled; made again on its new tip`);
          continue;
        }
        // What the remote now holds, so every read of the draft is at it; the next fetch says the same.
        // Another writer of the repository can hold the ref for a moment: then
        // it is fetched, so a read of the draft is never left at the old tip.
        await this.git(['update-ref', ref, head, tip]).catch(async () => {
          await this.publishedTip(branch).catch((err: unknown) => {
            log.warn(`${branch}: its bundle is published, but this repository could not be brought to it; the next fetch does:`, { err });
          });
        });
      }
      // Told at once, each listener on its own: the commits are on the remote
      // whatever becomes of the rows, and a failure to remove them must not
      // lose the telling.
      for (const made of commits) this.tell(() => this.opts.landed?.({ workspaceId, branch, ...made }));
      await this.opts.saves.removeBundled(workspaceId, landing);
      return {
        kind: 'committed',
        commits: commits.map((c) => c.commit),
        paths: landing.map((s) => s.path),
        ...(held.length > 0 ? { held: heldPaths } : {}),
      };
    }
  }

  /**
   * The draft's tip on the remote, fetched now; null when the remote has no
   * such branch. With a mirror the draft's tip HERE is the answer, and the
   * remote is not asked: the draft is moved here first, and a commit pushed
   * to it elsewhere is merged in by the mirror.
   */
  private async publishedTip(branch: string): Promise<string | null> {
    if (this.opts.mirror) {
      try {
        const here = (await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`])).trim();
        return here === '' ? null : here;
      } catch (err) {
        // Exit 1 with nothing said is git's "no such ref". A repository that
        // could not be read is a failure: thrown, so the draft's people are
        // told its saves are not landing, not answered "no such draft".
        if (err instanceof GitRunError && err.exitCode === 1 && !err.timedOut && (err.stderr ?? '').trim() === '') return null;
        throw err;
      }
    }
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
   * `saves` in two: those committed on the draft as it is (`plain`), and
   * those committed after the default branch is merged in (`after`): a save
   * made over the default branch's version of a file it has changed since
   * the commit the two share (`base`). Of those, one that puts the file
   * back to exactly what `base` has (`must`) cannot be kept without the
   * merge.
   */
  private async split(
    tip: string,
    main: string,
    saves: readonly DraftSave[],
  ): Promise<{ plain: readonly DraftSave[]; after: readonly DraftSave[]; must: readonly DraftSave[]; base: string | null }> {
    if (tip === main) return { plain: saves, after: [], must: [], base: tip };
    let base: string | null;
    try {
      base = (await this.opts.runner.run(this.opts.repoDir, ['merge-base', tip, main])).stdout.trim() || null;
    } catch (err) {
      // No commit shared (exit 1, nothing else): the draft is read as it is, and so are its saves.
      if (!(err instanceof GitRunError) || err.exitCode !== 1 || err.timedOut || (err.stderr ?? '').trim() !== '') throw err;
      base = null;
    }
    if (base === null || base === main) return { plain: saves, after: [], must: [], base };
    const paths = saves.map((s) => s.path);
    const [then, now, own] = await Promise.all([this.entriesAt(base, paths), this.entriesAt(main, paths), this.entriesAt(tip, paths)]);
    // The removal of a file only the default branch has: the draft's own
    // commits never held it, so on them the removal changes nothing, and the
    // draft would read the default branch's file again. It can be kept only
    // over a merge of the default branch, whatever version of the file the
    // person saw: the default branch changes a new page a moment after it
    // lands (it is given an id), and that must not undo the removal.
    const removesWhatOnlyMainHas = (s: DraftSave) => s.blobId === null && now.get(s.path) !== undefined && own.get(s.path) === undefined;
    const saved = (s: DraftSave) => (s.blobId === null ? undefined : `${s.mode} ${s.blobId}`);
    const contentOf = (entry: string | undefined) => (entry === undefined ? null : entry.slice(entry.indexOf(' ') + 1));
    // A save made OVER the default branch's newer version of the file: the
    // default branch changed the file since the draft left it, and what the
    // save was made over (`baseBlobId`) is what the default branch holds
    // now. A save made before the default branch changed the file was made
    // over the old version: it is committed on the draft as it is, and meets
    // the default branch's change as a conflict when the two are merged,
    // never by replacing it. A save that leaves the file as the default
    // branch has it changes nothing there, and needs no merge.
    //
    // The mode says the same of itself: a save carries the mode the file had
    // when it was read, so a save whose mode is not the default branch's of
    // now was made before the default branch changed it (made a file
    // executable, say). It too is committed on the draft as it is, and the
    // merge of the two keeps the new mode; committed over the merge it would
    // put the old one back.
    const modeOf = (entry: string | undefined) => (entry === undefined ? null : entry.slice(0, entry.indexOf(' ')));
    const after = saves.filter(
      (s) =>
        removesWhatOnlyMainHas(s) ||
        (then.get(s.path) !== now.get(s.path) &&
          s.baseBlobId === contentOf(now.get(s.path)) &&
          (s.mode === null || now.get(s.path) === undefined || s.mode === modeOf(now.get(s.path))) &&
          saved(s) !== now.get(s.path)),
    );
    // Of those, the ones a commit on the draft alone could not keep at all.
    const must = after.filter((s) => removesWhatOnlyMainHas(s) || saved(s) === then.get(s.path));
    return { plain: after.length === 0 ? saves : saves.filter((s) => !after.includes(s)), after, must, base };
  }

  /** What `commit` holds at each of `paths`, as `<mode> <id>`; a path with nothing there has no entry. */
  private async entriesAt(commit: string, paths: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (let from = 0; from < paths.length; from += 100) {
      const out = await this.git(['ls-tree', '-z', commit, '--', ...paths.slice(from, from + 100)]);
      for (const record of out.split('\0')) {
        const tab = record.indexOf('\t');
        if (tab < 0) continue;
        const [mode, , id] = record.slice(0, tab).split(' ');
        found.set(record.slice(tab + 1), `${mode} ${id}`);
      }
    }
    return found;
  }

  /**
   * The default branch (`main`) merged into the draft at `head`, in the
   * store, as `by`: the commit, or null when the merge has a conflict (or
   * this git cannot merge without a checkout). A draft with no commit of its
   * own (`behind`) simply moves on to the default branch's.
   */
  private async mergedWith(head: string, main: string, behind: boolean, branch: string, by: DraftSave): Promise<string | null> {
    if (behind) return main;
    let tree: string;
    try {
      const { stdout } = await this.opts.runner.run(this.opts.repoDir, ['merge-tree', '--write-tree', '--no-messages', head, main]);
      tree = (stdout.split('\n')[0] ?? '').trim();
    } catch (err) {
      // Exit 1 is a conflict; 129 is a git from before `merge-tree --write-tree`.
      if (err instanceof GitRunError && !err.timedOut && (err.exitCode === 1 || err.exitCode === 129)) return null;
      throw err;
    }
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) throw new Error(`git merge-tree answered no tree: ${tree}`);
    const name = this.opts.defaultBranch?.name() ?? 'the default branch';
    return (
      await this.git(['commit-tree', tree, '-p', head, '-p', main, '-F', '-'], {
        env: { GIT_AUTHOR_NAME: by.authorName, GIT_AUTHOR_EMAIL: by.authorEmail },
        // A commit message carries git's own name for the draft, as git would write it.
        input: withMadeBy(`Merge branch '${name}' into ${gitBranchOf(branch)}\n`, by.madeBy),
      })
    ).trim();
  }

  /**
   * The commits of `saves` over `tip`, one per person in the order of each
   * person's first save, each over the one before; a person whose saves
   * change nothing gets no commit. A bot's saves are one commit per person
   * behind it, each naming that person in its `Made-by:` trailer.
   */
  private async commitsFor(tip: string, saves: readonly DraftSave[]): Promise<BundledCommit[]> {
    if (saves.length === 0) return [];
    const byPerson = new Map<string, DraftSave[]>();
    for (const save of [...saves].sort((a, b) => a.savedAt.getTime() - b.savedAt.getTime())) {
      const who = `${save.authorEmail}\0${save.madeBy?.email ?? ''}`;
      const own = byPerson.get(who);
      if (own) own.push(save);
      else byPerson.set(who, [save]);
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
        const { authorName, authorEmail, madeBy } = own[own.length - 1]!;
        const message = withMadeBy(commitMessage(own.map((s) => s.path)), madeBy);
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

/**
 * The bundler of a deployment that holds several repositories. A
 * {@link DraftBundler} is over ONE repository (its folder, its default
 * branch, its mirror); this hands each draft to the one of the draft's own
 * repository, and makes the window's pass over the drafts of all of them.
 */
export class EveryRepositoryBundler {
  constructor(
    private readonly opts: {
      readonly saves: Pick<DraftSavesService, 'draftsWithSavesOlderThan'>;
      /** The bundler of the repository `branch` is in. Throws for a repository the deployment does not have. */
      of(branch: string): Pick<DraftBundler, 'bundle'>;
    },
  ) {}

  async bundle(workspaceId: string, branch: string, opts: { settle?: boolean } = {}): Promise<BundleOutcome> {
    return this.opts.of(branch).bundle(workspaceId, branch, opts);
  }

  /** As {@link DraftBundler.bundleDue}, each draft in its own repository. */
  async bundleDue(windowMs: number): Promise<void> {
    for (const { workspaceId, branch } of await this.opts.saves.draftsWithSavesOlderThan(windowMs)) {
      try {
        await this.bundle(workspaceId, branch);
      } catch (err) {
        log.warn(`could not bundle the saves of ${branch}; they stay, and the next pass tries again`, { err });
      }
    }
  }
}

/** How long a held bundle is taken as still held without asking the remote again. */
const HELD_RECHECK_MS = 5 * 60_000;

/** What a held bundle was weighed against: the draft's tip, the default branch's, and the saves. */
function heldKey(tip: string, main: string | null, saves: readonly DraftSave[]): string {
  return `${tip} ${main ?? ''} ${saves.map((s) => s.saveId).join(',')}`;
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
 * window's end for every draft. By default every thirty seconds, or twice a
 * window when the window is shorter than a minute, so that a short window is
 * kept too; never more than once a second. Started and stopped with the commit
 * worker, so only the process holding its lease bundles on a schedule.
 */
export class DraftBundleWorker {
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;

  constructor(
    private readonly bundler: Pick<DraftBundler, 'bundleDue'>,
    private readonly windowMs: number,
    private readonly everyMs = Math.max(1_000, Math.min(30_000, windowMs / 2)),
  ) {}

  start(): void {
    if (this.timer) return;
    // eslint-disable-next-line bevel/no-worker-local-state -- this worker's own timer: started and stopped with the commit worker, which only the holder of its lease runs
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

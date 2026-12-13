import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, gitBranchOf } from '../../shared/workspace-id.js';
import { commitInStore, mergeInStore } from './git/store-merge.js';

const log = logger('draft-mirror');

/**
 * A draft with no checkout, moved HERE first and pushed to the remote after.
 *
 * Without a mirror every commit made on such a draft (a bundle of saves, a
 * merge, a file put back) is pushed inside the operation that made it: a
 * round trip to the host each time, one push per draft, and nothing lands
 * while the host is away. With one, the operation moves the draft's branch
 * in the shared repository and is done. A background pass
 * ({@link DraftMirrorWorker}) pushes every draft that is ahead in ONE push,
 * and tries again when the host refuses or cannot be reached.
 *
 * WHAT IS TRUE WHERE. `refs/remotes/origin/<draft>` stays the tip every read
 * of the draft is at: nothing that reads a draft changes. Two refs beside it
 * say how it stands with the remote, for as long as the two differ:
 *
 *   refs/kb-mirror/ahead/<draft>   the commit to push (the draft's tip here)
 *   refs/kb-mirror/remote/<draft>  the commit the remote is known to hold;
 *                                  absent while the remote has no such branch
 *
 * They are written with the branch itself in one ref transaction, so a
 * process that stops between two git commands leaves no draft ahead that is
 * not marked ahead. A draft that is not ahead has neither ref.
 *
 * THE SHARED FETCH would write the remote's older tip over a draft that is
 * ahead, and prune one the remote has not been told of yet. It is asked to
 * leave those alone ({@link DraftMirror.exclusions}: git's negative
 * refspecs).
 *
 * SOMEONE ELSE PUSHED TO THE DRAFT ON THE REMOTE while it was ahead here:
 * the push is refused (a plain push, which lands only when the remote holds
 * nothing the draft does not), the remote's tip is fetched, and the two are merged in the
 * repository as the server; the merge is the next thing pushed. Two sides
 * that conflict are not merged: the draft stays as it is here, is not pushed,
 * and its people are told (`stuck`). It is tried again when either side
 * moves.
 *
 * Only for a draft with no checkout. A draft that has one commits and pushes
 * from it as before; should it be given a checkout while it is ahead, the
 * checkout's own push carries what was waiting, and the pass that finds the
 * remote already has it clears the marks.
 */
export interface DraftMirrorOptions {
  runner: IGitRunner;
  /** The shared repository (`KbRepository.dir`). */
  repoDir: string;
  /**
   * The key of that repository (`KbRepository.key`); the first repository's
   * when not given. A mirror is of ONE repository. Callers name a draft by
   * its branch reference and are answered with references; the refs written
   * here and the push carry git's own name for it.
   */
  repositoryKey?: string;
  /** Who a merge of the remote's commits into a draft is made as. */
  bot: { name: string; email: string };
  /** Drafts whose push landed in a pass (told once per pass, after their marks are cleared or moved on). */
  pushed?(branches: readonly string[]): void;
  /** A draft that cannot be pushed until a person acts: the two sides conflict, or the host refused the push itself. Told once per state. */
  stuck?(event: { branch: string; reason: string }): void;
  /** A merge of the remote's commits landed on a draft here: the files it brought. */
  merged?(event: { branch: string; commit: string; paths: readonly string[] }): void;
  /** The host could not be reached (or answered nothing readable) for a whole pass. */
  unreachable?(event: { detail: string; since: number }): void;
  /**
   * Runs `op` so that it never runs beside a fetch of every branch
   * (`KbRepository.besideFetch`). A draft is marked ahead inside it: a fetch
   * that had already started would not know to leave the draft alone, and
   * would write the remote's tip over it or prune it. Absent (a test of the
   * mirror alone), nothing is held.
   */
  exclusive?<T>(op: () => Promise<T>): Promise<T>;
}

/** What one pass did. */
export interface MirrorPass {
  /** Drafts whose commits the remote now holds. */
  pushed: string[];
  /** Drafts still ahead, to be tried on the next pass (the host was away, or the draft moved meanwhile). */
  waiting: string[];
  /** Drafts not pushed until a person acts. */
  stuck: string[];
}

/**
 * The shared repository does not hold the commit a draft was to be moved to:
 * it was made in a working copy that is a clone of its own (one from before
 * working copies shared a repository). Such a draft is pushed by its caller,
 * as before.
 */
export class MirrorDoesNotHoldError extends Error {
  constructor(commit: string) {
    super(`the shared repository does not hold ${commit}`);
    this.name = 'MirrorDoesNotHoldError';
  }
}

const AHEAD = 'refs/kb-mirror/ahead/';
const REMOTE = 'refs/kb-mirror/remote/';
const TRACKING = 'refs/remotes/origin/';
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** How many drafts one `git push` carries: well inside any command-line limit, with two arguments per draft. */
const PUSH_BATCH = 100;
/** Git's "there is no such ref or object": exit 1 with nothing said. Anything else is a failure to look. */
function absent(err: unknown): boolean {
  return err instanceof GitRunError && err.exitCode === 1 && !err.timedOut && (err.stderr ?? '').trim() === '';
}

/** How long a draft found unpushable is left alone before it is tried again unasked. */
const STUCK_RECHECK_MS = 5 * 60_000;
/** A refusal that says the branch is not where the push expected it. */
const MOVED = /\((?:stale info|non-fast-forward|fetch first)\)/i;

export class DraftMirror {
  constructor(private readonly opts: DraftMirrorOptions) {}

  /** What was last found unpushable, by draft: the two tips then. The same pair is not tried again; a new one is. */
  // eslint-disable-next-line bevel/no-worker-local-state -- a memo that spares a trial merge; a worker without it makes the merge again and comes to the same answer
  private readonly stuckAt = new Map<string, { key: string; at: number; paths: readonly string[] }>();
  /** When the host first went unanswered, until a pass reaches it again. */
  private unreachableSince: number | null = null;

  /** The branch reference of the draft git knows as `name` in this repository: what a listener and a caller are answered with. */
  private refOf(name: string): string {
    return branchRefFor(this.opts.repositoryKey ?? PRIMARY_REPOSITORY_KEY, name);
  }

  private async git(args: string[], input?: string): Promise<string> {
    return (await this.opts.runner.run(this.opts.repoDir, args, input === undefined ? {} : { input })).stdout;
  }

  private async read(ref: string): Promise<string | null> {
    try {
      const out = (await this.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
      return OID.test(out) ? out : null;
    } catch (err) {
      // Exit 1 with nothing said is git's "no such ref"; anything else is a failure to read it.
      if (absent(err)) return null;
      throw err;
    }
  }

  /** Every ref under `prefix`, by the name after it. */
  private async list(prefix: string): Promise<Map<string, string>> {
    const out = await this.git(['for-each-ref', '--format=%(objectname) %(refname)', prefix]);
    const found = new Map<string, string>();
    for (const line of out.split('\n')) {
      const space = line.indexOf(' ');
      if (space <= 0) continue;
      const sha = line.slice(0, space);
      const name = line.slice(space + 1).trim();
      if (OID.test(sha) && name.startsWith(prefix)) found.set(name.slice(prefix.length), sha);
    }
    return found;
  }

  /** One ref transaction: every line lands or none does. False when a ref was not where a line expected it. */
  private async transact(lines: string[]): Promise<boolean> {
    try {
      await this.git(['update-ref', '--stdin'], `${['start', ...lines, 'prepare', 'commit'].join('\n')}\n`);
      return true;
    } catch (err) {
      const said = err instanceof GitRunError ? `${err.stderr ?? ''}\n${err.message}` : '';
      if (/but expected|reference already exists|unable to resolve reference/i.test(said)) return false;
      throw err;
    }
  }

  private static assertBranch(branch: string): void {
    if (branch === '' || /[\s\0]/.test(branch)) throw new Error(`not a branch name the mirror can write: ${JSON.stringify(branch)}`);
  }

  /**
   * Move `branch` from `from` to `to` here, and mark it to be pushed: what a
   * push with a lease on `from` was, made in the repository. `from` null: the
   * draft is new, and must not exist yet. False, and nothing moved, when the
   * branch was not at `from`: someone moved it first.
   */
  async advance(branchRef: string, from: string | null, to: string): Promise<boolean> {
    // Git's own name from here on: the refs are written through stdin, which nothing converts.
    const branch = gitBranchOf(branchRef);
    DraftMirror.assertBranch(branch);
    if (!OID.test(to) || (from !== null && !OID.test(from))) throw new Error(`the mirror moves a branch between commits, not ${String(from)} -> ${to}`);
    try {
      // By its id alone: git then answers an object it does not have with exit 1 and nothing said.
      await this.git(['cat-file', '-e', to]);
    } catch (err) {
      // Only that answer means "not held"; a repository that cannot be read is a failure, and said.
      if (absent(err)) throw new MirrorDoesNotHoldError(to);
      throw err;
    }
    // And a commit: a draft's tip is read as one everywhere, and any other object held as its tip would fail every read of it.
    const kind = (await this.git(['cat-file', '-t', to])).trim();
    if (kind !== 'commit') throw new Error(`the mirror moves a branch to a commit, and ${to} is a ${kind}`);
    return this.aroundFetch(() => this.advanceHeld(branch, from, to));
  }

  /** Run `op` never beside a fetch of every branch (see {@link DraftMirrorOptions.exclusive}). */
  aroundFetch<T>(op: () => Promise<T>): Promise<T> {
    return this.opts.exclusive ? this.opts.exclusive(op) : op();
  }

  private async advanceHeld(branch: string, from: string | null, to: string): Promise<boolean> {
    const zero = '0'.repeat(to.length);
    // The marks are read, then written with the branch in one transaction that
    // also holds them to what was read: a pass that cleared them meanwhile
    // fails it, and it is made again on what is there now.
    for (let attempt = 1; attempt <= 5; attempt++) {
      const ahead = await this.read(`${AHEAD}${branch}`);
      const known = await this.read(`${REMOTE}${branch}`);
      // The draft is ahead, of a commit `to` does not hold: the caller made
      // `to` on a tip from before it (a fetch that did not leave the draft
      // alone moved it back to the remote's). Moved there, the commits not
      // pushed yet would be named by nothing, and lost. The tip is put back,
      // and the caller makes its commit again on it.
      if (ahead !== null && ahead !== to && !(await this.isAncestor(ahead, to))) {
        const at = await this.read(`${TRACKING}${branch}`);
        if (at !== ahead && (at === null || !(await this.isAncestor(ahead, at)))) {
          await this.transact([`update ${TRACKING}${branch} ${ahead} ${at ?? zero}`, `verify ${AHEAD}${branch} ${ahead}`]);
          log.warn(`${branch}: its tip had been moved back from the commits it holds here that are not pushed yet; put back`);
        }
        return false;
      }
      const lines = [`update ${TRACKING}${branch} ${to} ${from ?? zero}`];
      if (ahead === null) {
        // Not ahead until now: the remote holds what the draft was at here (nothing, for a new draft).
        if (from !== null) lines.push(`update ${REMOTE}${branch} ${from} ${known ?? zero}`);
        else if (known !== null) lines.push(`delete ${REMOTE}${branch} ${known}`);
      }
      // Held to the mark that was read (git takes one line per ref in a transaction).
      lines.push(`update ${AHEAD}${branch} ${to} ${ahead ?? zero}`);
      if (await this.transact(lines)) return true;
      // Which ref was elsewhere: the branch itself is the caller's answer.
      if ((await this.read(`${TRACKING}${branch}`)) !== from) return false;
    }
    throw new Error(`the mirror could not mark ${branch} to be pushed: its marks kept moving`);
  }

  /** Whether `branch` holds commits here that the remote has not been given. */
  async isAhead(branch: string): Promise<boolean> {
    return (await this.read(`${AHEAD}${gitBranchOf(branch)}`)) !== null;
  }

  /** The drafts ahead here, by git's own name for each. */
  async aheadBranches(): Promise<string[]> {
    return [...(await this.list(AHEAD)).keys()];
  }

  /**
   * What a fetch of every branch must leave alone: a negative refspec per
   * draft that is ahead (its tip here is newer than the remote's, and a draft
   * the remote has not been told of would be pruned).
   */
  async exclusions(): Promise<string[]> {
    return (await this.aheadBranches()).map((branch) => `^refs/heads/${branch}`);
  }

  /**
   * Stop mirroring `branch` and forget its marks: it is being deleted here.
   * Answers what the remote is known to hold of it (null: nothing, it was
   * never pushed), so the caller deletes it there only if there is something.
   */
  async forget(branchRef: string): Promise<{ wasAhead: boolean; remote: string | null }> {
    const branch = gitBranchOf(branchRef);
    const ahead = await this.read(`${AHEAD}${branch}`);
    const remote = await this.read(`${REMOTE}${branch}`);
    const lines: string[] = [];
    if (ahead !== null) lines.push(`delete ${AHEAD}${branch}`);
    if (remote !== null) lines.push(`delete ${REMOTE}${branch}`);
    if (lines.length > 0) await this.transact(lines);
    this.stuckAt.delete(branch);
    return { wasAhead: ahead !== null, remote };
  }

  /**
   * Put back the tip of any draft that is ahead and no longer reads at the
   * commit it is marked ahead with. A fetch that started before the draft was
   * marked did not know to leave it alone, and wrote the remote's older tip
   * over it (or pruned it): nothing is lost, the commit is the mark's, and
   * the draft reads at it again. A tip that is BEYOND the mark is left: a
   * checkout of the draft committed on top, and the pass that pushes brings
   * the two together. Run after every fetch of every branch, and before each
   * pass. Answers the drafts put back.
   */
  async heal(): Promise<string[]> {
    const healed: string[] = [];
    for (const [branch, sha] of await this.list(AHEAD)) {
      try {
        const at = await this.read(`${TRACKING}${branch}`);
        if (at === sha) continue;
        if (at !== null && (await this.isAncestor(sha, at))) continue;
        const zero = '0'.repeat(sha.length);
        // Held to the mark too: a draft that moved on meanwhile is at its new tip already.
        if (await this.transact([`update ${TRACKING}${branch} ${sha} ${at ?? zero}`, `verify ${AHEAD}${branch} ${sha}`])) {
          healed.push(branch);
          log.warn(`${branch}: a fetch moved its tip back to the remote's while it was ahead here; put back`);
        }
      } catch (err) {
        log.warn(`${branch}: could not check its tip against its mark; the next pass does`, { err });
      }
    }
    return healed;
  }

  /** Push every draft that is ahead, in as few pushes as carry them. Never throws for a draft; a pass that cannot run at all does. */
  async pushDue(): Promise<MirrorPass> {
    await this.heal();
    return this.asRefs(await this.pushSome(null));
  }

  /** A pass as its callers read it: each draft by its branch reference. */
  private asRefs(pass: MirrorPass): MirrorPass {
    const refs = (names: string[]) => names.map((name) => this.refOf(name));
    return { pushed: refs(pass.pushed), waiting: refs(pass.waiting), stuck: refs(pass.stuck) };
  }

  /**
   * The remote says it changed (its webhook, `POST /api/sync`): bring the
   * drafts that are ahead here together with it now, `only` those named or
   * every one. Each is pushed; where someone pushed to it there meanwhile
   * the push is refused, their commits are fetched and merged in here, and
   * the merge is pushed. A draft found unpushable earlier is tried again whatever it
   * was weighed against: the remote moving is what settles it. Answers the
   * pass, and for each draft the two sides still conflict in, the files.
   */
  async meetRemote(onlyRefs: readonly string[] | null): Promise<MirrorPass & { conflicts: Map<string, readonly string[]> }> {
    const only = onlyRefs === null ? null : onlyRefs.map(gitBranchOf);
    if (only === null) this.stuckAt.clear();
    else for (const branch of only) this.stuckAt.delete(branch);
    await this.heal();
    const first = await this.pushSome(only);
    // A draft merged with the remote's commits just now is pushed at once, so the caller is answered for where it ends.
    const again = first.waiting.length > 0 ? await this.pushSome(first.waiting) : { pushed: [], waiting: [], stuck: [] };
    const pass: MirrorPass = {
      pushed: [...first.pushed, ...again.pushed],
      waiting: again.waiting,
      stuck: [...first.stuck, ...again.stuck],
    };
    return { ...this.asRefs(pass), conflicts: new Map(pass.stuck.map((branch) => [this.refOf(branch), this.stuckAt.get(branch)?.paths ?? []])) };
  }

  /**
   * Push `branch` now, and answer only once the remote holds its tip. For a
   * caller that needs the remote to have it (the draft is about to be read
   * from the remote by something else). Throws when it cannot be pushed.
   */
  async flush(branchRef: string): Promise<void> {
    const branch = gitBranchOf(branchRef);
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!(await this.isAhead(branch))) return;
      const pass = await this.pushSome([branch]);
      if (pass.stuck.includes(branch)) throw new Error(`"${branch}" cannot be published until its conflict with the remote is settled`);
    }
    if (await this.isAhead(branch)) throw new Error(`"${branch}" could not be published to the remote; it is tried again shortly`);
  }

  private async pushSome(only: readonly string[] | null): Promise<MirrorPass> {
    const pass: MirrorPass = { pushed: [], waiting: [], stuck: [] };
    const ahead = await this.list(AHEAD);
    if (ahead.size === 0) return pass;
    const remote = await this.list(REMOTE);
    const todo: Array<{ branch: string; sha: string; known: string | null }> = [];
    for (const [branch, sha] of ahead) {
      if (only && !only.includes(branch)) continue;
      const known = remote.get(branch) ?? null;
      // Left alone only for a while: an ahead draft is not fetched, so commits
      // pushed to it on the remote since (the ones that settle the conflict)
      // are only found by trying again.
      const stuck = this.stuckAt.get(branch);
      if (stuck?.key === `${sha} ${known ?? ''}` && Date.now() - stuck.at < STUCK_RECHECK_MS) pass.stuck.push(branch);
      else todo.push({ branch, sha, known });
    }
    for (let i = 0; i < todo.length; i += PUSH_BATCH) {
      const batch = todo.slice(i, i + PUSH_BATCH);
      const answers = await this.push(batch);
      if (answers === null) {
        // The host was not reached: this batch and the rest wait for the next pass.
        pass.waiting.push(...todo.slice(i).map((t) => t.branch));
        break;
      }
      for (const { branch, sha, known } of batch) {
        const answer = answers.get(branch);
        if (!answer) {
          // The host said nothing of it: not refused, so it waits for the next pass and no one is told it is stuck.
          pass.waiting.push(branch);
          continue;
        }
        try {
          if (answer.ok) {
            await this.settle(branch, sha);
            pass.pushed.push(branch);
          } else if (MOVED.test(answer.summary)) {
            const now = await this.reconcile(branch);
            (now === 'stuck' ? pass.stuck : now === 'pushed' ? pass.pushed : pass.waiting).push(branch);
          } else {
            // The host's own refusal (a protected branch, a hook): no retry changes it.
            this.stick(branch, sha, known, `the remote refused it: ${answer.summary}`);
            pass.stuck.push(branch);
          }
        } catch (err) {
          log.warn(`${branch}: its push could not be settled here; the next pass tries again`, { err });
          pass.waiting.push(branch);
        }
      }
    }
    if (pass.pushed.length > 0) this.tell(() => this.opts.pushed?.(pass.pushed.map((name) => this.refOf(name))));
    return pass;
  }

  /**
   * One push of `batch`, each draft only when the remote holds nothing it
   * does not. Answers what the host said of each, or null when it was not
   * reached at all.
   */
  private async push(batch: ReadonlyArray<{ branch: string; sha: string; known: string | null }>): Promise<Map<string, { ok: boolean; summary: string }> | null> {
    // A plain push, never a lease: a lease is a FORCE, and replaces whatever
    // the remote holds once the lease names it. After a conflict the remote's
    // commits are what it is known to hold, so a lease on them would write
    // the draft over them. A plain push lands only when the remote holds
    // nothing the draft does not; anything else is refused, and reconciled.
    const args = ['push', '--porcelain', 'origin'];
    for (const { branch, sha } of batch) args.push(`${sha}:refs/heads/${branch}`);
    let out: string;
    try {
      out = await this.git(args);
    } catch (err) {
      // A push some of whose refs were refused exits non-zero with every ref's line on stdout.
      const said = err instanceof GitRunError && typeof err.stdout === 'string' ? err.stdout : '';
      if (!/^[ +*=!-]\t/m.test(said)) {
        const detail = err instanceof Error ? err.message.split('\n')[0]! : String(err);
        if (this.unreachableSince === null) this.unreachableSince = Date.now();
        const since = this.unreachableSince;
        log.warn(`the remote could not be pushed to; ${batch.length} draft(s) wait:`, { detail });
        this.tell(() => this.opts.unreachable?.({ detail, since }));
        return null;
      }
      out = said;
    }
    this.unreachableSince = null;
    const answers = new Map<string, { ok: boolean; summary: string }>();
    for (const line of out.split('\n')) {
      // `<flag> TAB <from>:<to> TAB <summary>`
      const [flag, refs, ...summary] = line.split('\t');
      if (flag === undefined || refs === undefined || !/^[ +*=!-]$/.test(flag)) continue;
      const to = refs.slice(refs.indexOf(':') + 1);
      if (!to.startsWith('refs/heads/')) continue;
      answers.set(to.slice('refs/heads/'.length), { ok: flag !== '!', summary: summary.join('\t').trim() });
    }
    return answers;
  }

  /** The remote holds `sha` of `branch`: its marks are cleared, unless the draft moved on meanwhile (then it stays ahead, of `sha`). */
  private async settle(branch: string, sha: string): Promise<void> {
    this.stuckAt.delete(branch);
    const known = await this.read(`${REMOTE}${branch}`);
    const cleared = await this.transact([
      `delete ${AHEAD}${branch} ${sha}`,
      ...(known === null ? [] : [`delete ${REMOTE}${branch} ${known}`]),
    ]);
    if (cleared) return;
    // It moved on while the push was made: still ahead, of what the remote
    // now holds. Only if it IS still ahead: another pass (a second
    // server-worker's, a sync's) may have cleared both marks meanwhile, and
    // a mark of the remote written then would stand with no draft ahead.
    const ahead = await this.read(`${AHEAD}${branch}`);
    if (ahead === null) return;
    const zero = '0'.repeat(sha.length);
    const now = await this.read(`${REMOTE}${branch}`);
    await this.transact([`verify ${AHEAD}${branch} ${ahead}`, `update ${REMOTE}${branch} ${sha} ${now ?? zero}`]);
  }

  private stick(branch: string, sha: string, known: string | null, reason: string, paths: readonly string[] = []): void {
    const key = `${sha} ${known ?? ''}`;
    const told = this.stuckAt.get(branch)?.key === key;
    this.stuckAt.set(branch, { key, at: Date.now(), paths });
    // Told once per state: found stuck again on the same two commits, its people already know.
    if (told) return;
    log.warn(`${branch} is not pushed until a person acts: ${reason}`);
    this.tell(() => this.opts.stuck?.({ branch: this.refOf(branch), reason }));
  }

  /**
   * The remote was not where the push expected it: ask it, and bring the two
   * together. `pushed`: the remote already held everything. `waiting`: the
   * next pass pushes (onto the remote's real tip, or the merge just made).
   * `stuck`: the two conflict.
   */
  private async reconcile(branch: string): Promise<'pushed' | 'waiting' | 'stuck'> {
    let theirs: string | null;
    try {
      // `--refmap=`: only the ref named here is written. Without it git also
      // writes the remote's tip over `refs/remotes/origin/<draft>` (its
      // "opportunistic" update of a configured remote's tracking ref), which
      // is the draft's tip HERE and newer than the remote's.
      await this.git(['fetch', '--no-write-fetch-head', '--quiet', '--refmap=', 'origin', `+refs/heads/${branch}:${REMOTE}${branch}`]);
      theirs = await this.read(`${REMOTE}${branch}`);
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      if (!/couldn't find remote ref|no such ref/i.test(said)) throw err;
      // The remote has no such branch (any more): the draft here is all there is, and is pushed as a new one.
      theirs = null;
      const known = await this.read(`${REMOTE}${branch}`);
      if (known !== null) await this.transact([`delete ${REMOTE}${branch} ${known}`]);
    }
    const ours = await this.read(`${AHEAD}${branch}`);
    if (ours === null || theirs === null) return ours === null ? 'pushed' : 'waiting';
    if (ours === theirs || (await this.isAncestor(ours, theirs))) {
      // The remote holds everything the draft has here (a checkout of it pushed, or the same commit arrived another way): the draft follows it.
      await this.transact([`update ${TRACKING}${branch} ${theirs} ${ours}`]);
      await this.transact([`delete ${AHEAD}${branch} ${ours}`, `delete ${REMOTE}${branch} ${theirs}`]);
      this.stuckAt.delete(branch);
      return (await this.isAhead(branch)) ? 'waiting' : 'pushed';
    }
    if (await this.isAncestor(theirs, ours)) return 'waiting';
    // Each side holds commits the other does not: merged here, as the server, and the merge is what is pushed.
    const merged = await mergeInStore(this.opts.runner, this.opts.repoDir, ours, theirs);
    if (merged.conflicts.length > 0) {
      const paths = merged.conflicts.map((c) => c.path);
      this.stick(branch, ours, theirs, `commits pushed to it on the remote conflict with it here in ${paths.join(', ')}`, paths);
      return 'stuck';
    }
    const commit = await commitInStore(
      this.opts.runner,
      this.opts.repoDir,
      merged.tree,
      [ours, theirs],
      { author: this.opts.bot, committer: this.opts.bot },
      `Merge what the remote held of ${branch}\n\nCommits were pushed to this draft on the remote while it held commits here that had not been pushed yet. Both are kept.\n`,
    );
    const landed = await this.transact([`update ${TRACKING}${branch} ${commit} ${ours}`, `update ${AHEAD}${branch} ${commit} ${ours}`]);
    if (landed) {
      const paths = (await this.git(['diff-tree', '-r', '--name-only', '--no-renames', '-z', ours, commit])).split('\0').filter(Boolean);
      log.info(`${branch}: merged the commits pushed to it on the remote; the merge is pushed next`);
      this.tell(() => this.opts.merged?.({ branch: this.refOf(branch), commit, paths }));
    }
    return 'waiting';
  }

  private async isAncestor(older: string, newer: string): Promise<boolean> {
    try {
      await this.git(['merge-base', '--is-ancestor', older, newer]);
      return true;
    } catch (err) {
      if (err instanceof GitRunError && err.exitCode === 1 && !err.timedOut) return false;
      throw err;
    }
  }

  /** A listener that throws changes nothing about what it was told of. */
  private tell(listener: () => void): void {
    try {
      listener();
    } catch (err) {
      log.warn('a listener of the mirror threw:', { err });
    }
  }
}

/** The mirror's interval from its setting: a whole number of milliseconds of at least one second; null (no mirror) when unset or not one. */
export function mirrorIntervalMs(setting: string | undefined): number | null {
  if (setting === undefined || !/^\d+$/.test(setting.trim())) return null;
  const ms = Number(setting.trim());
  return Number.isSafeInteger(ms) && ms >= 1000 ? ms : null;
}

/**
 * Runs {@link DraftMirror.pushDue} every `everyMs` while started. Started and
 * stopped with the commit worker, so only the process holding its lease
 * pushes on a schedule.
 */
export class DraftMirrorWorker {
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;

  constructor(
    private readonly mirror: Pick<DraftMirror, 'pushDue'>,
    private readonly everyMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    // eslint-disable-next-line bevel/no-worker-local-state -- this worker's own timer: started and stopped with the commit worker, which only the holder of its lease runs
    this.timer = setInterval(() => {
      if (this.pass) return;
      this.pass = this.mirror
        .pushDue()
        .then(() => undefined)
        .catch((err: unknown) => log.warn('a mirror pass failed; the next one tries again', { err }))
        .finally(() => {
          this.pass = null;
        });
    }, this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // No last pass on the way out: a worker is stopped when it gives the
    // lease up, and a push made after that would be made beside the next
    // holder's. What is still ahead stays marked, and the next holder's first
    // pass pushes it.
    await this.pass;
  }
}

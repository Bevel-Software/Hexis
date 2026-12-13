import { createHash } from 'node:crypto';
import type { GitCredentials } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { redactSecret } from '../../shared/redact-secret.js';
import { gitBranchOf, repositoryKeyOfBranch } from '../../shared/workspace-id.js';
import type {
  ChangeRequestMirrorKey,
  ChangeRequestMirrorLink,
  ChangeRequestMirrorRecord,
  HostOutcomes,
  HostPullRequestState,
  IChangeRequestMirrorStore,
  IChangeRequestReader,
  IPullRequestHost,
  MirroredChangeRequest,
  MirroredRepository,
  PullRequestText,
} from './change-request-mirror.contract.js';
import { PullRequestHostError, type HostFailureKind } from './host-http.js';
import { pullRequestHostFor, type PullRequestHostTarget } from './pull-request-hosts.js';

const log = logger('cr-mirror');

/**
 * How long after a merge in Hexis its pull request is left for the host to
 * mark merged by itself. The merge pushed the target branch, and a host that
 * sees the pull request's commits arrive there says "merged" on its own. A
 * pull request closed by Hexis before the host noticed would say "closed" for
 * good.
 */
export const MERGED_GRACE_MS = 2 * 60_000;

/** A recorded failure is kept to this length. */
const ERROR_MAX = 500;

export interface ChangeRequestMirrorDeps {
  store: IChangeRequestMirrorStore;
  changeRequests: IChangeRequestReader;
  /** The repository with this key, as every server-worker reads it. Null for the first repository, which is never mirrored. */
  repositoryOf(repositoryKey: string): MirroredRepository | null;
  /** What git authenticates with for that repository. The host's API is given the same token. */
  credentialsOf(repositoryKey: string): GitCredentials;
  /**
   * Make sure the host holds the branch's commits. A draft's commits are
   * pushed by whatever made them, at once or by the draft mirror's next pass.
   * This waits for the second, and does nothing for the first.
   */
  ensurePublished(branchRef: string): Promise<void>;
  /** The change request's address in Hexis, or null when the deployment has no public address. */
  linkTo(changeRequestNumber: number): string | null;
  /** What a state seen on the host does to the change request. Absent: it is recorded on the mirror's row and nothing more. */
  outcomes?: HostOutcomes;
  /** The pull requests of a repository on its host. Default: the three hosts, over `fetch`. */
  hostFor?: (target: PullRequestHostTarget) => IPullRequestHost;
  now?: () => number;
}

/**
 * Keeps one pull request on the repository's git host for each change request
 * of a repository that mirrors them: same title, same description, the
 * draft's branch as its head and the target branch as its base. A state
 * decided on the host comes back: merged there is merged here, closed there
 * is closed here.
 *
 * Every entry point compares what Hexis holds with what the row says was
 * done, and does the next missing step. So the same code opens a pull request
 * when a change request is opened, retries a call that failed, and catches up
 * a repository that was switched to mirroring later. Two server-workers doing
 * the same step at once end with one pull request and one row: a host answers
 * the second "open" with the first one's pull request.
 *
 * Nothing here throws to its caller. The host being away never fails or
 * undoes a change request: the failure is kept on the row, logged without the
 * token, and tried again at the repository's next exchange with its host.
 */
export class ChangeRequestMirror {
  constructor(private readonly deps: ChangeRequestMirrorDeps) {}

  /** A change request was opened in Hexis: open its pull request. */
  async changeRequestOpened(event: { number: number; pushPending: boolean }): Promise<void> {
    // The host refused the branch's push, so it has no head to open a pull
    // request from. The exchange opens it once the push has landed.
    if (event.pushPending) return;
    await this.reconcile(event.number, null);
  }

  /** A change request was edited, merged or closed in Hexis: bring its pull request along. */
  async changeRequestChanged(changeRequestNumber: number): Promise<void> {
    await this.reconcile(changeRequestNumber, null);
  }

  /**
   * The repository's exchange with its host ("Sync now", and the check every
   * five minutes): read the state of each open pull request, open the ones
   * that are missing, and retry what failed. Stops at the first sign that the
   * host is away or refuses the token: every further call would say the same.
   */
  async exchange(repository: MirroredRepository): Promise<void> {
    if (!isMirrored(repository)) return;
    let numbers: Set<number>;
    try {
      numbers = new Set([
        ...(await this.deps.changeRequests.openNumbersIn(repository.key)),
        ...(await this.deps.store.unsettledOf(repository.id)).map((row) => row.changeRequestNumber),
      ]);
    } catch (err) {
      log.warn(`the mirrored change requests of the repository "${repository.key}" could not be listed:`, { detail: this.said(err, repository) });
      return;
    }
    for (const number of numbers) {
      const failure = await this.reconcile(number, repository);
      if (failure === 'unreachable' || failure === 'credentials') return;
    }
  }

  /** What the interface shows for a change request: its pull request's host and address. Null when it has no mirror. */
  async linkOf(changeRequestNumber: number): Promise<ChangeRequestMirrorLink | null> {
    const row = await this.deps.store.byNumber(changeRequestNumber);
    return row ? linkOf(row) : null;
  }

  /** {@link linkOf} for a list of change requests, in one read. Only the mirrored ones are in the answer. */
  async linksOf(changeRequestNumbers: readonly number[]): Promise<Map<number, ChangeRequestMirrorLink>> {
    const rows = await this.deps.store.byNumbers(changeRequestNumbers);
    return new Map(rows.map((row) => [row.changeRequestNumber, linkOf(row)]));
  }

  /** Do the next missing step for one change request. Answers why it failed, or null. Never throws. */
  private async reconcile(changeRequestNumber: number, given: MirroredRepository | null): Promise<HostFailureKind | null> {
    let repository = given;
    try {
      const request = await this.deps.changeRequests.byNumber(changeRequestNumber);
      if (!request) return null;
      repository ??= this.deps.repositoryOf(repositoryKeyOfBranch(request.sourceBranch));
      if (!repository || !isMirrored(repository)) return null;
      const row = await this.deps.store.byNumber(changeRequestNumber);
      // Mirrored somewhere else before the setting changed: that pull request is left as it is.
      if (row && (row.host !== repository.crMirror || row.repositoryId !== repository.id)) return null;
      const key: ChangeRequestMirrorKey = { changeRequestNumber, repositoryId: repository.id, host: repository.crMirror };
      if (request.state === 'open') await this.followOpen(request, row, key, repository);
      else await this.followSettled(request, row, key, repository);
      return null;
    } catch (err) {
      return this.failed(changeRequestNumber, repository, err);
    }
  }

  /** The change request is open in Hexis. */
  private async followOpen(
    request: MirroredChangeRequest,
    row: ChangeRequestMirrorRecord | null,
    key: ChangeRequestMirrorKey,
    repository: Mirrored,
  ): Promise<void> {
    const text = this.textOf(request);
    if (!row?.hostId) {
      await this.deps.ensurePublished(request.sourceBranch);
      const host = await this.hostOf(repository);
      const opened = await host.open({ head: gitBranchOf(request.sourceBranch), base: gitBranchOf(request.targetBranch), ...text.sent });
      await this.deps.store.save(key, {
        hostId: opened.id,
        url: opened.url,
        hostState: opened.state,
        mergeCommit: opened.mergeCommit,
        // One the host already had says what somebody else wrote: the next look sends ours.
        sentHash: opened.existed ? null : text.hash,
        lastError: null,
      });
      log.info(`change request #${request.number}: ${opened.existed ? 'found' : 'opened'} its pull request ${opened.id} on ${repository.crMirror}`);
      return;
    }
    if (row.hostState === 'merged' || row.hostState === 'closed') {
      // Seen earlier and not applied yet: the merge had not arrived, or the write failed.
      await this.apply(request.number, row.hostState, row.mergeCommit);
      if (row.lastError !== null) await this.deps.store.save(key, { lastError: null });
      return;
    }
    const host = await this.hostOf(repository);
    const seen = await host.read(row.hostId);
    if (seen.state !== 'open') {
      await this.deps.store.save(key, { hostState: seen.state, mergeCommit: seen.mergeCommit, lastError: null });
      log.info(`change request #${request.number}: its pull request ${row.hostId} was ${seen.state} on ${repository.crMirror}`);
      await this.apply(request.number, seen.state, seen.mergeCommit);
      return;
    }
    if (row.sentHash !== text.hash) {
      await host.update(row.hostId, text.sent);
      await this.deps.store.save(key, { sentHash: text.hash, lastError: null });
      return;
    }
    if (row.lastError !== null) await this.deps.store.save(key, { lastError: null });
  }

  /** The change request was merged or closed in Hexis. */
  private async followSettled(
    request: MirroredChangeRequest,
    row: ChangeRequestMirrorRecord | null,
    key: ChangeRequestMirrorKey,
    repository: Mirrored,
  ): Promise<void> {
    if (!row) return;
    if (!row.hostId) {
      // Its pull request was never opened, and now never will be.
      await this.deps.store.remove(request.number);
      return;
    }
    if (row.hostState === 'merged' || row.hostState === 'closed') return;
    const host = await this.hostOf(repository);
    const seen = await host.read(row.hostId);
    if (seen.state !== 'open') {
      await this.deps.store.save(key, { hostState: seen.state, mergeCommit: seen.mergeCommit, lastError: null });
      return;
    }
    const settledAt = request.settledAt?.getTime() ?? 0;
    if (request.state === 'merged' && (this.deps.now ?? Date.now)() - settledAt < MERGED_GRACE_MS) {
      // See MERGED_GRACE_MS. Looked at again at the next exchange.
      if (row.lastError !== null) await this.deps.store.save(key, { lastError: null });
      return;
    }
    await host.close(row.hostId);
    await this.deps.store.save(key, { hostState: 'closed', lastError: null });
    log.info(`change request #${request.number}: closed its pull request ${row.hostId} on ${repository.crMirror}`);
  }

  /** Hand a state decided on the host to Hexis. A false answer is asked again at the next exchange. */
  private async apply(changeRequestNumber: number, state: HostPullRequestState, mergeCommit: string | null): Promise<void> {
    if (!this.deps.outcomes || state === 'open') return;
    if (state === 'merged') await this.deps.outcomes.merged(changeRequestNumber, mergeCommit);
    else await this.deps.outcomes.closed(changeRequestNumber);
  }

  private async hostOf(repository: Mirrored): Promise<IPullRequestHost> {
    const credentials = this.deps.credentialsOf(repository.key);
    // As git's runner does: a token that could not be renewed is not this
    // call's failure. The host says what it thinks of the one in hand.
    await credentials.prepare?.().catch(() => undefined);
    const token = credentials.token();
    if (!token) {
      throw new PullRequestHostError('credentials', 'This repository has no access token, so its pull requests cannot be reached.');
    }
    const target: PullRequestHostTarget = { host: repository.crMirror, url: repository.url, token };
    return this.deps.hostFor ? this.deps.hostFor(target) : pullRequestHostFor(target);
  }

  /** What the pull request says, and a hash of it: the change request's own words, and one line that leads back. */
  private textOf(request: MirroredChangeRequest): { sent: PullRequestText; hash: string } {
    const link = this.deps.linkTo(request.number);
    const description = [request.description.trim(), link ? `Change request in Hexis: ${link}` : ''].filter(Boolean).join('\n\n');
    const sent = { title: request.title, description };
    return { sent, hash: createHash('sha256').update(`${sent.title}\0${sent.description}`, 'utf8').digest('hex') };
  }

  private async failed(changeRequestNumber: number, repository: MirroredRepository | null, err: unknown): Promise<HostFailureKind> {
    const kind: HostFailureKind = err instanceof PullRequestHostError ? err.kind : 'unexpected';
    const detail = this.said(err, repository).slice(0, ERROR_MAX);
    log.warn(`change request #${changeRequestNumber}: its pull request could not be brought up to date (${kind}); tried again at the next exchange:`, { detail });
    if (repository && isMirrored(repository)) {
      try {
        const key: ChangeRequestMirrorKey = { changeRequestNumber, repositoryId: repository.id, host: repository.crMirror };
        await this.deps.store.save(key, { lastError: detail });
      } catch (saveErr) {
        log.warn(`change request #${changeRequestNumber}: the failure could not be recorded:`, { detail: this.said(saveErr, repository) });
      }
    }
    return kind;
  }

  /** An error's words with the repository's token scrubbed, for a log line or the row. */
  private said(err: unknown, repository: MirroredRepository | null): string {
    let token: string | null = null;
    try {
      token = repository ? this.deps.credentialsOf(repository.key).token() : null;
    } catch {
      // No token to scrub then. The scrub still takes out what a URL carries.
    }
    return redactSecret(err instanceof Error ? err.message : String(err), [token]);
  }
}

/** A repository whose change requests are mirrored, with what that needs known to be there. */
type Mirrored = MirroredRepository & { url: string; crMirror: NonNullable<MirroredRepository['crMirror']> };

/** Only a mirror of a repository on a host, edited on both sides, with the setting on. */
function isMirrored(repository: MirroredRepository): repository is Mirrored {
  return repository.source === 'external' && !!repository.url && repository.crMirror !== null && repository.syncDirection === 'both';
}

function linkOf(row: ChangeRequestMirrorRecord): ChangeRequestMirrorLink {
  return { host: row.host, url: row.url || null, state: row.hostState, problem: row.lastError };
}

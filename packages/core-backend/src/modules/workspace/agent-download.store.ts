import { createHash, randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { logger } from '../../shared/logging.js';
import type {
  IKeyedLock,
  ISharedState,
  ISharedStore,
  JobDeclaration,
  StoreDeclaration,
} from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';

const log = logger('agent-downloads');

/** How long an issued link, and the bytes behind it, stay usable. */
export const DOWNLOAD_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

/** How often the store looks for links that have expired. */
const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * How long past its expiry a fetch that is still SENDING keeps its bytes.
 *
 * A link fetched a moment before it expires may take longer than the moment
 * to send a large file. Its bytes are being read right now, so the sweep
 * leaves them alone — but only for this long: a response that has neither
 * finished nor failed within it belongs to a process that died.
 */
const SEND_GRACE_MS = 10 * 60 * 1000; // 10 minutes

/**
 * How long a request slot may stay reserved without becoming a request: the
 * longest a build is given. A slot whose server-worker died while building
 * is given back when this has passed.
 */
const RESERVATION_TTL_MS = 30 * 60 * 1000;

/** How much longer than its last possible use a record may stay stored before the store itself drops it. */
const RECORD_MARGIN_MS = 5 * 60 * 1000;

/** What a call is told when its account was erased while it was being served. */
const ACCOUNT_GONE = 'This account no longer exists.';

/**
 * THE one refusal for every way a download link can fail to be usable: it was
 * never issued, it has already been fetched, it has expired, or it belongs to
 * somebody else. One sentence for all four, for the reason the upload token
 * gives (`UPLOAD_TOKEN_REFUSAL`): the token is the whole credential the route
 * has, and an answer that told the cases apart would let a guesser learn which
 * guesses exist.
 */
export const DOWNLOAD_TOKEN_REFUSAL =
  'That download link cannot be used: it is unknown, already fetched, expired, or was issued to someone else. ' +
  'Call `request_file_download` for a new one.';

/**
 * How many download REQUESTS one user may hold open at once — however many
 * links each carries. A request with forty files and two folders is one.
 *
 * A request is permission to keep up to the whole download limit on the
 * deployment's disk for a TTL; without a bound, one caller asks for a hundred.
 */
export const MAX_OPEN_DOWNLOADS_PER_USER = 10;

/** A refusal with the HTTP status the download route and the tool both answer. */
export class DownloadTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DownloadTokenError';
  }
}

/** One thing a link serves: a file's bytes, or a folder's zip. */
export interface DownloadArtifact {
  /** The bytes, captured when the request was made. */
  data: Buffer;
  /** The `Content-Type` the link answers with. */
  contentType: string;
  /** The name the attachment is saved under. */
  filename: string;
}

/** What the `issue` {@link AgentDownloadStore.withRequestSlot} hands its work answers: one link per artifact, in order, and the terms. */
export interface IssuedDownload {
  /** One absolute URL per artifact, in the order the artifacts were given. */
  downloadUrls: string[];
  /** ISO-8601 instant after which every link of the request, and its bytes, are gone. */
  expiresAt: string;
  /** Seconds from now until `expiresAt`, so a caller need not parse the date. */
  expiresInSeconds: number;
}

/** A link being fetched: what to send, and how. */
export interface ClaimedDownload {
  /** Absolute path of the stored bytes — OUTSIDE every workspace. */
  absolutePath: string;
  contentType: string;
  filename: string;
  bytes: number;
}

interface ArtifactRecord {
  requestId: string;
  /** The file name under the request's directory. Never derived from a path or a name. */
  file: string;
  contentType: string;
  filename: string;
  bytes: number;
  /** Set by the fetch that took it: a link answers once. */
  claimedAt?: number;
}

interface RequestRecord {
  id: string;
  userId: string;
  /**
   * `reserved`: a slot taken by a call that is still waiting its turn,
   * building or writing its bytes; it counts as open, and its directory is
   * not the sweep's to reclaim. `issued`: its links exist.
   */
  state: 'reserved' | 'issued';
  /** For an issued request, when its links stop working; for a reserved slot, when the reservation lapses. */
  expiresAt: number;
  /** Token hashes of the artifacts not yet fetched to the end. */
  pending: string[];
}

/** Token hash → the one artifact that link serves. */
const DOWNLOAD_ARTIFACTS: StoreDeclaration<ArtifactRecord> = { name: 'agent-download-artifacts' };
/** Request id → the request its links belong to, or the slot reserved for one. */
const DOWNLOAD_REQUESTS: StoreDeclaration<RequestRecord> = { name: 'agent-download-requests' };

export interface AgentDownloadStoreOptions {
  /**
   * The deployment's shared state (`contracts/state`), where the record of
   * each request and link is kept. Required: a link is issued by one request
   * and fetched by another, which may land on a different server-worker.
   */
  shared: ISharedState;
  /**
   * The deployment's lock (`contracts/state`): one request at a time per
   * user is built, and a user's slots are counted, across server-workers.
   */
  locks: IKeyedLock;
  /** Directory the bytes are written to. A sibling of `workspacesRoot`, never inside one. */
  root: string;
  /** Absolute base URL of this deployment's API, e.g. `https://core.example.com`. */
  publicBaseUrl: string;
  /** Token prefix, so a leaked credential can be recognised by shape. */
  tokenPrefix?: string;
  ttlMs?: number;
  /** How many requests one user may hold open at once. Defaults to {@link MAX_OPEN_DOWNLOADS_PER_USER}. */
  maxOpenPerUser?: number;
  /**
   * Whether `userId` is still an account, asked as a request's slot is
   * taken, in the same step: a call admitted just before its account was
   * erased must not leave a request after the erasure removed that account's
   * (see {@link AgentDownloadStore.forgetUser}). Required, like `shared` and
   * `locks` and for the same reason: a store made without it would leave
   * such a request behind, and say nothing.
   */
  accountExists: (userId: string) => Promise<boolean>;
}

/**
 * The download store as its consumers see it — the port the tool, the
 * download routes and the lifecycle depend on, so a deployment may substitute
 * its own keeper of one-time links.
 */
export interface IAgentDownloadStore {
  /** The absolute address a token's link is fetched at. */
  downloadUrlFor(token: string): string;
  /** Refuse, with the cap's sentence, when `user` holds the most requests allowed. */
  assertCanIssue(user: { id: string }): Promise<void>;
  /** Take one of `user`'s request slots and run `work` in their turn — see the class. */
  withRequestSlot<T>(
    user: { id: string },
    work: (issue: (items: DownloadArtifact[]) => Promise<IssuedDownload>) => Promise<T>,
  ): Promise<T>;
  /** Take `token`'s link for ONE fetch and answer what to send. */
  claim(token: string, fetcherIds?: readonly string[]): Promise<ClaimedDownload>;
  /** A fetch is over: the link's bytes are gone. Idempotent. */
  finish(token: string): Promise<void>;
  /** How many requests `userId` holds open. */
  openRequestsOf(userId: string): Promise<number>;
  /** Delete every request of `userId`, with its links and bytes. For account erasure. */
  forgetUser(userId: string, signal?: AbortSignal): Promise<void>;
  /** Delete every expired request and every orphaned directory, once. */
  sweepNow(signal?: AbortSignal): Promise<void>;
  /** The work the store wants done on a timer, for the server-worker to run. */
  jobs(): JobDeclaration[];
}

/**
 * The download links an agent takes files OUT of the knowledge base by — the
 * twin of the upload store (`agent-upload.store.ts`), and built on the same
 * three properties, because the download route is likewise authenticated by
 * a token alone:
 *
 *  - **Unguessable.** 32 random bytes, base64url, per link.
 *  - **Never stored in the clear.** Records are keyed by the token's SHA-256.
 *  - **Bound and single-use.** A link answers ONE fetch; a second, an expired
 *    one and an unknown one all meet {@link DOWNLOAD_TOKEN_REFUSAL}.
 *
 * The bytes are captured at request time (by `request_file_download`, which
 * judges every file before it gets here) and written under `root/<request>/` —
 * a directory beside the workspaces root, which no file tool can name. A link
 * fetched has its bytes deleted once the response ends, however it ends; a
 * link nobody fetched is deleted when it expires.
 *
 * The records are in the deployment's shared state and the bytes on the disk
 * every server-worker shares, so a link issued through one worker is fetched
 * through any of them.
 */
export class AgentDownloadStore implements IAgentDownloadStore {
  private readonly artifacts: ISharedStore<ArtifactRecord>;
  private readonly requests: ISharedStore<RequestRecord>;
  private readonly locks: IKeyedLock;
  /** The users whose turn the current async context is running in — see {@link withRequestSlot}. */
  private readonly inTurn = new AsyncLocalStorage<ReadonlySet<string>>();
  private readonly root: string;
  private readonly publicBaseUrl: string;
  private readonly tokenPrefix: string;
  private readonly ttlMs: number;
  private readonly maxOpenPerUser: number;

  constructor(options: AgentDownloadStoreOptions) {
    this.artifacts = options.shared.store(DOWNLOAD_ARTIFACTS);
    this.requests = options.shared.store(DOWNLOAD_REQUESTS);
    this.locks = options.locks;
    this.root = options.root;
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, '');
    this.tokenPrefix = options.tokenPrefix ?? '';
    this.ttlMs = options.ttlMs ?? DOWNLOAD_TOKEN_TTL_MS;
    this.maxOpenPerUser = options.maxOpenPerUser ?? MAX_OPEN_DOWNLOADS_PER_USER;
    this.accountExists = options.accountExists;
  }

  private readonly accountExists: (userId: string) => Promise<boolean>;

  /** How long an issued request's records may stay stored at the very most: past its links' life and a fetch's grace. */
  private get recordLifetimeMs(): number {
    return this.ttlMs + SEND_GRACE_MS + RECORD_MARGIN_MS;
  }

  /**
   * The sweep, for the server-worker to run once across the deployment (see
   * `contracts/state/job.contract.ts`): several workers sweeping one folder
   * would each delete what the others were about to.
   */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'agent-download-sweep',
        runs: 'once',
        everyMs: SWEEP_INTERVAL_MS,
        run: (signal) => this.sweepNow(signal),
      },
    ];
  }

  /** The URL a link's bytes are fetched from. The one spelling of this route's address. */
  downloadUrlFor(token: string): string {
    return `${this.publicBaseUrl}/api/agent/downloads/${encodeURIComponent(token)}`;
  }

  /**
   * Refuse `user` a new request when they already hold the most one user may
   * — issued requests and slots still being filled alike.
   */
  async assertCanIssue(user: { id: string }): Promise<void> {
    this.refuseAtCap(await this.openRequestsOf(user.id));
  }

  private refuseAtCap(open: number): void {
    if (open >= this.maxOpenPerUser) {
      throw new DownloadTokenError(
        `You already hold ${open} open download requests, the most one user may have at once. Fetch their links, ` +
          'or wait for them to expire, then ask again. One request carries any number of files and folders.',
        429,
      );
    }
  }

  /**
   * Take one of `user`'s request slots, then run `work` after any request of
   * theirs already running; `work` is handed the `issue` that fills the slot.
   *
   * The slot is taken AT ONCE, before the turn is waited for, and counts as an
   * open request until `work` ends: a caller at the cap is refused before the
   * server spends a zip's worth of work on it, and ten calls in parallel cannot
   * all pass the count and then all build. Counting and taking a slot are one
   * step per user, across server-workers. A call that ends without issuing
   * (nothing included, a refusal, a failure) gives its slot back.
   *
   * The build AND the write of its bytes run in the turn: a build reads every
   * included file into memory and may zip up to the download limit, so one
   * request at a time per user bounds what one caller can make a server-worker
   * hold or the disk stage. Different users do not wait on each other.
   *
   * The ONE way a request is issued: there is no public `issue` to call on
   * the side. `work`'s `issue` fills the slot once — a second call would be
   * a second request on one slot, past the cap — and a `withRequestSlot`
   * from inside `work` throws: for the same user rather than wait for the
   * turn it is itself holding, which would never come, and for another user
   * rather than hold one turn while waiting for a second.
   */
  async withRequestSlot<T>(
    user: { id: string },
    work: (issue: (items: DownloadArtifact[]) => Promise<IssuedDownload>) => Promise<T>,
  ): Promise<T> {
    const held = this.inTurn.getStore();
    if (held?.has(user.id)) {
      throw new Error('A download request slot was asked for inside one already held for the same user.');
    }
    // Nor inside another user's: a turn is a lock, and two calls each holding
    // one user's turn while asking for the other's would wait on each other
    // for ever. Nothing asks for a slot inside a slot; this keeps it so.
    if (held && held.size > 0) {
      throw new Error('A download request slot was asked for inside one already held: take one slot per call.');
    }
    // The slot IS the request's record, in its `reserved` state, under the
    // id the request will have: so it counts as open from this moment, and
    // the directory written under that id is named by a record throughout.
    const requestId = `download-${Date.now()}-${randomBytes(8).toString('hex')}`;
    await this.locks.run(LOCKS.downloadSlots, [user.id], async () => {
      this.refuseAtCap(await this.openRequestsOf(user.id));
      // Asked here, inside the user's step and right before the slot is
      // taken: an erasure removes this user's requests in the same step
      // (`forgetUser`), so it either waits for this and removes the slot, or
      // has run, and then the account is gone and no slot is taken.
      if (!(await this.accountExists(user.id))) throw new DownloadTokenError(ACCOUNT_GONE, 403);
      await this.requests.set(
        requestId,
        { id: requestId, userId: user.id, state: 'reserved', expiresAt: Date.now() + RESERVATION_TTL_MS, pending: [] },
        { ttlMs: RESERVATION_TTL_MS },
      );
    });
    // Once the request is issued, its record is what counts as open; until
    // then the reservation does, and it is given back here if nothing was.
    let issued = false;
    try {
      const issue = (items: DownloadArtifact[]): Promise<IssuedDownload> => {
        if (issued) return Promise.reject(new Error('A download request slot issues once.'));
        issued = true;
        return this.write(user, requestId, items);
      };
      const turn = new Set(held ?? []).add(user.id);
      return await this.locks.run(LOCKS.downloadBuild, [user.id], () => this.inTurn.run(turn, () => work(issue)));
    } finally {
      if (!issued) await this.requests.delete(requestId).catch(() => undefined);
    }
  }

  /**
   * Store every artifact of one request and answer a link per artifact, all
   * sharing the request's expiry, within a slot already held: the slot is the
   * capacity check. Nothing is issued unless every artifact is on disk: a
   * request whose bytes could not all be written leaves nothing.
   */
  private async write(user: { id: string }, requestId: string, items: DownloadArtifact[]): Promise<IssuedDownload> {
    if (items.length === 0) {
      await this.requests.delete(requestId).catch(() => undefined);
      throw new Error('A download request must carry at least one artifact.');
    }
    const dir = path.join(this.root, requestId);
    const minted: { key: string; token: string; record: ArtifactRecord }[] = [];
    try {
      await fs.mkdir(dir, { recursive: true });
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        const file = String(i);
        await fs.writeFile(path.join(dir, file), item.data);
        const token = this.tokenPrefix + randomBytes(32).toString('base64url');
        minted.push({
          key: hash(token),
          token,
          record: {
            requestId,
            file,
            contentType: item.contentType,
            filename: item.filename,
            bytes: item.data.byteLength,
          },
        });
      }
      // The TTL runs from the moment the links exist, not from when the build
      // started: a 500 MB build must not hand out links with minutes already gone.
      const expiresAt = Date.now() + this.ttlMs;
      for (const { key, record } of minted) await this.artifacts.set(key, record, { ttlMs: this.recordLifetimeMs });
      // The request's record last: until it says `issued`, no link answers
      // (a claim reads it), so a request is never half usable.
      //
      // Only OVER the slot this call reserved. A slot can be gone by now for
      // two reasons: the account was erased while the bytes were being built
      // (`forgetUser`), or the build outlasted its reservation
      // (`RESERVATION_TTL_MS`), after which the record reads as absent and
      // the sweep may already have dropped it with its directory. Writing the
      // record anyway would bring back a request that was removed, or issue
      // links to bytes the sweep took. Nothing is issued in either case; the
      // links and bytes written so far go in the `catch` below.
      let published = false;
      await this.requests.update(
        requestId,
        (current) => {
          published = false;
          if (!current) return current;
          published = true;
          return { id: requestId, userId: user.id, state: 'issued', expiresAt, pending: minted.map((m) => m.key) };
        },
        { ttlMs: this.recordLifetimeMs },
      );
      if (!published) {
        throw new DownloadTokenError('This download request was withdrawn before its files were ready. Ask again.', 409);
      }
      return {
        downloadUrls: minted.map((m) => this.downloadUrlFor(m.token)),
        expiresAt: new Date(expiresAt).toISOString(),
        expiresInSeconds: Math.round(this.ttlMs / 1000),
      };
    } catch (err) {
      // Nothing issued: the bytes, whatever links were recorded, and the slot
      // all go, since `withRequestSlot` treats an `issue` that was called as
      // one that filled its slot.
      for (const { key } of minted) await this.artifacts.delete(key).catch(() => undefined);
      await this.requests.delete(requestId).catch(() => undefined);
      await this.removeDir(requestId);
      throw err;
    }
  }

  /**
   * Take `token`'s link for ONE fetch and answer what to send. Spent the
   * moment it is claimed, before a byte goes out: a second fetch arriving
   * while the first is still sending, on this server-worker or another, is
   * refused, not served twice.
   *
   * `fetcherIds` are the users the fetch identified itself as, by every
   * credential it carried — usually none. The link works for anyone holding
   * it — an agent's `curl` carries no session — but a fetch that says it is
   * SOMEONE ELSE, by any of its credentials, is refused: that user holds a
   * link issued to another.
   */
  async claim(token: string, fetcherIds: readonly string[] = []): Promise<ClaimedDownload> {
    const key = hash(token);
    const record = await this.artifacts.get(key);
    if (!record || record.claimedAt !== undefined) throw refusal();
    const request = await this.requests.get(record.requestId);
    if (!request || request.state !== 'issued') throw refusal();
    // Refused, and nothing is removed here: another link of the same request
    // may be in the middle of being sent, and its bytes are in the same
    // place. What goes when is the sweep's to decide, link by link, in the
    // step that asks whether a link is being sent (`dropUnlessSending`).
    if (request.expiresAt <= Date.now()) throw refusal();
    if (fetcherIds.some((id) => id !== request.userId)) throw refusal();
    // Checked again and taken in one step: of two fetches arriving at once,
    // one has the link. The expiry is asked again here too, at the moment
    // the link is taken: this step can wait (for the key, for the database),
    // and a link whose time ran out during that wait must not be served on
    // the strength of the look above.
    let taken = false;
    await this.artifacts.update(key, (current) => {
      taken = false;
      if (!current || current.claimedAt !== undefined || request.expiresAt <= Date.now()) return current;
      taken = true;
      return { ...current, claimedAt: Date.now() };
    });
    if (!taken) throw refusal();
    return {
      absolutePath: path.join(this.root, record.requestId, record.file),
      contentType: record.contentType,
      filename: record.filename,
      bytes: record.bytes,
    };
  }

  /**
   * The fetch of `token` has ended — sent in full, failed, or the client went
   * away. The bytes go either way: a link answers once, so nothing will ever
   * read them again. Idempotent.
   */
  async finish(token: string): Promise<void> {
    await this.forget(hash(token));
  }

  /**
   * How many requests `userId` holds open: unexpired with a link unfetched, or
   * with a fetch still sending — and the slots of calls still under way.
   */
  async openRequestsOf(userId: string): Promise<number> {
    const now = Date.now();
    let open = 0;
    for (const [, request] of await this.requests.entries()) {
      if (request.userId !== userId) continue;
      if (request.expiresAt > now || (request.state === 'issued' && (await this.sending(request, now)))) open += 1;
    }
    return open;
  }

  /**
   * Delete everything `userId` has here: every request, its links and its
   * bytes. For account erasure: a request names the account, and each link
   * the file it serves. Idempotent.
   *
   * A request of theirs still being built loses its slot here, and `write`
   * issues nothing over a slot that is gone: it does not come back.
   */
  async forgetUser(userId: string, signal?: AbortSignal): Promise<void> {
    // In the user's step, the one a slot is taken in (`withRequestSlot`): a
    // call taking its slot is waited for and the slot removed with the rest,
    // and one that comes after finds the account gone and takes none.
    //
    // `signal` is the sweep's, when the sweep is the caller: asked after
    // every wait and before every delete, as in the rest of the sweep. An
    // erasure passes none and is not cut short.
    await this.locks.run(LOCKS.downloadSlots, [userId], async () => {
      if (signal?.aborted) return;
      const listed = await this.requests.entries();
      for (const [, request] of listed) {
        if (request.userId !== userId) continue;
        if (signal?.aborted) return;
        await this.dropRequest(request, signal);
      }
    });
  }

  /**
   * Delete every request whose links have expired, with its bytes — then any
   * directory in the root that no live request names and that has outlived
   * every link that could name it (a process killed between issue and fetch
   * can leave one no record mentions any more; by AGE, as the upload store
   * explains).
   *
   * `signal` aborts when the server-worker running the sweep stops or stops
   * being the one that runs it: the sweep then deletes nothing more.
   */
  async sweepNow(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    // First, what an erasure left behind: its last pass runs after the
    // account is gone, and a server-worker that died between the two never
    // made it. Every request names its account, so the sweep finishes what
    // that erasure began, on whichever worker runs it next.
    for (const userId of await this.accountsGone()) {
      if (signal?.aborted) return;
      // One account that cannot be finished now (its step is held, the store
      // is out of reach) is left for the next sweep; the rest of this one,
      // and the passes below, still run.
      await this.forgetUser(userId, signal).catch((err: unknown) =>
        log.warn('could not remove the downloads of an account that no longer exists; left for the next sweep:', { err }),
      );
    }
    if (signal?.aborted) return;
    const now = Date.now();
    for (const [, request] of await this.requests.entries()) {
      if (signal?.aborted) return;
      if (request.expiresAt > now) continue;
      // A reserved slot past its time was abandoned by a server-worker that
      // died while building: the slot goes, and what it wrote with it. An
      // issued request goes unless a fetch of one of its links is still
      // sending, which is asked of each link in the step that removes it.
      //
      // The signal is asked again after every wait, before every delete. A
      // request dropped half way (some links gone, its record or bytes still
      // there) is past its time all the same, and the next sweep finishes it.
      const outcome = await this.dropUnlessSending(request, now, signal);
      if (outcome === 'stopped') return;
    }
    if (signal?.aborted) return;
    let names: string[];
    try {
      names = await fs.readdir(this.root);
    } catch {
      return; // root not created yet — nothing to reclaim
    }
    // Read AFTER the listing, so a request reserved or issued while it was read is named.
    const live = new Set((await this.requests.entries()).map(([id]) => id));
    for (const name of names) {
      if (signal?.aborted) return;
      if (live.has(name)) continue;
      if (!(await this.outlivedEveryLink(name, now))) continue;
      if (signal?.aborted) return;
      await this.removeDir(name);
    }
  }

  /**
   * The accounts that hold a request here and no longer exist. An account
   * that cannot be asked about (the database is out of reach) is taken to
   * exist: nothing is removed on a question that was not answered.
   */
  private async accountsGone(): Promise<string[]> {
    const holders = new Set((await this.requests.entries()).map(([, request]) => request.userId));
    const gone: string[] = [];
    for (const userId of holders) {
      try {
        if (!(await this.accountExists(userId))) gone.push(userId);
      } catch (err) {
        log.warn('could not ask whether an account with a download still exists; left for the next sweep:', { err });
      }
    }
    return gone;
  }

  /** Whether a fetch of one of `request`'s links is still sending, within its grace. */
  private async sending(request: RequestRecord, now: number): Promise<boolean> {
    for (const key of request.pending) {
      const claimedAt = (await this.artifacts.get(key))?.claimedAt;
      if (claimedAt !== undefined && now - claimedAt < SEND_GRACE_MS) return true;
    }
    return false;
  }

  /** Drop one artifact's link and bytes; the request goes with its last one. */
  private async forget(key: string): Promise<void> {
    const record = await this.artifacts.take(key);
    if (!record) return;
    let emptied = false;
    await this.requests.update(record.requestId, (current) => {
      emptied = false;
      if (!current) return current;
      const pending = current.pending.filter((k) => k !== key);
      if (pending.length === 0) {
        emptied = true;
        return undefined;
      }
      return { ...current, pending };
    });
    if (emptied) {
      await this.removeDir(record.requestId);
      return;
    }
    try {
      await fs.rm(path.join(this.root, record.requestId, record.file), { force: true });
    } catch (err) {
      log.warn(`could not delete a fetched download of "${record.requestId}":`, { err });
    }
  }

  /**
   * Delete one request whatever state it is in: its record, its links, its
   * bytes. For an account's erasure.
   *
   * `listed` is the request as a listing showed it, which may be behind: a
   * slot listed as reserved can have been issued since, with links the
   * listing does not name. So the record is TAKEN first, in one step, and
   * the links removed are the ones the record held at that moment. A build
   * still under way then finds its slot gone and issues nothing (`write`).
   */
  private async dropRequest(listed: RequestRecord, signal?: AbortSignal): Promise<void> {
    const taken = (await this.requests.take(listed.id)) ?? listed;
    for (const key of new Set([...listed.pending, ...taken.pending])) {
      // What a stop leaves half done (links or bytes of a request whose
      // record is gone) is nobody's any more: the links run out with their
      // records' lifetime, the bytes go by age in a later sweep.
      if (signal?.aborted) return;
      await this.artifacts.delete(key);
    }
    if (signal?.aborted) return;
    await this.removeDir(listed.id);
  }

  /**
   * The sweep's removal of one expired request, unless a fetch of one of its
   * links is still sending or the request has been issued anew since it was
   * listed. Its own path, apart from an erasure's {@link dropRequest}: each
   * link is judged and removed in one step, then the record is removed if it
   * is still past its time, then the bytes.
   *
   * Whether a link is being sent is asked in the SAME step that removes it
   * (one `update` of its record), and a fetch takes a link in one step of
   * the same record (`claim`). So of a fetch and this sweep reaching a link
   * at once, either the fetch has it and the request and its bytes stay, or
   * the link is gone and the fetch is refused: a fetch never loses the bytes
   * it is in the middle of sending. Looked at first and removed afterwards,
   * a fetch could take the link in between.
   */
  private async dropUnlessSending(
    request: RequestRecord,
    now: number,
    signal?: AbortSignal,
  ): Promise<'dropped' | 'kept' | 'stopped'> {
    for (const key of request.pending) {
      if (signal?.aborted) return 'stopped';
      let sending = false;
      await this.artifacts.update(key, (current) => {
        sending = false;
        if (!current) return current;
        if (current.claimedAt !== undefined && now - current.claimedAt < SEND_GRACE_MS) {
          sending = true;
          return current;
        }
        return undefined;
      });
      if (sending) return 'kept';
    }
    if (signal?.aborted) return 'stopped';
    // The record goes only if it is still past its time. `request` is what
    // a listing showed, and a slot listed as reserved and lapsed may have
    // been issued since, with links good for their whole life: that request
    // is the caller's, and stays.
    let renewed = false;
    await this.requests.update(request.id, (current) => {
      renewed = false;
      if (!current) return current;
      if (current.expiresAt > now) {
        renewed = true;
        return current;
      }
      return undefined;
    });
    if (renewed) return 'kept';
    if (signal?.aborted) return 'stopped';
    await this.removeDir(request.id);
    return 'dropped';
  }

  private async outlivedEveryLink(name: string, now: number): Promise<boolean> {
    try {
      const { mtimeMs } = await fs.stat(path.join(this.root, name));
      // Older than any link could be, and than any build is given: a
      // directory still being written under a reserved slot is named by that
      // slot's record, and one whose record has lapsed is this old.
      return now - mtimeMs > Math.max(this.ttlMs + SEND_GRACE_MS, RESERVATION_TTL_MS);
    } catch {
      return false;
    }
  }

  /** Best-effort delete of one request's directory. Never throws. */
  private async removeDir(id: string): Promise<void> {
    try {
      await fs.rm(path.join(this.root, id), { recursive: true, force: true });
    } catch (err) {
      log.warn(`could not delete the stored download "${id}":`, { err });
    }
  }
}

function refusal(): DownloadTokenError {
  return new DownloadTokenError(DOWNLOAD_TOKEN_REFUSAL, 404);
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

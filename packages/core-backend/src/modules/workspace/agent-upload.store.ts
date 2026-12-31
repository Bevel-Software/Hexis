import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { logger } from '../../shared/logging.js';
import type { IKeyedLock, ISharedState, ISharedStore, JobDeclaration, StoreDeclaration } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import { WorkspaceMutex } from '../kb-fs/index.js';
import { UPLOAD_PART_BYTES, partBytesOf, partCountOf, type FilePlace, type FileStorage } from '../file-storage/index.js';
import { accountsGone } from './gone-accounts.js';

const log = logger('agent-uploads');

/**
 * How long an issued token stays usable: 12 hours, which covers 7 GB sent at
 * 1.5 Mbit/s. An upload not applied by then is removed, and its unfinished
 * upload in the bucket dropped.
 */
export const UPLOAD_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * How long a part's link to the bucket is signed for: 1 hour, or what is left
 * of the token. A client reads its links a page at a time as it sends, and one
 * that ran out is read again with the token.
 */
export const PART_LINK_TTL_MS = 60 * 60 * 1000;

/** How often the store looks for tokens that have expired. */
const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * How long past its expiry a CLAIMED record is pinned against the sweep.
 *
 * An apply holds its claim while it resolves the branch (which may clone),
 * finishes the upload, judges the path and commits: work that can outlast a
 * token whose time was nearly up when the apply started. Removing the parts
 * mid-apply would make it fail with no refusal naming the reason, so a claim
 * keeps them. The grace is what stops that from being forever: an apply that
 * neither consumed nor released within it has died with its process.
 */
const CLAIM_GRACE_MS = 10 * 60 * 1000; // 10 minutes

/** How much longer than its last possible use a record may stay stored before the store itself drops it. */
const RECORD_MARGIN_MS = 5 * 60 * 1000;

/** The most part addresses one page of the upload address answers. */
export const PART_PAGE_MAX = 1000;

/**
 * THE one refusal for every way a token can fail to be usable: it was never
 * issued, it has already been applied, it has expired, or it belongs to
 * somebody else. One sentence for all four, deliberately: an answer that
 * distinguished "no such token" from "not yours" would let anyone holding a
 * guess learn which guesses exist, and the token is the whole credential the
 * upload address has.
 */
export const UPLOAD_TOKEN_REFUSAL =
  'That upload token cannot be used: it is unknown, already applied, expired, or was issued to someone else. ' +
  'Call `request_file_upload` for a new one.';

/** What a request is told when its account was erased while it was being served. */
export const ACCOUNT_GONE = 'This account no longer exists.';

/**
 * How many tokens one user may hold open at once. A token is permission to
 * put up to the deployment's largest file on its disk or in its bucket for
 * the token's life; ten is far more than a client's own use needs, and a
 * token is given back the moment it is applied or expires.
 */
export const MAX_OPEN_UPLOADS_PER_USER = 10;

/** A refusal with the HTTP status the upload address and the apply tool both answer. */
export class UploadTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UploadTokenError';
  }
}

/**
 * What one upload is for, decided by `request_file_upload` before any address
 * is given: the path it lands at, how, its size, and where it is kept.
 */
export interface UploadPlan {
  readonly branch: string;
  /** The workspace path the file lands at. A `.zip` lands as its entries, in the folder that holds this path. */
  readonly path: string;
  readonly mode: 'create' | 'overwrite' | 'update';
  readonly size: number;
  /** Whether the file is a `.zip` that lands as its entries, in the folder that holds `path`. */
  readonly unzip: boolean;
  /** `path` as the caller named it, for the answers: a space's path where the caller named one. */
  readonly said: string;
  readonly place: FilePlace;
  /** What the answer tells the caller of a file that lands in another way than asked. */
  readonly note?: string;
  /** For a file kept in the bucket: the space it is a file of, and the bucket's upload of it. */
  readonly bucket?: { readonly spaceId: string; readonly key: string; readonly uploadId: string };
}

/** What `request_file_upload` answers. Small whatever the file's size: no part's address is in it. */
export interface IssuedUpload {
  /** What `apply_file_upload` takes, and what the upload address and the space's part addresses are known by. */
  token: string;
  /** Where the file will be kept: `bucket` (the file storage) or `space` (the space itself). */
  place: FilePlace;
  /** How many bytes each part is; the last one is what is left. */
  partBytes: number;
  /** How many parts the file is sent in. */
  parts: number;
  /** The address the parts' own addresses are read from, a page at a time (`?from=<n>&count=<m>`). */
  uploadUrl: string;
  /** ISO-8601 instant after which the token is gone, and the upload removed. */
  expiresAt: string;
  /** Seconds from now until `expiresAt`. */
  expiresInSeconds: number;
  note?: string;
}

/** One part's address, as a page of the upload address lists it. */
export interface PartAddress {
  part: number;
  bytes: number;
  /** Send the part's bytes here with `PUT`, as the request's whole body. */
  url: string;
}

/** An upload an apply holds: its plan, and for one kept in the space, where its joined bytes are. */
export interface ClaimedUpload {
  readonly plan: UploadPlan;
  /** For the space: the file the parts were joined into, OUTSIDE every workspace. */
  readonly absolutePath?: string;
}

interface UploadRecord {
  /** The folder of its parts under the store's root. Never derived from anything the sender named. */
  id: string;
  userId: string;
  expiresAt: number;
  plan: UploadPlan;
  /** Held by an apply that is running: a second apply finds the token in use. */
  claimed: boolean;
  /** When the apply holding this record claimed it (see {@link CLAIM_GRACE_MS}). */
  claimedAt?: number;
}

/** The record of each upload token, keyed by the token's SHA-256. */
const UPLOAD_RECORDS: StoreDeclaration<UploadRecord> = { name: 'agent-upload-records-v2' };

export interface AgentUploadStoreOptions {
  /**
   * The deployment's shared state, where the record of each token is kept:
   * a token is issued by one request, its parts sent by others and applied
   * by another, each possibly on a different server-worker.
   */
  shared: ISharedState;
  /** The deployment's lock, under which one user's open tokens are counted and the next one minted. */
  locks: IKeyedLock;
  /** Directory the parts of an upload kept in the space are written to. A sibling of `workspacesRoot`, never inside one. */
  root: string;
  /** Absolute base URL of this deployment's API, e.g. `https://core.example.com`. */
  publicBaseUrl: string;
  /** The deployment's file storage as it is set now, for an upload kept in the bucket; null without one. */
  storage?: () => FileStorage | null;
  /** Token prefix, so a leaked credential can be recognised by shape. */
  tokenPrefix?: string;
  /** How long a token lasts. A test shortens it; the deployment's is {@link UPLOAD_TOKEN_TTL_MS}. */
  ttlMs?: number;
  /** How many tokens one user may hold open at once. Defaults to {@link MAX_OPEN_UPLOADS_PER_USER}. */
  maxOpenPerUser?: number;
  /**
   * Whether `userId` is still an account, asked as a token is minted, in the
   * same step: a request admitted just before its account was erased must
   * not leave a record after the erasure removed that account's.
   */
  accountExists: (userId: string) => Promise<boolean>;
  /**
   * How the staging root is listed. Test seam, defaults to `fs.readdir`: a
   * test holds a sweep open between its listing and its live-id set.
   */
  listRoot?: (root: string) => Promise<string[]>;
}

/**
 * The upload tokens files land with, for every client: the app, an HTML
 * page and an agent take the same three steps.
 *
 *  1. `request_file_upload` checks the write and decides where the file is
 *     kept, then `issue`s a token whose record holds that plan.
 *  2. The client reads its parts' addresses from the upload address
 *     (`partsPage`) and sends each part with `PUT`: to the bucket itself
 *     for a file kept there (the bytes never pass through Hexis), or to
 *     Hexis (`receivePart`) for one kept in the space.
 *  3. `apply_file_upload` `claim`s the token and lands the file.
 *
 * The token is unguessable (32 random bytes), never stored in the clear
 * (records are keyed by its SHA-256), bound to the user it was issued to and
 * spent by the apply that lands it. Parts sent to Hexis land in `root`, a
 * directory beside the workspaces root that no file tool can reach. An
 * upload nobody applies is removed when its token expires (`sweepNow`), its
 * bucket upload with it.
 */
export class AgentUploadStore {
  private readonly records: ISharedStore<UploadRecord>;
  private readonly root: string;
  private readonly publicBaseUrl: string;
  private readonly tokenPrefix: string;
  private readonly ttlMs: number;
  private readonly listRoot: (root: string) => Promise<string[]>;
  private readonly storage: () => FileStorage | null;
  private readonly maxOpenPerUser: number;
  private readonly accountExists: (userId: string) => Promise<boolean>;

  /** One user's count-and-mint at a time, across server-workers. Key: the user. */
  private readonly slots: WorkspaceMutex;

  constructor(options: AgentUploadStoreOptions) {
    this.records = options.shared.store(UPLOAD_RECORDS);
    this.slots = new WorkspaceMutex(LOCKS.uploadSlots, options.locks);
    this.root = options.root;
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, '');
    this.tokenPrefix = options.tokenPrefix ?? '';
    this.ttlMs = options.ttlMs ?? UPLOAD_TOKEN_TTL_MS;
    this.listRoot = options.listRoot ?? ((root) => fs.readdir(root));
    this.storage = options.storage ?? (() => null);
    this.maxOpenPerUser = options.maxOpenPerUser ?? MAX_OPEN_UPLOADS_PER_USER;
    this.accountExists = options.accountExists;
  }

  /** How long a record may stay stored at the very most: past every state it can be in. */
  private get recordLifetimeMs(): number {
    return this.ttlMs + CLAIM_GRACE_MS + RECORD_MARGIN_MS;
  }

  /** The sweep, once across the deployment: several workers sweeping one folder would each delete what the others were about to. */
  jobs(): JobDeclaration[] {
    return [{ name: 'agent-upload-sweep', runs: 'once', everyMs: SWEEP_INTERVAL_MS, run: (signal) => this.sweepNow(signal) }];
  }

  /** The upload address of a token. The one spelling of it. */
  uploadUrlFor(token: string): string {
    return `${this.publicBaseUrl}/api/agent/uploads/${encodeURIComponent(token)}`;
  }

  /**
   * Mint a token for `user` that carries `plan`, and answer the terms. For a
   * file kept in the bucket, `open` opens the bucket's upload first, inside
   * the user's step, so a refusal at the limit opens none.
   */
  async issue(user: { id: string }, plan: UploadPlan, open?: () => Promise<UploadPlan['bucket']>): Promise<IssuedUpload> {
    const token = this.tokenPrefix + randomBytes(32).toString('base64url');
    const expiresAt = await this.slots.run(user.id, async () => {
      const now = Date.now();
      let held = 0;
      for (const [, record] of await this.records.entries()) {
        if (record.userId === user.id && (record.expiresAt > now || this.pinned(record, now))) held += 1;
      }
      if (held >= this.maxOpenPerUser) {
        throw new UploadTokenError(
          `You already hold ${held} upload tokens, the most one user may have open at once. Apply one of them with ` +
            '`apply_file_upload`, or wait for one to expire, then ask again.',
          429,
        );
      }
      // Asked inside the user's step, right before the record is made: an erasure removes this
      // user's records in the same step (`forgetUser`), so it either waits for this or has run.
      if (!(await this.accountExists(user.id))) throw new UploadTokenError(ACCOUNT_GONE, 403);
      const bucket = open ? await open() : undefined;
      const until = Date.now() + this.ttlMs;
      try {
        await this.records.set(
          hash(token),
          {
            id: `upload-${Date.now()}-${randomBytes(8).toString('hex')}`,
            userId: user.id,
            expiresAt: until,
            plan: bucket ? { ...plan, bucket } : plan,
            claimed: false,
          },
          { ttlMs: this.recordLifetimeMs },
        );
      } catch (err) {
        if (bucket) await this.abandon({ ...plan, bucket });
        throw err;
      }
      return until;
    });
    return {
      token,
      place: plan.place,
      partBytes: UPLOAD_PART_BYTES,
      parts: partCountOf(plan.size),
      uploadUrl: this.uploadUrlFor(token),
      expiresAt: new Date(expiresAt).toISOString(),
      expiresInSeconds: Math.round(this.ttlMs / 1000),
      ...(plan.note === undefined ? {} : { note: plan.note }),
    };
  }

  /**
   * The addresses of parts `from` to `from + count - 1` of the token's
   * upload. For the bucket, links the bucket answers, each bound to its part's
   * number and length and signed for {@link PART_LINK_TTL_MS}, never past the
   * token's own end. For the space, this server's part address. `next`:
   * where the next page starts, absent after the last part.
   */
  async partsPage(token: string, from: number, count: number): Promise<{ parts: PartAddress[]; next?: number }> {
    const record = await this.open(token);
    const { plan } = record;
    const total = partCountOf(plan.size);
    if (!Number.isInteger(from) || from < 1 || from > total) {
      throw new UploadTokenError(`\`from\` is a part number from 1 to ${total}.`, 400);
    }
    if (!Number.isInteger(count) || count < 1) throw new UploadTokenError('`count` is a whole number from 1.', 400);
    const last = Math.min(total, from + Math.min(PART_PAGE_MAX, count) - 1);
    const storage = plan.bucket ? this.storage() : null;
    if (plan.bucket && !storage) throw new UploadTokenError('This deployment no longer has an object storage set up. Ask for a new upload.', 503);
    const parts: PartAddress[] = [];
    for (let part = from; part <= last; part++) {
      const bytes = partBytesOf(plan.size, part);
      const url = plan.bucket
        ? await storage!.partLink(plan.bucket.key, plan.bucket.uploadId, plan.size, part, linkSeconds(record))
        : `${this.uploadUrlFor(token)}/parts/${part}`;
      parts.push({ part, bytes, url });
    }
    return { parts, ...(last < total ? { next: last + 1 } : {}) };
  }

  /**
   * Store the bytes of part `part` of an upload kept in the space. The part
   * must be exactly the length its place says. Sent again, it replaces the
   * one before; parts may come in any order and several at once. WRITTEN AS
   * THEY ARRIVE, never gathered first.
   */
  async receivePart(token: string, part: number, body: AsyncIterable<Buffer | string>): Promise<{ part: number; bytes: number }> {
    const record = await this.open(token);
    const { plan } = record;
    if (plan.bucket) throw new UploadTokenError('This upload is kept in the object storage: send each part to the address its page names.', 409);
    const total = partCountOf(plan.size);
    if (!Number.isInteger(part) || part < 1 || part > total) throw new UploadTokenError(`This upload has parts 1 to ${total}.`, 400);
    const expected = partBytesOf(plan.size, part);
    const folder = path.join(this.root, record.id);
    await fs.mkdir(folder, { recursive: true });
    // Beside the part, then put in its place: a part sent twice at once leaves one whole part.
    const arriving = path.join(folder, `${part}.${randomBytes(6).toString('hex')}`);
    let bytes = 0;
    try {
      const file = await fs.open(arriving, 'w');
      try {
        for await (const chunk of body) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          bytes += buf.byteLength;
          if (bytes > expected) throw new UploadTokenError(`Part ${part} is ${expected} bytes, and more arrived.`, 413);
          for (let written = 0; written < buf.byteLength; ) {
            written += (await file.write(buf, written, buf.byteLength - written)).bytesWritten;
          }
        }
      } finally {
        await file.close();
      }
      if (bytes !== expected) throw new UploadTokenError(`Part ${part} is ${expected} bytes, and ${bytes} arrived. Send it again.`, 400);
      await fs.rename(arriving, path.join(folder, String(part)));
    } catch (err) {
      await fs.rm(arriving, { force: true }).catch(() => undefined);
      throw err;
    }
    return { part, bytes };
  }

  /**
   * Hold `token` for an apply by `userId`. For an upload kept in the space,
   * its parts are joined into one file first; a part missing is refused
   * (`incomplete`), and the token stays usable to send it. A CLAIM, not a
   * consume: an apply refused whole leaves the token to the caller; the
   * caller {@link consume}s it once an answer exists, or {@link release}s it.
   */
  async claim(token: string, userId: string): Promise<ClaimedUpload> {
    let claimed: UploadRecord | undefined;
    await this.records.update(hash(token), (current) => {
      claimed = undefined;
      if (!current || current.expiresAt <= Date.now() || current.userId !== userId || current.claimed) return current;
      claimed = { ...current, claimed: true, claimedAt: Date.now() };
      return claimed;
    });
    const held = claimed as UploadRecord | undefined;
    if (!held) {
      await this.find(token);
      throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    }
    if (held.plan.bucket) return { plan: held.plan };
    try {
      return { plan: held.plan, absolutePath: await this.joined(held) };
    } catch (err) {
      await this.release(token);
      throw err;
    }
  }

  /** The parts of an upload kept in the space, joined into one file beside them, in order. */
  private async joined(record: UploadRecord): Promise<string> {
    const folder = path.join(this.root, record.id);
    const total = partCountOf(record.plan.size);
    const missing: number[] = [];
    for (let part = 1; part <= total; part++) {
      const size = await fs.stat(path.join(folder, String(part))).then((s) => s.size, () => -1);
      if (size !== partBytesOf(record.plan.size, part)) missing.push(part);
    }
    if (missing.length > 0) {
      throw new UploadTokenError(
        `The upload is incomplete: part(s) ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''} of ${total} have not arrived whole. ` +
          'Send them, then apply again.',
        400,
      );
    }
    const file = path.join(folder, 'file');
    const out = createWriteStream(file);
    await pipeline(
      (async function* () {
        for (let part = 1; part <= total; part++) yield* createReadStream(path.join(folder, String(part)));
      })(),
      out,
    );
    return file;
  }

  /** Give a claimed token back, unused: the apply refused without landing anything. */
  async release(token: string): Promise<void> {
    await this.records.update(hash(token), (current) => {
      if (!current) return current;
      const released: UploadRecord = { ...current, claimed: false };
      delete released.claimedAt;
      return released;
    });
  }

  /**
   * Give `token` up unapplied: spend it, and remove what was sent with it now
   * rather than when it expires. For a caller that will not retry: the app
   * answering a page's `uploadFile`, which drops the token when the upload is
   * refused. Refused while an apply holds the token.
   */
  async discard(token: string): Promise<void> {
    await this.find(token);
    let spent: UploadRecord | undefined;
    await this.records.update(hash(token), (current) => {
      spent = undefined;
      if (!current || current.claimed) return current;
      spent = current;
      return undefined;
    });
    const gone = spent as UploadRecord | undefined;
    if (!gone) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    await this.removeAll(gone);
  }

  /** Spend the token and remove its parts. What the bucket holds is the apply's: it finished or dropped it. Idempotent. */
  async consume(token: string): Promise<void> {
    const record = await this.records.take(hash(token));
    if (record) await this.remove(record.id);
  }

  /** Delete everything `userId` has here, the bucket's unfinished uploads too. For account erasure. Idempotent. */
  async forgetUser(userId: string, signal?: AbortSignal): Promise<void> {
    await this.slots.run(userId, async () => {
      if (signal?.aborted) return;
      for (const [key, record] of await this.records.entries()) {
        if (record.userId !== userId) continue;
        if (signal?.aborted) return;
        // Taken, not deleted by what was listed: of this and a sweep or an apply reaching the record at once, one removes it.
        const taken = await this.records.take(key);
        if (signal?.aborted) return;
        if (taken) await this.removeAll(taken);
      }
    });
  }

  /**
   * Delete every record whose token has expired, with its parts and its
   * unfinished upload in the bucket; then delete any folder in the root that
   * no live record names and that has outlived every token that could name
   * it. A record an apply has CLAIMED is kept past its expiry, for the
   * grace of a claim. `signal` aborts when the worker running the sweep
   * stops being the one that runs it: the sweep then deletes nothing more.
   */
  async sweepNow(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    for (const userId of await this.accountsGone()) {
      if (signal?.aborted) return;
      await this.forgetUser(userId, signal).catch((err: unknown) =>
        log.warn('could not remove the uploads of an account that no longer exists; left for the next sweep:', { err }),
      );
    }
    if (signal?.aborted) return;
    const now = Date.now();
    for (const [key] of await this.records.entries()) {
      if (signal?.aborted) return;
      let swept: UploadRecord | undefined;
      await this.records.update(key, (current) => {
        swept = undefined;
        if (!current || current.expiresAt > now || this.pinned(current, now)) return current;
        swept = current;
        return undefined;
      });
      const gone = swept as UploadRecord | undefined;
      if (signal?.aborted) return;
      if (gone) await this.removeAll(gone);
    }
    if (signal?.aborted) return;
    let names: string[];
    try {
      names = await this.listRoot(this.root);
    } catch {
      return; // root not created yet, or unreadable: nothing to reclaim
    }
    // Read AFTER the directory, never before: a token issued and sent to between the two is then in the set.
    const live = new Set((await this.records.entries()).map(([, record]) => record.id));
    for (const name of names) {
      if (signal?.aborted) return;
      if (live.has(name)) continue;
      if (!(await this.outlivedEveryToken(name, now))) continue;
      if (signal?.aborted) return;
      await this.remove(name);
    }
  }

  /** The accounts that hold a record here and no longer exist (see `gone-accounts.ts`). */
  private async accountsGone(): Promise<string[]> {
    const holders = (await this.records.entries()).map(([, record]) => record.userId);
    return accountsGone(holders, this.accountExists, 'an upload', log);
  }

  /** Whether the folder `name` is older than any token that could still be naming it. One that cannot be examined is left. */
  private async outlivedEveryToken(name: string, now: number): Promise<boolean> {
    try {
      const { mtimeMs } = await fs.stat(path.join(this.root, name));
      return now - mtimeMs > this.ttlMs + CLAIM_GRACE_MS;
    } catch {
      return false;
    }
  }

  /** Whether an expired record is held open by an apply still running, within the grace of a claim. */
  private pinned(record: UploadRecord, now: number): boolean {
    return record.claimed && now - (record.claimedAt ?? now) < CLAIM_GRACE_MS;
  }

  /** The record of a token parts may be read or sent for: live, and held by no apply. Else the one refusal. */
  private async open(token: string): Promise<UploadRecord> {
    const record = await this.find(token);
    if (record.claimed) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    return record;
  }

  /** The live record for `token`, or the one refusal. Expiry is judged here, and an expired record removed. */
  private async find(token: string): Promise<UploadRecord> {
    const key = hash(token);
    const record = await this.records.get(key);
    if (!record) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    const now = Date.now();
    if (record.expiresAt <= now) {
      let dropped: UploadRecord | undefined;
      await this.records.update(key, (current) => {
        dropped = undefined;
        if (!current || current.expiresAt > now || this.pinned(current, now)) return current;
        dropped = current;
        return undefined;
      });
      const gone = dropped as UploadRecord | undefined;
      if (gone) void this.removeAll(gone);
      throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    }
    return record;
  }

  /** Remove what a record holds: its parts here, and its unfinished upload in the bucket. Never throws. */
  private async removeAll(record: UploadRecord): Promise<void> {
    await this.remove(record.id);
    await this.abandon(record.plan);
  }

  /** Drop the bucket's unfinished upload of `plan`, if it has one. Never throws: the bucket's own rule removes it after a day. */
  private async abandon(plan: UploadPlan): Promise<void> {
    if (!plan.bucket) return;
    try {
      await this.storage()?.abortUpload(plan.bucket.key, plan.bucket.uploadId);
    } catch (err) {
      log.warn('could not drop an unfinished upload in the object storage; its rule removes it after a day:', { err });
    }
  }

  /** Best-effort delete of one upload's folder. Never throws. */
  private async remove(id: string): Promise<void> {
    try {
      await fs.rm(path.join(this.root, id), { recursive: true, force: true });
    } catch (err) {
      log.warn(`could not delete the stored upload "${id}":`, { err });
    }
  }
}

/**
 * How long a part's link is signed for if it is signed now. A token in its
 * last second is refused as an expired one is: a link lasts whole seconds,
 * so the shortest one would outlast it.
 */
function linkSeconds(record: UploadRecord): number {
  const seconds = Math.floor(Math.min(PART_LINK_TTL_MS, record.expiresAt - Date.now()) / 1000);
  if (seconds < 1) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
  return seconds;
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Refuse a boot whose upload root is not OUTSIDE every workspace.
 *
 * The whole safety of this route rests on where the bytes land: they are a
 * buffer somebody sent, judged by nothing until `apply_file_upload` judges each
 * path against a branch. A root configured inside `workspacesRoot` would put
 * that unjudged buffer where the file tools read — `read_file`, `grep`, the
 * download route — bypassing the access and platform-file rules the apply
 * exists to apply. The invariant is documented on `AGENT_UPLOADS_ROOT`; this is
 * it checked, at boot, naming the variable, rather than trusted.
 *
 * Both directions and both spellings: equal paths, either containing the
 * other, and the real paths, so a root that is a LINK into the workspaces tree
 * is refused too.
 *
 * `what` names the root being checked, for a boot failure that sends the
 * operator to the right setting: the upload root by default; the download
 * root (derived from it) says so itself.
 */
export async function assertUploadsRootOutsideWorkspaces(
  uploadsRoot: string,
  workspacesRoot: string,
  what: StagingRootDescription = UPLOADS_ROOT_DESCRIPTION,
): Promise<void> {
  for (const [uploads, workspaces] of [
    [path.resolve(uploadsRoot), path.resolve(workspacesRoot)],
    [await realBase(uploadsRoot), await realBase(workspacesRoot)],
  ]) {
    if (uploads === workspaces || contains(workspaces, uploads) || contains(uploads, workspaces)) {
      throw new Error(`${what.name} ("${uploadsRoot}") must be outside WORKSPACES_ROOT ("${workspacesRoot}"): ${what.why}`);
    }
  }
}

/** A staging root {@link assertUploadsRootOutsideWorkspaces} checks: what it is called, and why and how to fix it. */
export interface StagingRootDescription {
  name: string;
  why: string;
}

const UPLOADS_ROOT_DESCRIPTION: StagingRootDescription = {
  name: 'AGENT_UPLOADS_ROOT',
  why:
    'uploaded bytes are staged there before any access or platform-file rule has judged them, so a root inside a ' +
    'workspace would let the file tools read them. Point it at a sibling directory.',
};

/** Whether `child` is inside `parent`. Paths already resolved. */
function contains(parent: string, child: string): boolean {
  return child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/**
 * `dir` with every link on it resolved — as far as it exists. Neither root is
 * required to exist yet (the store makes its own on the first upload), so the
 * deepest existing ancestor is resolved and the missing rest joined back on:
 * a link anywhere along the part that DOES exist is what could redirect the
 * one into the other.
 */
async function realBase(dir: string): Promise<string> {
  let existing = path.resolve(dir);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(existing), ...rest);
    } catch {
      const up = path.dirname(existing);
      if (up === existing) return path.join(existing, ...rest);
      rest.unshift(path.basename(existing));
      existing = up;
    }
  }
}

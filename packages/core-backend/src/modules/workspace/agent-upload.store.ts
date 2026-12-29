import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { logger } from '../../shared/logging.js';
import type { IKeyedLock, ISharedState, ISharedStore, JobDeclaration, StoreDeclaration } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import { WorkspaceMutex } from '../kb-fs/index.js';
import { MAX_UPLOAD_BYTES, ZIP_UPLOAD_MAX_BYTES } from './upload-limits.js';
import { accountsGone } from './gone-accounts.js';

const log = logger('agent-uploads');

/** How long an issued token, and the bytes sent against it, stay usable. */
export const UPLOAD_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

/** How often the store looks for tokens that have expired. */
const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * How long past its expiry a CLAIMED record is pinned against the sweep.
 *
 * An apply holds its claim while it resolves the branch (which may clone),
 * reads the bytes, judges every path and commits — work that can outlast a
 * token whose TTL was nearly up when the apply started. Deleting the source
 * mid-apply would make the commit land short with no refusal naming the
 * reason, so a claim keeps its bytes alive. The grace is what stops that from
 * being forever: an apply that neither consumed nor released within it has
 * died with its process, and the bytes are reclaimed.
 */
const CLAIM_GRACE_MS = 10 * 60 * 1000; // 10 minutes

/** How much longer than its last possible use a record may stay stored before the store itself drops it. */
const RECORD_MARGIN_MS = 5 * 60 * 1000;

/**
 * How long a file may still be applied from the moment its last byte
 * arrived, whatever the token's own expiry says: a third of the token's
 * life, so five minutes of its fifteen.
 *
 * A file of several gigabytes takes longer to arrive than a token lives. A
 * token that was open when its upload began is therefore good for this long
 * after the upload ended: answering "received" for bytes nobody may apply
 * would be a success the sender can do nothing with, and refusing them
 * would have it send the same gigabytes again against a token that expires
 * the same way. A file that arrived with more of the token's life left than
 * this keeps the expiry it was issued with.
 */
const applyWindowOf = (ttlMs: number): number => Math.round(ttlMs / 3);
export const APPLY_WINDOW_AFTER_ARRIVAL_MS = applyWindowOf(UPLOAD_TOKEN_TTL_MS);

/**
 * How often work that holds a record says it is still at it: an upload
 * whose bytes are arriving (so the record outlives the lifetime it was
 * stored with) and an apply reading them (so its claim does not look
 * abandoned, see {@link CLAIM_GRACE_MS}).
 */
const STILL_AT_WORK_EVERY_MS = 60 * 1000;

/**
 * THE one refusal for every way a token can fail to be usable: it was never
 * issued, it has already been applied, it has expired, or it belongs to
 * somebody else. One sentence for all four, deliberately — an answer that
 * distinguished "no such token" from "not yours" would let anyone holding a
 * guess learn which guesses exist, and the token is the whole credential this
 * route has.
 */
export const UPLOAD_TOKEN_REFUSAL =
  'That upload token cannot be used: it is unknown, already applied, expired, or was issued to someone else. ' +
  'Call `request_file_upload` for a new one.';

/** What a request is told when its account was erased while it was being served. */
export const ACCOUNT_GONE = 'This account no longer exists.';

/**
 * How many tokens one user may hold open at once.
 *
 * A token is permission to put the deployment's whole upload limit on its
 * disk for a TTL, and to hold a connection open while it arrives. Without a
 * bound, one caller asks for a hundred and sends against all of them
 * together. Ten is far more than the route's own use needs — one token carries
 * a zip of any number of files — and a token is given back the moment it is
 * applied or expires.
 */
export const MAX_OPEN_UPLOADS_PER_USER = 10;

/** The refusal an over-limit upload gets, naming the limit that applied. */
export function overLimit(bytes: number, maxBytes: number): string {
  return (
    `That upload is ${bytes} bytes, over this deployment's ${maxBytes} byte upload limit. ` +
    'Send a smaller file, or split it across several uploads.'
  );
}

/** The refusal a `.zip` over the archive limit gets: a file of its own may be larger than an archive. */
export function zipOverLimit(bytes: number, maxBytes: number): string {
  return (
    `That archive is ${bytes} bytes, over the ${maxBytes} bytes a .zip may be here: an archive is opened whole to read its entries. ` +
    'Send its large files on their own, one upload each, or split it into smaller archives.'
  );
}

const isZipName = (filename: string): boolean => filename.toLowerCase().endsWith('.zip');

/** What an upload with no body is told. */
const EMPTY_UPLOAD =
  'That upload carried no bytes. Send the file as the request body — e.g. ' +
  '`curl -X POST --data-binary @<file> "<uploadUrl>?filename=<name>"`.';

/** A refusal with the HTTP status the upload route and the apply tool both answer. */
export class UploadTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UploadTokenError';
  }
}

/** What `request_file_upload` answers: where to send the bytes, and the terms. */
export interface IssuedUpload {
  /** The absolute URL the bytes are POSTed to. Carries the token in its path. */
  uploadUrl: string;
  /**
   * The token itself — what `apply_file_upload` takes, and the credential the
   * upload route is authenticated by.
   *
   * Named separately from `uploadUrl` for two reasons: the apply needs it on
   * its own, and the route takes it either way round. The bytes can go to
   * `uploadUrl`, which carries the token in its last path segment, or to that
   * address WITHOUT that segment with the token in the `x-upload-token`
   * header — the spelling for a caller that would rather its credential not
   * land in an access log or a shell history on the way.
   */
  token: string;
  /** ISO-8601 instant after which the token and any bytes sent with it are gone. */
  expiresAt: string;
  /** Seconds from now until `expiresAt`, so a caller need not parse the date. */
  expiresInSeconds: number;
  /** The largest upload this deployment accepts, in bytes. */
  maxBytes: number;
}

/** What the upload route answers, and what `apply_file_upload` reads back. */
export interface ReceivedUpload {
  /** The name the sender gave the file. For a single file, the name it lands under. */
  filename: string;
  bytes: number;
  /** `zip` when the name ends in `.zip` and the bytes parse as an archive. */
  kind: 'file' | 'zip';
  /** Present for a zip: how many members the archive holds. */
  entries?: number;
}

/** A received upload, with the bytes on disk, as `apply_file_upload` claims it. */
export interface ClaimedUpload extends ReceivedUpload {
  /** Absolute path of the stored bytes — OUTSIDE every workspace. */
  absolutePath: string;
}

interface UploadRecord {
  /** The file name under the store's root. Never derived from the sender's name. */
  id: string;
  userId: string;
  expiresAt: number;
  received?: ReceivedUpload;
  /**
   * Taken by an upload that is still writing its bytes. Set BEFORE the first
   * `await` in {@link AgentUploadStore.receive}, so two uploads arriving at
   * once cannot both pass the one-file-per-token check and then race each
   * other's bytes onto the same path. Cleared only when a receive fails.
   */
  attaching: boolean;
  /** Held by an apply that is running: a second apply finds the token in use. */
  claimed: boolean;
  /**
   * When the apply holding this record claimed it. An expired record that is
   * CLAIMED is pinned rather than swept — the apply is reading those bytes —
   * until the claim itself looks abandoned (see {@link CLAIM_GRACE_MS}).
   */
  claimedAt?: number;
}

/** The record of each upload token, keyed by the token's SHA-256. */
const UPLOAD_RECORDS: StoreDeclaration<UploadRecord> = { name: 'agent-upload-records' };

export interface AgentUploadStoreOptions {
  /**
   * The deployment's shared state (`contracts/state`), where the record of
   * each token is kept. Required: a token is issued by one request, sent to
   * by a second and applied by a third, and each may land on a different
   * server-worker.
   */
  shared: ISharedState;
  /**
   * The deployment's lock, under which one user's open tokens are counted and
   * the next one minted. Required, like `shared` and for the same reason: a
   * store that ordered the count within itself would let one user past the
   * limit once per server-worker, and say nothing.
   */
  locks: IKeyedLock;
  /** Directory the bytes are written to. A sibling of `workspacesRoot`, never inside one. */
  root: string;
  /** Absolute base URL of this deployment's API, e.g. `https://core.example.com`. */
  publicBaseUrl: string;
  /** Token prefix, so a leaked credential can be recognised by shape. */
  tokenPrefix?: string;
  ttlMs?: number;
  /** The most one upload may be: a number, or where it is read from when it can change (the object storage's limit). */
  maxBytes?: number | (() => number);
  /** How many tokens one user may hold open at once. Defaults to {@link MAX_OPEN_UPLOADS_PER_USER}. */
  maxOpenPerUser?: number;
  /**
   * Whether `userId` is still an account, asked as a token is minted, in the
   * same step: a request admitted just before its account was erased must
   * not leave a record after the erasure removed that account's (see
   * {@link AgentUploadStore.forgetUser}). Required, like `shared` and `locks`
   * and for the same reason: a store made without it would leave such a
   * record behind, and say nothing.
   */
  accountExists: (userId: string) => Promise<boolean>;
  /**
   * How the staging root is listed. Test seam — defaults to `fs.readdir`.
   *
   * The ONE thing about the sweep a suite needs to control. Whether a token
   * issued and uploaded while the sweep is running survives depends on the
   * order of two steps inside {@link AgentUploadStore.sweepNow} — the listing
   * and the live-id set — and the gap between them is a filesystem round-trip
   * no test can otherwise sit inside. Given a listing it can hold open, a test
   * can put a whole upload in that gap and assert the bytes are still there.
   */
  listRoot?: (root: string) => Promise<string[]>;
}

/**
 * The upload tokens an agent lands files with, and the bytes sent against
 * them.
 *
 * An agent that wants to put 27 files on a branch has no way to do it through
 * a tool argument: the content would have to pass through the model, which
 * truncates, mangles escape characters and cannot carry a PNG at all. So the
 * bytes take a route of their own — this store issues a one-time token, the
 * upload route attaches bytes to it, and `apply_file_upload` lands them.
 *
 * Three properties the whole design rests on, because the upload route is the
 * one endpoint on this server that authenticates by a token alone:
 *
 *  - **Unguessable.** 32 random bytes, base64url. Nothing about the token is
 *    derived from the user, the time or a counter.
 *  - **Never stored in the clear.** Records are keyed by the token's SHA-256,
 *    so the stored records (and anything that reads them) hold no usable
 *    credential.
 *  - **Bound and single-use.** A record carries the id of the user it was
 *    issued to and is consumed by the apply that lands it; a second apply, an
 *    apply by anyone else, and an apply after the expiry all meet
 *    {@link UPLOAD_TOKEN_REFUSAL}.
 *
 * And the bytes land in `root` — a directory beside the workspaces root, not
 * inside one. No file tool can reach it: every workspace path is resolved
 * against a branch's checkout, so there is no spelling of a tool argument that
 * names a file in here. An upload nobody applies is deleted when its token
 * expires (see {@link sweepNow}), so an abandoned drop costs disk for at
 * most one TTL.
 */
export class AgentUploadStore {
  /**
   * The record of every token, keyed by the token's SHA-256, in the
   * deployment's shared state: the request that sends the bytes and the one
   * that applies them may each land on a different server-worker, and both
   * must find the token the first one issued.
   */
  private readonly records: ISharedStore<UploadRecord>;
  private readonly root: string;
  private readonly publicBaseUrl: string;
  private readonly tokenPrefix: string;
  private readonly ttlMs: number;
  /** {@link APPLY_WINDOW_AFTER_ARRIVAL_MS}, for this store's own token life. */
  private readonly applyWindowMs: number;
  private readonly listRoot: (root: string) => Promise<string[]>;
  private readonly limit: () => number;
  private readonly maxOpenPerUser: number;

  /** The most one upload may be, in bytes, as it is now. */
  get maxBytes(): number {
    return this.limit();
  }

  /**
   * What an upload named `filename` is refused as when it is `bytes` long,
   * or null when it may be that long. An archive has a limit of its own.
   * `most`: the deployment's limit, for a caller that asks many times and
   * read it once.
   */
  tooLarge(filename: string, bytes: number, most = this.maxBytes): string | null {
    if (bytes > most) return overLimit(bytes, most);
    if (isZipName(filename) && bytes > ZIP_UPLOAD_MAX_BYTES) return zipOverLimit(bytes, ZIP_UPLOAD_MAX_BYTES);
    return null;
  }

  /** One user's count-and-mint at a time, across server-workers. Key: the user. */
  private readonly slots: WorkspaceMutex;

  constructor(options: AgentUploadStoreOptions) {
    this.records = options.shared.store(UPLOAD_RECORDS);
    this.slots = new WorkspaceMutex(LOCKS.uploadSlots, options.locks);
    this.root = options.root;
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, '');
    this.tokenPrefix = options.tokenPrefix ?? '';
    this.ttlMs = options.ttlMs ?? UPLOAD_TOKEN_TTL_MS;
    this.applyWindowMs = applyWindowOf(this.ttlMs);
    this.listRoot = options.listRoot ?? ((root) => fs.readdir(root));
    const most = options.maxBytes ?? MAX_UPLOAD_BYTES;
    this.limit = typeof most === 'function' ? most : () => most;
    this.maxOpenPerUser = options.maxOpenPerUser ?? MAX_OPEN_UPLOADS_PER_USER;
    this.accountExists = options.accountExists;
  }

  private readonly accountExists: (userId: string) => Promise<boolean>;

  /**
   * How long a record may stay stored at the very most: past every state it
   * can be in (usable, then pinned by an apply for its grace). The sweep
   * removes a record long before; this is what removes one when no sweep ran,
   * or when the server-worker writing its bytes died and left it marked as
   * still arriving.
   */
  private get recordLifetimeMs(): number {
    return this.ttlMs + CLAIM_GRACE_MS + RECORD_MARGIN_MS;
  }

  /**
   * The work this store wants done on a timer, for the server-worker to run
   * (see `contracts/state/job.contract.ts`): the sweep, once across the
   * deployment. Several workers sweeping one folder would each delete what
   * the others were about to.
   */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'agent-upload-sweep',
        runs: 'once',
        everyMs: SWEEP_INTERVAL_MS,
        run: (signal) => this.sweepNow(signal),
      },
    ];
  }

  /** The URL a token's bytes are sent to. The one spelling of this route's address. */
  uploadUrlFor(token: string): string {
    return `${this.publicBaseUrl}/api/agent/uploads/${encodeURIComponent(token)}`;
  }

  /**
   * Mint a token for `user` and answer the terms it is good for. Nothing is
   * written to disk yet — a token nobody uploads against costs one stored
   * record until the sweep drops it.
   */
  async issue(user: { id: string }): Promise<IssuedUpload> {
    // Counted over what the user still HOLDS: a token that can still be used,
    // and one whose expiry has passed but whose work has not ended — an upload
    // still arriving, an apply still reading. Those keep a connection or a file
    // open exactly as a live token does, so letting them fall out of the count
    // at expiry would let a caller keep ten slow uploads going and ask for ten
    // more. An expired record that is doing nothing is waiting for the sweep,
    // and is not one the user holds.
    //
    // Counting and minting are ONE step per user: the count is a read of the
    // shared records and the mint a write to them, and two requests of one
    // user (on one server-worker or two) that both counted before either
    // minted would both be let through at the limit.
    const token = this.tokenPrefix + randomBytes(32).toString('base64url');
    const expiresAt = await this.slots.run(user.id, async () => {
      const now = Date.now();
      let open = 0;
      for (const [, record] of await this.records.entries()) {
        if (record.userId !== user.id) continue;
        if (record.expiresAt > now || this.pinned(record, now)) open += 1;
      }
      if (open >= this.maxOpenPerUser) {
        throw new UploadTokenError(
          `You already hold ${open} upload tokens, the most one user may have open at once. Apply one of them with ` +
            '`apply_file_upload`, or wait for one to expire, then ask again. One token carries a zip of any number of files.',
          429,
        );
      }
      // Asked here, inside the user's step and right before the record is
      // made: an erasure removes this user's records in the same step
      // (`forgetUser`), so it either waits for this and removes what it
      // made, or has run, and then the account is gone and nothing is made.
      if (!(await this.accountExists(user.id))) throw new UploadTokenError(ACCOUNT_GONE, 403);
      const until = Date.now() + this.ttlMs;
      await this.records.set(
        hash(token),
        {
          id: `upload-${Date.now()}-${randomBytes(8).toString('hex')}`,
          userId: user.id,
          expiresAt: until,
          attaching: false,
          claimed: false,
        },
        { ttlMs: this.recordLifetimeMs },
      );
      return until;
    });
    return {
      uploadUrl: this.uploadUrlFor(token),
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      expiresInSeconds: Math.round(this.ttlMs / 1000),
      maxBytes: this.maxBytes,
    };
  }

  /**
   * Store the bytes of `body` against `token` and say what was received. One
   * file per token: a second upload against the same token is refused, so a
   * token cannot be used to keep replacing bytes an apply is about to land.
   *
   * WRITTEN AS THEY ARRIVE, never gathered first. The body is up to the
   * deployment's whole upload limit, and this is the one route a caller can
   * send to without a session: held in memory, a handful of uploads at once
   * cost the process several times that limit each (the chunks, the buffer
   * they were joined into, the archive read over it). Streamed, an upload in
   * flight costs one chunk.
   *
   * A name ending in `.zip` is read as an archive HERE, once the bytes are on
   * disk, so the answer can carry the entry count and so a corrupt archive is
   * refused while the caller is still holding the file — rather than at apply
   * time, when its token would already be spent.
   */
  async receive(
    token: string,
    filename: string,
    body: AsyncIterable<Buffer | string>,
  ): Promise<ReceivedUpload> {
    // RESERVED FIRST, in one step with the check that the token is open: two
    // uploads arriving at once, on one server-worker or two, would otherwise
    // both find the token open, both write, and the apply would land
    // whichever set of bytes finished last — against a token whose answer
    // described the other one.
    const key = hash(token);
    let reserved: UploadRecord | undefined;
    await this.records.update(key, (current) => {
      reserved = undefined;
      if (!current || !this.accepts(current)) return current;
      reserved = { ...current, attaching: true };
      return reserved;
    });
    // Not reserved, so not written to. `openRecord` says why in the words
    // `assertOpen` uses, and tidies an expired record. If it finds the token
    // open after all (the upload that held it failed in between), that is
    // still not a reservation: this call is refused, and the sender's next
    // one reserves it properly. Going on here would be a second writer to the
    // one file.
    if (!reserved) {
      await this.openRecord(token);
      throw new UploadTokenError(
        'Another upload against this token was in progress and has just ended. Send the file again.',
        409,
      );
    }
    const record: UploadRecord = reserved;
    const stored = path.join(this.root, record.id);
    let bytes = 0;
    let saidAt = Date.now();
    // As it is when the upload starts: asked of every chunk, and a file of several gigabytes comes in a hundred thousand.
    const most = this.maxBytes;
    const received: ReceivedUpload = { filename, bytes: 0, kind: 'file' };
    try {
      await fs.mkdir(this.root, { recursive: true });
      const file = await fs.open(stored, 'w');
      try {
        for await (const chunk of body) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          bytes += buf.byteLength;
          // The real total, counted as it arrives: a `content-length` is the
          // sender's claim, and a chunked body makes none.
          const tooLarge = this.tooLarge(filename, bytes, most);
          if (tooLarge !== null) throw new UploadTokenError(tooLarge, 413);
          // A file that takes longer to arrive than its record was stored for: the record is
          // given its lifetime again while bytes still come, or the store would drop it under the upload.
          if (Date.now() - saidAt >= STILL_AT_WORK_EVERY_MS) {
            saidAt = Date.now();
            await this.records.update(key, (current) => current, { ttlMs: this.recordLifetimeMs });
          }
          // To the last byte: one `write` may put down only part of what it
          // was handed and say so in `bytesWritten`, and a chunk counted as
          // received while half of it is on disk would land a file shorter
          // than the size the answer names.
          for (let written = 0; written < buf.byteLength; ) {
            written += (await file.write(buf, written, buf.byteLength - written)).bytesWritten;
          }
        }
      } finally {
        await file.close();
      }
      if (bytes === 0) throw new UploadTokenError(EMPTY_UPLOAD, 400);
      received.bytes = bytes;
      if (isZipName(filename)) {
        try {
          received.entries = new AdmZip(stored).getEntries().length;
        } catch (err) {
          throw new UploadTokenError(
            `"${filename}" is not a readable .zip archive: ${err instanceof Error ? err.message : String(err)}`,
            422,
          );
        }
        received.kind = 'zip';
      }
    } catch (err) {
      // Nothing was received, so the token is open again: the sender may retry
      // with the same one rather than ask for another. Whatever part of the
      // body reached the disk goes now, rather than at the next sweep.
      await this.remove(record.id);
      await this.records
        .update(key, (current) => (current ? { ...current, attaching: false } : current))
        .catch((storeErr: unknown) => log.warn('could not reopen an upload token after a failed upload:', { err: storeErr }));
      throw err;
    }
    // THE TTL MAY HAVE PASSED while the bytes were arriving: a file of
    // several gigabytes takes longer than a token lives, and the token was
    // issued before the upload started. The record was pinned against the
    // sweep throughout (see {@link pinned}), so neither it nor the file could
    // be deleted under the write. The token was open when the upload began,
    // so what arrived may be applied for {@link APPLY_WINDOW_AFTER_ARRIVAL_MS}
    // from now: "received" is then never a success the sender can do nothing
    // with. Only a record that is gone (its account erased meanwhile) has
    // nothing to apply to, and its bytes go at once.
    let kept = false;
    await this.records.update(
      key,
      (current) => {
        kept = false;
        if (!current) return undefined;
        kept = true;
        return { ...current, received, expiresAt: Math.max(current.expiresAt, Date.now() + this.applyWindowMs) };
      },
      { ttlMs: this.recordLifetimeMs },
    );
    if (!kept) {
      await this.remove(record.id);
      throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    }
    return received;
  }

  /**
   * Refuse `token` if it cannot accept bytes — unknown, expired, somebody
   * else's doing, or already holding a file — and answer its record if it can.
   *
   * Exists as its own step so the upload route can ask BEFORE it reads the
   * body. The route is the one endpoint here authenticated by a token alone,
   * and buffering up to the deployment's whole upload limit for an invented
   * token would let a handful of concurrent requests spend the process's
   * memory on bytes that were never going to be stored.
   */
  async assertOpen(token: string): Promise<void> {
    await this.openRecord(token);
  }

  /** {@link assertOpen}, with the record it found — the store's own view of it. */
  private async openRecord(token: string): Promise<UploadRecord> {
    const record = await this.find(token);
    if (!this.accepts(record)) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    return record;
  }

  /** Whether a record can take bytes: not expired, none received, none arriving. */
  private accepts(record: UploadRecord): boolean {
    return record.expiresAt > Date.now() && record.received === undefined && !record.attaching;
  }

  /**
   * Hold `token` for an apply by `userId`, and answer where its bytes are.
   *
   * A CLAIM rather than a consume, because an apply can be refused whole —
   * the destination is on a protected branch the caller may not write, the
   * archive turned out unreadable — and a token spent on a refusal would make
   * the agent send the same 40 MB again to try a different destination. The
   * claim is what keeps it single-use meanwhile: a second apply arriving while
   * the first runs finds the token in use and is refused. The caller
   * {@link consume}s it once an answer exists, or {@link release}s it on a
   * refusal that landed nothing.
   */
  async claim(token: string, userId: string): Promise<ClaimedUpload> {
    // Checked and taken in one step: of two applies arriving at once, on one
    // server-worker or two, one holds the token.
    let claimed: UploadRecord | undefined;
    await this.records.update(hash(token), (current) => {
      claimed = undefined;
      if (
        !current ||
        current.expiresAt <= Date.now() ||
        current.userId !== userId ||
        current.claimed ||
        current.received === undefined
      ) {
        return current;
      }
      claimed = { ...current, claimed: true, claimedAt: Date.now() };
      return claimed;
    });
    const held = claimed as UploadRecord | undefined;
    if (!held?.received) {
      // Refused. `find` tidies an expired record on the way, as it always has.
      await this.find(token);
      throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    }
    return { ...held.received, absolutePath: path.join(this.root, held.id) };
  }

  /**
   * Say that the apply holding `token` is still reading its bytes. A claim
   * is given up as abandoned after {@link CLAIM_GRACE_MS}; an apply sending
   * several gigabytes on to the object storage takes longer, and says so as
   * it goes. Asked more often than is needed, it writes at most once a
   * minute. Nothing for a token no apply holds.
   */
  async stillApplying(token: string): Promise<void> {
    const key = hash(token);
    const now = Date.now();
    if (now - (this.saidApplying.get(key) ?? 0) < STILL_AT_WORK_EVERY_MS) return;
    this.saidApplying.set(key, now);
    await this.records.update(key, (current) => (current?.claimed ? { ...current, claimedAt: Date.now() } : current), {
      ttlMs: this.recordLifetimeMs,
    });
  }

  /** When each claimed token last said it was still being applied, on this server-worker. Key: the token's hash. */
  // eslint-disable-next-line bevel/no-worker-local-state -- only spares this worker's own apply a write per chunk; the claim it renews is in the shared store
  private readonly saidApplying = new Map<string, number>();

  /** Give a claimed token back, unused — the apply refused without landing anything. */
  async release(token: string): Promise<void> {
    this.saidApplying.delete(hash(token));
    await this.records.update(hash(token), (current) => {
      if (!current) return current;
      const { claimedAt: _claimedAt, ...rest } = current;
      return { ...rest, claimed: false };
    });
  }

  /**
   * Give `token` up unapplied: spend it and delete any bytes sent with it NOW,
   * rather than when it expires. For a caller that will not retry — the app
   * answering a page's `uploadFile`, which holds the token on the page's behalf
   * and drops it when the upload or the apply is refused.
   *
   * Refused with the one refusal, like every unusable token, and also while
   * the token is busy — bytes still arriving, or an apply holding it — so a
   * discard never deletes a file somebody is writing or reading.
   */
  async discard(token: string): Promise<void> {
    // Refused first for a token that is unknown or expired, with `find`'s tidying.
    await this.find(token);
    // Then checked and spent in one step, so a discard cannot land between an
    // apply's claim and its read.
    let spent: UploadRecord | undefined;
    await this.records.update(hash(token), (current) => {
      spent = undefined;
      if (!current) return current;
      // `attaching` stays set once the bytes are in; only without `received` are they still arriving.
      const arriving = current.attaching && current.received === undefined;
      if (arriving || current.claimed) return current;
      spent = current;
      return undefined;
    });
    const gone = spent as UploadRecord | undefined;
    if (!gone) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    await this.remove(gone.id);
  }

  /** Spend the token and delete its bytes. Idempotent. */
  async consume(token: string): Promise<void> {
    this.saidApplying.delete(hash(token));
    const record = await this.records.take(hash(token));
    if (!record) return;
    await this.remove(record.id);
  }

  /**
   * Delete everything `userId` has here: every record, and the bytes each was
   * holding. For account erasure: a record names the account and the file as
   * its sender named it. Idempotent.
   */
  async forgetUser(userId: string, signal?: AbortSignal): Promise<void> {
    // In the user's step, the one a token is minted in (`issue`): a mint
    // under way is waited for and its record removed with the rest, and one
    // that comes after finds the account gone and makes none.
    //
    // `signal` is the sweep's, when the sweep is the caller: asked after
    // every wait and before every delete, as in the rest of the sweep. An
    // erasure passes none and is not cut short.
    await this.slots.run(userId, async () => {
      if (signal?.aborted) return;
      const listed = await this.records.entries();
      for (const [key, record] of listed) {
        if (record.userId !== userId) continue;
        if (signal?.aborted) return;
        // Taken, not deleted by what was listed: of this and a sweep or an
        // apply's `consume` reaching the record at once, one removes the bytes.
        const taken = await this.records.take(key);
        if (signal?.aborted) return;
        if (taken) await this.remove(taken.id);
      }
    });
  }

  /**
   * Delete every record whose token has expired, with the bytes it was
   * holding — then delete any file in the root that no LIVE record claims and
   * that has outlived every token that could name it.
   *
   * The second half is what makes the first one true. A process killed between
   * the write and the apply can leave a file no record mentions any more, and
   * sweeping by what the records DON'T name is the honest reading of the
   * promise: an upload nobody applied does not stay. By AGE rather than at
   * once (see the loop below).
   *
   * ONE record is kept past its expiry: one an apply has CLAIMED. Those bytes
   * are being read right now, and a sweep that deleted them would make the
   * commit land short of what the answer promised. The pin lasts
   * {@link CLAIM_GRACE_MS}, after which a claim nobody consumed or released
   * belongs to a dead process and is reclaimed.
   *
   * `signal` aborts when the server-worker running the sweep stops or stops
   * being the one that runs it: the sweep then deletes nothing more.
   */
  async sweepNow(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    // First, what an erasure left behind: its last pass runs after the
    // account is gone, and a server-worker that died between the two never
    // made it. Every record here names its account, so the sweep finishes
    // what that erasure began, on whichever worker runs it next.
    for (const userId of await this.accountsGone()) {
      if (signal?.aborted) return;
      // One account that cannot be finished now (its step is held, the store
      // is out of reach) is left for the next sweep; the rest of this one,
      // and the passes below, still run.
      await this.forgetUser(userId, signal).catch((err: unknown) =>
        log.warn('could not remove the uploads of an account that no longer exists; left for the next sweep:', { err }),
      );
    }
    if (signal?.aborted) return;
    const now = Date.now();
    for (const [key] of await this.records.entries()) {
      if (signal?.aborted) return;
      // Judged again as it is removed, in one step: an apply may have claimed
      // the record since it was listed, on this server-worker or another.
      let swept: UploadRecord | undefined;
      await this.records.update(key, (current) => {
        swept = undefined;
        if (!current || current.expiresAt > now || this.pinned(current, now)) return current;
        swept = current;
        return undefined;
      });
      const gone = swept as UploadRecord | undefined;
      // Asked again after every wait, before every delete: a stop that landed
      // while the record was being judged ends the sweep here. The bytes of a
      // record already removed are then nobody's, and go by age in a later
      // sweep (below).
      if (signal?.aborted) return;
      if (gone) await this.remove(gone.id);
    }
    if (signal?.aborted) return;
    let names: string[];
    try {
      names = await this.listRoot(this.root);
    } catch {
      return; // root not created yet, or unreadable — nothing to reclaim
    }
    // Every id a live record is holding — including one whose bytes have not
    // arrived yet, so an upload in flight is never swept out from under itself,
    // and one an apply has pinned past its expiry.
    //
    // Read AFTER the directory, never before. The gap between the two is a
    // real one — the readdir is a filesystem round-trip, and requests are
    // served across it — so a token issued and uploaded during that gap would
    // appear in `names` while a set taken earlier had never heard of it, and
    // the sweep would delete bytes somebody had just been told were received.
    // Taken afterwards, the set is a superset of what the listing could
    // possibly name.
    const live = new Set((await this.records.entries()).map(([, record]) => record.id));
    for (const name of names) {
      // Asked again per name: a stop that landed while this sweep was reading
      // the directory must not go on to delete anything.
      if (signal?.aborted) return;
      if (live.has(name)) continue;
      if (!(await this.outlivedEveryToken(name, now))) continue;
      // And once more after looking at the file, which is a wait too.
      if (signal?.aborted) return;
      // A file no record names is not necessarily nobody's: a release from
      // before the records were shared kept them in one process's memory, and
      // during an upgrade such a process may still be running beside this
      // one, its uploads named by no record here. So such a file goes only
      // once it is older than any token could still be good for — its TTL,
      // and the grace an apply holding it is given.
      await this.remove(name);
    }
  }

  /** The accounts that hold a record here and no longer exist (see `gone-accounts.ts`). */
  private async accountsGone(): Promise<string[]> {
    const holders = (await this.records.entries()).map(([, record]) => record.userId);
    return accountsGone(holders, this.accountExists, 'an upload', log);
  }

  /**
   * Whether the stored file `name` is older than any token that could still be
   * naming it. A file that cannot be examined is left for the next sweep
   * rather than judged.
   */
  private async outlivedEveryToken(name: string, now: number): Promise<boolean> {
    try {
      const { mtimeMs } = await fs.stat(path.join(this.root, name));
      return now - mtimeMs > this.ttlMs + CLAIM_GRACE_MS;
    } catch {
      return false;
    }
  }

  /**
   * Whether an expired record is held open by work that is still running:
   * an UPLOAD still writing its bytes, or an APPLY still reading them.
   *
   * Both windows can outlast a TTL — a large upload over a slow link, an apply
   * that clones a branch before it reads — and in both the record's own file is
   * being written or read right now. A sweep that deleted either would leave a
   * file no map mentions (the upload writes after the delete) or an apply
   * reading a path that has gone. The apply's pin has a grace, because a claim
   * can be abandoned by a process that dies. The upload's has none of its
   * own: `receive` clears `attaching` on failure and sets `received` on
   * success, and one whose TTL passed meanwhile deletes the record itself.
   * A server-worker that dies mid-upload leaves the record marked as still
   * arriving; what ends that is the record's own lifetime in the store
   * ({@link recordLifetimeMs}), after which the file is an old file no
   * record names and goes with the next sweep.
   */
  private pinned(record: UploadRecord, now: number): boolean {
    if (record.attaching && record.received === undefined) return true;
    return record.claimed && now - (record.claimedAt ?? now) < CLAIM_GRACE_MS;
  }

  /** The live record for `token`, or the one refusal. Expiry is judged here. */
  private async find(token: string): Promise<UploadRecord> {
    const key = hash(token);
    const record = await this.records.get(key);
    if (!record) throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    const now = Date.now();
    if (record.expiresAt <= now) {
      // Expired either way — but a record an apply is still reading keeps its
      // bytes (and its stored record) until that apply ends, for the reason
      // {@link sweepNow} gives. The refusal is the same; only the deletion
      // waits. Removed in one step with the check, for the sweep's reason.
      let dropped: UploadRecord | undefined;
      await this.records.update(key, (current) => {
        dropped = undefined;
        if (!current || current.expiresAt > now || this.pinned(current, now)) return current;
        dropped = current;
        return undefined;
      });
      const gone = dropped as UploadRecord | undefined;
      if (gone) void this.remove(gone.id);
      throw new UploadTokenError(UPLOAD_TOKEN_REFUSAL, 404);
    }
    return record;
  }

  /** Best-effort delete of one stored upload. Never throws. */
  private async remove(id: string): Promise<void> {
    try {
      await fs.rm(path.join(this.root, id), { force: true });
    } catch (err) {
      log.warn(`could not delete the stored upload "${id}":`, { err });
    }
  }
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

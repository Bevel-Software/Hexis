import { folderDigest } from '../../shared/marketplace-digest.js';
import { MARKETPLACE_INDEX_FILE, type MarketplaceIndexFile } from '../../shared/marketplace-index.js';
import { catFileBatchBytes } from '../../shared/cat-file-batch.js';
import type { IGitRunner } from '../../shared/git.contract.js';
import {
  MARKETPLACE_CONTENT_MAX_DECODED_BYTES,
  MARKETPLACE_CONTENT_MAX_FILES,
  MARKETPLACE_CONTENT_MAX_JSON_BYTES,
  MARKETPLACE_INDEX_MAX_BYTES,
  MarketplaceDeliveryError,
  SNAPSHOT_PATTERN,
  audienceFor,
  isMarketplaceIndexFile,
  resolveIndexedFolder,
  type MarketplaceContent,
  type MarketplaceContentRequest,
  type MarketplaceDelivery,
  type MarketplaceDeliveryUser,
  type MarketplaceIndex,
} from './marketplace-delivery.js';

/**
 * Decoded bytes one `cat-file --batch` chunk may carry. The git runner cuts a
 * child off at 64 MiB of output (batch headers, blob bytes and framing all
 * counted), so the chunk budget keeps every read comfortably inside that
 * ceiling while still fetching many files per process.
 */
const BATCH_DECODED_BUDGET = 32 * 1024 * 1024;

/** The caller's current head commit, compiled if stale. `MarketplaceRepoService` implements it. */
export interface MarketplaceHeadSource {
  headFor(user: { id: string; email: string }): Promise<{ namespace: string; sha: string }>;
}

/**
 * The metadata/content interface over the per-user namespaces. Content is
 * read back out of git at the caller's head (never out of a live compile,
 * never out of a client-named object), so what the git remote serves and
 * what the HTTP interface serves cannot drift apart.
 */
export class MarketplaceDeliveryService implements MarketplaceDelivery {
  constructor(
    private readonly heads: MarketplaceHeadSource,
    /** How git is run. See `shared/git.contract.ts`. */
    private readonly gitRunner: IGitRunner,
    /** Absolute path of the bare repository the heads live in. */
    private readonly repoDir: string,
  ) {}

  /**
   * The caller's compiled marketplace as metadata. The index FILE carries
   * version, name and plugins; the envelope adds the head the tree was read
   * from and the audience hash. Never a bearer token or any credential. The
   * ENVELOPE is what the bound protects (commit and audience ride on every
   * response), so the limit is checked on the final serialized envelope, not
   * only on the file bytes.
   */
  async index(user: MarketplaceDeliveryUser): Promise<MarketplaceIndex> {
    const { sha } = await this.heads.headFor(user);
    const envelope: MarketplaceIndex = {
      ...(await this.readIndexAt(sha)),
      commit: sha,
      audience: audienceFor(user.id),
    };
    if (Buffer.byteLength(JSON.stringify(envelope)) > MARKETPLACE_INDEX_MAX_BYTES) {
      throw new MarketplaceDeliveryError(500, `The marketplace index (with its commit and audience) exceeds its ${MARKETPLACE_INDEX_MAX_BYTES}-byte bound`);
    }
    return envelope;
  }

  /**
   * One indexed plugin or skill folder, resolved ONLY through the caller's
   * current head. The supplied commit is an equality precondition, never a
   * Git object this code resolves; a mismatch is the caller's 409. Membership
   * is checked against the index (exact names) before git is asked for the
   * folder, so a path that is not an indexed plugin or skill is a 404 with no
   * object access at all.
   */
  async content(user: MarketplaceDeliveryUser, request: MarketplaceContentRequest): Promise<MarketplaceContent> {
    // The snapshot is an equality precondition, nothing more, and it is
    // checked BEFORE the repository is touched: a malformed value is a bad
    // request that must not pay for a compile; a well-formed one that is not
    // the head is the caller's 409. Never a git revision this code resolves.
    if (!SNAPSHOT_PATTERN.test(request.commit)) {
      throw new MarketplaceDeliveryError(400, 'commit must be a snapshot id: 40 or 64 lowercase hex characters');
    }
    const { sha } = await this.heads.headFor(user);
    if (request.commit !== sha) {
      throw new MarketplaceDeliveryError(
        409,
        `The marketplace moved to commit ${sha}; refresh the index and retry once`,
      );
    }
    const index = await this.readIndexAt(sha);
    const folder = resolveIndexedFolder(index, request.path);
    const files = await this.readFolderAt(sha, folder);
    const content: MarketplaceContent = {
      commit: sha,
      audience: audienceFor(user.id),
      path: request.path,
      digest: folderDigest(files, folder),
      files: files.map(([p, bytes]) => ({ path: p.slice(folder.length + 1), content: bytes.toString('base64') })),
    };
    if (Buffer.byteLength(JSON.stringify(content)) > MARKETPLACE_CONTENT_MAX_JSON_BYTES) {
      throw new MarketplaceDeliveryError(500, `The folder exceeds the ${MARKETPLACE_CONTENT_MAX_JSON_BYTES}-byte response bound`);
    }
    return content;
  }

  /** The index file at `commit`, shape-checked. Ours to write, ours to parse. */
  private async readIndexAt(commit: string): Promise<MarketplaceIndexFile> {
    const bytes = await this.gitBytes(['cat-file', 'blob', `${commit}:${MARKETPLACE_INDEX_FILE}`]);
    if (bytes.length > MARKETPLACE_INDEX_MAX_BYTES) {
      throw new MarketplaceDeliveryError(500, `The marketplace index file exceeds its ${MARKETPLACE_INDEX_MAX_BYTES}-byte bound`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf-8'));
    } catch {
      throw new MarketplaceDeliveryError(500, 'The compiled marketplace index is not valid JSON');
    }
    if (!isMarketplaceIndexFile(parsed)) {
      throw new MarketplaceDeliveryError(500, 'The compiled marketplace index does not have the v1 shape');
    }
    return parsed;
  }

  /**
   * Every regular file under `folder` at `commit`, as `[repo-relative path,
   * bytes]`: regular blobs only, never symlinks or submodules. The listing
   * carries each blob's size, so the file-count and decoded-bytes bounds are
   * enforced from it BEFORE any blob is read, and the blobs then arrive in
   * bounded batched reads (see `shared/cat-file-batch.ts`, the one reader of
   * that protocol): one git process per chunk of many files, each chunk
   * small enough that its output (framing included) stays well inside the
   * runner's own 64 MiB output ceiling.
   */
  private async readFolderAt(commit: string, folder: string): Promise<Array<[string, Buffer]>> {
    // The folder is named as a LITERAL pathspec: a name comes from the index
    // and may carry `*`, `?` or `[`, and a git that expanded the path argument
    // as a pattern would list a sibling folder into the answer. (Measured git
    // matches `ls-tree` path arguments literally, so this also pins the
    // intent against a git that does not.) The `--` keeps an option-looking
    // name from reading as a flag.
    const listing = await this.gitBytes(['ls-tree', '-r', '-l', '-z', commit, '--', `:(literal)${folder}`]);
    const entries: Array<{ oid: string; path: string; size: number }> = [];
    for (const record of splitOnNul(listing)) {
      // `<mode> SP <type> SP <oid> SP <size> TAB <path>`; the first tab after
      // the size column is the delimiter, because neither a mode, a type, an
      // object id nor a decimal size can contain one.
      const tab = record.indexOf(0x09, 12);
      if (tab < 0) throw new MarketplaceDeliveryError(500, 'git ls-tree produced a record without a path');
      const mode = record.subarray(0, 6).toString('utf-8');
      const type = record.subarray(7, 11).toString('utf-8');
      if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue;
      // The size column is right-aligned, so collapse its padding.
      const [oid, size] = record.subarray(12, tab).toString('utf-8').trim().split(/\s+/);
      if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(oid ?? '') || !/^\d+$/.test(size ?? '')) {
        throw new MarketplaceDeliveryError(500, 'git ls-tree produced a record this reader cannot parse');
      }
      if (entries.length >= MARKETPLACE_CONTENT_MAX_FILES) {
        throw new MarketplaceDeliveryError(500, `The folder exceeds the ${MARKETPLACE_CONTENT_MAX_FILES}-file bound`);
      }
      entries.push({ oid, path: record.subarray(tab + 1).toString('utf-8'), size: Number(size) });
    }
    // The decoded-content bound, settled from the LISTING. A folder that is
    // too large is refused before a single blob leaves git.
    let total = 0;
    for (const entry of entries) {
      total += entry.size;
      if (total > MARKETPLACE_CONTENT_MAX_DECODED_BYTES) {
        throw new MarketplaceDeliveryError(500, `The folder exceeds the ${MARKETPLACE_CONTENT_MAX_DECODED_BYTES}-byte content bound`);
      }
    }
    const out: Array<[string, Buffer]> = [];
    let chunk: typeof entries = [];
    let chunkBytes = 0;
    const flush = async () => {
      if (chunk.length === 0) return;
      out.push(...(await this.readBlobs(chunk)));
      chunk = [];
      chunkBytes = 0;
    };
    for (const entry of entries) {
      // One git process per CHUNK, not per file: a chunk grows until the next
      // blob would push its decoded bytes past the batch budget, which keeps
      // every git process's output (headers, blobs and framing) far inside
      // the runner's 64 MiB ceiling. A blob larger than the budget would ride
      // alone anyway, and there its batch FRAMING (header and record LF) is
      // exactly the headroom the ceiling has left, so it is read RAW instead:
      // `cat-file blob` answers the bytes alone, and a blob of up to the
      // runner's whole ceiling serves. Beyond it, the folder bound above has
      // already refused the request without reading anything.
      if (entry.size > BATCH_DECODED_BUDGET) {
        await flush();
        out.push([entry.path, await this.gitBytes(['cat-file', 'blob', entry.oid])]);
        continue;
      }
      if (chunkBytes > 0 && chunkBytes + entry.size > BATCH_DECODED_BUDGET) await flush();
      chunk.push(entry);
      chunkBytes += entry.size;
    }
    await flush();
    return out;
  }

  /**
   * Read one chunk of named blobs through the shared batched reader, and pin
   * each answer to the listing: the object id, the blob kind and the size
   * the listing announced. A disagreement means git could not read what it
   * just listed: a 500, not a folder served with another file's bytes.
   */
  private async readBlobs(chunk: Array<{ oid: string; path: string; size: number }>): Promise<Array<[string, Buffer]>> {
    const answers = await catFileBatchBytes(this.gitRunner, this.repoDir, chunk.map((e) => e.oid));
    const out: Array<[string, Buffer]> = [];
    let decoded = 0;
    for (let i = 0; i < chunk.length; i++) {
      const entry = chunk[i]!;
      const answer = answers[i]!;
      if (answer.kind !== 'blob' || answer.bytes.length !== entry.size) {
        throw new MarketplaceDeliveryError(500, `git could not read object ${entry.oid}`);
      }
      decoded += answer.bytes.length;
      if (decoded > MARKETPLACE_CONTENT_MAX_DECODED_BYTES) {
        throw new MarketplaceDeliveryError(500, `The folder exceeds the ${MARKETPLACE_CONTENT_MAX_DECODED_BYTES}-byte content bound`);
      }
      out.push([entry.path, answer.bytes]);
    }
    return out;
  }

  /**
   * `git` whose stdout arrives as raw bytes, for reads whose framing is in bytes
   * (`ls-tree -z`, one big `cat-file blob`): the same reason
   * `GitRunOptions.encoding` exists, with the deadline the runner carries.
   * Always the bare repository.
   */
  private gitBytes(args: string[]): Promise<Buffer> {
    return this.gitRunner.run(this.repoDir, args, { encoding: 'buffer' }).then((r) => r.stdout);
  }
}

/** A NUL-delimited git listing (`ls-tree -z`) as the records between the separators. */
function splitOnNul(bytes: Buffer): Buffer[] {
  const records: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      records.push(bytes.subarray(start, i));
      start = i + 1;
    }
  }
  if (start !== bytes.length) {
    // git terminates every record with NUL, so trailing bytes mean the
    // listing was truncated or corrupted; parsing it as-is would serve the
    // folder with files missing.
    throw new MarketplaceDeliveryError(500, 'git ls-tree produced a truncated listing: records must be NUL-terminated');
  }
  return records;
}

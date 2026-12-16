import { createHash } from 'node:crypto';
import type { MarketplaceIndexFile, MarketplaceIndexPlugin } from '../../shared/marketplace-index.js';

/**
 * The marketplace as metadata-first delivery (the wire contract):
 *
 *   GET /git/marketplace.git/hexis/v1/index                 → {@link MarketplaceIndex}
 *   GET /git/marketplace.git/hexis/v1/content?commit&path   → {@link MarketplaceContent}
 *
 * The routes (see `git-http.routes.ts`) authenticate with the existing Git
 * rules (the connection key, refused when it was made as a bot) and call
 * this interface. `MarketplaceDeliveryService` implements it: content is
 * resolved ONLY through the caller's current head, the supplied `commit` is
 * an equality precondition (409 when it differs), never a client-supplied Git
 * object, and a folder is served only when the index names it exactly.
 */
export interface MarketplaceDelivery {
  /** The caller's compiled marketplace as metadata, stamped with head and audience. */
  index(user: MarketplaceDeliveryUser): Promise<MarketplaceIndex>;
  /** One indexed plugin or skill folder, as base64 files plus its digest. */
  content(user: MarketplaceDeliveryUser, request: MarketplaceContentRequest): Promise<MarketplaceContent>;
}

export interface MarketplaceDeliveryUser {
  id: string;
  email: string;
}

export interface MarketplaceContentRequest {
  /**
   * The snapshot the caller read from its index. REQUIRED, and a snapshot id
   * (40 or 64 lowercase hex). Anything else is a 400. Compared against the
   * caller's current head by string equality; a mismatch is a 409. Never
   * resolved as a Git object.
   */
  commit: string;
  /** `plugins/<plugin>` or `plugins/<plugin>/skills/<skill>`: an indexed name exactly. */
  path: string;
}

/** The index envelope: the compiled {@link MarketplaceIndexFile} plus the service's stamp. */
export type MarketplaceIndex = MarketplaceIndexFile & {
  /** The caller's current head: the commit every served folder belongs to. */
  commit: string;
  /** `sha256` of the authenticated user id: the cache-privacy key. */
  audience: string;
};

export interface MarketplaceContent {
  /** The caller's current head. */
  commit: string;
  /** Same audience as the index. */
  audience: string;
  /** The requested folder path, as asked. */
  path: string;
  /** Digest of the folder per the wire contract (see `shared/marketplace-digest.ts`). */
  digest: string;
  /** Every regular file, each path relative to the folder, content base64. */
  files: { path: string; content: string }[];
}

/**
 * A delivery refusal the routes translate straight into a status: 400 for an
 * invalid path, 404 for an absent or forbidden folder, 409 for a stale
 * commit, 500 when the server cannot serve within the bounds.
 */
export class MarketplaceDeliveryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 500,
    message: string,
  ) {
    super(message);
    this.name = 'MarketplaceDeliveryError';
  }
}

/** A snapshot id: 40 (SHA-1) or 64 (SHA-256) lowercase hex characters, as the index envelope's `commit` spells it. */
export const SNAPSHOT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The index file may be at most this large, for a client to parse. */
export const MARKETPLACE_INDEX_MAX_BYTES = 16 * 1024 * 1024;
/** The content response may be at most this large as JSON. */
export const MARKETPLACE_CONTENT_MAX_JSON_BYTES = 96 * 1024 * 1024;
/** The content response may carry at most this many decoded file bytes. */
export const MARKETPLACE_CONTENT_MAX_DECODED_BYTES = 64 * 1024 * 1024;
/** The content response may carry at most this many files. */
export const MARKETPLACE_CONTENT_MAX_FILES = 20_000;

/** `sha256` of the authenticated user id, hex: the `audience` both envelopes carry. */
export function audienceFor(userId: string): string {
  return createHash('sha256').update(userId, 'utf-8').digest('hex');
}

/**
 * The folder a content request may name, resolved against the index BEFORE
 * any Git access. The shape regex alone is insufficient: the name must be an
 * indexed plugin, or a skill listed in an indexed plugin, exactly.
 */
export function resolveIndexedFolder(index: MarketplaceIndexFile, path: string): string {
  if (typeof path !== 'string' || path.length === 0) {
    throw new MarketplaceDeliveryError(400, 'A folder path is required, e.g. plugins/<plugin>');
  }
  if (path.startsWith('/') || path.includes('\\')) {
    throw new MarketplaceDeliveryError(400, `Not a relative folder path: ${path}`);
  }
  for (const ch of path) {
    // Control characters and NUL can only be a smuggling attempt; POSIX
    // paths may carry them, the delivery protocol may not.
    if (ch < ' ' || ch === '\x7f') {
      throw new MarketplaceDeliveryError(400, 'The folder path carries a control character');
    }
  }
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new MarketplaceDeliveryError(400, `Not a folder path of plain segments: ${path}`);
  }
  const plugin = segments[0] === 'plugins' && segments.length >= 2 ? index.plugins.find((p) => p.name === segments[1]) : undefined;
  if (!plugin) {
    throw new MarketplaceDeliveryError(404, `No indexed folder "${path}" in this marketplace`);
  }
  if (segments.length === 2) return `plugins/${plugin.name}`;
  if (segments.length === 4 && segments[2] === 'skills') {
    const skill = plugin.skills.find((s) => s.name === segments[3]);
    if (skill) return `plugins/${plugin.name}/skills/${skill.name}`;
  }
  throw new MarketplaceDeliveryError(404, `No indexed folder "${path}" in this marketplace`);
}

/**
 * The index file's shape, as the compiler writes it. Ours to trust on
 * content, not on structure: the file is read back out of git, so a malformed
 * one is refused rather than served.
 */
export function isMarketplaceIndexFile(value: unknown): value is MarketplaceIndexFile {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as MarketplaceIndexFile;
  return (
    v.version === 1 &&
    typeof v.name === 'string' &&
    Array.isArray(v.plugins) &&
    v.plugins.every(
      (p): p is MarketplaceIndexPlugin =>
        typeof p === 'object' &&
        p !== null &&
        typeof (p as MarketplaceIndexPlugin).name === 'string' &&
        typeof (p as MarketplaceIndexPlugin).description === 'string' &&
        typeof (p as MarketplaceIndexPlugin).digest === 'string' &&
        Array.isArray((p as MarketplaceIndexPlugin).extras) &&
        Array.isArray((p as MarketplaceIndexPlugin).skills) &&
        (p as MarketplaceIndexPlugin).skills.every(
          (s) =>
            typeof s === 'object' &&
            s !== null &&
            typeof (s as { name?: unknown }).name === 'string' &&
            typeof (s as { description?: unknown }).description === 'string' &&
            typeof (s as { digest?: unknown }).digest === 'string',
        ) &&
        Array.isArray((p as MarketplaceIndexPlugin).extras) &&
        (p as MarketplaceIndexPlugin).extras.every((e) => typeof e === 'string') &&
        typeof (p as MarketplaceIndexPlugin).mcpServers === 'object' &&
        (p as MarketplaceIndexPlugin).mcpServers !== null,
    )
  );
}

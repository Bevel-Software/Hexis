import type { ObjectStore, UploadedPart } from '../modules/file-storage/index.js';

/**
 * A bucket held in memory, for tests of the file storage: one that keeps
 * versions as S3 does (each put of a key is a new version, read by its id),
 * or one that keeps none (a put replaces what is there).
 */
export class MemoryObjectStore implements ObjectStore {
  /** Every version of every object, oldest first; one entry per key in a bucket that keeps none. */
  readonly objects = new Map<string, Array<{ version: string | null; bytes: Buffer }>>();
  /** The keys removed from a bucket that keeps versions: read by a version they still answer, with none they are gone. */
  private readonly removed = new Set<string>();
  private made = 0;

  /** As a bucket with an address of its own: set only when the store was made with one. */
  link?: ObjectStore['link'];
  linkBase?: ObjectStore['linkBase'];

  /** `linksAt`: the address the bucket's own links start with, ending with `/`; without it the bucket gives none. */
  constructor(
    private readonly keepsVersions: boolean,
    linksAt?: string,
  ) {
    if (linksAt === undefined) return;
    this.link = async (key, version, as) =>
      `${linksAt}${key}?version=${version ?? ''}&type=${encodeURIComponent(as.contentType)}&as=${encodeURIComponent(as.disposition)}&seconds=${as.seconds}`;
    this.linkBase = async () => linksAt;
  }

  /** What a `GET` of a link this bucket gave answers with. */
  async follow(link: string): Promise<Buffer | null> {
    const url = new URL(link);
    const base = new URL((await this.linkBase?.()) ?? 'memory://none/');
    return this.get(url.pathname.slice(base.pathname.length), url.searchParams.get('version') || null);
  }

  async put(key: string, bytes: Buffer): Promise<{ version: string | null }> {
    const version = this.keepsVersions ? `v${++this.made}` : null;
    const kept = { version, bytes: Buffer.from(bytes) };
    this.objects.set(key, this.keepsVersions ? [...(this.objects.get(key) ?? []), kept] : [kept]);
    this.removed.delete(key);
    return { version };
  }

  async get(key: string, version: string | null, first?: number): Promise<Buffer | null> {
    const versions = this.objects.get(key) ?? [];
    const found = version === null ? (this.removed.has(key) ? undefined : versions[versions.length - 1]) : versions.find((one) => one.version === version);
    if (!found) return null;
    return first === undefined ? found.bytes : found.bytes.subarray(0, Math.max(0, first));
  }

  async remove(key: string, version?: string): Promise<void> {
    if (version !== undefined) {
      const left = (this.objects.get(key) ?? []).filter((one) => one.version !== version);
      if (left.length > 0) this.objects.set(key, left);
      else this.objects.delete(key);
      return;
    }
    if (this.keepsVersions) this.removed.add(key);
    else this.objects.delete(key);
  }

  async purge(prefix: string): Promise<void> {
    if (!prefix.endsWith('/')) throw new Error(`a prefix to remove names a folder and ends with "/": ${prefix}`);
    for (const key of [...this.objects.keys()]) {
      if (!key.startsWith(prefix)) continue;
      this.objects.delete(key);
      this.removed.delete(key);
    }
  }

  /** Every unfinished upload in parts: its key, and each part that arrived. */
  readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer>; signed: Map<number, number> }>();

  async startUpload(key: string): Promise<string> {
    const id = `u${++this.made}`;
    this.uploads.set(id, { key, parts: new Map(), signed: new Map() });
    return id;
  }

  async partLink(key: string, uploadId: string, part: number, bytes: number, seconds: number): Promise<string> {
    const upload = this.uploads.get(uploadId);
    if (!upload || upload.key !== key) throw new Error(`no upload ${uploadId} of ${key}`);
    upload.signed.set(part, bytes);
    return `memory://${uploadId}/${part}?bytes=${bytes}&seconds=${seconds}`;
  }

  /** What a client's `PUT` to a part link does: refused (403, as S3 does) unless `partLink` signed that part, for that length. */
  sendPart(link: string, bytes: Buffer): number {
    const found = /^memory:\/\/([^/]+)\/(\d+)\?bytes=(\d+)/.exec(link);
    const upload = found ? this.uploads.get(found[1]!) : undefined;
    const length = found ? Number(found[3]) : -1;
    if (!found || !upload || upload.signed.get(Number(found[2])) !== length || length !== bytes.byteLength) return 403;
    upload.parts.set(Number(found[2]), Buffer.from(bytes));
    return 200;
  }

  async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
    const upload = this.uploads.get(uploadId);
    if (!upload || upload.key !== key) throw new Error(`no upload ${uploadId} of ${key}`);
    return [...upload.parts].sort(([a], [b]) => a - b).map(([part, bytes]) => ({ part, bytes: bytes.byteLength, etag: `"e${part}"` }));
  }

  async completeUpload(key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<{ version: string | null }> {
    const upload = this.uploads.get(uploadId);
    if (!upload || upload.key !== key) throw new Error(`no upload ${uploadId} of ${key}`);
    this.uploads.delete(uploadId);
    return this.put(key, Buffer.concat(parts.map((one) => upload.parts.get(one.part)!)));
  }

  async abortUpload(key: string, uploadId: string): Promise<void> {
    if (this.uploads.get(uploadId)?.key === key) this.uploads.delete(uploadId);
  }

  /** The keys of the objects that are there, in the order they were first put. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}

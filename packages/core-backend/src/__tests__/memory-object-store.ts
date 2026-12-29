import type { ObjectStore } from '../modules/file-storage/index.js';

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

  async put(key: string, bytes: Buffer): Promise<{ version: string | null }> {
    const version = this.keepsVersions ? `v${++this.made}` : null;
    const kept = { version, bytes: Buffer.from(bytes) };
    this.objects.set(key, this.keepsVersions ? [...(this.objects.get(key) ?? []), kept] : [kept]);
    this.removed.delete(key);
    return { version };
  }

  /** How many bytes of a `putFrom` were held at once, at the most: a test's proof that a file was not gathered whole. */
  mostHeld = 0;

  async putFrom(key: string, body: AsyncIterable<Uint8Array>, size: number): Promise<{ version: string | null }> {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      this.mostHeld = Math.max(this.mostHeld, chunk.byteLength);
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.byteLength !== size) throw new Error(`${bytes.byteLength} bytes came for ${key}, and ${size} were announced`);
    return this.put(key, bytes);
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

  /** The keys of the objects that are there, in the order they were first put. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}

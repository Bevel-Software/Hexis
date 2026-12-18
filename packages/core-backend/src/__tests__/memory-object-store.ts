import type { ObjectStore } from '../modules/file-storage/index.js';

/**
 * A bucket held in memory, for tests of the file storage: one that keeps
 * versions as S3 does (each put of a key is a new version, read by its id),
 * or one that keeps none (a put replaces what is there).
 */
export class MemoryObjectStore implements ObjectStore {
  /** Every version of every object, oldest first; one entry per key in a bucket that keeps none. */
  readonly objects = new Map<string, Array<{ version: string | null; bytes: Buffer }>>();
  private made = 0;

  constructor(private readonly keepsVersions: boolean) {}

  async put(key: string, bytes: Buffer): Promise<{ version: string | null }> {
    const version = this.keepsVersions ? `v${++this.made}` : null;
    const kept = { version, bytes: Buffer.from(bytes) };
    this.objects.set(key, this.keepsVersions ? [...(this.objects.get(key) ?? []), kept] : [kept]);
    return { version };
  }

  async get(key: string, version: string | null, first?: number): Promise<Buffer | null> {
    const versions = this.objects.get(key) ?? [];
    const found = version === null ? versions[versions.length - 1] : versions.find((one) => one.version === version);
    if (!found) return null;
    return first === undefined ? found.bytes : found.bytes.subarray(0, first);
  }

  async remove(key: string): Promise<void> {
    this.objects.delete(key);
  }

  /** The keys of the objects that are there, in the order they were first put. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}

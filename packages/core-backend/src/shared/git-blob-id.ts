import { createHash } from 'node:crypto';

/**
 * The id git gives a file's content (its blob): the SHA-1 of `blob <length>`,
 * a NUL and the bytes. Computed here so that what a node holds can be
 * compared with what a commit holds without asking git to hash it.
 */
export function gitBlobIdOf(content: string | Uint8Array): string {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

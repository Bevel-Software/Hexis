import { gitBlobSha } from './git-blob-sha.js';

/**
 * The id git gives a file's content (its blob), as `git hash-object` computes
 * it in a SHA-1 repository. Computed so that what a node holds can be
 * compared with what a commit holds without asking git to hash it; the blob
 * header is built in one place only, `gitBlobSha`.
 */
export function gitBlobIdOf(content: string | Uint8Array): string {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  return gitBlobSha(bytes);
}

import { createHash } from 'node:crypto';

/**
 * The marketplace folder digest (the delivery wire contract): over every file
 * under `folder`, keyed by its POSIX path RELATIVE to `folder`, sorted with
 * JavaScript's default string ordering, hashed as
 * `<relative path>\0<sha256 hex of file bytes>\n`, UTF-8, prefixed `sha256:`.
 *
 * The root folder's own name is not part of the digest, so the same folder
 * hashes the same wherever it sits. Two homes, one algorithm: the compiler
 * hashes its virtual tree when it writes the marketplace index, and the
 * marketplace repo service hashes what it reads out of git when it serves a
 * folder. A digest that ever disagreed between the two would be a client
 * rejecting good content.
 *
 * `files` entries are `[repo-relative POSIX path, bytes]`; anything not under
 * `folder/` is ignored, so callers may pass a whole tree.
 */
export function folderDigest(files: Iterable<[string, Buffer]>, folder: string): string {
  const prefix = folder.endsWith('/') ? folder : `${folder}/`;
  const under: Array<[string, Buffer]> = [];
  for (const [p, bytes] of files) {
    if (p.startsWith(prefix)) under.push([p.slice(prefix.length), bytes]);
  }
  // Default string ordering, as the contract pins it: `<`/`>` on UTF-16 code
  // units, not `localeCompare`, which varies with the host locale.
  under.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const [rel, bytes] of under) {
    const fileDigest = createHash('sha256').update(bytes).digest('hex');
    hash.update(`${rel}\0${fileDigest}\n`, 'utf-8');
  }
  return `sha256:${hash.digest('hex')}`;
}

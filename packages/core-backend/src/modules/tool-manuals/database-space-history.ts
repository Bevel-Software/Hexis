import type { INodeVersionStore, NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from '../space-files/index.js';

/**
 * Since when a file of a space kept in the database has said what `holds`
 * tests, without a break, in milliseconds. Null when the file is not there or
 * does not say it now.
 *
 * This is the `heldSince` of `ToolManualHistorySource` for a space that has
 * no repository: where git's history dates a claim in a repository, the
 * versions the space keeps of the file date it here. A version says what the
 * file was until the save that replaced it, so the claim starts at the save
 * that first wrote text `holds` accepts and that no later text broke.
 * Versions older than the retention are gone: the claim then starts at the
 * oldest one kept, which can only make it later, never earlier.
 *
 * The answer is a time. A file of a repository is dated by its place in that
 * repository's history, a small number, which sorts before any time: so a
 * manual kept in a repository keeps a name against one kept in the database.
 */
export async function heldSinceInDatabaseSpace(
  deps: { files: Pick<SpaceFiles, 'at'>; versions: Pick<INodeVersionStore, 'list' | 'get'> },
  spaceId: string,
  inside: string,
  holds: (content: string) => boolean,
): Promise<number | null> {
  const node: NodeRecord | null = await deps.files.at(spaceId, inside);
  if (!node || node.content === null || !holds(node.content)) return null;
  const versions = await deps.versions.list(node.id);
  // Newest first. What the file holds now, it has held since the newest save.
  // A file brought back after a deletion holds it since it came back: the name was free while it was gone.
  let since = versions[0]?.deleted ? node.updatedAt : (versions[0]?.savedAt ?? node.createdAt);
  for (const [k, summary] of versions.entries()) {
    const earlier = summary.deleted ? null : await deps.versions.get(node.id, summary.version);
    if (!earlier || earlier.content === null || !holds(earlier.content)) break;
    // Before the oldest version kept, only the file's first is known to have been there since the file was made.
    // A deletion before this version frees the name: the claim then starts no earlier than this version's own save.
    since = versions[k + 1]?.deleted
      ? summary.savedAt
      : (versions[k + 1]?.savedAt ?? (summary.version === 1 ? node.createdAt : summary.savedAt));
  }
  return since.getTime();
}

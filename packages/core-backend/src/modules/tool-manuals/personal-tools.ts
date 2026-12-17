import type { INodeVersionStore, NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from '../space-files/index.js';
import type { SpaceView } from '../spaces/index.js';

/**
 * The `.tool` files of the personal Skills & Tools spaces (D121).
 *
 * A personal space is kept in the database and has no repository, so the
 * catalogue's walk of the repositories never meets its files. They are read
 * here and joined to the same scan, so one catalogue answers for every tool:
 * one set of names, one rule for a name two manuals claim.
 *
 * A personal space holds no plugin, so it declares no MCP server: only
 * `.tool` files.
 *
 * Who may read a manual is not decided here. A manual's path is judged as
 * every catalogue path is, by the rules of the space that holds it, and a
 * personal space's rules name its owner alone.
 */

/** One `.tool` file of a personal space. */
export interface PersonalToolFile {
  /** The space that holds it. */
  readonly space: SpaceView;
  /** Its path inside the space. */
  readonly inside: string;
  readonly content: string;
}

export interface PersonalToolsDeps {
  /** The live spaces, as the directory holds them. */
  spaces(): readonly SpaceView[];
  files: Pick<SpaceFiles, 'filesBelow' | 'at'>;
  versions: Pick<INodeVersionStore, 'list' | 'get'>;
}

const isToolFile = (name: string): boolean => name.toLowerCase().endsWith('.tool');

export class PersonalTools {
  constructor(private readonly deps: PersonalToolsDeps) {}

  private spaces(): SpaceView[] {
    return this.deps
      .spaces()
      .filter((space) => space.app === 'skills' && space.kind === 'personal' && space.repositoryKey === null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Every `.tool` file of every personal Skills & Tools space, by space name and then by path. */
  async files(): Promise<PersonalToolFile[]> {
    const out: PersonalToolFile[] = [];
    for (const space of this.spaces()) {
      for (const node of await this.deps.files.filesBelow(space.id, '')) {
        if (node.path === null || node.content === null || !isToolFile(node.name)) continue;
        out.push({ space, inside: node.path, content: node.content });
      }
    }
    return out;
  }

  /**
   * Whose a catalogue path is, when it is in a personal space: a key that is
   * the same for every file of one person's space, and no other's. Null for
   * a path in no personal space.
   */
  ownerOf(cataloguePath: string): string | null {
    const at = this.placeOf(cataloguePath);
    return at === null ? null : `space:${at.space.id}`;
  }

  /**
   * Since when the file at a catalogue path has said what `holds` tests,
   * without a break, in milliseconds. Null when the file is not there or does
   * not say it now.
   *
   * Read from the versions the space keeps of the file. A version says what
   * the file was until the save that replaced it, so the claim starts at the
   * save that first wrote text `holds` accepts and that no later text broke.
   * Versions older than the retention are gone: the claim then starts at the
   * oldest one kept, which can only make it later, never earlier.
   */
  async heldSince(cataloguePath: string, holds: (content: string) => boolean): Promise<number | null> {
    const at = this.placeOf(cataloguePath);
    if (at === null) return null;
    const node: NodeRecord | null = await this.deps.files.at(at.space.id, at.inside);
    if (!node || node.content === null || !holds(node.content)) return null;
    const versions = await this.deps.versions.list(node.id);
    // Newest first. What the file holds now, it has held since the newest save.
    let since = versions[0]?.savedAt ?? node.createdAt;
    for (const [k, summary] of versions.entries()) {
      const earlier = summary.deleted ? null : await this.deps.versions.get(node.id, summary.version);
      if (!earlier || earlier.content === null || !holds(earlier.content)) break;
      // Before the oldest version kept, only the file's first is known to have been there since the file was made.
      since = versions[k + 1]?.savedAt ?? (summary.version === 1 ? node.createdAt : summary.savedAt);
    }
    return since.getTime();
  }

  private placeOf(cataloguePath: string): { space: SpaceView; inside: string } | null {
    const slash = cataloguePath.indexOf('/');
    const first = (slash < 0 ? cataloguePath : cataloguePath.slice(0, slash)).toLowerCase();
    const space = this.spaces().find((candidate) => candidate.name.toLowerCase() === first);
    return space ? { space, inside: slash < 0 ? '' : cataloguePath.slice(slash + 1) } : null;
  }
}

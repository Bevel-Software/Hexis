import type { IFsProbe, ITreeWalker } from '../../shared/fs.contract.js';
import type { KbContext } from '../../shared/kb-context.js';
import { databaseSpaceRef, homeKeyOf, workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { ISpaceDirectory } from './space-directory.js';
import { spacePathOf, type SpaceView } from './space-paths.js';

/**
 * Where released content is kept, for the catalogues of the Skills & Tools
 * app (skills, tools, plugins).
 *
 * A catalogue hands out paths as an agent passes them to the file tools:
 * `<Space>/<rest>`. The item lives on the default branch of its space's
 * repository, at a path from that repository's root, and its access is
 * judged there. This is the one place a catalogue path is turned into that
 * workspace and path, so no reader judges an item in the wrong repository.
 */

/** Where one released catalogue path is kept and judged. */
export interface ReleasedPlace {
  /** The default-branch workspace of the repository that holds it; for a space kept in the database, the space's own workspace (`databaseSpaceRef`). */
  readonly wsId: string;
  /** That default branch, as a branch reference; for a space kept in the database, its one branch, spelled as `wsId`. */
  readonly branch: string;
  /** The path from that repository's root. */
  readonly path: string;
  /** The space that holds it; null for a path in no space. */
  readonly space: SpaceView | null;
}

/** A space of the Skills & Tools app, with where its released content is read. */
export interface SkillsSpace {
  readonly space: SpaceView;
  /**
   * The key of where its files are (`homeKeyOf`): its repository's, or its
   * own when it is kept in the database. Spaces with one home are read in
   * one tree.
   */
  readonly homeKey: string;
  /** The branch its released content is read on, as a branch reference: its repository's default branch, or its own one branch. */
  readonly branch: string;
  readonly wsId: string;
  /** The catalogue path of a path from the root of its home (the repository's, or the space's own). */
  outward(homePath: string): string;
}

export class ReleasedPlaces {
  constructor(
    private readonly kb: Pick<KbContext, 'defaultBranchOfRepository'>,
    private readonly directory: Pick<ISpaceDirectory, 'spaces' | 'resolve' | 'byId'>,
  ) {}

  of(path: string): ReleasedPlace {
    // No branch named: the default branch of whichever repository the path's space is in.
    const branch = '';
    try {
      const address = this.directory.resolve(branch, path);
      return { wsId: workspaceIdForBranch(address.branch), branch: address.branch, path: address.path, space: address.space };
    } catch {
      return { wsId: workspaceIdForBranch(branch), branch, path, space: null };
    }
  }

  /**
   * One question about one catalogue path, asked in the workspace that holds
   * it, with its path there. A repository that cannot be asked (not on this
   * disk yet) answers `otherwise`: the closed answer.
   */
  async ask<T>(path: string, question: (wsId: string, repositoryPath: string) => Promise<T>, otherwise: T): Promise<T> {
    const place = this.of(path);
    return question(place.wsId, place.path).catch(() => otherwise);
  }

  /**
   * One verdict per catalogue path, each asked in the workspace that holds
   * the path, with its path there. A repository that cannot be asked (not on
   * this disk yet) leaves its paths out of the answer: a caller that reads
   * with `=== true` then fails closed.
   */
  async judge<T>(
    paths: readonly string[],
    ask: (wsId: string, repositoryPaths: string[]) => Promise<Map<string, T>>,
  ): Promise<Map<string, T>> {
    const groups = new Map<string, Array<{ given: string; path: string }>>();
    for (const given of new Set(paths)) {
      const place = this.of(given);
      groups.set(place.wsId, [...(groups.get(place.wsId) ?? []), { given, path: place.path }]);
    }
    const out = new Map<string, T>();
    await Promise.all(
      [...groups].map(async ([wsId, items]) => {
        let answers: Map<string, T>;
        try {
          answers = await ask(wsId, [...new Set(items.map((item) => item.path))]);
        } catch {
          return;
        }
        for (const item of items) {
          const verdict = answers.get(item.path);
          if (verdict !== undefined) out.set(item.given, verdict);
        }
      }),
    );
    return out;
  }

  /**
   * The Skills & Tools spaces, the shared ones by name and then the
   * personal ones by name; of one home when asked (a
   * repository's key, or a database space's own). Every space is here,
   * wherever its files are kept: a space kept in the database is read on its
   * one branch, as a space of a repository is read on the default branch.
   * A space whose repository has no default branch known yet is left out.
   */
  skillsSpaces(homeKey?: string): SkillsSpace[] {
    const out: SkillsSpace[] = [];
    for (const space of this.directory.spaces('skills')) {
      const home = homeKeyOf(space);
      if (homeKey !== undefined && home !== homeKey) continue;
      const key = space.repositoryKey;
      const branch = key === null ? databaseSpaceRef(space.id) : this.kb.defaultBranchOfRepository(key);
      if (!branch) continue;
      out.push({
        space,
        homeKey: home,
        branch,
        wsId: workspaceIdForBranch(branch),
        outward: (homePath) => (key === null ? (homePath === '' ? space.name : `${space.name}/${homePath}`) : (spacePathOf([space], key, homePath) ?? homePath)),
      });
    }
    // Shared spaces first: where one name is in a shared space and in a
    // personal one, every reader that keeps the first keeps the shared one.
    const rank = (s: SkillsSpace) => (s.space.kind === 'personal' ? 1 : 0);
    return out.sort((a, b) => rank(a) - rank(b) || a.space.name.localeCompare(b.space.name));
  }

  /** Whether a catalogue path is in the space with this id. An id no live space has matches nothing. */
  inSpace(spaceId: string): (path: string) => boolean {
    if (!this.directory.byId(spaceId)) return () => false;
    return (path) => this.of(path).space?.id === spaceId;
  }
}

/** What a route or tool asks about a catalogue path. */
export type CataloguePlaces = Pick<ReleasedPlaces, 'ask' | 'judge' | 'inSpace'>;

/** The files of a branch held with no working copy, as the workspace service reads them. */
export interface StoreTreeFiles extends ITreeWalker, IFsProbe {
  readBytes(p: string): Promise<Buffer>;
  linkAlong(p: string): Promise<boolean>;
}

/** The part of the workspace service that opens a branch to be read. */
export interface TreeOpener {
  openForReading(branch: string): Promise<{ id: string }>;
  readPlaceOf(workspaceId: string): Promise<{ repoDir: string; store: { files: StoreTreeFiles } | null }>;
  /**
   * A default branch's files as its spaces' nodes hold them (build note 22),
   * or null for a draft. Absent: every branch is read as `readPlaceOf` says.
   */
  defaultBranchFiles?(workspaceId: string, repoDir: string): StoreTreeFiles | null;
}

/** One branch opened to be read. */
export interface OpenedTree {
  readonly wsId: string;
  /** The repository folder: paths below it name the branch's files, whether or not a working copy is there. */
  readonly repoDir: string;
  /** For a branch with no working copy: its files at one commit. Null when the working copy is read. */
  readonly store: StoreTreeFiles | null;
}

/** Open a branch to be read, making no working copy for one that is read from the repository. */
export async function openTree(workspace: TreeOpener, branch: string): Promise<OpenedTree> {
  const wsId = (await workspace.openForReading(branch)).id;
  const place = await workspace.readPlaceOf(wsId);
  // A default branch is read from its nodes: what a catalogue lists is what was last written, before git has it.
  const nodes = workspace.defaultBranchFiles?.(wsId, place.repoDir) ?? null;
  return { wsId, repoDir: place.repoDir, store: nodes ?? place.store?.files ?? null };
}

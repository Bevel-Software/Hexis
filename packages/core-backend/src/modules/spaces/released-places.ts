import type { IFsProbe, ITreeWalker } from '../../shared/fs.contract.js';
import type { KbContext } from '../../shared/kb-context.js';
import { PRIMARY_REPOSITORY_KEY, workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { ISpaceDirectory } from './space-directory.js';
import { spacePathOf, type SpaceView } from './space-paths.js';

/**
 * Where released content is kept, for the catalogues of the Skills & Tools
 * app (skills, tools, plugins).
 *
 * A catalogue hands out paths as an agent passes them to the file tools:
 * `<Space>/<rest>`. For the first repository that is the repository path, as
 * it always was. For a space in a repository of its own, the item lives on
 * that repository's default branch, at a path from its root, and its access
 * is judged there. This is the one place a catalogue path is turned into
 * that workspace and path, so no reader judges an item in the wrong
 * repository.
 */

/** Where one released catalogue path is kept and judged. */
export interface ReleasedPlace {
  /** The default-branch workspace of the repository that holds it. */
  readonly wsId: string;
  /** That default branch, as a branch reference. */
  readonly branch: string;
  /** The path from that repository's root. */
  readonly path: string;
  /** Whether it is in the first repository, where the write flows of the app work. */
  readonly first: boolean;
  /** The space that holds it; null for a path of the first repository outside every space. */
  readonly space: SpaceView | null;
}

/** A space of the Skills & Tools app kept in a repository other than the first. */
export interface SkillsSpaceElsewhere {
  readonly space: SpaceView & { readonly repositoryKey: string };
  /** The branch its released content is read on, as a branch reference. */
  readonly branch: string;
  readonly wsId: string;
  /** The catalogue path of a path from the repository's root. */
  outward(repositoryPath: string): string;
}

export class ReleasedPlaces {
  constructor(
    private readonly kb: Pick<KbContext, 'defaultBranch' | 'defaultBranchOfRepository'>,
    /** Absent: a deployment with one repository, where every path is its own. */
    private readonly directory?: Pick<ISpaceDirectory, 'spaces' | 'resolve' | 'byId'>,
  ) {}

  of(path: string): ReleasedPlace {
    const branch = this.kb.defaultBranch;
    const first: ReleasedPlace = { wsId: workspaceIdForBranch(branch), branch, path, first: true, space: null };
    if (!this.directory) return first;
    let address;
    try {
      address = this.directory.resolve(branch, path);
    } catch {
      return first;
    }
    // A first-repository path is answered as it came: a space there is its folder.
    if (address.repositoryKey === null || address.repositoryKey === PRIMARY_REPOSITORY_KEY) return { ...first, space: address.space };
    return { wsId: workspaceIdForBranch(address.branch), branch: address.branch, path: address.path, first: false, space: address.space };
  }

  /** Whether a catalogue path is the first repository's, where the write flows of the app work. */
  isFirst(path: string): boolean {
    return this.of(path).first;
  }

  /**
   * One question about one catalogue path, asked in the workspace that holds
   * it, with its path there. A repository other than the first that cannot
   * be asked (not on this disk yet) answers `otherwise`: the closed answer.
   */
  async ask<T>(path: string, question: (wsId: string, repositoryPath: string) => Promise<T>, otherwise: T): Promise<T> {
    const place = this.of(path);
    if (place.first) return question(place.wsId, place.path);
    return question(place.wsId, place.path).catch(() => otherwise);
  }

  /**
   * One verdict per catalogue path, each asked in the workspace that holds
   * the path, with its path there. A repository other than the first that
   * cannot be asked (not on this disk yet) leaves its paths out of the
   * answer: a caller that reads with `=== true` then fails closed.
   */
  async judge<T>(
    paths: readonly string[],
    ask: (wsId: string, repositoryPaths: string[]) => Promise<Map<string, T>>,
  ): Promise<Map<string, T>> {
    const groups = new Map<string, { first: boolean; items: Array<{ given: string; path: string }> }>();
    for (const given of new Set(paths)) {
      const place = this.of(given);
      const group = groups.get(place.wsId) ?? { first: place.first, items: [] };
      group.items.push({ given, path: place.path });
      groups.set(place.wsId, group);
    }
    const out = new Map<string, T>();
    await Promise.all(
      [...groups].map(async ([wsId, group]) => {
        let answers: Map<string, T>;
        try {
          answers = await ask(wsId, [...new Set(group.items.map((item) => item.path))]);
        } catch (err) {
          if (group.first) throw err;
          return;
        }
        for (const item of group.items) {
          const verdict = answers.get(item.path);
          if (verdict !== undefined) out.set(item.given, verdict);
        }
      }),
    );
    return out;
  }

  /**
   * The Skills & Tools spaces kept outside the first repository, by name; of
   * one repository when asked. A space with no repository, or whose
   * repository has no default branch known yet, is left out.
   */
  skillsSpacesElsewhere(repositoryKey?: string): SkillsSpaceElsewhere[] {
    const out: SkillsSpaceElsewhere[] = [];
    for (const space of this.directory?.spaces('skills') ?? []) {
      const key = space.repositoryKey;
      if (key === null || key === PRIMARY_REPOSITORY_KEY) continue;
      if (repositoryKey !== undefined && key !== repositoryKey) continue;
      const branch = this.kb.defaultBranchOfRepository(key);
      if (!branch) continue;
      out.push({
        space: { ...space, repositoryKey: key },
        branch,
        wsId: workspaceIdForBranch(branch),
        outward: (repositoryPath) => spacePathOf([space], key, repositoryPath) ?? repositoryPath,
      });
    }
    return out.sort((a, b) => a.space.name.localeCompare(b.space.name));
  }

  /** Whether a catalogue path is in the space with this id. An id no live space has matches nothing. */
  inSpace(spaceId: string): (path: string) => boolean {
    if (!this.directory?.byId(spaceId)) return () => false;
    return (path) => this.of(path).space?.id === spaceId;
  }
}

/** What a route or tool asks about a catalogue path. */
export type CataloguePlaces = Pick<ReleasedPlaces, 'ask' | 'judge' | 'inSpace' | 'isFirst'>;

/**
 * The places of a deployment whose every catalogue path is the first
 * repository's: what a reader uses until it is handed the spaces.
 */
export function placesOfFirstRepository(defaultWorkspaceId: () => string): CataloguePlaces {
  return {
    ask: (path, question) => question(defaultWorkspaceId(), path),
    judge: (paths, ask) => ask(defaultWorkspaceId(), [...new Set(paths)]),
    inSpace: () => () => false,
    isFirst: () => true,
  };
}

/** The files of a branch held with no working copy, as the workspace service reads them. */
export interface StoreTreeFiles extends ITreeWalker, IFsProbe {
  readBytes(p: string): Promise<Buffer>;
  linkAlong(p: string): Promise<boolean>;
}

/** The part of the workspace service that opens a branch to be read. */
export interface TreeOpener {
  openForReading(branch: string): Promise<{ id: string }>;
  readPlaceOf(workspaceId: string): Promise<{ repoDir: string; store: { files: StoreTreeFiles } | null }>;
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
  return { wsId, repoDir: place.repoDir, store: place.store?.files ?? null };
}

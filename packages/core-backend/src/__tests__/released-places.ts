import { DEFAULT_KB_LAYOUT, type KbLayout } from '@bevel-software/platform-shared';
import { join } from 'node:path';
import { PRIMARY_REPOSITORY_KEY, workspaceIdForBranch } from '../shared/workspace-id.js';
import {
  ReleasedPlaces,
  resolveSpacePath,
  spaceHolding,
  spacePathOf,
  type DefaultBranches,
  type ISpaceDirectory,
  type SpaceView,
} from '../modules/spaces/index.js';

/**
 * The spaces a deployment that had one repository starts with: one space per
 * top folder of that repository, the Skills & Tools ones being the skills
 * and plugins folders. For a suite that builds a catalogue (skills, tools,
 * plugins) the way the composition root does, over the real `ReleasedPlaces`.
 */
export function firstRepositorySpaces(layout: Pick<KbLayout, 'knowledgeBaseDir' | 'skillsDir' | 'pluginsDir'> = DEFAULT_KB_LAYOUT): SpaceView[] {
  const space = (app: SpaceView['app'], folder: string): SpaceView => ({
    id: `space-${folder}`,
    app,
    name: folder,
    kind: 'space',
    repositoryKey: PRIMARY_REPOSITORY_KEY,
    folder,
    formerNames: [],
  });
  return [space('knowledge', layout.knowledgeBaseDir), space('skills', layout.skillsDir), space('skills', layout.pluginsDir)];
}

/** A space directory over a fixed list of spaces: what `SpaceDirectory` answers once it has read them. */
export function fixedSpaceDirectory(defaults: DefaultBranches, spaces: readonly SpaceView[]): Pick<ISpaceDirectory, 'spaces' | 'resolve' | 'byId' | 'spacePathOf' | 'spaceHolding'> {
  return {
    spaces: (app) => (app ? spaces.filter((s) => s.app === app) : spaces),
    byId: (id) => spaces.find((s) => s.id === id) ?? null,
    resolve: (branch, path) => resolveSpacePath(spaces, defaults, branch, path),
    spacePathOf: (key, path) => spacePathOf(spaces, key, path),
    spaceHolding: (key, path) => spaceHolding(spaces, key, path),
  };
}

/**
 * A workspace stand-in that has working copies only, given the two reads a
 * catalogue opens a branch with, when it does not have them already: a
 * branch opens as its workspace, and is read from its working copy.
 */
export function withWorkingCopyReads<W extends object>(workspace: W, kbDirName: string): W {
  const ws = workspace as W & {
    getOrCreateForBranch?: (branch: string) => Promise<{ id: string }>;
    getWorkspacePath?: (id: string) => Promise<string>;
    openForReading?: unknown;
    readPlaceOf?: unknown;
  };
  if (ws.openForReading && ws.readPlaceOf) return workspace;
  return Object.assign(Object.create(ws) as W, {
    openForReading: ws.openForReading ?? (async (branch: string) => (ws.getOrCreateForBranch ? ws.getOrCreateForBranch(branch) : { id: workspaceIdForBranch(branch) })),
    readPlaceOf:
      ws.readPlaceOf ??
      (async (id: string) => ({ repoDir: join(ws.getWorkspacePath ? await ws.getWorkspacePath(id) : id, kbDirName), store: null })),
  });
}

/** A catalogue told where its spaces are, as the composition root tells it. */
export function withSpaces<T extends { setSpaces(places: ReleasedPlaces): void }>(
  catalogue: T,
  kb: Parameters<typeof releasedPlacesOf>[0],
  spaces?: readonly SpaceView[],
): T {
  catalogue.setSpaces(releasedPlacesOf(kb, spaces));
  return catalogue;
}

/**
 * A Skills & Tools space kept in a second repository: the context is told
 * the repository and its default branch, as the repository registry tells
 * it. Its branch reference is `~<key>~<branch>`, so a workspace stand-in
 * that keeps one folder per workspace id keeps its files apart.
 */
export function secondRepositorySpace(
  kb: { applyRepositories(defaults: ReadonlyMap<string, string>): void },
  opts: { name: string; folder?: string; key?: string; branch?: string; app?: SpaceView['app'] },
): SpaceView {
  const key = opts.key ?? 'second';
  kb.applyRepositories(new Map([[key, opts.branch ?? 'main']]));
  return {
    id: `space-${key}-${opts.name}`,
    app: opts.app ?? 'skills',
    name: opts.name,
    kind: 'space',
    repositoryKey: key,
    folder: opts.folder ?? '',
    formerNames: [],
  };
}

/** The real places over these spaces; the first repository's by default. */
export function releasedPlacesOf(
  kb: DefaultBranches & { layout?: Pick<KbLayout, 'knowledgeBaseDir' | 'skillsDir' | 'pluginsDir'> },
  spaces: readonly SpaceView[] = firstRepositorySpaces(kb.layout),
): ReleasedPlaces {
  return new ReleasedPlaces(kb, fixedSpaceDirectory(kb, spaces));
}

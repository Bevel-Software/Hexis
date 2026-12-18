import type { IRepositoryStore } from '../repositories/index.js';
import type { ISpaceStore } from '../spaces/index.js';
import type { ProjectedSpace } from './node-projection.js';

/** The live spaces that have a repository, read from the two stores as they are now. */
export async function projectedSpaces(
  spaces: Pick<ISpaceStore, 'list'>,
  repositories: Pick<IRepositoryStore, 'list'>,
): Promise<ProjectedSpace[]> {
  const [records, all] = await Promise.all([spaces.list(), repositories.list()]);
  const byId = new Map(all.map((repository) => [repository.id, repository]));
  return records.flatMap((space) => {
    const repository = space.repositoryId ? byId.get(space.repositoryId) : undefined;
    if (!repository) return [];
    return [
      {
        id: space.id,
        folder: space.folder,
        repositoryKey: repository.key,
        gitBranch: repository.defaultBranch,
        nodesCommit: space.nodesCommit,
      },
    ];
  });
}

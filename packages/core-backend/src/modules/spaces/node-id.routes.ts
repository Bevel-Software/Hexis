import express from 'express';
import { sendError } from '../access/index.js';
import type { INodeStore } from '../nodes/index.js';
import { branchForWorkspaceId, repositoryKeyOfBranch } from '../../shared/workspace-id.js';
import type { ISpaceDirectory } from './space-directory.js';
import '../auth/index.js'; // Express Request augmentation

export interface NodeIdRoutesDeps {
  nodes: Pick<INodeStore, 'byPublicId' | 'byPath'>;
  spaces: Pick<ISpaceDirectory, 'byId' | 'spaceHolding'>;
  /** The folder of a workspace that holds the repository: the first part of every workspace path. */
  kbDirName: () => string;
  /** Whether this person may read the file at this path of the repository, on this branch. */
  canRead: (workspaceId: string, userEmail: string, repositoryPath: string) => Promise<boolean>;
}

/**
 * The id a file declares for itself, and the file an id names.
 *
 *   GET /workspace/:id/resolve-id/:nodeId    the workspace path of the file with this id
 *   GET /workspace/:id/resolve-path?path=    the id of the file at this workspace path
 *
 * People link to a file by its id, so a link survives a rename and a move
 * (D77), and an address shows the id (D94). Both questions are answered from
 * the nodes, which hold every file of every space's default branch with the
 * id its frontmatter declares. So an id is found for a file that is on the
 * default branch; a file that exists only in a draft has none yet.
 *
 * `:id` names the branch the person is on. A file is answered only for a
 * branch of the repository its space is in, since the path that comes back
 * is a path of that repository. Both routes answer 404 for what the person
 * may not read, as for what is not there: an id must not say that a file
 * exists.
 */
export function createNodeIdRoutes(deps: NodeIdRoutesDeps): express.Router {
  const router = express.Router();
  const notFound = (res: express.Response) => res.status(404).json({ error: 'Not found' });

  router.get('/workspace/:id/resolve-id/:nodeId', async (req, res) => {
    try {
      if (!req.userEmail) return void res.status(401).json({ error: 'Unauthenticated' });
      const node = await deps.nodes.byPublicId(req.params.nodeId);
      const space = node?.spaceId ? deps.spaces.byId(node.spaceId) : null;
      if (!node || node.path === null || !space || space.repositoryKey === null) return void notFound(res);
      if (repositoryKeyOfBranch(branchForWorkspaceId(req.params.id)) !== space.repositoryKey) return void notFound(res);
      const repositoryPath = space.folder ? `${space.folder}/${node.path}` : node.path;
      if (!(await deps.canRead(req.params.id, req.userEmail, repositoryPath))) return void notFound(res);
      res.json({ workspacePath: `${deps.kbDirName()}/${repositoryPath}` });
    } catch (err) {
      sendError(res, err, 'node ids');
    }
  });

  router.get('/workspace/:id/resolve-path', async (req, res) => {
    try {
      if (!req.userEmail) return void res.status(401).json({ error: 'Unauthenticated' });
      const asked = typeof req.query.path === 'string' ? req.query.path : '';
      const prefix = `${deps.kbDirName()}/`;
      if (!asked.startsWith(prefix)) return void notFound(res);
      const repositoryPath = asked.slice(prefix.length);
      const space = deps.spaces.spaceHolding(repositoryKeyOfBranch(branchForWorkspaceId(req.params.id)), repositoryPath);
      if (!space) return void notFound(res);
      const inside = space.folder ? repositoryPath.slice(space.folder.length + 1) : repositoryPath;
      const node = inside ? await deps.nodes.byPath(space.id, inside) : null;
      if (!node?.publicId) return void notFound(res);
      if (!(await deps.canRead(req.params.id, req.userEmail, repositoryPath))) return void notFound(res);
      res.json({ id: node.publicId });
    } catch (err) {
      sendError(res, err, 'node ids');
    }
  });

  return router;
}

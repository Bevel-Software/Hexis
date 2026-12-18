import express from 'express';
import { databaseSpaceRef } from '../../shared/workspace-id.js';
import { sendError, type IAccessControl } from '../access/index.js';
import type { NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from './space-files.js';
import '../auth/index.js'; // Express Request augmentation

export interface SpaceFilesRoutesDeps {
  files: Pick<SpaceFiles, 'removed' | 'bringBack'>;
  /** The live spaces, as the directory holds them. */
  spaces(): ReadonlyArray<{ readonly id: string; readonly repositoryKey: string | null }>;
  access: Pick<IAccessControl, 'readsWithin' | 'canWriteBatch'>;
}

/**
 * The deleted files of a space kept in the database, for the app. A space in
 * a repository has them in its git history. Everything else in such a space
 * is read and changed through the routes of every space.
 *
 *   GET  /:id/removed                    the files that can still be brought back, last deleted first
 *   POST /:id/removed/:nodeId/restore    bring one back, where it was and with its versions
 *
 * A person is answered the files at places they may write. A space they may
 * read nothing in answers 404, as one that does not exist.
 */
export function createSpaceFilesRoutes(deps: SpaceFilesRoutesDeps): express.Router {
  const router = express.Router();

  /** The deleted files this person may bring back; null when there is no such space for them. */
  async function removedFor(spaceId: string, userEmail: string | undefined): Promise<NodeRecord[] | null> {
    const space = deps.spaces().find((candidate) => candidate.id === spaceId && candidate.repositoryKey === null);
    if (!space || !userEmail || !(await deps.access.readsWithin(userEmail, space.id))) return null;
    const removed = (await deps.files.removed(space.id)).filter((node) => node.path !== null);
    const writable = await deps.access.canWriteBatch(databaseSpaceRef(space.id), userEmail, removed.map((node) => node.path!));
    return removed.filter((node) => writable.get(node.path!) === true);
  }

  const route =
    (handler: (removed: NodeRecord[], req: express.Request, res: express.Response) => Promise<void>) =>
    async (req: express.Request, res: express.Response): Promise<void> => {
      try {
        const removed = await removedFor(String(req.params.id ?? ''), req.userEmail);
        if (removed) await handler(removed, req, res);
        else res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
      } catch (err) {
        sendError(res, err, 'space-files');
      }
    };

  router.get('/:id/removed', route(async (removed, _req, res) => {
    res.json({ removed: removed.map((node) => ({ id: node.id, path: node.path, name: node.name, removedAt: node.deletedAt })) });
  }));

  router.post('/:id/removed/:nodeId/restore', route(async (removed, req, res) => {
    const node = removed.find((candidate) => candidate.id === req.params.nodeId);
    const back = node ? await deps.files.bringBack(String(req.params.id), node.id, req.userId ?? null) : null;
    if (!back) {
      res.status(404).json({ error: 'There is no such removed file.', kind: 'space-file-not-found' });
      return;
    }
    res.json({ path: back.path });
  }));

  return router;
}

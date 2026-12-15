import express from 'express';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { sendError } from '../access/index.js';
import { FOLDER_NODE_KIND } from '../node-projection/index.js';
import type { INodeVersionStore, NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from './space-files.js';
import '../auth/index.js'; // Express Request augmentation

/** A space as these routes need it: whose it is, and whether it is kept in the database only. */
export interface SpaceFilesSpace {
  readonly id: string;
  readonly kind: string;
  readonly ownerUserId?: string | null;
  readonly repositoryKey: string | null;
}

export interface SpaceFilesRoutesDeps {
  files: SpaceFiles;
  versions: Pick<INodeVersionStore, 'list' | 'get'>;
  /** The live spaces, as the directory holds them. */
  spaces(): readonly SpaceFilesSpace[];
}

const bad = (message: string): never => {
  throw new VersionControlDomainError(message, 400, { kind: 'space-file-request-invalid' });
};

/** `value` as the path of a file or folder inside a space: text, with no slash at either end. `''` is the space itself. */
function pathOf(value: unknown, field: string, allowTop = false): string {
  if (typeof value !== 'string') bad(`${field} must be text.`);
  const path = (value as string).replace(/^\/+|\/+$/g, '');
  if (path === '' && !allowTop) bad(`${field} is required.`);
  return path;
}

const entryOf = (node: NodeRecord) => ({
  name: node.name,
  path: node.path,
  type: node.kind === FOLDER_NODE_KIND ? 'directory' : 'file',
  size: node.kind === FOLDER_NODE_KIND ? null : (node.sizeBytes ?? 0),
  updatedAt: node.updatedAt,
});

/**
 * The files of a personal space over HTTP, for the app. The agent tools
 * reach the same storage through the file tools (`database-space-tools.ts`).
 *
 *   GET    /:id/files?path=           the files and folders directly in a folder (`path` absent: the top)
 *   GET    /:id/file?path=            one file: its text and its version
 *   PUT    /:id/file                  `{ path, content }`: save a file; the earlier text is kept as a version
 *   POST   /:id/folder                `{ path }`: make a folder
 *   POST   /:id/move                  `{ from, to }`: move or rename a file or a folder
 *   DELETE /:id/file?path=            remove a file, or a folder with everything in it
 *   GET    /:id/versions?path=        the earlier versions of a file, newest first
 *   GET    /:id/versions/:n?path=     the text of one of them
 *
 * A personal space is its owner's alone (D118): to anyone else, Admin
 * included, every route answers 404, as for a space that does not exist.
 */
export function createSpaceFilesRoutes(deps: SpaceFilesRoutesDeps): express.Router {
  const router = express.Router();

  /** The id of the space, when it is the caller's own and kept in the database; null with a 404 written. */
  function ownSpace(req: express.Request, res: express.Response): string | null {
    const space = deps.spaces().find((candidate) => candidate.id === req.params.id);
    const own = space && space.repositoryKey === null && space.kind === 'personal' && !!req.userId && space.ownerUserId === req.userId;
    if (!own) {
      res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
      return null;
    }
    return space.id;
  }

  /** The file at `path`, or null with a 404 written: nothing there, or a folder. */
  async function fileAt(spaceId: string, path: string, res: express.Response): Promise<NodeRecord | null> {
    const node = await deps.files.at(spaceId, path);
    if (!node || node.kind === FOLDER_NODE_KIND) {
      res.status(404).json({ error: `There is no file at "${path}".`, kind: 'space-file-not-found' });
      return null;
    }
    return node;
  }

  const route =
    (handler: (spaceId: string, req: express.Request, res: express.Response) => Promise<void>) =>
    async (req: express.Request, res: express.Response): Promise<void> => {
      try {
        const spaceId = ownSpace(req, res);
        if (spaceId) await handler(spaceId, req, res);
      } catch (err) {
        sendError(res, err, 'space-files');
      }
    };

  router.get('/:id/files', route(async (spaceId, req, res) => {
    const path = pathOf(req.query.path ?? '', 'path', true);
    if (path !== '' && (await deps.files.at(spaceId, path))?.kind !== FOLDER_NODE_KIND) {
      res.status(404).json({ error: `There is no folder at "${path}".`, kind: 'space-folder-not-found' });
      return;
    }
    res.json({ path, entries: (await deps.files.list(spaceId, path)).map(entryOf) });
  }));

  router.get('/:id/file', route(async (spaceId, req, res) => {
    const path = pathOf(req.query.path, 'path');
    const node = await fileAt(spaceId, path, res);
    if (node) res.json({ path, content: node.content ?? '', version: node.version, updatedAt: node.updatedAt });
  }));

  router.put('/:id/file', route(async (spaceId, req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const path = pathOf(body.path, 'path');
    if (typeof body.content !== 'string') bad('content must be text.');
    res.json(await deps.files.write(spaceId, path, body.content as string, req.userId ?? null));
  }));

  router.post('/:id/folder', route(async (spaceId, req, res) => {
    const path = pathOf((req.body as Record<string, unknown> | undefined)?.path, 'path');
    await deps.files.makeFolder(spaceId, path, req.userId ?? null);
    res.status(201).json({ path });
  }));

  router.post('/:id/move', route(async (spaceId, req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const from = pathOf(body.from, 'from');
    const to = pathOf(body.to, 'to');
    await deps.files.move(spaceId, from, to, req.userId ?? null);
    res.json({ from, to });
  }));

  router.delete('/:id/file', route(async (spaceId, req, res) => {
    const path = pathOf(req.query.path, 'path');
    if (!(await deps.files.at(spaceId, path))) {
      res.status(404).json({ error: `Nothing is at "${path}".`, kind: 'space-file-not-found' });
      return;
    }
    res.json({ path, removed: await deps.files.remove(spaceId, path) });
  }));

  // The files removed from the space, still recoverable until the retention window passes.
  router.get('/:id/removed', route(async (spaceId, _req, res) => {
    const removed = await deps.files.removed(spaceId);
    res.json({ removed: removed.map((node) => ({ id: node.id, path: node.path, name: node.name, removedAt: node.deletedAt })) });
  }));

  router.post('/:id/removed/:nodeId/restore', route(async (spaceId, req, res) => {
    const back = await deps.files.bringBack(spaceId, String(req.params.nodeId ?? ''), req.userId ?? null);
    if (!back) {
      res.status(404).json({ error: 'There is no such removed file.', kind: 'space-file-not-found' });
      return;
    }
    res.json({ path: back.path });
  }));

  router.get('/:id/versions', route(async (spaceId, req, res) => {
    const path = pathOf(req.query.path, 'path');
    const node = await fileAt(spaceId, path, res);
    if (node) res.json({ path, current: node.version, versions: await deps.versions.list(node.id) });
  }));

  router.get('/:id/versions/:n', route(async (spaceId, req, res) => {
    const path = pathOf(req.query.path, 'path');
    const node = await fileAt(spaceId, path, res);
    if (!node) return;
    const version = Number(req.params.n);
    const kept = Number.isInteger(version) ? await deps.versions.get(node.id, version) : null;
    if (!kept) {
      res.status(404).json({ error: 'There is no such version.', kind: 'space-version-not-found' });
      return;
    }
    res.json({ path, version: kept.version, content: kept.content ?? '', savedAt: kept.savedAt });
  }));

  return router;
}

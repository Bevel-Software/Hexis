import express from 'express';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { sendError } from '../access/index.js';
import type { RepositoryCrMirror, RepositorySyncDirection } from '../repositories/index.js';
import type { SpaceApp } from './spaces.contract.js';
import type { CreateSpaceRequest, SpaceSummary, SpacesService, UpdateSpaceRequest } from './spaces.service.js';
import '../auth/index.js'; // Express Request augmentation

/** What the routes need beside the service: who may see a space, and who may make, change or remove one. */
export interface SpacesRoutesDeps {
  spaces: Pick<SpacesService, 'list' | 'get' | 'create' | 'update' | 'remove' | 'repositoryChoices' | 'repositoryChoice' | 'ensurePersonal'>;
  /** The person's name as they are shown, for the name of their personal space; `''` when none is known. */
  nameOf(userId: string): Promise<string>;
  /** Whether this person holds the "Create Spaces" capability. */
  mayManage(userEmail: string): Promise<boolean>;
  /** Whether this person may read the space at all: one they may not is not listed. */
  maySee(userEmail: string, space: SpaceSummary): Promise<boolean>;
  /** "Sync now": bring the space's repository up to its host, and answer the space as it is after. */
  sync(spaceId: string): Promise<SpaceSummary>;
  /** Whether this person is an owner of the space: of its folder, by the access rules. Absent: nobody is shown as one. */
  owns?(userEmail: string, space: SpaceSummary): Promise<boolean>;
  /**
   * The files this person may read, in any space, whose name holds `text`.
   * Absent: the deployment has no such search, and the route answers none.
   */
  findFiles?(person: { email: string; userId: string | null }, text: string, app?: SpaceApp): Promise<FoundFile[]>;
}

/** One file found by its name: the space it is in and its path there. */
export interface FoundFile {
  spaceId: string;
  space: string;
  app: SpaceApp;
  /** The path inside the space. */
  path: string;
  name: string;
}

/** A space as one person is answered it: with whether it is theirs. */
export type SpaceAnswer = SpaceSummary & { readonly owned: boolean };

const APPS: readonly SpaceApp[] = ['knowledge', 'skills'];
const SYNC_DIRECTIONS: readonly RepositorySyncDirection[] = ['hexis', 'both'];
const CR_MIRRORS: readonly RepositoryCrMirror[] = ['github', 'gitlab', 'azure-devops'];

function bad(message: string): never {
  throw new VersionControlDomainError(message, 400, { kind: 'space-request-invalid' });
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') bad(`${field} must be text.`);
  return value;
}

function syncDirectionOf(value: unknown): RepositorySyncDirection | undefined {
  if (value === undefined) return undefined;
  if (!SYNC_DIRECTIONS.includes(value as RepositorySyncDirection)) bad(`syncDirection must be one of: ${SYNC_DIRECTIONS.join(', ')}.`);
  return value as RepositorySyncDirection;
}

/** `undefined`: not given. `null`: change requests are not mirrored. */
function crMirrorOf(value: unknown): RepositoryCrMirror | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!CR_MIRRORS.includes(value as RepositoryCrMirror)) bad(`crMirror must be null or one of: ${CR_MIRRORS.join(', ')}.`);
  return value as RepositoryCrMirror;
}

function appOf(value: unknown): SpaceApp {
  if (!APPS.includes(value as SpaceApp)) bad(`app must be one of: ${APPS.join(', ')}.`);
  return value as SpaceApp;
}

/** Who makes the space: the user's id for its rows, their address for what it starts with. */
interface Creator {
  readonly createdBy: string | null;
  readonly creatorEmail: string;
}

function createRequestOf(body: unknown, creator: Creator): CreateSpaceRequest {
  if (!body || typeof body !== 'object') bad('The request has no body.');
  const b = body as Record<string, unknown>;
  const name = optionalString(b.name, 'name');
  if (!name) bad('name is required.');
  const m = b.mirror;
  if (m === undefined || m === null) return { app: appOf(b.app), name, ...creator };
  if (typeof m !== 'object') bad('mirror must be an object.');
  const mirror = m as Record<string, unknown>;
  const url = optionalString(mirror.url, 'mirror.url');
  if (!url) bad('mirror.url is required.');
  return {
    app: appOf(b.app),
    name,
    ...creator,
    mirror: {
      url,
      token: optionalString(mirror.token, 'mirror.token'),
      branch: optionalString(mirror.branch, 'mirror.branch'),
      folder: optionalString(mirror.folder, 'mirror.folder'),
      syncDirection: syncDirectionOf(mirror.syncDirection),
      crMirror: crMirrorOf(mirror.crMirror),
    },
  };
}

function updateRequestOf(body: unknown): UpdateSpaceRequest {
  if (!body || typeof body !== 'object') bad('The request has no body.');
  const b = body as Record<string, unknown>;
  return {
    name: optionalString(b.name, 'name'),
    description: optionalString(b.description, 'description'),
    app: b.app === undefined ? undefined : appOf(b.app),
    token: optionalString(b.token, 'token'),
    syncDirection: syncDirectionOf(b.syncDirection),
    crMirror: crMirrorOf(b.crMirror),
    source: sourceOf(b.source),
  };
}

/** Where the content is to be kept from now on: `{ kind: 'hexis' }`, or `{ kind: 'mirror', url, … }`. */
function sourceOf(value: unknown): UpdateSpaceRequest['source'] {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') bad('source must be an object.');
  const source = value as Record<string, unknown>;
  if (source.kind === 'hexis') return { kind: 'hexis' };
  if (source.kind !== 'mirror') bad('source.kind must be one of: hexis, mirror.');
  const url = optionalString(source.url, 'source.url');
  if (!url) bad('source.url is required.');
  return {
    kind: 'mirror',
    url,
    token: optionalString(source.token, 'source.token'),
    branch: optionalString(source.branch, 'source.branch'),
    syncDirection: syncDirectionOf(source.syncDirection),
    crMirror: crMirrorOf(source.crMirror),
  };
}

/**
 * The spaces of the deployment over HTTP.
 *
 *   GET    /            the spaces this person may read, and whether they may manage spaces
 *   POST   /            make a space (kept by Hexis, or a mirror of a git repository)
 *   POST   /personal    the caller's personal space of an app, made when they have none (anyone signed in)
 *   PATCH  /:id         rename a space, change its mirror's token and settings, or change where its content is kept (`source`)
 *   POST   /:id/sync    "Sync now": bring the space's repository up to its host
 *   DELETE /:id         remove a space: a mirror leaves Hexis, a space kept by Hexis goes to the bin for 30 days
 *
 * Everything but the list and a person's own space needs the "Create
 * Spaces" capability. A personal space is renamed and removed by its owner,
 * and by nobody else. A token goes
 * in and never comes out: a space answers only whether one is stored.
 */
export function createSpacesRoutes(deps: SpacesRoutesDeps): express.Router {
  const router = express.Router();

  /** The signed-in person's address, or null with a 401 written. */
  function userOf(req: express.Request, res: express.Response): string | null {
    if (!req.userEmail) {
      res.status(401).json({ error: 'Unauthenticated' });
      return null;
    }
    return req.userEmail;
  }

  /** As `userOf`, and a 403 for a person who may not manage spaces. */
  async function managerOf(req: express.Request, res: express.Response): Promise<string | null> {
    const email = userOf(req, res);
    if (!email) return null;
    if (!(await deps.mayManage(email))) {
      res.status(403).json({
        error: 'Making and changing spaces needs the "Create Spaces" role. An admin can give it to you under App roles.',
        kind: 'space-role-missing',
      });
      return null;
    }
    return email;
  }

  /** The space as this person is answered it. A question about ownership that fails says "not theirs". */
  async function answered(email: string, space: SpaceSummary): Promise<SpaceAnswer> {
    const owned = deps.owns ? await deps.owns(email, space).catch(() => false) : false;
    return { ...space, owned };
  }

  router.get('/', async (req, res) => {
    try {
      const email = userOf(req, res);
      if (!email) return;
      const app = req.query.app === undefined ? undefined : appOf(req.query.app);
      const all = await deps.spaces.list(app);
      const seen = await Promise.all(all.map((space) => deps.maySee(email, space)));
      const spaces = await Promise.all(all.filter((_, i) => seen[i]).map((space) => answered(email, space)));
      res.json({ spaces, mayManage: await deps.mayManage(email) });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  // Find a file by its name in every space the person may read. Two letters
  // at least: one letter matches most of a deployment.
  router.get('/files', async (req, res) => {
    try {
      const email = userOf(req, res);
      if (!email) return;
      const text = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (text.length < 2 || text.length > 200) bad('q must be 2 to 200 characters.');
      // Of one app when asked: the pages of Knowledge are not crowded out by every `SKILL.md`.
      const app = req.query.app === undefined ? undefined : appOf(req.query.app);
      res.json({ files: deps.findFiles ? await deps.findFiles({ email, userId: req.userId ?? null }, text, app) : [] });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  // Before `/:id`: the repositories a new mirror can be picked from.
  router.get('/repositories', async (req, res) => {
    try {
      if (!(await managerOf(req, res))) return;
      res.json(await deps.spaces.repositoryChoices());
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  // Inside one of those repositories: its branches, and the folders at its root with the space each already is.
  router.get('/repositories/:owner/:name', async (req, res) => {
    try {
      if (!(await managerOf(req, res))) return;
      const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : undefined;
      const choice = await deps.spaces.repositoryChoice(`${req.params.owner}/${req.params.name}`, branch);
      if (!choice) {
        res.status(404).json({ error: 'That repository is not one of the connected organisation.', kind: 'repository-not-connected' });
        return;
      }
      res.json(choice);
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  router.post('/', async (req, res) => {
    try {
      const email = await managerOf(req, res);
      if (!email) return;
      const creator = { createdBy: req.userId ?? null, creatorEmail: email };
      res.status(201).json({ space: await answered(email, await deps.spaces.create(createRequestOf(req.body, creator))) });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  // A person's own space of an app: the one they have, or a new one. Anyone signed in may ask, for themselves only.
  router.post('/personal', async (req, res) => {
    try {
      const email = userOf(req, res);
      if (!email) return;
      const userId = req.userId;
      if (!userId) return void res.status(401).json({ error: 'Unauthenticated' });
      const app = appOf((req.body as Record<string, unknown> | undefined)?.app);
      const space = await deps.spaces.ensurePersonal({ userId, email, fullName: await deps.nameOf(userId) }, app);
      res.status(200).json({ space: await answered(email, space) });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  /**
   * Who may change or remove the space `:id`. A personal space is its
   * owner's alone: to anyone else, a manager of spaces included, it is not
   * there. Any other space needs the "Create Spaces" role. Answers the
   * person's address and whether the space is their personal one, or null
   * with the answer written.
   */
  async function changerOf(req: express.Request, res: express.Response): Promise<{ email: string; personal: boolean } | null> {
    const email = userOf(req, res);
    if (!email) return null;
    const space = await deps.spaces.get(String(req.params.id));
    if (space?.kind !== 'personal') return (await managerOf(req, res)) ? { email, personal: false } : null;
    if ((await answered(email, space)).owned) return { email, personal: true };
    // Someone it is shared with knows it is there; to anyone else it is not said to be.
    if (await deps.maySee(email, space)) res.status(403).json({ error: 'Only its owner can change or remove a personal space.', kind: 'space-not-owned' });
    else res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
    return null;
  }

  router.patch('/:id', async (req, res) => {
    try {
      const changer = await changerOf(req, res);
      if (!changer) return;
      const { email } = changer;
      const request = updateRequestOf(req.body);
      if (changer.personal && (request.app !== undefined || request.source !== undefined || request.token !== undefined || request.syncDirection !== undefined || request.crMirror !== undefined)) {
        bad('A personal space has a name and a description, and nothing else to change.');
      }
      const space = await deps.spaces.update(req.params.id, { ...request, by: req.userId ?? null });
      if (!space) {
        res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
        return;
      }
      res.json({ space: await answered(email, space) });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  router.post('/:id/sync', async (req, res) => {
    try {
      const email = userOf(req, res);
      if (!email) return;
      // Anyone who may read the space may ask for it to be brought up to date: nothing is theirs to change by it.
      const space = await deps.spaces.get(req.params.id);
      if (!space || !(await deps.maySee(email, space))) {
        res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
        return;
      }
      res.json({ space: await answered(email, await deps.sync(space.id)) });
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      if (!(await changerOf(req, res))) return;
      if (!(await deps.spaces.remove(req.params.id))) {
        res.status(404).json({ error: 'There is no such space.', kind: 'space-not-found' });
        return;
      }
      res.status(204).end();
    } catch (err) {
      sendError(res, err, 'spaces');
    }
  });

  return router;
}

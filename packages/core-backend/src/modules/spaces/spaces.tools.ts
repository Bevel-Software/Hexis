import type { RequestHandler, Router } from 'express';
import type { IToolRegistry } from '../tool-registry/index.js';
import { ToolError, toolDef, type ToolHandlerFactory } from '../tool-helpers/index.js';
import { assertMayManageSpaces } from './space-role.js';
import { SpaceRefusedError } from './space-names.js';
import type { SpacesService } from './spaces.service.js';

export interface SpacesToolsDeps {
  spaces: Pick<SpacesService, 'create' | 'repositoryChoices'>;
  /** Whether this person holds the "Create Spaces" capability. */
  mayManage(userEmail: string): Promise<boolean>;
  kbDirName: string;
  /** The app's own address, for the steps only a person can do there. */
  publicFrontendUrl: string;
}

/** How many of the connected repositories a refusal names. */
const NAMED_REPOSITORIES = 50;

/**
 * `create_space`: what the app's New space dialog does, for an agent. The
 * same service makes the space and the same role is asked for.
 *
 * An access token never passes through a tool, so the repository is one the
 * deployment's GitHub connection reaches. Any other is for a person to
 * connect in the app, and the refusal says where.
 */
export function registerSpacesTools(registry: IToolRegistry, router: Router, toolAuth: RequestHandler, toolHandler: ToolHandlerFactory, deps: SpacesToolsDeps): void {
  const appUrl = deps.publicFrontendUrl.replace(/\/+$/, '');

  const def = toolDef({
    name: 'create_space',
    description:
      'Create a shared space, when the person asks for one: a new, empty one kept by Hexis, or with `repository` one that shows a git repository, or a folder of it. ' +
      'Closed to all but the person and admins until shared with `set_access`. ' +
      'Takes no access token: a repository the GitHub connection does not reach is refused with the link where the person adds it. ' +
      'A private space is `my_knowledge_folder` or `my_plugin`.',
    path: '/api/agent/tools/create_space',
    inputs: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Its name: the first part of every path into it.' },
        app: { type: 'string', enum: ['knowledge', 'skills'], description: '`knowledge` for documents, `skills` for skills, tools and plugins.' },
        repository: { type: 'string', minLength: 1, description: 'The GitHub repository, as `owner/name`. A wrong one is refused with those that can be used.' },
        folder: { type: 'string', description: 'The folder of the repository that becomes the space (default: all of it).' },
        repositoryBranch: { type: 'string', description: 'The branch of the repository to show (default: its own default).' },
        syncDirection: { type: 'string', enum: ['hexis', 'both'], description: '`hexis` (default): edited in Hexis, the repository is a backup. `both`: commits made in the repository come in too.' },
      },
      required: ['name', 'app'],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        path: { type: 'string', description: 'Where the file tools find it.' },
        app: { type: 'string' },
        repository: { type: ['string', 'null'], description: 'The address of the repository it shows; null when Hexis keeps it.' },
        url: { type: 'string', description: 'The space in the app.' },
      },
      required: ['name', 'path', 'app', 'repository', 'url'],
    },
    tags: ['spaces'],
    write: true,
  });
  registry.registerExternalTool(def);
  registry.registerInternalTool(def);

  /** The address of a repository the connection reaches, by its `owner/name`; refused with what to do for any other. */
  const addressOf = async (repository: string): Promise<string> => {
    const { connected, repositories } = await deps.spaces.repositoryChoices();
    const found = repositories.find((choice) => choice.fullName.toLowerCase() === repository.trim().toLowerCase());
    if (found) return found.url;
    const names = repositories.slice(0, NAMED_REPOSITORIES).map((choice) => choice.fullName);
    throw new ToolError(
      (connected ? `"${repository}" is not a repository the GitHub connection reaches. ` : 'This deployment has no GitHub connection. ') +
        (names.length > 0 ? `These are: ${names.join(', ')}${repositories.length > names.length ? ', and more' : ''}. ` : '') +
        `For another one, an admin changes the connection at ${appUrl}/deployment#github, ` +
        `or the person makes the space at ${appUrl} under "New space", with the address and an access token.`,
      404,
      { kind: 'repository-not-connected', repositories: names },
    );
  };

  router.post(
    '/agent/tools/create_space',
    toolAuth,
    toolHandler(
      async (args, ctx) => {
        await assertMayManageSpaces(deps.mayManage, ctx.user.email);
        const { name, app, repository, folder, repositoryBranch, syncDirection } = args as {
          name: string;
          app: 'knowledge' | 'skills';
          repository?: string;
          folder?: string;
          repositoryBranch?: string;
          syncDirection?: 'hexis' | 'both';
        };
        if (repository === undefined && (folder !== undefined || repositoryBranch !== undefined || syncDirection !== undefined)) {
          throw new SpaceRefusedError('`folder`, `repositoryBranch` and `syncDirection` go with a `repository`.', 400, 'space-request-invalid');
        }
        const space = await deps.spaces.create({
          app,
          name,
          createdBy: ctx.user.id,
          creatorEmail: ctx.user.email,
          ...(repository !== undefined ? { mirror: { url: await addressOf(repository), folder, branch: repositoryBranch, syncDirection } } : {}),
        });
        return {
          name: space.name,
          path: `${deps.kbDirName}/${space.name}`,
          app: space.app,
          repository: space.mirror?.url ?? null,
          url: `${appUrl}/${space.app === 'skills' ? 'skills-and-tools' : 'knowledge'}/${encodeURIComponent(space.name)}`,
        };
      },
      { write: true },
    ),
  );
}

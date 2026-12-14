import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { vi } from 'vitest';

import { testKbContext } from '../../../__tests__/kb-context.js';
import { rolesGroupsOf, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import { repositoryKeyOfWorkspaceId } from '../../../shared/workspace-id.js';
import { MemoryAccessRules } from '../../access-index/index.js';
import type { AuthService } from '../../auth/index.js';
import type { Database } from '../../database/index.js';
import type { RolesGroups } from '../../roles-groups/index.js';
import type { SpaceView } from '../../spaces/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import { AccessControlService } from '../access-control.service.js';
import { importAccessRules } from '../access-import.js';
import { AccessMutationService } from '../access-mutation.service.js';
import { createAccessRoutes } from '../access.routes.js';
import { usersDbDouble } from './users-db-double.js';

/**
 * The sharing routes over the real access service and the real write side,
 * with the rules kept in memory: for a suite about what a route answers and
 * what it leaves in the rules. One space holds the whole repository. The
 * rules a suite starts with are stated as text (`access.md` files, access
 * keys in a file's frontmatter) and brought in by the importer.
 */

export const KB = 'knowledge-base';
/** A draft's workspace: the rules are the same on every branch. */
export const WS = '~primary~alice%2Ffeature';
export const SPACE_ID = 'space-all';
export const CALLER = { id: 'u-1', email: 'alice@bevel.software', name: 'Alice' };

export interface RoutesWorldSeed extends RolesGroupsSeed {
  /** The files of the space, by path. Every folder on the way to one is there too. */
  files?: Record<string, string>;
  /** The accounts that exist, for the routes that say who has signed in. */
  db?: Database;
  /** Mount the role routes too. */
  withRoleRoutes?: boolean;
  deploymentAdmins?: readonly string[];
}

export interface RoutesWorld {
  server: Server;
  baseUrl: string;
  rules: MemoryAccessRules;
  rolesGroups: RolesGroups;
  access: AccessControlService;
  mutation: AccessMutationService;
  /** What the routes told open clients. */
  emitted: ReturnType<typeof vi.fn>;
  /**
   * The rules on the node at a path (`''` is the top of the space), each as
   * `<verb> <who>` or `deny <verb> <who>`, sorted. A person is their
   * address; a role is `role/<Name>`, a group `group/<Name>`.
   */
  rulesAt(path: string): Promise<string[]>;
  /** Every rule there is, as one text: to say that a call changed none. */
  allRules(): Promise<string>;
  post(route: string, body: unknown): Promise<Response>;
  get(route: string): Promise<Response>;
  close(): Promise<void>;
}

export async function routesWorld(seed: RoutesWorldSeed = {}): Promise<RoutesWorld> {
  const rolesGroups = await rolesGroupsOf(seed);
  const rules = new MemoryAccessRules(rolesGroups);
  rules.addSpace(SPACE_ID, 'All');
  const files = seed.files ?? {};
  for (const file of Object.keys(files)) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) rules.putNode(SPACE_ID, parts.slice(0, i).join('/'), 'folder');
    rules.putNode(SPACE_ID, file, 'file');
  }
  await importAccessRules(rules, await rolesGroups.current(), {
    spaceId: SPACE_ID,
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  });
  const space = {
    id: SPACE_ID,
    app: 'knowledge',
    name: 'All',
    kind: 'space',
    repositoryKey: repositoryKeyOfWorkspaceId(WS),
    folder: '',
    formerNames: [],
  } as SpaceView;
  const spaces = () => [space];
  const access = new AccessControlService({ rules, principals: rolesGroups, spaces, deploymentOwners: seed.deploymentAdmins });
  const mutation = new AccessMutationService({ rules, accessControl: access, spaces, principals: rolesGroups });

  const authService = { getUserById: vi.fn(async () => CALLER) } as unknown as AuthService;
  const emitted = vi.fn();
  const eventBus = { emit: emitted } as unknown as VersionControlEventBus;

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = CALLER.id;
    next();
  });
  app.use(
    '/api',
    createAccessRoutes(
      access,
      mutation,
      rules,
      authService,
      { whileSwitchedOn: async (_email: string, write: () => Promise<void>) => write() } as never,
      eventBus,
      seed.db ?? usersDbDouble(),
      testKbContext({ kbDirName: KB }),
      seed.withRoleRoutes ? rolesGroups : undefined,
      seed.deploymentAdmins,
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const rulesAt = async (path: string): Promise<string[]> => {
    const out: string[] = [];
    for (const rule of (await rules.snapshot()).rules) {
      const at = rule.node.kind === 'space' ? '' : rule.node.path;
      if (at !== path) continue;
      const who = rule.principal.kind === 'person' ? rule.principal.email : rule.principal.name ? `${rule.principal.kind}/${rule.principal.name}` : rule.principal.kind;
      out.push(`${rule.deny ? 'deny ' : ''}${rule.verb} ${who}`);
    }
    return out.sort();
  };
  const allRules = async (): Promise<string> =>
    JSON.stringify((await rules.snapshot()).rules.map((rule) => [rule.node.id, rule.principal, rule.verb, rule.deny])).split('],[').sort().join('],[');

  return {
    server,
    baseUrl,
    rules,
    rolesGroups,
    access,
    mutation,
    emitted,
    rulesAt,
    allRules,
    post: (route, body) =>
      fetch(`${baseUrl}/api/workspace/${encodeURIComponent(WS)}/access/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    get: (route) => fetch(`${baseUrl}/api/workspace/${encodeURIComponent(WS)}/access${route}`),
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

/** The rules of a folder, as an `access.md` states them. */
export const rulesFile = (body: string): string => `---\n---\n${body}\n`;

import fs from 'node:fs/promises';
import path from 'node:path';
import type { ITreeWalker } from '../shared/fs.contract.js';
import { workspaceIdForBranch } from '../shared/workspace-id.js';
import type { WorkspaceService } from '../modules/workspace/index.js';
import { AccessControlService } from '../modules/access/access-control.service.js';
import type { IBotAddresses } from '../modules/bots/index.js';
import type { IRolesGroups } from '../modules/roles-groups/index.js';
import { rolesFromFixture } from './roles-groups.js';

type AccessArgs = ConstructorParameters<typeof AccessControlService>;
/** What follows the roles and groups in the access service's constructor: the owners, the git runner, the layout… */
type AccessRest = AccessArgs extends [unknown, unknown, unknown, unknown, ...infer Rest] ? Rest : never;

/**
 * The roles and groups of a fixture whose first repository still keeps them
 * in the files an older release read, brought over by the real start-up
 * step the first time they are asked for (`rolesFromFixture`). The
 * repository is the default branch's, as the workspace service places it.
 */
export function fixtureRolesGroups(
  workspace: Pick<WorkspaceService, 'getWorkspacePath'>,
  kbDirName: string,
  defaultBranch = 'main',
): IRolesGroups {
  return rolesFromFixture(async () => path.join(await workspace.getWorkspacePath(workspaceIdForBranch(defaultBranch)), kbDirName));
}

/**
 * The access resolver over a fixture repository that keeps its roles and
 * groups in the old files: the real service, with those files brought over
 * as a deployment upgraded from an older release has them
 * ({@link fixtureRolesGroups}). The arguments after the disk are the
 * service's own, in its order.
 *
 * For the suites whose subject is the access rules of a tree and not who
 * holds which role. A suite about roles and groups themselves builds them
 * with `rolesGroupsOf` and passes them to the service.
 */
export function fixtureAccessControl(
  workspace: AccessArgs[0],
  kbDirName: string,
  disk: ITreeWalker,
  ...rest: AccessRest
): AccessControlService {
  const kb = rest[2];
  return new AccessControlService(workspace, kbDirName, disk, fixtureRolesGroups(workspace, kbDirName, kb?.defaultBranch || 'main'), ...rest);
}

/**
 * {@link fixtureAccessControl} as a class, for the many suites that build the
 * service with `new`: the same arguments as before roles and groups moved to
 * the database (workspace, checkout folder, disk, then the owners and the
 * rest), with the fixture repository's old files brought over in their
 * place. A suite imports it under the service's name.
 */
export class FixtureAccessControlService extends AccessControlService {
  /**
   * Name the workspace whose repository holds the fixture's files, for a
   * suite whose first question names no workspace (who is an admin, who is
   * in which group) and whose stub knows one workspace only.
   */
  readonly readsRolesFrom: (workspaceId: string) => this;

  constructor(workspace: AccessArgs[0], kbDirName: string, disk: ITreeWalker, ...rest: AccessRest) {
    // Which workspace holds the fixture's files: the default branch's, or,
    // for a suite whose stub knows one workspace only, the first one a
    // question names.
    const asked: { workspaceId: string | null } = { workspaceId: null };
    const defaultId = workspaceIdForBranch(rest[2]?.defaultBranch || 'main');
    const repoDir = async (): Promise<string> => {
      const found: string[] = [];
      for (const id of [defaultId, asked.workspaceId]) {
        if (id === null) continue;
        const dir = await Promise.resolve()
          .then(() => workspace.getWorkspacePath(id))
          .then((workspaceDir) => path.join(workspaceDir, kbDirName))
          .catch(() => null);
        if (dir === null) continue;
        found.push(dir);
        if (await fs.stat(path.join(dir, 'roles.yaml')).then(() => true, () => false)) return dir;
      }
      if (found.length === 0) throw new Error('the fixture has no workspace to read its roles from');
      return found[0];
    };
    super(workspace, kbDirName, disk, rolesFromFixture(repoDir), ...rest);
    this.readsRolesFrom = (workspaceId) => {
      asked.workspaceId = workspaceId;
      return this;
    };
    return new Proxy(this, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function' || prop === 'readsRolesFrom') return value;
        return (...args: unknown[]) => {
          const first = args[0];
          if (asked.workspaceId === null && typeof first === 'string' && !first.includes('@')) asked.workspaceId = first;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  }
}

/**
 * The access resolver over a real tree, wired the way the composition root
 * wires it (`core/create-core-services.ts`). A module's suite whose
 * assertions are what the real rules answer after its service ran — who may
 * read, who may write — takes it from HERE rather than constructing another
 * module's implementation itself: the service is on no module entry, by
 * design (a module receives `IAccessControl` by injection), and this fixture
 * stands in for the root, as `real-disk.ts` does for the disk.
 *
 * Roles and groups are `rolesGroups` when the suite has its own; otherwise
 * the fixture repository's old files, brought over ({@link fixtureRolesGroups}).
 */
export function realAccessControl(
  workspace: WorkspaceService,
  kbDirName: string,
  disk: ITreeWalker,
  /** The bots' address book, as the root passes it; absent, nobody is a bot. */
  bots?: IBotAddresses,
  rolesGroups?: IRolesGroups,
): AccessControlService {
  return new AccessControlService(
    workspace,
    kbDirName,
    disk,
    rolesGroups ?? fixtureRolesGroups(workspace, kbDirName),
    [],
    undefined,
    undefined,
    {},
    undefined,
    undefined,
    undefined,
    bots,
  );
}

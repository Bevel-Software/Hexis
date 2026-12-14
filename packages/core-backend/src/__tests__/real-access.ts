import { primaryBranch } from './branch-refs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { repositoryKeyOfWorkspaceId, workspaceIdForBranch } from '../shared/workspace-id.js';
import type { ISignal } from '../contracts/state/index.js';
import type { WorkspaceService } from '../modules/workspace/index.js';
import { AccessControlService } from '../modules/access/access-control.service.js';
import { importAccessRules, type ImportedFile } from '../modules/access/access-import.js';
import { AccessMutationService } from '../modules/access/access-mutation.service.js';
import { MemoryAccessRules, type IAccessRules } from '../modules/access-index/index.js';
import type { IBotAddresses } from '../modules/bots/index.js';
import type { IRolesGroups } from '../modules/roles-groups/index.js';
import type { SpaceView } from '../modules/spaces/index.js';
import { rolesFromFixture } from './roles-groups.js';

type FixtureWorkspace = Pick<WorkspaceService, 'getWorkspacePath'>;

/** The one space of a fixture: the whole of its repository. */
export const FIXTURE_SPACE_ID = 'fixture-space';

/** Files larger than this carry no rules a fixture states. */
const RULE_FILE_MAX_BYTES = 256 * 1024;

/**
 * The roles and groups of a fixture whose first repository still keeps them
 * in the files an older release read, brought over by the real start-up
 * step the first time they are asked for (`rolesFromFixture`). The
 * repository is the default branch's, as the workspace service places it.
 */
export function fixtureRolesGroups(workspace: FixtureWorkspace, kbDirName: string, defaultBranch = primaryBranch('main')): IRolesGroups {
  return rolesFromFixture(async () => path.join(await workspace.getWorkspacePath(workspaceIdForBranch(defaultBranch)), kbDirName));
}

/** Every file and folder below `root`, as paths with forward slashes; git's own folder left out. */
async function treeOf(root: string): Promise<{ folders: string[]; files: string[] }> {
  const folders: string[] = [];
  const files: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const at = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        folders.push(at);
        await walk(path.join(dir, entry.name), at);
      } else if (entry.isFile()) files.push(at);
    }
  };
  await walk(root, '');
  return { folders, files };
}

/**
 * The access rules of a fixture, stated as the files of its repository
 * (`access.md` files, access keys in frontmatter) and read by the real
 * importer into rules kept in memory. They are read once, at the first
 * question. A suite that rewrites the files afterwards says so with
 * {@link FixtureRules.reload}.
 */
export class FixtureRules {
  readonly rules: MemoryAccessRules;
  readonly spaces: SpaceView[] = [];
  private read: Promise<void> | null = null;

  constructor(
    private readonly rolesGroups: IRolesGroups,
    private readonly repoDir: () => Promise<string>,
    private readonly repositoryKey: () => string,
  ) {
    this.rules = new MemoryAccessRules(rolesGroups);
  }

  /** The rules, with the fixture's files read into them. */
  ready(): Promise<void> {
    return (this.read ??= this.bring());
  }

  /** The fixture's files changed: read them again, in place of the rules held. */
  reload(): void {
    this.read = null;
  }

  /** The fixture's one space, known from the first question on. */
  theSpaces(): readonly SpaceView[] {
    if (this.spaces.length === 0) {
      this.spaces.push({
        id: FIXTURE_SPACE_ID,
        app: 'knowledge',
        name: 'Fixture',
        kind: 'space',
        repositoryKey: this.repositoryKey(),
        folder: '',
        formerNames: [],
      } as SpaceView);
      this.rules.addSpace(FIXTURE_SPACE_ID, 'Fixture');
    }
    return this.spaces;
  }

  /** The rules as a service takes them: the fixture's files are read before the first call answers. */
  get live(): IAccessRules {
    const rules = this.rules;
    const ready = () => this.ready();
    return {
      snapshot: async () => (await ready(), rules.snapshot()),
      write: async (by, fn) => (await ready(), rules.write(by, fn)),
      nodeAt: async (target) => (await ready(), rules.nodeAt(target)),
      nodeById: async (nodeId) => (await ready(), rules.nodeById(nodeId)),
      erasePerson: async (email, by) => (await ready(), rules.erasePerson(email, by)),
      ruleCounts: async () => (await ready(), rules.ruleCounts()),
      changes: async (filter) => (await ready(), rules.changes(filter)),
    };
  }

  private async bring(): Promise<void> {
    this.theSpaces();
    this.rules.forget();
    const dir = await this.repoDir();
    const { folders, files } = await treeOf(dir);
    for (const folder of folders) this.rules.putNode(FIXTURE_SPACE_ID, folder, 'folder');
    const carried: ImportedFile[] = [];
    for (const file of files) {
      this.rules.putNode(FIXTURE_SPACE_ID, file, 'file');
      const abs = path.join(dir, ...file.split('/'));
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || stat.size > RULE_FILE_MAX_BYTES) continue;
      const text = await fs.readFile(abs, 'utf-8').catch(() => null);
      if (text !== null) carried.push({ path: file, text });
    }
    await importAccessRules(this.rules, await this.rolesGroups.current(), { spaceId: FIXTURE_SPACE_ID, files: carried });
  }
}

interface FixtureOptions {
  deploymentOwners?: readonly string[];
  defaultBranch?: string;
  signal?: ISignal;
  bots?: IBotAddresses;
  rolesGroups?: IRolesGroups;
}

/**
 * The real access service over a fixture repository: its roles and groups
 * brought over from the old files, its rules read from its files by the
 * importer ({@link FixtureRules}). The arguments after the checkout folder
 * are kept in the order the suites pass them: the disk (not used), the
 * owners, the git runner (not used), the knowledge-base context (its default
 * branch is read), three more that are not used, the signal, the bots.
 */
export class FixtureAccessControlService extends AccessControlService {
  /** The rules, for a suite that changes them through the store. */
  readonly fixture: FixtureRules;
  /** The roles and groups the rules are judged with. */
  readonly rolesGroups: IRolesGroups;
  /** Take the first workspace a call names as the one that holds the fixture's files. */
  private readonly names: (first: unknown) => void;
  /**
   * Name the workspace whose repository holds the fixture's files, for a
   * suite whose first question names no workspace and whose stub knows one
   * workspace only.
   */
  readonly readsRolesFrom: (workspaceId: string) => this;

  constructor(workspace: FixtureWorkspace, kbDirName: string, _disk?: unknown, ...rest: unknown[]) {
    const options: FixtureOptions =
      rest.length === 1 && rest[0] !== null && typeof rest[0] === 'object' && !Array.isArray(rest[0])
        ? (rest[0] as FixtureOptions)
        : {
            deploymentOwners: rest[0] as readonly string[] | undefined,
            defaultBranch: (rest[2] as { defaultBranch?: string } | undefined)?.defaultBranch,
            signal: rest[6] as ISignal | undefined,
            bots: rest[7] as IBotAddresses | undefined,
          };
    // Which workspace holds the fixture's files: the default branch's, or,
    // for a suite whose stub knows one workspace only, the first one a
    // question names.
    const asked: { workspaceId: string | null } = { workspaceId: null };
    const defaultId = workspaceIdForBranch(options.defaultBranch || primaryBranch('main'));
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
      if (found.length === 0) throw new Error('the fixture has no workspace to read its files from');
      // No roles file (the suite states its roles itself): the folder that is there.
      for (const dir of found) {
        if (await fs.stat(dir).then((stat) => stat.isDirectory(), () => false)) return dir;
      }
      return found[0]!;
    };
    const rolesGroups = options.rolesGroups ?? rolesFromFixture(repoDir);
    const fixture = new FixtureRules(rolesGroups, repoDir, () => repositoryKeyOfWorkspaceId(asked.workspaceId ?? defaultId));
    super({
      rules: fixture.live,
      principals: rolesGroups,
      spaces: () => fixture.theSpaces(),
      deploymentOwners: options.deploymentOwners,
      signal: options.signal,
      bots: options.bots,
    });
    this.fixture = fixture;
    this.rolesGroups = rolesGroups;
    this.names = (first) => {
      if (asked.workspaceId === null && typeof first === 'string' && !first.includes('@')) asked.workspaceId = first;
    };
    const names = this.names;
    this.readsRolesFrom = (workspaceId) => {
      asked.workspaceId = workspaceId;
      return this;
    };
    return new Proxy(this, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function' || prop === 'readsRolesFrom') return value;
        return (...args: unknown[]) => {
          names(args[0]);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  }

  /**
   * The Share dialog's write side over the same rules. Its first argument
   * names the workspace, as a question to the service does.
   */
  mutation(): AccessMutationService {
    const real = new AccessMutationService({
      rules: this.fixture.live,
      accessControl: this,
      spaces: () => this.fixture.theSpaces(),
      principals: this.rolesGroups,
    });
    const names = this.names;
    return new Proxy(real, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          names(args[0]);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  }

  /** The fixture's files were rewritten: read the rules from them again. */
  reload(): void {
    this.fixture.reload();
    this.rulesChanged([]);
  }

  /** {@link reload}, as a suite that rewrites a fixture file says it. */
  invalidate(_workspaceId?: string): void {
    this.reload();
  }

  /** {@link reload}, as a suite that rewrites named fixture files says it. */
  filesChanged(_workspaceId?: string, _paths?: readonly string[]): void {
    this.reload();
  }
}

/**
 * The real access service over rules kept in memory, with no space and no
 * rule to start with: for a suite about roles and groups, or one that states
 * its own spaces and rules. `rules` is the store, for the suite to write to.
 */
export function accessOverMemory(
  rolesGroups: IRolesGroups,
  options: { deploymentOwners?: readonly string[]; bots?: IBotAddresses; signal?: ISignal; spaces?: readonly SpaceView[] } = {},
): { access: AccessControlService; rules: MemoryAccessRules } {
  const rules = new MemoryAccessRules(rolesGroups);
  const access = new AccessControlService({
    rules,
    principals: rolesGroups,
    spaces: () => options.spaces ?? [],
    deploymentOwners: options.deploymentOwners,
    signal: options.signal,
    bots: options.bots,
  });
  return { access, rules };
}

/** {@link FixtureAccessControlService}, built by a call. */
export function fixtureAccessControl(workspace: FixtureWorkspace, kbDirName: string, disk?: unknown, ...rest: unknown[]): FixtureAccessControlService {
  return new FixtureAccessControlService(workspace, kbDirName, disk, ...rest);
}

/**
 * The access service over a real tree, for a module's suite whose assertions
 * are what the real rules answer after its service ran. Roles and groups are
 * `rolesGroups` when the suite has its own; otherwise the fixture
 * repository's old files, brought over.
 */
export function realAccessControl(
  workspace: FixtureWorkspace,
  kbDirName: string,
  disk?: unknown,
  /** The bots' address book; absent, nobody is a bot. */
  bots?: IBotAddresses,
  rolesGroups?: IRolesGroups,
): FixtureAccessControlService {
  return new FixtureAccessControlService(workspace, kbDirName, disk, { bots, rolesGroups: rolesGroups ?? fixtureRolesGroups(workspace, kbDirName) });
}

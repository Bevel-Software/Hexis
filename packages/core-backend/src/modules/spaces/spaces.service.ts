import { randomBytes } from 'node:crypto';
import type { DbExecutor } from '../database/index.js';
import type {
  FirstRepositoryFacts,
  IRepositoryRegistry,
  IRepositoryStore,
  RepositoryCrMirror,
  RepositoryRecord,
  RepositorySyncDirection,
  RepositorySyncErrorKind,
} from '../repositories/index.js';
import { gitUsernameForUrl } from '../repositories/index.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, databaseSpaceRef, isRepositoryKey } from '../../shared/workspace-id.js';
import { logger } from '../../shared/logging.js';
import { SpaceRefusedError, spaceNameProblem } from './space-names.js';
import {
  connectedMirror,
  mirrorSettingsOf,
  refuseCrMirrorWithoutBothWays,
  sealedToken,
  type SpaceConnectionCheck,
} from './mirror-target.js';
import type { SpaceBin } from './space-bin.js';
import type { ISpaceDirectory } from './space-directory.js';
import type { SpaceSourceChange, SpaceSourceRequest } from './space-source-change.js';
import type { ISpaceStore, SpaceApp, SpaceRecord } from './spaces.contract.js';

const log = logger('spaces');

/** The default branch of a repository Hexis makes for a space it keeps. */
export const MANAGED_DEFAULT_BRANCH = 'main';

/** A description is one line on a card. */
const MAX_DESCRIPTION = 200;

/** How often a new personal space's name is made again when another space has it already. */
const MAX_NAME_TRIES = 5;

/**
 * What a personal space of an app is stored and addressed as: what it holds
 * and a short code. Never its owner's name: a space's name is the first part
 * of every path into it, and a person's name is not written to the database
 * unencrypted. People see {@link personalSpaceLabel}.
 */
export function personalSpaceName(app: SpaceApp, code: string): string {
  return `Personal ${app === 'knowledge' ? 'Knowledge' : 'Skills and Tools'} ${code}`;
}

/** A personal space's name as it was made, here or by the migration that took the owners' names out. */
const NAME_AS_MADE = /^Personal (Knowledge|Skills and Tools) ([0-9a-f]{6}|[0-9a-f]{12})$/;

/**
 * What a person's personal space is called for people: their name, and what
 * it holds (D120). Made from the owner's account at each answer and stored
 * nowhere. Null when the account has no name: the space then shows its own name.
 */
export function personalSpaceLabel(fullName: string, app: SpaceApp): string | null {
  const name = fullName.replace(/\s+/g, ' ').trim();
  return name === '' ? null : `${name}'s ${app === 'knowledge' ? 'Knowledge' : 'Skills and Tools'}`;
}

export { refuseCrMirrorWithoutBothWays, type SpaceConnectionCheck };

/** A space as people see it: where its content is kept, and how the last exchange with its repository went. */
export interface SpaceSummary {
  readonly id: string;
  readonly app: SpaceApp;
  readonly name: string;
  /**
   * What people read as the space's name. The name itself, but for a
   * personal space, which is called after its owner here and nowhere else:
   * paths, addresses and tools use `name`.
   */
  readonly label: string;
  /** One line on what the space is for; `''` when nobody wrote one. */
  readonly description: string;
  readonly kind: SpaceRecord['kind'];
  /**
   * Where the content is kept. `hexis`: a repository Hexis keeps. `mirror`:
   * a git repository on a host. `database`: no repository.
   */
  readonly source: 'hexis' | 'mirror' | 'database';
  /** The key of the repository, as branch references carry it; null for `database`. */
  readonly repositoryKey: string | null;
  /**
   * The branch people read the space on, as the application names it: the
   * default branch of its repository, as a branch reference. The file routes
   * take it as their branch. For `database`, the space's own one branch
   * (`databaseSpaceRef`): it has no other, so no drafts.
   */
  readonly defaultBranch: string;
  /** The folder of the repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  /** For a mirror: its address, branch and settings. Never the token: only whether one is stored. */
  readonly mirror: {
    readonly url: string;
    readonly branch: string;
    readonly hasToken: boolean;
    /** No token of its own: git uses the deployment's connection to the host (its GitHub App). */
    readonly usesConnection: boolean;
    readonly syncDirection: RepositorySyncDirection;
    readonly crMirror: RepositoryCrMirror | null;
    readonly lastSyncAt: string | null;
    /** The commit of the repository's branch the last exchange ended on. */
    readonly lastSyncCommit: string | null;
    readonly lastSyncError: string | null;
    /** Why it failed, for the interface to act on: `credentials` asks for a new token. Null with no error. */
    readonly lastSyncErrorKind: RepositorySyncErrorKind | null;
  } | null;
}

export interface CreateSpaceRequest {
  readonly app: SpaceApp;
  readonly name: string;
  /** Leave out for a space kept by Hexis. */
  readonly mirror?: {
    readonly url: string;
    /** Required for a repository this deployment does not mirror yet. */
    readonly token?: string;
    /** The branch to mirror. Default: the one the host calls its default. */
    readonly branch?: string;
    /** The folder of the repository that is the space. Default: the whole repository. */
    readonly folder?: string;
    readonly syncDirection?: RepositorySyncDirection;
    readonly crMirror?: RepositoryCrMirror | null;
  };
  /** The id of the user who makes it. */
  readonly createdBy?: string | null;
  /** That person's address: the new space starts open to them, and to Admin. */
  readonly creatorEmail?: string | null;
}

export interface UpdateSpaceRequest {
  readonly name?: string;
  readonly description?: string;
  /** Show the space in the other app. Not for a space the deployment was set up with. */
  readonly app?: SpaceApp;
  /** Replace the mirror's token. */
  readonly token?: string;
  readonly syncDirection?: RepositorySyncDirection;
  readonly crMirror?: RepositoryCrMirror | null;
  /**
   * Keep the content somewhere else from now on: connect a space kept by
   * Hexis to an empty git repository, or have Hexis keep what a mirror shows.
   * The other fields of the same request are applied after it.
   */
  readonly source?: SpaceSourceRequest;
  /** The id of the user who asks, for the repository a change of `source` makes. */
  readonly by?: string | null;
}

export interface SpacesServiceDeps {
  spaces: ISpaceStore;
  repositories: IRepositoryStore;
  registry: Pick<IRepositoryRegistry, 'changed'>;
  directory: Pick<ISpaceDirectory, 'changed'>;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /** Encrypt a token for `repositories.credential_sealed`; null on a deployment with no encryption key. */
  seal: ((token: string) => string) | null;
  /** What is wrong with `url` as a repository address (https only, no internal host), or null. */
  addressProblem: (url: string) => string | null;
  /** Ask the host whether this address and token can read AND push. */
  checkConnection: (connection: { url: string; token: string; username: string }) => Promise<SpaceConnectionCheck>;
  /**
   * Make the repository Hexis keeps under this key, with this default branch
   * and a first commit. Does nothing when it is there.
   */
  ensureManagedRepository: (repositoryKey: string, defaultBranch: string) => Promise<void>;
  /**
   * Make the person who made a space the owner of its top, in the transaction that makes the space. Absent: the space starts open to
   * Admin only.
   */
  grantOwner?: (spaceId: string, creator: { userId: string | null; email: string }, tx: DbExecutor) => Promise<void>;
  /** Say, once the space is saved, that its rules changed. */
  ownerGranted?: (spaceId: string) => void;
  /** The name on a person's account, for the label of their personal space. Absent: a personal space shows its own name. */
  nameOf?: (userId: string) => Promise<string>;
  /**
   * Told once a person's personal space was made, before it is answered:
   * what they kept in a personal folder before spaces moves in here. A
   * failure is logged and does not undo the space.
   */
  personalMade?: (space: SpaceSummary, person: { userId: string; email: string; fullName: string }) => Promise<void>;
  /** Open on this server every repository that is new to it. Absent: they are opened by whoever reads the directory. */
  openNewRepositories?: () => Promise<unknown>;
  /**
   * A token for the repository at this address from the deployment's own
   * connection to its host (its GitHub App), or null when that connection
   * does not reach it. Absent: there is no such connection.
   */
  connectedToken?: (url: string) => Promise<string | null>;
  /** The repositories that connection reaches, for a person to pick from. Absent, or null: there is none. */
  connectedRepositories?: () => Promise<Array<{ fullName: string; url: string }> | null>;
  /** The branches of one of those repositories, and the folders at its root on one branch. Null when the connection does not reach it. */
  connectedRepositoryInside?: (
    fullName: string,
    branch?: string,
  ) => Promise<{ defaultBranch: string; branch: string; branches: string[]; folders: string[] } | null>;
  /** Changes where an existing space keeps its content. Absent: such a change is refused. */
  sourceChange?: Pick<SpaceSourceChange, 'change'>;
  /** What becomes of a removed space and of the repository it leaves. Absent: a removed space keeps everything. */
  bin?: Pick<SpaceBin, 'spaceRemoved'>;
  /** The first repository's layout and default branch, for the first spaces. */
  first: {
    /** What the settings say of it now. An empty default branch: it is not set up yet. */
    facts: () => FirstRepositoryFacts;
    /** The folders the first spaces are: knowledge, skills, plugins, and the dashboards folder. */
    folders: () => { knowledge: string; skills: string; plugins: string; dashboards: string };
    /** Folders the distribution kept pages in besides those, each a Knowledge space too when it is there. */
    moreFolders?: readonly string[];
    /** The names of the files and folders at the root of the first repository's default branch. */
    rootNames: () => Promise<readonly string[]>;
    /**
     * Whether the first spaces were made already, kept by the deployment: they
     * are made ONCE, so a deployment whose every space was removed since is
     * not given them again at its next start. Absent: judged by whether any
     * space was ever made.
     */
    seeded?: { was: () => Promise<boolean>; mark: () => Promise<void> };
  };
}

const refuse = (message: string, kind: string, status = 400): never => {
  throw new SpaceRefusedError(message, status, kind);
};

/** The same repository address, however it was typed: no trailing slash or `.git`, host in lower case. */
export function normalizedRepositoryUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname}`;
  } catch {
    return trimmed;
  }
}

/** A repository key made from a space's name: lowercase letters, digits and hyphens, at most 32 characters. */
export function repositoryKeyFromName(name: string): string {
  const slug = name
    .normalize('NFKD')
    // The accents NFKD split off their letters: `Ü` is `u` here, not `u-`.
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  return slug === '' || slug === PRIMARY_REPOSITORY_KEY ? 'space' : slug;
}

/**
 * Making, changing and removing spaces, and the repositories behind them.
 *
 * A space is one of:
 *  - the whole, or a folder, of a repository Hexis keeps ("Kept by Hexis");
 *  - a folder, or the whole, of a git repository on a host ("mirror");
 *  - kept in the database only (a personal space).
 * The spaces a deployment older than spaces is given for the folders it had
 * ({@link seedFirstSpaces}) are spaces like any other.
 *
 * Every change ends by telling the repository registry and the space
 * directory, so every server-worker sees it.
 */
export class SpacesService {
  constructor(private readonly deps: SpacesServiceDeps) {}

  /** Every live space, with where its content is kept. */
  /**
   * Every space, or those of one app. With `visible`, only the spaces it
   * answers true for: it is asked before a personal space's owner is looked up
   * for the label, so a list for one person reads no other person's account.
   */
  async list(app?: SpaceApp, visible?: (space: SpaceSummary) => Promise<boolean>): Promise<SpaceSummary[]> {
    let records = await this.deps.spaces.list(app ? { app } : undefined);
    if (records.length === 0) {
      // A deployment set up after it started got its first repository after
      // the start made the first spaces, so they are made when first asked
      // for. With any space ever made, this is one query that finds it.
      const made = await this.seedFirstSpaces().then(
        () => true,
        (err: unknown) => {
          log.warn('the first spaces could not be made yet:', { err });
          return false;
        },
      );
      if (made) records = await this.deps.spaces.list(app ? { app } : undefined);
    }
    const repositories = await this.deps.repositories.list();
    const byId = new Map(repositories.map((repository) => [repository.id, repository]));
    const all = records.map((record) => ({ record, repository: record.repositoryId ? (byId.get(record.repositoryId) ?? null) : null }));
    const shown = visible ? await Promise.all(all.map(({ record, repository }) => visible(summaryOf(record, repository, record.name)))) : null;
    return Promise.all(all.filter((_, i) => !shown || shown[i]).map(({ record, repository }) => this.summarise(record, repository)));
  }

  /** A space as people see it, a personal one under its owner's name (`personalSpaceLabel`). */
  private async summarise(record: SpaceRecord, repository: RepositoryRecord | null, ownerName?: string): Promise<SpaceSummary> {
    // A name its owner gave it themselves is what it is called.
    if (record.kind !== 'personal' || !record.ownerUserId || !NAME_AS_MADE.test(record.name)) return summaryOf(record, repository, record.name);
    const fullName =
      ownerName ??
      (await this.deps.nameOf?.(record.ownerUserId).catch((err: unknown) => {
        log.warn('the owner of a personal space could not be read, so the space is shown under its own name:', { err });
        return '';
      })) ??
      '';
    return summaryOf(record, repository, personalSpaceLabel(fullName, record.app) ?? record.name);
  }

  /**
   * The repositories a person can pick for a new mirror without typing an
   * address or a token: those the deployment's connection to its git host
   * reaches, each with how many spaces already show it.
   */
  async repositoryChoices(): Promise<{ connected: boolean; repositories: Array<{ fullName: string; url: string; spaces: number }> }> {
    const reached = (await this.deps.connectedRepositories?.()) ?? null;
    if (!reached) return { connected: false, repositories: [] };
    const [spaces, repositories] = await Promise.all([this.deps.spaces.list(), this.deps.repositories.list()]);
    const idOf = new Map(
      repositories.flatMap((repository) => (repository.url ? [[normalizedRepositoryUrl(repository.url).toLowerCase(), repository.id] as const] : [])),
    );
    return {
      connected: true,
      repositories: reached.map((choice) => {
        const id = idOf.get(normalizedRepositoryUrl(choice.url).toLowerCase());
        return { ...choice, spaces: id ? spaces.filter((space) => space.repositoryId === id).length : 0 };
      }),
    };
  }

  /**
   * What a person picks from inside one of those repositories: its branches,
   * and the folders at its root with the space each already is. The whole
   * repository is the folder `''`. Null for a repository the connection does
   * not reach.
   */
  async repositoryChoice(
    fullName: string,
    branch?: string,
  ): Promise<{ defaultBranch: string; branch: string; branches: string[]; folders: Array<{ folder: string; space: string | null }> } | null> {
    const inside = (await this.deps.connectedRepositoryInside?.(fullName, branch)) ?? null;
    if (!inside) return null;
    const choice = ((await this.deps.connectedRepositories?.()) ?? []).find((c) => c.fullName.toLowerCase() === fullName.toLowerCase());
    const [spaces, repositories] = await Promise.all([this.deps.spaces.list(), this.deps.repositories.list()]);
    const mirrored = choice
      ? repositories.find((repository) => repository.url !== null && normalizedRepositoryUrl(repository.url).toLowerCase() === normalizedRepositoryUrl(choice.url).toLowerCase())
      : undefined;
    const spaceOf = (folder: string): string | null =>
      mirrored ? (spaces.find((space) => space.repositoryId === mirrored.id && space.folder.toLowerCase() === folder.toLowerCase())?.name ?? null) : null;
    return {
      defaultBranch: inside.defaultBranch,
      // A repository that is mirrored already is mirrored on one branch (C15): that is the only one to pick.
      branch: mirrored ? mirrored.defaultBranch : inside.branch,
      branches: mirrored ? [mirrored.defaultBranch] : inside.branches,
      folders: ['', ...inside.folders].map((folder) => ({ folder, space: spaceOf(folder) })),
    };
  }

  async get(id: string): Promise<SpaceSummary | null> {
    const record = await this.deps.spaces.byId(id);
    if (!record || record.deletedAt) return null;
    const repository = record.repositoryId ? await this.deps.repositories.byId(record.repositoryId) : null;
    return this.summarise(record, repository);
  }

  /** The person's personal space of `app`, or null when they have not asked for one. */
  async personalOf(userId: string, app: SpaceApp, ownerName?: string): Promise<SpaceSummary | null> {
    const mine = (await this.deps.spaces.list({ app })).find((space) => space.kind === 'personal' && space.ownerUserId === userId);
    return mine ? this.summarise(mine, null, ownerName) : null;
  }

  /**
   * The person's personal space of `app`: the one they have, or a new one
   * (D119, D123). Shown under their name (D120) and stored under a neutral
   * one (`personalSpaceName`), kept in the database only (D33), and theirs
   * alone: they own its top, and Admin has no floor in it (D118).
   */
  async ensurePersonal(person: { userId: string; email: string; fullName: string }, app: SpaceApp): Promise<SpaceSummary> {
    for (let n = 1; ; n += 1) {
      const existing = await this.personalOf(person.userId, app, person.fullName);
      if (existing) return existing;
      try {
        const record = await this.deps.transact(async (tx) => {
          const space = await this.deps.spaces.create(
            { app, name: personalSpaceName(app, randomBytes(3).toString('hex')), kind: 'personal', ownerUserId: person.userId, createdBy: person.userId },
            tx,
          );
          await this.deps.grantOwner?.(space.id, { userId: person.userId, email: person.email.trim().toLowerCase() }, tx);
          return space;
        });
        this.deps.ownerGranted?.(record.id);
        await this.deps.directory.changed();
        const made = await this.summarise(record, null, person.fullName);
        await this.deps.personalMade?.(made, person).catch((err: unknown) => {
          log.warn(`what "${made.name}" held before spaces could not be moved into it:`, { err });
        });
        return made;
      } catch (err) {
        const kind = err instanceof SpaceRefusedError ? err.payload?.kind : undefined;
        // Made at the same moment by another call of theirs: the next turn finds it.
        if (kind === 'space-personal-exists') continue;
        // Another space has that name: the next turn makes another code.
        if (kind !== 'space-name-taken' || n >= MAX_NAME_TRIES) throw err;
      }
    }
  }

  /**
   * The spaces a deployment that had one repository before spaces existed
   * starts with: those of its knowledge, skills, plugins and dashboards
   * folders that are there. Each is named after its folder, so every path
   * written before spaces existed still leads where it led. A new deployment
   * has none of the folders, and so starts with no space (D114). Run at every
   * start: the first repository's row is brought in step with the settings
   * each time, and the spaces are made only while no space exists. Does
   * nothing before the first repository has a default branch.
   */
  async seedFirstSpaces(): Promise<void> {
    const facts = this.deps.first.facts();
    if (!facts.defaultBranch) return;
    const primary = await this.deps.repositories.ensureFirst(facts);
    const seeded = this.deps.first.seeded;
    if (await seeded?.was()) return;
    if ((await this.deps.spaces.list({ includeDeleted: true })).length > 0) {
      // Made by an earlier start, or a space was made by hand: either way there is nothing to seed, now or later.
      await seeded?.mark();
      return;
    }
    const folders = this.deps.first.folders();
    const rootNames = new Set(await this.deps.first.rootNames());
    const wanted = (
      [
        { app: 'knowledge', folder: folders.knowledge },
        { app: 'skills', folder: folders.skills },
        { app: 'skills', folder: folders.plugins },
        { app: 'knowledge', folder: folders.dashboards },
        // A deployment may have given one of its own roots such a name: it is that space already.
        ...(this.deps.first.moreFolders ?? []).filter((folder) => !Object.values(folders).includes(folder)).map((folder) => ({ app: 'knowledge' as const, folder })),
      ] satisfies Array<{ app: SpaceApp; folder: string }>
    ).filter(({ folder }) => rootNames.has(folder));
    if (wanted.length === 0) {
      // A new deployment: it has none of the folders, and is never given spaces for them.
      await seeded?.mark();
      return;
    }
    try {
      await this.deps.transact(async (tx) => {
        for (const { app, folder } of wanted) {
          await this.deps.spaces.create({ app, name: folder, repositoryId: primary.id, folder }, tx);
        }
      });
    } catch (err) {
      // Another server-worker starting at the same moment made them: the names are unique.
      if (err instanceof SpaceRefusedError && (await this.deps.spaces.list()).length > 0) return;
      throw err;
    }
    await seeded?.mark();
    log.info(`made the first spaces: ${wanted.map((space) => space.folder).join(', ')}`);
    await this.deps.directory.changed();
  }

  /** Make a space: kept by Hexis, or a mirror of a git repository. */
  async create(request: CreateSpaceRequest): Promise<SpaceSummary> {
    // Refused before anything is made for it; the store checks the name again, inside its transaction.
    const nameProblem = spaceNameProblem(request.name);
    if (nameProblem) refuse(nameProblem, 'space-name-invalid');
    await this.refuseNameOfFirstRepositoryEntry(request.name);
    if ((await this.deps.spaces.byName(request.name))?.viaFormerName === false) {
      refuse(`A space named "${request.name}" already exists.`, 'space-name-taken', 409);
    }
    const record = request.mirror ? await this.createMirror(request, request.mirror) : await this.createKeptByHexis(request);
    if (request.creatorEmail?.trim()) this.deps.ownerGranted?.(record.id);
    await this.deps.registry.changed();
    await this.deps.directory.changed();
    // Before the answer: a write that follows it at once must find the
    // repository open here, and not arrive while it is being opened. A
    // repository that cannot be opened now is opened later, and the space is
    // made all the same.
    await this.deps.openNewRepositories?.().catch((err: unknown) => {
      log.warn(`the repository of the new space "${request.name}" is not open on this server yet:`, { err });
    });
    return (await this.get(record.id))!;
  }

  private async createKeptByHexis(request: CreateSpaceRequest): Promise<SpaceRecord> {
    const key = await this.freeRepositoryKey(request.name);
    // The folder first: a row with no repository behind it would fail every read. A folder with no row is found again by its key.
    await this.deps.ensureManagedRepository(key, MANAGED_DEFAULT_BRANCH);
    return this.deps.transact(async (tx) => {
      const repository = await this.deps.repositories.create(
        { key, source: 'managed', defaultBranch: MANAGED_DEFAULT_BRANCH, syncDirection: 'hexis', createdBy: request.createdBy ?? null },
        tx,
      );
      return this.createOwned(request, repository.id, '', tx);
    });
  }

  /** The space, closed to everyone but the person who makes it (and Admin): without that they could not use it. */
  private async createOwned(request: CreateSpaceRequest, repositoryId: string, folder: string, tx: DbExecutor): Promise<SpaceRecord> {
    const space = await this.deps.spaces.create({ app: request.app, name: request.name, repositoryId, folder, createdBy: request.createdBy ?? null }, tx);
    const email = request.creatorEmail?.trim().toLowerCase();
    if (email) await this.deps.grantOwner?.(space.id, { userId: request.createdBy ?? null, email }, tx);
    return space;
  }

  private async createMirror(request: CreateSpaceRequest, mirror: NonNullable<CreateSpaceRequest['mirror']>): Promise<SpaceRecord> {
    const { url, syncDirection, crMirror } = mirrorSettingsOf(mirror, this.deps);
    const folder = (mirror.folder ?? '').trim().replace(/^\/+|\/+$/g, '');

    // A second space of a repository this deployment already mirrors: another folder of the same repository.
    const existing = (await this.deps.repositories.list()).find(
      (repository) => repository.source === 'external' && repository.url !== null && normalizedRepositoryUrl(repository.url) === normalizedRepositoryUrl(url),
    );
    if (existing) {
      if (mirror.branch && mirror.branch !== existing.defaultBranch) {
        refuse(
          `This deployment already mirrors that repository on the branch "${existing.defaultBranch}". A repository is mirrored on one branch.`,
          'repository-branch-differs',
          409,
        );
      }
      return this.deps.transact(async (tx) => {
        if (mirror.token) await this.deps.repositories.update(existing.id, { credentialSealed: this.sealed(mirror.token) }, tx);
        return this.createOwned(request, existing.id, folder, tx);
      });
    }

    const { sealed, check } = await connectedMirror(url, mirror.token, this.deps);
    const branch = mirror.branch?.trim() || check.defaultBranch || MANAGED_DEFAULT_BRANCH;
    if (!check.empty && !check.branches.includes(branch)) {
      refuse(`The repository has no branch "${branch}".`, 'repository-branch-unknown');
    }
    const key = await this.freeRepositoryKey(repositoryNameOf(url) || request.name);
    return this.deps.transact(async (tx) => {
      const repository = await this.deps.repositories.create(
        { key, source: 'external', url, credentialSealed: sealed, defaultBranch: branch, syncDirection, crMirror, createdBy: request.createdBy ?? null },
        tx,
      );
      return this.createOwned(request, repository.id, folder, tx);
    });
  }

  /** Change a space: its name, and for a mirror its token and how it syncs. */
  async update(id: string, request: UpdateSpaceRequest): Promise<SpaceSummary | null> {
    const record = await this.deps.spaces.byId(id);
    if (!record || record.deletedAt) return null;
    const repository = record.repositoryId ? await this.deps.repositories.byId(record.repositoryId) : null;
    const changesMirror = request.token !== undefined || request.syncDirection !== undefined || request.crMirror !== undefined;
    if (request.source !== undefined) {
      if (changesMirror) {
        refuse(
          'Change where the content is kept on its own. The token and the sync settings of the new repository are sent with it.',
          'space-request-invalid',
        );
      }
      if (!this.deps.sourceChange) refuse('This deployment cannot change where a space keeps its content.', 'space-source-change-unavailable', 409);
    }
    if (changesMirror && repository?.source !== 'external') {
      refuse('Only a space that mirrors a git repository has a token and sync settings.', 'space-not-a-mirror');
    }
    if (request.name !== undefined && request.name !== record.name) await this.refuseNameOfFirstRepositoryEntry(request.name, record);
    if (request.description !== undefined && request.description.trim().length > MAX_DESCRIPTION) {
      refuse(`The description can be at most ${MAX_DESCRIPTION} characters.`, 'space-description-too-long');
    }
    // After everything that can refuse the rest of the request: the content is copied once.
    if (request.source !== undefined) await this.deps.sourceChange!.change(record, repository, request.source, request.by ?? null);
    if (changesMirror && repository) {
      const syncDirection = request.syncDirection ?? repository.syncDirection;
      // Going back to "edited in Hexis" ends change-request mirroring, unless the same request says otherwise (and is then refused).
      const crMirror = request.crMirror !== undefined ? request.crMirror : syncDirection === 'hexis' ? null : repository.crMirror;
      refuseCrMirrorWithoutBothWays(syncDirection, crMirror);
      if (request.token !== undefined) {
        if (!request.token) refuse('The access token cannot be empty.', 'repository-token-missing');
        const check = await this.deps.checkConnection({ url: repository.url ?? '', token: request.token, username: gitUsernameForUrl(repository.url) });
        if (check.outcome !== 'connected') refuse(check.error, check.outcome === 'read-only' ? 'repository-read-only' : 'repository-rejected');
      }
      await this.deps.repositories.update(repository.id, {
        syncDirection,
        crMirror,
        ...(request.token !== undefined ? { credentialSealed: this.sealed(request.token) } : {}),
      });
    }
    if (request.name !== undefined && request.name !== record.name) await this.deps.spaces.rename(id, request.name);
    if (request.description !== undefined || request.app !== undefined) {
      await this.deps.spaces.describe(id, { description: request.description?.trim(), app: request.app });
    }
    await this.deps.registry.changed();
    await this.deps.directory.changed();
    return this.get(id);
  }

  /**
   * Remove a space. A mirror leaves Hexis at once: its repository stays on
   * its host as it is, and goes from this deployment when no other space
   * uses it. A space kept by Hexis goes to the bin, where it and its content
   * stay for 30 days (`SpaceBin`). Answers whether a live space was there.
   */
  async remove(id: string): Promise<boolean> {
    const record = await this.deps.spaces.byId(id);
    if (!record || record.deletedAt) return false;
    const repository = record.repositoryId ? await this.deps.repositories.byId(record.repositoryId) : null;
    const removed = await this.deps.spaces.softDelete(id);
    if (!removed) return false;
    await this.deps.directory.changed();
    // The space is gone for everyone already. What could not be cleared now is cleared when the bin is emptied of it.
    await this.deps.bin?.spaceRemoved(record, repository).catch((err: unknown) => {
      log.error(`the space "${record.name}" was removed, but what it leaves behind could not be cleared yet:`, { err });
    });
    return true;
  }

  private sealed(token: string | undefined): string {
    return sealedToken(token ?? '', this.deps);
  }

  /**
   * A space's name is the first part of every path into it. While the first
   * repository still has files outside its spaces, a new space must not take
   * the name of one of them, or their paths would lead into the space.
   */
  private async refuseNameOfFirstRepositoryEntry(name: string, renaming?: SpaceRecord): Promise<void> {
    const wanted = name.toLowerCase();
    const first = await this.deps.repositories.byKey(PRIMARY_REPOSITORY_KEY);
    const ownFolder = renaming && first && renaming.repositoryId === first.id ? renaming.folder.toLowerCase() : null;
    if (ownFolder === wanted) return;
    const firstSpaceFolders = first
      ? (await this.deps.spaces.list()).filter((space) => space.repositoryId === first.id).map((space) => space.folder.toLowerCase())
      : [];
    const taken = (await this.deps.first.rootNames()).some((entry) => entry.toLowerCase() === wanted);
    if (taken || firstSpaceFolders.includes(wanted)) {
      refuse(`"${name}" is already the name of a file or folder of this deployment. Choose another name for the space.`, 'space-name-taken', 409);
    }
  }

  /** A key no repository has yet, made from `name`. */
  private freeRepositoryKey(name: string): Promise<string> {
    return freeRepositoryKey(this.deps.repositories, name);
  }
}

/** A key no repository has yet, made from `name`. */
export async function freeRepositoryKey(repositories: Pick<IRepositoryStore, 'byKey'>, name: string): Promise<string> {
  const base = repositoryKeyFromName(name);
  for (let n = 1; n < 1000; n += 1) {
    const key = n === 1 ? base : `${base.slice(0, 32)}-${n}`;
    if (isRepositoryKey(key) && !(await repositories.byKey(key))) return key;
  }
  return refuse('No repository key could be made for that name.', 'repository-key-taken', 409);
}


/** The repository's own name, from its address: the last part of the path, without `.git`. */
export function repositoryNameOf(url: string): string {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return (parts[parts.length - 1] ?? '').replace(/\.git$/i, '');
  } catch {
    return '';
  }
}

function summaryOf(record: SpaceRecord, repository: RepositoryRecord | null, label: string): SpaceSummary {
  const source: SpaceSummary['source'] = !repository ? 'database' : repository.source === 'managed' ? 'hexis' : 'mirror';
  return {
    id: record.id,
    app: record.app,
    name: record.name,
    label,
    description: record.description,
    kind: record.kind,
    source,
    repositoryKey: repository?.key ?? null,
    defaultBranch: repository ? branchRefFor(repository.key, repository.defaultBranch) : databaseSpaceRef(record.id),
    folder: record.folder,
    mirror:
      repository && repository.source === 'external'
        ? {
            url: repository.url ?? '',
            branch: repository.defaultBranch,
            hasToken: repository.credentialSealed !== null,
            // The only mirror made with no token of its own is one the deployment's connection reaches.
            usesConnection: repository.credentialSealed === null,
            syncDirection: repository.syncDirection,
            crMirror: repository.crMirror,
            lastSyncAt: repository.lastSyncAt ? repository.lastSyncAt.toISOString() : null,
            lastSyncCommit: repository.lastSyncCommit,
            lastSyncError: repository.lastSyncError,
            lastSyncErrorKind: repository.lastSyncErrorKind,
          }
        : null,
  };
}

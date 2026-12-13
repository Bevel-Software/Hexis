import { VersionControlDomainError } from '../../shared/domain-errors.js';
import type { IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import type { DbExecutor } from '../database/index.js';
import type {
  IRepositoryRegistry,
  IRepositoryStore,
  RepositoryCrMirror,
  RepositoryRecord,
  RepositorySyncDirection,
} from '../repositories/index.js';
import { gitUsernameForUrl } from '../repositories/index.js';
import type { ManagedSpaceAuthor } from './managed-space-repository.js';
import type { IRepositoryFolders } from './repository-folders.js';
import type { IRepositoryWork } from './repository-work.js';
import type { SpaceBin } from './space-bin.js';
import type { ISpaceDirectory } from './space-directory.js';
import { SpaceRefusedError } from './space-names.js';
import type { ISpaceStore, SpaceRecord } from './spaces.contract.js';
import {
  MANAGED_DEFAULT_BRANCH,
  freeRepositoryKey,
  normalizedRepositoryUrl,
  refuseCrMirrorWithoutBothWays,
  repositoryNameOf,
  type SpaceConnectionCheck,
} from './spaces.service.js';

const log = logger('spaces');

/** Copying a large repository to its host takes longer than an ordinary git call. */
const COPY_TIMEOUT_MS = 10 * 60_000;

/** Where a ref of the folder's content waits in the mirror's local store while it is copied. Never pushed. */
const EXPORT_REFS = 'refs/kb-space-export';

/** Where a space's content is to be kept from now on. */
export type SpaceSourceRequest =
  | {
      readonly kind: 'mirror';
      readonly url: string;
      /** Required unless the deployment's own connection to the host reaches the repository. */
      readonly token?: string;
      /** The branch the content goes to. Default: the one the host names, else the space's own. */
      readonly branch?: string;
      readonly syncDirection?: RepositorySyncDirection;
      readonly crMirror?: RepositoryCrMirror | null;
    }
  | { readonly kind: 'hexis' };

export interface SpaceSourceChangeDeps {
  spaces: Pick<ISpaceStore, 'list' | 'moveToRepository'>;
  repositories: Pick<IRepositoryStore, 'list' | 'byKey' | 'create'>;
  registry: Pick<IRepositoryRegistry, 'changed'>;
  directory: Pick<ISpaceDirectory, 'changed'>;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /** Encrypt a token for `repositories.credential_sealed`; null on a deployment with no encryption key. */
  seal: ((token: string) => string) | null;
  /** What is wrong with `url` as a repository address, or null. */
  addressProblem: (url: string) => string | null;
  /** Ask the host whether this address and token can read AND push, and whether the repository is empty. */
  checkConnection: (connection: { url: string; token: string; username: string }) => Promise<SpaceConnectionCheck>;
  /** A token from the deployment's own connection to the host, when it reaches the repository. */
  connectedToken?: (url: string) => Promise<string | null>;
  git: Pick<IGitRunner, 'run'>;
  /** The folder of the repository Hexis keeps under this key: what its working copies fetch from and push to. */
  managedDir: (repositoryKey: string) => string;
  /** The folder of a repository's local store on this server. Git run there carries that repository's credential. */
  storeDir: (repositoryKey: string) => string;
  /** Make the local store of a repository that has a row, and fetch it once. */
  openRepository: (repositoryKey: string) => Promise<void>;
  /** Open on this server every repository that is new to it. */
  openNewRepositories?: () => Promise<unknown>;
  /** What is open on a repository's branches. */
  work: IRepositoryWork;
  bin: Pick<SpaceBin, 'discardRepository'>;
  folders: IRepositoryFolders;
  /** Who a commit Hexis makes while copying is made by. */
  author: ManagedSpaceAuthor;
}

const refuse = (message: string, kind: string, status = 400): never => {
  throw new SpaceRefusedError(message, status, kind);
};

/**
 * Changing where an existing space keeps its content.
 *
 * Each change is a MOVE TO A NEW REPOSITORY, with a key of its own. The
 * repository the space had is never pointed at another address: a local
 * repository whose address changed is taken for another repository and set
 * aside (`kb-repository.ts`), and people's work with it.
 *
 * The order is always: copy the content, then move the space in the
 * database, then take the old repository off this deployment. Until the
 * move, the space works where it was. After it, a failure leaves only the
 * old repository behind.
 */
export class SpaceSourceChange {
  constructor(private readonly deps: SpaceSourceChangeDeps) {}

  /** Keep the space's content where `source` says. Does nothing when it is kept there already. */
  async change(space: SpaceRecord, repository: RepositoryRecord | null, source: SpaceSourceRequest, by: string | null = null): Promise<void> {
    if (!repository) {
      return refuse('This space is kept in the database only. Where its content is kept cannot be changed.', 'space-has-no-repository', 409);
    }
    if (repository.source === 'primary') {
      return refuse(
        'This space is one the deployment was set up with. Its content stays in the repository of the deployment.',
        'space-is-first',
        409,
      );
    }
    if (source.kind === 'hexis') {
      if (repository.source === 'managed') return;
      await this.toHexis(space, repository, by);
      return;
    }
    if (repository.source === 'external') {
      if (repository.url !== null && normalizedRepositoryUrl(repository.url) === normalizedRepositoryUrl(source.url)) return;
      return refuse(
        'This space already mirrors a git repository. To show another repository, make a new space that mirrors it.',
        'space-already-mirror',
        409,
      );
    }
    await this.toMirror(space, repository, source, by);
  }

  /** A space kept by Hexis is connected to an empty git repository: its content and history go there. */
  private async toMirror(
    space: SpaceRecord,
    old: RepositoryRecord,
    mirror: Extract<SpaceSourceRequest, { kind: 'mirror' }>,
    by: string | null,
  ): Promise<void> {
    const { deps } = this;
    const others = (await deps.spaces.list()).filter((other) => other.repositoryId === old.id && other.id !== space.id);
    if (others.length > 0 || space.folder !== '') {
      refuse(
        'This space shares its repository with other spaces, so it cannot be connected to a git repository. Make a new space that mirrors the repository instead.',
        'space-shares-repository',
        409,
      );
    }
    const url = mirror.url.trim();
    const problem = deps.addressProblem(url);
    if (problem) refuse(problem, 'repository-address-invalid');
    const syncDirection = mirror.syncDirection ?? 'hexis';
    const crMirror = mirror.crMirror ?? null;
    refuseCrMirrorWithoutBothWays(syncDirection, crMirror);
    const mirrored = (await deps.repositories.list()).some(
      (repository) => repository.source === 'external' && repository.url !== null && normalizedRepositoryUrl(repository.url) === normalizedRepositoryUrl(url),
    );
    if (mirrored) {
      refuse(
        'This deployment already mirrors that repository. A space that has content of its own can be connected only to an empty repository.',
        'repository-already-mirrored',
        409,
      );
    }

    // As a new mirror: a typed token is kept with the repository, and with none the deployment's own connection is used.
    const typed = mirror.token ?? '';
    const connected = typed ? null : ((await deps.connectedToken?.(url)) ?? null);
    const token = typed || connected || '';
    if (!token) refuse('An access token is needed to mirror a repository: Hexis writes to it.', 'repository-token-missing');
    const sealed = typed ? this.sealed(typed) : null;
    const check = await deps.checkConnection({ url, token, username: gitUsernameForUrl(url) });
    if (check.outcome === 'rejected') return refuse(check.error, 'repository-rejected');
    if (check.outcome === 'read-only') {
      return refuse(
        `${check.error} Hexis saves changes into the repository, so a repository it may only read cannot be mirrored.`,
        'repository-read-only',
      );
    }
    if (!check.empty) {
      refuse(
        'This space already has content of its own, so it can be connected only to an empty repository. To show a repository that has content, make a new space that mirrors it.',
        'repository-not-empty',
        409,
      );
    }

    const from = deps.managedDir(old.key);
    const fromRef = `refs/heads/${old.defaultBranch}`;
    await this.refuseOpenWork(old, await this.unmergedBranches(old, [from, deps.storeDir(old.key)]));
    const tip = await this.tipOf(from, fromRef);
    if (!tip) {
      return refuse('The content of this space could not be read on this server. Try again in a minute.', 'space-repository-unreadable', 409);
    }
    await this.refuseUnpushed(old, fromRef, tip);
    const branch = mirror.branch?.trim() || check.defaultBranch || old.defaultBranch;
    if (!(await this.gitOk(from, ['check-ref-format', '--branch', branch]))) {
      refuse(`"${branch}" cannot be the name of a branch.`, 'repository-branch-invalid');
    }

    // The row first: git reaches the host with the token in it, by the folder the command runs in.
    const key = await freeRepositoryKey(deps.repositories, repositoryNameOf(url) || space.name);
    const made = await deps.repositories.create({
      key,
      source: 'external',
      url,
      credentialSealed: sealed,
      defaultBranch: branch,
      syncDirection,
      crMirror,
      createdBy: by,
    });
    /** From here on the host may hold some of the content, whatever the push answered. */
    let pushStarted = false;
    try {
      await deps.registry.changed();
      await deps.openRepository(key);
      const store = deps.storeDir(key);
      const tracking = `refs/remotes/origin/${branch}`;
      // Into the place a fetch from the host would write it, so the local store is right once the push lands.
      await deps.git.run(store, ['fetch', '--no-tags', '--no-write-fetch-head', '--quiet', from, `+${fromRef}:${tracking}`], {
        timeoutMs: COPY_TIMEOUT_MS,
      });
      pushStarted = true;
      await deps.git.run(store, ['push', '--quiet', 'origin', `${tracking}:refs/heads/${branch}`], { timeoutMs: COPY_TIMEOUT_MS });
      if (!(await deps.spaces.moveToRepository(space.id, made.id, ''))) refuse('There is no such space.', 'space-not-found', 404);
    } catch (err) {
      await deps.bin.discardRepository(made.id).catch((undo: unknown) => {
        log.error(`the repository "${key}", made for a change that failed, could not be taken off this deployment again:`, { err: undo });
      });
      throw failed(
        err,
        pushStarted
          ? 'The content could not be copied to the repository, so the space stays as it was. If the repository is no longer empty, empty it before you try again.'
          : 'The content could not be copied to the repository, so the space stays as it was.',
      );
    }
    await this.moved(space, old, { dir: from, ref: fromRef, tip });
  }

  /** A mirror stops mirroring: Hexis keeps the content from now on. The repository on its host is not touched. */
  private async toHexis(space: SpaceRecord, old: RepositoryRecord, by: string | null): Promise<void> {
    const { deps } = this;
    await this.refuseOpenWork(old, []);
    const store = deps.storeDir(old.key);
    // What Hexis shows: the branch as this server has it, which holds every commit made here.
    const local = `refs/heads/${old.defaultBranch}`;
    const fromRef = (await this.tipOf(store, local)) ? local : `refs/remotes/origin/${old.defaultBranch}`;
    const tip = await this.tipOf(store, fromRef);
    if (!tip) {
      return refuse(
        'The repository of this space is not open on this server yet. Use "Sync now", then try again.',
        'space-repository-unreadable',
        409,
      );
    }

    const key = await freeRepositoryKey(deps.repositories, space.name);
    const dir = deps.managedDir(key);
    // A folder left under this key by something else is not ours to fill, nor to remove if this fails.
    if (await this.gitOk(store, ['rev-parse', '--git-dir'], { GIT_DIR: dir })) {
      refuse(
        `A repository named "${key}" is already on this server's disk, with no space that uses it. Ask whoever runs the deployment to look at it.`,
        'repository-folder-taken',
        409,
      );
    }
    try {
      await deps.git.run(store, ['init', '--bare', '--quiet', `--initial-branch=${MANAGED_DEFAULT_BRANCH}`, dir]);
      const target = `refs/heads/${MANAGED_DEFAULT_BRANCH}`;
      if (space.folder === '') {
        // The whole repository: the branch with its history.
        await deps.git.run(dir, ['fetch', '--no-tags', '--no-write-fetch-head', '--quiet', store, `${fromRef}:${target}`], {
          timeoutMs: COPY_TIMEOUT_MS,
        });
      } else {
        // A folder of it: what the folder holds now, at the root, as one commit.
        const exported = `${EXPORT_REFS}/${key}`;
        await deps.git.run(store, ['update-ref', exported, await this.commitOfFolder(store, tip, space.folder)]);
        try {
          await deps.git.run(dir, ['fetch', '--no-tags', '--no-write-fetch-head', '--quiet', store, `${exported}:${target}`], {
            timeoutMs: COPY_TIMEOUT_MS,
          });
        } finally {
          await deps.git.run(store, ['update-ref', '-d', exported]).catch(() => undefined);
        }
      }
      await deps.transact(async (tx) => {
        const made = await deps.repositories.create(
          { key, source: 'managed', defaultBranch: MANAGED_DEFAULT_BRANCH, syncDirection: 'hexis', createdBy: by },
          tx,
        );
        if (!(await deps.spaces.moveToRepository(space.id, made.id, '', tx))) refuse('There is no such space.', 'space-not-found', 404);
      });
    } catch (err) {
      await deps.folders.remove(key).catch((undo: unknown) => {
        log.error(`the folder of the repository "${key}", made for a change that failed, could not be removed:`, { err: undo });
      });
      throw failed(err, 'The content could not be copied, so the space stays as it was.');
    }
    await this.moved(space, old, { dir: store, ref: fromRef, tip });
  }

  /**
   * The space is at its new repository. Everyone is told, the new repository
   * is opened here, and the old one leaves this deployment when nothing uses
   * it. Nothing here fails the change: the space already works where it is.
   */
  private async moved(space: SpaceRecord, old: RepositoryRecord, copied: { dir: string; ref: string; tip: string }): Promise<void> {
    const { deps } = this;
    await deps.registry.changed();
    await deps.directory.changed();
    await deps.openNewRepositories?.().catch((err: unknown) => {
      log.warn(`the new repository of the space "${space.name}" is not open on this server yet:`, { err });
    });
    try {
      if ((await deps.spaces.list()).some((other) => other.repositoryId === old.id)) return;
      // A save that arrived while the content was copied is in the old repository only. It is kept, for a person to look at.
      const work = await deps.work.of(old.key);
      const late =
        work.waitingSaves > 0 ||
        work.draftsWithSaves.length > 0 ||
        work.changeRequests.length > 0 ||
        (await this.tipOf(copied.dir, copied.ref)) !== copied.tip ||
        (old.source === 'managed' && (await this.unpushedTip(old, copied.ref, copied.tip)) !== null);
      if (late) {
        log.error(
          `the space "${space.name}" was moved to another repository, but its old repository "${old.key}" got changes while the content was copied. ` +
            'It is kept on this deployment, with those changes. They are not in the space.',
        );
        return;
      }
      await deps.bin.discardRepository(old.id);
    } catch (err) {
      log.error(`the old repository "${old.key}" of the space "${space.name}" could not be taken off this deployment:`, { err });
    }
  }

  /** Refuse while branches of the repository hold work that is not in its default branch: their references carry its key and would lead nowhere. */
  private async refuseOpenWork(repository: RepositoryRecord, unmerged: readonly string[]): Promise<void> {
    const work = await this.deps.work.of(repository.key);
    const drafts = [...new Set([...work.draftsWithSaves, ...unmerged])].sort();
    const parts: string[] = [];
    if (work.changeRequests.length > 0) {
      parts.push(`${work.changeRequests.length === 1 ? 'the change request' : 'the change requests'} ${work.changeRequests.map((n) => `#${n}`).join(', ')}`);
    }
    if (drafts.length > 0) parts.push(`${drafts.length === 1 ? 'the draft' : 'the drafts'} ${drafts.map((name) => `"${name}"`).join(', ')}`);
    if (parts.length > 0) {
      refuse(
        `This space has work that is not merged yet: ${parts.join(' and ')}. Merge or close it first, then change where the content is kept. Drafts and change requests do not move with the space.`,
        'space-has-open-work',
        409,
      );
    }
    if (work.waitingSaves > 0) refuse('Some changes of this space are still being saved. Try again in a minute.', 'space-busy', 409);
  }

  /** Refuse while this server holds commits of the branch that the repository Hexis keeps does not have yet. */
  private async refuseUnpushed(repository: RepositoryRecord, ref: string, tip: string): Promise<void> {
    if ((await this.unpushedTip(repository, ref, tip)) !== null) {
      refuse('Some changes of this space are still being saved. Try again in a minute.', 'space-busy', 409);
    }
  }

  /** The commit this server's store has the branch at, when it is not the one copied; null when they agree or the store is not here. */
  private async unpushedTip(repository: RepositoryRecord, ref: string, tip: string): Promise<string | null> {
    const local = await this.tipOf(this.deps.storeDir(repository.key), ref);
    return local !== null && local !== tip ? local : null;
  }

  /** The branches, in any of `dirs`, with commits the default branch does not have. */
  private async unmergedBranches(repository: RepositoryRecord, dirs: readonly string[]): Promise<string[]> {
    const names = new Set<string>();
    for (const dir of dirs) {
      const listed = await this.deps.git
        .run(dir, ['for-each-ref', '--format=%(refname:short)', `--no-merged=refs/heads/${repository.defaultBranch}`, 'refs/heads'])
        // A store that is not on this server has no branch to lose.
        .catch(() => ({ stdout: '' }));
      for (const name of listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) names.add(name);
    }
    return [...names];
  }

  /** A commit, in the repository at `dir`, that holds at its root what `folder` holds at the commit `tip`. */
  private async commitOfFolder(dir: string, tip: string, folder: string): Promise<string> {
    const { git, author } = this.deps;
    // One entry, `<mode> <kind> <id>\t<path>`, or nothing when the commit has no such path.
    const entry = (await git.run(dir, ['ls-tree', '-d', '-z', tip, '--', folder])).stdout.split('\0')[0] ?? '';
    const [, kind, id] = entry.split('\t')[0]!.split(' ');
    if (entry !== '' && (kind !== 'tree' || !id)) throw new Error(`"${folder}" is not a folder of the repository`);
    // A folder nothing was saved into yet: the space starts empty.
    const tree = entry !== '' ? id! : (await git.run(dir, ['mktree'], { input: '' })).stdout.trim();
    const env = {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
    };
    return (await git.run(dir, ['commit-tree', tree, '-m', 'Start the space'], { env })).stdout.trim();
  }

  private async tipOf(dir: string, ref: string): Promise<string | null> {
    return this.deps.git.run(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then(
      (result) => result.stdout.trim() || null,
      () => null,
    );
  }

  private async gitOk(dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<boolean> {
    return this.deps.git.run(dir, args, env ? { env } : undefined).then(
      () => true,
      () => false,
    );
  }

  private sealed(token: string): string {
    if (!this.deps.seal) {
      return refuse(
        'This deployment cannot store an access token yet: its encryption key (SECRETS_ENC_KEY) is not set. Ask whoever runs the deployment to set it.',
        'repository-token-unstorable',
      );
    }
    return this.deps.seal(token);
  }
}

/** A refusal as it came; anything else as a refusal that says the space stays as it was, with what git said. */
function failed(err: unknown, message: string): unknown {
  if (err instanceof VersionControlDomainError) return err;
  log.error('changing where a space keeps its content failed:', { err });
  const said = err instanceof Error ? err.message.split('\n').find((line) => line.trim() !== '')?.trim() : '';
  return new SpaceRefusedError(said ? `${message} (${said})` : message, 502, 'space-source-change-failed');
}

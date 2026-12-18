import type { ISignal } from '../../contracts/state/index.js';
import { DEFAULT_GIT_USERNAME, type GitCredentials } from '../../shared/git.contract.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import type { KbContext } from '../../shared/kb-context.js';
import { logger } from '../../shared/logging.js';
import { PRIMARY_REPOSITORY_KEY } from '../../shared/workspace-id.js';
import type { IRepositoryStore, RepositoryRecord } from './repositories.contract.js';

const log = logger('repositories');

/**
 * The repositories a deployment has BESIDE its first, as every part of a
 * running server needs them: read without waiting, the same on every
 * server-worker, and with what git needs to reach each (its address and its
 * credential).
 *
 * The table is the truth. This keeps a copy of it per server-worker, read
 * again whenever any worker says the table changed ({@link changed}) and when
 * word of a change may have been missed. The knowledge-base context is told
 * each repository's default branch at every read, so "is this the default
 * branch" has one answer everywhere.
 *
 * The repository the deployment was set up with is a row like the others:
 * `byKey`, `urlOf` and `credentialsOf` answer for it too. It is left out of
 * `others` only, for the callers that prepare the repositories beside it.
 */
export interface IRepositoryRegistry {
  /** Read the table. Awaited once at boot, before anything asks. */
  load(): Promise<void>;
  /** Every repository but the first, by key. */
  others(): readonly RepositoryRecord[];
  /** The keys of {@link others}. */
  otherKeys(): readonly string[];
  /** The repository with this key; null when there is none. */
  byKey(repositoryKey: string): RepositoryRecord | null;
  /** The address git fetches from and pushes to; `''` for a repository that is not there. */
  urlOf(repositoryKey: string): string;
  /** What git authenticates with: the token in the repository's row, read at every call, so a replaced token is the next one used. */
  credentialsOf(repositoryKey: string): GitCredentials;
  /** Say that the table changed: this worker reads it now, the others as soon as they hear. */
  changed(): Promise<void>;
  /** Be told after every read of the table, on this worker. Answers how to stop. */
  onLoaded(listener: () => void): () => void;
}

export interface RepositoryRegistryOptions {
  store: Pick<IRepositoryStore, 'list'>;
  /** Told each repository's default branch at every read. */
  kb: Pick<KbContext, 'applyRepositories'>;
  /** The address of a repository Hexis keeps itself (`source: 'managed'`): a folder on this deployment's disk. */
  managedUrl: (repositoryKey: string) => string;
  /**
   * Decrypt a token as a repository's row holds it (`credential_sealed`).
   * Throws, or answers null, for one that cannot be read: a deployment whose
   * encryption key was changed or taken away. Git then runs without a token
   * and the host's refusal is what the person is shown.
   */
  unseal: (sealed: string) => string | null;
  /**
   * The credential for a repository at this address that has no token of its
   * own in its row: the deployment's connection to the host (its GitHub
   * App), when that connection reaches the repository. Null when it does
   * not. Default: there is no such connection.
   */
  connectedCredentials?: (url: string) => GitCredentials | null;
  /** The deployment's signal, so a change made through one server-worker reaches the others. Default: this process only. */
  signal?: ISignal;
}

/** The username a host expects beside a token, read from the repository's address. */
export function gitUsernameForUrl(url: string | null): string {
  let host = '';
  try {
    host = new URL(url ?? '').hostname.toLowerCase();
  } catch {
    return DEFAULT_GIT_USERNAME;
  }
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return 'oauth2';
  if (host === 'bitbucket.org') return 'x-token-auth';
  return DEFAULT_GIT_USERNAME;
}

export class RepositoryRegistry implements IRepositoryRegistry {
  private records: readonly RepositoryRecord[] = [];
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks into this worker's own services
  private readonly listeners = new Set<() => void>();
  private readonly relay: InvalidationRelay<null>;
  /** The row of the repository the deployment was set up with: its address and credential are its row's, like any other's. */
  private first: RepositoryRecord | null = null;
  /** The read in flight, so that two calls at once make one. */
  private loading: Promise<void> | null = null;

  constructor(private readonly opts: RepositoryRegistryOptions) {
    const reload = () => {
      void this.load().catch((err: unknown) => log.error('could not read the repositories again after a change:', { err }));
    };
    this.relay = new InvalidationRelay<null>(opts.signal, { name: 'repositories-changed' }, reload, reload);
  }

  load(): Promise<void> {
    this.loading ??= this.read().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async read(): Promise<void> {
    const all = await this.opts.store.list();
    this.first = all.find((record) => record.key === PRIMARY_REPOSITORY_KEY) ?? null;
    this.records = all.filter((record) => record.key !== PRIMARY_REPOSITORY_KEY);
    this.opts.kb.applyRepositories(new Map(this.records.map((record) => [record.key, record.defaultBranch])));
    for (const listener of this.listeners) listener();
  }

  others(): readonly RepositoryRecord[] {
    return this.records;
  }

  otherKeys(): readonly string[] {
    return this.records.map((record) => record.key);
  }

  byKey(repositoryKey: string): RepositoryRecord | null {
    if (repositoryKey === PRIMARY_REPOSITORY_KEY) return this.first;
    return this.records.find((record) => record.key === repositoryKey) ?? null;
  }

  urlOf(repositoryKey: string): string {
    const record = this.byKey(repositoryKey);
    if (!record) return '';
    return record.source === 'managed' ? this.opts.managedUrl(repositoryKey) : (record.url ?? '');
  }

  credentialsOf(repositoryKey: string): GitCredentials {
    // Asked at every call: a row may gain or lose its token, and the
    // deployment its connection to the host, while this object is held.
    const connected = (): GitCredentials | null => {
      const record = this.byKey(repositoryKey);
      if (!record || record.source !== 'external' || record.credentialSealed || !record.url) return null;
      return this.opts.connectedCredentials?.(record.url) ?? null;
    };
    return {
      username: () => connected()?.username() ?? this.byKey(repositoryKey)?.username ?? gitUsernameForUrl(this.byKey(repositoryKey)?.url ?? null),
      token: () => connected()?.token() ?? this.tokenOf(repositoryKey),
      prepare: async (opts) => {
        await connected()?.prepare?.(opts);
      },
    };
  }

  private tokenOf(repositoryKey: string): string | null {
    const sealed = this.byKey(repositoryKey)?.credentialSealed ?? null;
    if (!sealed) return null;
    try {
      return this.opts.unseal(sealed) || null;
    } catch {
      return null;
    }
  }

  async changed(): Promise<void> {
    await this.load();
    this.relay.announce(null);
  }

  onLoaded(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

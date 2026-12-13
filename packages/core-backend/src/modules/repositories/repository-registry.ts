import type { ISignal } from '../../contracts/state/index.js';
import { DEFAULT_GIT_USERNAME, type GitCredentials } from '../../shared/git.contract.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import type { KbContext } from '../../shared/kb-context.js';
import { logger } from '../../shared/logging.js';
import { PRIMARY_REPOSITORY_KEY } from '../../shared/workspace-id.js';
import type { IRepositoryStore, RepositoryRecord } from './repositories.contract.js';

const log = logger('repositories');

/** How long a token read from the vault is used before it is read again. A rotated token is in use within this time. */
const TOKEN_MAX_AGE_MS = 60_000;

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
 * The first repository is not in here: where it lives and what it
 * authenticates with are settings, as they always were.
 */
export interface IRepositoryRegistry {
  /** Read the table. Awaited once at boot, before anything asks. */
  load(): Promise<void>;
  /** Every repository but the first, by key. */
  others(): readonly RepositoryRecord[];
  /** The keys of {@link others}. */
  otherKeys(): readonly string[];
  /** The repository with this key, the first one excepted; null when there is none. */
  byKey(repositoryKey: string): RepositoryRecord | null;
  /** The address git fetches from and pushes to; `''` for a repository that is not there. */
  urlOf(repositoryKey: string): string;
  /** What git authenticates with. The same object for the same key, so a token it holds is read from the vault once. */
  credentialsOf(repositoryKey: string): GitCredentials;
  /** Say that the table changed: this worker reads it now, the others as soon as they hear. */
  changed(): Promise<void>;
  /** Be told after every read of the table, on this worker. */
  onLoaded(listener: () => void): void;
}

export interface RepositoryRegistryOptions {
  store: Pick<IRepositoryStore, 'list'>;
  /** Told each repository's default branch at every read. */
  kb: Pick<KbContext, 'applyRepositories'>;
  /** The address of a repository Hexis keeps itself (`source: 'managed'`): a folder on this deployment's disk. */
  managedUrl: (repositoryKey: string) => string;
  /** Read a token from the secrets vault by the name a repository's row holds. Null when the vault has none. */
  readSecret: (credentialRef: string) => Promise<string | null>;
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

/** The credential of one repository: a token kept in the vault, read when a command is about to need it. */
class VaultCredentials implements GitCredentials {
  private value: string | null = null;
  private readAt = 0;

  constructor(
    private readonly record: () => RepositoryRecord | null,
    private readonly readSecret: (credentialRef: string) => Promise<string | null>,
  ) {}

  username(): string {
    return gitUsernameForUrl(this.record()?.url ?? null);
  }

  token(): string | null {
    return this.value;
  }

  async prepare(opts?: { refused?: boolean }): Promise<void> {
    const ref = this.record()?.credentialRef ?? null;
    if (!ref) {
      this.value = null;
      return;
    }
    if (!opts?.refused && this.value !== null && Date.now() - this.readAt < TOKEN_MAX_AGE_MS) return;
    this.value = await this.readSecret(ref);
    this.readAt = Date.now();
  }
}

export class RepositoryRegistry implements IRepositoryRegistry {
  private records: readonly RepositoryRecord[] = [];
  // eslint-disable-next-line bevel/no-worker-local-state -- the credential objects this worker built, one per repository; each reads its token from the vault
  private readonly credentials = new Map<string, VaultCredentials>();
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks into this worker's own services
  private readonly listeners = new Set<() => void>();
  private readonly relay: InvalidationRelay<null>;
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
    this.records = all.filter((record) => record.key !== PRIMARY_REPOSITORY_KEY);
    this.opts.kb.applyRepositories(new Map(this.records.map((record) => [record.key, record.defaultBranch])));
    for (const key of [...this.credentials.keys()]) {
      if (!this.records.some((record) => record.key === key)) this.credentials.delete(key);
    }
    for (const listener of this.listeners) listener();
  }

  others(): readonly RepositoryRecord[] {
    return this.records;
  }

  otherKeys(): readonly string[] {
    return this.records.map((record) => record.key);
  }

  byKey(repositoryKey: string): RepositoryRecord | null {
    return this.records.find((record) => record.key === repositoryKey) ?? null;
  }

  urlOf(repositoryKey: string): string {
    const record = this.byKey(repositoryKey);
    if (!record) return '';
    return record.source === 'managed' ? this.opts.managedUrl(repositoryKey) : (record.url ?? '');
  }

  credentialsOf(repositoryKey: string): GitCredentials {
    let credentials = this.credentials.get(repositoryKey);
    if (!credentials) {
      credentials = new VaultCredentials(() => this.byKey(repositoryKey), this.opts.readSecret);
      this.credentials.set(repositoryKey, credentials);
    }
    return credentials;
  }

  async changed(): Promise<void> {
    await this.load();
    this.relay.announce(null);
  }

  onLoaded(listener: () => void): void {
    this.listeners.add(listener);
  }
}

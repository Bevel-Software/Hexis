import { DEFAULT_GIT_USERNAME, type GitCredentials } from '../../shared/git.contract.js';
import type { ManagedRepository } from './managed-repository.js';

/**
 * The ways a deployment can be given the repository its knowledge base
 * lives in, in the order the setup screen offers them.
 *
 *  - `managed`: the deployment keeps the repository itself.
 *  - `github-app`: a repository on GitHub, reached through a GitHub App the
 *    admin installed on it.
 *  - `token`: any git host, by its address and an access token.
 */
export const GIT_MODES = ['managed', 'github-app', 'token'] as const;
export type GitMode = (typeof GIT_MODES)[number];

export function isGitMode(value: unknown): value is GitMode {
  return typeof value === 'string' && (GIT_MODES as readonly string[]).includes(value);
}

/** Reads one setting as it is in effect, or as it would be after a save. */
export type SettingReader = (key: string) => string;

/**
 * A repository reached through a GitHub App: which one, and the short-lived
 * token the app is given for it. Implemented by the GitHub App module; the
 * source only asks.
 */
export interface GitHubAppRepository {
  /** `https://github.com/<owner>/<name>.git`, or empty while none is chosen. */
  url(read: SettingReader): string;
  /** The installation token in hand, or null when there is none to give. */
  token(): string | null;
  /**
   * Make sure {@link token} answers with one that is still good. `asked`
   * is for a caller waiting on the answer itself, who is told a failure.
   */
  prepare(opts?: { asked?: boolean; refused?: boolean }): Promise<void>;
  /** Whether the deployment may be pointed at this repository (`owner/name`). */
  permits(repository: string, read: SettingReader): boolean;
  /** Whether the app, its installation and a repository are all there. */
  answered(read: SettingReader): boolean;
}

export interface RepositorySourceOptions {
  /** The deployment's settings, as they are in effect. */
  read: SettingReader;
  /**
   * What the environment gives the token mode beyond the settings
   * catalogue: the legacy spellings of the token variable, and the username
   * a deployment configured there.
   */
  fallback?: { username?: string; token?: string };
  managed: ManagedRepository;
  githubApp?: GitHubAppRepository;
  /** Test seam: this worker's clock. */
  now?: () => number;
  /** This server-worker's id: what tells its revisions from another's made at the same moment. */
  workerId?: string;
  /**
   * When the read of the settings this source is built on BEGAN (epoch ms).
   * Default: now. A mode told before it is not taken over the one the
   * source starts with.
   */
  settingsReadAt?: number;
}

/**
 * Which putting-in-effect of a mode is the later one, across server-workers:
 * by the moment it was made, then by the worker that made it. Plain data: it
 * is told with the mode.
 */
export interface ModeRevision {
  at: number;
  by: string;
}

/**
 * WHERE THE KNOWLEDGE BASE'S REPOSITORY IS, AND WHAT GIT PRESENTS TO IT —
 * the one place that knows there is more than one answer.
 *
 * Everything that runs git asks for two things: an address to clone from,
 * and a credential. Both used to be read straight from two settings, which
 * is one way of having a repository. With three ways, each reader deciding
 * for itself would be three places to disagree, so they all ask here, and
 * what they get back is the same two things as before.
 *
 * TWO MODES, AND THEY ARE NOT ALWAYS THE SAME ONE.
 *
 *  - The mode IN EFFECT is the one this process is running on. Its working
 *    copies are clones of that mode's repository, and every address and
 *    credential this class hands out is that mode's. It is taken when the
 *    source is built and changes in three places only: {@link takeEffect}
 *    (a save on this worker puts the chosen mode in effect),
 *    {@link putInEffect} (another worker did, and told this one) and
 *    {@link takeFromSettings} (this worker may have missed such a telling).
 *  - The mode CHOSEN is what the settings say. A save changes it at once.
 *
 * They differ between the save that moves a serving deployment and the
 * restart that save owes. Reading the mode live would move the process the
 * moment the setting was stored: the new mode's credential presented to the
 * old mode's repository, which every working copy still points at, and new
 * branches cloned from a repository the startup phase has not prepared. So
 * the process stays where it is until it is started again, which is what
 * the setup screen tells the admin.
 *
 * WITHIN a mode the values are read live, as they always were: a rotated
 * token is the one the next push carries.
 *
 * THE MODE IS INFERRED WHEN NOBODY CHOSE ONE. A deployment configured before
 * there was a choice has an address and a token and no mode; it is in
 * `token` mode, because that is what it has. One with nothing configured has
 * no mode, and the setup screen offers the first.
 */
export class RepositorySource {
  /** What git authenticates with, read on every call. */
  readonly credentials: GitCredentials;
  private inEffect: GitMode | null;
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks of this worker's own graph
  private readonly tookEffect = new Set<(mode: GitMode | null, revision: ModeRevision) => void>();
  /** Which putting-in-effect the mode in effect is from (see `laterRevision`). */
  private revision: ModeRevision;
  /**
   * The repository's address as it was when the mode in effect was last
   * taken. Kept only to tell, when the settings are read again after missed
   * announcements, whether the repository moved (see `takeFromSettings`):
   * what git is handed is always {@link url}, read as it is.
   */
  private address: string;
  private readonly now: () => number;

  constructor(private readonly opts: RepositorySourceOptions) {
    this.now = opts.now ?? Date.now;
    this.inEffect = this.chosen();
    // What this worker starts with is the settings as they were read: later
    // than anything told before that read began. A telling from before it
    // that arrives afterwards is not taken over it. (By nobody: a telling of
    // that very moment, from any worker, is the later one.)
    this.revision = { at: opts.settingsReadAt ?? this.now(), by: '' };
    this.address = this.url();
    this.credentials = {
      username: () => this.username(),
      token: () => this.token(),
      prepare: (opts) => this.prepare(opts),
    };
  }

  /**
   * Without a reader, the mode IN EFFECT. With one, the mode a save of that
   * reader's values would CHOOSE: the answer validation wants, about values
   * that are not stored yet. Null: nothing is configured.
   */
  mode(read?: SettingReader): GitMode | null {
    return read ? this.chosen(read) : this.inEffect;
  }

  /** The mode the settings say, which a restart would put in effect. */
  chosen(read: SettingReader = this.opts.read): GitMode | null {
    const named = read('gitMode').trim();
    if (isGitMode(named)) return named;
    return read('kbRepoUrl') || this.tokenIn(read) ? 'token' : null;
  }

  /**
   * Put the mode chosen in effect. Called where nothing is using the mode
   * that was: by a save made before the deployment was serving, which the
   * startup phase follows. A process that is serving is never moved; it is
   * restarted, and built on the mode chosen.
   */
  takeEffect(): void {
    this.inEffect = this.chosen();
    this.revision = this.laterRevision();
    this.address = this.url();
    for (const listener of [...this.tookEffect]) listener(this.inEffect, this.revision);
  }

  /**
   * A revision later than any this worker knows of: one more than the last,
   * and never less than the clock. So revisions made on different workers
   * are in the order they were made, as far as the workers' clocks agree,
   * and one made after another was heard is always later than it. Two made
   * at the same moment on two workers are told apart by who made them, the
   * same way on every worker, so all of them settle on the same one.
   */
  private laterRevision(): ModeRevision {
    return { at: Math.max(this.revision.at + 1, this.now()), by: this.opts.workerId ?? '' };
  }

  /**
   * The mode ANOTHER server-worker put in effect, put in effect here. Each
   * worker has a source of its own, built on what was chosen when it started;
   * the save that moves a deployment from one way to another is served by
   * one of them. Given the mode rather than reading what the settings say:
   * this worker may not have read the saved settings again yet. Tells nobody
   * ({@link onTookEffect}): it is what was told.
   *
   * `revision` is the one that worker's {@link takeEffect} made. A mode that
   * is not later than what is in effect here is not taken, and false is
   * answered: a telling can arrive late, after a newer one from another
   * worker, and would put the old mode back.
   */
  putInEffect(mode: GitMode | null, revision: ModeRevision): boolean {
    const later =
      revision.at > this.revision.at || (revision.at === this.revision.at && revision.by > this.revision.by);
    if (!later) return false;
    this.revision = { at: revision.at, by: revision.by };
    this.inEffect = mode;
    this.address = this.url();
    return true;
  }

  /**
   * Take the mode the settings say, as they have just been read again: for a
   * worker that may have missed a telling. It is later than anything told
   * before now, so a telling from before that arrives afterwards is not taken.
   * Answers whether the mode in effect changed: it then changed as it does
   * when another worker tells it, and whoever acts on that telling acts here.
   */
  takeFromSettings(): boolean {
    const wasMode = this.inEffect;
    const wasAddress = this.address;
    this.inEffect = this.chosen();
    this.revision = this.laterRevision();
    this.address = this.url();
    // The repository moved when the mode did, or when the address within one
    // mode did (another repository under the same token): either is what a
    // telling from the worker that saved it would have said.
    return this.inEffect !== wasMode || this.address !== wasAddress;
  }

  /** Hear of {@link takeEffect}, with the mode now in effect and its revision. Returns the unsubscribe. */
  onTookEffect(listener: (mode: GitMode | null, revision: ModeRevision) => void): () => void {
    this.tookEffect.add(listener);
    return () => this.tookEffect.delete(listener);
  }

  /** The address git clones from and pushes to. Empty while there is none. Asked as {@link mode} is. */
  url(read?: SettingReader): string {
    const from = read ?? this.opts.read;
    switch (this.mode(read)) {
      case 'managed':
        return this.opts.managed.path;
      case 'github-app':
        return this.opts.githubApp?.url(from) ?? '';
      case 'token':
        return from('kbRepoUrl');
      default:
        return '';
    }
  }

  /**
   * Whether the repository half of setup is answered: there is somewhere to
   * clone from and, where one is needed, something to present. Asked as
   * {@link mode} is.
   */
  answered(read?: SettingReader): boolean {
    const from = read ?? this.opts.read;
    switch (this.mode(read)) {
      case 'managed':
        return true;
      case 'github-app':
        return this.opts.githubApp?.answered(from) ?? false;
      case 'token':
        return Boolean(from('kbRepoUrl') && this.tokenIn(from));
      default:
        return false;
    }
  }

  private username(): string {
    // Only a host that was given a token is given a name to go with it.
    if (this.inEffect !== 'token') return DEFAULT_GIT_USERNAME;
    return this.opts.read('gitUsername') || this.opts.fallback?.username || DEFAULT_GIT_USERNAME;
  }

  /**
   * One mode's credential is never presented to another mode's repository:
   * a deployment that moved to a managed repository still has its old
   * token stored, and a path on its own disk has no use for it. The mode is
   * the one IN EFFECT, because that is the repository git is talking to.
   */
  private token(): string | null {
    switch (this.inEffect) {
      case 'token':
        return this.tokenIn(this.opts.read) || null;
      case 'github-app':
        return this.opts.githubApp?.token() ?? null;
      default:
        return null;
    }
  }

  private async prepare(opts?: { refused?: boolean }): Promise<void> {
    if (this.inEffect === 'github-app') await this.opts.githubApp?.prepare(opts);
  }

  private tokenIn(read: SettingReader): string {
    // The fallback is the environment's, so it is in effect whatever a save brings.
    return read('gitToken') || this.opts.fallback?.token || '';
  }
}

